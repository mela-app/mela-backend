import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, ProductCategory, SellerStatus } from '@prisma/client';
import { BannedPhrasesService } from '../chat/banned-phrases.service';
import { AllowedLinks, allowedLinksFrom, hasDisallowedLink } from '../chat/link-policy';
import { changesBetween } from '../common/events/audit-changes';
import {
  DomainEvents,
  SellerAppliedPayload,
  SellerDecidedPayload,
  SellerCloseRequestedPayload,
  SellerCloseWithdrawnPayload,
  SellerCloseDeclinedPayload,
  SellerLimitChangedPayload,
  SellerUpdatedPayload,
} from '../common/events/domain-events';
import { pageArgs, PageQueryDto, toPage } from '../common/pagination/page-query.dto';
import { PrismaService } from '../common/prisma/prisma.service';
import {
  applyOpensAt,
  canApply,
  decisionNeedsReason,
  isSelling,
  normalizePhone,
  productCategories,
  productLimitOf,
  SELLER_POLICY_RULES,
  SELLER_POLICY_VERSION,
  SELLER_TRANSITIONS,
  SellerDecision,
} from './seller-rules';
import { IN_SHOP_STATUSES } from '../products/product-rules';

const PERSON = { id: true, username: true, displayName: true, avatarUrl: true } as const;

const SELLER_SELECT = {
  userId: true,
  status: true,
  shopName: true,
  phone: true,
  city: true,
  category: true,
  about: true,
  plan: true,
  productLimit: true,
  policyVersion: true,
  policyAcceptedAt: true,
  appliedAt: true,
  approvedAt: true,
  decidedAt: true,
  decisionReason: true,
  closeRequestedAt: true,
  closeReason: true,
  createdAt: true,
  updatedAt: true,
} as const;

type SellerRow = Prisma.SellerProfileGetPayload<{ select: typeof SELLER_SELECT }>;

// What the seller themselves may change; as it was, for the audit log.
const EDITABLE_FIELDS = ['shopName', 'phone', 'city', 'category', 'about'] as const;

/** A shop's details as the person applying or selling sends them. */
export interface ShopDetailsInput {
  shopName: string;
  phone: string;
  city: string;
  category: ProductCategory;
  about?: string | null;
}

export interface StaffActor {
  id: string;
}

/** Which sellers a staff list shows: CLOSE_REQUESTED - sellers waiting to stop selling. */
export type SellerFilter = SellerStatus | 'ALL' | 'CLOSE_REQUESTED';

// Whose shop can ask to stop selling: selling, or paused by staff.
const CLOSABLE: SellerStatus[] = [SellerStatus.APPROVED, SellerStatus.PAUSED];

/**
 * Who may sell on Mela (docs/features/shop.md): anyone applies, staff approve
 * or reject it, and may pause, resume or revoke selling later - each with a
 * notification to the seller and an audit entry. Products, the shop and the
 * live showcase build on [isSelling].
 */
@Injectable()
export class SellersService {
  private readonly links: AllowedLinks;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
    private readonly bannedPhrases: BannedPhrasesService,
    config: ConfigService,
  ) {
    this.links = allowedLinksFrom((key) => config.get<string>(key));
  }

  // --- Questions other features ask ---------------------------------------------

  /** Whether [userId] sells right now (an approved seller, not paused or revoked). */
  async isSelling(userId: string): Promise<boolean> {
    const row = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: { status: true },
    });
    return isSelling(row?.status);
  }

  /** Refuses whatever only a seller may do, saying why. */
  async assertSelling(userId: string): Promise<SellerRow> {
    const row = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: SELLER_SELECT,
    });
    if (!row || !isSelling(row.status)) {
      throw new ForbiddenException({
        message:
          row?.status === SellerStatus.PAUSED
            ? 'Selling is paused on your account.'
            : 'Only approved sellers can do this.',
        code: row?.status === SellerStatus.PAUSED ? 'SELLER_PAUSED' : 'NOT_A_SELLER',
      });
    }
    return row;
  }

  /**
   * The badge on a profile: the shop when [userId] sells, and for the owner
   * themselves where their application stands.
   */
  async profileBadge(userId: string, isSelf: boolean) {
    const row = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: { status: true, shopName: true, city: true, category: true },
    });
    return {
      seller:
        row && isSelling(row.status)
          ? { shopName: row.shopName, city: row.city, category: row.category }
          : null,
      ...(isSelf ? { sellerStatus: row?.status ?? null } : {}),
    };
  }

  // --- The person's own side (the app) -------------------------------------------

  /** The categories a shop or product can be in, in order. */
  categories() {
    return { categories: productCategories() };
  }

  /** Their shop or application, whether they may apply, and the seller rules' version. */
  async mine(userId: string, now: Date = new Date()) {
    const row = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: SELLER_SELECT,
    });
    return {
      seller: row ? this.ownView(row, now) : null,
      canApply: canApply(row, now),
      policyVersion: SELLER_POLICY_VERSION,
      // What the person agrees to when applying.
      policyRules: SELLER_POLICY_RULES,
    };
  }

  /** Sends an application - the first, or a new one once a rejection or a revoke allows. */
  async apply(
    userId: string,
    input: ShopDetailsInput & { policyVersion: string },
    now: Date = new Date(),
  ) {
    if (input.policyVersion !== SELLER_POLICY_VERSION) {
      throw new ConflictException({
        message: 'The seller rules changed. Read them again and agree to apply.',
        code: 'SELLER_POLICY_CHANGED',
        policyVersion: SELLER_POLICY_VERSION,
      });
    }
    const details = await this.cleanDetails(input);
    const existing = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: { status: true, decidedAt: true },
    });
    this.assertMayApply(existing, now);

    const data = {
      ...details,
      status: SellerStatus.PENDING,
      policyVersion: SELLER_POLICY_VERSION,
      policyAcceptedAt: now,
      appliedAt: now,
      decidedAt: null,
      decidedById: null,
      decisionReason: null,
    };
    if (existing) {
      // Only from where it stood when checked: two taps, or staff deciding
      // meanwhile, don't both go through.
      const updated = await this.prisma.sellerProfile.updateMany({
        where: { userId, status: existing.status, decidedAt: existing.decidedAt },
        data,
      });
      if (updated.count === 0) throw this.changedMeanwhile();
    } else {
      try {
        await this.prisma.sellerProfile.create({ data: { userId, ...data } });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw this.changedMeanwhile();
        }
        throw error;
      }
    }
    this.events.emit(DomainEvents.SellerApplied, {
      userId,
      shopName: details.shopName,
      reapplied: existing !== null,
    } satisfies SellerAppliedPayload);
    return this.mine(userId, now);
  }

  /**
   * The seller changes their shop's details - or a waiting application.
   * Not once it's rejected or revoked: that's a new application.
   */
  async updateMine(userId: string, input: Partial<ShopDetailsInput>, now: Date = new Date()) {
    const current = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: SELLER_SELECT,
    });
    if (!current) throw new NotFoundException("You haven't applied to sell");
    if (!isEditable(current.status)) {
      throw new ConflictException({
        message: 'Send a new application instead.',
        code: 'SELLER_NOT_EDITABLE',
      });
    }
    const merged = await this.cleanDetails({
      shopName: input.shopName ?? current.shopName,
      phone: input.phone ?? current.phone,
      city: input.city ?? current.city,
      category: input.category ?? current.category,
      about: input.about === undefined ? current.about : input.about,
    });
    const fields = EDITABLE_FIELDS.filter((field) => merged[field] !== current[field]);
    if (fields.length === 0) return this.mine(userId, now);

    const data = Object.fromEntries(fields.map((field) => [field, merged[field]]));
    // Only while it's still editable: staff rejecting or revoking meanwhile wins.
    const { count } = await this.prisma.sellerProfile.updateMany({
      where: { userId, status: current.status },
      data,
    });
    if (count === 0) throw this.changedMeanwhile();
    const updated = await this.prisma.sellerProfile.findUniqueOrThrow({
      where: { userId },
      select: SELLER_SELECT,
    });
    this.events.emit(DomainEvents.SellerUpdated, {
      userId,
      fields: [...fields],
      changes: changesBetween(current, updated, fields),
    } satisfies SellerUpdatedPayload);
    return this.mine(userId, now);
  }

  /**
   * The seller asks to stop selling (they want to use Mela to buy, say).
   * Staff approve it - the shop closes, with no penalty - or keep it open
   * and say why. Until then nothing changes, and they can take it back.
   */
  async requestClose(userId: string, reason: string | undefined, now: Date = new Date()) {
    const text = reason?.trim() || null;
    const current = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: { status: true, shopName: true, closeRequestedAt: true },
    });
    if (!current || !CLOSABLE.includes(current.status)) {
      throw new ConflictException({
        message: "You don't have a shop to close.",
        code: 'SELLER_NOT_CLOSABLE',
      });
    }
    if (current.closeRequestedAt) return this.mine(userId, now);
    const { count } = await this.prisma.sellerProfile.updateMany({
      where: { userId, status: { in: CLOSABLE }, closeRequestedAt: null },
      data: { closeRequestedAt: now, closeReason: text },
    });
    if (count > 0) {
      this.events.emit(DomainEvents.SellerCloseRequested, {
        userId,
        shopName: current.shopName,
        reason: text,
      } satisfies SellerCloseRequestedPayload);
    }
    return this.mine(userId, now);
  }

  /** The seller changed their mind before staff answered. */
  async withdrawClose(userId: string, now: Date = new Date()) {
    const current = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: { shopName: true },
    });
    if (!current) throw new NotFoundException("You haven't applied to sell");
    const { count } = await this.prisma.sellerProfile.updateMany({
      where: { userId, closeRequestedAt: { not: null } },
      data: { closeRequestedAt: null, closeReason: null },
    });
    if (count > 0) {
      this.events.emit(DomainEvents.SellerCloseWithdrawn, {
        userId,
        shopName: current.shopName,
      } satisfies SellerCloseWithdrawnPayload);
    }
    return this.mine(userId, now);
  }

  // --- Staff (the admin console) ---------------------------------------------------

  /** A page of sellers and applications, and how many there are in each status. */
  async list(query: PageQueryDto & { status?: SellerFilter; q?: string }) {
    const q = query.q?.trim();
    const closeRequested = query.status === 'CLOSE_REQUESTED';
    const status: SellerStatus | undefined =
      query.status && query.status !== 'ALL' && query.status !== 'CLOSE_REQUESTED'
        ? query.status
        : undefined;
    // A phone typed the local way (0911 22 33 44) finds it as stored (+251911223344).
    const phone = q ? (normalizePhone(q) ?? q.replace(/[\s\-().]/g, '')) : '';
    const where: Prisma.SellerProfileWhereInput = {
      ...(status ? { status } : {}),
      ...(closeRequested ? { closeRequestedAt: { not: null } } : {}),
      ...(q
        ? {
            OR: [
              { shopName: { contains: q, mode: 'insensitive' } },
              ...(phone ? [{ phone: { contains: phone } }] : []),
              { city: { contains: q, mode: 'insensitive' } },
              { user: { username: { contains: q, mode: 'insensitive' } } },
              { user: { displayName: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [rows, total, byStatus, closeRequests] = await Promise.all([
      this.prisma.sellerProfile.findMany({
        where,
        // Waiting applications oldest first (first come, first served); the rest newest first.
        orderBy:
          status === SellerStatus.PENDING
            ? [{ appliedAt: 'asc' }]
            : closeRequested
              ? [{ closeRequestedAt: 'asc' }]
              : [{ updatedAt: 'desc' }, { userId: 'asc' }],
        select: { ...SELLER_SELECT, user: { select: PERSON } },
        ...pageArgs(query),
      }),
      this.prisma.sellerProfile.count({ where }),
      this.prisma.sellerProfile.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.sellerProfile.count({ where: { closeRequestedAt: { not: null } } }),
    ]);
    const counts = Object.fromEntries(
      Object.values(SellerStatus).map((value) => [value, 0]),
    ) as Record<SellerStatus, number>;
    for (const group of byStatus) counts[group.status] = group._count._all;
    return {
      ...toPage(
        rows.map(({ user, ...row }) => ({ ...this.staffView(row), user })),
        total,
        query,
      ),
      counts: { ...counts, CLOSE_REQUESTED: closeRequests },
    };
  }

  /** One seller or applicant in full: who they are, their numbers, and what staff did. */
  async detail(userId: string) {
    const row = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: {
        ...SELLER_SELECT,
        user: {
          select: { ...PERSON, bio: true, createdAt: true, status: true, suspendedAt: true },
        },
        decidedBy: { select: PERSON },
      },
    });
    if (!row) throw new NotFoundException('No seller application from this account');
    const [
      followers,
      livesHosted,
      reportCases,
      openReportCases,
      products,
      history,
      contacts,
      wants,
    ] = await Promise.all([
      this.prisma.follow.count({ where: { followeeId: userId } }),
      this.prisma.stream.count({ where: { hostId: userId } }),
      this.prisma.reportCase.count({ where: { reportedUserId: userId } }),
      this.prisma.reportCase.count({ where: { reportedUserId: userId, status: 'OPEN' } }),
      // In the shop now, hidden ones included: what counts against the limit.
      this.prisma.product.count({
        where: { sellerId: userId, status: { in: [...IN_SHOP_STATUSES] } },
      }),
      this.prisma.auditLog.findMany({
        where: { targetType: 'USER', targetId: userId, action: { startsWith: 'seller.' } },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: {
          id: true,
          action: true,
          actorLabel: true,
          actorRole: true,
          reason: true,
          before: true,
          after: true,
          createdAt: true,
        },
      }),
      // Live shopping: buyers who called or messaged about their products, and "I want this" taps.
      this.prisma.productContact.count({ where: { sellerId: userId } }),
      this.prisma.productWant.count({ where: { product: { sellerId: userId } } }),
    ]);
    const { user, decidedBy, ...seller } = row;
    return {
      ...this.staffView(seller),
      user,
      decidedBy,
      stats: { followers, livesHosted, reportCases, openReportCases, products, contacts, wants },
      history,
    };
  }

  /** Approve, reject, pause, resume or revoke - from the status it's meant for only. */
  async decide(
    staff: StaffActor,
    userId: string,
    decision: SellerDecision,
    reason: string | undefined,
    now: Date = new Date(),
  ) {
    const text = reason?.trim() || null;
    if (decisionNeedsReason(decision) && !text) {
      throw new BadRequestException('Write the reason the seller will read');
    }
    if (userId === staff.id) {
      throw new BadRequestException("You can't decide on your own shop");
    }
    const current = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: { status: true, shopName: true, approvedAt: true, closeRequestedAt: true },
    });
    if (!current) throw new NotFoundException('No seller application from this account');

    const transition = SELLER_TRANSITIONS[decision];
    const ends = decision === 'close' || decision === 'revoke';
    const updated = await this.prisma.sellerProfile.updateMany({
      // The status it was checked in - two staff acting at once can't both go through.
      where: {
        userId,
        status: { in: [...transition.from] },
        // Closing is the seller's own request, never staff's idea.
        ...(decision === 'close' ? { closeRequestedAt: { not: null } } : {}),
      },
      data: {
        status: transition.to,
        decidedAt: now,
        decidedById: staff.id,
        decisionReason: decisionNeedsReason(decision) ? text : null,
        ...(decision === 'approve' ? { approvedAt: current.approvedAt ?? now } : {}),
        // A shop that's closed or revoked has nothing left to ask.
        ...(ends ? { closeRequestedAt: null, closeReason: null } : {}),
      },
    });
    if (updated.count === 0 && decision === 'close' && !current.closeRequestedAt) {
      throw new ConflictException({
        message: "This seller hasn't asked to stop selling. Reload to see it.",
        code: 'NO_CLOSE_REQUEST',
      });
    }
    if (updated.count === 0) {
      throw new ConflictException({
        message: `This can't be done now: the shop is ${current.status.toLowerCase()}. Reload to see it.`,
        code: 'SELLER_STATUS_CONFLICT',
        status: current.status,
      });
    }
    this.events.emit(DomainEvents.SellerDecided, {
      userId,
      actorId: staff.id,
      decision,
      shopName: current.shopName,
      reason: decisionNeedsReason(decision) ? text : null,
    } satisfies SellerDecidedPayload);
    return this.detail(userId);
  }

  /** Staff keep the shop open after all - the seller reads why. */
  async declineClose(staff: StaffActor, userId: string, reason: string) {
    const text = reason.trim();
    if (!text) throw new BadRequestException('Write the reason the seller will read');
    const current = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: { shopName: true },
    });
    if (!current) throw new NotFoundException('No seller application from this account');
    const { count } = await this.prisma.sellerProfile.updateMany({
      where: { userId, closeRequestedAt: { not: null } },
      data: { closeRequestedAt: null, closeReason: null },
    });
    if (count === 0) {
      throw new ConflictException({
        message: "This seller hasn't asked to stop selling. Reload to see it.",
        code: 'NO_CLOSE_REQUEST',
      });
    }
    this.events.emit(DomainEvents.SellerCloseDeclined, {
      userId,
      actorId: staff.id,
      shopName: current.shopName,
      reason: text,
    } satisfies SellerCloseDeclinedPayload);
    return this.detail(userId);
  }

  /** Staff's own product limit for one seller; null goes back to the plan's. */
  async setProductLimit(staff: StaffActor, userId: string, limit: number | null) {
    const current = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: { productLimit: true },
    });
    if (!current) throw new NotFoundException('No seller application from this account');
    if (current.productLimit !== limit) {
      const updated = await this.prisma.sellerProfile.update({
        where: { userId },
        data: { productLimit: limit },
        select: { productLimit: true },
      });
      this.events.emit(DomainEvents.SellerLimitChanged, {
        userId,
        actorId: staff.id,
        changes: changesBetween(current, updated, ['productLimit']),
      } satisfies SellerLimitChangedPayload);
    }
    return this.detail(userId);
  }

  // --- Helpers ----------------------------------------------------------------------

  private ownView(row: SellerRow, now: Date) {
    return {
      status: row.status,
      shopName: row.shopName,
      phone: row.phone,
      city: row.city,
      category: row.category,
      about: row.about,
      plan: row.plan,
      productLimit: productLimitOf(row),
      appliedAt: row.appliedAt,
      approvedAt: row.approvedAt,
      decidedAt: row.decidedAt,
      // Why it was rejected, paused or revoked - for the person's eyes.
      decisionReason: row.decisionReason,
      // When they may apply again (rejected, revoked or closed); null: now.
      applyOpensAt:
        row.status === SellerStatus.REJECTED ||
        row.status === SellerStatus.REVOKED ||
        row.status === SellerStatus.CLOSED
          ? (applyOpensAt(row) ?? now)
          : null,
      editable: isEditable(row.status),
      // They asked to stop selling and staff haven't answered yet.
      closeRequestedAt: row.closeRequestedAt,
      closeReason: row.closeReason,
      canRequestClose: CLOSABLE.includes(row.status) && row.closeRequestedAt === null,
    };
  }

  private staffView(row: SellerRow) {
    return {
      ...row,
      // Staff's own limit stays as it is; this is what applies.
      effectiveProductLimit: productLimitOf(row),
    };
  }

  /**
   * The details cleaned, or refused: a phone buyers can call, and public text
   * (name, city, about) held to the same words and links rules as products.
   */
  private async cleanDetails(input: ShopDetailsInput) {
    const phone = normalizePhone(input.phone);
    if (!phone) {
      throw new BadRequestException({
        message: 'Enter a phone number buyers can call, like 0911 22 33 44',
        code: 'INVALID_PHONE',
      });
    }
    const details = {
      shopName: input.shopName.trim().replace(/\s+/g, ' '),
      phone,
      city: input.city.trim().replace(/\s+/g, ' '),
      category: input.category,
      about: input.about?.trim() || null,
    };
    const text = [details.shopName, details.city, details.about].filter(Boolean).join('\n');
    if ((await this.bannedPhrases.match(text)).length > 0) {
      throw new BadRequestException({
        message: 'Some words in your shop details are not allowed. Change them and try again.',
        code: 'SHOP_TEXT_BLOCKED',
      });
    }
    if (hasDisallowedLink(text, this.links)) {
      throw new BadRequestException({
        message: "Links aren't allowed in shop details. Buyers contact you in the app.",
        code: 'LINK_NOT_ALLOWED',
      });
    }
    return details;
  }

  private assertMayApply(
    existing: { status: SellerStatus; decidedAt: Date | null } | null,
    now: Date,
  ): void {
    if (canApply(existing, now)) return;
    if (existing?.status === SellerStatus.PENDING) {
      throw new ConflictException({
        message: 'Your application is being reviewed.',
        code: 'SELLER_APPLICATION_PENDING',
      });
    }
    if (existing?.status === SellerStatus.APPROVED || existing?.status === SellerStatus.PAUSED) {
      throw new ConflictException({ message: 'You are already a seller.', code: 'ALREADY_SELLER' });
    }
    const opensAt = applyOpensAt(existing);
    throw new ConflictException({
      message: `You can apply again on ${opensAt?.toISOString().slice(0, 10)}.`,
      code: 'SELLER_APPLY_TOO_SOON',
      opensAt: opensAt?.toISOString() ?? null,
    });
  }

  private changedMeanwhile(): ConflictException {
    return new ConflictException({
      message: 'Your application changed meanwhile. Reload to see it.',
      code: 'SELLER_CHANGED',
    });
  }
}

// Their details can change while applying, selling or paused - not once it's over.
function isEditable(status: SellerStatus): boolean {
  return (
    status !== SellerStatus.REJECTED &&
    status !== SellerStatus.REVOKED &&
    status !== SellerStatus.CLOSED
  );
}

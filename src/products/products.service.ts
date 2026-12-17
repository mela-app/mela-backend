import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import {
  ContactChannel,
  Prisma,
  ProductCategory,
  ProductCondition,
  ProductStatus,
  ReportCaseStatus,
  ReportTargetType,
  SellerStatus,
  UserStatus,
} from '@prisma/client';
import { BannedPhrasesService } from '../chat/banned-phrases.service';
import { AllowedLinks, allowedLinksFrom, hasDisallowedLink } from '../chat/link-policy';
import { changesBetween } from '../common/events/audit-changes';
import {
  DomainEvents,
  ProductChangedPayload,
  ProductModeratedPayload,
  ReportCaseResolvedPayload,
} from '../common/events/domain-events';
import { pageArgs, PageQueryDto, toPage } from '../common/pagination/page-query.dto';
import { PrismaService } from '../common/prisma/prisma.service';
import { STORAGE_PROVIDER, StorageProvider } from '../common/storage/storage-provider.interface';
import { photoLimitOf, productLimitOf } from '../sellers/seller-rules';
import { SellersService } from '../sellers/sellers.service';
import { SocialService } from '../social/social.service';
import {
  BUYER_VISIBLE,
  cleanLine,
  cleanParagraphs,
  cleanTags,
  IN_SHOP_STATUSES,
  isBuyerVisible,
  isProductPhotoKey,
  PRODUCT_CURRENCY,
  PRODUCT_PHOTOS_MAX,
  PRODUCT_PHOTOS_MIN,
  PRODUCT_TITLE_MIN,
  productPhotoKey,
  ProductModeration,
  ProductPhotoType,
  SHOP_PAGE_SIZE,
} from './product-rules';
import { refreshSearchText } from './product-search';
import { CARD_SELECT, cardView, PERSON, sellerView } from './product-views';

const PHOTOS = { orderBy: { position: 'asc' }, select: { key: true, url: true } } as const;

const PRODUCT_SELECT = {
  id: true,
  sellerId: true,
  title: true,
  caption: true,
  description: true,
  priceMinor: true,
  currency: true,
  category: true,
  condition: true,
  stock: true,
  tags: true,
  status: true,
  hiddenAt: true,
  hiddenReason: true,
  removedAt: true,
  removedReason: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  photos: PHOTOS,
} satisfies Prisma.ProductSelect;

type ProductRow = Prisma.ProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

// What the seller may change, in the order the audit log lists them.
const EDITABLE_FIELDS = [
  'title',
  'caption',
  'description',
  'priceMinor',
  'category',
  'condition',
  'stock',
  'tags',
  'photos',
] as const;

/** A product as the seller sends it. Photos are upload keys, the cover first. */
export interface ProductInput {
  title: string;
  caption?: string | null;
  description?: string | null;
  priceMinor: number;
  category: ProductCategory;
  condition?: ProductCondition;
  stock?: number | null;
  tags?: string[];
  photos: string[];
}

export interface StaffActor {
  id: string;
}

// How long a product staff removed stays listed, with why, in the seller's own list.
const REMOVED_SHOWN_DAYS = 30;

/** Which products a staff list shows. */
export type ProductFilter = 'VISIBLE' | 'SOLD_OUT' | 'HIDDEN' | 'REMOVED' | 'DELETED' | 'ALL';

const FILTER_WHERE: Record<ProductFilter, Prisma.ProductWhereInput> = {
  VISIBLE: { status: ProductStatus.ACTIVE, hiddenAt: null },
  SOLD_OUT: { status: ProductStatus.SOLD_OUT, hiddenAt: null },
  HIDDEN: { status: { in: [...IN_SHOP_STATUSES] }, hiddenAt: { not: null } },
  REMOVED: { status: ProductStatus.REMOVED },
  DELETED: { status: ProductStatus.DELETED },
  ALL: {},
};

/**
 * A seller's products (docs/features/shop.md): the seller adds, edits, marks
 * sold out and deletes them, within their plan's limit; buyers see them in the
 * shop on the seller's profile; staff hide, show again or remove them - each
 * with an audit entry, and the seller told when staff act.
 */
@Injectable()
export class ProductsService {
  private readonly logger = new Logger(ProductsService.name);
  private readonly links: AllowedLinks;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sellers: SellersService,
    private readonly social: SocialService,
    private readonly bannedPhrases: BannedPhrasesService,
    private readonly events: EventEmitter2,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    config: ConfigService,
  ) {
    this.links = allowedLinksFrom((key) => config.get<string>(key));
  }

  // --- The seller (the app) ----------------------------------------------------------

  /**
   * Their products, newest first, and how many more they may add - plus what
   * staff removed lately, with why, since it's no longer in their shop.
   */
  async mine(userId: string, now: Date = new Date()) {
    const seller = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: { status: true, plan: true, productLimit: true },
    });
    if (!seller) throw this.notASeller();
    const [rows, removed] = await Promise.all([
      this.prisma.product.findMany({
        where: { sellerId: userId, status: { in: [...IN_SHOP_STATUSES] } },
        orderBy: { id: 'desc' },
        select: PRODUCT_SELECT,
      }),
      this.prisma.product.findMany({
        where: {
          sellerId: userId,
          status: ProductStatus.REMOVED,
          removedAt: { gte: new Date(now.getTime() - REMOVED_SHOWN_DAYS * 24 * 60 * 60 * 1000) },
        },
        orderBy: { removedAt: 'desc' },
        select: { id: true, title: true, removedAt: true, removedReason: true },
      }),
    ]);
    const limit = productLimitOf(seller);
    const photoLimit = photoLimitOf(seller);
    const photoCount = rows.reduce((sum, row) => sum + row.photos.length, 0);
    return {
      products: rows.map((row) => this.ownView(row)),
      count: rows.length,
      limit,
      // Photos across the whole shop (photoLimitOf): a new product needs one free.
      photoCount,
      photoLimit,
      canAdd:
        seller.status === SellerStatus.APPROVED && rows.length < limit && photoCount < photoLimit,
      removed,
    };
  }

  /** A presigned upload for one photo of a product being added or edited. */
  async createPhotoUploadUrl(userId: string, contentType: ProductPhotoType) {
    await this.assertMayManage(userId);
    const key = productPhotoKey(userId, contentType);
    return { ...(await this.storage.createUploadUrl(key, contentType)), key };
  }

  /**
   * Deletes photos the seller uploaded but didn't keep: removed in the form,
   * or the form left without saving. Only their own uploads, and never one a
   * product uses - so a stray or repeated call can't break a product.
   */
  async discardPhotos(userId: string, keys: string[]) {
    const wanted = [...new Set(keys)];
    if (!wanted.every((key) => isProductPhotoKey(key, userId))) {
      throw new BadRequestException({ message: 'A photo is not valid', code: 'PHOTOS_INVALID' });
    }
    const used = await this.prisma.productPhoto.findMany({
      // Keys are the seller's own (checked above), so only their products can hold them.
      where: { key: { in: wanted }, product: { sellerId: userId } },
      select: { key: true },
    });
    const inUse = new Set(used.map((photo) => photo.key));
    const unused = wanted.filter((key) => !inUse.has(key));
    if (unused.length > 0) {
      await this.storage.deleteUrls(unused.map((key) => this.storage.publicUrl(key)));
    }
    return { deleted: unused.length };
  }

  /** Adds a product, within the seller's limit. Only while they sell. */
  async create(userId: string, input: ProductInput) {
    const seller = await this.sellers.assertSelling(userId);
    const clean = await this.clean(userId, input);
    const limit = productLimitOf(seller);
    const photoLimit = photoLimitOf(seller);
    const created = await this.prisma.$transaction(async (tx) => {
      // One at a time per seller, so two taps at once can't both slip under the limits.
      await this.lockShop(tx, userId);
      const count = await tx.product.count({
        where: { sellerId: userId, status: { in: [...IN_SHOP_STATUSES] } },
      });
      if (count >= limit) {
        throw new ConflictException({
          message: `Your shop can have ${limit} products. Delete one to add another.`,
          code: 'PRODUCT_LIMIT_REACHED',
          limit,
        });
      }
      const used = await this.shopPhotoCount(tx, userId);
      if (used + clean.photos.length > photoLimit) {
        throw this.photoLimitReached(photoLimit, used);
      }
      const product = await tx.product.create({
        data: {
          sellerId: userId,
          title: clean.title,
          caption: clean.caption,
          description: clean.description,
          priceMinor: clean.priceMinor,
          currency: PRODUCT_CURRENCY,
          category: clean.category,
          condition: clean.condition,
          stock: clean.stock,
          tags: clean.tags,
          photos: { create: this.photoRows(clean.photos) },
        },
        select: { id: true },
      });
      await refreshSearchText(tx, { productId: product.id });
      return tx.product.findUniqueOrThrow({ where: { id: product.id }, select: PRODUCT_SELECT });
    });
    this.events.emit(DomainEvents.ProductChanged, {
      productId: created.id,
      sellerId: userId,
      change: 'created',
      title: created.title,
      changes: { after: this.auditSnapshot(created) },
    } satisfies ProductChangedPayload);
    return this.ownView(created);
  }

  /** Changes a product - the fields sent, the rest as they are. Also while paused. */
  async update(userId: string, productId: string, input: Partial<ProductInput>) {
    const seller = await this.assertMayManage(userId);
    const current = await this.findOwn(userId, productId);
    const clean = await this.clean(userId, {
      title: input.title ?? current.title,
      caption: input.caption === undefined ? current.caption : input.caption,
      description: input.description === undefined ? current.description : input.description,
      priceMinor: input.priceMinor ?? current.priceMinor,
      category: input.category ?? current.category,
      condition: input.condition ?? current.condition,
      stock: input.stock === undefined ? current.stock : input.stock,
      tags: input.tags ?? current.tags,
      photos: input.photos ?? current.photos.map((photo) => photo.key),
    });
    const before = this.comparable(current);
    const fields = EDITABLE_FIELDS.filter(
      (field) => JSON.stringify(before[field]) !== JSON.stringify(clean[field]),
    );
    if (fields.length === 0) return this.ownView(current);

    const photosChanged = fields.includes('photos');
    // More photos than it had: they must fit the shop's photo limit. Fewer or
    // the same always go through - a shop over it (from before the limit) can
    // still edit, and get under it.
    const morePhotos = clean.photos.length > current.photos.length;
    const updated = await this.prisma.$transaction(async (tx) => {
      if (morePhotos) {
        await this.lockShop(tx, userId);
        const photoLimit = photoLimitOf(seller);
        const others = await this.shopPhotoCount(tx, userId, productId);
        if (others + clean.photos.length > photoLimit) {
          throw this.photoLimitReached(photoLimit, others + current.photos.length);
        }
      }
      // Only while it's still in the shop: a delete or staff's removal meanwhile wins.
      const { count } = await tx.product.updateMany({
        where: { id: productId, sellerId: userId, status: { in: [...IN_SHOP_STATUSES] } },
        data: {
          title: clean.title,
          caption: clean.caption,
          description: clean.description,
          priceMinor: clean.priceMinor,
          category: clean.category,
          condition: clean.condition,
          stock: clean.stock,
          tags: clean.tags,
        },
      });
      if (count === 0) throw this.productNotFound();
      await refreshSearchText(tx, { productId });
      if (photosChanged) {
        await tx.productPhoto.deleteMany({ where: { productId } });
        await tx.productPhoto.createMany({
          data: this.photoRows(clean.photos).map((row) => ({ ...row, productId })),
        });
      }
      return tx.product.findUniqueOrThrow({ where: { id: productId }, select: PRODUCT_SELECT });
    });
    if (photosChanged) {
      const kept = new Set(clean.photos);
      void this.storage.deleteUrls(
        current.photos.filter((photo) => !kept.has(photo.key)).map((photo) => photo.url),
      );
    }
    this.events.emit(DomainEvents.ProductChanged, {
      productId,
      sellerId: userId,
      change: 'updated',
      title: updated.title,
      fields: [...fields],
      changes: changesBetween(this.auditSnapshot(current), this.auditSnapshot(updated), fields),
    } satisfies ProductChangedPayload);
    return this.ownView(updated);
  }

  /** Marks it sold out, or back in stock. Sold out stays in the shop, marked. */
  async setSoldOut(userId: string, productId: string, soldOut: boolean) {
    await this.assertMayManage(userId);
    const target = soldOut ? ProductStatus.SOLD_OUT : ProductStatus.ACTIVE;
    const from = soldOut ? ProductStatus.ACTIVE : ProductStatus.SOLD_OUT;
    const { count } = await this.prisma.product.updateMany({
      where: { id: productId, sellerId: userId, status: from },
      data: { status: target },
    });
    const product = await this.findOwn(userId, productId);
    // Already so (a second tap): nothing to record.
    if (count > 0) {
      this.events.emit(DomainEvents.ProductChanged, {
        productId,
        sellerId: userId,
        change: soldOut ? 'sold_out' : 'back_in_stock',
        title: product.title,
      } satisfies ProductChangedPayload);
    }
    return this.ownView(product);
  }

  /**
   * Deletes it for good. Its photos go too, unless someone reported it and
   * staff haven't decided yet: they need to see what it showed.
   */
  async remove(userId: string, productId: string) {
    const current = await this.findOwn(userId, productId);
    const { count } = await this.prisma.product.updateMany({
      where: { id: productId, sellerId: userId, status: { in: [...IN_SHOP_STATUSES] } },
      data: { status: ProductStatus.DELETED, deletedAt: new Date() },
    });
    if (count === 0) throw this.productNotFound();
    const openReports = await this.prisma.reportCase.count({
      where: {
        targetType: ReportTargetType.PRODUCT,
        targetId: productId,
        status: ReportCaseStatus.OPEN,
      },
    });
    if (openReports === 0 && current.photos.length > 0) {
      await this.prisma.productPhoto.deleteMany({ where: { productId } });
      void this.storage.deleteUrls(current.photos.map((photo) => photo.url));
    }
    this.events.emit(DomainEvents.ProductChanged, {
      productId,
      sellerId: userId,
      change: 'deleted',
      title: current.title,
      changes: { before: this.auditSnapshot(current) },
    } satisfies ProductChangedPayload);
    return { ok: true as const };
  }

  /**
   * Staff decided a report. A product its seller deleted while it was
   * reported kept its photos for staff to see; once no report about it is
   * open any more, they go like any deleted product's.
   */
  @OnEvent(DomainEvents.ReportCaseResolved, { async: true })
  async onReportResolved(payload: ReportCaseResolvedPayload) {
    if (payload.targetType !== ReportTargetType.PRODUCT) return;
    try {
      const product = await this.prisma.product.findUnique({
        where: { id: payload.targetId },
        select: { status: true, photos: { select: { url: true } } },
      });
      if (product?.status !== ProductStatus.DELETED || product.photos.length === 0) return;
      const open = await this.prisma.reportCase.count({
        where: {
          targetType: ReportTargetType.PRODUCT,
          targetId: payload.targetId,
          status: ReportCaseStatus.OPEN,
        },
      });
      if (open > 0) return;
      await this.prisma.productPhoto.deleteMany({ where: { productId: payload.targetId } });
      void this.storage.deleteUrls(product.photos.map((photo) => photo.url));
    } catch (error) {
      this.logger.warn(`Photos of deleted product ${payload.targetId} not released: ${error}`);
    }
  }

  // --- Buyers (the app) --------------------------------------------------------------

  /**
   * A seller's shop: what buyers may see, newest first, SHOP_PAGE_SIZE at a
   * time. [cursor] is the last product's id of the page before (ids are
   * time-ordered), so products added meanwhile neither repeat nor go missing.
   */
  async shop(sellerId: string, viewerId: string | undefined, cursor?: string) {
    const seller = await this.prisma.sellerProfile.findUnique({
      where: { userId: sellerId },
      select: { status: true, user: { select: { status: true } } },
    });
    if (
      !seller ||
      seller.status !== SellerStatus.APPROVED ||
      seller.user.status !== UserStatus.ACTIVE ||
      (viewerId && (await this.social.isBlockedEitherWay(viewerId, sellerId)))
    ) {
      throw new NotFoundException({
        message: 'This shop is not available',
        code: 'SHOP_NOT_FOUND',
      });
    }
    const rows = await this.prisma.product.findMany({
      where: { ...BUYER_VISIBLE, sellerId, ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: SHOP_PAGE_SIZE + 1,
      select: CARD_SELECT,
    });
    const page = rows.slice(0, SHOP_PAGE_SIZE);
    return {
      items: page.map((row) => cardView(row)),
      nextCursor: rows.length > SHOP_PAGE_SIZE ? page[page.length - 1].id : null,
    };
  }

  /** One product: the buyer's view, or the seller's own (with what staff did to it). */
  async detail(productId: string, viewerId: string | undefined) {
    const row = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        ...PRODUCT_SELECT,
        seller: {
          select: {
            status: true,
            shopName: true,
            city: true,
            user: { select: { ...PERSON, status: true } },
          },
        },
      },
    });
    if (!row) throw this.productNotFound();
    const { seller, ...product } = row;
    if (viewerId === product.sellerId) {
      if (!IN_SHOP_STATUSES.includes(product.status)) throw this.productNotFound();
      return { ...this.ownView(product), seller: sellerView(seller), isOwn: true };
    }
    const visible = isBuyerVisible({
      status: product.status,
      hiddenAt: product.hiddenAt,
      sellerStatus: seller.status,
      sellerUserStatus: seller.user.status,
    });
    if (
      !visible ||
      (viewerId && (await this.social.isBlockedEitherWay(viewerId, product.sellerId)))
    ) {
      throw this.productNotFound();
    }
    return { ...this.publicView(product), seller: sellerView(seller), isOwn: false };
  }

  // --- Staff (the admin console) -------------------------------------------------------

  /** A page of products, with how many there are in each state. */
  async adminList(
    query: PageQueryDto & {
      state?: ProductFilter;
      sellerId?: string;
      category?: ProductCategory;
      q?: string;
    },
  ) {
    // "@abebe" finds abebe's products: usernames are stored without the @.
    const q = query.q?.trim().toLowerCase().replace(/^@/, '');
    const scope: Prisma.ProductWhereInput = {
      ...(query.sellerId ? { sellerId: query.sellerId } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(q
        ? // Name, caption, tags, description, shop, city, seller (product-search.ts).
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(q)
          ? { OR: [{ id: q }, { searchText: { contains: q } }] }
          : { searchText: { contains: q } }
        : {}),
    };
    const state = query.state ?? 'ALL';
    const where: Prisma.ProductWhereInput = { AND: [scope, FILTER_WHERE[state]] };
    const states = Object.keys(FILTER_WHERE) as ProductFilter[];
    const [rows, total, ...counts] = await Promise.all([
      this.prisma.product.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          ...CARD_SELECT,
          sellerId: true,
          hiddenAt: true,
          removedAt: true,
          deletedAt: true,
          seller: { select: { shopName: true, status: true, user: { select: PERSON } } },
        },
        ...pageArgs(query),
      }),
      this.prisma.product.count({ where }),
      ...states.map((key) =>
        this.prisma.product.count({ where: { AND: [scope, FILTER_WHERE[key]] } }),
      ),
    ]);
    return {
      ...toPage(
        rows.map(({ seller, sellerId, hiddenAt, removedAt, deletedAt, ...card }) => ({
          ...cardView(card),
          sellerId,
          hiddenAt,
          removedAt,
          deletedAt,
          seller: { shopName: seller.shopName, status: seller.status, user: seller.user },
        })),
        total,
        query,
      ),
      counts: Object.fromEntries(states.map((key, index) => [key, counts[index]])) as Record<
        ProductFilter,
        number
      >,
    };
  }

  /** One product in full: the seller, reports about it, and what was done to it. */
  async adminDetail(productId: string) {
    const row = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        ...PRODUCT_SELECT,
        moderatedBy: { select: PERSON },
        seller: {
          select: {
            status: true,
            shopName: true,
            city: true,
            phone: true,
            plan: true,
            productLimit: true,
            user: { select: { ...PERSON, status: true } },
          },
        },
      },
    });
    if (!row) throw this.productNotFound();
    const [reportCases, openReportCases, history, contacts, wants, shownInLives] =
      await Promise.all([
        this.prisma.reportCase.count({
          where: { targetType: ReportTargetType.PRODUCT, targetId: productId },
        }),
        this.prisma.reportCase.count({
          where: {
            targetType: ReportTargetType.PRODUCT,
            targetId: productId,
            status: ReportCaseStatus.OPEN,
          },
        }),
        this.prisma.auditLog.findMany({
          // Its own steps; contacts and wants are counted below, so they don't crowd them out.
          where: {
            targetType: 'PRODUCT',
            targetId: productId,
            action: { notIn: ['product.contacted', 'product.wanted'] },
          },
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
        // Live shopping: calls and messages by channel, "I want this", lives it was shown in.
        this.prisma.productContact.groupBy({
          by: ['channel'],
          where: { productId },
          _count: { _all: true },
        }),
        this.prisma.productWant.count({ where: { productId } }),
        this.prisma.liveProduct.count({ where: { productId } }),
      ]);
    const contactsBy = new Map(contacts.map((row) => [row.channel, row._count._all]));
    const { seller, moderatedBy, ...product } = row;
    return {
      ...this.ownView(product),
      removedAt: product.removedAt,
      removedReason: product.removedReason,
      deletedAt: product.deletedAt,
      moderatedBy,
      // What buyers see right now.
      visibleToBuyers: isBuyerVisible({
        status: product.status,
        hiddenAt: product.hiddenAt,
        sellerStatus: seller.status,
        sellerUserStatus: seller.user.status,
      }),
      seller: {
        userId: product.sellerId,
        status: seller.status,
        shopName: seller.shopName,
        city: seller.city,
        phone: seller.phone,
        productLimit: productLimitOf(seller),
        user: seller.user,
      },
      stats: {
        reportCases,
        openReportCases,
        calls: contactsBy.get(ContactChannel.CALL) ?? 0,
        messages: contactsBy.get(ContactChannel.MESSAGE) ?? 0,
        wants,
        shownInLives,
      },
      history,
    };
  }

  /** Hide, show again or remove - from the state it's meant for only. */
  async moderate(
    staff: StaffActor,
    productId: string,
    action: ProductModeration,
    reason: string | undefined,
    now: Date = new Date(),
  ) {
    const text = reason?.trim() || null;
    if (action !== 'unhide' && !text) {
      throw new BadRequestException('Write the reason the seller will read');
    }
    const current = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { sellerId: true, title: true, status: true, hiddenAt: true },
    });
    if (!current) throw this.productNotFound();
    if (current.sellerId === staff.id) {
      throw new BadRequestException("You can't moderate your own product");
    }
    const inShop = { in: [...IN_SHOP_STATUSES] };
    const { count } = await this.prisma.product.updateMany({
      // The state it was checked in - two staff acting at once can't both go through.
      where:
        action === 'hide'
          ? { id: productId, status: inShop, hiddenAt: null }
          : action === 'unhide'
            ? { id: productId, status: inShop, hiddenAt: { not: null } }
            : { id: productId, status: inShop },
      data:
        action === 'hide'
          ? { hiddenAt: now, hiddenReason: text, moderatedById: staff.id }
          : action === 'unhide'
            ? { hiddenAt: null, hiddenReason: null, moderatedById: staff.id }
            : {
                status: ProductStatus.REMOVED,
                removedAt: now,
                removedReason: text,
                moderatedById: staff.id,
              },
    });
    if (count === 0) {
      throw new ConflictException({
        message: "This can't be done now: the product changed. Reload to see it.",
        code: 'PRODUCT_STATUS_CONFLICT',
      });
    }
    this.events.emit(DomainEvents.ProductModerated, {
      productId,
      sellerId: current.sellerId,
      actorId: staff.id,
      action,
      title: current.title,
      reason: action === 'unhide' ? null : text,
    } satisfies ProductModeratedPayload);
    return this.adminDetail(productId);
  }

  // --- Helpers -------------------------------------------------------------------------

  /** A seller (also paused) may manage what they have; nobody else. */
  private async assertMayManage(userId: string) {
    const seller = await this.prisma.sellerProfile.findUnique({
      where: { userId },
      select: { status: true, plan: true, productLimit: true },
    });
    if (
      !seller ||
      (seller.status !== SellerStatus.APPROVED && seller.status !== SellerStatus.PAUSED)
    ) {
      throw this.notASeller();
    }
    return seller;
  }

  // One change to a seller's shop size at a time - adding a product, or more
  // photos to one - so two at once can't both slip under the limits.
  private async lockShop(tx: Prisma.TransactionClient, userId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`products:${userId}`}))`;
  }

  // Photos on the seller's products in the shop (sold out and hidden too), but [exceptProductId]'s.
  private shopPhotoCount(tx: Prisma.TransactionClient, userId: string, exceptProductId?: string) {
    return tx.productPhoto.count({
      where: {
        product: {
          sellerId: userId,
          status: { in: [...IN_SHOP_STATUSES] },
          ...(exceptProductId && { id: { not: exceptProductId } }),
        },
      },
    });
  }

  private photoLimitReached(limit: number, used: number) {
    const left = Math.max(0, limit - used);
    return new ConflictException({
      message:
        left === 0
          ? `Your shop can have ${limit} photos in all, and they're used. Remove a photo or a product to add more.`
          : `Your shop can have ${limit} photos in all - ${left} left.`,
      code: 'PHOTO_LIMIT_REACHED',
      limit,
      left,
    });
  }

  private async findOwn(userId: string, productId: string): Promise<ProductRow> {
    const row = await this.prisma.product.findFirst({
      where: { id: productId, sellerId: userId, status: { in: [...IN_SHOP_STATUSES] } },
      select: PRODUCT_SELECT,
    });
    if (!row) throw this.productNotFound();
    return row;
  }

  /**
   * The product as it will be stored: text tidied, photos checked to be the
   * seller's own uploads, and the words and links rules of live chat applied.
   */
  private async clean(userId: string, input: ProductInput) {
    const title = cleanLine(input.title);
    if (title.length < PRODUCT_TITLE_MIN) {
      throw new BadRequestException({ message: 'Give the product a name', code: 'TITLE_REQUIRED' });
    }
    const photos = [...new Set(input.photos)];
    if (photos.length < PRODUCT_PHOTOS_MIN || photos.length > PRODUCT_PHOTOS_MAX) {
      throw new BadRequestException({
        message: `Add 1 to ${PRODUCT_PHOTOS_MAX} photos`,
        code: 'PHOTOS_INVALID',
      });
    }
    if (!photos.every((key) => isProductPhotoKey(key, userId))) {
      throw new BadRequestException({ message: 'A photo is not valid', code: 'PHOTOS_INVALID' });
    }
    const clean = {
      title,
      caption: input.caption ? cleanLine(input.caption) || null : null,
      description: input.description ? cleanParagraphs(input.description) || null : null,
      priceMinor: input.priceMinor,
      category: input.category,
      condition: input.condition ?? ProductCondition.NEW,
      stock: input.stock ?? null,
      tags: cleanTags(input.tags ?? []),
      photos,
    };
    const text = [clean.title, clean.caption, clean.description, ...clean.tags]
      .filter(Boolean)
      .join('\n');
    const matches = await this.bannedPhrases.match(text);
    if (matches.length > 0) {
      throw new BadRequestException({
        message: 'Some words in this product are not allowed. Change them and try again.',
        code: 'PRODUCT_TEXT_BLOCKED',
      });
    }
    if (hasDisallowedLink(text, this.links)) {
      throw new BadRequestException({
        message: "Links aren't allowed in products. Buyers contact you in the app.",
        code: 'LINK_NOT_ALLOWED',
      });
    }
    return clean;
  }

  private photoRows(keys: string[]) {
    return keys.map((key, position) => ({ key, url: this.storage.publicUrl(key), position }));
  }

  // The editable fields as the input carries them, to tell what an edit changes.
  private comparable(row: ProductRow) {
    return {
      title: row.title,
      caption: row.caption,
      description: row.description,
      priceMinor: row.priceMinor,
      category: row.category,
      condition: row.condition,
      stock: row.stock,
      tags: row.tags,
      photos: row.photos.map((photo) => photo.key),
    };
  }

  // For the audit log: photos by file name (order kept), not their full addresses.
  private auditSnapshot(row: ProductRow) {
    return {
      ...this.comparable(row),
      photos: row.photos.map((photo) => photo.key.slice(photo.key.lastIndexOf('/') + 1)),
    };
  }

  private ownView(row: ProductRow) {
    return {
      id: row.id,
      sellerId: row.sellerId,
      title: row.title,
      caption: row.caption,
      description: row.description,
      priceMinor: row.priceMinor,
      currency: row.currency,
      category: row.category,
      condition: row.condition,
      stock: row.stock,
      tags: row.tags,
      status: row.status,
      photos: row.photos,
      // Hidden by staff: buyers don't see it, the seller sees why.
      hiddenAt: row.hiddenAt,
      hiddenReason: row.hiddenReason,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private publicView(row: ProductRow) {
    return {
      id: row.id,
      sellerId: row.sellerId,
      title: row.title,
      caption: row.caption,
      description: row.description,
      priceMinor: row.priceMinor,
      currency: row.currency,
      category: row.category,
      condition: row.condition,
      stock: row.stock,
      tags: row.tags,
      status: row.status,
      photos: row.photos.map((photo) => ({ url: photo.url })),
      createdAt: row.createdAt,
    };
  }

  private notASeller() {
    return new ForbiddenException({
      message: 'Only approved sellers can do this.',
      code: 'NOT_A_SELLER',
    });
  }

  private productNotFound() {
    return new NotFoundException({
      message: 'This product is no longer available',
      code: 'PRODUCT_NOT_FOUND',
    });
  }
}

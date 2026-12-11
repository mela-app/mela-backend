import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import {
  Prisma,
  ProductStatus,
  SellerStatus,
  StreamStatus,
  StreamVisibility,
  UserStatus,
} from '@prisma/client';
import {
  DomainEvents,
  LiveShowcaseView,
  ProductChangedPayload,
  ProductModeratedPayload,
  ProductWantedPayload,
  SellerDecidedPayload,
  ShowcaseChangedPayload,
} from '../common/events/domain-events';
import { PrismaService } from '../common/prisma/prisma.service';
import { clampUnit } from '../live-board/board-text';
import { BUYER_VISIBLE } from '../products/product-rules';
import { CARD_SELECT, PERSON, cardView } from '../products/product-views';
import { SocialService } from '../social/social.service';
import { StreamsService } from '../streams/streams.service';
import {
  SHOWCASE_COLUMNS,
  SHOWCASE_PRODUCT_SELECT,
  ShowcaseColumns,
  showcaseView,
} from './showcase-view';

/** A live's 🛍 list shows at most this many products, newest shown first. */
export const SHOWN_LIST_MAX = 100;
/** Who wanted a product loads this many at a time. */
export const WANTS_PAGE_SIZE = 30;

const PRODUCT_NOT_FOUND = {
  message: 'This product is no longer available',
  code: 'PRODUCT_NOT_FOUND',
} as const;

/** What a live's showcase is now: the product up (null: none) and how many it has shown. */
export interface ShowcaseState {
  showcase: LiveShowcaseView | null;
  shownCount: number;
}

/**
 * Showing products in a live (docs/features/shop.md, phase 4). The host -
 * an approved seller - puts one of their products up for everyone: its photo
 * is drawn by each phone over the video, so it's sharp and costs the video
 * nothing. One at a time; the host swipes its photos (everyone sees the same
 * one), shrinks it to a tag, drags it, or takes it away. Viewers see every
 * product the live showed (the 🛍 list) and tap "I want this"; the seller
 * sees the count live (`stream:wants`) and who wanted what afterwards.
 *
 * Kept on the live's row, like the board, so whoever joins late gets it with
 * the room state. A product that stops being for sale - sold out, deleted,
 * hidden or removed by staff, its seller paused - comes off every live at once.
 */
@Injectable()
export class ShowcaseService {
  private readonly logger = new Logger(ShowcaseService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly streams: StreamsService,
    private readonly social: SocialService,
    private readonly events: EventEmitter2,
  ) {}

  /** Shows a product, or changes the one shown (see SetShowcaseDto). */
  async set(
    streamId: string,
    hostId: string,
    input: { productId?: string; photo?: number; minimized?: boolean; x?: number; y?: number },
  ): Promise<ShowcaseState> {
    const stream = await this.hostedLive(streamId, hostId);
    const productId = input.productId ?? stream.showcaseProductId;
    if (!productId) {
      throw new BadRequestException({
        message: 'Choose a product to show first',
        code: 'SHOWCASE_EMPTY',
      });
    }
    const product = await this.showable(productId, hostId);
    const replacing = productId !== stream.showcaseProductId;
    const columns: ShowcaseColumns = {
      showcaseProductId: productId,
      // A different product starts at its cover, full size.
      showcasePhoto: input.photo ?? (replacing ? 0 : stream.showcasePhoto),
      showcaseMinimized: input.minimized ?? (replacing ? false : stream.showcaseMinimized),
      showcaseX: input.x === undefined ? stream.showcaseX : clampUnit(input.x),
      showcaseY: input.y === undefined ? stream.showcaseY : clampUnit(input.y),
    };
    const view = showcaseView(columns, product);
    columns.showcasePhoto = view.photo;

    const now = new Date();
    const [written] = await this.prisma.$transaction([
      this.prisma.stream.updateMany({
        where: { id: streamId, status: StreamStatus.LIVE },
        data: columns,
      }),
      ...(replacing
        ? [
            this.prisma.liveProduct.upsert({
              where: { streamId_productId: { streamId, productId } },
              create: { streamId, productId, firstShownAt: now, lastShownAt: now },
              update: { lastShownAt: now },
            }),
          ]
        : []),
    ]);
    if (written.count === 0) throw new NotFoundException('This live has ended');

    const shownCount = await this.shownCount(streamId);
    this.announce({
      streamId,
      hostId,
      actorId: hostId,
      showcase: view,
      shownCount,
      ...(replacing && { action: 'shown', product: { id: product.id, title: product.title } }),
    });
    return { showcase: view, shownCount };
  }

  /** Takes the product away - a no-op success when there's none. */
  async clear(streamId: string, hostId: string): Promise<ShowcaseState> {
    const stream = await this.hostedLive(streamId, hostId);
    const productId = stream.showcaseProductId;
    if (productId) {
      const { count } = await this.prisma.stream.updateMany({
        where: { id: streamId, showcaseProductId: productId },
        data: { showcaseProductId: null },
      });
      if (count > 0) await this.announceTakenDown(streamId, hostId, productId, hostId);
    }
    return { showcase: null, shownCount: await this.shownCount(streamId) };
  }

  /** For the realtime gateway's room state: the product up now and how many the live has shown. */
  async stateFor(live: { id: string } & ShowcaseColumns): Promise<ShowcaseState> {
    const [product, shownCount] = await Promise.all([
      live.showcaseProductId
        ? this.prisma.product.findFirst({
            where: { id: live.showcaseProductId, ...BUYER_VISIBLE },
            select: SHOWCASE_PRODUCT_SELECT,
          })
        : null,
      this.shownCount(live.id),
    ]);
    return { showcase: product ? showcaseView(live, product) : null, shownCount };
  }

  /**
   * The live's 🛍 list: every product it showed that's still for sale, newest
   * shown first; whether this viewer wants each, and for the host how many do.
   */
  async shown(streamId: string, requesterId: string | undefined) {
    const stream = await this.prisma.stream.findUnique({
      where: { id: streamId },
      select: { id: true, hostId: true, visibility: true, status: true },
    });
    if (!stream || stream.status !== StreamStatus.LIVE)
      throw new NotFoundException('This live has ended');
    await this.assertMayWatch(stream, requesterId);
    const isHost = requesterId === stream.hostId;

    const rows = await this.prisma.liveProduct.findMany({
      where: { streamId, product: BUYER_VISIBLE },
      orderBy: { lastShownAt: 'desc' },
      take: SHOWN_LIST_MAX,
      select: { lastShownAt: true, product: { select: CARD_SELECT } },
    });
    const ids = rows.map((row) => row.product.id);
    const [mine, counts] = await Promise.all([
      requesterId && !isHost && ids.length > 0
        ? this.prisma.productWant.findMany({
            where: { streamId, userId: requesterId, productId: { in: ids } },
            select: { productId: true },
          })
        : [],
      isHost && ids.length > 0
        ? this.prisma.productWant.groupBy({
            by: ['productId'],
            where: { streamId, productId: { in: ids } },
            _count: { _all: true },
          })
        : [],
    ]);
    const wanted = new Set(mine.map((want) => want.productId));
    const wantCounts = new Map(counts.map((row) => [row.productId, row._count._all]));
    return {
      items: rows.map((row) => ({
        ...cardView(row.product),
        shownAt: row.lastShownAt,
        wanted: wanted.has(row.product.id),
        ...(isHost && { wantCount: wantCounts.get(row.product.id) ?? 0 }),
      })),
    };
  }

  /**
   * "I want this": once per person, product and live - again is a no-op
   * success. Only for a product the live has shown and that's still for sale.
   */
  async want(streamId: string, productId: string, userId: string): Promise<{ wanted: true }> {
    const stream = await this.prisma.stream.findUnique({
      where: { id: streamId },
      select: { id: true, hostId: true, visibility: true, status: true },
    });
    if (!stream || stream.status !== StreamStatus.LIVE)
      throw new NotFoundException('This live has ended');
    if (userId === stream.hostId) {
      throw new BadRequestException({
        message: "You can't want your own product",
        code: 'OWN_PRODUCT',
      });
    }
    await this.assertMayWatch(stream, userId);
    const shown = await this.prisma.liveProduct.findFirst({
      where: { streamId, productId, product: BUYER_VISIBLE },
      select: { product: { select: { title: true } } },
    });
    if (!shown) throw new NotFoundException(PRODUCT_NOT_FOUND);

    const { count: added } = await this.prisma.productWant.createMany({
      data: [{ streamId, productId, userId }],
      skipDuplicates: true,
    });
    if (added > 0) {
      const count = await this.prisma.productWant.count({ where: { streamId, productId } });
      this.events.emit(DomainEvents.ProductWanted, {
        streamId,
        productId,
        sellerId: stream.hostId,
        userId,
        title: shown.product.title,
        count,
      } satisfies ProductWantedPayload);
    }
    return { wanted: true };
  }

  /**
   * For the seller, after (or during) their lives: who wanted [productId],
   * newest first, with the live they were in. Nobody blocked either way.
   */
  async wantsOf(productId: string, sellerId: string, cursor?: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, sellerId },
      select: { id: true },
    });
    if (!product) throw new NotFoundException(PRODUCT_NOT_FOUND);
    const blocked = await this.social.blockedEitherWayUserIds(sellerId);
    const rows = await this.prisma.productWant.findMany({
      where: {
        productId,
        ...(blocked.length > 0 && { userId: { notIn: blocked } }),
        ...(cursor && { id: { lt: cursor } }),
      },
      orderBy: { id: 'desc' },
      take: WANTS_PAGE_SIZE + 1,
      select: {
        id: true,
        createdAt: true,
        streamId: true,
        user: { select: PERSON },
        stream: { select: { title: true } },
      },
    });
    const page = rows.slice(0, WANTS_PAGE_SIZE);
    return {
      items: page.map((row) => ({
        id: row.id,
        user: row.user,
        streamId: row.streamId,
        streamTitle: row.stream.title,
        createdAt: row.createdAt,
      })),
      nextCursor: rows.length > WANTS_PAGE_SIZE ? page[page.length - 1].id : null,
    };
  }

  // A product that stopped being for sale comes off every live showing it.
  @OnEvent(DomainEvents.ProductChanged, { async: true })
  async onProductChanged(payload: ProductChangedPayload) {
    try {
      if (payload.change === 'deleted' || payload.change === 'sold_out') {
        await this.takeDown({ showcaseProductId: payload.productId });
      } else if (payload.change === 'updated') {
        await this.refresh(payload.productId);
      }
    } catch (error) {
      this.logger.warn(`Could not update the lives showing ${payload.productId}: ${error}`);
    }
  }

  @OnEvent(DomainEvents.ProductModerated, { async: true })
  async onProductModerated(payload: ProductModeratedPayload) {
    if (payload.action === 'unhide') return;
    try {
      await this.takeDown({ showcaseProductId: payload.productId });
    } catch (error) {
      this.logger.warn(`Could not take ${payload.productId} off its lives: ${error}`);
    }
  }

  @OnEvent(DomainEvents.SellerDecided, { async: true })
  async onSellerDecided(payload: SellerDecidedPayload) {
    if (
      payload.decision !== 'pause' &&
      payload.decision !== 'revoke' &&
      payload.decision !== 'close'
    ) {
      return;
    }
    try {
      await this.takeDown({ hostId: payload.userId, showcaseProductId: { not: null } });
    } catch (error) {
      this.logger.warn(`Could not take ${payload.userId}'s products off their live: ${error}`);
    }
  }

  // Takes the product off each live matching [where], and tells everyone in them.
  private async takeDown(where: Prisma.StreamWhereInput) {
    const lives = await this.prisma.stream.findMany({
      where: { ...where, status: StreamStatus.LIVE },
      select: { id: true, hostId: true, showcaseProductId: true },
    });
    for (const live of lives) {
      const productId = live.showcaseProductId;
      if (!productId) continue;
      // Only if it's still that product: the host may have shown another meanwhile.
      const { count } = await this.prisma.stream.updateMany({
        where: { id: live.id, showcaseProductId: productId },
        data: { showcaseProductId: null },
      });
      if (count > 0) await this.announceTakenDown(live.id, live.hostId, productId, null);
    }
  }

  // The seller changed the product: everyone sees its new name, price and photos.
  private async refresh(productId: string) {
    const lives = await this.prisma.stream.findMany({
      where: { showcaseProductId: productId, status: StreamStatus.LIVE },
      select: { id: true, hostId: true, ...SHOWCASE_COLUMNS },
    });
    for (const live of lives) {
      const state = await this.stateFor(live);
      this.announce({ streamId: live.id, hostId: live.hostId, actorId: live.hostId, ...state });
    }
  }

  private async announceTakenDown(
    streamId: string,
    hostId: string,
    productId: string,
    actorId: string | null,
  ) {
    const [product, shownCount] = await Promise.all([
      this.prisma.product.findUnique({ where: { id: productId }, select: { title: true } }),
      this.shownCount(streamId),
    ]);
    this.announce({
      streamId,
      hostId,
      actorId,
      showcase: null,
      shownCount,
      action: 'unshown',
      product: { id: productId, title: product?.title ?? '' },
      ...(actorId === null && { reason: 'unavailable' }),
    });
  }

  private announce(payload: ShowcaseChangedPayload) {
    this.events.emit(DomainEvents.ShowcaseChanged, payload);
  }

  private shownCount(streamId: string) {
    return this.prisma.liveProduct.count({ where: { streamId } });
  }

  // The live, if it's on and [hostId] hosts it. Moderators don't show products (yet).
  private async hostedLive(streamId: string, hostId: string) {
    const stream = await this.prisma.stream.findUnique({
      where: { id: streamId },
      select: { hostId: true, status: true, ...SHOWCASE_COLUMNS },
    });
    if (!stream || stream.status !== StreamStatus.LIVE)
      throw new NotFoundException('This live has ended');
    if (stream.hostId !== hostId) {
      throw new ForbiddenException({
        message: 'Only the host can show products',
        code: 'NOT_HOST',
      });
    }
    return stream;
  }

  // One of the host's own products that buyers may see and buy now: not sold
  // out (it can't be shown), not hidden, and the host selling.
  private async showable(productId: string, hostId: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, sellerId: hostId },
      select: {
        ...SHOWCASE_PRODUCT_SELECT,
        status: true,
        hiddenAt: true,
        seller: { select: { status: true, user: { select: { status: true } } } },
      },
    });
    if (
      !product ||
      product.status === ProductStatus.DELETED ||
      product.status === ProductStatus.REMOVED
    ) {
      throw new NotFoundException(PRODUCT_NOT_FOUND);
    }
    if (
      product.seller.status !== SellerStatus.APPROVED ||
      product.seller.user.status !== UserStatus.ACTIVE
    ) {
      throw new ForbiddenException({
        message: "You can't show products while your shop is paused",
        code: 'NOT_SELLING',
      });
    }
    if (product.hiddenAt) {
      throw new BadRequestException({
        message: "The Mela team hid this product, so it can't be shown",
        code: 'PRODUCT_HIDDEN',
      });
    }
    if (product.status === ProductStatus.SOLD_OUT) {
      throw new BadRequestException({
        message: "It's sold out - mark it back in stock to show it",
        code: 'PRODUCT_SOLD_OUT',
      });
    }
    return product;
  }

  // Not blocked either way with the host, and allowed to watch a followers' or friends' live.
  private async assertMayWatch(
    stream: { id: string; hostId: string; visibility: StreamVisibility },
    userId: string | undefined,
  ) {
    if (userId && userId !== stream.hostId) {
      if (await this.social.isBlockedEitherWay(userId, stream.hostId)) {
        throw new NotFoundException('This live has ended');
      }
    }
    if (!(await this.streams.canWatch(stream, userId))) {
      throw new ForbiddenException({ message: 'This live is private', code: 'LIVE_RESTRICTED' });
    }
  }
}

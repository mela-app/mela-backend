import { Injectable } from '@nestjs/common';
import { Prisma, ProductStatus, SellerStatus, UserStatus } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { SocialService } from '../social/social.service';
import { ListStreamsQueryDto } from '../streams/dto/list-streams.dto';
import { StreamsService } from '../streams/streams.service';
import { ShopFeedQueryDto, ShopSearchQueryDto } from './dto/shop-feed.dto';
import { BUYER_VISIBLE, IN_SHOP_STATUSES } from './product-rules';
import {
  decodeFeedCursor,
  decodeOffset,
  encodeFeedCursor,
  encodeOffset,
  FEED_PAGE_SIZE,
  FeedCursor,
  fuzzyWord,
  likeContains,
  likeStartsWith,
  limitRuns,
  LIVE_ROW_MAX,
  SEARCH_MAX_OFFSET,
  searchWords,
  SearchSort,
  SHOPS_SEARCH_MAX,
  WORD_SIMILARITY_THRESHOLD,
} from './product-search';
import {
  CARD_SELECT,
  cardView,
  FEED_CARD_SELECT,
  FeedCardRow,
  feedCardView,
  PERSON,
  sellerView,
} from './product-views';

// Lives looked at for the "Live shopping now" row, best first.
const LIVE_ROW_LIVES = 50;

// A raw query's text for a Prisma enum value.
const asEnum = (value: string, type: string) =>
  Prisma.sql`CAST(${value} AS ${Prisma.raw(`"${type}"`)})`;

/**
 * The Shopping tab (docs/features/shop.md, phase 3): the feed, product search,
 * the "Live shopping now" row and shop search. Everything here shows only what
 * buyers may see (BUYER_VISIBLE) and nothing from someone blocked either way.
 */
@Injectable()
export class ShopFeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly social: SocialService,
    private readonly streams: StreamsService,
  ) {}

  /**
   * Products for the Shopping tab, a page at a time: from sellers live now
   * first, then everyone's, newest first, no seller more than twice in a row.
   * A seller going live or ending meanwhile can repeat a product across pages;
   * the app skips ones it already shows.
   */
  async feed(viewerId: string | undefined, query: ShopFeedQueryDto) {
    const position = decodeFeedCursor(query.cursor);
    const [liveHosts, blocked] = await Promise.all([
      this.streams.liveHostIds(viewerId),
      this.blockedIds(viewerId),
    ]);
    const liveIds = [...liveHosts.keys()];
    const base: Prisma.ProductWhereInput = {
      ...BUYER_VISIBLE,
      ...(query.category ? { category: query.category } : {}),
    };

    let rows: FeedCardRow[] = [];
    let next: FeedCursor | null = null;
    if (position.phase === 'live' && liveIds.length > 0) {
      // Live sellers are never blocked ones: liveHostIds leaves them out.
      const live = await this.prisma.product.findMany({
        where: {
          ...base,
          sellerId: { in: liveIds },
          ...(position.before ? { id: { lt: position.before } } : {}),
        },
        orderBy: { id: 'desc' },
        take: FEED_PAGE_SIZE + 1,
        select: FEED_CARD_SELECT,
      });
      rows = live.slice(0, FEED_PAGE_SIZE);
      if (live.length > FEED_PAGE_SIZE) next = { phase: 'live', before: rows[rows.length - 1].id };
    }
    if (next === null) {
      const room = FEED_PAGE_SIZE - rows.length;
      const skip = [...liveIds, ...blocked];
      const before = position.phase === 'rest' ? position.before : undefined;
      const rest = await this.prisma.product.findMany({
        where: {
          ...base,
          ...(skip.length > 0 ? { sellerId: { notIn: skip } } : {}),
          ...(before ? { id: { lt: before } } : {}),
        },
        orderBy: { id: 'desc' },
        take: room + 1,
        select: FEED_CARD_SELECT,
      });
      const shown = rest.slice(0, room);
      rows = [...rows, ...shown];
      if (rest.length > room) {
        next = { phase: 'rest', before: shown.length > 0 ? shown[shown.length - 1].id : before };
      }
    }
    return {
      items: limitRuns(rows, (row) => row.sellerId).map((row) => feedCardView(row, liveHosts)),
      nextCursor: next ? encodeFeedCursor(next) : null,
    };
  }

  /**
   * Product search: words match the name, caption, tags, description, shop,
   * city or seller - parts of words and small spelling mistakes too. Filters
   * alone browse. Best match first unless another order is asked for.
   */
  async search(viewerId: string | undefined, query: ShopSearchQueryDto) {
    const words = searchWords(query.q);
    const sort: SearchSort = query.sort ?? (words.length > 0 ? 'relevance' : 'newest');
    const offset = decodeOffset(query.cursor);
    const [liveHosts, blocked] = await Promise.all([
      this.streams.liveHostIds(viewerId),
      this.blockedIds(viewerId),
    ]);
    if (query.liveNow && liveHosts.size === 0) return { items: [], nextCursor: null };

    const conditions: Prisma.Sql[] = [
      Prisma.sql`p."status" IN (${Prisma.join(IN_SHOP_STATUSES.map((status) => asEnum(status, 'ProductStatus')))})`,
      Prisma.sql`p."hiddenAt" IS NULL`,
      Prisma.sql`s."status" = ${asEnum(SellerStatus.APPROVED, 'SellerStatus')}`,
      Prisma.sql`u."status" = ${asEnum(UserStatus.ACTIVE, 'UserStatus')}`,
      // Every word must match, exactly or nearly.
      ...words.map((word) =>
        fuzzyWord(word)
          ? Prisma.sql`(p."searchText" LIKE ${likeContains(word)} OR ${word} <% p."searchText")`
          : Prisma.sql`p."searchText" LIKE ${likeContains(word)}`,
      ),
    ];
    if (query.category)
      conditions.push(Prisma.sql`p."category" = ${asEnum(query.category, 'ProductCategory')}`);
    if (query.condition) {
      conditions.push(Prisma.sql`p."condition" = ${asEnum(query.condition, 'ProductCondition')}`);
    }
    if (query.minPrice !== undefined)
      conditions.push(Prisma.sql`p."priceMinor" >= ${query.minPrice}`);
    if (query.maxPrice !== undefined)
      conditions.push(Prisma.sql`p."priceMinor" <= ${query.maxPrice}`);
    if (query.inStock)
      conditions.push(Prisma.sql`p."status" = ${asEnum(ProductStatus.ACTIVE, 'ProductStatus')}`);
    // Part of the name is enough: "addis" finds Addis Ababa.
    if (query.city)
      conditions.push(Prisma.sql`s."city" ILIKE ${likeContains(query.city.toLowerCase())}`);
    if (query.liveNow)
      conditions.push(Prisma.sql`p."sellerId" IN (${Prisma.join([...liveHosts.keys()])})`);
    if (blocked.length > 0)
      conditions.push(Prisma.sql`p."sellerId" NOT IN (${Prisma.join(blocked)})`);

    const text = words.join(' ');
    const order: Record<SearchSort, Prisma.Sql> = {
      relevance:
        words.length === 0
          ? Prisma.sql`p."id" DESC`
          : Prisma.sql`(
              ts_rank(to_tsvector('simple', p."searchText"), plainto_tsquery('simple', ${text}))
              + 2 * word_similarity(${text}, lower(p."title"))
              + word_similarity(${text}, p."searchText")
              + CASE WHEN lower(p."title") LIKE ${likeStartsWith(text)} THEN 1 ELSE 0 END
            ) DESC, p."id" DESC`,
      newest: Prisma.sql`p."id" DESC`,
      price_asc: Prisma.sql`p."priceMinor" ASC, p."id" DESC`,
      price_desc: Prisma.sql`p."priceMinor" DESC, p."id" DESC`,
    };
    const found = await this.withWordThreshold(
      words.some(fuzzyWord),
      (db) =>
        db.$queryRaw<{ id: string }[]>`
        SELECT p."id"
        FROM "products" p
        JOIN "seller_profiles" s ON s."userId" = p."sellerId"
        JOIN "users" u ON u."id" = p."sellerId"
        WHERE ${Prisma.join(conditions, ' AND ')}
        ORDER BY ${order[sort]}
        LIMIT ${FEED_PAGE_SIZE + 1} OFFSET ${offset}`,
    );
    const ids = found.slice(0, FEED_PAGE_SIZE).map((row) => row.id);
    const rows = ids.length
      ? await this.prisma.product.findMany({ where: { id: { in: ids } }, select: FEED_CARD_SELECT })
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const more = found.length > FEED_PAGE_SIZE && offset + FEED_PAGE_SIZE < SEARCH_MAX_OFFSET;
    return {
      items: ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [feedCardView(row, liveHosts)] : [];
      }),
      nextCursor: more ? encodeOffset(offset + FEED_PAGE_SIZE) : null,
    };
  }

  /**
   * "Live shopping now": sellers live right now that this viewer may watch, in
   * the live list's order, each with the product they're showing right now as
   * the picture (`showing`) - or, with none up, their newest.
   */
  async liveRow(viewerId: string | undefined) {
    const lives = await this.streams.listLive(
      { page: 1, limit: LIVE_ROW_LIVES } as ListStreamsQueryDto,
      viewerId,
    );
    const hostIds = lives.items.map((live) => live.host.id);
    if (hostIds.length === 0) return { items: [] };
    const visible = { status: { in: [...IN_SHOP_STATUSES] }, hiddenAt: null };
    const [sellers, showcases] = await Promise.all([
      this.prisma.sellerProfile.findMany({
        where: {
          userId: { in: hostIds },
          status: SellerStatus.APPROVED,
          user: { status: UserStatus.ACTIVE },
        },
        select: {
          userId: true,
          shopName: true,
          city: true,
          user: { select: PERSON },
          products: { where: visible, orderBy: { id: 'desc' }, take: 1, select: CARD_SELECT },
          _count: { select: { products: { where: visible } } },
        },
      }),
      // What each live has up now; only the host's own product still for sale counts.
      this.prisma.stream.findMany({
        where: { id: { in: lives.items.map((live) => live.id) }, showcaseProductId: { not: null } },
        select: {
          id: true,
          hostId: true,
          showcaseProduct: { select: { ...CARD_SELECT, sellerId: true, hiddenAt: true } },
        },
      }),
    ]);
    const byHost = new Map(sellers.map((seller) => [seller.userId, seller]));
    const showing = new Map(
      showcases.flatMap((stream) => {
        const product = stream.showcaseProduct;
        const forSale =
          product &&
          product.sellerId === stream.hostId &&
          product.hiddenAt === null &&
          (IN_SHOP_STATUSES as readonly string[]).includes(product.status);
        return forSale ? [[stream.id, product] as const] : [];
      }),
    );
    const items = lives.items.flatMap((live) => {
      const seller = byHost.get(live.host.id);
      // A shop with nothing to show isn't live shopping.
      if (!seller || seller.products.length === 0) return [];
      const shown = showing.get(live.id);
      return [
        {
          live: {
            id: live.id,
            title: live.title,
            thumbnailUrl: live.thumbnailUrl,
            viewerCount: live.viewerCount,
            paused: live.paused,
          },
          seller: sellerView(seller),
          product: cardView(shown ?? seller.products[0]),
          showing: shown !== undefined,
          productCount: seller._count.products,
        },
      ];
    });
    return { items: items.slice(0, LIVE_ROW_MAX) };
  }

  /** Shops by name (nearly is enough), username or the seller's name. */
  async searchShops(viewerId: string | undefined, q: string) {
    const text = q.toLowerCase();
    const [liveHosts, blocked] = await Promise.all([
      this.streams.liveHostIds(viewerId),
      this.blockedIds(viewerId),
    ]);
    const like = likeContains(text);
    const fuzzy = fuzzyWord(text);
    const found = await this.withWordThreshold(
      fuzzy,
      (db) =>
        db.$queryRaw<{ userId: string }[]>`
        SELECT s."userId"
        FROM "seller_profiles" s
        JOIN "users" u ON u."id" = s."userId"
        WHERE s."status" = ${asEnum(SellerStatus.APPROVED, 'SellerStatus')}
          AND u."status" = ${asEnum(UserStatus.ACTIVE, 'UserStatus')}
          ${blocked.length > 0 ? Prisma.sql`AND s."userId" NOT IN (${Prisma.join(blocked)})` : Prisma.empty}
          AND (
            s."shopName" ILIKE ${like} OR u."username" ILIKE ${like} OR u."displayName" ILIKE ${like}
            ${fuzzy ? Prisma.sql`OR ${text} <% s."shopName"` : Prisma.empty}
          )
        ORDER BY (lower(s."shopName") LIKE ${likeStartsWith(text)}) DESC,
          word_similarity(${text}, s."shopName") DESC,
          s."shopName" ASC
        LIMIT ${SHOPS_SEARCH_MAX}`,
    );
    const ids = found.map((row) => row.userId);
    if (ids.length === 0) return { items: [] };
    const sellers = await this.prisma.sellerProfile.findMany({
      where: { userId: { in: ids } },
      select: {
        userId: true,
        shopName: true,
        city: true,
        category: true,
        user: { select: PERSON },
        _count: {
          select: {
            products: { where: { status: { in: [...IN_SHOP_STATUSES] }, hiddenAt: null } },
          },
        },
      },
    });
    const byId = new Map(sellers.map((seller) => [seller.userId, seller]));
    return {
      items: ids.flatMap((id) => {
        const seller = byId.get(id);
        if (!seller) return [];
        return [
          {
            ...sellerView(seller),
            category: seller.category,
            productCount: seller._count.products,
            liveId: liveHosts.get(id) ?? null,
          },
        ];
      }),
    };
  }

  private blockedIds(viewerId: string | undefined): Promise<string[]> {
    return viewerId ? this.social.blockedEitherWayUserIds(viewerId) : Promise.resolve([]);
  }

  /**
   * Runs a query with how alike words must be for `<%` set for it alone
   * (SET LOCAL lasts to the end of the transaction). Without fuzzy words no
   * transaction is needed.
   */
  private withWordThreshold<T>(
    fuzzy: boolean,
    run: (db: Pick<Prisma.TransactionClient, '$queryRaw'>) => Promise<T>,
  ): Promise<T> {
    if (!fuzzy) return run(this.prisma);
    return this.prisma.$transaction(async (tx) => {
      // A constant from the code, never input.
      await tx.$executeRawUnsafe(
        `SET LOCAL pg_trgm.word_similarity_threshold = ${WORD_SIMILARITY_THRESHOLD}`,
      );
      return run(tx);
    });
  }
}

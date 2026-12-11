import { ProductCategory, ProductCondition, ProductStatus, SellerStatus } from '@prisma/client';
import { decodeFeedCursor, decodeOffset, encodeFeedCursor, encodeOffset } from './product-search';
import { ShopFeedService } from './shop-feed.service';

// Time-ordered ids, as UUIDv7 are: a higher number is newer.
const pid = (n: number) => `0193a4b2-0000-7000-8000-${String(n).padStart(12, '0')}`;

function card(n: number, sellerId: string) {
  return {
    id: pid(n),
    title: `Product ${n}`,
    caption: null,
    priceMinor: 10_000,
    currency: 'ETB',
    category: ProductCategory.SHOES,
    condition: ProductCondition.NEW,
    stock: null,
    status: ProductStatus.ACTIVE,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    photos: [{ url: `https://cdn/${n}.jpg` }],
    _count: { photos: 1 },
    sellerId,
    seller: {
      shopName: `Shop ${sellerId}`,
      city: 'Addis Ababa',
      user: { id: sellerId, username: sellerId, displayName: sellerId, avatarUrl: null },
    },
  };
}

// The SQL text of a $queryRaw call, its values in place of the ?s.
function sqlOf(call: unknown[]): { text: string; values: unknown[] } {
  const sql = call[0] as { strings?: readonly string[]; values?: unknown[] } & readonly string[];
  // Called as a tagged template: strings first, each value after.
  const strings: readonly string[] = Array.isArray(sql) ? sql : (sql.strings ?? []);
  const values = call.slice(1);
  const flat: unknown[] = [];
  const texts: string[] = [];
  const walk = (value: unknown) => {
    if (value && typeof value === 'object' && 'strings' in value && 'values' in value) {
      const nested = value as { strings: string[]; values: unknown[] };
      texts.push(nested.strings.join('?'));
      nested.values.forEach(walk);
    } else {
      flat.push(value);
    }
  };
  values.forEach(walk);
  return { text: [strings.join('?'), ...texts].join(' | '), values: flat };
}

describe('ShopFeedService', () => {
  const prisma = {
    product: { findMany: jest.fn() },
    sellerProfile: { findMany: jest.fn() },
    stream: { findMany: jest.fn() },
    $queryRaw: jest.fn(),
    $executeRawUnsafe: jest.fn(),
    $transaction: jest.fn(),
  };
  const social = { blockedEitherWayUserIds: jest.fn() };
  const streams = { liveHostIds: jest.fn(), listLive: jest.fn() };
  const service = () => new ShopFeedService(prisma as never, social as never, streams as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((work: (tx: typeof prisma) => unknown) => work(prisma));
    social.blockedEitherWayUserIds.mockResolvedValue([]);
    streams.liveHostIds.mockResolvedValue(new Map());
    prisma.stream.findMany.mockResolvedValue([]);
    prisma.$queryRaw.mockResolvedValue([]);
    prisma.product.findMany.mockResolvedValue([]);
  });

  describe('feed', () => {
    it("shows live sellers' products first, then fills the page with everyone else's", async () => {
      streams.liveHostIds.mockResolvedValue(new Map([['live', 'stream-1']]));
      prisma.product.findMany
        .mockResolvedValueOnce([card(90, 'live'), card(80, 'live')])
        .mockResolvedValueOnce(Array.from({ length: 19 }, (_, i) => card(70 - i, `s${i}`)));

      const page = await service().feed(undefined, {});

      const [live, rest] = prisma.product.findMany.mock.calls.map((call) => call[0]);
      expect(live.where.sellerId).toEqual({ in: ['live'] });
      expect(rest.where.sellerId).toEqual({ notIn: ['live'] });
      expect(rest.take).toBe(19);
      expect(page.items).toHaveLength(20);
      expect(page.items[0]).toMatchObject({
        id: pid(90),
        liveId: 'stream-1',
        coverUrl: 'https://cdn/90.jpg',
      });
      expect(page.items[2].liveId).toBeNull();
      // 18 of the rest shown, so the next page continues after the last.
      expect(decodeFeedCursor(page.nextCursor!)).toEqual({ phase: 'rest', before: pid(53) });
    });

    it('stays among live sellers while they have more', async () => {
      streams.liveHostIds.mockResolvedValue(new Map([['live', 'stream-1']]));
      prisma.product.findMany.mockResolvedValueOnce(
        Array.from({ length: 21 }, (_, i) => card(100 - i, 'live')),
      );

      const page = await service().feed(undefined, {});

      expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
      expect(page.items).toHaveLength(20);
      expect(decodeFeedCursor(page.nextCursor!)).toEqual({ phase: 'live', before: pid(81) });
    });

    it("continues after the cursor, leaving out blocked people's products", async () => {
      social.blockedEitherWayUserIds.mockResolvedValue(['blocked']);
      prisma.product.findMany.mockResolvedValueOnce([card(10, 'a')]);

      const page = await service().feed('viewer', {
        category: ProductCategory.SHOES,
        cursor: encodeFeedCursor({ phase: 'rest', before: pid(50) }),
      });

      const where = prisma.product.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({
        category: ProductCategory.SHOES,
        sellerId: { notIn: ['blocked'] },
        id: { lt: pid(50) },
        hiddenAt: null,
        seller: { status: SellerStatus.APPROVED },
      });
      expect(page.nextCursor).toBeNull();
    });

    it('shows no seller more than twice in a row', async () => {
      prisma.product.findMany.mockResolvedValueOnce([
        card(9, 'a'),
        card(8, 'a'),
        card(7, 'a'),
        card(6, 'b'),
      ]);
      const page = await service().feed(undefined, {});
      expect(page.items.map((item) => item.seller.userId)).toEqual(['a', 'a', 'b', 'a']);
    });
  });

  describe('search', () => {
    it('matches every word, nearly for longer ones, with the threshold set for the query alone', async () => {
      prisma.$queryRaw.mockResolvedValue([{ id: pid(2) }, { id: pid(1) }]);
      prisma.product.findMany.mockResolvedValue([card(1, 'a'), card(2, 'b')]);

      const page = await service().search('viewer', { q: 'Addidas 40' });

      expect(prisma.$executeRawUnsafe).toHaveBeenCalledWith(
        'SET LOCAL pg_trgm.word_similarity_threshold = 0.45',
      );
      const { text, values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(text).toContain('<% p."searchText"');
      expect(values).toEqual(expect.arrayContaining(['%addidas%', 'addidas', '%40%']));
      // "40" is too short to compare by trigrams: it must appear as it is.
      expect(values).not.toContain('40');
      expect(text).toContain('word_similarity');
      // In the order search ranked them.
      expect(page.items.map((item) => item.id)).toEqual([pid(2), pid(1)]);
      expect(page.nextCursor).toBeNull();
    });

    it('browses by filters alone, newest first, with no transaction', async () => {
      social.blockedEitherWayUserIds.mockResolvedValue(['blocked']);

      await service().search('viewer', {
        category: ProductCategory.SHOES,
        condition: ProductCondition.USED,
        minPrice: 10_000,
        maxPrice: 50_000,
        inStock: true,
        city: 'Adama',
      });

      expect(prisma.$transaction).not.toHaveBeenCalled();
      const { text, values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(text).toContain('p."priceMinor" >=');
      expect(text).toContain('p."priceMinor" <=');
      expect(text).toContain('s."city" ILIKE');
      expect(text).toContain('NOT IN');
      expect(text).toContain('p."id" DESC');
      expect(text).not.toContain('word_similarity');
      expect(values).toEqual(
        expect.arrayContaining(['SHOES', 'USED', 10_000, 50_000, '%adama%', 'blocked', 'ACTIVE']),
      );
    });

    it('sorts by price when asked', async () => {
      await service().search(undefined, { q: 'shoes', sort: 'price_asc' });
      expect(sqlOf(prisma.$queryRaw.mock.calls[0]).text).toContain('p."priceMinor" ASC');
    });

    it('finds nothing live when no one is live, without searching', async () => {
      const page = await service().search(undefined, { q: 'shoes', liveNow: true });
      expect(page).toEqual({ items: [], nextCursor: null });
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('pages by offset until the cap', async () => {
      prisma.$queryRaw.mockResolvedValue(Array.from({ length: 21 }, (_, i) => ({ id: pid(i) })));
      const page = await service().search(undefined, { q: 'shoes', cursor: encodeOffset(20) });
      expect(decodeOffset(page.nextCursor!)).toBe(40);

      const last = await service().search(undefined, { q: 'shoes', cursor: encodeOffset(980) });
      expect(last.nextCursor).toBeNull();
    });

    it('skips a product that went away between the search and loading it', async () => {
      prisma.$queryRaw.mockResolvedValue([{ id: pid(2) }, { id: pid(1) }]);
      prisma.product.findMany.mockResolvedValue([card(1, 'a')]);
      const page = await service().search(undefined, { q: 'shoes' });
      expect(page.items.map((item) => item.id)).toEqual([pid(1)]);
    });
  });

  describe('live row', () => {
    const live = (id: string, hostId: string) => ({
      id,
      title: `Live ${id}`,
      thumbnailUrl: null,
      viewerCount: 12,
      paused: false,
      host: { id: hostId },
    });

    it("keeps the live list's order and only shops with something to show", async () => {
      streams.listLive.mockResolvedValue({
        items: [live('l1', 'a'), live('l2', 'not-seller'), live('l3', 'b'), live('l4', 'empty')],
      });
      // A seller's row: the shop, their newest product, how many they have.
      const shop = (id: string, newest: number | null, count: number) => {
        const { seller, ...rest } = card(newest ?? 0, id);
        const product = { ...rest, sellerId: undefined };
        return {
          userId: id,
          ...seller,
          products: newest ? [product] : [],
          _count: { products: count },
        };
      };
      prisma.sellerProfile.findMany.mockResolvedValue([
        shop('b', 5, 3),
        shop('a', 6, 1),
        shop('empty', null, 0),
      ]);

      const row = await service().liveRow('viewer');

      expect(streams.listLive).toHaveBeenCalledWith({ page: 1, limit: 50 }, 'viewer');
      expect(
        row.items.map((item) => [item.live.id, item.seller.userId, item.productCount]),
      ).toEqual([
        ['l1', 'a', 1],
        ['l3', 'b', 3],
      ]);
      expect(row.items[1].product.coverUrl).toBe('https://cdn/5.jpg');
      expect(row.items.map((item) => item.showing)).toEqual([false, false]);
    });

    it("pictures the product on screen, unless it isn't the host's or isn't for sale", async () => {
      streams.listLive.mockResolvedValue({
        items: [live('l1', 'a'), live('l2', 'b'), live('l3', 'c')],
      });
      const shop = (id: string) => {
        const { seller, ...rest } = card(1, id);
        return { userId: id, ...seller, products: [rest], _count: { products: 2 } };
      };
      prisma.sellerProfile.findMany.mockResolvedValue([shop('a'), shop('b'), shop('c')]);
      // A product row as the live's showcase reads it: no seller block.
      const bare = (n: number, sellerId: string) => {
        const row: Partial<ReturnType<typeof card>> = card(n, sellerId);
        delete row.seller;
        return row;
      };
      const shownA = bare(7, 'a');
      const hidden = bare(8, 'b');
      const someoneElses = bare(9, 'x');
      prisma.stream.findMany.mockResolvedValue([
        { id: 'l1', hostId: 'a', showcaseProduct: { ...shownA, hiddenAt: null } },
        { id: 'l2', hostId: 'b', showcaseProduct: { ...hidden, hiddenAt: new Date() } },
        { id: 'l3', hostId: 'c', showcaseProduct: { ...someoneElses, hiddenAt: null } },
      ]);

      const row = await service().liveRow('viewer');

      expect(row.items.map((item) => [item.product.coverUrl, item.showing])).toEqual([
        ['https://cdn/7.jpg', true],
        ['https://cdn/1.jpg', false],
        ['https://cdn/1.jpg', false],
      ]);
    });

    it('is empty with no one live', async () => {
      streams.listLive.mockResolvedValue({ items: [] });
      expect(await service().liveRow(undefined)).toEqual({ items: [] });
      expect(prisma.sellerProfile.findMany).not.toHaveBeenCalled();
    });
  });

  describe('shop search', () => {
    it('finds shops nearly by name, in the order found, marking who is live', async () => {
      streams.liveHostIds.mockResolvedValue(new Map([['b', 'stream-9']]));
      social.blockedEitherWayUserIds.mockResolvedValue(['blocked']);
      prisma.$queryRaw.mockResolvedValue([{ userId: 'b' }, { userId: 'a' }]);
      prisma.sellerProfile.findMany.mockResolvedValue(
        ['a', 'b'].map((id) => ({
          userId: id,
          ...card(1, id).seller,
          category: ProductCategory.SHOES,
          _count: { products: 2 },
        })),
      );

      const result = await service().searchShops('viewer', 'Abebe');

      const { text, values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(text).toContain('<% s."shopName"');
      expect(values).toEqual(expect.arrayContaining(['%abebe%', 'blocked']));
      expect(result.items.map((shop) => [shop.userId, shop.liveId])).toEqual([
        ['b', 'stream-9'],
        ['a', null],
      ]);
    });
  });
});

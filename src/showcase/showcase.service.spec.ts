import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  ProductStatus,
  SellerStatus,
  StreamStatus,
  StreamVisibility,
  UserStatus,
} from '@prisma/client';
import { DomainEvents } from '../common/events/domain-events';
import { PrismaService } from '../common/prisma/prisma.service';
import { SocialService } from '../social/social.service';
import { StreamsService } from '../streams/streams.service';
import { showcaseView } from './showcase-view';
import { ShowcaseService } from './showcase.service';

const HOST = 'host-1';
const VIEWER = 'viewer-1';
const STREAM = 's1';
const PRODUCT = 'p1';

const productRow = (fields: object = {}) => ({
  id: PRODUCT,
  title: 'Red shoes',
  caption: 'Size 40',
  priceMinor: 150000,
  currency: 'ETB',
  stock: 3,
  photos: [{ url: 'https://cdn/a.jpg' }, { url: 'https://cdn/b.jpg' }],
  status: ProductStatus.ACTIVE,
  hiddenAt: null,
  seller: { status: SellerStatus.APPROVED, user: { status: UserStatus.ACTIVE } },
  ...fields,
});

describe('showcaseView', () => {
  it('keeps the photo shown inside the product photos', () => {
    const columns = {
      showcaseProductId: PRODUCT,
      showcasePhoto: 7,
      showcaseMinimized: true,
      showcaseX: 0.2,
      showcaseY: 0.1,
    };
    expect(showcaseView(columns, productRow())).toEqual({
      product: {
        id: PRODUCT,
        title: 'Red shoes',
        caption: 'Size 40',
        priceMinor: 150000,
        currency: 'ETB',
        stock: 3,
        photos: ['https://cdn/a.jpg', 'https://cdn/b.jpg'],
      },
      photo: 1,
      minimized: true,
      x: 0.2,
      y: 0.1,
    });
  });
});

describe('ShowcaseService', () => {
  const prisma = {
    stream: { findUnique: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    product: { findFirst: jest.fn(), findUnique: jest.fn() },
    liveProduct: { upsert: jest.fn(), count: jest.fn(), findMany: jest.fn(), findFirst: jest.fn() },
    productWant: {
      createMany: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn(),
      groupBy: jest.fn(),
    },
    $transaction: jest.fn((operations: Promise<unknown>[]) => Promise.all(operations)),
  };
  const streams = { canWatch: jest.fn() };
  const social = { isBlockedEitherWay: jest.fn(), blockedEitherWayUserIds: jest.fn() };
  const events = { emit: jest.fn() };
  const service = () =>
    new ShowcaseService(
      prisma as unknown as PrismaService,
      streams as unknown as StreamsService,
      social as unknown as SocialService,
      events as never,
    );

  const live = (fields: object = {}) =>
    prisma.stream.findUnique.mockResolvedValue({
      id: STREAM,
      hostId: HOST,
      status: StreamStatus.LIVE,
      visibility: StreamVisibility.PUBLIC,
      showcaseProductId: null,
      showcasePhoto: 0,
      showcaseMinimized: false,
      showcaseX: 0.04,
      showcaseY: 0.06,
      ...fields,
    });

  beforeEach(() => {
    jest.clearAllMocks();
    live();
    prisma.product.findFirst.mockResolvedValue(productRow());
    prisma.product.findUnique.mockResolvedValue({ title: 'Red shoes' });
    prisma.stream.updateMany.mockResolvedValue({ count: 1 });
    prisma.liveProduct.upsert.mockResolvedValue({});
    prisma.liveProduct.count.mockResolvedValue(1);
    streams.canWatch.mockResolvedValue(true);
    social.isBlockedEitherWay.mockResolvedValue(false);
    social.blockedEitherWayUserIds.mockResolvedValue([]);
  });

  describe('showing a product', () => {
    it('puts it up for everyone at its cover, adds it to the live list, and records it', async () => {
      live({ showcaseX: 0.3, showcaseY: 0.2, showcasePhoto: 1, showcaseMinimized: true });

      const state = await service().set(STREAM, HOST, { productId: PRODUCT });

      expect(state.showcase).toMatchObject({ photo: 0, minimized: false, x: 0.3, y: 0.2 });
      expect(state.shownCount).toBe(1);
      expect(prisma.stream.updateMany).toHaveBeenCalledWith({
        where: { id: STREAM, status: StreamStatus.LIVE },
        data: {
          showcaseProductId: PRODUCT,
          showcasePhoto: 0,
          showcaseMinimized: false,
          showcaseX: 0.3,
          showcaseY: 0.2,
        },
      });
      expect(prisma.liveProduct.upsert).toHaveBeenCalled();
      expect(events.emit).toHaveBeenCalledWith(
        DomainEvents.ShowcaseChanged,
        expect.objectContaining({
          streamId: STREAM,
          actorId: HOST,
          action: 'shown',
          product: { id: PRODUCT, title: 'Red shoes' },
        }),
      );
    });

    it('swiping, shrinking or moving the one up changes only that, and is not a new showing', async () => {
      live({ showcaseProductId: PRODUCT });

      const state = await service().set(STREAM, HOST, { photo: 1, minimized: true, x: 0.5 });

      expect(state.showcase).toMatchObject({ photo: 1, minimized: true, x: 0.5, y: 0.06 });
      expect(prisma.liveProduct.upsert).not.toHaveBeenCalled();
      const [, payload] = events.emit.mock.calls[0] as [string, { action?: string }];
      expect(payload.action).toBeUndefined();
    });

    it('a change with nothing up asks for a product first', async () => {
      await expect(service().set(STREAM, HOST, { photo: 1 })).rejects.toMatchObject({
        response: { code: 'SHOWCASE_EMPTY' },
      });
    });

    it('only the host, only in a live that is on', async () => {
      await expect(service().set(STREAM, VIEWER, { productId: PRODUCT })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      live({ status: StreamStatus.ENDED });
      await expect(service().set(STREAM, HOST, { productId: PRODUCT })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it("someone else's, deleted or removed products are not found", async () => {
      prisma.product.findFirst.mockResolvedValueOnce(null);
      await expect(service().set(STREAM, HOST, { productId: PRODUCT })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      prisma.product.findFirst.mockResolvedValueOnce(productRow({ status: ProductStatus.REMOVED }));
      await expect(service().set(STREAM, HOST, { productId: PRODUCT })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('sold out, hidden, or a paused shop cannot be shown', async () => {
      prisma.product.findFirst.mockResolvedValueOnce(
        productRow({ status: ProductStatus.SOLD_OUT }),
      );
      await expect(service().set(STREAM, HOST, { productId: PRODUCT })).rejects.toMatchObject({
        response: { code: 'PRODUCT_SOLD_OUT' },
      });
      prisma.product.findFirst.mockResolvedValueOnce(productRow({ hiddenAt: new Date() }));
      await expect(service().set(STREAM, HOST, { productId: PRODUCT })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      prisma.product.findFirst.mockResolvedValueOnce(
        productRow({
          seller: { status: SellerStatus.PAUSED, user: { status: UserStatus.ACTIVE } },
        }),
      );
      await expect(service().set(STREAM, HOST, { productId: PRODUCT })).rejects.toMatchObject({
        response: { code: 'NOT_SELLING' },
      });
      expect(prisma.stream.updateMany).not.toHaveBeenCalled();
    });

    it('a live that ended meanwhile is not written to', async () => {
      prisma.stream.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service().set(STREAM, HOST, { productId: PRODUCT })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(events.emit).not.toHaveBeenCalled();
    });
  });

  describe('taking it away', () => {
    it('clears it for everyone and records it', async () => {
      live({ showcaseProductId: PRODUCT });

      expect(await service().clear(STREAM, HOST)).toEqual({ showcase: null, shownCount: 1 });
      expect(prisma.stream.updateMany).toHaveBeenCalledWith({
        where: { id: STREAM, showcaseProductId: PRODUCT },
        data: { showcaseProductId: null },
      });
      expect(events.emit).toHaveBeenCalledWith(
        DomainEvents.ShowcaseChanged,
        expect.objectContaining({ showcase: null, action: 'unshown', actorId: HOST }),
      );
    });

    it('nothing up is a quiet success', async () => {
      await service().clear(STREAM, HOST);
      expect(prisma.stream.updateMany).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });
  });

  describe('on its own', () => {
    beforeEach(() => {
      prisma.stream.findMany.mockResolvedValue([
        { id: STREAM, hostId: HOST, showcaseProductId: PRODUCT },
      ]);
    });

    it('a product sold out, deleted, hidden or removed comes off the lives showing it', async () => {
      for (const run of [
        () =>
          service().onProductChanged({
            productId: PRODUCT,
            sellerId: HOST,
            change: 'sold_out',
            title: 'Red shoes',
          }),
        () =>
          service().onProductModerated({
            productId: PRODUCT,
            sellerId: HOST,
            actorId: 'staff',
            action: 'hide',
            title: 'Red shoes',
            reason: 'Blurry',
          }),
      ]) {
        events.emit.mockClear();
        await run();
        expect(events.emit).toHaveBeenCalledWith(
          DomainEvents.ShowcaseChanged,
          expect.objectContaining({
            showcase: null,
            actorId: null,
            action: 'unshown',
            reason: 'unavailable',
          }),
        );
      }
      expect(prisma.stream.updateMany).toHaveBeenCalledWith({
        where: { id: STREAM, showcaseProductId: PRODUCT },
        data: { showcaseProductId: null },
      });
    });

    it('a seller paused or revoked loses what their live shows', async () => {
      await service().onSellerDecided({
        userId: HOST,
        actorId: 'staff',
        decision: 'pause',
        shopName: 'Ana',
        reason: 'Checking',
      });
      expect(prisma.stream.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { hostId: HOST, showcaseProductId: { not: null }, status: StreamStatus.LIVE },
        }),
      );
      expect(events.emit).toHaveBeenCalled();
    });

    it('the host showing another meanwhile keeps it', async () => {
      prisma.stream.updateMany.mockResolvedValueOnce({ count: 0 });
      await service().onProductChanged({
        productId: PRODUCT,
        sellerId: HOST,
        change: 'deleted',
        title: 'Red shoes',
      });
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('an edit shows the new name, price and photos to everyone', async () => {
      prisma.stream.findMany.mockResolvedValueOnce([
        {
          id: STREAM,
          hostId: HOST,
          showcaseProductId: PRODUCT,
          showcasePhoto: 0,
          showcaseMinimized: false,
          showcaseX: 0.04,
          showcaseY: 0.06,
        },
      ]);
      prisma.product.findFirst.mockResolvedValueOnce(productRow({ title: 'Blue shoes' }));
      await service().onProductChanged({
        productId: PRODUCT,
        sellerId: HOST,
        change: 'updated',
        title: 'Blue shoes',
      });
      const [, payload] = events.emit.mock.calls[0] as [
        string,
        { showcase: { product: { title: string } }; action?: string },
      ];
      expect(payload.showcase.product.title).toBe('Blue shoes');
      expect(payload.action).toBeUndefined();
    });
  });

  describe('"I want this"', () => {
    beforeEach(() => {
      prisma.liveProduct.findFirst.mockResolvedValue({ product: { title: 'Red shoes' } });
      prisma.productWant.createMany.mockResolvedValue({ count: 1 });
      prisma.productWant.count.mockResolvedValue(4);
    });

    it('counts once and tells the seller how many want it', async () => {
      expect(await service().want(STREAM, PRODUCT, VIEWER)).toEqual({ wanted: true });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.ProductWanted, {
        streamId: STREAM,
        productId: PRODUCT,
        sellerId: HOST,
        userId: VIEWER,
        title: 'Red shoes',
        count: 4,
      });
    });

    it('again is a quiet success', async () => {
      prisma.productWant.createMany.mockResolvedValueOnce({ count: 0 });
      expect(await service().want(STREAM, PRODUCT, VIEWER)).toEqual({ wanted: true });
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('only for a product this live showed that is still for sale', async () => {
      prisma.liveProduct.findFirst.mockResolvedValueOnce(null);
      await expect(service().want(STREAM, PRODUCT, VIEWER)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('not the host, nobody blocked, nobody kept out of a private live', async () => {
      await expect(service().want(STREAM, PRODUCT, HOST)).rejects.toMatchObject({
        response: { code: 'OWN_PRODUCT' },
      });
      social.isBlockedEitherWay.mockResolvedValueOnce(true);
      await expect(service().want(STREAM, PRODUCT, VIEWER)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      streams.canWatch.mockResolvedValueOnce(false);
      await expect(service().want(STREAM, PRODUCT, VIEWER)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.productWant.createMany).not.toHaveBeenCalled();
    });
  });

  describe('the live list', () => {
    const card = {
      id: PRODUCT,
      title: 'Red shoes',
      caption: null,
      priceMinor: 150000,
      currency: 'ETB',
      category: 'SHOES',
      condition: 'NEW',
      stock: null,
      status: ProductStatus.ACTIVE,
      createdAt: new Date('2026-12-11T08:00:00Z'),
      photos: [{ url: 'https://cdn/a.jpg' }],
      _count: { photos: 1 },
    };
    const shownAt = new Date('2026-12-13T10:00:00Z');

    beforeEach(() => {
      prisma.liveProduct.findMany.mockResolvedValue([{ lastShownAt: shownAt, product: card }]);
    });

    it('a viewer sees what was shown and what they want', async () => {
      prisma.productWant.findMany.mockResolvedValue([{ productId: PRODUCT }]);

      const { items } = await service().shown(STREAM, VIEWER);

      expect(items).toEqual([
        expect.objectContaining({
          id: PRODUCT,
          coverUrl: 'https://cdn/a.jpg',
          shownAt,
          wanted: true,
        }),
      ]);
      expect(items[0]).not.toHaveProperty('wantCount');
    });

    it('the host also sees how many want each', async () => {
      prisma.productWant.groupBy.mockResolvedValue([{ productId: PRODUCT, _count: { _all: 12 } }]);

      const { items } = await service().shown(STREAM, HOST);

      expect(items[0]).toMatchObject({ wanted: false, wantCount: 12 });
    });
  });

  describe('who wanted it, for the seller', () => {
    it("pages newest first, leaving out anyone blocked, and only the seller's own product", async () => {
      prisma.product.findFirst.mockResolvedValueOnce({ id: PRODUCT });
      social.blockedEitherWayUserIds.mockResolvedValueOnce(['blocked-1']);
      const rows = Array.from({ length: 31 }, (_, i) => ({
        id: `w${99 - i}`,
        createdAt: new Date(),
        streamId: STREAM,
        user: { id: `u${i}`, username: `u${i}`, displayName: 'U', avatarUrl: null },
        stream: { title: 'Shoe sale' },
      }));
      prisma.productWant.findMany.mockResolvedValueOnce(rows);

      const page = await service().wantsOf(PRODUCT, HOST, 'w100');

      expect(page.items).toHaveLength(30);
      expect(page.items[0]).toMatchObject({ streamTitle: 'Shoe sale', streamId: STREAM });
      expect(page.nextCursor).toBe('w70');
      expect(prisma.productWant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { productId: PRODUCT, userId: { notIn: ['blocked-1'] }, id: { lt: 'w100' } },
        }),
      );

      prisma.product.findFirst.mockResolvedValueOnce(null);
      await expect(service().wantsOf(PRODUCT, VIEWER)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});

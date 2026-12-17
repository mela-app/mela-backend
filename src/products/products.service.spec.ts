import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  BannedPhraseSeverity,
  ProductCategory,
  ProductCondition,
  ProductStatus,
  SellerPlan,
  SellerStatus,
  UserStatus,
} from '@prisma/client';
import { BannedPhrasesService } from '../chat/banned-phrases.service';
import { DomainEvents } from '../common/events/domain-events';
import { PrismaService } from '../common/prisma/prisma.service';
import { StorageProvider } from '../common/storage/storage-provider.interface';
import { SellersService } from '../sellers/sellers.service';
import { SocialService } from '../social/social.service';
import { productPhotoKey, SHOP_PAGE_SIZE } from './product-rules';
import { ProductsService } from './products.service';

describe('ProductsService', () => {
  const now = new Date('2026-12-11T10:00:00Z');
  const prisma = {
    sellerProfile: { findUnique: jest.fn() },
    product: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    productPhoto: {
      deleteMany: jest.fn(),
      createMany: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    reportCase: { count: jest.fn().mockResolvedValue(0) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    productContact: { groupBy: jest.fn().mockResolvedValue([]) },
    productWant: { count: jest.fn().mockResolvedValue(0) },
    liveProduct: { count: jest.fn().mockResolvedValue(0) },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  const sellers = { assertSelling: jest.fn() };
  const social = { isBlockedEitherWay: jest.fn().mockResolvedValue(false) };
  const bannedPhrases = { match: jest.fn().mockResolvedValue([]) };
  const events = { emit: jest.fn() };
  const storage = {
    createUploadUrl: jest.fn(async (key: string) => ({
      uploadUrl: `https://upload/${key}`,
      publicUrl: `https://cdn/${key}`,
    })),
    publicUrl: jest.fn((key: string) => `https://cdn/${key}`),
    deleteUrls: jest.fn().mockResolvedValue(undefined),
  };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const service = () =>
    new ProductsService(
      prisma as unknown as PrismaService,
      sellers as unknown as SellersService,
      social as unknown as SocialService,
      bannedPhrases as unknown as BannedPhrasesService,
      events as unknown as EventEmitter2,
      storage as unknown as StorageProvider,
      config as unknown as ConfigService,
    );

  const seller = {
    status: SellerStatus.APPROVED,
    plan: SellerPlan.FREE,
    productLimit: null as number | null,
  };
  const key1 = productPhotoKey('s1', 'image/jpeg');
  const key2 = productPhotoKey('s1', 'image/jpeg');
  const key3 = productPhotoKey('s1', 'image/png');

  const product = (overrides: Partial<Record<string, unknown>> = {}) => ({
    id: 'p1',
    sellerId: 's1',
    title: 'Red shoes',
    caption: null,
    description: null,
    priceMinor: 150_000,
    currency: 'ETB',
    category: ProductCategory.SHOES,
    condition: ProductCondition.NEW,
    stock: null,
    tags: [],
    status: ProductStatus.ACTIVE,
    hiddenAt: null,
    hiddenReason: null,
    removedAt: null,
    removedReason: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    photos: [
      { key: key1, url: `https://cdn/${key1}` },
      { key: key2, url: `https://cdn/${key2}` },
    ],
    ...overrides,
  });

  const input = {
    title: '  Red   shoes ',
    caption: ' Size 40 \n only ',
    description: 'Real leather.\n\n\n\nBarely worn.',
    priceMinor: 150_000,
    category: ProductCategory.SHOES,
    tags: ['#Shoes', 'shoes', 'Leather'],
    photos: [key1, key2],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((work: (tx: typeof prisma) => unknown) => work(prisma));
    prisma.product.updateMany.mockResolvedValue({ count: 1 });
    prisma.product.count.mockResolvedValue(0);
    prisma.reportCase.count.mockResolvedValue(0);
    social.isBlockedEitherWay.mockResolvedValue(false);
    bannedPhrases.match.mockResolvedValue([]);
    sellers.assertSelling.mockResolvedValue(seller);
    prisma.sellerProfile.findUnique.mockResolvedValue(seller);
    prisma.productPhoto.count.mockResolvedValue(0);
  });

  describe('adding', () => {
    it('stores it cleaned, photos in order, and tells the audit log', async () => {
      prisma.product.create.mockResolvedValue({ id: 'p1' });
      prisma.product.findUniqueOrThrow.mockImplementation(async () => {
        const { data } = prisma.product.create.mock.calls[0][0];
        return product({
          title: data.title,
          caption: data.caption,
          description: data.description,
          tags: data.tags,
        });
      });

      const result = await service().create('s1', input);

      const data = prisma.product.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        sellerId: 's1',
        title: 'Red shoes',
        caption: 'Size 40 only',
        description: 'Real leather.\n\nBarely worn.',
        currency: 'ETB',
        condition: ProductCondition.NEW,
        stock: null,
        tags: ['shoes', 'leather'],
      });
      expect(data.photos.create).toEqual([
        { key: key1, url: `https://cdn/${key1}`, position: 0 },
        { key: key2, url: `https://cdn/${key2}`, position: 1 },
      ]);
      // Counted under the seller's lock, then made searchable in the same transaction.
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
      expect(String(prisma.$executeRaw.mock.calls[1][0].join('?'))).toContain('"searchText"');
      expect(result.title).toBe('Red shoes');
      expect(events.emit).toHaveBeenCalledWith(
        DomainEvents.ProductChanged,
        expect.objectContaining({ productId: 'p1', change: 'created', title: 'Red shoes' }),
      );
    });

    it('refuses once the shop is full', async () => {
      prisma.product.count.mockResolvedValue(5);
      await expect(service().create('s1', input)).rejects.toMatchObject({
        response: { code: 'PRODUCT_LIMIT_REACHED', limit: 5 },
      });
      expect(prisma.product.create).not.toHaveBeenCalled();
    });

    it('counts every product in the shop against the limit - any category, sold out and hidden too', async () => {
      prisma.product.count.mockResolvedValue(5);
      await expect(
        service().create('s1', { ...input, category: ProductCategory.ELECTRONICS }),
      ).rejects.toMatchObject({ response: { code: 'PRODUCT_LIMIT_REACHED' } });

      // One count for the whole shop: no category in it, so 5 is 5 across categories.
      expect(prisma.product.count).toHaveBeenCalledWith({
        where: { sellerId: 's1', status: { in: [ProductStatus.ACTIVE, ProductStatus.SOLD_OUT] } },
      });
      // Under the seller's own lock, so two adds at once can't both slip in.
      expect(String(prisma.$executeRaw.mock.calls[0][0].join('?'))).toContain(
        'pg_advisory_xact_lock',
      );
    });

    it("follows staff's own limit for the seller", async () => {
      sellers.assertSelling.mockResolvedValue({ ...seller, productLimit: 50 });
      prisma.product.count.mockResolvedValue(10);
      prisma.product.create.mockResolvedValue({ id: 'p1' });
      prisma.product.findUniqueOrThrow.mockResolvedValue(product());
      await expect(service().create('s1', input)).resolves.toBeDefined();
    });

    it("refuses when they don't sell (paused included)", async () => {
      sellers.assertSelling.mockRejectedValue(new ForbiddenException());
      await expect(service().create('s1', input)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("refuses photos that aren't the seller's own uploads", async () => {
      const foreign = productPhotoKey('s2', 'image/jpeg');
      await expect(
        service().create('s1', { ...input, photos: [key1, foreign] }),
      ).rejects.toMatchObject({ response: { code: 'PHOTOS_INVALID' } });
      await expect(
        service().create('s1', { ...input, photos: ['https://evil.example/x.jpg'] }),
      ).rejects.toMatchObject({ response: { code: 'PHOTOS_INVALID' } });
    });

    it('refuses banned words and links, like live chat', async () => {
      bannedPhrases.match.mockResolvedValueOnce([
        { phrase: 'bad', severity: BannedPhraseSeverity.REJECT },
      ]);
      await expect(service().create('s1', input)).rejects.toMatchObject({
        response: { code: 'PRODUCT_TEXT_BLOCKED' },
      });
      await expect(
        service().create('s1', { ...input, description: 'Order at shady-shop.com' }),
      ).rejects.toMatchObject({ response: { code: 'LINK_NOT_ALLOWED' } });
    });

    it('hands out a photo upload under the seller', async () => {
      const result = await service().createPhotoUploadUrl('s1', 'image/jpeg');
      expect(result.key).toMatch(/^products\/s1\/.+\.jpg$/);
      expect(result.uploadUrl).toContain(result.key);
    });

    it('lets nobody but a seller upload photos', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValue({ status: SellerStatus.REJECTED });
      await expect(service().createPhotoUploadUrl('s1', 'image/jpeg')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('photos: 5 in all per seller, across their products', () => {
    it('a new product must fit the photos left in the shop', async () => {
      // 4 used elsewhere, this one brings 2.
      prisma.productPhoto.count.mockResolvedValue(4);
      await expect(service().create('s1', input)).rejects.toMatchObject({
        response: { code: 'PHOTO_LIMIT_REACHED', limit: 5, left: 1 },
      });
      expect(prisma.product.create).not.toHaveBeenCalled();
      // Counted over the whole shop - sold out and hidden too - under the lock.
      expect(prisma.productPhoto.count).toHaveBeenCalledWith({
        where: {
          product: {
            sellerId: 's1',
            status: { in: [ProductStatus.ACTIVE, ProductStatus.SOLD_OUT] },
          },
        },
      });
      expect(String(prisma.$executeRaw.mock.calls[0][0].join('?'))).toContain(
        'pg_advisory_xact_lock',
      );
    });

    it('one product with 5 photos, or five with 1 each: exactly 5 fits', async () => {
      prisma.productPhoto.count.mockResolvedValue(3);
      prisma.product.create.mockResolvedValue({ id: 'p1' });
      prisma.product.findUniqueOrThrow.mockResolvedValue(product());
      await expect(service().create('s1', input)).resolves.toBeDefined();
    });

    it("an edit adding photos must fit what the shop's other products leave", async () => {
      prisma.product.findFirst.mockResolvedValue(product());
      // Other products hold 3; this one goes from 2 to 3 photos = 6.
      prisma.productPhoto.count.mockResolvedValue(3);
      await expect(
        service().update('s1', 'p1', { photos: [key1, key2, key3] }),
      ).rejects.toMatchObject({
        response: { code: 'PHOTO_LIMIT_REACHED', limit: 5, left: 0 },
      });
      expect(prisma.productPhoto.count).toHaveBeenCalledWith({
        where: {
          product: {
            sellerId: 's1',
            status: { in: [ProductStatus.ACTIVE, ProductStatus.SOLD_OUT] },
            id: { not: 'p1' },
          },
        },
      });
      expect(prisma.productPhoto.createMany).not.toHaveBeenCalled();
    });

    it('fewer or the same photos always go through - a shop over the limit can still edit', async () => {
      prisma.product.findFirst.mockResolvedValue(product());
      prisma.product.findUniqueOrThrow.mockResolvedValue(
        product({ photos: [product().photos[0]] }),
      );
      prisma.productPhoto.count.mockResolvedValue(20);

      await service().update('s1', 'p1', { photos: [key1] });
      await service().update('s1', 'p1', { priceMinor: 99_000 });

      expect(prisma.productPhoto.count).not.toHaveBeenCalled();
    });

    it('the list says how many photos are used, and a full shop adds no product', async () => {
      prisma.product.findMany
        .mockResolvedValueOnce([
          product(),
          product({ id: 'p2' }),
          product({ id: 'p3', photos: [product().photos[0]] }),
        ])
        .mockResolvedValueOnce([]);
      await expect(service().mine('s1', now)).resolves.toMatchObject({
        count: 3,
        photoCount: 5,
        photoLimit: 5,
        canAdd: false,
      });
    });

    it("staff's own limit raises the photos too", async () => {
      sellers.assertSelling.mockResolvedValue({ ...seller, productLimit: 50 });
      prisma.productPhoto.count.mockResolvedValue(10);
      prisma.product.create.mockResolvedValue({ id: 'p1' });
      prisma.product.findUniqueOrThrow.mockResolvedValue(product());
      await expect(service().create('s1', input)).resolves.toBeDefined();
    });
  });

  describe('editing', () => {
    it('changes only what differs and records before and after', async () => {
      prisma.product.findFirst.mockResolvedValue(product());
      prisma.product.findUniqueOrThrow.mockResolvedValue(product({ priceMinor: 120_000 }));

      await service().update('s1', 'p1', { priceMinor: 120_000 });

      // Searchable as it now reads.
      expect(String(prisma.$executeRaw.mock.calls[0][0].join('?'))).toContain('"searchText"');
      expect(prisma.productPhoto.deleteMany).not.toHaveBeenCalled();
      expect(storage.deleteUrls).not.toHaveBeenCalled();
      expect(events.emit).toHaveBeenCalledWith(
        DomainEvents.ProductChanged,
        expect.objectContaining({
          change: 'updated',
          fields: ['priceMinor'],
          changes: { before: { priceMinor: 150_000 }, after: { priceMinor: 120_000 } },
        }),
      );
    });

    it('replaces the photos and deletes the ones dropped', async () => {
      prisma.product.findFirst.mockResolvedValue(product());
      prisma.product.findUniqueOrThrow.mockResolvedValue(
        product({
          photos: [
            { key: key3, url: `https://cdn/${key3}` },
            { key: key1, url: `https://cdn/${key1}` },
          ],
        }),
      );

      await service().update('s1', 'p1', { photos: [key3, key1] });

      expect(prisma.productPhoto.deleteMany).toHaveBeenCalledWith({ where: { productId: 'p1' } });
      expect(prisma.productPhoto.createMany).toHaveBeenCalledWith({
        data: [
          { key: key3, url: `https://cdn/${key3}`, position: 0, productId: 'p1' },
          { key: key1, url: `https://cdn/${key1}`, position: 1, productId: 'p1' },
        ],
      });
      expect(storage.deleteUrls).toHaveBeenCalledWith([`https://cdn/${key2}`]);
      // The audit log names photos by file, in order, rather than full addresses.
      const file = (key: string) => key.split('/').pop();
      expect(events.emit.mock.calls[0][1].changes).toEqual({
        before: { photos: [file(key1), file(key2)] },
        after: { photos: [file(key3), file(key1)] },
      });
    });

    it('records nothing when nothing changed', async () => {
      prisma.product.findFirst.mockResolvedValue(product());
      await service().update('s1', 'p1', { title: ' Red  shoes ' });
      expect(prisma.product.updateMany).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('lets a paused seller tidy their products', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValue({ status: SellerStatus.PAUSED });
      prisma.product.findFirst.mockResolvedValue(product());
      prisma.product.findUniqueOrThrow.mockResolvedValue(product({ title: 'Blue shoes' }));
      await expect(service().update('s1', 'p1', { title: 'Blue shoes' })).resolves.toMatchObject({
        title: 'Blue shoes',
      });
    });

    it("can't touch someone else's or a deleted product", async () => {
      prisma.product.findFirst.mockResolvedValue(null);
      await expect(service().update('s1', 'p1', { title: 'Mine now' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('loses to a delete or a removal meanwhile', async () => {
      prisma.product.findFirst.mockResolvedValue(product());
      prisma.product.updateMany.mockResolvedValue({ count: 0 });
      await expect(service().update('s1', 'p1', { title: 'Blue shoes' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(events.emit).not.toHaveBeenCalled();
    });
  });

  describe('sold out', () => {
    it('marks it once; a second tap records nothing', async () => {
      prisma.product.findFirst.mockResolvedValue(product({ status: ProductStatus.SOLD_OUT }));
      await service().setSoldOut('s1', 'p1', true);
      expect(prisma.product.updateMany).toHaveBeenCalledWith({
        where: { id: 'p1', sellerId: 's1', status: ProductStatus.ACTIVE },
        data: { status: ProductStatus.SOLD_OUT },
      });
      expect(events.emit).toHaveBeenCalledWith(
        DomainEvents.ProductChanged,
        expect.objectContaining({ change: 'sold_out' }),
      );

      events.emit.mockClear();
      prisma.product.updateMany.mockResolvedValue({ count: 0 });
      await service().setSoldOut('s1', 'p1', true);
      expect(events.emit).not.toHaveBeenCalled();
    });
  });

  describe('photos uploaded but not kept', () => {
    it('deletes them from storage, but never one a product uses', async () => {
      prisma.productPhoto.findMany.mockResolvedValue([{ key: key2 }]);

      const result = await service().discardPhotos('s1', [key1, key2, key1]);

      expect(prisma.productPhoto.findMany).toHaveBeenCalledWith({
        where: { key: { in: [key1, key2] }, product: { sellerId: 's1' } },
        select: { key: true },
      });
      expect(storage.deleteUrls).toHaveBeenCalledWith([`https://cdn/${key1}`]);
      expect(result).toEqual({ deleted: 1 });
    });

    it("refuses someone else's photos", async () => {
      await expect(
        service().discardPhotos('s2', [productPhotoKey('s1', 'image/jpeg')]),
      ).rejects.toMatchObject({ response: { code: 'PHOTOS_INVALID' } });
      expect(storage.deleteUrls).not.toHaveBeenCalled();
    });

    it('does nothing when every photo is in use', async () => {
      prisma.productPhoto.findMany.mockResolvedValue([{ key: key1 }]);
      await expect(service().discardPhotos('s1', [key1])).resolves.toEqual({ deleted: 0 });
      expect(storage.deleteUrls).not.toHaveBeenCalled();
    });
  });

  describe('deleting', () => {
    it('deletes it and its photos', async () => {
      prisma.product.findFirst.mockResolvedValue(product());
      await service().remove('s1', 'p1');
      expect(prisma.product.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: ProductStatus.DELETED }),
        }),
      );
      expect(prisma.productPhoto.deleteMany).toHaveBeenCalled();
      expect(storage.deleteUrls).toHaveBeenCalledWith([
        `https://cdn/${key1}`,
        `https://cdn/${key2}`,
      ]);
      expect(events.emit).toHaveBeenCalledWith(
        DomainEvents.ProductChanged,
        expect.objectContaining({ change: 'deleted' }),
      );
    });

    it('keeps the photos while a report about it is open', async () => {
      prisma.product.findFirst.mockResolvedValue(product());
      prisma.reportCase.count.mockResolvedValue(1);
      await service().remove('s1', 'p1');
      expect(prisma.productPhoto.deleteMany).not.toHaveBeenCalled();
      expect(storage.deleteUrls).not.toHaveBeenCalled();
    });

    describe('once staff decide the report', () => {
      const resolved = (targetType = 'PRODUCT') => ({
        caseId: 'c1',
        outcome: 'DISMISSED' as const,
        actorId: 'staff',
        targetType,
        targetId: 'p1',
        label: 'Product',
        reporterIds: [],
        note: null,
      });
      const deleted = { status: ProductStatus.DELETED, photos: [{ url: 'https://cdn/a.jpg' }] };

      it('lets the kept photos of a deleted product go', async () => {
        prisma.product.findUnique.mockResolvedValue(deleted);
        prisma.reportCase.count.mockResolvedValue(0);
        await service().onReportResolved(resolved());
        expect(prisma.productPhoto.deleteMany).toHaveBeenCalledWith({ where: { productId: 'p1' } });
        expect(storage.deleteUrls).toHaveBeenCalledWith(['https://cdn/a.jpg']);
      });

      it('keeps them while another report is open, or the product is still in a shop', async () => {
        prisma.product.findUnique.mockResolvedValueOnce(deleted);
        prisma.reportCase.count.mockResolvedValueOnce(1);
        await service().onReportResolved(resolved());
        prisma.product.findUnique.mockResolvedValueOnce({
          ...deleted,
          status: ProductStatus.ACTIVE,
        });
        await service().onReportResolved(resolved());
        await service().onReportResolved(resolved('USER'));
        expect(storage.deleteUrls).not.toHaveBeenCalled();
      });
    });
  });

  describe('the shop buyers see', () => {
    const card = (id: string) => ({
      id,
      title: 'Red shoes',
      caption: null,
      priceMinor: 150_000,
      currency: 'ETB',
      category: ProductCategory.SHOES,
      condition: ProductCondition.NEW,
      stock: null,
      status: ProductStatus.ACTIVE,
      createdAt: now,
      photos: [{ url: 'https://cdn/cover.jpg' }],
      _count: { photos: 3 },
    });

    it('loads a page and says where the next one starts', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValue({
        status: SellerStatus.APPROVED,
        user: { status: UserStatus.ACTIVE },
      });
      prisma.product.findMany.mockResolvedValue(
        Array.from({ length: SHOP_PAGE_SIZE + 1 }, (_, index) => card(`p${index}`)),
      );

      const page = await service().shop('s1', 'viewer', 'p-before');

      expect(prisma.product.findMany.mock.calls[0][0]).toMatchObject({
        where: { sellerId: 's1', id: { lt: 'p-before' }, hiddenAt: null },
        orderBy: { id: 'desc' },
        take: SHOP_PAGE_SIZE + 1,
      });
      expect(page.items).toHaveLength(SHOP_PAGE_SIZE);
      expect(page.items[0]).toMatchObject({ coverUrl: 'https://cdn/cover.jpg', photoCount: 3 });
      expect(page.nextCursor).toBe(`p${SHOP_PAGE_SIZE - 1}`);
    });

    it('says there is no more on the last page', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValue({
        status: SellerStatus.APPROVED,
        user: { status: UserStatus.ACTIVE },
      });
      prisma.product.findMany.mockResolvedValue([card('p1')]);
      expect((await service().shop('s1', undefined)).nextCursor).toBeNull();
    });

    it("isn't there for a paused seller or someone blocked", async () => {
      prisma.sellerProfile.findUnique.mockResolvedValue({
        status: SellerStatus.PAUSED,
        user: { status: UserStatus.ACTIVE },
      });
      await expect(service().shop('s1', 'viewer')).rejects.toBeInstanceOf(NotFoundException);

      prisma.sellerProfile.findUnique.mockResolvedValue({
        status: SellerStatus.APPROVED,
        user: { status: UserStatus.ACTIVE },
      });
      social.isBlockedEitherWay.mockResolvedValue(true);
      await expect(service().shop('s1', 'viewer')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('one product', () => {
    const withSeller = (
      overrides: Partial<Record<string, unknown>> = {},
      sellerStatus: SellerStatus = SellerStatus.APPROVED,
    ) => ({
      ...product(overrides),
      seller: {
        status: sellerStatus,
        shopName: 'Ana Shoes',
        city: 'Addis Ababa',
        user: {
          id: 's1',
          username: 'ana',
          displayName: 'Ana',
          avatarUrl: null,
          status: UserStatus.ACTIVE,
        },
      },
    });

    it('shows buyers the product and the shop, without storage keys', async () => {
      prisma.product.findUnique.mockResolvedValue(withSeller());
      const result = await service().detail('p1', 'buyer');
      expect(result).toMatchObject({
        isOwn: false,
        seller: { userId: 's1', shopName: 'Ana Shoes', user: { username: 'ana' } },
      });
      expect(result.photos).toEqual([
        { url: `https://cdn/${key1}` },
        { url: `https://cdn/${key2}` },
      ]);
      expect(result).not.toHaveProperty('hiddenReason');
    });

    it("hides a hidden product or a paused seller's from buyers", async () => {
      prisma.product.findUnique.mockResolvedValue(withSeller({ hiddenAt: now }));
      await expect(service().detail('p1', 'buyer')).rejects.toBeInstanceOf(NotFoundException);
      prisma.product.findUnique.mockResolvedValue(withSeller({}, SellerStatus.PAUSED));
      await expect(service().detail('p1', undefined)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('shows the seller their hidden product with the reason', async () => {
      prisma.product.findUnique.mockResolvedValue(
        withSeller({ hiddenAt: now, hiddenReason: 'Blurry photos' }),
      );
      await expect(service().detail('p1', 's1')).resolves.toMatchObject({
        isOwn: true,
        hiddenReason: 'Blurry photos',
      });
    });
  });

  describe('staff', () => {
    const staff = { id: 'staff-1' };

    beforeEach(() => {
      prisma.product.findUnique.mockImplementation(async (args: { select: object }) =>
        'moderatedBy' in args.select
          ? {
              ...product({ hiddenAt: now, hiddenReason: 'Blurry photos' }),
              moderatedBy: null,
              seller: {
                status: SellerStatus.APPROVED,
                shopName: 'Ana Shoes',
                city: 'Addis Ababa',
                phone: '+251911223344',
                plan: SellerPlan.FREE,
                productLimit: null,
                user: {
                  id: 's1',
                  username: 'ana',
                  displayName: 'Ana',
                  avatarUrl: null,
                  status: UserStatus.ACTIVE,
                },
              },
            }
          : { sellerId: 's1', title: 'Red shoes', status: ProductStatus.ACTIVE, hiddenAt: null },
      );
    });

    it('hides it with the reason the seller reads', async () => {
      const result = await service().moderate(staff, 'p1', 'hide', ' Blurry photos ', now);
      expect(prisma.product.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'p1',
          status: { in: [ProductStatus.ACTIVE, ProductStatus.SOLD_OUT] },
          hiddenAt: null,
        },
        data: { hiddenAt: now, hiddenReason: 'Blurry photos', moderatedById: 'staff-1' },
      });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.ProductModerated, {
        productId: 'p1',
        sellerId: 's1',
        actorId: 'staff-1',
        action: 'hide',
        title: 'Red shoes',
        reason: 'Blurry photos',
      });
      expect(result).toMatchObject({ visibleToBuyers: false, seller: { productLimit: 5 } });
    });

    it('needs a reason to hide or remove, none to show again', async () => {
      await expect(service().moderate(staff, 'p1', 'hide', '  ')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service().moderate(staff, 'p1', 'remove', undefined)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service().moderate(staff, 'p1', 'unhide', undefined)).resolves.toBeDefined();
    });

    it('removes it for good', async () => {
      await service().moderate(staff, 'p1', 'remove', 'Fake brand', now);
      expect(prisma.product.updateMany.mock.calls[0][0].data).toEqual({
        status: ProductStatus.REMOVED,
        removedAt: now,
        removedReason: 'Fake brand',
        moderatedById: 'staff-1',
      });
    });

    it('lets only one of two staff acting at once through', async () => {
      prisma.product.updateMany.mockResolvedValue({ count: 0 });
      await expect(service().moderate(staff, 'p1', 'hide', 'Blurry photos')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(events.emit).not.toHaveBeenCalled();
    });

    it("can't moderate their own product", async () => {
      await expect(
        service().moderate({ id: 's1' }, 'p1', 'hide', 'Blurry photos'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('their own list', () => {
    it('says how many more they may add', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValue(seller);
      const removed = { id: 'p9', title: 'Pills', removedAt: now, removedReason: 'Not allowed' };
      prisma.product.findMany
        .mockResolvedValueOnce([product(), product({ id: 'p2' })])
        .mockResolvedValueOnce([removed]);
      await expect(service().mine('s1', now)).resolves.toMatchObject({
        count: 2,
        limit: 5,
        canAdd: true,
        removed: [removed],
      });
      // Removed ones are listed for 30 days.
      expect(prisma.product.findMany.mock.calls[1][0].where).toMatchObject({
        status: ProductStatus.REMOVED,
        removedAt: { gte: new Date('2026-11-11T10:00:00Z') },
      });
      prisma.product.findMany.mockResolvedValue([]);

      prisma.sellerProfile.findUnique.mockResolvedValue({ ...seller, status: SellerStatus.PAUSED });
      await expect(service().mine('s1')).resolves.toMatchObject({ canAdd: false });
    });
  });
});

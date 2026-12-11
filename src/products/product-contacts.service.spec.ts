import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ContactChannel } from '@prisma/client';
import { DomainEvents } from '../common/events/domain-events';
import { PrismaService } from '../common/prisma/prisma.service';
import { SocialService } from '../social/social.service';
import { CONTACTS_PAGE_SIZE, ProductContactsService } from './product-contacts.service';

const SELLER = 'seller-1';
const BUYER = 'buyer-1';
const PRODUCT = 'p1';
const LIVE = 's1';

describe('ProductContactsService', () => {
  const prisma = {
    product: { findFirst: jest.fn() },
    productContact: { findFirst: jest.fn(), create: jest.fn(), findMany: jest.fn() },
    stream: { findFirst: jest.fn() },
  };
  const social = { isBlockedEitherWay: jest.fn(), blockedEitherWayUserIds: jest.fn() };
  const events = { emit: jest.fn() };
  const service = () =>
    new ProductContactsService(
      prisma as unknown as PrismaService,
      social as unknown as SocialService,
      events as never,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.product.findFirst.mockResolvedValue({
      id: PRODUCT,
      title: 'Red shoes',
      sellerId: SELLER,
      seller: { phone: '+251911223344' },
    });
    prisma.productContact.findFirst.mockResolvedValue(null);
    prisma.productContact.create.mockResolvedValue({});
    prisma.stream.findFirst.mockResolvedValue({ id: LIVE });
    social.isBlockedEitherWay.mockResolvedValue(false);
    social.blockedEitherWayUserIds.mockResolvedValue([]);
  });

  describe('a tap', () => {
    it('Call records it, in the live it was tapped in, and gives the phone', async () => {
      expect(await service().contact(PRODUCT, BUYER, ContactChannel.CALL, LIVE)).toEqual({
        phone: '+251911223344',
      });
      expect(prisma.stream.findFirst).toHaveBeenCalledWith({
        where: { id: LIVE, hostId: SELLER },
        select: { id: true },
      });
      expect(prisma.productContact.create).toHaveBeenCalledWith({
        data: {
          productId: PRODUCT,
          buyerId: BUYER,
          sellerId: SELLER,
          channel: ContactChannel.CALL,
          streamId: LIVE,
        },
      });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.ProductContacted, {
        productId: PRODUCT,
        sellerId: SELLER,
        buyerId: BUYER,
        channel: ContactChannel.CALL,
        streamId: LIVE,
        title: 'Red shoes',
      });
    });

    it('Message records it without giving the phone; a live not the seller’s counts as none', async () => {
      prisma.stream.findFirst.mockResolvedValueOnce(null);
      expect(await service().contact(PRODUCT, BUYER, ContactChannel.MESSAGE, 'other-live')).toEqual(
        { phone: null },
      );
      expect(prisma.productContact.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ channel: ContactChannel.MESSAGE, streamId: undefined }),
      });
    });

    it('a repeat within a few minutes still calls, but is not recorded again', async () => {
      prisma.productContact.findFirst.mockResolvedValueOnce({ id: 'c1' });
      expect(await service().contact(PRODUCT, BUYER, ContactChannel.CALL)).toEqual({
        phone: '+251911223344',
      });
      expect(prisma.productContact.create).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('not for a product gone or hidden, not your own, not with someone blocked either way', async () => {
      prisma.product.findFirst.mockResolvedValueOnce(null);
      await expect(service().contact(PRODUCT, BUYER, ContactChannel.CALL)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(service().contact(PRODUCT, SELLER, ContactChannel.CALL)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      social.isBlockedEitherWay.mockResolvedValueOnce(true);
      await expect(service().contact(PRODUCT, BUYER, ContactChannel.CALL)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.productContact.create).not.toHaveBeenCalled();
    });
  });

  describe('who contacted the seller', () => {
    it("pages newest first, leaving out anyone blocked, and only the seller's own product", async () => {
      prisma.product.findFirst.mockResolvedValueOnce({ id: PRODUCT });
      social.blockedEitherWayUserIds.mockResolvedValueOnce(['blocked-1']);
      const rows = Array.from({ length: CONTACTS_PAGE_SIZE + 1 }, (_, i) => ({
        id: `c${99 - i}`,
        channel: ContactChannel.CALL,
        createdAt: new Date(),
        streamId: i === 0 ? LIVE : null,
        buyer: { id: `u${i}`, username: `u${i}`, displayName: 'U', avatarUrl: null },
        stream: i === 0 ? { title: 'Shoe sale' } : null,
      }));
      prisma.productContact.findMany.mockResolvedValueOnce(rows);

      const page = await service().contactsOf(PRODUCT, SELLER, 'c100');

      expect(page.items).toHaveLength(CONTACTS_PAGE_SIZE);
      expect(page.items[0]).toMatchObject({ channel: 'CALL', streamTitle: 'Shoe sale' });
      expect(page.items[1].streamTitle).toBeNull();
      expect(page.nextCursor).toBe(`c${99 - CONTACTS_PAGE_SIZE + 1}`);
      expect(prisma.productContact.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { productId: PRODUCT, buyerId: { notIn: ['blocked-1'] }, id: { lt: 'c100' } },
        }),
      );

      prisma.product.findFirst.mockResolvedValueOnce(null);
      await expect(service().contactsOf(PRODUCT, BUYER)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});

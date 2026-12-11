import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, ProductCategory, SellerPlan, SellerStatus } from '@prisma/client';
import { DomainEvents } from '../common/events/domain-events';
import { PrismaService } from '../common/prisma/prisma.service';
import { SELLER_POLICY_RULES, SELLER_POLICY_VERSION } from './seller-rules';
import { SellersService } from './sellers.service';

const DAY = 24 * 60 * 60 * 1000;

describe('SellersService', () => {
  const now = new Date('2026-12-10T10:00:00Z');
  const prisma = {
    sellerProfile: {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    follow: { count: jest.fn().mockResolvedValue(0) },
    productContact: { count: jest.fn().mockResolvedValue(0) },
    productWant: { count: jest.fn().mockResolvedValue(0) },
    stream: { count: jest.fn().mockResolvedValue(0) },
    reportCase: { count: jest.fn().mockResolvedValue(0) },
    product: { count: jest.fn().mockResolvedValue(0) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const events = { emit: jest.fn() };
  const bannedPhrases = { match: jest.fn() };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const service = () =>
    new SellersService(
      prisma as unknown as PrismaService,
      events as unknown as EventEmitter2,
      bannedPhrases as never,
      config as never,
    );
  const staff = { id: 'staff-1' };

  const application = {
    shopName: '  Ana   Shoes ',
    phone: '0911 22 33 44',
    city: ' Addis Ababa ',
    category: ProductCategory.SHOES,
    about: '  Handmade leather shoes  ',
    policyVersion: SELLER_POLICY_VERSION,
  };

  const row = (overrides: Partial<Record<string, unknown>> = {}) => ({
    userId: 'u1',
    status: SellerStatus.APPROVED,
    shopName: 'Ana Shoes',
    phone: '+251911223344',
    city: 'Addis Ababa',
    category: ProductCategory.SHOES,
    about: null,
    plan: SellerPlan.FREE,
    productLimit: null,
    policyVersion: SELLER_POLICY_VERSION,
    policyAcceptedAt: now,
    appliedAt: now,
    approvedAt: now,
    decidedAt: now,
    decisionReason: null,
    closeRequestedAt: null,
    closeReason: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    bannedPhrases.match.mockResolvedValue([]);
    prisma.sellerProfile.findMany.mockResolvedValue([]);
    prisma.sellerProfile.groupBy.mockResolvedValue([]);
  });

  describe('applying', () => {
    it('saves a first application, cleaned, and tells the audit log', async () => {
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce(null) // may they apply
        .mockResolvedValueOnce(row({ status: SellerStatus.PENDING, approvedAt: null })); // mine()

      const result = await service().apply('u1', application, now);

      expect(prisma.sellerProfile.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'u1',
          shopName: 'Ana Shoes',
          phone: '+251911223344',
          city: 'Addis Ababa',
          about: 'Handmade leather shoes',
          status: SellerStatus.PENDING,
          policyVersion: SELLER_POLICY_VERSION,
          policyAcceptedAt: now,
          appliedAt: now,
        }),
      });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.SellerApplied, {
        userId: 'u1',
        shopName: 'Ana Shoes',
        reapplied: false,
      });
      expect(result.seller?.status).toBe(SellerStatus.PENDING);
    });

    it('refuses a phone buyers could not call', async () => {
      await expect(
        service().apply('u1', { ...application, phone: '12345' }, now),
      ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'INVALID_PHONE' }) });
      expect(prisma.sellerProfile.create).not.toHaveBeenCalled();
    });

    it('refuses rules the person did not read', async () => {
      await expect(
        service().apply('u1', { ...application, policyVersion: '2020-01-01' }, now),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SELLER_POLICY_CHANGED' }),
      });
    });

    it.each([
      [SellerStatus.PENDING, 'SELLER_APPLICATION_PENDING'],
      [SellerStatus.APPROVED, 'ALREADY_SELLER'],
      [SellerStatus.PAUSED, 'ALREADY_SELLER'],
    ])('refuses while %s', async (status, code) => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce({ status, decidedAt: now });
      await expect(service().apply('u1', application, now)).rejects.toMatchObject({
        response: expect.objectContaining({ code }),
      });
    });

    it('refuses a new application in the week after a rejection', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce({
        status: SellerStatus.REJECTED,
        decidedAt: new Date(now.getTime() - 3 * DAY),
      });
      await expect(service().apply('u1', application, now)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SELLER_APPLY_TOO_SOON' }),
      });
    });

    it('takes a new application after the week, from where it stood only', async () => {
      const decidedAt = new Date(now.getTime() - 8 * DAY);
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({ status: SellerStatus.REJECTED, decidedAt })
        .mockResolvedValueOnce(row({ status: SellerStatus.PENDING }));
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 1 });

      await service().apply('u1', application, now);

      expect(prisma.sellerProfile.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', status: SellerStatus.REJECTED, decidedAt },
        data: expect.objectContaining({
          status: SellerStatus.PENDING,
          decidedAt: null,
          decisionReason: null,
        }),
      });
      expect(events.emit).toHaveBeenCalledWith(
        DomainEvents.SellerApplied,
        expect.objectContaining({ reapplied: true }),
      );
    });

    it('reports two taps at once as one change', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce(null);
      prisma.sellerProfile.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'x' }),
      );
      await expect(service().apply('u1', application, now)).rejects.toThrow(ConflictException);
      expect(events.emit).not.toHaveBeenCalled();
    });
  });

  describe("the person's own view", () => {
    it('says when a rejected person may apply again, and why it was rejected', async () => {
      const decidedAt = new Date(now.getTime() - 2 * DAY);
      prisma.sellerProfile.findUnique.mockResolvedValueOnce(
        row({ status: SellerStatus.REJECTED, decidedAt, decisionReason: 'Blurry shop name' }),
      );

      const mine = await service().mine('u1', now);

      expect(mine.canApply).toBe(false);
      expect(mine.policyVersion).toBe(SELLER_POLICY_VERSION);
      expect(mine.seller).toMatchObject({
        status: SellerStatus.REJECTED,
        decisionReason: 'Blurry shop name',
        applyOpensAt: new Date(decidedAt.getTime() + 7 * DAY),
        editable: false,
        productLimit: 5,
      });
    });

    it('lets someone who never applied apply', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce(null);
      await expect(service().mine('u1', now)).resolves.toEqual({
        seller: null,
        canApply: true,
        policyVersion: SELLER_POLICY_VERSION,
        policyRules: SELLER_POLICY_RULES,
      });
    });

    it('changes only what differs, and records before and after', async () => {
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce(row())
        .mockResolvedValueOnce(row({ city: 'Adama' }));
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 1 });
      prisma.sellerProfile.findUniqueOrThrow.mockResolvedValueOnce(row({ city: 'Adama' }));

      await service().updateMine('u1', { city: 'Adama', shopName: 'Ana Shoes' }, now);

      // Only while it's as it was read: a rejection meanwhile wins.
      expect(prisma.sellerProfile.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', status: SellerStatus.APPROVED },
        data: { city: 'Adama' },
      });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.SellerUpdated, {
        userId: 'u1',
        fields: ['city'],
        changes: { before: { city: 'Addis Ababa' }, after: { city: 'Adama' } },
      });
    });

    it('refuses an edit when staff decided meanwhile', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce(row({ status: SellerStatus.PENDING }));
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service().updateMine('u1', { city: 'Adama' }, now)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SELLER_CHANGED' }),
      });
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('holds shop details to the words and links rules', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValue(row());
      bannedPhrases.match.mockResolvedValueOnce([{ phrase: 'bad' }]);
      await expect(service().updateMine('u1', { shopName: 'Bad shop' }, now)).rejects.toMatchObject(
        {
          response: expect.objectContaining({ code: 'SHOP_TEXT_BLOCKED' }),
        },
      );
      await expect(
        service().updateMine('u1', { about: 'Order at https://example.com/shop' }, now),
      ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'LINK_NOT_ALLOWED' }) });
      expect(prisma.sellerProfile.updateMany).not.toHaveBeenCalled();
    });

    it('sends a rejected person to a new application instead of editing', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce(row({ status: SellerStatus.REJECTED }));
      await expect(service().updateMine('u1', { city: 'Adama' }, now)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SELLER_NOT_EDITABLE' }),
      });
    });
  });

  describe('the badge and selling', () => {
    it('shows the shop only while approved, and the status only to the owner', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce({
        status: SellerStatus.PAUSED,
        shopName: 'Ana Shoes',
        city: 'Addis Ababa',
        category: ProductCategory.SHOES,
      });
      await expect(service().profileBadge('u1', true)).resolves.toEqual({
        seller: null,
        sellerStatus: SellerStatus.PAUSED,
      });

      prisma.sellerProfile.findUnique.mockResolvedValueOnce({
        status: SellerStatus.APPROVED,
        shopName: 'Ana Shoes',
        city: 'Addis Ababa',
        category: ProductCategory.SHOES,
      });
      await expect(service().profileBadge('u1', false)).resolves.toEqual({
        seller: { shopName: 'Ana Shoes', city: 'Addis Ababa', category: ProductCategory.SHOES },
      });
    });

    it('refuses selling to a paused seller, saying so', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce(row({ status: SellerStatus.PAUSED }));
      await expect(service().assertSelling('u1')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SELLER_PAUSED' }),
      });
      prisma.sellerProfile.findUnique.mockResolvedValueOnce(null);
      await expect(service().assertSelling('u1')).rejects.toThrow(ForbiddenException);
    });
  });

  describe('staff decisions', () => {
    const detailRow = () => ({
      ...row({ status: SellerStatus.APPROVED }),
      user: { id: 'u1', username: 'ana', displayName: 'Ana', avatarUrl: null },
      decidedBy: { id: 'staff-1', username: 'staff', displayName: 'Staff', avatarUrl: null },
    });

    it('approves a waiting application, notes when selling started, and tells everyone', async () => {
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({
          status: SellerStatus.PENDING,
          shopName: 'Ana Shoes',
          approvedAt: null,
        })
        .mockResolvedValueOnce(detailRow());
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 1 });

      await service().decide(staff, 'u1', 'approve', undefined, now);

      expect(prisma.sellerProfile.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', status: { in: [SellerStatus.PENDING] } },
        data: {
          status: SellerStatus.APPROVED,
          decidedAt: now,
          decidedById: 'staff-1',
          decisionReason: null,
          approvedAt: now,
        },
      });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.SellerDecided, {
        userId: 'u1',
        actorId: 'staff-1',
        decision: 'approve',
        shopName: 'Ana Shoes',
        reason: null,
      });
    });

    it('keeps the first approval date when a paused seller is resumed later', async () => {
      const first = new Date('2026-11-01T00:00:00Z');
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({
          status: SellerStatus.PAUSED,
          shopName: 'Ana Shoes',
          approvedAt: first,
        })
        .mockResolvedValueOnce(detailRow());
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 1 });

      await service().decide(staff, 'u1', 'resume', undefined, now);

      const { data } = prisma.sellerProfile.updateMany.mock.calls[0][0];
      expect(data).not.toHaveProperty('approvedAt');
      expect(data.status).toBe(SellerStatus.APPROVED);
    });

    it('pauses with the reason the seller reads', async () => {
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({
          status: SellerStatus.APPROVED,
          shopName: 'Ana Shoes',
          approvedAt: now,
        })
        .mockResolvedValueOnce(detailRow());
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 1 });

      await service().decide(staff, 'u1', 'pause', '  Fake products reported  ', now);

      expect(prisma.sellerProfile.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'u1', status: { in: [SellerStatus.APPROVED] } },
          data: expect.objectContaining({
            status: SellerStatus.PAUSED,
            decisionReason: 'Fake products reported',
          }),
        }),
      );
      expect(events.emit).toHaveBeenCalledWith(
        DomainEvents.SellerDecided,
        expect.objectContaining({ decision: 'pause', reason: 'Fake products reported' }),
      );
    });

    it('needs a reason to reject, pause or revoke', async () => {
      await expect(service().decide(staff, 'u1', 'reject', '   ', now)).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.sellerProfile.updateMany).not.toHaveBeenCalled();
    });

    it("refuses a decision on staff's own shop", async () => {
      await expect(service().decide(staff, 'staff-1', 'approve', undefined, now)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('refuses when the status moved meanwhile (another staff member, a double click)', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce({
        status: SellerStatus.APPROVED,
        shopName: 'Ana Shoes',
        approvedAt: now,
      });
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(service().decide(staff, 'u1', 'approve', undefined, now)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SELLER_STATUS_CONFLICT' }),
      });
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('404s for someone who never applied', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce(null);
      await expect(service().decide(staff, 'u1', 'approve', undefined, now)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('changes the product limit only when it differs, recording before and after', async () => {
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({ productLimit: null })
        .mockResolvedValueOnce(detailRow());
      prisma.sellerProfile.update.mockResolvedValueOnce({ productLimit: 25 });

      await service().setProductLimit(staff, 'u1', 25);

      expect(events.emit).toHaveBeenCalledWith(DomainEvents.SellerLimitChanged, {
        userId: 'u1',
        actorId: 'staff-1',
        changes: { before: { productLimit: null }, after: { productLimit: 25 } },
      });

      jest.clearAllMocks();
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({ productLimit: 25 })
        .mockResolvedValueOnce(detailRow());
      await service().setProductLimit(staff, 'u1', 25);
      expect(prisma.sellerProfile.update).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });
  });

  describe('the staff list', () => {
    it('finds a seller by their phone typed the local way', async () => {
      await service().list({ page: 1, pageSize: 25, q: '0911 22 33 44' });
      const where = prisma.sellerProfile.findMany.mock.calls[0][0].where;
      expect(where.OR).toContainEqual({ phone: { contains: '+251911223344' } });
    });

    it('lists waiting applications oldest first, with counts per status', async () => {
      prisma.sellerProfile.groupBy.mockResolvedValueOnce([
        { status: SellerStatus.PENDING, _count: { _all: 3 } },
        { status: SellerStatus.APPROVED, _count: { _all: 5 } },
      ]);

      const page = await service().list({ page: 1, pageSize: 25, status: SellerStatus.PENDING });

      expect(prisma.sellerProfile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: SellerStatus.PENDING },
          orderBy: [{ appliedAt: 'asc' }],
          skip: 0,
          take: 25,
        }),
      );
      expect(page.counts).toEqual({
        PENDING: 3,
        APPROVED: 5,
        REJECTED: 0,
        PAUSED: 0,
        REVOKED: 0,
        CLOSED: 0,
        CLOSE_REQUESTED: 0,
      });
    });

    it('lists sellers waiting to stop selling, longest waiting first', async () => {
      prisma.sellerProfile.count.mockResolvedValue(2);

      const page = await service().list({ page: 1, pageSize: 25, status: 'CLOSE_REQUESTED' });

      expect(prisma.sellerProfile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { closeRequestedAt: { not: null } },
          orderBy: [{ closeRequestedAt: 'asc' }],
        }),
      );
      expect(page.counts.CLOSE_REQUESTED).toBe(2);
    });
  });

  describe('stopping selling', () => {
    const detailRow = (overrides: Partial<Record<string, unknown>> = {}) => ({
      ...row(overrides),
      user: { id: 'u1', username: 'ana', displayName: 'Ana', avatarUrl: null },
      decidedBy: null,
    });

    it('takes the request, with their reason, and tells staff through the audit log', async () => {
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({
          status: SellerStatus.APPROVED,
          shopName: 'Ana Shoes',
          closeRequestedAt: null,
        })
        .mockResolvedValueOnce(row({ closeRequestedAt: now, closeReason: 'I want to buy now' }));
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 1 });

      const result = await service().requestClose('u1', '  I want to buy now ', now);

      expect(prisma.sellerProfile.updateMany).toHaveBeenCalledWith({
        where: {
          userId: 'u1',
          status: { in: [SellerStatus.APPROVED, SellerStatus.PAUSED] },
          closeRequestedAt: null,
        },
        data: { closeRequestedAt: now, closeReason: 'I want to buy now' },
      });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.SellerCloseRequested, {
        userId: 'u1',
        shopName: 'Ana Shoes',
        reason: 'I want to buy now',
      });
      expect(result.seller).toMatchObject({
        closeRequestedAt: now,
        closeReason: 'I want to buy now',
        canRequestClose: false,
      });
    });

    it('asking twice changes nothing', async () => {
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({
          status: SellerStatus.APPROVED,
          shopName: 'Ana Shoes',
          closeRequestedAt: now,
        })
        .mockResolvedValueOnce(row({ closeRequestedAt: now }));

      await service().requestClose('u1', undefined, now);

      expect(prisma.sellerProfile.updateMany).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('refuses someone with no shop to close', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce({
        status: SellerStatus.PENDING,
        shopName: 'Ana Shoes',
        closeRequestedAt: null,
      });

      await expect(service().requestClose('u1', undefined, now)).rejects.toMatchObject({
        response: { code: 'SELLER_NOT_CLOSABLE' },
      });
    });

    it('lets the seller take it back before staff answer', async () => {
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({ shopName: 'Ana Shoes' })
        .mockResolvedValueOnce(row());
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 1 });

      const result = await service().withdrawClose('u1', now);

      expect(prisma.sellerProfile.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', closeRequestedAt: { not: null } },
        data: { closeRequestedAt: null, closeReason: null },
      });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.SellerCloseWithdrawn, {
        userId: 'u1',
        shopName: 'Ana Shoes',
      });
      expect(result.seller?.canRequestClose).toBe(true);
    });

    it('staff close the shop only on request, clearing it, with no reason needed', async () => {
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({
          status: SellerStatus.APPROVED,
          shopName: 'Ana Shoes',
          approvedAt: now,
          closeRequestedAt: now,
        })
        .mockResolvedValueOnce(detailRow({ status: SellerStatus.CLOSED }));
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 1 });

      await service().decide(staff, 'u1', 'close', undefined, now);

      expect(prisma.sellerProfile.updateMany).toHaveBeenCalledWith({
        where: {
          userId: 'u1',
          status: { in: [SellerStatus.APPROVED, SellerStatus.PAUSED] },
          closeRequestedAt: { not: null },
        },
        data: {
          status: SellerStatus.CLOSED,
          decidedAt: now,
          decidedById: 'staff-1',
          decisionReason: null,
          closeRequestedAt: null,
          closeReason: null,
        },
      });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.SellerDecided, {
        userId: 'u1',
        actorId: 'staff-1',
        decision: 'close',
        shopName: 'Ana Shoes',
        reason: null,
      });
    });

    it("refuses to close a shop whose seller didn't ask", async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce({
        status: SellerStatus.APPROVED,
        shopName: 'Ana Shoes',
        approvedAt: now,
        closeRequestedAt: null,
      });
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(service().decide(staff, 'u1', 'close', undefined, now)).rejects.toMatchObject({
        response: { code: 'NO_CLOSE_REQUEST' },
      });
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('keeps the shop open with the reason the seller reads', async () => {
      prisma.sellerProfile.findUnique
        .mockResolvedValueOnce({ shopName: 'Ana Shoes' })
        .mockResolvedValueOnce(detailRow());
      prisma.sellerProfile.updateMany.mockResolvedValueOnce({ count: 1 });

      await service().declineClose(staff, 'u1', ' You have an order to finish first ');

      expect(events.emit).toHaveBeenCalledWith(DomainEvents.SellerCloseDeclined, {
        userId: 'u1',
        actorId: 'staff-1',
        shopName: 'Ana Shoes',
        reason: 'You have an order to finish first',
      });
    });

    it('a closed seller may apply again at once, and edits nothing meanwhile', async () => {
      prisma.sellerProfile.findUnique.mockResolvedValueOnce(
        row({ status: SellerStatus.CLOSED, decidedAt: now }),
      );

      const result = await service().mine('u1', now);

      expect(result.canApply).toBe(true);
      expect(result.seller).toMatchObject({
        applyOpensAt: now,
        editable: false,
        canRequestClose: false,
      });
    });
  });
});

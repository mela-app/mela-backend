import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PlatformRole, SessionPlatform } from '@prisma/client';
import { DomainEvents } from '../common/events/domain-events';
import { AuthenticatedUser } from './auth.types';
import { DevicesService, NEW_DEVICE_WAIT_MS } from './devices.service';

const NOW = new Date('2026-12-11T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const DAY = 24 * 60 * 60 * 1000;

describe('DevicesService', () => {
  const prisma = {
    userSession: { findMany: jest.fn(), findFirst: jest.fn(), deleteMany: jest.fn() },
  };
  const events = { emit: jest.fn() };
  const service = () => new DevicesService(prisma as never, events as never);
  const me: AuthenticatedUser = {
    id: 'u1',
    username: 'ana',
    platformRole: PlatformRole.USER,
    sessionId: 's-current',
  };
  const device = (id: string, createdAt: Date, lastSeenAt = createdAt) => ({
    id,
    platform: SessionPlatform.ANDROID,
    deviceName: `Phone ${id}`,
    appVersion: '1.0.30',
    createdAt,
    lastSeenAt,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.userSession.deleteMany.mockResolvedValue({ count: 1 });
  });

  describe('list', () => {
    it('puts this device first, then the most recently used', async () => {
      prisma.userSession.findMany.mockResolvedValue([
        device('s-other', ago(10 * DAY), ago(1000)),
        device('s-current', ago(3 * DAY), ago(5000)),
        device('s-old', ago(30 * DAY), ago(9 * DAY)),
      ]);

      const result = await service().list(me, NOW);

      expect(result.items.map((item) => [item.id, item.current])).toEqual([
        ['s-current', true],
        ['s-other', false],
        ['s-old', false],
      ]);
      expect(result.items[0]).toMatchObject({
        deviceName: 'Phone s-current',
        appVersion: '1.0.30',
      });
      expect(result.canRemoveOthersAt).toBeNull();
    });

    it('says when a device signed in today may sign out the older ones', async () => {
      const since = ago(2 * 60 * 60 * 1000);
      prisma.userSession.findMany.mockResolvedValue([
        device('s-current', since),
        device('s-owner', ago(40 * DAY)),
      ]);

      const result = await service().list(me, NOW);

      expect(result.canRemoveOthersAt).toEqual(new Date(since.getTime() + NEW_DEVICE_WAIT_MS));
    });
  });

  describe('remove', () => {
    it('signs another device out and closes its connection', async () => {
      prisma.userSession.findFirst
        .mockResolvedValueOnce({ id: 's-current', createdAt: ago(5 * DAY) })
        .mockResolvedValueOnce({ id: 's-thief', createdAt: ago(DAY / 2) });

      await expect(service().remove(me, 's-thief', NOW)).resolves.toEqual({ ok: true, removed: 1 });

      expect(prisma.userSession.deleteMany).toHaveBeenCalledWith({
        where: { id: 's-thief', userId: 'u1' },
      });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.UserDevicesRemoved, {
        userId: 'u1',
        sessionIds: ['s-thief'],
        everywhereElse: false,
      });
    });

    it("refuses this device - that's Log out", async () => {
      await expect(service().remove(me, 's-current', NOW)).rejects.toThrow(BadRequestException);
      expect(prisma.userSession.deleteMany).not.toHaveBeenCalled();
    });

    it("refuses another account's device as gone", async () => {
      prisma.userSession.findFirst
        .mockResolvedValueOnce({ id: 's-current', createdAt: ago(5 * DAY) })
        .mockResolvedValueOnce(null);

      await expect(service().remove(me, 's-someone', NOW)).rejects.toThrow(NotFoundException);
      expect(prisma.userSession.deleteMany).not.toHaveBeenCalled();
    });

    it("a device signed in less than a day ago can't throw the owner's older one out", async () => {
      prisma.userSession.findFirst
        .mockResolvedValueOnce({ id: 's-current', createdAt: ago(60 * 60 * 1000) })
        .mockResolvedValueOnce({ id: 's-owner', createdAt: ago(90 * DAY) });

      await expect(service().remove(me, 's-owner', NOW)).rejects.toMatchObject({
        response: { code: 'DEVICE_TOO_NEW' },
      });
      expect(prisma.userSession.deleteMany).not.toHaveBeenCalled();
    });

    it('a new device may still remove one signed in after it', async () => {
      prisma.userSession.findFirst
        .mockResolvedValueOnce({ id: 's-current', createdAt: ago(60 * 60 * 1000) })
        .mockResolvedValueOnce({ id: 's-newer', createdAt: ago(60 * 1000) });

      await expect(service().remove(me, 's-newer', NOW)).resolves.toEqual({ ok: true, removed: 1 });
    });

    it('asks a token from before per-device sessions to sign in again', async () => {
      await expect(
        service().remove({ ...me, sessionId: undefined }, 's-other', NOW),
      ).rejects.toThrow('Sign in again');
    });
  });

  describe('removeOthers', () => {
    it('signs out every device but this one', async () => {
      prisma.userSession.findFirst.mockResolvedValue({ id: 's-current', createdAt: ago(3 * DAY) });
      prisma.userSession.findMany.mockResolvedValue([
        { id: 's-a', createdAt: ago(10 * DAY) },
        { id: 's-b', createdAt: ago(DAY) },
      ]);
      prisma.userSession.deleteMany.mockResolvedValue({ count: 2 });

      await expect(service().removeOthers(me, NOW)).resolves.toEqual({ ok: true, removed: 2 });

      expect(prisma.userSession.findMany).toHaveBeenCalledWith({
        where: { userId: 'u1', id: { not: 's-current' } },
        select: { id: true, createdAt: true },
      });
      expect(events.emit).toHaveBeenCalledWith(DomainEvents.UserDevicesRemoved, {
        userId: 'u1',
        sessionIds: ['s-a', 's-b'],
        everywhereElse: true,
      });
    });

    it('waits a day on a new device when older ones are signed in', async () => {
      prisma.userSession.findFirst.mockResolvedValue({ id: 's-current', createdAt: ago(1000) });
      prisma.userSession.findMany.mockResolvedValue([{ id: 's-owner', createdAt: ago(DAY) }]);

      await expect(service().removeOthers(me, NOW)).rejects.toThrow(ForbiddenException);
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('does nothing when this is the only device', async () => {
      prisma.userSession.findFirst.mockResolvedValue({ id: 's-current', createdAt: ago(1000) });
      prisma.userSession.findMany.mockResolvedValue([]);

      await expect(service().removeOthers(me, NOW)).resolves.toEqual({ ok: true, removed: 0 });
      expect(prisma.userSession.deleteMany).not.toHaveBeenCalled();
    });
  });
});

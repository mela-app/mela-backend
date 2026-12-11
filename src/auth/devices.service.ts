import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../common/prisma/prisma.service';
import { DomainEvents, UserDevicesRemovedPayload } from '../common/events/domain-events';
import { AuthenticatedUser } from './auth.types';

/**
 * How long a newly signed-in device must wait before it may sign out the
 * account's older devices. Someone who got into the account can't throw the
 * owner out - while the owner, on the device they had before, can remove
 * theirs at once. A forgotten password is still the way out (it signs out
 * everywhere).
 */
export const NEW_DEVICE_WAIT_MS = 24 * 60 * 60 * 1000;

const DEVICE_SELECT = {
  id: true,
  platform: true,
  deviceName: true,
  appVersion: true,
  createdAt: true,
  lastSeenAt: true,
} as const;

/**
 * The account's signed-in devices (docs/features/auth.md): each is a
 * session, so removing one signs that device out - its refresh token stops
 * working, its access token is refused on the next request (JwtAuthGuard),
 * and its realtime connection is closed at once.
 */
@Injectable()
export class DevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
  ) {}

  /** Newest use first, this device on top. */
  async list(user: AuthenticatedUser, now: Date = new Date()) {
    const sessions = await this.prisma.userSession.findMany({
      where: { userId: user.id },
      orderBy: { lastSeenAt: 'desc' },
      select: DEVICE_SELECT,
    });
    const current = sessions.find((session) => session.id === user.sessionId);
    const items = sessions
      .map((session) => ({ ...session, current: session.id === user.sessionId }))
      .sort((a, b) => Number(b.current) - Number(a.current));
    return {
      items,
      // When this device may sign out the others (null: it may now).
      canRemoveOthersAt: current ? this.removeOthersAt(current.createdAt, sessions, now) : null,
    };
  }

  /** Signs one of the account's other devices out. */
  async remove(user: AuthenticatedUser, sessionId: string, now: Date = new Date()) {
    if (sessionId === user.sessionId) {
      throw new BadRequestException({
        message: 'To sign out of this device, use Log out.',
        code: 'CURRENT_DEVICE',
      });
    }
    const [current, target] = await Promise.all([
      this.currentSession(user),
      this.prisma.userSession.findFirst({
        where: { id: sessionId, userId: user.id },
        select: { id: true, createdAt: true },
      }),
    ]);
    if (!target) throw new NotFoundException('That device is already signed out');
    this.assertMayRemove(current.createdAt, [target], now);
    const { count } = await this.prisma.userSession.deleteMany({
      where: { id: target.id, userId: user.id },
    });
    if (count > 0) this.emitRemoved(user.id, [target.id], false);
    return { ok: true, removed: count };
  }

  /** Signs out every device but this one. */
  async removeOthers(user: AuthenticatedUser, now: Date = new Date()) {
    const current = await this.currentSession(user);
    const others = await this.prisma.userSession.findMany({
      where: { userId: user.id, id: { not: current.id } },
      select: { id: true, createdAt: true },
    });
    this.assertMayRemove(current.createdAt, others, now);
    if (others.length === 0) return { ok: true, removed: 0 };
    const ids = others.map((session) => session.id);
    const { count } = await this.prisma.userSession.deleteMany({
      where: { userId: user.id, id: { in: ids } },
    });
    if (count > 0) this.emitRemoved(user.id, ids, true);
    return { ok: true, removed: count };
  }

  private async currentSession(user: AuthenticatedUser) {
    const current = user.sessionId
      ? await this.prisma.userSession.findFirst({
          where: { id: user.sessionId, userId: user.id },
          select: { id: true, createdAt: true },
        })
      : null;
    // Only an access token from before per-device sessions has none; sign in again.
    if (!current) throw new BadRequestException('Sign in again to manage your devices');
    return current;
  }

  // A device signed in less than a day ago can't remove ones signed in before it.
  private assertMayRemove(since: Date, targets: Array<{ createdAt: Date }>, now: Date): void {
    const opensAt = this.removeOthersAt(since, targets, now);
    if (opensAt === null) return;
    throw new ForbiddenException({
      message:
        "This device signed in less than a day ago, so it can't sign out your older devices yet. " +
        'If someone else got into your account, change your password - that signs out every device.',
      code: 'DEVICE_TOO_NEW',
      opensAt,
    });
  }

  private removeOthersAt(since: Date, others: Array<{ createdAt: Date }>, now: Date): Date | null {
    const opensAt = new Date(since.getTime() + NEW_DEVICE_WAIT_MS);
    if (opensAt.getTime() <= now.getTime()) return null;
    // Only older devices are protected; a newer one it can always remove.
    return others.some((other) => other.createdAt.getTime() < since.getTime()) ? opensAt : null;
  }

  private emitRemoved(userId: string, sessionIds: string[], everywhereElse: boolean) {
    this.events.emit(DomainEvents.UserDevicesRemoved, {
      userId,
      sessionIds,
      everywhereElse,
    } satisfies UserDevicesRemovedPayload);
  }
}

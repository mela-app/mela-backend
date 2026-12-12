import { NotFoundException } from '@nestjs/common';
import { LiveHealthRole, Prisma, SessionPlatform } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { LiveHealthService } from './live-health.service';

describe('LiveHealthService', () => {
  const prisma = {
    stream: { findUnique: jest.fn() },
    liveHealthSample: { createMany: jest.fn(), deleteMany: jest.fn() },
  };
  const service = () => new LiveHealthService(prisma as unknown as PrismaService);
  const now = new Date('2026-12-07T10:00:00Z');
  const client = { platform: SessionPlatform.ANDROID, version: '1.0.22', build: 32 };

  beforeEach(() => jest.clearAllMocks());

  it('keeps each reading with who, the app version and the numbers', async () => {
    prisma.stream.findUnique.mockResolvedValue({ endedAt: null });
    await expect(
      service().record(
        's1',
        'u1',
        [
          {
            role: LiveHealthRole.VIEWER,
            at: '2026-12-07T09:59:50Z',
            seconds: 10,
            deviceModel: ' TECNO KI5 ',
            network: 'cellular',
            protocol: 'udp',
            rttMs: 182.4,
            recvKbps: 1840.6,
            recvLossPct: 3.2,
            freezes: 1,
            audioConcealedPct: 4.1,
          },
          {
            role: LiveHealthRole.HOST,
            at: 'not checked here - a clock far off',
            seconds: 10,
            sendKbps: 2600,
            limitBandwidthPct: 40,
            sendKeyFrames: 3,
            sendPli: 5,
            steadySend: true,
            brightness: 22,
            sendLayers: [{ rid: 'f', width: 1280, height: 720, fps: 30, kbps: 2400 }],
          },
        ],
        client,
        now,
      ),
    ).resolves.toEqual({ ok: true, recorded: 2 });

    const [viewer, host] = prisma.liveHealthSample.createMany.mock.calls[0][0].data;
    expect(viewer).toMatchObject({
      streamId: 's1',
      userId: 'u1',
      role: LiveHealthRole.VIEWER,
      at: new Date('2026-12-07T09:59:50Z'),
      platform: SessionPlatform.ANDROID,
      appVersion: '1.0.22',
      deviceModel: 'TECNO KI5',
      rttMs: 182,
      recvKbps: 1841,
      recvLossPct: 3.2,
      freezes: 1,
      sendKbps: null,
      sendLayers: Prisma.DbNull,
    });
    // A reading whose time can't be right is put at when it arrived.
    expect(host.at).toEqual(now);
    expect(host).toMatchObject({ sendKeyFrames: 3, sendPli: 5, steadySend: true, brightness: 22 });
    expect(viewer).toMatchObject({
      sendKeyFrames: null,
      sendPli: null,
      steadySend: null,
      brightness: null,
    });
    expect(host.sendLayers).toEqual([{ rid: 'f', width: 1280, height: 720, fps: 30, kbps: 2400 }]);
  });

  it('refuses a live that does not exist', async () => {
    prisma.stream.findUnique.mockResolvedValue(null);
    await expect(service().record('nope', 'u1', [], client, now)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("ignores readings for a live that ended long ago - the app's last batch still counts", async () => {
    prisma.stream.findUnique.mockResolvedValue({ endedAt: new Date('2026-12-07T09:55:00Z') });
    const reading = {
      role: LiveHealthRole.VIEWER,
      at: '2026-12-07T09:55:00Z',
      seconds: 10,
    };
    await expect(service().record('s1', 'u1', [reading], client, now)).resolves.toEqual({
      ok: true,
      recorded: 1,
    });

    prisma.stream.findUnique.mockResolvedValue({ endedAt: new Date('2026-12-07T09:00:00Z') });
    await expect(service().record('s1', 'u1', [reading], client, now)).resolves.toEqual({
      ok: true,
      recorded: 0,
    });
    expect(prisma.liveHealthSample.createMany).toHaveBeenCalledTimes(1);
  });

  it('clears readings older than 30 days', async () => {
    prisma.liveHealthSample.deleteMany.mockResolvedValue({ count: 12 });
    await expect(service().sweep(now)).resolves.toBe(12);
    expect(prisma.liveHealthSample.deleteMany).toHaveBeenCalledWith({
      where: { at: { lt: new Date('2026-11-07T10:00:00Z') } },
    });
  });
});

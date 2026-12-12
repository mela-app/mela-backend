import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppClient } from '../activity/activity.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { LiveHealthSampleDto } from './live-health.dto';

const MINUTE_MS = 60 * 1000;
// The app sends what's left as it leaves a live: a little after the end still counts.
const AFTER_END_MS = 10 * MINUTE_MS;
// A reading from a phone whose clock is off: when it arrived instead.
const CLOCK_SLACK_MS = 15 * MINUTE_MS;
// Enough to look back at a bad week; the page is for fixing, not history.
export const LIVE_HEALTH_KEPT_DAYS = 30;

const int = (value: number | null | undefined) =>
  value === null || value === undefined ? null : Math.round(value);
const text = (value: string | null | undefined, max: number) => value?.trim().slice(0, max) || null;

/**
 * Stores how each live gets through to the people in it, as their apps
 * measure it (docs/features/live-health.md): the host's upload, every
 * viewer's download, what got lost and how often the picture froze. The
 * console's Live health page reads it (src/admin/live-health).
 */
@Injectable()
export class LiveHealthService {
  private readonly logger = new Logger(LiveHealthService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(
    streamId: string,
    userId: string,
    samples: LiveHealthSampleDto[],
    client: AppClient,
    now: Date = new Date(),
  ): Promise<{ ok: true; recorded: number }> {
    const stream = await this.prisma.stream.findUnique({
      where: { id: streamId },
      select: { endedAt: true },
    });
    if (!stream) throw new NotFoundException('Live not found');
    // Long over: whatever this is, it's not this live any more.
    if (stream.endedAt && now.getTime() - stream.endedAt.getTime() > AFTER_END_MS) {
      return { ok: true, recorded: 0 };
    }
    const rows = samples.map((sample): Prisma.LiveHealthSampleCreateManyInput => ({
      streamId,
      userId,
      role: sample.role,
      at: plausible(new Date(sample.at), now),
      seconds: sample.seconds,
      platform: client.platform ?? null,
      appVersion: client.version ?? null,
      deviceModel: text(sample.deviceModel, 120),
      network: text(sample.network, 20),
      quality: text(sample.quality, 20),
      protocol: text(sample.protocol, 10),
      candidate: text(sample.candidate, 10),
      rttMs: int(sample.rttMs),
      reconnects: int(sample.reconnects) ?? 0,
      sendKbps: int(sample.sendKbps),
      sendAudioKbps: int(sample.sendAudioKbps),
      sendWidth: int(sample.sendWidth),
      sendHeight: int(sample.sendHeight),
      sendFps: sample.sendFps ?? null,
      sendKeyFrames: int(sample.sendKeyFrames),
      sendPli: int(sample.sendPli),
      limitBandwidthPct: int(sample.limitBandwidthPct),
      limitCpuPct: int(sample.limitCpuPct),
      sendLossPct: sample.sendLossPct ?? null,
      sendRttMs: int(sample.sendRttMs),
      availableOutKbps: int(sample.availableOutKbps),
      encoder: text(sample.encoder, 120),
      steadySend: sample.steadySend ?? null,
      brightness: int(sample.brightness),
      sendLayers: sample.sendLayers?.length
        ? sample.sendLayers.map((layer) => ({
            rid: layer.rid ?? null,
            width: int(layer.width),
            height: int(layer.height),
            fps: layer.fps ?? null,
            kbps: int(layer.kbps),
          }))
        : Prisma.DbNull,
      recvKbps: int(sample.recvKbps),
      recvWidth: int(sample.recvWidth),
      recvHeight: int(sample.recvHeight),
      recvFps: sample.recvFps ?? null,
      recvLossPct: sample.recvLossPct ?? null,
      jitterMs: int(sample.jitterMs),
      freezes: int(sample.freezes),
      freezeMs: int(sample.freezeMs),
      pausedMs: int(sample.pausedMs),
      framesDropped: int(sample.framesDropped),
      delayMs: int(sample.delayMs),
      decoder: text(sample.decoder, 120),
      audioKbps: int(sample.audioKbps),
      audioLossPct: sample.audioLossPct ?? null,
      audioConcealedPct: sample.audioConcealedPct ?? null,
    }));
    if (rows.length > 0) await this.prisma.liveHealthSample.createMany({ data: rows });
    return { ok: true, recorded: rows.length };
  }

  /** Readings older than LIVE_HEALTH_KEPT_DAYS go (LiveHealthSweeper, every few hours). */
  async sweep(now: Date = new Date()): Promise<number> {
    try {
      const before = new Date(now.getTime() - LIVE_HEALTH_KEPT_DAYS * 24 * 60 * MINUTE_MS);
      const { count } = await this.prisma.liveHealthSample.deleteMany({
        where: { at: { lt: before } },
      });
      return count;
    } catch (error) {
      this.logger.warn(`Couldn't clear old live health readings: ${String(error)}`);
      return 0;
    }
  }
}

function plausible(at: Date, now: Date): Date {
  const time = at.getTime();
  return Number.isNaN(time) || Math.abs(now.getTime() - time) > CLOCK_SLACK_MS ? now : at;
}

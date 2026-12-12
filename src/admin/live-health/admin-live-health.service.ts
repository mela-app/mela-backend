import { Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { LiveHealthRole } from '@prisma/client';
import { ActivityRecordedPayload, DomainEvents } from '../../common/events/domain-events';
import { pageArgs, toPage } from '../../common/pagination/page-query.dto';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AdminPrincipal } from '../admin.guard';
import { LiveHealthExportQueryDto, LiveHealthListQueryDto } from './admin-live-health.dto';
import {
  buildHealthReport,
  gradeFromTotals,
  HealthGrade,
  HealthReading,
  HealthReport,
} from './live-health-report';

const DAY_MS = 24 * 60 * 60 * 1000;
// The LiveKit server's bandwidth, for "how close lives came to the limit": what
// Mela's server rents today - 1 Gbps since 2026-12-10, its own server in
// Amsterdam (50 Mbps before, on the shared VPS). Fixed in code, not an .env
// setting - change it here when the server moves (e.g. 10000 for a 10 Gbps port).
const SERVER_MBPS = 1000;
// A long live with a big audience: enough readings to see it, without loading a month.
const MAX_READINGS = 40_000;
// An export: the latest lives, each in full.
const EXPORT_LIVES = 10;

const PERSON_SELECT = {
  select: { id: true, username: true, displayName: true, avatarUrl: true },
} as const;

const LIVE_SELECT = {
  id: true,
  title: true,
  status: true,
  startedAt: true,
  endedAt: true,
  videoProvider: true,
  peakViewerCount: true,
  host: PERSON_SELECT,
} as const;

const READING_SELECT = {
  userId: true,
  role: true,
  at: true,
  seconds: true,
  platform: true,
  appVersion: true,
  deviceModel: true,
  network: true,
  protocol: true,
  candidate: true,
  rttMs: true,
  reconnects: true,
  sendKbps: true,
  sendHeight: true,
  sendFps: true,
  sendKeyFrames: true,
  sendPli: true,
  limitBandwidthPct: true,
  limitCpuPct: true,
  sendLossPct: true,
  availableOutKbps: true,
  encoder: true,
  steadySend: true,
  brightness: true,
  recvKbps: true,
  recvHeight: true,
  recvFps: true,
  recvLossPct: true,
  jitterMs: true,
  freezes: true,
  freezeMs: true,
  pausedMs: true,
  delayMs: true,
  decoder: true,
  audioKbps: true,
  audioLossPct: true,
  audioConcealedPct: true,
} as const;

interface ListRow {
  streamId: string;
  samples: number;
  people: number;
  viewers: number;
  firstAt: Date;
  lastAt: Date;
  hostSendKbps: number | null;
  hostHeight: number | null;
  hostLimitBandwidthPct: number | null;
  hostLossPct: number | null;
  viewerKbps: number | null;
  viewerLossPct: number | null;
  freezes: number | null;
  recvSeconds: number | null;
  pausedMs: number | null;
  audioConcealedPct: number | null;
  rttMs: number | null;
  tcpPeople: number;
}

const round = (value: number | null, places = 0) =>
  value === null ? null : Math.round(value * 10 ** places) / 10 ** places;

/**
 * The console's Live health page (docs/features/live-health.md): how each
 * live's video and sound got through, as the host's and viewers' apps
 * measured it - and what that says about where trouble came from.
 */
@Injectable()
export class AdminLiveHealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
  ) {}

  /** Lives measured in the last [days], newest first, each with its headline numbers and grade. */
  async list(query: LiveHealthListQueryDto, now: Date = new Date()) {
    const since = new Date(now.getTime() - query.days * DAY_MS);
    const { skip, take } = pageArgs(query);
    const [rows, totals] = await Promise.all([
      this.prisma.$queryRaw<ListRow[]>`
        SELECT "streamId",
          count(*)::int AS samples,
          count(DISTINCT "userId")::int AS people,
          count(DISTINCT "userId") FILTER (WHERE role = 'VIEWER')::int AS viewers,
          min(at) AS "firstAt",
          max(at) AS "lastAt",
          avg("sendKbps") FILTER (WHERE role = 'HOST')::float8 AS "hostSendKbps",
          (percentile_disc(0.5) WITHIN GROUP (ORDER BY "sendHeight") FILTER (WHERE role = 'HOST'))::float8 AS "hostHeight",
          avg("limitBandwidthPct") FILTER (WHERE role = 'HOST')::float8 AS "hostLimitBandwidthPct",
          avg("sendLossPct") FILTER (WHERE role = 'HOST')::float8 AS "hostLossPct",
          avg("recvKbps") FILTER (WHERE role <> 'HOST')::float8 AS "viewerKbps",
          avg("recvLossPct") FILTER (WHERE role <> 'HOST')::float8 AS "viewerLossPct",
          sum(freezes) FILTER (WHERE role <> 'HOST' AND "recvKbps" IS NOT NULL)::float8 AS freezes,
          sum(seconds) FILTER (WHERE role <> 'HOST' AND "recvKbps" IS NOT NULL)::float8 AS "recvSeconds",
          sum("pausedMs") FILTER (WHERE role <> 'HOST' AND "recvKbps" IS NOT NULL)::float8 AS "pausedMs",
          avg("audioConcealedPct") FILTER (WHERE role <> 'HOST')::float8 AS "audioConcealedPct",
          (percentile_disc(0.5) WITHIN GROUP (ORDER BY "rttMs"))::float8 AS "rttMs",
          count(DISTINCT "userId") FILTER (WHERE protocol = 'tcp')::int AS "tcpPeople"
        FROM live_health_samples
        WHERE at >= ${since}
        GROUP BY "streamId"
        ORDER BY max(at) DESC
        LIMIT ${take} OFFSET ${skip}`,
      this.prisma.$queryRaw<Array<{ lives: number }>>`
        SELECT count(DISTINCT "streamId")::int AS lives FROM live_health_samples WHERE at >= ${since}`,
    ]);
    const lives = await this.prisma.stream.findMany({
      where: { id: { in: rows.map((row) => row.streamId) } },
      select: LIVE_SELECT,
    });
    const byId = new Map(lives.map((live) => [live.id, live]));
    const items = rows.flatMap((row) => {
      const live = byId.get(row.streamId);
      if (!live) return [];
      const recvMinutes = (row.recvSeconds ?? 0) / 60;
      const totals = {
        hostLimitBandwidthPct: round(row.hostLimitBandwidthPct),
        hostLossPct: round(row.hostLossPct, 1),
        viewerLossPct: round(row.viewerLossPct, 1),
        freezesPerMinute: recvMinutes > 0 ? round((row.freezes ?? 0) / recvMinutes, 2) : null,
        pausedPct:
          recvMinutes > 0 ? round(((row.pausedMs ?? 0) / (recvMinutes * 60_000)) * 100, 1) : null,
        audioConcealedPct: round(row.audioConcealedPct, 1),
      };
      return [
        {
          live,
          samples: row.samples,
          people: row.people,
          viewers: row.viewers,
          firstAt: row.firstAt,
          lastAt: row.lastAt,
          hostSendKbps: round(row.hostSendKbps),
          hostHeight: round(row.hostHeight),
          viewerKbps: round(row.viewerKbps),
          rttMs: round(row.rttMs),
          tcpPeople: row.tcpPeople,
          ...totals,
          grade: gradeFromTotals(totals) satisfies HealthGrade,
        },
      ];
    });
    return { ...toPage(items, totals[0]?.lives ?? 0, query), serverMbps: SERVER_MBPS };
  }

  /** One live in full: its people, its minutes, and what went wrong. */
  async detail(streamId: string) {
    const live = await this.prisma.stream.findUnique({
      where: { id: streamId },
      select: LIVE_SELECT,
    });
    if (!live) throw new NotFoundException('Live not found');
    const { report, truncated } = await this.reportFor(streamId);
    const userIds = [...new Set(report.people.flatMap((person) => person.userId ?? []))];
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      ...PERSON_SELECT,
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    return {
      live,
      truncated,
      ...report,
      people: report.people.map((person) => ({
        ...person,
        user: person.userId ? (byId.get(person.userId) ?? null) : null,
      })),
    };
  }

  /**
   * Lives to hand to whoever tunes the video (docs/features/live-health.md,
   * "Exporting"): each live's numbers, findings, people and minutes - and
   * nobody's account: people are "Host", "Guest 1", "Viewer 3". Audited.
   */
  async export(admin: AdminPrincipal, query: LiveHealthExportQueryDto, now: Date = new Date()) {
    const since = new Date(now.getTime() - query.days * DAY_MS);
    const streamIds = query.streamId
      ? [query.streamId]
      : (
          await this.prisma.liveHealthSample.groupBy({
            by: ['streamId'],
            where: { at: { gte: since } },
            _max: { at: true },
            orderBy: { _max: { at: 'desc' } },
            take: EXPORT_LIVES,
          })
        ).map((row) => row.streamId);
    const lives = await this.prisma.stream.findMany({
      where: { id: { in: streamIds } },
      select: {
        id: true,
        title: true,
        status: true,
        startedAt: true,
        endedAt: true,
        videoProvider: true,
        peakViewerCount: true,
      },
    });
    const ordered = streamIds.flatMap((id) => lives.find((live) => live.id === id) ?? []);
    const exported = await Promise.all(
      ordered.map(async (live) => {
        const { report, truncated } = await this.reportFor(live.id);
        return { live, truncated, ...anonymized(report) };
      }),
    );
    this.events.emit(DomainEvents.ActivityRecorded, {
      action: 'live_health.exported',
      actorId: admin.id,
      metadata: { days: query.days, streamId: query.streamId ?? null, lives: exported.length },
    } satisfies ActivityRecordedPayload);
    return {
      generatedAt: now,
      days: query.days,
      serverMbps: SERVER_MBPS,
      lives: exported,
    };
  }

  private async reportFor(streamId: string): Promise<{ report: HealthReport; truncated: boolean }> {
    const readings: HealthReading[] = await this.prisma.liveHealthSample.findMany({
      where: { streamId },
      orderBy: { at: 'asc' },
      take: MAX_READINGS + 1,
      select: READING_SELECT,
    });
    const truncated = readings.length > MAX_READINGS;
    return {
      report: buildHealthReport(
        truncated ? readings.slice(0, MAX_READINGS) : readings,
        SERVER_MBPS,
      ),
      truncated,
    };
  }
}

// People by role and number instead of accounts: safe to pass on.
function anonymized(report: HealthReport) {
  const counters: Record<LiveHealthRole, number> = { HOST: 0, GUEST: 0, VIEWER: 0 };
  const labels = new Map<string, string>();
  return {
    ...report,
    people: report.people.map(({ userId, ...person }) => {
      const key = userId ?? `gone-${person.role}-${person.firstAt.getTime()}`;
      let label = labels.get(`${key}:${person.role}`);
      if (!label) {
        counters[person.role] += 1;
        label =
          person.role === LiveHealthRole.HOST
            ? 'Host'
            : `${person.role === LiveHealthRole.GUEST ? 'Guest' : 'Viewer'} ${counters[person.role]}`;
        labels.set(`${key}:${person.role}`, label);
      }
      return { label, ...person };
    }),
  };
}

import { LiveHealthRole } from '@prisma/client';
import { buildHealthReport, gradeFromTotals, HealthReading } from './live-health-report';

const start = new Date('2026-12-07T18:00:00Z').getTime();

function reading(
  overrides: Partial<HealthReading> & { minute: number; second?: number },
): HealthReading {
  const { minute, second = 0, ...rest } = overrides;
  return {
    userId: 'v1',
    role: LiveHealthRole.VIEWER,
    at: new Date(start + minute * 60_000 + second * 1000),
    seconds: 10,
    platform: 'ANDROID',
    appVersion: '1.0.22',
    deviceModel: 'TECNO KI5',
    network: 'cellular',
    protocol: 'udp',
    candidate: 'srflx',
    rttMs: 80,
    reconnects: 0,
    sendKbps: null,
    sendHeight: null,
    sendFps: null,
    limitBandwidthPct: null,
    limitCpuPct: null,
    sendLossPct: null,
    availableOutKbps: null,
    encoder: null,
    recvKbps: 2000,
    recvHeight: 720,
    recvFps: 29,
    recvLossPct: 0.2,
    jitterMs: 12,
    freezes: 0,
    freezeMs: 0,
    pausedMs: 0,
    delayMs: 420,
    decoder: 'c2.mtk.vp8.decoder',
    audioKbps: 30,
    audioLossPct: 0,
    audioConcealedPct: 0.5,
    ...rest,
  };
}

const host = (minute: number, overrides: Partial<HealthReading> = {}) =>
  reading({
    minute,
    userId: 'h',
    role: LiveHealthRole.HOST,
    network: 'wifi',
    recvKbps: null,
    recvHeight: null,
    recvFps: null,
    recvLossPct: null,
    audioKbps: null,
    audioConcealedPct: null,
    freezes: null,
    sendKbps: 2700,
    sendHeight: 720,
    sendFps: 30,
    limitBandwidthPct: 0,
    limitCpuPct: 0,
    sendLossPct: 0.1,
    availableOutKbps: 4000,
    ...overrides,
  });

const viewers = (
  minute: number,
  overrides: Partial<HealthReading> = {},
  ids = ['v1', 'v2', 'v3'],
) => ids.map((userId) => reading({ minute, userId, ...overrides }));

const minutes = (count: number) => Array.from({ length: count }, (_, minute) => minute);

describe('buildHealthReport', () => {
  it('a clean live: good everywhere, and it says so', () => {
    const report = buildHealthReport(
      minutes(5).flatMap((m) => [host(m), ...viewers(m)]),
      50,
    );
    expect(report.summary).toMatchObject({
      grade: 'good',
      viewers: 3,
      hostReported: true,
      hostSendKbps: 2700,
      viewerKbps: 2000,
      viewerHeight: 720,
      tcpPeople: 0,
    });
    expect(report.findings.map((f) => f.level)).not.toContain('bad');
    expect(report.findings.map((f) => f.title)).toEqual(
      expect.arrayContaining(["The host's upload kept up", 'Viewers received the live well']),
    );
    expect(report.people[0].role).toBe(LiveHealthRole.HOST);
    expect(report.timeline).toHaveLength(5);
    // Three phones at 2030 kbps each.
    expect(report.timeline[0].serverOutMbps).toBe(6.1);
  });

  it("everyone breaking up while the host's upload struggles: the host's network", () => {
    const report = buildHealthReport(
      minutes(5).flatMap((m) => [
        host(m, { limitBandwidthPct: 70, sendKbps: 900, sendHeight: 360 }),
        ...viewers(m, { recvLossPct: 6, freezes: 2 }),
      ]),
      50,
    );
    expect(report.summary.grade).toBe('poor');
    expect(report.findings[0]).toMatchObject({
      level: 'bad',
      title: "The host's upload held the video back 70% of the time",
    });
    expect(report.findings.map((f) => f.title)).toContainEqual(
      expect.stringContaining("while the host's upload struggled"),
    );
  });

  it("everyone breaking up while the host's upload is fine: the server or its route", () => {
    const report = buildHealthReport(
      minutes(5).flatMap((m) => [host(m), ...viewers(m, { recvLossPct: 8, freezes: 1 })]),
      50,
    );
    const shared = report.findings.find((f) => f.title.includes('same moments'));
    expect(shared?.title).toContain("while the host's upload was fine");
    expect(shared?.detail).toContain("server's bandwidth");
  });

  it('one viewer struggling on their own: their network', () => {
    const report = buildHealthReport(
      minutes(5).flatMap((m) => [
        host(m),
        ...viewers(m, {}, ['v1', 'v2']),
        reading({ minute: m, userId: 'v3', recvLossPct: 9, freezes: 3, pausedMs: 4000 }),
      ]),
      50,
    );
    const finding = report.findings.find((f) => f.title.includes('poor connection'));
    expect(finding).toMatchObject({
      level: 'warn',
      title: '1 viewer of 3 had a poor connection, at different times',
    });
    expect(finding?.detail).toContain('mobile data');
    expect(report.people.find((p) => p.userId === 'v3')?.grade).toBe('poor');
    expect(report.people.find((p) => p.userId === 'v1')?.grade).toBe('good');
  });

  it('TCP, a far server and a server near its limit are all called out', () => {
    const many = Array.from({ length: 16 }, (_, i) => `v${i}`);
    const report = buildHealthReport(
      minutes(3).flatMap((m) => [
        host(m, { rttMs: 320 }),
        ...viewers(m, { rttMs: 300, protocol: 'tcp', recvKbps: 2500 }, many),
      ]),
      50,
    );
    const titles = report.findings.map((f) => f.title);
    expect(titles).toContain('16 people connected over TCP instead of UDP');
    expect(titles).toContainEqual(expect.stringContaining('round trip to the server took'));
    expect(report.findings.find((f) => f.title.startsWith('The server sent out'))?.level).toBe(
      'bad',
    );
    expect(report.summary.peakServerOutMbps).toBeGreaterThan(35);
  });

  it("says so when the host's app or the viewers didn't report", () => {
    const report = buildHealthReport(
      minutes(2).flatMap((m) => viewers(m)),
      50,
    );
    expect(report.summary.hostReported).toBe(false);
    expect(report.findings.map((f) => f.title)).toContain("The host's app didn't report");
    const lonely = buildHealthReport([host(0), host(1)], 50);
    expect(lonely.findings.map((f) => f.title)).toContain('No viewer reported');
  });

  it('time on sound only and sound breaking up count against viewers', () => {
    const report = buildHealthReport(
      minutes(3).flatMap((m) => [host(m), ...viewers(m, { pausedMs: 3000, audioConcealedPct: 9 })]),
      50,
    );
    expect(report.summary.pausedPct).toBe(30);
    expect(report.findings.map((f) => f.title)).toEqual(
      expect.arrayContaining([
        'The server switched viewers to sound only 30% of the time',
        'The sound broke up: 9% of it had to be made up',
      ]),
    );
  });
});

describe('gradeFromTotals', () => {
  const clean = {
    hostLimitBandwidthPct: 0,
    hostLossPct: 0,
    viewerLossPct: 0.5,
    freezesPerMinute: 0,
    pausedPct: 0,
    audioConcealedPct: 1,
  };
  it('grades a live from its totals', () => {
    expect(gradeFromTotals(clean)).toBe('good');
    expect(gradeFromTotals({ ...clean, viewerLossPct: 3 })).toBe('fair');
    expect(gradeFromTotals({ ...clean, hostLimitBandwidthPct: 45 })).toBe('poor');
    expect(gradeFromTotals({ ...clean, freezesPerMinute: null, viewerLossPct: null })).toBe('good');
  });
});

import { LiveHealthRole } from '@prisma/client';

/**
 * Turns a live's connection readings (LiveHealthSample) into what the
 * console's Live health page shows (docs/features/live-health.md): each
 * person's connection, the live minute by minute, a grade, and - in plain
 * words - where the trouble came from: the host's upload, the server, or
 * the viewers' own networks. Pure: no database, so it's easy to test.
 */

/** The columns a report needs from each reading. */
export interface HealthReading {
  userId: string | null;
  role: LiveHealthRole;
  at: Date;
  seconds: number;
  platform: string | null;
  appVersion: string | null;
  deviceModel: string | null;
  network: string | null;
  protocol: string | null;
  candidate: string | null;
  rttMs: number | null;
  reconnects: number;
  sendKbps: number | null;
  sendHeight: number | null;
  sendFps: number | null;
  sendKeyFrames: number | null;
  sendPli: number | null;
  limitBandwidthPct: number | null;
  limitCpuPct: number | null;
  sendLossPct: number | null;
  availableOutKbps: number | null;
  encoder: string | null;
  steadySend: boolean | null;
  brightness: number | null;
  recvKbps: number | null;
  recvHeight: number | null;
  recvFps: number | null;
  recvLossPct: number | null;
  jitterMs: number | null;
  freezes: number | null;
  freezeMs: number | null;
  pausedMs: number | null;
  delayMs: number | null;
  decoder: string | null;
  audioKbps: number | null;
  audioLossPct: number | null;
  audioConcealedPct: number | null;
}

export type HealthGrade = 'good' | 'fair' | 'poor';
export type FindingLevel = 'bad' | 'warn' | 'good' | 'info';

export interface HealthFinding {
  level: FindingLevel;
  title: string;
  detail: string;
}

/** One person's connection over the live (per role: a viewer who came on stage shows twice). */
export interface HealthPerson {
  userId: string | null;
  role: LiveHealthRole;
  platform: string | null;
  appVersion: string | null;
  deviceModel: string | null;
  // The network they were on most of the time.
  network: string | null;
  protocol: string | null;
  candidate: string | null;
  samples: number;
  minutes: number;
  firstAt: Date;
  lastAt: Date;
  rttMs: number | null;
  reconnects: number;
  sendKbps: number | null;
  sendHeight: number | null;
  sendFps: number | null;
  // Full pictures (key frames) a minute on the biggest layer, and the
  // server's requests for one on any layer - null from older apps.
  keyFramesPerMinute: number | null;
  pliPerMinute: number | null;
  limitBandwidthPct: number | null;
  limitCpuPct: number | null;
  sendLossPct: number | null;
  availableOutKbps: number | null;
  encoder: string | null;
  // Share of the sending time the phone sent one steady copy (a weak
  // upload) - null from apps older than that.
  steadyPct: number | null;
  // The picture's median brightness, 0-100 (the host) - null before it was measured.
  brightness: number | null;
  recvKbps: number | null;
  recvHeight: number | null;
  recvFps: number | null;
  recvLossPct: number | null;
  jitterMs: number | null;
  freezes: number;
  freezesPerMinute: number | null;
  freezeSeconds: number;
  pausedPct: number | null;
  delayMs: number | null;
  decoder: string | null;
  audioLossPct: number | null;
  audioConcealedPct: number | null;
  grade: HealthGrade;
}

/** The live in one minute: how the host sent, how the viewers received, and what the server sent out. */
export interface HealthMinute {
  minute: Date;
  receivers: number;
  recvKbps: number | null;
  recvLossPct: number | null;
  freezes: number;
  pausedPct: number | null;
  audioConcealedPct: number | null;
  // Of the receivers this minute, those whose video broke up.
  struggling: number;
  hostSendKbps: number | null;
  hostHeight: number | null;
  hostFps: number | null;
  hostLimitBandwidthPct: number | null;
  hostLossPct: number | null;
  // What the reporting phones received in all - roughly what the server sent out.
  serverOutMbps: number;
}

export interface HealthSummary {
  people: number;
  viewers: number;
  guests: number;
  samples: number;
  minutes: number;
  hostReported: boolean;
  hostSendKbps: number | null;
  hostHeight: number | null;
  hostFps: number | null;
  hostLimitBandwidthPct: number | null;
  hostLimitCpuPct: number | null;
  hostLossPct: number | null;
  hostNetwork: string | null;
  viewerKbps: number | null;
  viewerHeight: number | null;
  viewerLossPct: number | null;
  freezesPerMinute: number | null;
  pausedPct: number | null;
  audioConcealedPct: number | null;
  rttMs: number | null;
  tcpPeople: number;
  relayPeople: number;
  cellularPeople: number;
  peakServerOutMbps: number;
  serverMbps: number;
  grade: HealthGrade;
}

export interface HealthReport {
  summary: HealthSummary;
  findings: HealthFinding[];
  people: HealthPerson[];
  timeline: HealthMinute[];
}

// Where a connection stops being fine: loss of video packets, freezes a
// minute, time on sound only, and sound made up for what didn't arrive.
const LOSS = { fair: 2, poor: 5 };
const FREEZES = { fair: 0.5, poor: 2 };
const PAUSED = { fair: 5, poor: 20 };
const CONCEALED = { fair: 3, poor: 8 };
// How much of the time the host's phone held the video back for its upload.
const HOST_LIMIT = { fair: 15, poor: 40 };
// Full pictures a minute on the host's biggest layer: each is several times
// an ordinary frame, so beyond one every 5 seconds the picture gets visibly
// softer, and at one every 2 seconds much softer.
const KEY_FRAMES = { fair: 12, poor: 30 };
// A picture darker than this (0-100) - a normally lit room comes out at about 45.
const DARK = 25;
const RTT = { fair: 150, poor: 250 };

const MINUTE_MS = 60_000;

const round = (value: number, places = 0) => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};

function mean(values: Array<number | null>, places = 0): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length === 0
    ? null
    : round(present.reduce((a, b) => a + b, 0) / present.length, places);
}

function median(values: Array<number | null>): number | null {
  const present = values.filter((value): value is number => value !== null).sort((a, b) => a - b);
  if (present.length === 0) return null;
  const middle = Math.floor(present.length / 2);
  return present.length % 2 ? present[middle] : round((present[middle - 1] + present[middle]) / 2);
}

function mostCommon(values: Array<string | null>): string | null {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) [best, bestCount] = [value, count];
  }
  return best;
}

const sum = (values: Array<number | null>) => values.reduce<number>((a, b) => a + (b ?? 0), 0);

const isReceiving = (reading: HealthReading) =>
  reading.recvKbps !== null || reading.audioKbps !== null;

const worse = (a: HealthGrade, b: HealthGrade): HealthGrade =>
  a === 'poor' || b === 'poor' ? 'poor' : a === 'fair' || b === 'fair' ? 'fair' : 'good';

function gradeOf(value: number | null, limits: { fair: number; poor: number }): HealthGrade {
  if (value === null) return 'good';
  return value >= limits.poor ? 'poor' : value >= limits.fair ? 'fair' : 'good';
}

function receiverGrade(person: {
  recvLossPct: number | null;
  freezesPerMinute: number | null;
  pausedPct: number | null;
  audioConcealedPct: number | null;
}): HealthGrade {
  return [
    gradeOf(person.recvLossPct, LOSS),
    gradeOf(person.freezesPerMinute, FREEZES),
    gradeOf(person.pausedPct, PAUSED),
    gradeOf(person.audioConcealedPct, CONCEALED),
  ].reduce(worse, 'good');
}

function senderGrade(person: {
  limitBandwidthPct: number | null;
  sendLossPct: number | null;
}): HealthGrade {
  return worse(gradeOf(person.limitBandwidthPct, HOST_LIMIT), gradeOf(person.sendLossPct, LOSS));
}

// A reading in which this person's video broke up.
const struggled = (reading: HealthReading) =>
  (reading.recvLossPct ?? 0) >= 3 || (reading.freezes ?? 0) > 0 || (reading.pausedMs ?? 0) > 0;

function personOf(readings: HealthReading[]): HealthPerson {
  const first = readings[0];
  const seconds = sum(readings.map((r) => r.seconds));
  const minutes = seconds / 60;
  const receiving = readings.filter(isReceiving);
  const receivingMinutes = sum(receiving.map((r) => r.seconds)) / 60;
  const sending = readings.filter((r) => r.sendKbps !== null);
  // Only readings from apps that count them: older ones would dilute the rate.
  const counted = sending.filter((r) => r.sendKeyFrames !== null);
  const countedMinutes = sum(counted.map((r) => r.seconds)) / 60;
  const perMinute = (values: Array<number | null>) =>
    countedMinutes > 0 ? round(sum(values) / countedMinutes, 1) : null;
  const freezes = sum(receiving.map((r) => r.freezes));
  const pausedMs = sum(receiving.map((r) => r.pausedMs));
  const toldSteady = sending.filter((r) => r.steadySend !== null);
  const person = {
    userId: first.userId,
    role: first.role,
    platform: mostCommon(readings.map((r) => r.platform)),
    appVersion: readings[readings.length - 1].appVersion,
    deviceModel: mostCommon(readings.map((r) => r.deviceModel)),
    network: mostCommon(readings.map((r) => r.network)),
    protocol: mostCommon(readings.map((r) => r.protocol)),
    candidate: mostCommon(readings.map((r) => r.candidate)),
    samples: readings.length,
    minutes: round(minutes, 1),
    firstAt: readings[0].at,
    lastAt: readings[readings.length - 1].at,
    rttMs: median(readings.map((r) => r.rttMs)),
    reconnects: sum(readings.map((r) => r.reconnects)),
    sendKbps: mean(sending.map((r) => r.sendKbps)),
    sendHeight: median(sending.map((r) => r.sendHeight)),
    sendFps: mean(
      sending.map((r) => r.sendFps),
      1,
    ),
    keyFramesPerMinute: perMinute(counted.map((r) => r.sendKeyFrames)),
    pliPerMinute: perMinute(counted.map((r) => r.sendPli)),
    limitBandwidthPct: mean(sending.map((r) => r.limitBandwidthPct)),
    limitCpuPct: mean(sending.map((r) => r.limitCpuPct)),
    sendLossPct: mean(
      sending.map((r) => r.sendLossPct),
      1,
    ),
    availableOutKbps: median(sending.map((r) => r.availableOutKbps)),
    encoder: mostCommon(sending.map((r) => r.encoder)),
    steadyPct:
      toldSteady.length > 0
        ? round((toldSteady.filter((r) => r.steadySend).length / toldSteady.length) * 100)
        : null,
    brightness: median(readings.map((r) => r.brightness)),
    recvKbps: mean(receiving.map((r) => r.recvKbps)),
    recvHeight: median(receiving.map((r) => r.recvHeight)),
    recvFps: mean(
      receiving.map((r) => r.recvFps),
      1,
    ),
    recvLossPct: mean(
      receiving.map((r) => r.recvLossPct),
      1,
    ),
    jitterMs: median(receiving.map((r) => r.jitterMs)),
    freezes,
    freezesPerMinute: receivingMinutes > 0 ? round(freezes / receivingMinutes, 2) : null,
    freezeSeconds: round(sum(receiving.map((r) => r.freezeMs)) / 1000, 1),
    pausedPct:
      receivingMinutes > 0 ? round((pausedMs / (receivingMinutes * MINUTE_MS)) * 100, 1) : null,
    delayMs: median(receiving.map((r) => r.delayMs)),
    decoder: mostCommon(receiving.map((r) => r.decoder)),
    audioLossPct: mean(
      receiving.map((r) => r.audioLossPct),
      1,
    ),
    audioConcealedPct: mean(
      receiving.map((r) => r.audioConcealedPct),
      1,
    ),
  };
  const grade = worse(
    receiving.length > 0 ? receiverGrade(person) : 'good',
    sending.length > 0 ? senderGrade(person) : 'good',
  );
  return { ...person, grade };
}

function timelineOf(readings: HealthReading[]): HealthMinute[] {
  const byMinute = new Map<number, HealthReading[]>();
  for (const reading of readings) {
    const minute = Math.floor(reading.at.getTime() / MINUTE_MS) * MINUTE_MS;
    const list = byMinute.get(minute);
    if (list) list.push(reading);
    else byMinute.set(minute, [reading]);
  }
  return [...byMinute.entries()]
    .sort(([a], [b]) => a - b)
    .map(([minute, list]) => {
      const receiving = list.filter(isReceiving);
      const host = list.filter((r) => r.role === LiveHealthRole.HOST && r.sendKbps !== null);
      // Each receiver's own average this minute, then added up: one phone counts once.
      const perPerson = new Map<string, HealthReading[]>();
      for (const reading of receiving) {
        const key = `${reading.userId}:${reading.role}`;
        perPerson.set(key, [...(perPerson.get(key) ?? []), reading]);
      }
      let outKbps = 0;
      let struggling = 0;
      for (const own of perPerson.values()) {
        outKbps +=
          (mean(own.map((r) => r.recvKbps)) ?? 0) + (mean(own.map((r) => r.audioKbps)) ?? 0);
        if (own.some(struggled)) struggling++;
      }
      const seconds = sum(receiving.map((r) => r.seconds));
      return {
        minute: new Date(minute),
        receivers: perPerson.size,
        recvKbps: mean(receiving.map((r) => r.recvKbps)),
        recvLossPct: mean(
          receiving.map((r) => r.recvLossPct),
          1,
        ),
        freezes: sum(receiving.map((r) => r.freezes)),
        pausedPct:
          seconds > 0
            ? round((sum(receiving.map((r) => r.pausedMs)) / (seconds * 1000)) * 100, 1)
            : null,
        audioConcealedPct: mean(
          receiving.map((r) => r.audioConcealedPct),
          1,
        ),
        struggling,
        hostSendKbps: mean(host.map((r) => r.sendKbps)),
        hostHeight: median(host.map((r) => r.sendHeight)),
        hostFps: mean(
          host.map((r) => r.sendFps),
          1,
        ),
        hostLimitBandwidthPct: mean(host.map((r) => r.limitBandwidthPct)),
        hostLossPct: mean(
          host.map((r) => r.sendLossPct),
          1,
        ),
        serverOutMbps: round(outKbps / 1000, 1),
      };
    });
}

const networkName = (network: string | null) =>
  network === 'cellular'
    ? 'mobile data'
    : network === 'wifi'
      ? 'Wi-Fi'
      : network === 'ethernet'
        ? 'a cable'
        : 'an unknown network';

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function findingsOf(
  summary: HealthSummary,
  people: HealthPerson[],
  timeline: HealthMinute[],
): HealthFinding[] {
  const findings: HealthFinding[] = [];
  const host = people.find((p) => p.role === LiveHealthRole.HOST);
  const receivers = people.filter((p) => p.role !== LiveHealthRole.HOST && p.recvKbps !== null);

  // The host's upload: every viewer gets only what the host's phone manages to send.
  if (!host || host.sendKbps === null) {
    findings.push({
      level: 'info',
      title: "The host's app didn't report",
      detail:
        "There's no measure of the host's upload: their app is older than the version that measures, or the live ran on Agora.",
    });
  } else {
    const limited = host.limitBandwidthPct ?? 0;
    if (limited >= HOST_LIMIT.fair) {
      findings.push({
        level: limited >= HOST_LIMIT.poor ? 'bad' : 'warn',
        title: `The host's upload held the video back ${limited}% of the time`,
        detail:
          `The host's phone sent ${host.sendKbps} kbps on average over ${networkName(host.network)}` +
          (host.availableOutKbps !== null
            ? ` (WebRTC estimated ${host.availableOutKbps} kbps available)`
            : '') +
          ". When the upload can't carry the camera, the phone lowers the picture for every viewer - no server can fix that. " +
          'A stronger Wi-Fi for the host, or a lower live quality, helps.',
      });
    } else {
      findings.push({
        level: 'good',
        title: "The host's upload kept up",
        detail: `The host's phone sent ${host.sendKbps} kbps on average over ${networkName(host.network)}${
          host.sendHeight ? `, at ${host.sendHeight}p` : ''
        }${host.sendFps ? ` and ${host.sendFps} frames a second` : ''}, and was held back by its upload only ${limited}% of the time.`,
      });
    }
    if ((host.limitCpuPct ?? 0) >= HOST_LIMIT.fair) {
      findings.push({
        level: 'warn',
        title: `The host's phone was too busy to encode ${host.limitCpuPct}% of the time`,
        detail: `${host.deviceModel ?? 'The phone'} couldn't keep up with encoding the camera (it lowered the picture to cope). Effects and beauty filters cost the most; an older phone may need a lower quality.`,
      });
    }
    if ((host.sendLossPct ?? 0) >= LOSS.fair) {
      findings.push({
        level: (host.sendLossPct ?? 0) >= LOSS.poor ? 'bad' : 'warn',
        title: `${host.sendLossPct}% of the host's video was lost on the way to the server`,
        detail:
          "Lost before the server even had it, so every viewer saw the damage. That's the host's network (or the server's own download).",
      });
    }
    const keyFrames = host.keyFramesPerMinute ?? 0;
    if (keyFrames >= KEY_FRAMES.fair) {
      findings.push({
        level: keyFrames >= KEY_FRAMES.poor ? 'bad' : 'warn',
        title: `The host's phone sent ${keyFrames} full pictures a minute`,
        detail:
          "Every viewer arriving, every home preview, and every viewer whose connection lost the picture asks the host's phone for a full picture" +
          (host.pliPerMinute !== null ? ` (asked ${host.pliPerMinute} times a minute)` : '') +
          ". A full picture is several times an ordinary one, so many of them leave less of the upload for detail, and every viewer's picture gets softer. " +
          "LiveKit's pli_throttle setting (infra/livekit/livekit.yaml) limits how often the server passes the asks on.",
      });
    }
    if ((host.steadyPct ?? 0) > 0) {
      findings.push({
        level: 'info',
        title: `The host's phone sent one steady copy ${host.steadyPct}% of the time`,
        detail:
          'Its upload proved too weak for the usual copies (180p, 360p and the best), so it sent one picture of up to 360p that adapts smoothly - instead of copies switching on and off, each switch freezing every viewer on it.',
      });
    }
    if (host.brightness !== null && host.brightness < DARK) {
      findings.push({
        level: 'warn',
        title: `The host's picture was dark: ${host.brightness}% brightness`,
        detail:
          'A normally lit room comes out at about 45%. In the dark the camera takes longer exposures and turns up its gain: the picture is dark and grainy, and grain costs data, so viewers get it blurrier too. Facing a light or a window helps most.',
      });
    }
  }

  if (receivers.length === 0) {
    findings.push({
      level: 'info',
      title: 'No viewer reported',
      detail:
        "Viewers report from the app version that measures. Viewers on the web player and older apps aren't counted.",
    });
  } else {
    // Everyone breaking up at the same moments points away from the viewers' own phones.
    const crowded = timeline.filter((minute) => minute.receivers >= 2);
    const shared = crowded.filter((minute) => minute.struggling / minute.receivers >= 0.6);
    const poorPeople = receivers.filter((p) => p.grade === 'poor');
    if (crowded.length > 0 && shared.length / crowded.length >= 0.2) {
      const hostBad = shared.filter(
        (minute) =>
          (minute.hostLimitBandwidthPct ?? 0) >= 30 || (minute.hostLossPct ?? 0) >= LOSS.fair,
      );
      const share = Math.round((shared.length / crowded.length) * 100);
      if (summary.hostReported && hostBad.length >= shared.length / 2) {
        findings.push({
          level: 'bad',
          title: `Most viewers broke up at the same moments (${share}% of the minutes) - while the host's upload struggled`,
          detail:
            "The trouble started at the host's phone: when its upload dropped, every viewer lost picture together. Fix the host's connection first.",
        });
      } else {
        findings.push({
          level: 'bad',
          title: `Most viewers broke up at the same moments (${share}% of the minutes) - while the host's upload was fine`,
          detail: summary.hostReported
            ? "The host's video reached the server well, then got lost on the way out to everyone at once: the server's bandwidth or its connection to your viewers is the likely cause, not their phones."
            : "Everyone at once points at the host or the server, not the viewers - the host's app didn't report, so it can't say which.",
        });
      }
    } else if (poorPeople.length > 0) {
      const networks = poorPeople.map((p) => p.network);
      const cellular = networks.filter((n) => n === 'cellular').length;
      findings.push({
        level: poorPeople.length / receivers.length >= 0.5 ? 'bad' : 'warn',
        title: `${plural(poorPeople.length, 'viewer')} of ${receivers.length} had a poor connection, at different times`,
        detail:
          "Their trouble didn't line up with everyone else's, so it was their own network" +
          (cellular > 0 ? ` (${cellular} of them on mobile data)` : '') +
          '. The server sends a lighter picture to a weak connection by itself.',
      });
    } else {
      findings.push({
        level: 'good',
        title: `Viewers received the live well`,
        detail: `${plural(receivers.length, 'viewer')} reported: ${summary.viewerKbps ?? 0} kbps on average${
          summary.viewerHeight ? ` at ${summary.viewerHeight}p` : ''
        }, ${summary.viewerLossPct ?? 0}% lost, ${summary.freezesPerMinute ?? 0} freezes a minute.`,
      });
    }

    if ((summary.pausedPct ?? 0) >= PAUSED.fair) {
      const paused = receivers.filter((p) => (p.pausedPct ?? 0) > 0).length;
      findings.push({
        level: (summary.pausedPct ?? 0) >= PAUSED.poor ? 'bad' : 'warn',
        title: `The server switched viewers to sound only ${summary.pausedPct}% of the time`,
        detail: `${plural(paused, 'viewer')} had the picture stopped (the sound went on) because their download couldn't carry even the lightest video.`,
      });
    }
    if ((summary.audioConcealedPct ?? 0) >= CONCEALED.fair) {
      findings.push({
        level: (summary.audioConcealedPct ?? 0) >= CONCEALED.poor ? 'bad' : 'warn',
        title: `The sound broke up: ${summary.audioConcealedPct}% of it had to be made up`,
        detail:
          "When sound doesn't arrive in time, the phone fills the gap - heard as robotic or cut-up voice. It follows the same lost packets as the video.",
      });
    }
  }

  if (summary.tcpPeople > 0) {
    findings.push({
      level: 'warn',
      title: `${plural(summary.tcpPeople, 'person', 'people')} connected over TCP instead of UDP`,
      detail:
        'Live video should travel over UDP (ports 50000-60000 on the server). Over TCP every lost packet holds up everything behind it - stutter and delay. Check the server firewall, or their network blocks UDP.',
    });
  }
  if (summary.relayPeople > 0) {
    findings.push({
      level: 'info',
      title: `${plural(summary.relayPeople, 'person', 'people')} went through a relay (TURN)`,
      detail: 'Their network blocks direct connections; a relay adds delay.',
    });
  }
  if (summary.rttMs !== null) {
    if (summary.rttMs >= RTT.fair) {
      findings.push({
        level: summary.rttMs >= RTT.poor ? 'bad' : 'warn',
        title: `A round trip to the server took ${summary.rttMs} ms`,
        detail:
          "That's far: the server is a long way from the people in the live, or the route to it is congested. Every lost packet takes that long to resend, so the picture recovers slowly.",
      });
    } else {
      findings.push({
        level: 'good',
        title: `The server is close: ${summary.rttMs} ms round trip`,
        detail: "Distance to the server isn't the problem.",
      });
    }
  }
  if (summary.peakServerOutMbps > 0) {
    const share = summary.peakServerOutMbps / summary.serverMbps;
    findings.push({
      level: share >= 0.7 ? 'bad' : share >= 0.5 ? 'warn' : 'info',
      title: `The server sent out up to ${summary.peakServerOutMbps} Mbps of its ${summary.serverMbps} Mbps`,
      detail:
        (share >= 0.7
          ? "That's close to its limit - past it, everyone's video and sound break up together. "
          : '') + 'Counted from the phones that reported; web viewers and older apps add to it.',
    });
  }
  const order: Record<FindingLevel, number> = { bad: 0, warn: 1, info: 2, good: 3 };
  return findings.sort((a, b) => order[a.level] - order[b.level]);
}

export function buildHealthReport(readings: HealthReading[], serverMbps: number): HealthReport {
  const sorted = [...readings].sort((a, b) => a.at.getTime() - b.at.getTime());
  const groups = new Map<string, HealthReading[]>();
  for (const reading of sorted) {
    const key = `${reading.userId ?? 'gone'}:${reading.role}`;
    const list = groups.get(key);
    if (list) list.push(reading);
    else groups.set(key, [reading]);
  }
  const roleOrder: Record<LiveHealthRole, number> = { HOST: 0, GUEST: 1, VIEWER: 2 };
  const gradeOrder: Record<HealthGrade, number> = { poor: 0, fair: 1, good: 2 };
  const people = [...groups.values()]
    .map(personOf)
    .sort(
      (a, b) => roleOrder[a.role] - roleOrder[b.role] || gradeOrder[a.grade] - gradeOrder[b.grade],
    );
  const timeline = timelineOf(sorted);
  const host = people.find((p) => p.role === LiveHealthRole.HOST && p.sendKbps !== null) ?? null;
  const receiving = sorted.filter((r) => r.role !== LiveHealthRole.HOST && isReceiving(r));
  const receivers = people.filter((p) => p.role !== LiveHealthRole.HOST && p.recvKbps !== null);
  const receivingSeconds = sum(receiving.map((r) => r.seconds));
  const span =
    sorted.length > 0
      ? (sorted[sorted.length - 1].at.getTime() - sorted[0].at.getTime()) / MINUTE_MS
      : 0;

  const viewerGrades = receivers.map((p) => p.grade);
  const poorShare =
    viewerGrades.filter((g) => g === 'poor').length / Math.max(1, viewerGrades.length);
  const fairShare =
    viewerGrades.filter((g) => g !== 'good').length / Math.max(1, viewerGrades.length);
  const crowdGrade: HealthGrade = poorShare >= 0.5 ? 'poor' : fairShare >= 0.25 ? 'fair' : 'good';

  const summary: HealthSummary = {
    people: new Set(people.map((p) => p.userId)).size,
    viewers: people.filter((p) => p.role === LiveHealthRole.VIEWER).length,
    guests: people.filter((p) => p.role === LiveHealthRole.GUEST).length,
    samples: sorted.length,
    minutes: round(span, 1),
    hostReported: host !== null,
    hostSendKbps: host?.sendKbps ?? null,
    hostHeight: host?.sendHeight ?? null,
    hostFps: host?.sendFps ?? null,
    hostLimitBandwidthPct: host?.limitBandwidthPct ?? null,
    hostLimitCpuPct: host?.limitCpuPct ?? null,
    hostLossPct: host?.sendLossPct ?? null,
    hostNetwork: host?.network ?? null,
    viewerKbps: mean(receiving.map((r) => r.recvKbps)),
    viewerHeight: median(receiving.map((r) => r.recvHeight)),
    viewerLossPct: mean(
      receiving.map((r) => r.recvLossPct),
      1,
    ),
    freezesPerMinute:
      receivingSeconds > 0
        ? round(sum(receiving.map((r) => r.freezes)) / (receivingSeconds / 60), 2)
        : null,
    pausedPct:
      receivingSeconds > 0
        ? round((sum(receiving.map((r) => r.pausedMs)) / (receivingSeconds * 1000)) * 100, 1)
        : null,
    audioConcealedPct: mean(
      receiving.map((r) => r.audioConcealedPct),
      1,
    ),
    rttMs: median(sorted.map((r) => r.rttMs)),
    tcpPeople: people.filter((p) => p.protocol === 'tcp').length,
    relayPeople: people.filter((p) => p.candidate === 'relay').length,
    cellularPeople: people.filter((p) => p.network === 'cellular').length,
    peakServerOutMbps: Math.max(0, ...timeline.map((m) => m.serverOutMbps)),
    serverMbps,
    grade: worse(host ? senderGrade(host) : 'good', crowdGrade),
  };
  return { summary, findings: findingsOf(summary, people, timeline), people, timeline };
}

/** A live's grade from its totals alone - the Live health list, before opening one. */
export function gradeFromTotals(totals: {
  hostLimitBandwidthPct: number | null;
  hostLossPct: number | null;
  viewerLossPct: number | null;
  freezesPerMinute: number | null;
  pausedPct: number | null;
  audioConcealedPct: number | null;
}): HealthGrade {
  return worse(
    senderGrade({
      limitBandwidthPct: totals.hostLimitBandwidthPct,
      sendLossPct: totals.hostLossPct,
    }),
    receiverGrade({
      recvLossPct: totals.viewerLossPct,
      freezesPerMinute: totals.freezesPerMinute,
      pausedPct: totals.pausedPct,
      audioConcealedPct: totals.audioConcealedPct,
    }),
  );
}

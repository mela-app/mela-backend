import { applyDecorators } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { LiveHealthRole } from '@prisma/client';

// A measurement the app may leave out (or send as null), never negative.
function Measure(max: number) {
  return applyDecorators(
    IsOptional(),
    IsNumber({ allowNaN: false, allowInfinity: false }),
    Min(0),
    Max(max),
  );
}

function Label(max = 60) {
  return applyDecorators(IsOptional(), IsString(), MaxLength(max));
}

// The biggest numbers a phone could honestly report over one window.
const KBPS = 200_000;
const MS = 600_000;
const PIXELS = 10_000;

/** One simulcast layer the phone sent (docs/features/live-health.md). */
export class LiveHealthLayerDto {
  @Label(8)
  rid?: string;

  @Measure(PIXELS)
  width?: number;

  @Measure(PIXELS)
  height?: number;

  @Measure(240)
  fps?: number;

  @Measure(KBPS)
  kbps?: number;
}

/**
 * How a live got through to one phone over a few seconds - the app's
 * LiveHealthProbe (docs/features/live-health.md). Everything but the role
 * and the window may be missing: a viewer sends nothing, a host receives
 * nothing, and a reading after a reconnect has gaps.
 */
export class LiveHealthSampleDto {
  @IsIn(Object.values(LiveHealthRole))
  role!: LiveHealthRole;

  // The end of the window on the phone's clock.
  @IsDateString()
  at!: string;

  @IsInt()
  @Min(1)
  @Max(600)
  seconds!: number;

  @Label(120)
  deviceModel?: string;

  @Label(20)
  network?: string;

  @Label(20)
  quality?: string;

  @Label(10)
  protocol?: string;

  @Label(10)
  candidate?: string;

  @Measure(MS)
  rttMs?: number;

  @Measure(1_000)
  reconnects?: number;

  @Measure(KBPS)
  sendKbps?: number;

  @Measure(KBPS)
  sendAudioKbps?: number;

  @Measure(PIXELS)
  sendWidth?: number;

  @Measure(PIXELS)
  sendHeight?: number;

  @Measure(240)
  sendFps?: number;

  // Full pictures (key frames) the biggest layer sent, and the server's
  // requests for them on all layers.
  @Measure(10_000)
  sendKeyFrames?: number;

  @Measure(100_000)
  sendPli?: number;

  @Measure(100)
  limitBandwidthPct?: number;

  @Measure(100)
  limitCpuPct?: number;

  @Measure(100)
  sendLossPct?: number;

  @Measure(MS)
  sendRttMs?: number;

  @Measure(10_000_000)
  availableOutKbps?: number;

  @Label(120)
  encoder?: string;

  // One steady copy instead of the usual ones (a weak upload).
  @IsOptional()
  @IsBoolean()
  steadySend?: boolean;

  // The host's picture, 0 black to 100 white.
  @Measure(100)
  brightness?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => LiveHealthLayerDto)
  sendLayers?: LiveHealthLayerDto[];

  @Measure(KBPS)
  recvKbps?: number;

  @Measure(PIXELS)
  recvWidth?: number;

  @Measure(PIXELS)
  recvHeight?: number;

  @Measure(240)
  recvFps?: number;

  @Measure(100)
  recvLossPct?: number;

  @Measure(MS)
  jitterMs?: number;

  @Measure(10_000)
  freezes?: number;

  @Measure(MS)
  freezeMs?: number;

  @Measure(MS)
  pausedMs?: number;

  @Measure(1_000_000)
  framesDropped?: number;

  @Measure(MS)
  delayMs?: number;

  @Label(120)
  decoder?: string;

  @Measure(KBPS)
  audioKbps?: number;

  @Measure(100)
  audioLossPct?: number;

  @Measure(100)
  audioConcealedPct?: number;
}

export class LiveHealthSamplesDto {
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => LiveHealthSampleDto)
  samples!: LiveHealthSampleDto[];
}

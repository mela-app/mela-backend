import { Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { LiveHealthService } from './live-health.service';

const SWEEP_EVERY_MS = 6 * 60 * 60 * 1000;

/** Clears old connection readings every few hours (LiveHealthService.sweep). */
@Injectable()
export class LiveHealthSweeper {
  constructor(private readonly health: LiveHealthService) {}

  @Interval(SWEEP_EVERY_MS)
  async sweep(): Promise<void> {
    await this.health.sweep();
  }
}

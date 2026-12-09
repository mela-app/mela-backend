import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { appClientOf } from '../activity/activity.service';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { LiveHealthSamplesDto } from './live-health.dto';
import { LiveHealthService } from './live-health.service';

/**
 * The app's connection readings during a live (docs/features/live-health.md):
 * a minute's worth at a time from the host, each guest and each viewer.
 */
@Controller('streams')
export class LiveHealthController {
  constructor(private readonly health: LiveHealthService) {}

  @Post(':id/health')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  // A minute's batch, plus the last one when leaving - and room to switch lives.
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  report(
    @Param('id', ParseUUIDPipe) streamId: string,
    @Body() dto: LiveHealthSamplesDto,
    @Headers() headers: Record<string, unknown>,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.health.record(streamId, user.id, dto.samples, appClientOf(headers));
  }
}

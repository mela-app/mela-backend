import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminPermission } from '@prisma/client';
import {
  ADMIN_API_THROTTLE,
  AdminGuard,
  AdminPrincipal,
  CurrentAdmin,
  RequirePermission,
} from '../admin.guard';
import { LiveHealthExportQueryDto, LiveHealthListQueryDto } from './admin-live-health.dto';
import { AdminLiveHealthService } from './admin-live-health.service';

// How lives got through is part of watching lives (docs/features/live-health.md).
@Controller('admin/live-health')
@UseGuards(AdminGuard)
@Throttle(ADMIN_API_THROTTLE)
@RequirePermission(AdminPermission.VIEW_LIVES)
export class AdminLiveHealthController {
  constructor(private readonly health: AdminLiveHealthService) {}

  @Get()
  list(@Query() query: LiveHealthListQueryDto) {
    return this.health.list(query);
  }

  // Before ':streamId', which would take "export" for one.
  @Get('export')
  export(@CurrentAdmin() admin: AdminPrincipal, @Query() query: LiveHealthExportQueryDto) {
    return this.health.export(admin, query);
  }

  @Get(':streamId')
  detail(@Param('streamId', ParseUUIDPipe) streamId: string) {
    return this.health.detail(streamId);
  }
}

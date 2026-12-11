import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedUser } from './auth.types';
import { CurrentUser } from './current-user.decorator';
import { DevicesService } from './devices.service';
import { JwtAuthGuard } from './jwt-auth.guard';

/** The account's signed-in devices: see them, sign one or all the others out (docs/features/auth.md). */
@Controller('me/devices')
@UseGuards(JwtAuthGuard)
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.devices.list(user);
  }

  @Post('sign-out-others')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  removeOthers(@CurrentUser() user: AuthenticatedUser) {
    return this.devices.removeOthers(user);
  }

  @Delete(':sessionId')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.devices.remove(user, sessionId);
  }
}

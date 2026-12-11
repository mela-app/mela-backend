import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminPermission } from '@prisma/client';
import {
  ListSellersQueryDto,
  SellerDecisionDto,
  SellerDecisionWithReasonDto,
  SellerLimitDto,
} from '../../sellers/dto/seller.dto';
import { SellersService } from '../../sellers/sellers.service';
import {
  ADMIN_API_THROTTLE,
  AdminGuard,
  AdminPrincipal,
  CurrentAdmin,
  RequirePermission,
} from '../admin.guard';

/**
 * Seller applications and sellers (docs/features/shop.md): approve, reject,
 * pause, resume, revoke, and a seller's own product limit.
 */
@Controller('admin/shop/sellers')
@UseGuards(AdminGuard)
@Throttle(ADMIN_API_THROTTLE)
@RequirePermission(AdminPermission.VIEW_SHOP)
export class AdminSellersController {
  constructor(private readonly sellers: SellersService) {}

  @Get()
  list(@Query() query: ListSellersQueryDto) {
    return this.sellers.list(query);
  }

  @Get(':userId')
  detail(@Param('userId', ParseUUIDPipe) userId: string) {
    return this.sellers.detail(userId);
  }

  @Post(':userId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  approve(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() _dto: SellerDecisionDto,
  ) {
    return this.sellers.decide(admin, userId, 'approve', undefined);
  }

  @Post(':userId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  reject(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SellerDecisionWithReasonDto,
  ) {
    return this.sellers.decide(admin, userId, 'reject', dto.reason);
  }

  @Post(':userId/pause')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  pause(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SellerDecisionWithReasonDto,
  ) {
    return this.sellers.decide(admin, userId, 'pause', dto.reason);
  }

  @Post(':userId/resume')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  resume(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() _dto: SellerDecisionDto,
  ) {
    return this.sellers.decide(admin, userId, 'resume', undefined);
  }

  @Post(':userId/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  revoke(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SellerDecisionWithReasonDto,
  ) {
    return this.sellers.decide(admin, userId, 'revoke', dto.reason);
  }

  // The seller asked to stop selling: close the shop (no penalty)...
  @Post(':userId/close')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  close(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() _dto: SellerDecisionDto,
  ) {
    return this.sellers.decide(admin, userId, 'close', undefined);
  }

  // ...or keep it open, saying why.
  @Post(':userId/close/decline')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  declineClose(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SellerDecisionWithReasonDto,
  ) {
    return this.sellers.declineClose(admin, userId, dto.reason);
  }

  @Patch(':userId/limit')
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  setLimit(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SellerLimitDto,
  ) {
    return this.sellers.setProductLimit(admin, userId, dto.productLimit);
  }
}

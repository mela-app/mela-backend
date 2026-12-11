import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminPermission } from '@prisma/client';
import { ListProductsQueryDto, ProductModerationDto } from '../../products/dto/product.dto';
import { ProductsService } from '../../products/products.service';
import {
  ADMIN_API_THROTTLE,
  AdminGuard,
  AdminPrincipal,
  CurrentAdmin,
  RequirePermission,
} from '../admin.guard';

/** Sellers' products (docs/features/shop.md): hide, show again, remove. */
@Controller('admin/shop/products')
@UseGuards(AdminGuard)
@Throttle(ADMIN_API_THROTTLE)
@RequirePermission(AdminPermission.VIEW_SHOP)
export class AdminProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  list(@Query() query: ListProductsQueryDto) {
    return this.products.adminList(query);
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.products.adminDetail(id);
  }

  @Post(':id/hide')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  hide(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProductModerationDto,
  ) {
    return this.products.moderate(admin, id, 'hide', dto.reason);
  }

  @Post(':id/unhide')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  unhide(@CurrentAdmin() admin: AdminPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.moderate(admin, id, 'unhide', undefined);
  }

  @Post(':id/remove')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(AdminPermission.MANAGE_SHOP)
  remove(
    @CurrentAdmin() admin: AdminPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProductModerationDto,
  ) {
    return this.products.moderate(admin, id, 'remove', dto.reason);
  }
}

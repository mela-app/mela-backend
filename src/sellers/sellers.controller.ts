import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ApplySellerDto, UpdateShopDto } from './dto/seller.dto';
import { SellersService } from './sellers.service';

/**
 * The person's own shop (docs/features/shop.md):
 * `GET /v1/me/seller` - their application or shop, and whether they may apply;
 * `POST apply` - send an application; `PATCH` - change the shop's details.
 */
@Controller('me/seller')
@UseGuards(JwtAuthGuard)
export class MySellerController {
  constructor(private readonly sellers: SellersService) {}

  @Get()
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.sellers.mine(user.id);
  }

  @Post('apply')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  apply(@CurrentUser() user: AuthenticatedUser, @Body() dto: ApplySellerDto) {
    return this.sellers.apply(user.id, dto);
  }

  @Patch()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  update(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateShopDto) {
    return this.sellers.updateMine(user.id, dto);
  }
}

/** What anyone may read about shops: `GET /v1/shop/categories`. */
@Controller('shop')
export class ShopController {
  constructor(private readonly sellers: SellersService) {}

  @Get('categories')
  categories() {
    return this.sellers.categories();
  }
}

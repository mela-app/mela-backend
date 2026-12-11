import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard';
import { ShopFeedQueryDto, ShopSearchQueryDto, ShopsSearchQueryDto } from './dto/shop-feed.dto';
import { ShopFeedService } from './shop-feed.service';

/**
 * The Shopping tab (docs/features/shop.md, phase 3): `GET /v1/shop/feed`,
 * `GET /v1/shop/search`, `GET /v1/shop/live` and `GET /v1/shop/sellers/search`.
 * Signed in or not; signed in, blocks and who may watch which live apply.
 */
@Controller('shop')
@UseGuards(OptionalJwtAuthGuard)
export class ShopFeedController {
  constructor(private readonly shop: ShopFeedService) {}

  @Get('feed')
  feed(@CurrentUser() user: AuthenticatedUser | undefined, @Query() query: ShopFeedQueryDto) {
    return this.shop.feed(user?.id, query);
  }

  // Searches run as someone types (the app waits for a pause): room for that.
  @Get('search')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  search(@CurrentUser() user: AuthenticatedUser | undefined, @Query() query: ShopSearchQueryDto) {
    return this.shop.search(user?.id, query);
  }

  @Get('live')
  live(@CurrentUser() user: AuthenticatedUser | undefined) {
    return this.shop.liveRow(user?.id);
  }

  @Get('sellers/search')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  searchShops(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() query: ShopsSearchQueryDto,
  ) {
    return this.shop.searchShops(user?.id, query.q);
  }
}

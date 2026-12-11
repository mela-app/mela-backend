import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard';
import { ProductWantsQueryDto, SetShowcaseDto } from './dto/showcase.dto';
import { ShowcaseService } from './showcase.service';

/**
 * Products in a live (docs/features/shop.md): `PUT/DELETE /streams/:id/showcase`
 * (the host shows one, swipes, shrinks, moves, takes it away), `GET
 * /streams/:id/products` (the 🛍 list), `POST /streams/:id/products/:productId/want`.
 */
@Controller('streams/:streamId')
export class ShowcaseController {
  constructor(private readonly showcase: ShowcaseService) {}

  // Swipes and drags send one each: generous, still bounded.
  @Put('showcase')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  set(
    @CurrentUser() user: AuthenticatedUser,
    @Param('streamId', ParseUUIDPipe) streamId: string,
    @Body() dto: SetShowcaseDto,
  ) {
    return this.showcase.set(streamId, user.id, dto);
  }

  @Delete('showcase')
  @UseGuards(JwtAuthGuard)
  clear(
    @CurrentUser() user: AuthenticatedUser,
    @Param('streamId', ParseUUIDPipe) streamId: string,
  ) {
    return this.showcase.clear(streamId, user.id);
  }

  // Signed in or not: the web player shows the list too.
  @Get('products')
  @UseGuards(OptionalJwtAuthGuard)
  shown(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('streamId', ParseUUIDPipe) streamId: string,
  ) {
    return this.showcase.shown(streamId, user?.id);
  }

  @Post('products/:productId/want')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  want(
    @CurrentUser() user: AuthenticatedUser,
    @Param('streamId', ParseUUIDPipe) streamId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.showcase.want(streamId, productId, user.id);
  }
}

/** `GET /me/products/:id/wants` - for the seller: who wanted a product in their lives. */
@Controller('me/products/:productId/wants')
@UseGuards(JwtAuthGuard)
export class ProductWantsController {
  constructor(private readonly showcase: ShowcaseService) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Query() query: ProductWantsQueryDto,
  ) {
    return this.showcase.wantsOf(productId, user.id, query.cursor);
  }
}

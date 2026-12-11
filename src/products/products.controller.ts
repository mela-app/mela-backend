import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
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
import {
  CreateProductDto,
  DiscardProductPhotosDto,
  ProductPhotoUploadUrlDto,
  ShopPageQueryDto,
  SoldOutDto,
  UpdateProductDto,
} from './dto/product.dto';
import { ProductsService } from './products.service';

/**
 * The seller's own products (docs/features/shop.md): `GET /v1/me/products`,
 * `POST photo-upload-url`, `POST photos/discard`, `POST` add, `PATCH :id` change,
 * `PUT :id/sold-out` mark, `DELETE :id`.
 */
@Controller('me/products')
@UseGuards(JwtAuthGuard)
export class MyProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.products.mine(user.id);
  }

  // Up to 5 photos a product, and retries: room for a few products a minute.
  @Post('photo-upload-url')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  photoUploadUrl(@CurrentUser() user: AuthenticatedUser, @Body() dto: ProductPhotoUploadUrlDto) {
    return this.products.createPhotoUploadUrl(user.id, dto.contentType);
  }

  // The seller removed photos they uploaded but never saved: deleted from storage.
  @Post('photos/discard')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  discardPhotos(@CurrentUser() user: AuthenticatedUser, @Body() dto: DiscardProductPhotosDto) {
    return this.products.discardPhotos(user.id, dto.keys);
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateProductDto) {
    return this.products.create(user.id, dto);
  }

  @Patch(':id')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
  ) {
    return this.products.update(user.id, id, dto);
  }

  @Put(':id/sold-out')
  setSoldOut(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SoldOutDto,
  ) {
    return this.products.setSoldOut(user.id, id, dto.soldOut);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.remove(user.id, id);
  }
}

/**
 * What buyers see: `GET /v1/shop/sellers/:sellerId/products` (a seller's
 * shop, a page at a time) and `GET /v1/products/:id`.
 */
@Controller()
@UseGuards(OptionalJwtAuthGuard)
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get('shop/sellers/:sellerId/products')
  shop(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('sellerId', ParseUUIDPipe) sellerId: string,
    @Query() query: ShopPageQueryDto,
  ) {
    return this.products.shop(sellerId, user?.id, query.cursor);
  }

  @Get('products/:id')
  detail(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.products.detail(id, user?.id);
  }
}

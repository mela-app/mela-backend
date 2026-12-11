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
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ProductContactDto, ProductContactsQueryDto } from './dto/product-contact.dto';
import { ProductContactsService } from './product-contacts.service';

/**
 * Contacting a seller (docs/features/shop.md): `POST /v1/products/:id/contact`
 * (a Call or Message tap; a call gets the phone), and for the seller
 * `GET /v1/me/products/:id/contacts`.
 */
@Controller()
@UseGuards(JwtAuthGuard)
export class ProductContactsController {
  constructor(private readonly contacts: ProductContactsService) {}

  @Post('products/:productId/contact')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  contact(
    @CurrentUser() user: AuthenticatedUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: ProductContactDto,
  ) {
    return this.contacts.contact(productId, user.id, dto.channel, dto.streamId);
  }

  @Get('me/products/:productId/contacts')
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Query() query: ProductContactsQueryDto,
  ) {
    return this.contacts.contactsOf(productId, user.id, query.cursor);
  }
}

import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { StorageModule } from '../common/storage/storage.module';
import { SellersModule } from '../sellers/sellers.module';
import { SocialModule } from '../social/social.module';
import { StreamsModule } from '../streams/streams.module';
import { ProductContactsController } from './product-contacts.controller';
import { ProductContactsService } from './product-contacts.service';
import { ProductSearchListener } from './product-search.listener';
import { MyProductsController, ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { ShopFeedController } from './shop-feed.controller';
import { ShopFeedService } from './shop-feed.service';

/**
 * Live shopping (docs/features/shop.md): a seller's products and the shop
 * buyers see (phase 2); the Shopping tab's feed and search (phase 3);
 * contacting sellers (phase 5).
 */
@Module({
  // AuthModule: the JWT guards. SellersModule: who sells. SocialModule: blocks.
  // ChatModule: live chat's phrase filter. StorageModule: photos.
  // StreamsModule: who is live, and who may watch them.
  imports: [AuthModule, SellersModule, SocialModule, ChatModule, StorageModule, StreamsModule],
  controllers: [
    ShopFeedController,
    MyProductsController,
    ProductsController,
    ProductContactsController,
  ],
  providers: [ProductsService, ShopFeedService, ProductSearchListener, ProductContactsService],
  // The admin console hides and removes products.
  exports: [ProductsService],
})
export class ProductsModule {}

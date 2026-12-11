import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { MySellerController, ShopController } from './sellers.controller';
import { SellersService } from './sellers.service';

/**
 * Live shopping, phase 1 (docs/features/shop.md): applying to sell, and the
 * seller's status. Products and the live showcase ask `assertSelling`.
 */
@Module({
  // AuthModule: the JWT guard. ChatModule: the phrase filter for shop details.
  imports: [AuthModule, ChatModule],
  controllers: [MySellerController, ShopController],
  providers: [SellersService],
  exports: [SellersService],
})
export class SellersModule {}

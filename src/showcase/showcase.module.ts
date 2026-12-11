import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SocialModule } from '../social/social.module';
import { StreamsModule } from '../streams/streams.module';
import { ProductWantsController, ShowcaseController } from './showcase.controller';
import { ShowcaseService } from './showcase.service';

/**
 * Showing products in a live (docs/features/shop.md, phase 4); phones hear of
 * it through `stream:showcase` and, the seller, `stream:wants`.
 */
@Module({
  // AuthModule: the JWT guards. SocialModule: blocks. StreamsModule: who may watch a live.
  imports: [AuthModule, SocialModule, StreamsModule],
  controllers: [ShowcaseController, ProductWantsController],
  providers: [ShowcaseService],
  // The realtime gateway puts the showcase in the room state.
  exports: [ShowcaseService],
})
export class ShowcaseModule {}

import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { PresenceModule } from '../common/presence/presence.module';
import { RateLimitModule } from '../common/rate-limit/rate-limit.module';
import { StorageModule } from '../common/storage/storage.module';
import { DirectMessagesModule } from '../direct-messages/direct-messages.module';
import { HostingRestrictionsModule } from '../hosting-restrictions/hosting-restrictions.module';
import { SellersModule } from '../sellers/sellers.module';
import { ProductsModule } from '../products/products.module';
import { VideoControlModule } from '../video-control/video-control.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { StreamsModule } from '../streams/streams.module';
import { UsersModule } from '../users/users.module';
import { AdminGuard } from './admin.guard';
import { AdminAuditController } from './audit/admin-audit.controller';
import { AdminAccountController, AdminAuthController } from './auth/admin-auth.controller';
import { AdminAuthService } from './auth/admin-auth.service';
import { AdminChatController } from './chat/admin-chat.controller';
import { AdminChatService } from './chat/admin-chat.service';
import {
  AdminAlertsController,
  AdminBannedPhrasesController,
} from './content/admin-content.controller';
import { AdminContentService } from './content/admin-content.service';
import { AdminDataController } from './data/admin-data.controller';
import { AdminDataService } from './data/admin-data.service';
import {
  AdminHostingReasonsController,
  AdminHostingRestrictionsController,
} from './hosting/admin-hosting.controller';
import { AdminMessagesController } from './messages/admin-messages.controller';
import { AdminMessagesService } from './messages/admin-messages.service';
import { AdminOverviewController } from './overview/admin-overview.controller';
import { AdminOverviewService } from './overview/admin-overview.service';
import { AdminCrashesController } from './crashes/admin-crashes.controller';
import { AdminCrashesService } from './crashes/admin-crashes.service';
import { AdminLiveHealthController } from './live-health/admin-live-health.controller';
import { AdminSellersController } from './shop/admin-sellers.controller';
import { AdminProductsController } from './shop/admin-products.controller';
import { AdminLiveHealthService } from './live-health/admin-live-health.service';
import { AdminReleasesController } from './releases/admin-releases.controller';
import { AdminReleasesService } from './releases/admin-releases.service';
import { AdminReportsController } from './reports/admin-reports.controller';
import { AdminReportsService } from './reports/admin-reports.service';
import { AdminStreamsController } from './streams/admin-streams.controller';
import { AdminStreamsService } from './streams/admin-streams.service';
import { AdminStaffController, AdminUsersController } from './users/admin-users.controller';
import { AdminUsersService } from './users/admin-users.service';
import { AdminVideoController } from './video/admin-video.controller';
import { AdminAnalyticsController } from './analytics/admin-analytics.controller';
import { AdminCampaignsController } from './campaigns/admin-campaigns.controller';
import { CampaignsModule } from '../campaigns/campaigns.module';
import { AdminAnalyticsService } from './analytics/admin-analytics.service';

/**
 * The admin console's API (plan §6.8) - every route under /v1/admin, behind
 * AdminGuard. Nothing else imports this module. See docs/features/admin.md.
 */
@Module({
  // AuthModule: sessions and JwtService. RealtimeModule: how many devices an alert reaches.
  // StorageModule: the files removed data pointed at. DirectMessagesModule: erasing a reported message.
  imports: [
    AuthModule,
    StreamsModule,
    ChatModule,
    RealtimeModule,
    PresenceModule,
    RateLimitModule,
    AuditModule,
    StorageModule,
    DirectMessagesModule,
    UsersModule,
    HostingRestrictionsModule,
    SellersModule,
    ProductsModule,
    VideoControlModule,
    CampaignsModule,
  ],
  controllers: [
    AdminAuthController,
    AdminAccountController,
    AdminOverviewController,
    AdminStreamsController,
    AdminUsersController,
    AdminStaffController,
    AdminAlertsController,
    AdminBannedPhrasesController,
    AdminAuditController,
    AdminMessagesController,
    AdminChatController,
    AdminReleasesController,
    AdminCrashesController,
    AdminLiveHealthController,
    AdminSellersController,
    AdminProductsController,
    AdminDataController,
    AdminReportsController,
    AdminHostingReasonsController,
    AdminHostingRestrictionsController,
    AdminVideoController,
    AdminAnalyticsController,
    AdminCampaignsController,
  ],
  providers: [
    AdminGuard,
    AdminAuthService,
    AdminOverviewService,
    AdminAnalyticsService,
    AdminStreamsService,
    AdminUsersService,
    AdminContentService,
    AdminMessagesService,
    AdminChatService,
    AdminReleasesService,
    AdminCrashesService,
    AdminLiveHealthService,
    AdminDataService,
    AdminReportsService,
  ],
})
export class AdminModule {}

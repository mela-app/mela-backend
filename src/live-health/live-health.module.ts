import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LiveHealthController } from './live-health.controller';
import { LiveHealthService } from './live-health.service';
import { LiveHealthSweeper } from './live-health.sweeper';

/** Connection readings from the apps during lives; the console reads them (src/admin/live-health). */
@Module({
  // AuthModule: the sign-in guard's JWT service.
  imports: [AuthModule],
  controllers: [LiveHealthController],
  providers: [LiveHealthService, LiveHealthSweeper],
})
export class LiveHealthModule {}

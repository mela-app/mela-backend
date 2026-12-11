import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AccountController } from './account.controller';
import { AccountPasswordService } from './account-password.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { FirebaseIdentityVerifier, IdentityVerifier } from './identity/firebase-identity.verifier';
import { IdentitySignInService } from './identity/identity-sign-in.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { OptionalJwtAuthGuard } from './optional-jwt-auth.guard';
import { WatchTicketService } from './watch-ticket.service';
import { WebAuthController } from './web-auth.controller';

@Module({
  imports: [JwtModule.register({})], // secret/expiresIn passed per-call - see auth.service.ts
  controllers: [AuthController, WebAuthController, AccountController, DevicesController],
  providers: [
    AuthService,
    AccountPasswordService,
    DevicesService,
    IdentitySignInService,
    { provide: IdentityVerifier, useClass: FirebaseIdentityVerifier },
    JwtAuthGuard,
    OptionalJwtAuthGuard,
    WatchTicketService,
  ],
  // Re-export JwtModule too, not just the guards, so any module that imports
  // AuthModule can also construct them in its own injector scope.
  exports: [
    JwtAuthGuard,
    OptionalJwtAuthGuard,
    JwtModule,
    AuthService,
    WatchTicketService,
    // Proving it's the owner before an account is deleted (UsersModule).
    IdentityVerifier,
  ],
})
export class AuthModule {}

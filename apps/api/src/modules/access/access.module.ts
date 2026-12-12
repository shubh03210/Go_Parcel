import { type DynamicModule, Module, type Provider } from '@nestjs/common';
import { IdempotencyModule } from '../../platform/idempotency/index.js';
import { AccessActorResolver } from './application/access-actor-resolver.js';
import { Login } from './application/login.js';
import { OtpIssuer } from './application/otp-issuer.js';
import { OtpVerifier } from './application/otp-verifier.js';
import { RecordOtpDelivery } from './application/record-otp-delivery.js';
import { SessionCache } from './application/session-cache.js';
import { Sessions } from './application/sessions.js';
import { JWT_KEYS, type JwtKeysConfig, Tokens } from './application/tokens.js';
import { AccessOtp, AccessSessions } from './contracts/index.js';
import { AccountStatusGuard } from './http/account-status.guard.js';
import { OtpController } from './http/otp.controller.js';
import { SessionController } from './http/session.controller.js';

export interface AccessModuleOptions {
  /** The HTTP process: user routes, tokens and the ActorResolver implementation. */
  readonly serveHttp?: boolean;
  /** JWT signing keys (access spec §5.1); required with `serveHttp`. */
  readonly jwt?: JwtKeysConfig;
}

/**
 * `access` (L1; architecture §6.1, access spec): identity, profile, KYC. Calls only the kernel: its providers are
 * global, except `Idempotency` (after-rollback hooks of the OTP verify, §4.2). `serveHttp` adds the user routes,
 * the token service and `AccessActorResolver` (the kernel `ActorResolver`, §5.4; wired into `AuthzModule` by
 * AppModule) in the HTTP process; the worker loads the module for its event handlers
 * (`access.record-otp-delivery`) and the contracts (`AccessSessions.revokeAll` needs no keys).
 */
@Module({})
export class AccessModule {
  static forRoot(options: AccessModuleOptions = {}): DynamicModule {
    const common: Provider[] = [
      OtpIssuer,
      OtpVerifier,
      RecordOtpDelivery,
      SessionCache,
      Sessions,
      AccessOtp,
      AccessSessions,
    ];
    if (options.serveHttp !== true) {
      return {
        module: AccessModule,
        imports: [IdempotencyModule],
        providers: common,
        exports: [AccessOtp, AccessSessions, OtpVerifier],
      };
    }
    if (options.jwt === undefined) throw new Error('AccessModule: serveHttp needs the JWT keys');
    return {
      module: AccessModule,
      imports: [IdempotencyModule],
      controllers: [OtpController, SessionController],
      providers: [
        ...common,
        { provide: JWT_KEYS, useValue: options.jwt },
        Tokens,
        Login,
        AccessActorResolver,
        AccountStatusGuard,
      ],
      exports: [AccessOtp, AccessSessions, OtpVerifier, AccessActorResolver, Tokens],
    };
  }
}

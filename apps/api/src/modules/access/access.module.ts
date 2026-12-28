import type { AppStage } from '@goparcel/contracts';
import {
  type DynamicModule,
  Inject,
  Module,
  type OnModuleInit,
  Optional,
  type Provider,
} from '@nestjs/common';
import { IdempotencyModule } from '../../platform/idempotency/index.js';
import { MaintenanceModule, OrphanChecks } from '../../platform/maintenance/index.js';
import { Stage } from '../../platform/stage/index.js';
import { AccessActorResolver } from './application/access-actor-resolver.js';
import { AccountStatus } from './application/account-status.js';
import { Kyc, KycReverify } from './application/kyc.js';
import { KycProvider } from './application/kyc-provider.js';
import { KycReview } from './application/kyc-review.js';
import { Login } from './application/login.js';
import { OtpIssuer } from './application/otp-issuer.js';
import { OtpVerifier } from './application/otp-verifier.js';
import { Profile } from './application/profile.js';
import { Recovery } from './application/recovery.js';
import { RecordOtpDelivery } from './application/record-otp-delivery.js';
import { SessionCache } from './application/session-cache.js';
import { Sessions } from './application/sessions.js';
import { StaffAdmin } from './application/staff-admin.js';
import { StaffLogin } from './application/staff-login.js';
import { JWT_KEYS, type JwtKeysConfig, Tokens } from './application/tokens.js';
import {
  AccessAccounts,
  AccessKyc,
  AccessKycReview,
  AccessOtp,
  AccessProfiles,
  AccessRematch,
  AccessSessions,
} from './contracts/index.js';
import { AccountStatusGuard } from './http/account-status.guard.js';
import { KycController, KycSessionRateLimit } from './http/kyc.controller.js';
import { KycStubController } from './http/kyc-stub.controller.js';
import { MeController } from './http/me.controller.js';
import { OtpController } from './http/otp.controller.js';
import { RecoveryController } from './http/recovery.controller.js';
import { SelfieStubController } from './http/selfie-stub.controller.js';
import { SessionController } from './http/session.controller.js';
import { StaffAuthController } from './http/staff-auth.controller.js';
import { StaffController } from './http/staff.controller.js';

export interface AccessModuleOptions {
  /** The HTTP process: user routes, tokens and the ActorResolver implementation. */
  readonly serveHttp?: boolean;
  /** JWT signing keys (access spec §5.1); required with `serveHttp`. */
  readonly jwt?: JwtKeysConfig;
  /** The KYC adapter (KYC_ADAPTER, access spec §8.1); required with `serveHttp`. */
  readonly kyc?: KycProvider;
  /** APP_STAGE: the stub adapter refuses to load in pilot; its result route exists only in alpha (OP-16). */
  readonly appStage?: AppStage;
}

/**
 * `access` (L1; architecture §6.1, access spec): identity, profile, KYC. Calls only the kernel: its providers are
 * global, except `Idempotency` (after-rollback hooks of the OTP verify, §4.2). `serveHttp` adds the user routes,
 * the token service and `AccessActorResolver` (the kernel `ActorResolver`, §5.4; wired into `AuthzModule` by
 * AppModule) in the HTTP process; the worker loads the module for its event handlers
 * (`access.record-otp-delivery`) and the contracts (`AccessSessions.revokeAll` needs no keys).
 */
/**
 * Orphan checks of the kernel's FK-less staff references (schema §9.2; access spec §2.5; platform spec §5.7): rows
 * naming a staff user that does not exist.
 */
export const STAFF_ORPHAN_CHECKS = [
  {
    name: 'access.switch-staff',
    sql: `SELECT s.id FROM app.plt_switch s
           WHERE s.changed_by_staff_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM app.idn_staff_user u WHERE u.id = s.changed_by_staff_id)`,
  },
  {
    name: 'access.switch-change-staff',
    sql: `SELECT c.id FROM app.plt_switch_change c
           WHERE NOT EXISTS (SELECT 1 FROM app.idn_staff_user u WHERE u.id = c.changed_by_staff_id)`,
  },
  {
    name: 'access.messaging-incident-staff',
    sql: `SELECT i.id FROM app.plt_messaging_incident i
           WHERE (i.closed_by IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM app.idn_staff_user u WHERE u.id = i.closed_by))
              OR (i.opened_by <> 'SYSTEM'
                  AND NOT EXISTS (SELECT 1 FROM app.idn_staff_user u WHERE u.id::text = i.opened_by))`,
  },
] as const;

@Module({})
export class AccessModule implements OnModuleInit {
  constructor(
    private readonly orphanChecks: OrphanChecks,
    private readonly stage: Stage,
    @Optional() @Inject(KycProvider) private readonly kyc?: KycProvider,
  ) {}

  onModuleInit(): void {
    for (const check of STAFF_ORPHAN_CHECKS) this.orphanChecks.register(check);
    // Stage A guard (platform spec §7.6): the KYC adapter declares whether it holds live credentials.
    const kyc = this.kyc;
    if (kyc !== undefined) {
      this.stage.registerLiveCredentialCheck({
        adapter: `access.kyc-${kyc.name}`,
        isLiveCredential: () => kyc.isLiveCredential(),
      });
    }
  }

  static forRoot(options: AccessModuleOptions = {}): DynamicModule {
    const common: Provider[] = [
      OtpIssuer,
      OtpVerifier,
      RecordOtpDelivery,
      SessionCache,
      Sessions,
      AccessOtp,
      AccessProfiles,
      AccessSessions,
      KycReverify,
      AccessKyc,
      StaffAdmin,
      AccountStatus,
      AccessAccounts,
    ];
    if (options.serveHttp !== true) {
      return {
        module: AccessModule,
        imports: [IdempotencyModule, MaintenanceModule],
        providers: common,
        exports: [
          AccessOtp,
          AccessProfiles,
          AccessSessions,
          AccessKyc,
          AccessAccounts,
          OtpVerifier,
        ],
      };
    }
    if (options.jwt === undefined) throw new Error('AccessModule: serveHttp needs the JWT keys');
    const kyc = options.kyc;
    if (kyc === undefined || options.appStage === undefined) {
      throw new Error('AccessModule: serveHttp needs the KYC adapter and the stage');
    }
    // §8.1: the stub refuses to load when APP_STAGE = pilot; its result route exists only in alpha (OP-16).
    if (kyc.alphaOnly && options.appStage !== 'alpha') {
      throw new Error(
        `AccessModule: the ${kyc.name} KYC adapter refuses to load when APP_STAGE=pilot`,
      );
    }
    return {
      module: AccessModule,
      imports: [IdempotencyModule, MaintenanceModule],
      controllers: [
        OtpController,
        SessionController,
        RecoveryController,
        MeController,
        KycController,
        ...(kyc.alphaOnly ? [KycStubController, SelfieStubController] : []),
        StaffAuthController,
        StaffController,
      ],
      providers: [
        ...common,
        { provide: JWT_KEYS, useValue: options.jwt },
        { provide: KycProvider, useValue: kyc },
        Tokens,
        Login,
        Recovery,
        Profile,
        Kyc,
        KycReview,
        AccessKycReview,
        AccessRematch,
        KycSessionRateLimit,
        StaffLogin,
        AccessActorResolver,
        AccountStatusGuard,
      ],
      exports: [
        AccessOtp,
        AccessProfiles,
        AccessSessions,
        AccessKyc,
        AccessAccounts,
        AccessRematch,
        AccessKycReview,
        OtpVerifier,
        AccessActorResolver,
        Tokens,
      ],
    };
  }
}

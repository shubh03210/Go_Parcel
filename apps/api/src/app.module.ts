import { type DynamicModule, Module } from '@nestjs/common';
import type { AppStage } from '@goparcel/contracts';
import { AccessModule } from './modules/access/access.module.js';
import { BackofficeModule, PendingApprovalStore } from './modules/backoffice/backoffice.module.js';
import { AccessActorResolver } from './modules/access/application/access-actor-resolver.js';
import { RecipientLinkResolver } from './modules/custody/application/recipient-access.js';
import type { KycProvider } from './modules/access/application/kyc-provider.js';
import type { JwtKeysConfig } from './modules/access/application/tokens.js';
import { NetworkModule } from './modules/network/network.module.js';
import { MarketplaceModule } from './modules/marketplace/marketplace.module.js';
import { CustodyModule } from './modules/custody/custody.module.js';
import { BeneficiariesModule } from './modules/money/beneficiaries/beneficiaries.module.js';
import { MoneyModule } from './modules/money/money.module.js';
import { PaymentsModule } from './modules/money/payments/payments.module.js';
import type { PaymentProvider } from './modules/money/payments/infrastructure/provider/port.js';
import { UnconfiguredPaymentProvider } from './modules/money/payments/infrastructure/provider/unconfigured-adapter.js';
import { ShipmentsModule } from './modules/shipments/shipments.module.js';
import type { NetworkAdapterFactories } from './modules/network/routes/infrastructure/adapters-from-env.js';
import { ApprovalsModule } from './platform/approvals/index.js';
import { AuditModule } from './platform/audit/index.js';
import { AuthzModule } from './platform/authz/index.js';
import { ClockModule } from './platform/clock/index.js';
import { ConfigModule } from './platform/config/index.js';
import { type CryptoKeys, CryptoModule } from './platform/crypto/index.js';
import { DbModule } from './platform/db/index.js';
import { type FilesModuleConfig, FilesModule } from './platform/files/index.js';
import { PlatformHttpModule } from './platform/http/index.js';
import { LoggingModule } from './platform/logging/index.js';
import { MaintenanceModule } from './platform/maintenance/index.js';
import { type MessagingOptions, MessagingModule } from './platform/messaging/index.js';
import { MetricsModule } from './platform/metrics/index.js';
import { IdempotencyModule } from './platform/idempotency/index.js';
import { OutboxModule } from './platform/outbox/index.js';
import { RateLimitModule } from './platform/rate-limit/index.js';
import { type StageEnv, StageModule } from './platform/stage/index.js';
import { SweepModule } from './platform/sweep/index.js';
import { SwitchesModule } from './platform/switches/index.js';

export interface AppModuleConfig {
  /** api_rw connection string (architecture §10.6). */
  readonly databaseUrl: string;
  readonly dbPoolMax: number;
  /** APP_STAGE: in `pilot` the config startup check refuses missing keys (platform spec §6.2). */
  readonly appStage: AppStage;
  /** Key material from CRYPTO_LOCAL_KEKS, BLIND_INDEX_KEYS and OTP_PEPPER (platform spec §7.1). */
  readonly cryptoKeys: CryptoKeys;
  /** Process environment the provider adapters' live-credential checks read (architecture §14.4). */
  readonly env: StageEnv;
  /** Object storage and bucket names (platform spec §8). */
  readonly files: FilesModuleConfig;
  /** Messaging adapter, alpha allow-list and (API) webhook secrets (platform spec §14). */
  readonly messaging: MessagingOptions;
  /** JWT_SIGNING_KEYS and JWT_ACTIVE_KID (access spec §5.1). */
  readonly jwt: JwtKeysConfig;
  /** The KYC adapter (KYC_ADAPTER, access spec §8.1). */
  readonly kyc: KycProvider;
  /** Train-data, routing and OCR adapters (network spec §6.2, `networkAdaptersFromEnv`); default the fakes. */
  readonly network?: NetworkAdapterFactories;
  /** The payment port (money spec §5, `paymentProviderFromSettings`); default none configured. */
  readonly payments?: PaymentProvider;
  /** PAYMENT_RETURN_BASE_URL: the web origin the hosted checkout returns to (money spec §6.1); default the local web. */
  readonly paymentReturnBaseUrl?: string;
}

/**
 * Root module of the HTTP process. Kernel providers (src/platform, architecture §6.4) and the nine
 * domain modules (src/modules, §6.1) are added by their own tasks. This process never imports pg-boss
 * (architecture §7.5, TRD §3.3); a lint rule enforces that from P1-02.
 */
@Module({})
export class AppModule {
  static forRoot(config: AppModuleConfig): DynamicModule {
    // One instance: imported here and by AuthzModule, which takes its ActorResolver (access spec §5.4).
    const access = AccessModule.forRoot({
      serveHttp: true,
      jwt: config.jwt,
      kyc: config.kyc,
      appStage: config.appStage,
    });
    // One instance: its contracts are also imported by shipments (cities, city pairs).
    const network = NetworkModule.forRoot({
      access,
      serveHttp: true,
      ...(config.network === undefined ? {} : { adapters: config.network }),
    });
    // One instance: its contracts are also imported by marketplace (parcel facts, pricing).
    const shipments = ShipmentsModule.forRoot({
      access,
      network,
      money: MoneyModule,
      serveHttp: true,
    });
    // One instance: its contracts are imported by marketplace and (worker) comms.
    const custody = CustodyModule.forRoot({ access, network, shipments, serveHttp: true });
    // One instance: its contracts are imported by backoffice (delivery monitor facts, P6-09a).
    const marketplace = MarketplaceModule.forRoot({
      access,
      network,
      shipments,
      money: MoneyModule,
      custody,
      serveHttp: true,
    });
    return {
      module: AppModule,
      imports: [
        ClockModule,
        MetricsModule,
        PlatformHttpModule,
        DbModule.forRoot({ url: config.databaseUrl, poolMax: config.dbPoolMax }),
        OutboxModule,
        CryptoModule.forRoot(config.cryptoKeys),
        LoggingModule,
        ConfigModule.forRoot({ stage: config.appStage }),
        AuditModule,
        // Two-person approvals on backoffice's adm_pending_approval (access spec §6.5).
        ApprovalsModule.forRoot({ storeClass: PendingApprovalStore }),
        SwitchesModule.forRoot(),
        RateLimitModule,
        FilesModule.forRoot(config.files),
        StageModule.forRoot({ stage: config.appStage, env: config.env, serveMeta: true }),
        AuthzModule.forRoot({
          imports: [access, custody],
          resolverClass: AccessActorResolver,
          recipientResolverClass: RecipientLinkResolver,
        }),
        IdempotencyModule,
        SweepModule,
        MaintenanceModule,
        MessagingModule.forRoot(config.messaging, { serveWebhook: true }),
        // Domain modules (architecture §6.1), lowest layer first.
        access,
        network,
        MoneyModule,
        shipments,
        custody,
        marketplace,
        BackofficeModule.forRoot({ network, access, custody, marketplace, serveHttp: true }),
        // After MessagingModule: `/webhooks/whatsapp` must match before `/webhooks/:provider` (money spec §5.5).
        PaymentsModule.forRoot({
          provider: config.payments ?? new UnconfiguredPaymentProvider(),
          ...(config.paymentReturnBaseUrl === undefined
            ? {}
            : { returnBaseUrl: config.paymentReturnBaseUrl }),
          serveWebhook: true,
        }),
        // Payout accounts (money spec §12; P5-08): needs the HTTP access instance and the global payment port.
        BeneficiariesModule.forRoot({ access }),
      ],
    };
  }
}

import { type DynamicModule, Module } from '@nestjs/common';
import type { AppStage } from '@goparcel/contracts';
import { AccessModule } from './modules/access/access.module.js';
import { BackofficeModule, PendingApprovalStore } from './modules/backoffice/backoffice.module.js';
import { CommsModule } from './modules/comms/comms.module.js';
import { CustodyModule } from './modules/custody/custody.module.js';
import { MarketplaceModule } from './modules/marketplace/marketplace.module.js';
import { NetworkModule } from './modules/network/network.module.js';
import { DuesPolicyModule } from './modules/money/dues/dues-policy.module.js';
import { MoneyModule } from './modules/money/money.module.js';
import { PaymentsModule } from './modules/money/payments/payments.module.js';
import type { PaymentProvider } from './modules/money/payments/infrastructure/provider/port.js';
import { UnconfiguredPaymentProvider } from './modules/money/payments/infrastructure/provider/unconfigured-adapter.js';
import { ShipmentsModule } from './modules/shipments/shipments.module.js';
import type { NetworkAdapterFactories } from './modules/network/routes/infrastructure/adapters-from-env.js';
import { ApprovalsModule } from './platform/approvals/index.js';
import { AuditModule } from './platform/audit/index.js';
import { ClockModule } from './platform/clock/index.js';
import { ConfigModule } from './platform/config/index.js';
import { type CryptoKeys, CryptoModule } from './platform/crypto/index.js';
import { DbModule } from './platform/db/index.js';
import { type FilesModuleConfig, FilesModule } from './platform/files/index.js';
import { LoggingModule } from './platform/logging/index.js';
import { MaintenanceModule } from './platform/maintenance/index.js';
import { type MessagingOptions, MessagingModule } from './platform/messaging/index.js';
import { MetricsModule } from './platform/metrics/index.js';
import { JobsModule } from './platform/jobs/index.js';
import { OutboxModule } from './platform/outbox/index.js';
import { RateLimitModule } from './platform/rate-limit/index.js';
import { type StageEnv, StageModule } from './platform/stage/index.js';
import { SweepModule } from './platform/sweep/index.js';
import { SwitchesModule } from './platform/switches/index.js';

export interface WorkerModuleConfig {
  /** worker_rw connection string (architecture §10.6). */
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
  /** PGBOSS_POOL_MAX (spike report §4b). */
  readonly pgBossPoolMax: number;
  /** Train-data, routing and OCR adapters (network spec §6.2, `networkAdaptersFromEnv`); default the fakes. */
  readonly network?: NetworkAdapterFactories;
  /** The payment port (money spec §5, `paymentProviderFromSettings`); default none configured. */
  readonly payments?: PaymentProvider;
  /**
   * false: no pg-boss (no relay, handlers, sweepers or schedules run) — for one-off operator scripts that reuse the
   * worker's modules, e.g. `backfill:deliveries` (P6-02). Default true.
   */
  readonly jobs?: boolean;
}

/**
 * Root module of the worker process: outbox relay, event handlers, sweepers, scheduled jobs and provider
 * polling (architecture §5, §7.5). pg-boss is started only here, with schema migration disabled.
 */
@Module({})
export class WorkerModule {
  static forRoot(config: WorkerModuleConfig): DynamicModule {
    // One instance: its contracts are also imported by comms (CommsModule.forRoot).
    const access = AccessModule.forRoot();
    // One instance: its contracts are also imported by shipments.
    const network = NetworkModule.forRoot({
      access,
      worker: true,
      ...(config.network === undefined ? {} : { adapters: config.network }),
    });
    // One instance: its contracts are also imported by marketplace (parcel facts, expiry).
    const shipments = ShipmentsModule.forRoot({
      access,
      network,
      money: MoneyModule,
      worker: true,
    });
    // One instance: its contracts are imported by marketplace and (worker) comms.
    const custody = CustodyModule.forRoot({ access, network, shipments, worker: true });
    return {
      module: WorkerModule,
      imports: [
        ClockModule,
        MetricsModule,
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
        StageModule.forRoot({ stage: config.appStage, env: config.env }),
        SweepModule,
        MaintenanceModule,
        MessagingModule.forRoot(config.messaging),
        // Domain modules (architecture §6.1): their event handlers and contracts.
        access,
        // Train-status polling and the ticket OCR handler (network spec §12).
        network,
        // The draft-retention sweeper and the PD-42 reset handler (shipments spec §7).
        MoneyModule,
        shipments,
        // The sweepers `sweep-requests`, `sweep-shipment-expiry`, `sweep-trip-progress` (marketplace spec §10) and the
        // match-alert handlers (§11).
        custody,
        MarketplaceModule.forRoot({
          access,
          network,
          shipments,
          money: MoneyModule,
          custody,
          worker: true,
        }),
        // Review-item subscribers and the SLA sweeper (backoffice spec §4, §5).
        BackofficeModule.forRoot({ network, custody, worker: true }),
        // The notification consumer (comms spec, P2-09): event handlers, retry sweeper.
        CommsModule.forRoot({ access, custody, shipments }),
        // The payment port, provider truth and `money.apply-provider-event` (money spec §5.4, §5.5).
        PaymentsModule.forRoot({ provider: config.payments ?? new UnconfiguredPaymentProvider() }),
        // The dues policy `money.dues-policy` → access DUES restriction (money spec §11).
        DuesPolicyModule.forRoot({ access }),
        ...(config.jobs === false
          ? []
          : [JobsModule.forRoot({ url: config.databaseUrl, poolMax: config.pgBossPoolMax })]),
      ],
    };
  }
}

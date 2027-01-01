// The worker's modules (WorkerModule without pg-boss) on a test clock, with captured logs and metrics, and `drain()`:
// a deterministic stand-in for the relay and the handler queues. It marks unrelayed outbox rows relayed and runs each
// row's handlers of the chosen modules through the kernel's EventHandlers (plt_processed_event dedupe and the handler
// transaction included), until no row is left. For module tests of event handlers (comms spec §13).
import { Global, type INestApplicationContext, Module } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import { AccessModule } from '../../src/modules/access/access.module.js';
import {
  BackofficeModule,
  PendingApprovalStore,
} from '../../src/modules/backoffice/backoffice.module.js';
import { CommsModule } from '../../src/modules/comms/comms.module.js';
import { CustodyModule } from '../../src/modules/custody/custody.module.js';
import { MarketplaceModule } from '../../src/modules/marketplace/marketplace.module.js';
import { DuesPolicyModule } from '../../src/modules/money/dues/dues-policy.module.js';
import { MoneyModule } from '../../src/modules/money/money.module.js';
import type { PaymentProvider } from '../../src/modules/money/payments/infrastructure/provider/port.js';
import { UnconfiguredPaymentProvider } from '../../src/modules/money/payments/infrastructure/provider/unconfigured-adapter.js';
import { PaymentsModule } from '../../src/modules/money/payments/payments.module.js';
import {
  NetworkModule,
  type NetworkModuleOptions,
} from '../../src/modules/network/network.module.js';
import { ShipmentsModule } from '../../src/modules/shipments/shipments.module.js';
import { ApprovalsModule } from '../../src/platform/approvals/index.js';
import { AuditModule } from '../../src/platform/audit/index.js';
import { Clock, ClockModule, type TestClock } from '../../src/platform/clock/index.js';
import { ConfigModule } from '../../src/platform/config/index.js';
import { CryptoModule } from '../../src/platform/crypto/index.js';
import { Db, DbModule } from '../../src/platform/db/index.js';
import {
  FilesModule,
  type ObjectStorage,
  UnconfiguredStorage,
} from '../../src/platform/files/index.js';
import { EventHandlers, type EventJobData, type Jobs } from '../../src/platform/jobs/index.js';
import { createLogger, LoggingModule, PinoNestLogger } from '../../src/platform/logging/index.js';
import { MaintenanceModule } from '../../src/platform/maintenance/index.js';
import { type MessagingOptions, MessagingModule } from '../../src/platform/messaging/index.js';
import { METRICS_SINK, MetricsModule } from '../../src/platform/metrics/index.js';
import { eventSubscriptions, OutboxModule } from '../../src/platform/outbox/index.js';
import { RateLimitModule } from '../../src/platform/rate-limit/index.js';
import { StageModule } from '../../src/platform/stage/index.js';
import { SweepModule } from '../../src/platform/sweep/index.js';
import { SwitchesModule } from '../../src/platform/switches/index.js';
import type { CapturedLogs } from './capture-logs';
import { TEST_CRYPTO_KEYS } from './fake-crypto';
import { TEST_BUCKETS } from './in-memory-storage';

export interface TestWorkerOptions {
  /** worker_rw. */
  readonly databaseUrl: string;
  /** owner: reads and marks the outbox. */
  readonly ownerUrl: string;
  readonly messaging: MessagingOptions;
  readonly clock: TestClock;
  readonly logs: CapturedLogs;
  readonly metricLines: string[];
  /** Network adapters and provider settings (network spec §6); default the fakes. */
  readonly network?: Omit<NetworkModuleOptions, 'access'>;
  /** Object storage shared with the HTTP app (tickets); default unconfigured. */
  readonly storage?: ObjectStorage;
  /** Providers replaced by test doubles (e.g. the `money` dues stub, shipments spec §16). */
  readonly overrides?: readonly ProviderOverride[];
  /** The payment port (money spec §5); default none configured. */
  readonly payments?: PaymentProvider;
}

export interface ProviderOverride {
  readonly provide: unknown;
  readonly useValue: unknown;
}

export interface TestWorker {
  readonly app: INestApplicationContext;
  /** Runs every pending event through the handlers of `modules` (default comms) until none is left. */
  drain(modules?: readonly string[]): Promise<number>;
  close(): Promise<void>;
}

interface OutboxRow {
  id: string;
  event_name: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: unknown;
  request_id: string | null;
}

export async function startTestWorker(options: TestWorkerOptions): Promise<TestWorker> {
  @Global()
  @Module({
    providers: [
      { provide: METRICS_SINK, useValue: (line: string) => options.metricLines.push(line) },
    ],
    exports: [METRICS_SINK],
  })
  class TestMetricsModule {}

  const access = AccessModule.forRoot();
  const network = NetworkModule.forRoot({ ...options.network, access, worker: true });
  const shipments = ShipmentsModule.forRoot({ access, network, money: MoneyModule, worker: true });
  // One instance: its contracts are imported by marketplace and (worker) comms.
  const custody = CustodyModule.forRoot({ access, network, shipments, worker: true });
  const builder = Test.createTestingModule({
    imports: [
      TestMetricsModule,
      ClockModule,
      MetricsModule,
      DbModule.forRoot({ url: options.databaseUrl, poolMax: 6 }),
      OutboxModule,
      CryptoModule.forRoot(TEST_CRYPTO_KEYS),
      LoggingModule,
      ConfigModule.forRoot({ stage: 'alpha' }),
      AuditModule,
      ApprovalsModule.forRoot({ storeClass: PendingApprovalStore }),
      SwitchesModule.forRoot(),
      RateLimitModule,
      FilesModule.forRoot({
        storage: options.storage ?? new UnconfiguredStorage(),
        buckets: TEST_BUCKETS,
      }),
      StageModule.forRoot({ stage: 'alpha', env: {} }),
      SweepModule,
      MaintenanceModule,
      MessagingModule.forRoot(options.messaging),
      access,
      BackofficeModule.forRoot({ network, custody, worker: true }),
      CommsModule.forRoot({ access, custody, shipments }),
      network,
      MoneyModule,
      shipments,
      custody,
      MarketplaceModule.forRoot({
        access,
        network,
        shipments,
        money: MoneyModule,
        custody,
        worker: true,
      }),
      PaymentsModule.forRoot({ provider: options.payments ?? new UnconfiguredPaymentProvider() }),
      DuesPolicyModule.forRoot({ access }),
    ],
  });
  for (const { provide, useValue } of options.overrides ?? []) {
    builder.overrideProvider(provide).useValue(useValue);
  }
  const mod = await builder.overrideProvider(Clock).useValue(options.clock).compile();
  mod.useLogger(
    new PinoNestLogger(createLogger({ service: 'worker', destination: options.logs.stream })),
  );
  await mod.init();

  const handlers = new EventHandlers(
    mod.get(Db),
    options.clock,
    null as unknown as Jobs,
    mod.get(ModuleRef),
  );
  const owner = new pg.Client({ connectionString: options.ownerUrl });
  await owner.connect();

  return {
    app: mod,
    async drain(modules = ['comms']) {
      let handled = 0;
      for (;;) {
        const { rows } = await owner.query<OutboxRow>(
          `UPDATE app.plt_outbox SET relayed_at = $1
            WHERE id IN (SELECT id FROM app.plt_outbox WHERE relayed_at IS NULL
                          ORDER BY created_at, id LIMIT 100 FOR UPDATE SKIP LOCKED)
           RETURNING id::text, event_name, aggregate_type, aggregate_id::text, payload, request_id`,
          [options.clock.now()],
        );
        if (rows.length === 0) return handled;
        rows.sort((a, b) => (a.id < b.id ? -1 : 1));
        for (const row of rows) {
          const data: EventJobData = {
            eventId: row.id,
            event: row.event_name,
            aggregateType: row.aggregate_type,
            aggregateId: row.aggregate_id,
            payload: row.payload,
            requestId: row.request_id,
          };
          for (const sub of eventSubscriptions()) {
            if (sub.event !== row.event_name || !modules.includes(sub.module)) continue;
            if (await handlers.handle(sub, handlers.resolve(sub), data)) handled += 1;
          }
        }
      }
    },
    async close() {
      await owner.end();
      await mod.close();
    },
  };
}

import { type DynamicModule, Module } from '@nestjs/common';
import type { AppStage } from '@goparcel/contracts';
import { AuditModule } from './platform/audit/index.js';
import { ClockModule } from './platform/clock/index.js';
import { ConfigModule } from './platform/config/index.js';
import { DbModule } from './platform/db/index.js';
import { JobsModule } from './platform/jobs/index.js';
import { OutboxModule } from './platform/outbox/index.js';
import { SweepModule } from './platform/sweep/index.js';
import { SwitchesModule } from './platform/switches/index.js';

export interface WorkerModuleConfig {
  /** worker_rw connection string (architecture §10.6). */
  readonly databaseUrl: string;
  readonly dbPoolMax: number;
  /** APP_STAGE: in `pilot` the config startup check refuses missing keys (platform spec §6.2). */
  readonly appStage: AppStage;
  /** PGBOSS_POOL_MAX (spike report §4b). */
  readonly pgBossPoolMax: number;
}

/**
 * Root module of the worker process: outbox relay, event handlers, sweepers, scheduled jobs and provider
 * polling (architecture §5, §7.5). pg-boss is started only here, with schema migration disabled.
 */
@Module({})
export class WorkerModule {
  static forRoot(config: WorkerModuleConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        ClockModule,
        DbModule.forRoot({ url: config.databaseUrl, poolMax: config.dbPoolMax }),
        OutboxModule,
        ConfigModule.forRoot({ stage: config.appStage }),
        AuditModule,
        SwitchesModule.forRoot(),
        SweepModule,
        JobsModule.forRoot({ url: config.databaseUrl, poolMax: config.pgBossPoolMax }),
      ],
    };
  }
}

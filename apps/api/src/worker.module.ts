import { type DynamicModule, Module } from '@nestjs/common';
import { ClockModule } from './platform/clock/index.js';
import { DbModule } from './platform/db/index.js';
import { JobsModule } from './platform/jobs/index.js';
import { OutboxModule } from './platform/outbox/index.js';
import { SweepModule } from './platform/sweep/index.js';

export interface WorkerModuleConfig {
  /** worker_rw connection string (architecture §10.6). */
  readonly databaseUrl: string;
  readonly dbPoolMax: number;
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
        SweepModule,
        JobsModule.forRoot({ url: config.databaseUrl, poolMax: config.pgBossPoolMax }),
      ],
    };
  }
}

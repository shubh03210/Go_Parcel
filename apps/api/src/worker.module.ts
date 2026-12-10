import { type DynamicModule, Module } from '@nestjs/common';
import { ClockModule } from './platform/clock/index.js';
import { DbModule } from './platform/db/index.js';

export interface WorkerModuleConfig {
  /** worker_rw connection string (architecture §10.6). */
  readonly databaseUrl: string;
  readonly dbPoolMax: number;
}

/**
 * Root module of the worker process: outbox relay, sweepers, scheduled jobs and provider polling
 * (architecture §5, §7.5). pg-boss is started only here, with schema migration disabled (P1-09).
 */
@Module({})
export class WorkerModule {
  static forRoot(config: WorkerModuleConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        ClockModule,
        DbModule.forRoot({ url: config.databaseUrl, poolMax: config.dbPoolMax }),
      ],
    };
  }
}

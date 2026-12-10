import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { MaintenanceModule } from '../maintenance/maintenance.module.js';
import { MetricsModule } from '../metrics/metrics.module.js';
import { EventHandlers } from './event-handlers.js';
import { JobMetrics } from './job-metrics.js';
import { Jobs, type JobsConfig } from './jobs.js';
import { PlatformJobs } from './platform-jobs.js';
import { OutboxRelay } from './relay.js';
import { Sweepers } from './sweepers.js';
import { SweepModule } from '../sweep/sweep.module.js';

export interface JobsModuleConfig extends JobsConfig {
  /** Relay poll interval while idle. Default 1 s (platform spec §5.2). */
  readonly relayIdleMs?: number;
  /** Tests only: do not start the relay loop (they call relayBatch directly). */
  readonly startRelay?: boolean;
}

const JOBS_CONFIG = Symbol('JOBS_CONFIG');

/** Starts pg-boss, the handler queues and the relay at worker start; stops them in reverse on shutdown. */
@Injectable()
class JobsRuntime implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    private readonly jobs: Jobs,
    private readonly handlers: EventHandlers,
    private readonly relay: OutboxRelay,
    private readonly sweepers: Sweepers,
    private readonly platformJobs: PlatformJobs,
    @Inject(JOBS_CONFIG) private readonly config: JobsModuleConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.jobs.start();
    await this.handlers.ensureQueues();
    await this.handlers.start();
    await this.sweepers.start();
    await this.platformJobs.start();
    if (this.config.startRelay !== false) this.relay.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.relay.stop();
    await this.jobs.stop();
  }
}

/** Worker only (the lint rule `http-process-never-loads-pg-boss` keeps it out of the HTTP process). */
@Module({})
export class JobsModule {
  static forRoot(config: JobsModuleConfig): DynamicModule {
    return {
      module: JobsModule,
      global: true,
      imports: [SweepModule, MetricsModule, MaintenanceModule],
      providers: [
        { provide: JOBS_CONFIG, useValue: config },
        { provide: Jobs, inject: [Db], useFactory: (db: Db) => new Jobs(db, config) },
        {
          provide: OutboxRelay,
          inject: [Db, Clock, Jobs],
          useFactory: (db: Db, clock: Clock, jobs: Jobs) =>
            new OutboxRelay(db, clock, jobs, config.relayIdleMs),
        },
        {
          provide: EventHandlers,
          inject: [Db, Clock, Jobs, ModuleRef],
          useFactory: (db: Db, clock: Clock, jobs: Jobs, moduleRef: ModuleRef) =>
            new EventHandlers(db, clock, jobs, moduleRef),
        },
        Sweepers,
        PlatformJobs,
        JobMetrics,
        JobsRuntime,
      ],
      exports: [Jobs, OutboxRelay, EventHandlers, Sweepers, JobMetrics],
    };
  }
}

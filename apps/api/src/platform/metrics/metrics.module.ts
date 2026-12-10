import {
  Global,
  Inject,
  Injectable,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { Db } from '../db/db.js';
import { Metrics } from './metrics.js';

/** How often the process-level gauges are written. */
export const PROCESS_METRICS_INTERVAL_MS = 60_000;

/** db.pool_in_use for this process (platform spec §9.3), every minute. */
@Injectable()
export class ProcessMetrics implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly metrics: Metrics,
    @Optional() @Inject(Db) private readonly db?: Db,
  ) {}

  onApplicationBootstrap(): void {
    if (this.db === undefined) return;
    this.timer = setInterval(() => {
      this.collect();
    }, PROCESS_METRICS_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  collect(): void {
    if (this.db !== undefined) this.metrics.emit('db.pool_in_use', this.db.poolInUse(), 'Count');
  }
}

@Global()
@Module({ providers: [Metrics, ProcessMetrics], exports: [Metrics] })
export class MetricsModule {}

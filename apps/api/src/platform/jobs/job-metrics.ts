// Worker gauges and interim alerts (platform spec §9.3). Every 30 s: outbox.lag_seconds. Every 60 s, per
// queue: jobs.queue_depth, jobs.queue_age_seconds, jobs.dead_letters; switch.state per global switch.
// Until CloudWatch alarms exist (P10-00a) the alerts go to Sentry: outbox lag > 2 min, queue age > 5 min,
// any dead letter. Each alert repeats at most every 15 min per process.
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { type GlobalSwitchKey, SCOPED_SWITCH, SWITCH_KEYS } from '@goparcel/contracts';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';
import { reportAlert } from '../logging/sentry.js';
import { Metrics } from '../metrics/metrics.js';
import { Switches } from '../switches/switches.js';
import { Jobs, deadLetterOf } from './jobs.js';

export const OUTBOX_LAG_INTERVAL_MS = 30_000;
export const QUEUE_METRICS_INTERVAL_MS = 60_000;
export const ALERT_REPEAT_MS = 15 * 60_000;
export const ALERTS = { outboxLagSeconds: 120, queueAgeSeconds: 300 } as const;

const oldestUnrelayed = defineSql<[], { oldest: Date | null }>(
  'SELECT min(created_at) AS oldest FROM app.plt_outbox WHERE relayed_at IS NULL',
);

/** Jobs ready to run (created or waiting for a retry, start time passed), per queue. */
const readyJobs = defineSql<[Date], { name: string; depth: number; oldest: Date }>(`
  SELECT name, count(*)::int AS depth, min(start_after) AS oldest
    FROM pgboss.job
   WHERE state IN ('created', 'retry') AND start_after <= $1::timestamptz
   GROUP BY name`);

const GLOBAL_SWITCHES = SWITCH_KEYS.filter((k): k is GlobalSwitchKey => k !== SCOPED_SWITCH);

const seconds = (from: Date, to: Date): number =>
  Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000));

@Injectable()
export class JobMetrics implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Metrics');
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly lastAlert = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly metrics: Metrics,
    private readonly jobs: Jobs,
    @Optional() private readonly switches?: Switches,
  ) {}

  onApplicationBootstrap(): void {
    this.every(OUTBOX_LAG_INTERVAL_MS, () => this.collectOutbox());
    this.every(QUEUE_METRICS_INTERVAL_MS, () => this.collectQueues());
    this.every(QUEUE_METRICS_INTERVAL_MS, () => this.collectSwitches());
  }

  onApplicationShutdown(): void {
    for (const t of this.timers) clearInterval(t);
  }

  async collectOutbox(): Promise<number> {
    const now = this.clock.now();
    const [row] = await this.db.query(oldestUnrelayed);
    const oldest = row?.oldest ?? null;
    const lag = oldest === null ? 0 : seconds(oldest, now);
    this.metrics.emit('outbox.lag_seconds', lag, 'Seconds');
    if (lag > ALERTS.outboxLagSeconds)
      this.alert('outbox-lag', `outbox lag ${String(lag)} s`, { lag });
    return lag;
  }

  async collectQueues(): Promise<void> {
    const now = this.clock.now();
    const rows = await this.db.query(readyJobs, now);
    const byName = new Map(rows.map((r) => [r.name, r]));
    for (const queue of this.jobs.knownQueues()) {
      const ready = byName.get(queue);
      const age = ready === undefined ? 0 : seconds(ready.oldest, now);
      const dims = { queue };
      this.metrics.emit('jobs.queue_depth', ready?.depth ?? 0, 'Count', dims);
      this.metrics.emit('jobs.queue_age_seconds', age, 'Seconds', dims);
      const dead = byName.get(deadLetterOf(queue))?.depth ?? 0;
      this.metrics.emit('jobs.dead_letters', dead, 'Count', dims);
      if (age > ALERTS.queueAgeSeconds) {
        this.alert(`queue-age:${queue}`, `queue ${queue}: oldest job waiting ${String(age)} s`, {
          age,
        });
      }
      if (dead > 0) {
        this.alert(`dead-letter:${queue}`, `queue ${queue}: ${String(dead)} dead-lettered job(s)`, {
          dead,
        });
      }
    }
  }

  async collectSwitches(): Promise<void> {
    if (this.switches === undefined) return;
    for (const key of GLOBAL_SWITCHES) {
      const on = await this.switches.isOn(key);
      this.metrics.emit('switch.state', on ? 1 : 0, 'None', { switch: key });
    }
  }

  private every(ms: number, collect: () => Promise<unknown>): void {
    const timer = setInterval(() => {
      collect().catch((error: unknown) => {
        this.logger.warn(
          `collection failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, ms);
    timer.unref();
    this.timers.push(timer);
  }

  private alert(key: string, message: string, extra: Record<string, unknown>): void {
    const now = this.clock.now().getTime();
    const last = this.lastAlert.get(key);
    if (last !== undefined && now - last < ALERT_REPEAT_MS) return;
    this.lastAlert.set(key, now);
    this.logger.error(`alert ${key}: ${message}`);
    reportAlert(key, message, extra);
  }
}

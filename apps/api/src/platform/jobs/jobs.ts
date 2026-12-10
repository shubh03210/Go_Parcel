// Kernel `jobs` (worker only; TRD §3.3; platform spec §5.4): a thin wrapper over pg-boss.
// - Started with migration disabled: the schema is installed by `owner` (scripts/pgboss-install.mts).
// - `send` joins the current Db transaction when there is one, so a job exists exactly when the
//   transaction commits (platform spec §5.2, T-OUT-02).
// - Every queue gets a dead-letter queue `<queue>.dead`; keyed queues must use policy `stately`.
// - Cron schedules run in Asia/Kolkata.
import { Logger } from '@nestjs/common';
import { type Db as PgBossDb, type Job, type JobResult, PgBoss, type QueuePolicy } from 'pg-boss';
import type { Db } from '../db/db.js';
import { reportError } from '../logging/sentry.js';

export const JOBS_TIME_ZONE = 'Asia/Kolkata';

export interface JobsConfig {
  /** worker_rw connection string. */
  readonly url: string;
  /** PGBOSS_POOL_MAX; counts against the role's connection budget (spike report §4b). */
  readonly poolMax: number;
  /** How often idle workers look for jobs. Default 2 s. */
  readonly pollingIntervalSeconds?: number;
  /** Retry settings for queues that do not set their own. Default: 5 retries, backoff from 30 s. */
  readonly retryDefaults?: {
    readonly limit: number;
    readonly delaySeconds: number;
    readonly backoff: boolean;
  };
}

export interface QueueSpec {
  readonly name: string;
  /** `stately` for queues that send with a singletonKey (spike report §3). Default `standard`. */
  readonly policy?: QueuePolicy;
  /** Defaults (platform spec §5.3): 5 retries, exponential backoff from 30 s. */
  readonly retryLimit?: number;
  readonly retryDelaySeconds?: number;
  readonly retryBackoff?: boolean;
}

export interface SendOptions {
  readonly singletonKey?: string;
  readonly startAfter?: Date;
}

export const deadLetterOf = (queue: string): string => `${queue}.dead`;

export class Jobs {
  private readonly boss: PgBoss;
  private readonly logger = new Logger('Jobs');
  private readonly pollingIntervalSeconds: number;
  private readonly queues = new Set<string>();
  private readonly retryDefaults: { limit: number; delaySeconds: number; backoff: boolean };

  constructor(
    private readonly db: Db,
    config: JobsConfig,
  ) {
    this.pollingIntervalSeconds = config.pollingIntervalSeconds ?? 2;
    this.retryDefaults = config.retryDefaults ?? { limit: 5, delaySeconds: 30, backoff: true };
    this.boss = new PgBoss({
      connectionString: config.url,
      schema: 'pgboss',
      max: config.poolMax,
      migrate: false,
      createSchema: false,
    });
    this.boss.on('error', (error: unknown) => {
      this.logger.error(`pg-boss: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  async start(): Promise<void> {
    await this.boss.start();
  }

  async stop(): Promise<void> {
    await this.boss.stop({ graceful: true, timeout: 10_000 });
  }

  /** Queues this process created or checked (not their dead-letter queues); for metrics. */
  knownQueues(): readonly string[] {
    return [...this.queues];
  }

  /** Creates the queue and its dead-letter queue if they do not exist yet. */
  async ensureQueue(spec: QueueSpec): Promise<void> {
    if (this.queues.has(spec.name)) return;
    const dead = deadLetterOf(spec.name);
    if ((await this.boss.getQueue(dead)) === null) await this.boss.createQueue(dead);
    if ((await this.boss.getQueue(spec.name)) === null) {
      await this.boss.createQueue(spec.name, {
        policy: spec.policy ?? 'standard',
        retryLimit: spec.retryLimit ?? this.retryDefaults.limit,
        retryDelay: spec.retryDelaySeconds ?? this.retryDefaults.delaySeconds,
        retryBackoff: spec.retryBackoff ?? this.retryDefaults.backoff,
        deadLetter: dead,
      });
    }
    this.queues.add(spec.name);
  }

  /** Sends a job; inside `db.tx` it is written on that transaction. Returns null if deduplicated. */
  send(queue: string, data: object, options: SendOptions = {}): Promise<string | null> {
    const db = this.transactionExecutor();
    return this.boss.send(queue, data, {
      ...(options.singletonKey === undefined ? {} : { singletonKey: options.singletonKey }),
      ...(options.startAfter === undefined ? {} : { startAfter: options.startAfter }),
      ...(db === undefined ? {} : { db }),
    });
  }

  /**
   * Runs `handler` for each job of the queue. Jobs are fetched in batches of 10 and settled one by one:
   * a throw fails (and later retries) only that job. A full batch is followed at once by the next fetch,
   * so a backlog drains without polling pauses.
   */
  async work<T extends object>(
    queue: string,
    handler: (job: Job<T>) => Promise<void>,
  ): Promise<void> {
    await this.boss.work<T>(
      queue,
      {
        batchSize: 10,
        perJobResults: true,
        burstWhenBatchFull: true,
        pollingIntervalSeconds: this.pollingIntervalSeconds,
      },
      async (batch): Promise<JobResult[]> => {
        const results: JobResult[] = [];
        for (const job of batch) {
          try {
            await handler(job);
            results.push({ id: job.id, status: 'completed' });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            reportError(error, { queue });
            this.logger.warn(`job ${job.id} on ${queue} failed: ${message}`);
            results.push({ id: job.id, status: 'failed', output: { message } });
          }
        }
        return results;
      },
    );
  }

  /** Registers (or updates) a cron schedule in Asia/Kolkata; the queue must exist. */
  async schedule(
    queue: string,
    cron: string,
    data: object = {},
    options: { readonly singletonKey?: string } = {},
  ): Promise<void> {
    await this.boss.schedule(queue, cron, data, {
      tz: JOBS_TIME_ZONE,
      ...(options.singletonKey === undefined ? {} : { singletonKey: options.singletonKey }),
    });
  }

  /** Jobs waiting in a queue, from pg-boss statistics (a cache refreshed about every 60 s; metrics). */
  async queueSize(queue: string): Promise<number> {
    return (await this.boss.getQueue(queue))?.queuedCount ?? 0;
  }

  /** The pg-boss executor for the current Db transaction, or undefined outside one. */
  private transactionExecutor(): PgBossDb | undefined {
    if (!this.db.inTransaction()) return undefined;
    const client = this.db.client();
    return {
      executeSql: async (text: string, values: unknown[] = []) => ({
        rows: await client.$queryRawUnsafe<unknown[]>(text, ...values),
      }),
    };
  }
}

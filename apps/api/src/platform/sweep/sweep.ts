// Kernel `sweep` (architecture §7.6, AD-33; schema §1.3a; platform spec §5.5).
//
// A sweeper finds rows whose deadline has passed and acts on them through the owning module:
//   1. read due ids through the owning module's read contract (`listDue(now, limit)`, deadline order);
//   2. claim each id in its own short transaction in plt_sweep_lease (no lease columns on owning tables;
//      each sweeper has its own lease rows, so sweepers on one table never hide rows from each other);
//   3. call `work(id)`, which runs the owning module's command in its own transaction and re-checks state.
// A crashed worker's lease expires and another worker picks the id up.
import { hostname } from 'node:os';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';
import { reportError } from '../logging/sentry.js';
import { Metrics } from '../metrics/metrics.js';

export const DEFAULT_LEASE_MS = 2 * 60 * 1000;
export const DEFAULT_SWEEP_LIMIT = 100;

const claimLease = defineSql<[string, string, string, Date, Date], { entity_id: string }>(`
  INSERT INTO app.plt_sweep_lease (sweeper, entity_id, claimed_by, claimed_until)
  VALUES ($1, $2::uuid, $3, $5::timestamptz)
  ON CONFLICT (sweeper, entity_id) DO UPDATE
    SET claimed_by = EXCLUDED.claimed_by, claimed_until = EXCLUDED.claimed_until
    WHERE app.plt_sweep_lease.claimed_until < $4::timestamptz
  RETURNING entity_id::text`);

export interface SweeperSpec {
  /** `<module>.sweep-<what>`; also the pg-boss queue name and the lease rows' `sweeper`. */
  readonly name: string;
  /** Cron expression in Asia/Kolkata, e.g. every minute: `* * * * *`. */
  readonly cron: string;
  /** How long a claim holds. Default 2 min. */
  readonly leaseMs?: number;
  /** Ids read per run. Default 100. */
  readonly limit?: number;
  /** The owning module's read contract: due ids in deadline order. */
  listDue(now: Date, limit: number): Promise<readonly string[]>;
  /** The owning module's command for one id, in its own transaction; re-checks state. */
  work(id: string): Promise<void>;
}

export interface SweepResult {
  readonly due: number;
  readonly claimed: number;
  readonly worked: number;
  readonly failed: number;
}

/** Optional override of the worker id (tests run several simulated workers in one process). */
export const SWEEP_WORKER_ID = Symbol('SWEEP_WORKER_ID');

const SWEEPER_NAME = /^[a-z]+\.[a-z][a-z0-9-]*$/;

/** Ends a claim early, so the next run may claim the id at once ($3 = now − 1 ms; only the holder's own claim). */
const releaseLease = defineSql<[string, string, Date, string]>(`
  UPDATE app.plt_sweep_lease SET claimed_until = $3::timestamptz
   WHERE sweeper = $1 AND entity_id = $2::uuid AND claimed_by = $4`);

@Injectable()
export class Sweep {
  private readonly logger = new Logger('Sweep');
  /** `<hostname>:<pid>` (platform spec §5.5); tests may give each simulated worker its own id. */
  readonly workerId: string;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    @Optional() @Inject(SWEEP_WORKER_ID) workerId?: string,
    @Optional() @Inject(Metrics) private readonly metrics?: Metrics,
  ) {
    this.workerId = workerId ?? `${hostname()}:${String(process.pid)}`;
  }

  /** One sweeper run. Must be called outside a transaction: every claim commits on its own. */
  async run(spec: SweeperSpec): Promise<SweepResult> {
    if (!SWEEPER_NAME.test(spec.name))
      throw new Error(`sweeper "${spec.name}" is not <module>.<name>`);
    if (this.db.inTransaction())
      throw new Error(`sweep ${spec.name} must run outside a transaction`);
    const ids = await spec.listDue(this.clock.now(), spec.limit ?? DEFAULT_SWEEP_LIMIT);
    // Due ids read this run (capped at the limit): a backlog that stays at the limit means the sweeper lags.
    this.metrics?.emit('sweep.backlog', ids.length, 'Count', { sweeper: spec.name });
    let claimed = 0;
    let worked = 0;
    let failed = 0;
    for (const id of ids) {
      if (!(await this.claim(spec.name, id, spec.leaseMs ?? DEFAULT_LEASE_MS))) continue;
      claimed += 1;
      try {
        await spec.work(id);
        worked += 1;
      } catch (error) {
        failed += 1;
        reportError(error, { sweeper: spec.name });
        this.logger.error(
          `${spec.name} ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { due: ids.length, claimed, worked, failed };
  }

  /**
   * Releases this worker's claim on `id` before its lease ends (money spec §6.4 step 2: a deferred id is retried by
   * the next run, not after the lease). Commits on its own, outside any transaction of the caller.
   */
  async release(sweeper: string, id: string): Promise<void> {
    const past = new Date(this.clock.now().getTime() - 1);
    await this.db.detached(() =>
      this.db.tx(() => this.db.execute(releaseLease, sweeper, id, past, this.workerId)),
    );
  }

  /** Claims one id for `leaseMs` in its own committed transaction; false if another worker holds it. */
  async claim(sweeper: string, id: string, leaseMs: number): Promise<boolean> {
    const now = this.clock.now();
    const until = new Date(now.getTime() + leaseMs);
    const rows = await this.db.tx(() =>
      this.db.query(claimLease, sweeper, id, this.workerId, now, until),
    );
    return rows.length === 1;
  }
}

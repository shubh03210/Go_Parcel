// `platform.cleanup` (platform spec §5.7; schema §11): purges kernel rows past their retention, in batches
// of 5 000 rows per transaction. Only the worker runs it; worker_rw alone may DELETE these tables (OP-2).
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql, type SqlStatement } from '../db/sql.js';

export const CLEANUP_BATCH = 5_000;

const DAY_MS = 24 * 60 * 60 * 1000;

interface Rule {
  readonly table: string;
  /** Deletes at most $2 rows whose retention ended before $1; returns the count deleted. */
  readonly statement: SqlStatement<[Date, number], { n: number }>;
  /** The cutoff for `now`. */
  readonly cutoff: (now: Date) => Date;
}

/** One rule per table. The inner SELECT uses the table's index on the retention column. */
const purge = (table: string, column: string): SqlStatement<[Date, number], { n: number }> =>
  defineSql(`
  WITH gone AS (
    DELETE FROM app.${table}
     WHERE ctid IN (SELECT ctid FROM app.${table} WHERE ${column} < $1::timestamptz LIMIT $2)
    RETURNING 1)
  SELECT count(*)::int AS n FROM gone`);

const ago = (ms: number) => (now: Date) => new Date(now.getTime() - ms);

export const CLEANUP_RULES: readonly Rule[] = [
  // Idempotency records answer repeats for 24 h; after expires_at they count as absent (§4).
  {
    table: 'plt_idempotency_record',
    statement: purge('plt_idempotency_record', 'expires_at'),
    cutoff: ago(0),
  },
  // A lease that ended a day ago protects nothing (schema §11 [PROPOSED]).
  {
    table: 'plt_sweep_lease',
    statement: purge('plt_sweep_lease', 'claimed_until'),
    cutoff: ago(DAY_MS),
  },
  // Relayed events and processed markers: 30 days, long after any redelivery.
  { table: 'plt_outbox', statement: purge('plt_outbox', 'relayed_at'), cutoff: ago(30 * DAY_MS) },
  {
    table: 'plt_processed_event',
    statement: purge('plt_processed_event', 'processed_at'),
    cutoff: ago(30 * DAY_MS),
  },
  // A bucket idle for a day is full again, so deleting it changes nothing.
  {
    table: 'plt_rate_limit_bucket',
    statement: purge('plt_rate_limit_bucket', 'refilled_at'),
    cutoff: ago(DAY_MS),
  },
  // Message dispatch records: 30 days, as idn_otp_challenge (platform spec §14.4 [PROPOSED]).
  {
    table: 'plt_message_dispatch',
    statement: purge('plt_message_dispatch', 'requested_at'),
    cutoff: ago(30 * DAY_MS),
  },
];

export type CleanupResult = Readonly<Record<string, number>>;

@Injectable()
export class Cleanup {
  private readonly logger = new Logger('Cleanup');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Runs every rule to completion; returns rows deleted per table. */
  async run(batch = CLEANUP_BATCH): Promise<CleanupResult> {
    const now = this.clock.now();
    const deleted: Record<string, number> = {};
    for (const rule of CLEANUP_RULES) {
      const cutoff = rule.cutoff(now);
      let total = 0;
      for (;;) {
        const [row] = await this.db.tx(() => this.db.query(rule.statement, cutoff, batch));
        const n = row?.n ?? 0;
        total += n;
        if (n < batch) break;
      }
      deleted[rule.table] = total;
    }
    this.logger.log({ msg: 'cleanup done', deleted });
    return deleted;
  }
}

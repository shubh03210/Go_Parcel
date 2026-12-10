// Monthly partitions of plt_audit_log (platform spec §5.7 `platform.partitions`; OP-4; schema §11). The
// worker keeps 12 months ahead through app.plt_ensure_partitions, the only DDL a runtime role may cause. A
// row in the DEFAULT partition means a month was missing when it was written: that raises an alert, because
// a partition for that month can no longer be created until the row is moved.
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';

export const AUDIT_PARTITION_MONTHS_AHEAD = 12;
export const DEFAULT_PARTITION_ALERT = 'platform.partitions.default-rows';

const ensure = defineSql<[string, number, string], { created: number }>(
  `SELECT app.plt_ensure_partitions($1, $2::int, $3::date) AS created`,
);

// Runtime roles never read a partition directly (platform spec §2.2), so the count comes from a function.
const defaultRows = defineSql<[string], { rows: number }>(
  `SELECT app.plt_default_partition_rows($1)::int AS rows`,
);

export interface PartitionRun {
  /** Partitions created by this run (0 when they already existed). */
  readonly created: number;
  /** Rows found in the DEFAULT partition (alert when > 0). */
  readonly defaultRows: number;
}

@Injectable()
export class AuditPartitions {
  private readonly logger = new Logger('Partitions');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Ensures the current month and the next 12 (UTC months, as the partition bounds are). Idempotent. */
  async run(): Promise<PartitionRun> {
    // Counted first: creating a month whose rows sit in DEFAULT fails, and the alert must still be raised.
    const [count] = await this.db.query(defaultRows, 'plt_audit_log');
    const rows = count?.rows ?? 0;
    if (rows > 0) {
      this.logger.error(
        `ALERT ${DEFAULT_PARTITION_ALERT}: ${String(rows)} audit rows are in the DEFAULT partition`,
      );
    }
    const today = this.clock.now().toISOString().slice(0, 10);
    const [result] = await this.db.query(
      ensure,
      'plt_audit_log',
      AUDIT_PARTITION_MONTHS_AHEAD,
      today,
    );
    return { created: result?.created ?? 0, defaultRows: rows };
  }
}

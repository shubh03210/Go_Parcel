// `money.resolve-unknown` (money spec §7.5; architecture §7.6; P5-05): a leased sweeper every 2 minutes over refunds
// UNKNOWN and FAILED with attempts left (OP-6), each resolved by `Refunds.resolve` (fetch by the current reference,
// resubmit with the same reference after 10 minutes, or retry with the next reference). Payout legs join in P8
// (`listDue` / `work` dispatch by id, as `money.poll-pending` does).
//
// Alert: every run sets the gauge `money.unknown.oldest_age_seconds{kind=REFUND}` (0 when none) and, for each refund
// UNKNOWN longer than `CFG-UNKNOWN-MONEY-ALERT-MINUTES`, an error log and a Sentry alert at most once per row per hour
// (per worker process, as the messaging health alert). Release instructions add their kind in P5-06a.
import { Injectable, Logger } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { reportAlert } from '../../../../platform/logging/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import type { SweeperSpec } from '../../../../platform/sweep/index.js';
import { dueResolveRefundIds, unknownRefunds } from '../infrastructure/refund.sql.js';
import { Refunds } from './refunds.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const ALERT_SCAN_LIMIT = 500;
export const UNKNOWN_MONEY_GAUGE = 'money.unknown.oldest_age_seconds';

@Injectable()
export class ResolveUnknownSweeper implements SweeperSpec {
  readonly name = 'money.resolve-unknown';
  readonly cron = '*/2 * * * *';
  private readonly logger = new Logger('MoneyResolveUnknown');
  /** Refund id → when its last alert was raised. */
  private readonly alerted = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly refunds: Refunds,
    private readonly metrics: Metrics,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    await this.alertOnOldUnknown(now);
    const retries = await this.config.get('CFG-REFUND-RETRIES');
    return (await this.db.query(dueResolveRefundIds, retries, limit)).map((r) => r.id);
  }

  async work(id: string): Promise<void> {
    await this.refunds.resolve(id, ['UNKNOWN', 'FAILED']);
  }

  /** The gauge and the per-row alert (§7.5). */
  async alertOnOldUnknown(now: Date): Promise<void> {
    const rows = await this.db.query(unknownRefunds, ALERT_SCAN_LIMIT);
    const ageMs = (at: Date | null): number => now.getTime() - (at?.getTime() ?? now.getTime());
    const oldest = rows[0];
    this.metrics.emit(
      UNKNOWN_MONEY_GAUGE,
      oldest === undefined ? 0 : Math.max(0, Math.floor(ageMs(oldest.submitted_at) / 1000)),
      'Seconds',
      { kind: 'REFUND' },
    );
    const live = new Set(rows.map((r) => r.id));
    for (const id of this.alerted.keys()) if (!live.has(id)) this.alerted.delete(id);
    const threshold = (await this.config.get('CFG-UNKNOWN-MONEY-ALERT-MINUTES')) * MINUTE_MS;
    for (const row of rows) {
      const age = ageMs(row.submitted_at);
      if (age < threshold) continue;
      const last = this.alerted.get(row.id);
      if (last !== undefined && now.getTime() - last < HOUR_MS) continue;
      this.alerted.set(row.id, now.getTime());
      const ageMinutes = Math.floor(age / MINUTE_MS);
      this.logger.error({
        msg: 'refund outcome unknown for too long',
        alert: 'P2',
        kind: 'REFUND',
        refundId: row.id,
        ageMinutes,
      });
      reportAlert(`${this.name}:REFUND`, `refund ${row.id} UNKNOWN for ${String(ageMinutes)} min`, {
        refundId: row.id,
        ageMinutes,
      });
    }
  }
}

// `money.resolve-unknown` (money spec §7.5; architecture §7.6; P5-05): a leased sweeper every 2 minutes over refunds
// UNKNOWN and FAILED with attempts left (OP-6), each resolved by `Refunds.resolve` (fetch by the current reference,
// resubmit with the same reference after 10 minutes, or retry with the next reference). Payout legs join in P8
// (`listDue` / `work` dispatch by id, as `money.poll-pending` does). Release instructions have their own sweeper,
// `money.sweep-release-instructions` (§9, P5-06a).
//
// Alert: every run sets the gauge `money.unknown.oldest_age_seconds{kind=REFUND}` (0 when none) and, for each refund
// UNKNOWN longer than `CFG-UNKNOWN-MONEY-ALERT-MINUTES`, an error log and a Sentry alert at most once per row per hour
// (`UnknownMoneyAlert`, per worker process, as the messaging health alert).
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import type { SweeperSpec } from '../../../../platform/sweep/index.js';
import { dueResolveRefundIds, unknownRefunds } from '../infrastructure/refund.sql.js';
import { Refunds } from './refunds.js';
import { UnknownMoneyAlert } from './unknown-money-alert.js';

export { UNKNOWN_MONEY_GAUGE } from './unknown-money-alert.js';

const ALERT_SCAN_LIMIT = 500;

@Injectable()
export class ResolveUnknownSweeper implements SweeperSpec {
  readonly name = 'money.resolve-unknown';
  readonly cron = '*/2 * * * *';

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly refunds: Refunds,
    private readonly alert: UnknownMoneyAlert,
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
    await this.alert.check(
      {
        kind: 'REFUND',
        message: 'refund outcome unknown for too long',
        idField: 'refundId',
        source: this.name,
      },
      await this.db.query(unknownRefunds, ALERT_SCAN_LIMIT),
      now,
    );
  }
}

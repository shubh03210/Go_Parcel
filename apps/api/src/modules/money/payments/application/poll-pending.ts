// `money.poll-pending` (money spec §6.5; arch §7.6; PAY-002; P5-04): the safety net for missed webhooks. A leased
// sweeper (kernel `sweep`, one lease per attempt) that runs every minute and picks the CREATED/PENDING attempts older
// than `CFG-PAY-POLL-INTERVAL` (due index `pay_payment_attempt_poll_due_idx`), then applies provider truth (§6.2).
// P5-05 adds refunds SUBMITTED more than one interval ago (due index `pay_refund_due_idx`; `Refunds.resolve`: fetch by
// the current reference; not found ≥ 10 min after `submitted_at` → resubmitted with the same reference, §7.2). Ids of
// both tables share the lease set (UUIDv7, unique); `work` tells them apart. Dues links (P5-07, OP-19) join later.
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import type { SweeperSpec } from '../../../../platform/sweep/index.js';
import { dueAttemptIds } from '../infrastructure/attempt.sql.js';
import { dueSubmittedRefundIds, refundById } from '../infrastructure/refund.sql.js';
import { ProviderTruth } from './provider-truth.js';
import { Refunds } from './refunds.js';

const MINUTE_MS = 60_000;

@Injectable()
export class PollPendingSweeper implements SweeperSpec {
  readonly name = 'money.poll-pending';
  readonly cron = '* * * * *';

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly truth: ProviderTruth,
    private readonly refunds: Refunds,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    const interval = await this.config.get('CFG-PAY-POLL-INTERVAL');
    const olderThan = new Date(now.getTime() - interval * MINUTE_MS);
    const attempts = (await this.db.query(dueAttemptIds, olderThan, limit)).map((r) => r.id);
    const refunds = (await this.db.query(dueSubmittedRefundIds, olderThan, limit)).map((r) => r.id);
    // Alternate the two lists so neither starves the other.
    const ids: string[] = [];
    for (let i = 0; ids.length < limit && (i < attempts.length || i < refunds.length); i += 1) {
      const a = attempts[i];
      const r = refunds[i];
      if (a !== undefined) ids.push(a);
      if (r !== undefined && ids.length < limit) ids.push(r);
    }
    return ids;
  }

  async work(id: string): Promise<void> {
    const [refund] = await this.db.query(refundById, id);
    if (refund !== undefined) {
      await this.refunds.resolve(id, ['SUBMITTED']);
      return;
    }
    await this.truth.applyAttemptStatus(id);
  }
}

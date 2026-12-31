// `money.poll-pending` (money spec §6.5; arch §7.6; PAY-002; P5-04): the safety net for missed webhooks. A leased
// sweeper (kernel `sweep`, one lease per attempt) that runs every minute and picks the CREATED/PENDING attempts older
// than `CFG-PAY-POLL-INTERVAL` (due index `pay_payment_attempt_poll_due_idx`), then applies provider truth (§6.2).
// Refunds SUBMITTED (P5-05) and dues links (P5-07, OP-19) join this job with the tasks that build their state machines.
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import type { SweeperSpec } from '../../../../platform/sweep/index.js';
import { dueAttemptIds } from '../infrastructure/attempt.sql.js';
import { ProviderTruth } from './provider-truth.js';

const MINUTE_MS = 60_000;

@Injectable()
export class PollPendingSweeper implements SweeperSpec {
  readonly name = 'money.poll-pending';
  readonly cron = '* * * * *';

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly truth: ProviderTruth,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    const interval = await this.config.get('CFG-PAY-POLL-INTERVAL');
    const olderThan = new Date(now.getTime() - interval * MINUTE_MS);
    return (await this.db.query(dueAttemptIds, olderThan, limit)).map((r) => r.id);
  }

  async work(id: string): Promise<void> {
    await this.truth.applyAttemptStatus(id);
  }
}

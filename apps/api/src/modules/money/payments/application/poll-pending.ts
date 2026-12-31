// `money.poll-pending` (money spec §6.5; arch §7.6; PAY-002; P5-04): the safety net for missed webhooks. A leased
// sweeper (kernel `sweep`, one lease per attempt) that runs every minute and picks the CREATED/PENDING attempts older
// than `CFG-PAY-POLL-INTERVAL` (due index `pay_payment_attempt_poll_due_idx`), then applies provider truth (§6.2).
// P5-05 adds refunds SUBMITTED more than one interval ago (due index `pay_refund_due_idx`; `Refunds.resolve`: fetch by
// the current reference; not found ≥ 10 min after `submitted_at` → resubmitted with the same reference, §7.2). Ids of
// all tables share the lease set (UUIDv7, unique); `work` tells them apart. P5-06a adds release instructions
// SUBMITTED more than one interval ago (money spec §9.1: a missed transfer webhook, or a crash after the SUBMITTED
// commit; `ReleaseInstructions.resolve`). P5-07 adds dues links OPEN for more than one interval (OP-19: a missed
// `payment_link.paid` or expiry; `ProviderTruth.applyLinkStatus`).
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import type { SweeperSpec } from '../../../../platform/sweep/index.js';
import { dueOpenLinkIds, linkById } from '../../dues/infrastructure/dues.sql.js';
import { dueAttemptIds } from '../infrastructure/attempt.sql.js';
import { dueSubmittedRefundIds, refundById } from '../infrastructure/refund.sql.js';
import {
  dueSubmittedReleaseIds,
  releaseInstructionById,
} from '../infrastructure/release-instruction.sql.js';
import { ProviderTruth } from './provider-truth.js';
import { Refunds } from './refunds.js';
import { ReleaseInstructions } from './release-instructions.js';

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
    private readonly releases: ReleaseInstructions,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    const interval = await this.config.get('CFG-PAY-POLL-INTERVAL');
    const olderThan = new Date(now.getTime() - interval * MINUTE_MS);
    const attempts = (await this.db.query(dueAttemptIds, olderThan, limit)).map((r) => r.id);
    const refunds = (await this.db.query(dueSubmittedRefundIds, olderThan, limit)).map((r) => r.id);
    const releases = (await this.db.query(dueSubmittedReleaseIds, olderThan, limit)).map(
      (r) => r.id,
    );
    const links = (await this.db.query(dueOpenLinkIds, olderThan, limit)).map((r) => r.id);
    // Interleave the lists so none starves the others.
    const lists = [attempts, refunds, releases, links];
    const ids: string[] = [];
    const longest = Math.max(...lists.map((l) => l.length));
    for (let i = 0; ids.length < limit && i < longest; i += 1) {
      for (const list of lists) {
        const id = list[i];
        if (id !== undefined && ids.length < limit) ids.push(id);
      }
    }
    return ids;
  }

  async work(id: string): Promise<void> {
    const [refund] = await this.db.query(refundById, id);
    if (refund !== undefined) {
      await this.refunds.resolve(id, ['SUBMITTED']);
      return;
    }
    const [release] = await this.db.query(releaseInstructionById, id);
    if (release !== undefined) {
      await this.releases.resolve(id, ['SUBMITTED']);
      return;
    }
    const [link] = await this.db.query(linkById, id);
    if (link !== undefined) {
      await this.truth.applyLinkStatus(id);
      return;
    }
    await this.truth.applyAttemptStatus(id);
  }
}

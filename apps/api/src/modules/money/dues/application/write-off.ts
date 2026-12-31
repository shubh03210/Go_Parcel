// Dues write-off (money spec §10.8; PRD PAY-009, PAY-010, PD-10, PD-35; arch §8.5.4 E21, E26; OP-8, OP-21; P5-07).
// Two-person: FINANCE proposes (`MoneyDues.proposeWriteOff` → approval action `DUES_WRITE_OFF`), FINANCE or SA approves
// (a different person). The handler runs in the approver's transaction: approval (rank 0, the kernel) → dues items (16)
// → credits (17) → [ledger]. Each item must be a current candidate (§10.7), else `STATE_CONFLICT`
// (`reason: 'NOT_A_CANDIDATE'`). Sender item → E26 (credits OPEN / PARTIALLY_FUNDED lapse, `money.credit.lapsed`);
// traveler item → E21. `written_off_at = now`; the outstanding amount is unchanged (a write-off is not an
// allocation), so no `money.dues.changed`: the person stays blocked and restricted until paid (PD-58).
import { type Actor, APPROVAL_TTL_HOURS, STAFF_REASON_CODE } from '@goparcel/contracts';
import { Injectable, type OnModuleInit, Optional } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { type ApprovalContext, Approvals } from '../../../../platform/approvals/index.js';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { Ledger } from '../../ledger/application/ledger.js';
import { e21TravelerWriteOff, e26SenderWriteOff } from '../../ledger/domain/rules.js';
import {
  creditsOfItems,
  duesItemsByIds,
  insertLedgerStateEvent,
  lapseCredit,
  writeOffItem,
} from '../infrastructure/dues.sql.js';
import { WriteOffCandidates } from './dues-jobs.js';
import { CREDIT_AGGREGATE } from './link-payments.js';

const HOUR_MS = 60 * 60_000;
const MAX_ITEMS = 100;

const writeOffPayload = z.object({ duesItemIds: z.array(z.uuid()).min(1).max(MAX_ITEMS) }).strict();

export interface WriteOffProposal {
  readonly duesItemIds: readonly string[];
  /** The staff reason code (UPPER_SNAKE_CASE, PRD §3.5 rule 3). */
  readonly reason: string;
  readonly staff: Actor;
}

@Injectable()
export class WriteOffs implements OnModuleInit {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly ledger: Ledger,
    private readonly candidates: WriteOffCandidates,
    @Optional() private readonly approvals?: Approvals,
  ) {}

  onModuleInit(): void {
    // The write-off runs only as an executed approval (platform spec §7.2; money spec §10.8).
    this.approvals?.register('DUES_WRITE_OFF', (payload, context) =>
      this.execute(writeOffPayload.parse(payload).duesItemIds, context),
    );
  }

  /** §10.8: stores the `DUES_WRITE_OFF` proposal (proposer FINANCE, OP-21). Unknown items → `NOT_FOUND`. */
  async propose(input: WriteOffProposal): Promise<{ approvalId: string }> {
    if (this.approvals === undefined) throw new Error('approvals are not available');
    if (input.staff.type !== 'STAFF' || !(input.staff.roles ?? []).includes('FINANCE')) {
      throw new DomainError('FORBIDDEN');
    }
    if (!STAFF_REASON_CODE.test(input.reason)) throw new DomainError('VALIDATION_FAILED');
    const ids = [...new Set(input.duesItemIds.map((id) => id.toLowerCase()))];
    const parsed = writeOffPayload.safeParse({ duesItemIds: ids });
    if (!parsed.success) throw new DomainError('VALIDATION_FAILED');
    if ((await this.db.query(duesItemsByIds, ids)).length !== ids.length) {
      throw new DomainError('NOT_FOUND');
    }
    return this.approvals.propose({
      action: 'DUES_WRITE_OFF',
      targetType: 'ldg_dues_item',
      targetId: ids.length === 1 ? (ids[0] ?? null) : null,
      payload: { duesItemIds: ids },
      reasonCode: input.reason,
      proposer: input.staff,
      expiresAt: new Date(this.clock.now().getTime() + APPROVAL_TTL_HOURS * HOUR_MS),
    });
  }

  /** The approval handler, in the approver's transaction (after the kernel locked the approval, rank 0). */
  private async execute(duesItemIds: readonly string[], context: ApprovalContext): Promise<void> {
    const actor = { type: 'STAFF', id: context.approvedBy } as const;
    const now = this.clock.now();
    await this.db.lockSet([{ table: 'ldg_dues_item', keys: [...duesItemIds] }]);
    const items = await this.db.query(duesItemsByIds, [...duesItemIds]);
    const current = new Set((await this.candidates.list(duesItemIds)).map((c) => c.id));
    const notCandidate = items.find((i) => !current.has(i.id));
    if (items.length !== duesItemIds.length || notCandidate !== undefined) {
      throw new DomainError('STATE_CONFLICT', {
        reason: 'NOT_A_CANDIDATE',
        ...(notCandidate === undefined ? {} : { duesItemId: notCandidate.id }),
      });
    }
    const credits = await this.db.query(
      creditsOfItems,
      items.map((i) => i.id),
      ['OPEN', 'PARTIALLY_FUNDED'],
    );
    await this.db.lockSet([{ table: 'ldg_contingent_credit', keys: credits.map((c) => c.id) }]);
    for (const item of items) {
      const outstanding = item.amount_paise - item.paid_amount_paise - item.reversed_amount_paise;
      const cause = { type: 'ldg_dues_item', id: item.id };
      if (item.role === 'SENDER') {
        const linked = credits.filter((c) => c.dues_item_id === item.id);
        const shares = linked
          .map((c) => ({ credit: c, unfunded: c.amount_paise - c.funded_amount_paise }))
          .filter((s) => s.unfunded > 0);
        await this.ledger.post({
          ...e26SenderWriteOff({
            senderId: item.person_id,
            amountPaise: outstanding,
            contingent: shares.map((s) => ({
              travelerId: s.credit.traveler_id,
              amountPaise: s.unfunded,
            })),
          }),
          cause,
          actor,
          occurredAt: now,
        });
        for (const credit of linked) {
          if ((await this.db.query(lapseCredit, credit.id, credit.status, now)).length === 0) {
            throw new DomainError('STATE_CONFLICT', { reason: 'NOT_A_CANDIDATE' });
          }
          await this.db.execute(
            insertLedgerStateEvent,
            uuidv7(),
            now,
            CREDIT_AGGREGATE,
            credit.id,
            credit.status,
            'LAPSED',
            'SENDER_DUES_WRITTEN_OFF',
            actor.type,
            actor.id,
            RequestContext.requestId() ?? 'none',
          );
          const unfunded = credit.amount_paise - credit.funded_amount_paise;
          if (unfunded > 0) {
            await this.outbox.emit({
              name: 'money.credit.lapsed',
              aggregateType: CREDIT_AGGREGATE,
              aggregateId: credit.id,
              payload: {
                travelerId: credit.traveler_id,
                contingentCreditId: credit.id,
                ...(credit.booking_id === null ? {} : { bookingId: credit.booking_id }),
                amountPaise: unfunded,
              },
            });
          }
        }
      } else {
        await this.ledger.post({
          ...e21TravelerWriteOff({ travelerId: item.person_id, amountPaise: outstanding }),
          cause,
          actor,
          occurredAt: now,
        });
      }
      if ((await this.db.query(writeOffItem, item.id, now)).length === 0) {
        throw new DomainError('STATE_CONFLICT', { reason: 'NOT_A_CANDIDATE' });
      }
    }
  }
}

// Applying a dues link payment (money spec §10.4, §10.5; arch §7.2 "Dues payment captured", §8.5.4 E14, E15, E27;
// PAY-009, PD-35, BR-38; P5-07). Unlocked read and plan (oldest item first), then one transaction that locks the link
// (rank 15) → the planned dues items (16) → their credits (17), re-reads both under the locks and retries from the
// start when anything changed (max 3), then: link → PAID (from OPEN, EXPIRED or CANCELLED: "paid anyway"); E14 for
// the part not written off (excess to refunds in transit), E27 for the written-off part (lapsed credits revived), E15
// per funded credit increment; allocations; credits funded; DUES_FUNDED MERCHANT payable items ELIGIBLE at once; the
// excess as a `DUES_OVERPAYMENT` refund (M8 → E11 on the merchant balance; never kept as a balance); outbox
// `money.dues.changed`, `money.dues.paid`, `money.refund.requested`. Exactly once: the PAID transition wins once.
import {
  DUES_ALLOCATION_SOURCE_TYPES,
  REFUND_AGGREGATE,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { Ledger } from '../../ledger/application/ledger.js';
import {
  e14DuesPaid,
  e15ContingentFunded,
  e27LinkRecovery,
  type RuleJournal,
} from '../../ledger/domain/rules.js';
import { Payables } from '../../payables/application/payables.js';
import { insertPayStateEvent } from '../../payments/infrastructure/attempt.sql.js';
import type { ProviderPaymentLink } from '../../payments/infrastructure/provider/port.js';
import { type AllocationPlan, planAllocation } from '../domain/allocation.js';
import {
  addPaidToItem,
  creditsOfItems,
  type CreditRow,
  type DuesItemRow,
  fundCredit,
  insertAllocation,
  insertLedgerStateEvent,
  insertLinkRefund,
  linkById,
  type LinkRow,
  markLinkPaid,
  outstandingItemsOfPerson,
  transitionLink,
} from '../infrastructure/dues.sql.js';

export const LINK_AGGREGATE = 'pay_dues_payment_link';
export const CREDIT_AGGREGATE = 'ldg_contingent_credit';
/** §10.5 step 3: re-verify after locking; on any change roll back and retry, at most this many times. */
export const LINK_APPLY_ATTEMPTS = 3;

const SYSTEM = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID } as const;
const PROVIDER = { type: 'PROVIDER', id: null } as const;
const [LINK_SOURCE] = DUES_ALLOCATION_SOURCE_TYPES;

/** What applying a link's provider status did. */
export type LinkApplyResult =
  | 'PAID'
  | 'EXPIRED'
  /** Nothing changed (already PAID, cancelled with no payment, still open, or unknown link). */
  | 'UNCHANGED';

/** The person's outstanding items and their live credits, read together (plan input and re-verification). */
export interface DuesSnapshot {
  readonly items: readonly DuesItemRow[];
  readonly credits: readonly CreditRow[];
}

class SnapshotChanged extends Error {
  constructor() {
    super('dues changed between the plan and the locks');
  }
}

const fingerprint = (s: DuesSnapshot): string =>
  JSON.stringify([
    s.items.map((i) => [
      i.id,
      i.paid_amount_paise,
      i.reversed_amount_paise,
      i.written_off_at?.getTime() ?? null,
    ]),
    s.credits.map((c) => [c.id, c.status, c.funded_amount_paise]),
  ]);

@Injectable()
export class DuesLinkPayments {
  private readonly logger = new Logger('DuesLinkPayments');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly ledger: Ledger,
    private readonly payables: Payables,
  ) {}

  /**
   * §10.4: the provider's view of the link (fetched by `link:<id>` outside any transaction) applied. A captured payment
   * → §10.5 (also on an EXPIRED or CANCELLED link); provider EXPIRED → OPEN → EXPIRED; anything else changes nothing.
   */
  async applyProviderLink(linkId: string, provider: ProviderPaymentLink): Promise<LinkApplyResult> {
    const payment = provider.payments.find((p) => p.status === 'CAPTURED');
    if (payment !== undefined) {
      return this.applyPayment(linkId, {
        id: payment.id,
        amountPaise: payment.amountPaise,
        capturedAt: payment.capturedAt ?? this.clock.now(),
      });
    }
    if (provider.status !== 'EXPIRED') return 'UNCHANGED';
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'pay_dues_payment_link', keys: [linkId] }]);
      const [link] = await this.db.query(linkById, linkId);
      if (link?.status !== 'OPEN') return 'UNCHANGED';
      const now = this.clock.now();
      if ((await this.db.query(transitionLink, linkId, 'OPEN', 'EXPIRED', now)).length === 0) {
        return 'UNCHANGED';
      }
      await this.linkEvent(linkId, 'OPEN', 'EXPIRED', 'PROVIDER_EXPIRED', PROVIDER);
      return 'EXPIRED';
    });
  }

  /** The person's outstanding items (oldest first) and their live credits. Public so a test can race it (T-DUE-08). */
  async snapshot(personId: string): Promise<DuesSnapshot> {
    const items = await this.db.query(outstandingItemsOfPerson, personId);
    const credits =
      items.length === 0
        ? []
        : await this.db.query(
            creditsOfItems,
            items.map((i) => i.id),
            ['OPEN', 'PARTIALLY_FUNDED', 'LAPSED'],
          );
    return { items, credits };
  }

  /** §10.5 for one captured payment of the link. */
  async applyPayment(
    linkId: string,
    payment: { readonly id: string; readonly amountPaise: number; readonly capturedAt: Date },
  ): Promise<LinkApplyResult> {
    if (this.db.inTransaction()) return this.db.detached(() => this.applyPayment(linkId, payment));
    for (let attempt = 1; attempt <= LINK_APPLY_ATTEMPTS; attempt += 1) {
      const [link] = await this.db.query(linkById, linkId);
      if (link === undefined) return 'UNCHANGED';
      if (link.status === 'PAID') {
        if (link.provider_payment_id !== payment.id) {
          // A second payment on a paid link: left to reconciliation (P5-09), never applied twice.
          this.logger.warn({ msg: 'second payment on a paid dues link', linkId });
        }
        return 'UNCHANGED';
      }
      const before = await this.snapshot(link.person_id);
      const plan = planAllocation(
        payment.amountPaise,
        before.items.map((i) => ({
          id: i.id,
          role: i.role,
          amountPaise: i.amount_paise,
          paidPaise: i.paid_amount_paise,
          reversedPaise: i.reversed_amount_paise,
          writtenOff: i.written_off_at !== null,
        })),
        before.credits.map((c) => ({
          id: c.id,
          travelerId: c.traveler_id,
          duesItemId: c.dues_item_id,
          bookingId: c.booking_id,
          amountPaise: c.amount_paise,
          fundedPaise: c.funded_amount_paise,
          status: c.status,
        })),
      );
      try {
        return await this.db.tx(() => this.applyPlan(link, payment, before, plan));
      } catch (error) {
        if (!(error instanceof SnapshotChanged)) throw error;
        this.metrics.emit('money.dues.link_apply_retry_total', 1, 'Count');
      }
    }
    throw new Error(`dues link ${linkId}: dues kept changing; the next poll or webhook retries`);
  }

  private async applyPlan(
    link: LinkRow,
    payment: { readonly id: string; readonly amountPaise: number; readonly capturedAt: Date },
    before: DuesSnapshot,
    plan: AllocationPlan,
  ): Promise<LinkApplyResult> {
    const now = this.clock.now();
    await this.db.lockSet([
      { table: 'pay_dues_payment_link', keys: [link.id] },
      { table: 'ldg_dues_item', keys: before.items.map((i) => i.id) },
      { table: 'ldg_contingent_credit', keys: before.credits.map((c) => c.id) },
    ]);
    const [locked] = await this.db.query(linkById, link.id);
    if (locked === undefined || locked.status === 'PAID') return 'UNCHANGED';
    if (fingerprint(await this.snapshot(link.person_id)) !== fingerprint(before)) {
      throw new SnapshotChanged();
    }
    const paid = await this.db.query(
      markLinkPaid,
      link.id,
      locked.status,
      payment.amountPaise,
      payment.capturedAt,
      payment.id,
    );
    if (paid.length === 0) throw new SnapshotChanged();
    await this.linkEvent(link.id, locked.status, 'PAID', 'PROVIDER_PAID', PROVIDER);

    const cause = { type: LINK_AGGREGATE, id: link.id };
    const post = (journal: RuleJournal): Promise<string> =>
      this.ledger.post({ ...journal, cause, actor: PROVIDER, occurredAt: now });

    // E14: the part not written off and the excess (A − A27 > 0).
    const e14Amount = plan.e14Paise + plan.excessPaise;
    const e14Journal =
      e14Amount > 0
        ? await post(
            e14DuesPaid({
              personId: link.person_id,
              paidPaise: e14Amount,
              owed: plan.applied
                .filter((a) => !a.writtenOff)
                .map((a) => ({ role: a.role, amountPaise: a.amountPaise })),
            }),
          )
        : null;
    // E27 link form: the written-off part, reviving lapsed credits (s = 0 for traveler dues: they have none).
    const revivals = plan.fundings.filter((f) => f.revival);
    const e27Journal =
      plan.e27Paise > 0
        ? await post(
            e27LinkRecovery({
              paidPaise: plan.e27Paise,
              revived: revivals.map((f) => ({
                travelerId: f.credit.travelerId,
                amountPaise: f.amountPaise,
              })),
            }),
          )
        : null;

    for (const a of plan.applied) {
      const journal = a.writtenOff ? e27Journal : e14Journal;
      if (journal === null) throw new Error('allocation without its journal');
      if (
        (await this.db.query(addPaidToItem, a.itemId, a.amountPaise, now, a.paidBeforePaise))
          .length === 0
      ) {
        throw new SnapshotChanged();
      }
      await this.db.execute(
        insertAllocation,
        uuidv7(),
        now,
        a.itemId,
        LINK_SOURCE,
        link.id,
        a.amountPaise,
        journal,
      );
    }

    for (const f of plan.fundings) {
      // E15 per funded increment on an item not written off; a revival is part of E27.
      const journal = f.revival
        ? e27Journal
        : await post(
            e15ContingentFunded({ travelerId: f.credit.travelerId, fundedPaise: f.amountPaise }),
          );
      if (journal === null) throw new Error('revival without E27');
      const moved = await this.db.query(
        fundCredit,
        f.credit.id,
        f.statusAfter,
        f.fundedAfterPaise,
        f.credit.status,
        f.credit.fundedPaise,
        now,
      );
      if (moved.length === 0) throw new SnapshotChanged();
      if (f.statusAfter !== f.credit.status) {
        await this.db.execute(
          insertLedgerStateEvent,
          uuidv7(),
          now,
          CREDIT_AGGREGATE,
          f.credit.id,
          f.credit.status,
          f.statusAfter,
          f.revival ? 'REVIVED_BY_LINK' : 'FUNDED_BY_LINK',
          SYSTEM.type,
          SYSTEM.id,
          RequestContext.requestId() ?? 'none',
        );
      }
      // DUES_FUNDED items funded by a LINK payment are ELIGIBLE at once (Plan P5-07; arch §8.7).
      await this.payables.create({
        personId: f.credit.travelerId,
        personRole: 'TRAVELER',
        source: 'DUES_FUNDED',
        funding: 'MERCHANT',
        ...(f.credit.bookingId === null ? {} : { bookingId: f.credit.bookingId }),
        amountPaise: f.amountPaise,
        journalEntryId: journal,
        contingentCreditId: f.credit.id,
        start: 'ELIGIBLE',
      });
    }

    if (plan.excessPaise > 0) {
      const refundId = uuidv7();
      await this.db.execute(
        insertLinkRefund,
        refundId,
        now,
        link.id,
        plan.excessPaise,
        link.person_id,
      );
      await this.db.execute(
        insertPayStateEvent,
        uuidv7(),
        now,
        REFUND_AGGREGATE,
        refundId,
        null,
        'REQUESTED',
        'DUES_OVERPAYMENT',
        SYSTEM.type,
        SYSTEM.id,
        RequestContext.requestId() ?? 'none',
      );
      await this.outbox.emit({
        name: 'money.refund.requested',
        aggregateType: REFUND_AGGREGATE,
        aggregateId: refundId,
        payload: {
          refundId,
          personId: link.person_id,
          kind: 'DUES_OVERPAYMENT',
          reason: 'DUES_OVERPAYMENT',
          amountPaise: plan.excessPaise,
        },
      });
      this.metrics.emit('money.refund.requested_total', 1, 'Count', { kind: 'DUES_OVERPAYMENT' });
    }

    const appliedTotal = plan.e14Paise + plan.e27Paise;
    if (appliedTotal > 0) {
      await this.outbox.emit({
        name: 'money.dues.changed',
        aggregateType: LINK_AGGREGATE,
        aggregateId: link.id,
        payload: { personId: link.person_id },
      });
      await this.outbox.emit({
        name: 'money.dues.paid',
        aggregateType: LINK_AGGREGATE,
        aggregateId: link.id,
        payload: {
          personId: link.person_id,
          linkId: link.id,
          amountPaise: appliedTotal,
          outstandingAfterPaise: plan.outstandingAfterPaise,
        },
      });
    }
    this.metrics.emit('money.dues.link_paid_total', 1, 'Count', {
      overpaid: plan.excessPaise > 0 ? 'true' : 'false',
    });
    return 'PAID';
  }

  /** One `pay_state_event` for a link. */
  async linkEvent(
    linkId: string,
    from: string | null,
    to: string,
    cause: string,
    actor: { readonly type: string; readonly id: string | null },
  ): Promise<void> {
    await this.db.execute(
      insertPayStateEvent,
      uuidv7(),
      this.clock.now(),
      LINK_AGGREGATE,
      linkId,
      from,
      to,
      cause,
      actor.type,
      actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }
}

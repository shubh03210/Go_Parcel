// Contracts `money` offers to other modules (architecture §6.2; shipments spec §5.4, OP-16). P3 created the dues read
// that parcel publish needs and P4-02 the traveler cash throttle (marketplace OP-10), both stubs; P5-07 replaces them
// with the real reads of `ldg_v_party_dues` (money spec §10.2; PAY-009, PAY-010, PD-58) — the signatures are unchanged.
import type { AutomaticRefundReason, BookingPayment } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import {
  type DuesChargeInput,
  type DuesChargeResult,
  DuesCharges,
} from '../ledger/application/dues-charges.js';
import {
  type OnlineEarningInput,
  type OnlineEarningResult,
  OnlineEarnings,
} from '../ledger/application/online-earning.js';
import {
  type CashConfirmationInput,
  CashConfirmations,
  type CashConfirmationView,
} from '../cash/application/cash-confirmations.js';
import { FyGross } from '../tax/application/fy-gross.js';
import type { CashStage } from '@goparcel/contracts';

import {
  type AutomaticRefundResult,
  AutomaticRefunds,
} from '../payments/application/automatic-refunds.js';
import {
  type AttemptFacts,
  Checkout,
  type CheckoutView,
  type PreparedAttempt,
  type PrepareInput,
} from '../payments/application/checkout.js';
import { type RefundRequest, Refunds } from '../payments/application/refunds.js';
import {
  type HoldInput,
  Holds,
  type HoldTarget,
  type HoldView,
} from '../payables/application/holds.js';
import {
  type ItemActor,
  type PayableItemInput,
  Payables,
  type PayableItemView,
} from '../payables/application/payables.js';
import {
  type PlannedRelease,
  type ReleasePlan,
  Releases,
} from '../payables/application/releases.js';
import type { Actor, PayableItemStatus } from '@goparcel/contracts';
import {
  BeneficiaryReads,
  type VerifiedBeneficiary,
} from '../beneficiaries/application/beneficiary-reads.js';
import { type DuesSummary, DuesReads } from '../dues/application/dues-reads.js';
import { type WriteOffProposal, WriteOffs } from '../dues/application/write-off.js';
import {
  type ReconciliationItemView,
  ReconciliationItems,
} from '../reconciliation/application/items.js';
import { type ReserveProposal, Reserve } from '../reconciliation/application/reserve.js';

export type { DuesChargeInput, DuesChargeResult } from '../ledger/application/dues-charges.js';
export type {
  AttemptFacts,
  CheckoutView,
  PreparedAttempt,
  PrepareInput,
} from '../payments/application/checkout.js';
export type { AutomaticRefundResult } from '../payments/application/automatic-refunds.js';
export type { RefundRequest } from '../payments/application/refunds.js';
export type { HoldInput, HoldTarget, HoldView } from '../payables/application/holds.js';
export type {
  ItemActor,
  PayableItemInput,
  PayableItemView,
} from '../payables/application/payables.js';
export type { PlannedRelease, ReleasePlan } from '../payables/application/releases.js';
export type { DuesChargeRule } from '../ledger/application/dues-charges.js';
export type {
  OnlineEarningInput,
  OnlineEarningResult,
} from '../ledger/application/online-earning.js';
export type {
  CashConfirmationInput,
  CashConfirmationView,
} from '../cash/application/cash-confirmations.js';
export { cashCommissionLines } from '../ledger/domain/rules.js';
export type { LedgerLine } from '../ledger/domain/lines.js';
export type { DuesSummary, DuesSummaryItem } from '../dues/application/dues-reads.js';
export type { WriteOffProposal } from '../dues/application/write-off.js';

/** `money.dues.*` (shipments spec §5.4; money spec §10.2, §10.8, §20.1). */
@Injectable()
export class MoneyDues {
  constructor(
    private readonly reads: DuesReads,
    private readonly writeOffs: WriteOffs,
  ) {}

  /**
   * `money.dues.hasUnpaidSenderDues(userId)`: true when the user has any unpaid sender dues, of any amount, written-off
   * included and items whose reversal is decided excluded (PAY-010, PD-58; arch §7.3 "checked first") → the caller
   * raises `DUES_BLOCKED` at publish, request and accept. Real from P5-07 (the P3 stub answered false).
   */
  readonly hasUnpaidSenderDues = (userId: string): Promise<boolean> =>
    this.reads.hasUnpaidSenderDues(userId);

  /**
   * `money.dues.cashThrottled(travelerIds)` (marketplace spec §18.3, OP-10): the travelers whose traveler dues reach
   * `CFG-DUES-THROTTLE` (traveler role only, PAY-009), who may not take cash parcels (BR-33, PD-19; MATCH-001 rule 8).
   * One query over `ldg_v_party_dues`; real from P5-07 (the P4 stub answered the empty set).
   */
  readonly cashThrottled = (travelerIds: readonly string[]): Promise<ReadonlySet<string>> =>
    this.reads.cashThrottled(travelerIds);

  /** §10.2: the body of `GET /me/dues`. */
  getSummary(userId: string): Promise<DuesSummary> {
    return this.reads.getSummary(userId);
  }

  /**
   * §10.8 (✋ `DUES_WRITE_OFF`, OP-8): stores the write-off proposal of current candidates (§10.7); proposer FINANCE,
   * approver FINANCE or SA (a different person). The approval handler posts E26 / E21. First caller: backoffice P9-05.
   */
  proposeWriteOff(input: WriteOffProposal): Promise<{ readonly approvalId: string }> {
    return this.writeOffs.propose(input);
  }
}

/** `money.ledger.*` (money spec §4.4, §20.1): commands join the caller's transaction. */
@Injectable()
export class MoneyLedger {
  constructor(
    private readonly duesCharges: DuesCharges,
    private readonly onlineEarnings: OnlineEarnings,
  ) {}

  /**
   * E2 at an online delivery with the traveler's ESCROW `EARNING` payable item PENDING_WINDOW (ON_HOLD under an
   * active hold) and, with `grossEarningAt`, the earning event in `pay_person_fy_gross` (money spec §4.6; custody spec
   * §6.3, OP-5, OP-6). On the caller's transaction; post only in the transaction that wins the delivery transition.
   */
  postOnlineEarning(input: OnlineEarningInput): Promise<OnlineEarningResult> {
    return this.onlineEarnings.post(input);
  }

  /**
   * The one way other modules create dues (money spec §4.4; arch §8.5.4 E8, E9, E13, E17, E20, E23, E25): inserts the
   * dues item (rank 16), the optional OPEN contingent credit (rank 17) and the journal (Dr `<role>_dues_receivable`;
   * the caller's signed `creditLines`; Cr `traveler_earnings_contingent` for the contingent share), moves the party
   * balances (rank 18, last) and emits `money.dues.changed` and `money.dues.item_created`. Callers: P5 tests (seeding),
   * custody/marketplace P6-03 (E8, E9), marketplace P7 (E13, E17, E20, E23, E25).
   */
  postDuesCharge(input: DuesChargeInput): Promise<DuesChargeResult> {
    return this.duesCharges.post(input);
  }
}

/**
 * `money.cash.*` (money spec §4.6; custody spec §6.1, OP-3, OP-5; P6-03): the traveler's cash confirmation of a
 * cash-at-pickup (PICKUP) or COD (DELIVERY) booking. Commands join the caller's transaction.
 */
@Injectable()
export class MoneyCash {
  constructor(private readonly confirmations: CashConfirmations) {}

  /** Inserts the confirmation (rank 10.1); UNIQUE `(delivery, stage)`: a repeat returns the row, `created: false`. */
  recordConfirmation(
    input: CashConfirmationInput,
  ): Promise<CashConfirmationView & { readonly created: boolean }> {
    return this.confirmations.record(input);
  }

  /** The confirmation read without a lock (the recipient page, custody spec §10.3; P6-07), or null. */
  getConfirmation(deliveryId: string, stage: CashStage): Promise<CashConfirmationView | null> {
    return this.confirmations.get(deliveryId, stage);
  }

  /** The confirmation locked at rank 10.1 (pickup / delivery transactions), or null when none exists. */
  lockConfirmation(deliveryId: string, stage: CashStage): Promise<CashConfirmationView | null> {
    return this.confirmations.lock(deliveryId, stage);
  }
}

/**
 * `money.tax.*` (arch §8.15; money spec §2.4, §4.6; custody spec OP-6; P6-03). The posting contracts take the earning
 * event themselves (`grossEarning`, `grossEarningAt`) so the rank-17.5 upsert sits before the party balances; call
 * this directly only for an earning event without a posting in the same transaction.
 */
@Injectable()
export class MoneyTax {
  constructor(private readonly fyGross: FyGross) {}

  /** Adds the traveler's earning to `(person, FY in IST of at)`; returns the FY (`2026-27`). */
  addGross(personId: string, amountPaise: number, at: Date): Promise<string> {
    return this.fyGross.add(personId, amountPaise, at);
  }
}

/**
 * `money.checkout.*` (money spec §6, §20.1; P5-04): what the marketplace checkout endpoint, capture handler and
 * payment-due sweep call (OP-3: money never reads bookings). Commands marked "in the caller's transaction" join it;
 * `ensureOrder` and `refreshForBooking` call the provider and run outside any transaction.
 */
@Injectable()
export class MoneyCheckout {
  constructor(private readonly checkout: Checkout) {}

  /** §6.1 step 4, in the caller's transaction after the booking lock: the open attempt, or a new one CREATED. */
  prepare(input: PrepareInput): Promise<PreparedAttempt> {
    return this.checkout.prepare(input);
  }

  /** §6.1 steps 5–7, outside a transaction: the provider order and the checkout descriptor; `PAYMENT_UNAVAILABLE`. */
  ensureOrder(attemptId: string): Promise<CheckoutView> {
    return this.checkout.ensureOrder(attemptId);
  }

  /** §6.3: the attempt locked (rank 10) in the caller's transaction; null for an unknown id. */
  lockAttempt(attemptId: string): Promise<AttemptFacts | null> {
    return this.checkout.lockAttempt(attemptId);
  }

  /** §6.4 step 3: every attempt of the booking locked (rank 10) in the caller's transaction. */
  lockAttempts(bookingId: string): Promise<AttemptFacts[]> {
    return this.checkout.lockAttempts(bookingId);
  }

  /** The booking's attempts, unlocked (a decision re-checked after `lockAttempts`, arch §7.2). */
  attemptsOf(bookingId: string): Promise<AttemptFacts[]> {
    return this.checkout.attemptsOf(bookingId);
  }

  /** §6.4 step 1, outside a transaction: provider truth for the booking's unsettled attempts; `{ reachable }`. */
  refreshForBooking(bookingId: string): Promise<{ reachable: boolean }> {
    return this.checkout.refreshForBooking(bookingId);
  }

  /** §6.4 step 3, in the caller's transaction: CREATED/PENDING attempts → EXPIRED. */
  expireOpen(bookingId: string): Promise<void> {
    return this.checkout.expireOpen(bookingId);
  }

  /** The booking body's `payment` block (OP-15). */
  summaryForBookings(bookingIds: readonly string[]): Promise<Map<string, BookingPayment>> {
    return this.checkout.summaryForBookings(bookingIds);
  }
}

/** `money.refunds.*` (money spec §7.1, §20.1). P5-04: the automatic refund; `request` arrives with P5-05/P7. */
@Injectable()
export class MoneyRefunds {
  constructor(
    private readonly refunds: AutomaticRefunds,
    private readonly requests: Refunds,
  ) {}

  /**
   * §7.1 in the caller's transaction (attempt rank 10, refund rank 11): a CANCELLATION (P7), OUTCOME (P7) or MANUAL
   * (P9-05) refund of part or all of a captured attempt, REQUESTED with E10 and `money.refund.requested`; submitted
   * after commit (`money.submit-refund`, P5-05). More than the attempt still holds → `STATE_CONFLICT`. `payerId` is
   * the booking's sender (the result messages go to them).
   */
  request(input: RefundRequest): Promise<{ readonly refundId: string }> {
    return this.requests.request(input);
  }

  /**
   * §6.3, §7.1 in the caller's transaction (attempt rank 10, refund rank 11): one AUTOMATIC refund of the whole
   * captured attempt, E10 and `money.refund.requested`; a second call returns the same refund. `payerId` is the
   * booking's sender (the event's `personId`, for the PD-31 message).
   */
  createAutomatic(
    attemptId: string,
    reason: AutomaticRefundReason,
    payerId: string,
  ): Promise<AutomaticRefundResult> {
    return this.refunds.createAutomatic(attemptId, reason, payerId);
  }
}

/**
 * `money.payables.*` (money spec §8.1, §20.1; P5-06): payable items. Every command joins the caller's transaction and
 * locks the items at rank 12. First real callers: marketplace completion (E3, P7), dues funding (P5-07), compensation
 * (P7), the payout run (P8).
 */
@Injectable()
export class MoneyPayables {
  constructor(private readonly payables: Payables) {}

  /** PENDING_WINDOW or ELIGIBLE (`eligible_at = now`); under an active booking or person hold → ON_HOLD. */
  create(
    input: PayableItemInput,
  ): Promise<{ readonly itemId: string; readonly status: PayableItemStatus }> {
    return this.payables.create(input);
  }

  /** PENDING_WINDOW → ELIGIBLE; ON_HOLD keeps its state with `eligible_at = now`. Returns the ids changed. */
  makeEligible(itemIds: readonly string[], actor?: ItemActor): Promise<string[]> {
    return this.payables.makeEligible(itemIds, actor);
  }

  /** PENDING_WINDOW | ON_HOLD | ELIGIBLE → VOID; any item IN_PAYOUT (or PAID) → `STATE_CONFLICT`, nothing changes. */
  void(itemIds: readonly string[], cause: string, actor?: ItemActor): Promise<string[]> {
    return this.payables.void(itemIds, cause, actor);
  }

  /** The person's items, newest first (P8 earnings screen). */
  listForPerson(personId: string): Promise<PayableItemView[]> {
    return this.payables.listForPerson(personId);
  }
}

/**
 * `money.holds.*` (money spec §8.2, §20.1; P5-06): payout holds of every type on a booking, a person or one item.
 * Commands join the caller's transaction (items rank 12 → hold 13). Staff actors need `PAYOUT_HOLD_PLACE` (MANUAL
 * holds only) / `PAYOUT_HOLD_RELEASE` and a reason code; both are audited (OP-8; endpoints P9-05).
 */
@Injectable()
export class MoneyHolds {
  constructor(private readonly holds: Holds) {}

  /** Items PENDING_WINDOW / ELIGIBLE → ON_HOLD; same active `(type, target, sourceRef)` → the same hold. */
  place(input: HoldInput): Promise<{ readonly holdId: string; readonly created: boolean }> {
    return this.holds.place(input);
  }

  /** Items with no other active hold → ELIGIBLE if `eligible_at` is set, else PENDING_WINDOW. */
  release(holdId: string, actor: Actor, note: string): Promise<{ readonly released: boolean }> {
    return this.holds.release(holdId, actor, note);
  }

  /** The active holds placed on the target (screens, P8 run). */
  activeFor(target: HoldTarget): Promise<HoldView[]> {
    return this.holds.activeFor(target);
  }
}

/**
 * `money.releases.*` (money spec §8.3, §20.1; P5-06): platform-share and retained-fee release instructions. `plan`
 * joins the caller's transaction (rank 14.3); the submission and E4 on DONE are P5-06a (§9).
 */
@Injectable()
export class MoneyReleases {
  constructor(private readonly releases: Releases) {}

  /** PLANNED with `ref = release:<bookingId>:<kind>`; a second plan for the same booking and kind returns that row. */
  plan(input: ReleasePlan): Promise<PlannedRelease> {
    return this.releases.plan(input);
  }
}

export type { VerifiedBeneficiary } from '../beneficiaries/application/beneficiary-reads.js';

/**
 * `money.beneficiaries.*` (money spec §12.2, §19; P5-08): the person's verified payout account (P8 payout run,
 * "awaiting account" screens, PD-07) and account-deletion anonymisation (called by the deletion job, P9-06).
 */
@Injectable()
export class MoneyBeneficiaries {
  constructor(private readonly reads: BeneficiaryReads) {}

  /** `{ beneficiaryId, kind, masked, payeeRef }` of the VERIFIED account, or null. */
  getVerified(personId: string): Promise<VerifiedBeneficiary | null> {
    return this.reads.getVerified(personId);
  }

  /** Nulls the details and the name at the bank of every account of the person; `masked` becomes `****`. */
  anonymiseSubject(personId: string): Promise<number> {
    return this.reads.anonymiseSubject(personId);
  }
}

export type { ReconciliationItemView } from '../reconciliation/application/items.js';
export type { ReserveProposal } from '../reconciliation/application/reserve.js';

/**
 * `money.reconciliation.*` (money spec §13.1; OP-8; P5-09): the items the daily `money.reconcile` job and the money
 * state machines open. `resolve` is the staff command `RECONCILIATION_RESOLVE` ⚠ (FINANCE, reason code, audited); it
 * releases the item's `RECONCILIATION` holds. Endpoints and screen P9-05.
 */
@Injectable()
export class MoneyReconciliation {
  constructor(private readonly items: ReconciliationItems) {}

  /** OPEN → RESOLVED; unknown → `NOT_FOUND`, not open → `STATE_CONFLICT`, not FINANCE → `FORBIDDEN`. */
  resolve(itemId: string, staff: Actor, reason: string): Promise<void> {
    return this.items.resolveByStaff(itemId, staff, reason);
  }

  /** Open items, oldest first. */
  listOpen(limit?: number): Promise<ReconciliationItemView[]> {
    return this.items.listOpen(limit);
  }
}

/**
 * `money.reserve.*` (money spec §13.2; E22; OQ-17; OP-8; P5-09): two-person reserve commands (FINANCE proposes,
 * FINANCE or SA approves; approval actions `RESERVE_FUND`, `RESERVE_TOP_UP`) and the reserve balance. Endpoints and
 * screen P9-05 (ADMIN-006).
 */
@Injectable()
export class MoneyReserve {
  constructor(private readonly reserve: Reserve) {}

  /** Proposes E22 fund (Dr bank_reserve / Cr owner_funding). */
  proposeFund(input: ReserveProposal): Promise<{ approvalId: string }> {
    return this.reserve.proposeFund(input);
  }

  /** Proposes E22 top-up (Dr provider_merchant_balance / Cr bank_reserve). */
  proposeTopUp(input: ReserveProposal): Promise<{ approvalId: string }> {
    return this.reserve.proposeTopUp(input);
  }

  /** Σ postings on `bank_reserve`. */
  getReserveBalance(): Promise<{ balancePaise: number }> {
    return this.reserve.getReserveBalance();
  }
}

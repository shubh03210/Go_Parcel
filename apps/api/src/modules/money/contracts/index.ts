// Contracts `money` offers to other modules (architecture §6.2; shipments spec §5.4, OP-16). In P3 the money module
// is only this skeleton: the dues read that parcel publish needs; P4-02 adds the traveler cash throttle (marketplace
// OP-10). P5-07 replaces the implementation with the real
// sender dues (PAY-010, PD-58); the contract does not change. No `money` tables exist before P5.
import type { AutomaticRefundReason, BookingPayment } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import {
  type DuesChargeInput,
  type DuesChargeResult,
  DuesCharges,
} from '../ledger/application/dues-charges.js';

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

export type { DuesChargeInput, DuesChargeResult } from '../ledger/application/dues-charges.js';
export type {
  AttemptFacts,
  CheckoutView,
  PreparedAttempt,
  PrepareInput,
} from '../payments/application/checkout.js';
export type { AutomaticRefundResult } from '../payments/application/automatic-refunds.js';
export type { RefundRequest } from '../payments/application/refunds.js';
export type { DuesChargeRule } from '../ledger/application/dues-charges.js';
export type { LedgerLine } from '../ledger/domain/lines.js';

/** `money.dues.*` (shipments spec §5.4). */
@Injectable()
export class MoneyDues {
  /**
   * `money.dues.hasUnpaidSenderDues(userId)`: true when the user has any unpaid sender dues, of any amount
   * (PAY-010, PD-58; arch §7.3 "checked first"). Stub until P5-07: no dues exist, so always false.
   */
  readonly hasUnpaidSenderDues: (userId: string) => Promise<boolean> = () => Promise.resolve(false);

  /**
   * `money.dues.cashThrottled(travelerIds)` (marketplace spec §18.3, OP-10): the travelers whose unpaid dues reach
   * `CFG-DUES-THROTTLE`, who may not take cash parcels (BR-33, PD-19; MATCH-001 rule 8). Stub until P5-07 (which reads
   * `ldg_v_party_dues`): no dues exist, so always the empty set.
   */
  readonly cashThrottled: (travelerIds: readonly string[]) => Promise<ReadonlySet<string>> = () =>
    Promise.resolve(new Set<string>());
}

/** `money.ledger.*` (money spec §4.4, §20.1): commands join the caller's transaction. */
@Injectable()
export class MoneyLedger {
  constructor(private readonly duesCharges: DuesCharges) {}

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

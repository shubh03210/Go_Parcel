// Online payment of a booking (money spec §6.1, §6.3, §6.4, OP-3; PAY-001, PAY-002, BOOK-003 AC 1, BOOK-004, PD-08,
// PD-31, BR-44; P5-04). Marketplace use cases that call money's `MoneyCheckout` / `MoneyRefunds` contracts (money never
// reads bookings):
//   checkout             `POST /bookings/{id}/payments` (§6.1): the sender of an AAP booking inside its window;
//                        no switch or account check (BR-44: an AAP booking may still be paid after a pause);
//   confirm-on-capture   handler on `money.attempt.captured` (§6.3): AAP → CONFIRMED, or an automatic refund;
//   sweep-payment-due    sweeper (§6.4): check the provider before expiring, defer while it is unreachable (PD-31),
//                        confirm instead of expiring when a capture in time is found.
// Locks (arch §7.2): shipment (3) → booking (4) → trip (6, share) → trip_weight / trip_capacity (7, inside
// `capacity.release`) → payment attempts (10) → refund (11) → ledger (18).
import {
  type Actor,
  type AutomaticRefundReason,
  CHECKOUT_RATE_LIMIT,
  type EventPayload,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { OnEvent } from '../../../../platform/outbox/index.js';
import { RateLimiter } from '../../../../platform/rate-limit/index.js';
import { Sweep, type SweeperSpec } from '../../../../platform/sweep/index.js';
import { CustodyDeliveries } from '../../../custody/contracts/index.js';
import {
  type AttemptFacts,
  type CheckoutView,
  MoneyCheckout,
  MoneyRefunds,
} from '../../../money/contracts/index.js';
import { NetworkCapacity, NetworkTrips } from '../../../network/contracts/index.js';
import { ShipmentCommands } from '../../../shipments/contracts/index.js';
import {
  type BookingRow,
  confirmOnlineBooking,
  duePaymentIds,
} from '../infrastructure/booking.sql.js';
import { bookingFacts, BookingRecords } from './booking-records.js';

const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const MINUTE_MS = 60_000;
/** Arch §7.2: a flow that read ids unlocked re-reads after locking and retries up to 3 times on change. */
const MAX_DECISION_RETRIES = 3;

/** A capture in time (PD-31: provider capture time ≤ the booking's deadline). */
const inTime = (capturedAt: Date | null, dueAt: Date | null): capturedAt is Date =>
  capturedAt !== null && dueAt !== null && capturedAt.getTime() <= dueAt.getTime();

/** The attempt that may confirm the booking: SUCCEEDED and captured in time. */
const confirmingAttempt = (
  attempts: readonly AttemptFacts[],
  dueAt: Date | null,
): AttemptFacts | undefined =>
  attempts.find((a) => a.status === 'SUCCEEDED' && inTime(a.capturedAt, dueAt));

/** The decision changed between the unlocked read and the locked re-read (§6.4 step 3). */
class DecisionChanged extends Error {}

@Injectable()
export class BookingPayments {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
    private readonly rateLimiter: RateLimiter,
    private readonly records: BookingRecords,
    private readonly checkout: MoneyCheckout,
    private readonly refunds: MoneyRefunds,
    private readonly trips: NetworkTrips,
    private readonly capacity: NetworkCapacity,
    private readonly shipments: ShipmentCommands,
    private readonly custody: CustodyDeliveries,
  ) {}

  /**
   * `POST /bookings/{id}/payments` (§6.1). Not the sender → `NOT_FOUND`; PAYMENT_EXPIRED or AAP past `payment_due_at`
   * → `PAYMENT_WINDOW_CLOSED`; any other status → `STATE_CONFLICT` (`currentStatus`). Transaction A (booking `FOR
   * UPDATE`, then `MoneyCheckout.prepare`) commits on its own, so the attempt survives a 503 from the provider call that
   * follows outside any transaction (`ensureOrder`; the request's idempotency transaction stays open meanwhile).
   */
  async start(
    userId: string,
    bookingId: string,
  ): Promise<{ created: boolean; view: CheckoutView }> {
    const unlocked = await this.records.row(bookingId);
    if (unlocked.sender_id !== userId) throw new DomainError('NOT_FOUND');
    this.requirePayable(unlocked);
    await this.rateLimiter.take(`checkout:booking:${unlocked.id}`, CHECKOUT_RATE_LIMIT);
    const prepared = await this.db.detached(() =>
      this.db.tx(async () => {
        await this.db.lockSet([{ table: 'bkg_booking', keys: [unlocked.id] }]);
        const booking = await this.records.row(unlocked.id);
        const dueAt = this.requirePayable(booking);
        return this.checkout.prepare({
          bookingId: booking.id,
          payerId: booking.sender_id,
          amountPaise: booking.price_paise,
          expiresAt: dueAt,
        });
      }),
    );
    const view = await this.checkout.ensureOrder(prepared.attemptId);
    this.metrics.emit('marketplace.checkout_total', 1, 'Count', {
      outcome: prepared.created ? 'CREATED' : 'EXISTING',
    });
    return { created: prepared.created, view };
  }

  /**
   * `marketplace.confirm-on-capture` (§6.3): decides by the booking state and the provider's capture time (in the
   * event; fixed once the attempt is SUCCEEDED). Safe to redeliver: a confirmed booking with this attempt is a no-op and
   * `createAutomatic` returns the existing refund.
   */
  @OnEvent('money.attempt.captured', { handler: 'marketplace.confirm-on-capture' })
  async onCaptured(payload: EventPayload<'money.attempt.captured'>): Promise<void> {
    const capturedAt = new Date(payload.capturedAt);
    await this.db.tx(async () => {
      const unlocked = await this.records.row(payload.bookingId);
      await this.db.lockSet([
        { table: 'shp_shipment', keys: [unlocked.shipment_id] },
        { table: 'bkg_booking', keys: [unlocked.id] },
      ]);
      const booking = await this.records.row(unlocked.id);
      await this.trips.lockForShare(booking.trip_id);
      if (
        booking.status === 'ACCEPTED_AWAITING_PAYMENT' &&
        inTime(capturedAt, booking.payment_due_at)
      ) {
        await this.confirm(booking, payload.attemptId);
        await this.checkout.lockAttempt(payload.attemptId);
        this.count('CONFIRMED');
        return;
      }
      if (booking.status === 'CONFIRMED' && booking.confirmed_attempt_id === payload.attemptId) {
        this.count('ALREADY_CONFIRMED');
        return;
      }
      const reason: AutomaticRefundReason =
        booking.status === 'ACCEPTED_AWAITING_PAYMENT'
          ? 'LATE_CAPTURE'
          : booking.status === 'CONFIRMED'
            ? 'DUPLICATE_CAPTURE'
            : 'BOOKING_NOT_AWAITING_PAYMENT';
      await this.checkout.lockAttempt(payload.attemptId);
      await this.refunds.createAutomatic(payload.attemptId, reason, booking.sender_id);
      this.count(reason);
    });
  }

  /**
   * `marketplace.sweep-payment-due` work for one booking (§6.4). Returns `DEFERRED` when the provider was unreachable
   * and the defer limit (`CFG-PAY-EXPIRY-MAX-DEFER`) has not passed: the caller releases the lease.
   */
  async settleDue(bookingId: string): Promise<'DEFERRED' | 'CONFIRMED' | 'EXPIRED' | 'NOTHING'> {
    // 1: provider truth for every unsettled attempt, outside any transaction (a capture found here also reaches the
    // capture handler through `money.attempt.captured`).
    const { reachable } = await this.checkout.refreshForBooking(bookingId);
    const booking = await this.records.row(bookingId);
    if (booking.status !== 'ACCEPTED_AWAITING_PAYMENT' || booking.payment_due_at === null) {
      return 'NOTHING';
    }
    // 2: provider unreachable → keep the booking reserved until the defer limit.
    if (!reachable) {
      const deferMinutes = await this.configDefer();
      const limit = booking.payment_due_at.getTime() + deferMinutes * MINUTE_MS;
      if (this.clock.now().getTime() < limit) return 'DEFERRED';
    }
    // 3: the expiry transaction (or confirm instead), retried when the attempts changed under it.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.db.tx(() => this.expireOrConfirm(bookingId));
      } catch (error) {
        if (error instanceof DecisionChanged && attempt < MAX_DECISION_RETRIES) continue;
        throw error;
      }
    }
  }

  private async expireOrConfirm(bookingId: string): Promise<'CONFIRMED' | 'EXPIRED' | 'NOTHING'> {
    const unlocked = await this.records.row(bookingId);
    await this.db.lockSet([
      { table: 'shp_shipment', keys: [unlocked.shipment_id] },
      { table: 'bkg_booking', keys: [unlocked.id] },
    ]);
    const booking = await this.records.row(bookingId);
    const now = this.clock.now();
    if (
      booking.status !== 'ACCEPTED_AWAITING_PAYMENT' ||
      booking.payment_due_at === null ||
      booking.payment_due_at.getTime() > now.getTime()
    ) {
      return 'NOTHING'; // confirmed, cancelled or extended meanwhile
    }
    await this.trips.lockForShare(booking.trip_id);
    // The attempts are ranked after the capacity rows: decide on an unlocked read, re-check once locked.
    const seen = confirmingAttempt(
      await this.checkout.attemptsOf(bookingId),
      booking.payment_due_at,
    );
    if (seen !== undefined) {
      await this.confirm(booking, seen.attemptId);
      const locked = await this.checkout.lockAttempts(bookingId);
      if (confirmingAttempt(locked, booking.payment_due_at)?.attemptId !== seen.attemptId) {
        throw new DecisionChanged();
      }
      this.metrics.emit('marketplace.payment_due_total', 1, 'Count', { outcome: 'CONFIRMED' });
      return 'CONFIRMED';
    }
    await this.records.transition(booking, 'PAYMENT_EXPIRED', 'PAYMENT_DUE_PASSED', SYSTEM);
    const parcel = await this.shipments.getFacts(booking.shipment_id);
    if (parcel.sizeClass === null || parcel.weightG === null) {
      throw new Error(`shipment ${parcel.id} has no size class or weight`);
    }
    await this.capacity.release(booking.trip_id, parcel.sizeClass, parcel.weightG);
    await this.shipments.unlock(booking.shipment_id, 'PAYMENT_EXPIRED', SYSTEM);
    const locked = await this.checkout.lockAttempts(bookingId);
    if (confirmingAttempt(locked, booking.payment_due_at) !== undefined)
      throw new DecisionChanged();
    await this.checkout.expireOpen(bookingId);
    await this.records.emit('marketplace.booking.expired', booking.id, {
      ...bookingFacts(booking, 'PAYMENT_EXPIRED'),
      fromStatus: booking.status,
    });
    this.metrics.emit('marketplace.payment_due_total', 1, 'Count', { outcome: 'EXPIRED' });
    return 'EXPIRED';
  }

  /**
   * §6.3 row 1 (also §6.4 "confirm instead"): AAP → CONFIRMED with `confirmed_at` and `confirmed_attempt_id` (OP-4),
   * the state event, `custody.createDelivery` (no-op until P6-02; the shipment stays LOCKED) and
   * `marketplace.booking.confirmed` (ONLINE).
   */
  private async confirm(booking: BookingRow, attemptId: string): Promise<void> {
    const [updated] = await this.db.query(
      confirmOnlineBooking,
      booking.id,
      this.clock.now(),
      attemptId,
    );
    if (updated === undefined) {
      const current = await this.records.row(booking.id);
      throw new DomainError('STATE_CONFLICT', { currentStatus: current.status });
    }
    await this.records.stateEvent(
      booking.id,
      booking.status,
      'CONFIRMED',
      'PAYMENT_CAPTURED',
      SYSTEM,
    );
    await this.custody.createDelivery({
      bookingId: booking.id,
      shipmentId: booking.shipment_id,
      tripId: booking.trip_id,
      senderId: booking.sender_id,
      travelerId: booking.traveler_id,
      paymentMethod: booking.payment_method,
    });
    await this.records.emit('marketplace.booking.confirmed', booking.id, {
      ...bookingFacts(booking, 'CONFIRMED'),
      paymentMethod: 'ONLINE',
    });
  }

  /** §6.1 step 2: the deadline of a payable booking, or the error. */
  private requirePayable(booking: BookingRow): Date {
    if (booking.status === 'PAYMENT_EXPIRED') throw new DomainError('PAYMENT_WINDOW_CLOSED');
    if (booking.status !== 'ACCEPTED_AWAITING_PAYMENT' || booking.payment_due_at === null) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: booking.status });
    }
    if (booking.payment_due_at.getTime() <= this.clock.now().getTime()) {
      throw new DomainError('PAYMENT_WINDOW_CLOSED');
    }
    return booking.payment_due_at;
  }

  private configDefer(): Promise<number> {
    return this.config.get('CFG-PAY-EXPIRY-MAX-DEFER');
  }

  private count(outcome: string): void {
    this.metrics.emit('marketplace.capture_handled_total', 1, 'Count', { outcome });
  }
}

/**
 * `marketplace.sweep-payment-due` (money spec §6.4; arch §7.6, §8.6; PD-08, PD-31; every minute): AAP bookings past
 * `payment_due_at`, deadline order (index `bkg_booking_payment_due_idx`). A deferred id's lease is released, so the
 * next run retries it. Registered in the worker only.
 */
@Injectable()
export class PaymentDueSweeper implements SweeperSpec {
  readonly name = 'marketplace.sweep-payment-due';
  readonly cron = '* * * * *';

  constructor(
    private readonly db: Db,
    private readonly sweep: Sweep,
    private readonly payments: BookingPayments,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    return (await this.db.query(duePaymentIds, now, limit)).map((r) => r.id);
  }

  async work(id: string): Promise<void> {
    if ((await this.payments.settleDue(id)) === 'DEFERRED') await this.sweep.release(this.name, id);
  }
}

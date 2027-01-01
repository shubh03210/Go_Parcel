// Booking persistence (marketplace spec §2.1, §2.5, §3, §15.1): the row, the conditional status change with its state
// event and outbox event in the caller's transaction, and the short code.
import { randomInt } from 'node:crypto';
import {
  type Actor,
  BOOKING_AGGREGATE,
  type BookingCancelReason,
  type BookingStatus,
  type EventName,
  type EventPayload,
  isBookingTransition,
  SHORT_CODE_ALPHABET,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { CustodyDeliveries } from '../../../custody/contracts/index.js';
import {
  acceptBooking,
  bookingById,
  type BookingRow,
  insertBookingStateEvent,
  setBookingDelivery,
  shortCodeTaken,
  transitionBooking,
} from '../infrastructure/booking.sql.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The common booking payload `B` of §15.1. */
export const bookingFacts = (b: BookingRow, status: BookingStatus = b.status) => ({
  bookingId: b.id,
  shipmentId: b.shipment_id,
  tripId: b.trip_id,
  senderId: b.sender_id,
  travelerId: b.traveler_id,
  initiator: b.initiator,
  status,
});

@Injectable()
export class BookingRecords {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly custody: CustodyDeliveries,
  ) {}

  /** The booking, unlocked; `NOT_FOUND` for an unknown id. */
  async row(bookingId: string): Promise<BookingRow> {
    const [row] = UUID.test(bookingId) ? await this.db.query(bookingById, bookingId) : [];
    if (row === undefined) throw new DomainError('NOT_FOUND');
    return row;
  }

  /** A new row id (UUIDv7, monotonic within the process). */
  newId(): string {
    return uuidv7();
  }

  /** `GP-` and five characters of SHORT_CODE_ALPHABET from the CSPRNG (§2.1); re-drawn on the rare collision. */
  async newShortCode(): Promise<string> {
    for (;;) {
      let code = 'GP-';
      for (let i = 0; i < 5; i++)
        code += SHORT_CODE_ALPHABET.charAt(randomInt(SHORT_CODE_ALPHABET.length));
      if ((await this.db.query(shortCodeTaken, code)).length === 0) return code;
    }
  }

  /**
   * A status change (§3): only a pair of BOOKING_TRANSITIONS; conditional UPDATE from `row.status`, zero rows →
   * `STATE_CONFLICT` with the current status. Writes the state event and counts the transition.
   */
  async transition(
    row: BookingRow,
    to: BookingStatus,
    cause: string,
    actor: Actor,
    cancelReason: BookingCancelReason | null = null,
  ): Promise<void> {
    if (!isBookingTransition(row.status, to)) {
      throw new Error(`booking transition ${row.status} → ${to} is not in BOOKING_TRANSITIONS`);
    }
    const [updated] = await this.db.query(
      transitionBooking,
      row.id,
      row.status,
      to,
      cancelReason,
      this.clock.now(),
    );
    if (updated === undefined) {
      const current = await this.row(row.id);
      throw new DomainError('STATE_CONFLICT', { currentStatus: current.status });
    }
    await this.stateEvent(row.id, row.status, to, cause, actor);
  }

  /**
   * Accept (§6.1 step 14): REQUESTED/OFFERED → ACCEPTED_AWAITING_PAYMENT with `paymentDueAt`, or → CONFIRMED with
   * `confirmed_at = now`; `accepted_at = now`; the short-halt acknowledgement stored when given. Conditional on
   * `row.status` (zero rows → `STATE_CONFLICT`), with the state event.
   */
  async accept(
    row: BookingRow,
    to: 'ACCEPTED_AWAITING_PAYMENT' | 'CONFIRMED',
    paymentDueAt: Date | null,
    shortHaltAck: boolean,
    actor: Actor,
  ): Promise<void> {
    if (!isBookingTransition(row.status, to)) {
      throw new Error(`booking transition ${row.status} → ${to} is not in BOOKING_TRANSITIONS`);
    }
    const now = this.clock.now();
    const [updated] = await this.db.query(
      acceptBooking,
      row.id,
      row.status,
      to,
      now,
      paymentDueAt,
      to === 'CONFIRMED' ? now : null,
      shortHaltAck,
    );
    if (updated === undefined) {
      const current = await this.row(row.id);
      throw new DomainError('STATE_CONFLICT', { currentStatus: current.status });
    }
    await this.stateEvent(row.id, row.status, to, 'ACCEPTED', actor);
  }

  /**
   * `custody.createDelivery` for a booking that is CONFIRMED in this transaction (custody spec §4.1, OP-1; P6-02) and
   * `bkg_booking.delivery_id` set to its id. Replays keep the first delivery. Returns the delivery id.
   */
  async createDelivery(row: BookingRow): Promise<string> {
    const { deliveryId } = await this.custody.createDelivery({
      bookingId: row.id,
      shipmentId: row.shipment_id,
      tripId: row.trip_id,
      senderId: row.sender_id,
      travelerId: row.traveler_id,
      pickupStopId: row.pickup_stop_id,
      deliveryStopId: row.delivery_stop_id,
      paymentMethod: row.payment_method,
    });
    const [set] = await this.db.query(setBookingDelivery, row.id, deliveryId, this.clock.now());
    if (set === undefined) throw new Error(`booking ${row.id} already has another delivery`);
    return deliveryId;
  }

  /** One `bkg_state_event` (§2.5) and the transition metric (§19). */
  async stateEvent(
    bookingId: string,
    from: BookingStatus | null,
    to: BookingStatus,
    cause: string,
    actor: Actor,
  ): Promise<void> {
    await this.db.execute(
      insertBookingStateEvent,
      this.newId(),
      this.clock.now(),
      bookingId,
      from,
      to,
      cause,
      actor.type,
      actor.id,
      RequestContext.requestId() ?? 'none',
    );
    this.metrics.emit('marketplace.booking.transition_total', 1, 'Count', {
      from: from ?? 'NONE',
      to,
      cause,
    });
  }

  /** An outbox event of the booking aggregate (§15.1). */
  async emit<N extends EventName>(
    name: N,
    bookingId: string,
    payload: EventPayload<N>,
  ): Promise<void> {
    await this.outbox.emit({
      name,
      aggregateType: BOOKING_AGGREGATE,
      aggregateId: bookingId,
      payload,
    });
  }
}

// Reject, decline and withdraw (marketplace spec §5.3, §5.4; BOOK-001, BOOK-002, BOOK-006, BOOK-008 5; P4-03). The
// booking id is read without a lock, then shipment → booking are locked (§2.4) and the status re-checked. No account
// check: ending a pending booking is not a new action. Not a party → `NOT_FOUND`; the wrong party → `FORBIDDEN`.
import type { Actor, BookingResponse } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { receivingRole, withdrawalOf } from '../domain/booking-rules.js';
import type { BookingRow } from '../infrastructure/booking.sql.js';
import { bookingFacts, BookingRecords } from './booking-records.js';
import { BookingViews, viewerRoleOf } from './booking-views.js';

@Injectable()
export class BookingResponses {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly records: BookingRecords,
    private readonly views: BookingViews,
  ) {}

  /**
   * `POST /bookings/{id}/reject` (§5.3): the traveler rejects a request, the sender declines an offer → REJECTED
   * (cause `REJECTED` / `DECLINED`), `marketplace.booking.rejected`. No penalty (BOOK-002).
   */
  async reject(userId: string, bookingId: string): Promise<BookingResponse> {
    const row = await this.db.tx(async () => {
      const booking = await this.lockAs(userId, bookingId, 'RECEIVER');
      if (booking.status !== 'REQUESTED' && booking.status !== 'OFFERED') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: booking.status });
      }
      if (
        booking.request_expires_at !== null &&
        booking.request_expires_at.getTime() <= this.clock.now().getTime()
      ) {
        throw new DomainError('REQUEST_EXPIRED'); // the sweeper may not have run yet (§10.1)
      }
      const cause = booking.status === 'REQUESTED' ? 'REJECTED' : 'DECLINED';
      await this.records.transition(booking, 'REJECTED', cause, actor(userId));
      await this.records.emit(
        'marketplace.booking.rejected',
        booking.id,
        bookingFacts(booking, 'REJECTED'),
      );
      return this.records.row(booking.id);
    });
    return this.views.view(row, userId);
  }

  /**
   * `POST /bookings/{id}/withdraw` (§5.4): the initiator ends a pending booking — REQUESTED → CANCELLED_BY_SENDER
   * (`SENDER_WITHDREW`), OFFERED → CANCELLED_BY_TRAVELER (`OFFER_WITHDRAWN`, no reliability mark, BOOK-006);
   * any other status → `CANCEL_NOT_ALLOWED` (`currentStatus`). `marketplace.booking.cancelled`.
   */
  async withdraw(userId: string, bookingId: string): Promise<BookingResponse> {
    const row = await this.db.tx(async () => {
      const booking = await this.lockAs(userId, bookingId, 'INITIATOR');
      const step = withdrawalOf(booking.status);
      if (step === null) {
        throw new DomainError('CANCEL_NOT_ALLOWED', { currentStatus: booking.status });
      }
      await this.records.transition(
        booking,
        step.to,
        `CANCELLED:${step.reason}`,
        actor(userId),
        step.reason,
      );
      await this.records.emit('marketplace.booking.cancelled', booking.id, {
        ...bookingFacts(booking, step.to),
        fromStatus: booking.status,
        cancelReason: step.reason,
      });
      return this.records.row(booking.id);
    });
    return this.views.view(row, userId);
  }

  /** Party check on the unlocked row, then shipment (rank 3) → booking (rank 4), and the row re-read. */
  private async lockAs(
    userId: string,
    bookingId: string,
    who: 'RECEIVER' | 'INITIATOR',
  ): Promise<BookingRow> {
    const unlocked = await this.records.row(bookingId);
    const role = viewerRoleOf(unlocked, userId);
    if (role === null) throw new DomainError('NOT_FOUND');
    const receiver = receivingRole(unlocked.initiator);
    if ((who === 'RECEIVER') !== (role === receiver)) throw new DomainError('FORBIDDEN');
    await this.db.lockSet([
      { table: 'shp_shipment', keys: [unlocked.shipment_id] },
      { table: 'bkg_booking', keys: [unlocked.id] },
    ]);
    return this.records.row(bookingId);
  }
}

const actor = (id: string): Actor => ({ type: 'USER', id });

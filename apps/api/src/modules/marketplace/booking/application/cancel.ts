// Cancel while awaiting payment (marketplace spec §7; BOOK-005, BOOK-006, PD-17, OP-14; P4-08). Either party of an
// ACCEPTED_AWAITING_PAYMENT booking may cancel it: the sender → CANCELLED_BY_SENDER (`SENDER_WITHDREW`; no money
// effect before P5), the traveler → CANCELLED_BY_TRAVELER (`TRAVELER_CANCELLED`) with one `WITHDREW_AWAITING_PAYMENT`
// reliability mark and `marketplace.reliability.mark_recorded` in the same transaction. Both release the capacity and
// put the parcel back to OPEN (MATCH-004). Any other status → `CANCEL_NOT_ALLOWED` (`currentStatus`): CONFIRMED until
// P7-02 (OP-15), REQUESTED/OFFERED use withdraw (§5.4). No account check (a restricted party may still cancel).
// P6-04 (custody spec §7.1, OP-10): a CONFIRMED booking inside the PICKUP sync window → the cancel is held as a
// pending-sync report (`202 PENDING_SYNC`, `PendingReports.cancelConfirmed`); outside it still `CANCEL_NOT_ALLOWED`.
// Locks shipment (3) → booking (4) → trip FOR SHARE (6) → trip_weight / trip_capacity (7, inside `capacity.release`).
import type { Actor, BookingResponse, PendingSync } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { NetworkCapacity, NetworkTrips } from '../../../network/contracts/index.js';
import { ShipmentCommands } from '../../../shipments/contracts/index.js';
import { ReliabilityMarks } from '../../reputation/application/reliability-marks.js';
import { awaitingPaymentCancelOf } from '../domain/booking-rules.js';
import type { BookingRow } from '../infrastructure/booking.sql.js';
import { bookingFacts, BookingRecords } from './booking-records.js';
import { BookingViews, viewerRoleOf } from './booking-views.js';
import { PendingReports } from './pending-reports.js';

@Injectable()
export class BookingCancellation {
  constructor(
    private readonly db: Db,
    private readonly records: BookingRecords,
    private readonly views: BookingViews,
    private readonly trips: NetworkTrips,
    private readonly capacity: NetworkCapacity,
    private readonly shipments: ShipmentCommands,
    private readonly marks: ReliabilityMarks,
    private readonly pending: PendingReports,
  ) {}

  /** `POST /bookings/{id}/cancel` (§7, §13.1). Not a party → `NOT_FOUND`. */
  async cancel(userId: string, bookingId: string): Promise<BookingResponse | PendingSync> {
    const row = await this.db.tx(async (): Promise<BookingRow | PendingSync> => {
      const unlocked = await this.records.row(bookingId);
      const role = viewerRoleOf(unlocked, userId);
      if (role === null) throw new DomainError('NOT_FOUND');
      await this.db.lockSet([
        { table: 'shp_shipment', keys: [unlocked.shipment_id] },
        { table: 'bkg_booking', keys: [unlocked.id] },
      ]);
      const booking = await this.records.row(bookingId);
      if (booking.status === 'CONFIRMED')
        return this.pending.cancelConfirmed(booking, role, userId);
      const step = awaitingPaymentCancelOf(booking.status, role);
      if (step === null) {
        throw new DomainError('CANCEL_NOT_ALLOWED', { currentStatus: booking.status });
      }
      const by: Actor = { type: 'USER', id: userId };
      await this.records.transition(booking, step.to, `CANCELLED:${step.reason}`, by, step.reason);
      await this.records.emit('marketplace.booking.cancelled', booking.id, {
        ...bookingFacts(booking, step.to),
        fromStatus: booking.status,
        cancelReason: step.reason,
      });
      if (step.mark !== null) await this.marks.record(booking.traveler_id, booking.id, step.mark);

      const parcel = await this.shipments.getFacts(booking.shipment_id);
      if (parcel.sizeClass === null || parcel.weightG === null) {
        throw new Error(`shipment ${parcel.id} has no size class or weight`);
      }
      await this.trips.lockForShare(booking.trip_id);
      await this.capacity.release(booking.trip_id, parcel.sizeClass, parcel.weightG);
      await this.shipments.unlock(booking.shipment_id, 'BOOKING_CANCELLED', by);
      return this.records.row(booking.id);
    });
    if (row.status === 'PENDING_SYNC') return row;
    return this.views.view(row, userId);
  }
}

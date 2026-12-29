// Trip and parcel changes (marketplace spec §9; TRIP-003, TRIP-004, SHIP-004, SHIP-006; arch §7.2; Plan P4-11). The
// owner's routes `PATCH /trips/{id}`, `POST /trips/{id}/cancel`, `POST /shipments/{id}/withdraw` and
// `POST /shipments/{id}/cancel` run here (OP-27): each is one transaction that cancels the REQUESTED/OFFERED bookings
// of the trip or parcel (CANCELLED_BY_SYSTEM, `marketplace.booking.cancelled` each, comms notifies the counterpart)
// and calls the network / shipments command inside it. ACCEPTED_AWAITING_PAYMENT and CONFIRMED bookings are not
// touched before P7-02 (OP-15): a trip edit reports them as `hasLiveBooking` (network → `TRIP_LOCKED`), a trip cancel
// refuses with `CANCEL_NOT_ALLOWED`, and a parcel with one is LOCKED (shipments → `STATE_CONFLICT` /
// `CANCEL_NOT_ALLOWED`). Parcel expiry is the P4-05 sweeper (§10.2); trip withdraw is the P4-07 cascade (§12).
// Lock order (arch §7.2): user FOR SHARE (1) → shipments of the pending bookings (3) → those bookings (4) → trip (6);
// parcel: shipment (3) → its pending bookings (4). The pending ids are read unlocked first and read again under the
// trip / shipment lock: a request needs the trip FOR SHARE and the shipment lock, so none can be added after it, and
// one committed between the two reads is cancelled by the same conditional update.
import {
  type Actor,
  type BookingCancelReason,
  type TripCancelReason,
  type TripResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { NetworkTrips, type TripPatch } from '../../../network/contracts/index.js';
import { ShipmentCommands } from '../../../shipments/contracts/index.js';
import {
  type BookingRow,
  liveIdsOfTrip,
  pendingIdsOfShipment,
  pendingOfTrip,
} from '../infrastructure/booking.sql.js';
import { bookingFacts, BookingRecords } from './booking-records.js';

const isPending = (status: BookingRow['status']): boolean =>
  status === 'REQUESTED' || status === 'OFFERED';

@Injectable()
export class TripParcelChanges {
  constructor(
    private readonly db: Db,
    private readonly trips: NetworkTrips,
    private readonly shipments: ShipmentCommands,
    private readonly records: BookingRecords,
  ) {}

  // --- trips (§9.1, §9.2) ----------------------------------------------------------------------------------------

  /**
   * `PATCH /trips/{id}` (§9.1): autosave of a draft or edit of a submitted trip. The route distance is planned
   * outside the transaction; `hasLiveBooking` = an AAP, CONFIRMED or IN_FULFILMENT booking of the trip (TRIP-003);
   * a material edit (stops, times, seat or ticket fields) → the trip's REQUESTED/OFFERED bookings CANCELLED_BY_SYSTEM
   * (`TRIP_CHANGED`, PD-16). Another user's trip → `NOT_FOUND`.
   */
  async editTrip(userId: string, tripId: string, patch: TripPatch): Promise<TripResponse> {
    await this.ownTrip(userId, tripId);
    const plan = await this.db.detached(() => this.trips.prepareEdit(tripId, patch));
    const actor = userActor(userId);
    await this.db.tx(async () => {
      await this.lockTrip(userId, tripId);
      const hasLiveBooking = (await this.db.query(liveIdsOfTrip, tripId)).length > 0;
      const { material } = await this.trips.edit(tripId, patch, { actor, hasLiveBooking, plan });
      if (material) await this.cancelPendingOfTrip(tripId, 'TRIP_CHANGED', actor);
    });
    return this.trips.ownerView(userId, tripId);
  }

  /**
   * `POST /trips/{id}/cancel` (§9.2): an AAP, CONFIRMED or IN_FULFILMENT booking of the trip → `CANCEL_NOT_ALLOWED`
   * with `reason: 'live_booking'` until P7-02 (OP-15); else the REQUESTED/OFFERED bookings CANCELLED_BY_SYSTEM
   * (`TRIP_CANCELLED`, TRIP-004 step 2), then `trips.cancel`. No account guard (a restricted traveler may cancel).
   */
  async cancelTrip(
    userId: string,
    tripId: string,
    reason: TripCancelReason,
    note: string | undefined,
  ): Promise<{ status: 'CANCELLED' }> {
    await this.ownTrip(userId, tripId);
    const actor = userActor(userId);
    await this.db.tx(async () => {
      await this.lockTrip(userId, tripId);
      if ((await this.db.query(liveIdsOfTrip, tripId)).length > 0) {
        throw new DomainError('CANCEL_NOT_ALLOWED', { reason: 'live_booking' });
      }
      await this.cancelPendingOfTrip(tripId, 'TRIP_CANCELLED', actor);
      await this.trips.cancel(tripId, reason, actor, note);
    });
    return { status: 'CANCELLED' };
  }

  // --- parcels (§9.3) --------------------------------------------------------------------------------------------

  /** `POST /shipments/{id}/withdraw` (§9.3, SHIP-004): OPEN → DRAFT; pending bookings → `PARCEL_WITHDRAWN`. */
  async withdrawParcel(userId: string, shipmentId: string): Promise<{ status: 'DRAFT' }> {
    const actor = userActor(userId);
    await this.db.tx(async () => {
      await this.lockParcel(userId, shipmentId);
      await this.cancelPendingOfParcel(shipmentId, 'PARCEL_WITHDRAWN', actor);
      await this.shipments.withdraw(shipmentId, actor);
    });
    return { status: 'DRAFT' };
  }

  /** `POST /shipments/{id}/cancel` (§9.3, SHIP-006): DRAFT/OPEN → CANCELLED; pending bookings → `PARCEL_CANCELLED`. */
  async cancelParcel(userId: string, shipmentId: string): Promise<{ status: 'CANCELLED' }> {
    const actor = userActor(userId);
    await this.db.tx(async () => {
      await this.lockParcel(userId, shipmentId);
      await this.cancelPendingOfParcel(shipmentId, 'PARCEL_CANCELLED', actor);
      await this.shipments.cancel(shipmentId, actor);
    });
    return { status: 'CANCELLED' };
  }

  // --- helpers -----------------------------------------------------------------------------------------------------

  /** Another user's or an unknown trip → `NOT_FOUND` (no existence leak). */
  private async ownTrip(userId: string, tripId: string): Promise<void> {
    const trip = await this.trips.getFacts(tripId);
    if (trip.travelerId !== userId) throw new DomainError('NOT_FOUND');
  }

  /** User FOR SHARE (1) → parcels (3) and REQUESTED/OFFERED bookings (4) of the trip → trip FOR UPDATE (6). */
  private async lockTrip(userId: string, tripId: string): Promise<void> {
    const pending = await this.db.query(pendingOfTrip, tripId);
    await this.db.lockSet([
      { table: 'idn_user', keys: [userId], mode: 'share' },
      { table: 'shp_shipment', keys: [...new Set(pending.map((p) => p.shipment_id))] },
      { table: 'bkg_booking', keys: pending.map((p) => p.id) },
    ]);
    await this.trips.lockForUpdate(tripId);
  }

  /** Shipment FOR UPDATE (3) after the owner check (another user's parcel → `NOT_FOUND`), then its pending bookings (4). */
  private async lockParcel(userId: string, shipmentId: string): Promise<void> {
    const unlocked = await this.shipments.getFacts(shipmentId);
    if (unlocked.senderId !== userId) throw new DomainError('NOT_FOUND');
    await this.db.lockSet([{ table: 'shp_shipment', keys: [shipmentId] }]);
    const pending = (await this.db.query(pendingIdsOfShipment, shipmentId)).map((r) => r.id);
    await this.db.lockSet([{ table: 'bkg_booking', keys: pending }]);
  }

  private async cancelPendingOfTrip(
    tripId: string,
    reason: BookingCancelReason,
    actor: Actor,
  ): Promise<void> {
    for (const { id } of await this.db.query(pendingOfTrip, tripId)) {
      await this.cancelIfPending(id, reason, actor);
    }
  }

  private async cancelPendingOfParcel(
    shipmentId: string,
    reason: BookingCancelReason,
    actor: Actor,
  ): Promise<void> {
    for (const { id } of await this.db.query(pendingIdsOfShipment, shipmentId)) {
      await this.cancelIfPending(id, reason, actor);
    }
  }

  /** REQUESTED/OFFERED → CANCELLED_BY_SYSTEM (`CANCELLED:<reason>`) with `marketplace.booking.cancelled`. */
  private async cancelIfPending(
    bookingId: string,
    reason: BookingCancelReason,
    actor: Actor,
  ): Promise<void> {
    const booking = await this.records.row(bookingId);
    if (!isPending(booking.status)) return;
    await this.records.transition(
      booking,
      'CANCELLED_BY_SYSTEM',
      `CANCELLED:${reason}`,
      actor,
      reason,
    );
    await this.records.emit('marketplace.booking.cancelled', booking.id, {
      ...bookingFacts(booking, 'CANCELLED_BY_SYSTEM'),
      fromStatus: booking.status,
      cancelReason: reason,
    });
  }
}

function userActor(userId: string): Actor {
  return { type: 'USER', id: userId };
}

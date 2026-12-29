// Contracts `custody` offers to other modules (architecture §6.2; marketplace spec §18.3, OP-11). Before P6 the custody
// module is only this skeleton, created by P4-04 the way P3 created the money skeleton (shipments OP-16): the
// delivery creation that a cash accept calls and the trip-completion read that `sweep-trip-progress` (P4-05) calls.
// P6-02 replaces the implementations (delivery, handover codes, recipient link); the contract does not change. No
// `cur_*` tables exist before P6-01.
import type { PaymentMethod } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';

/** What `createDelivery` needs from a CONFIRMED booking (ids and non-personal facts). */
export interface DeliveryRequest {
  readonly bookingId: string;
  readonly shipmentId: string;
  readonly tripId: string;
  readonly senderId: string;
  readonly travelerId: string;
  readonly paymentMethod: PaymentMethod;
}

/** `custody.deliveries.*` (marketplace spec §18.3). */
@Injectable()
export class CustodyDeliveries {
  /**
   * `custody.createDelivery(booking)`: the delivery record, handover codes and recipient link of a booking that has just
   * become CONFIRMED, on the caller's transaction (arch §7.3, cash accept; P5 capture). Stub until P6-02: a no-op, so
   * the booking's `delivery_id` stays NULL (P4-era CONFIRMED bookings get their delivery in a one-off, marketplace
   * OP-33).
   */
  readonly createDelivery: (booking: DeliveryRequest) => Promise<void> = () => Promise.resolve();

  /**
   * `custody.tripDeliveriesTerminal(tripId, liveBookingIds)`: true when every delivery of the trip's live bookings
   * (AAP, CONFIRMED, IN_FULFILMENT) has ended, so the trip may complete (marketplace spec §10.3). Stub until P6-02:
   * no deliveries exist, so true only when the trip has no live booking.
   */
  readonly tripDeliveriesTerminal: (
    tripId: string,
    liveBookingIds: readonly string[],
  ) => Promise<boolean> = (_tripId, liveBookingIds) => Promise.resolve(liveBookingIds.length === 0);
}

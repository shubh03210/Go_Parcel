// Contracts `custody` offers to other modules (custody spec §19.1; architecture §6.2). The only file of this module
// another module may import. Commands join the caller's transaction (`db.tx` joins). P4-04 created the skeleton with
// stubs; P6-02 completes `createDelivery` and `tripDeliveriesTerminal` (custody spec §4.1, §4.6, §19.3) and adds the
// reads `byBooking` / `get` and the recipient-link read for comms (§4.5).
import type { PaymentMethod } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Deliveries, type DeliveryView } from '../application/deliveries.js';

export type { DeliveryView } from '../application/deliveries.js';

/** What `createDelivery` needs from a CONFIRMED booking (ids and non-personal facts; custody spec §4.1, OP-1). */
export interface DeliveryRequest {
  readonly bookingId: string;
  readonly shipmentId: string;
  readonly tripId: string;
  readonly senderId: string;
  readonly travelerId: string;
  readonly pickupStopId: string;
  readonly deliveryStopId: string;
  readonly paymentMethod: PaymentMethod;
}

/** `custody.deliveries.*` (custody spec §19.1; marketplace spec §18.3). */
@Injectable()
export class CustodyDeliveries {
  constructor(private readonly deliveries: Deliveries) {}

  /**
   * `custody.createDelivery(booking)` (custody spec §4.1): the delivery PENDING_PICKUP, the PICKUP and DELIVERY stage
   * rounds with their times, two codes per round and the recipient token, on the caller's transaction (cash accept,
   * capture, backfill; the caller holds shipment → booking → trip share). Idempotent per booking; returns the delivery
   * id, which the caller writes to `bkg_booking.delivery_id` in the same transaction.
   */
  createDelivery(booking: DeliveryRequest): Promise<{ deliveryId: string }> {
    return this.deliveries.create(booking);
  }

  /**
   * `custody.tripDeliveriesTerminal(tripId, liveBookingIds)` (custody spec §4.6, OP-26): true when every listed booking
   * (the trip's AAP, CONFIRMED and IN_FULFILMENT bookings) has a delivery in DELIVERED, RETURNED, LOST, ABANDONED or
   * CANCELLED; a booking without a delivery or with a live one → false. Read by `marketplace.sweep-trip-progress`.
   */
  tripDeliveriesTerminal(tripId: string, liveBookingIds: readonly string[]): Promise<boolean> {
    return this.deliveries.tripDeliveriesTerminal(tripId, liveBookingIds);
  }

  /** The delivery of a booking (status, parties, stops, stage rounds, flags), or null. */
  byBooking(bookingId: string): Promise<DeliveryView | null> {
    return this.deliveries.byBooking(bookingId);
  }

  /** One delivery, or null. */
  get(deliveryId: string): Promise<DeliveryView | null> {
    return this.deliveries.get(deliveryId);
  }
}

/** `custody.getRecipientLink` (custody spec §4.5, §19.1): read by comms when it sends a recipient message. */
@Injectable()
export class CustodyRecipient {
  constructor(private readonly deliveries: Deliveries) {}

  /**
   * The recipient token of the delivery, logged in `cur_sensitive_access` (`RECIPIENT_LINK_READ`, viewer SYSTEM,
   * `purpose`, e.g. `notification:<id>`) on the caller's transaction. Null for an unknown delivery or an expired link.
   * The token goes only into the message's URL button (`r/<token>`); never into logs, rows or events.
   */
  getRecipientLink(deliveryId: string, purpose: string): Promise<{ token: string } | null> {
    return this.deliveries.getRecipientLink(deliveryId, purpose);
  }
}

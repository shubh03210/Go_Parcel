// Marketplace sweepers (marketplace spec §10; arch §7.6; Plan P4-05). Each runs through the kernel `sweep` (leases in
// `plt_sweep_lease`), reads its due ids through the owning module's `listDue…`, and works one id per use-case
// transaction in the arch §7.2 lock order, re-checking the state first: an id that is no longer due is left alone.
// Registered in the worker process only (MarketplaceModule `worker`). Messages for the events are P4-06 (spec §16).
import { type Actor, SYSTEM_ACTOR_ID } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import type { SweeperSpec } from '../../../../platform/sweep/index.js';
import { CustodyDeliveries } from '../../../custody/contracts/index.js';
import { NetworkTrips } from '../../../network/contracts/index.js';
import { ShipmentCommands } from '../../../shipments/contracts/index.js';
import {
  dueRequestIds,
  liveIdsOfTrip,
  pendingIdsOfShipment,
} from '../infrastructure/booking.sql.js';
import { bookingFacts, BookingRecords } from './booking-records.js';

const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };

const isPending = (status: string): boolean => status === 'REQUESTED' || status === 'OFFERED';

/**
 * `marketplace.sweep-requests` (§10.1, every minute; BOOK-004): a REQUESTED/OFFERED booking past `request_expires_at`
 * → EXPIRED (state event `EXPIRED`), outbox `marketplace.booking.expired` (OP-23). Locks shipment → booking.
 */
@Injectable()
export class RequestExpirySweeper implements SweeperSpec {
  readonly name = 'marketplace.sweep-requests';
  readonly cron = '* * * * *';

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly records: BookingRecords,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    return (await this.db.query(dueRequestIds, now, limit)).map((r) => r.id);
  }

  async work(id: string): Promise<void> {
    await this.db.tx(async () => {
      const unlocked = await this.records.row(id);
      await this.db.lockSet([
        { table: 'shp_shipment', keys: [unlocked.shipment_id] },
        { table: 'bkg_booking', keys: [id] },
      ]);
      const booking = await this.records.row(id);
      const now = this.clock.now();
      if (
        !isPending(booking.status) ||
        booking.request_expires_at === null ||
        booking.request_expires_at.getTime() > now.getTime()
      ) {
        return; // answered, withdrawn or cancelled meanwhile
      }
      await this.records.transition(booking, 'EXPIRED', 'EXPIRED', SYSTEM);
      await this.records.emit(
        'marketplace.booking.expired',
        booking.id,
        bookingFacts(booking, 'EXPIRED'),
      );
    });
  }
}

/**
 * `marketplace.sweep-shipment-expiry` (§10.2, every 5 min; SHIP-005): an OPEN parcel past `expires_at` — its
 * REQUESTED/OFFERED bookings → CANCELLED_BY_SYSTEM (`PARCEL_EXPIRED`, `marketplace.booking.cancelled` each), then
 * `shipments.expire` → EXPIRED and `marketplace.shipment.expired` (OP-23). Locks shipment → bookings (ascending id).
 */
@Injectable()
export class ShipmentExpirySweeper implements SweeperSpec {
  readonly name = 'marketplace.sweep-shipment-expiry';
  readonly cron = '*/5 * * * *';

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly shipments: ShipmentCommands,
    private readonly records: BookingRecords,
  ) {}

  listDue(now: Date, limit: number): Promise<readonly string[]> {
    return this.shipments.listDueExpire(now, limit);
  }

  async work(id: string): Promise<void> {
    await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'shp_shipment', keys: [id] }]);
      const parcel = await this.shipments.getFacts(id);
      const now = this.clock.now();
      if (
        parcel.status !== 'OPEN' ||
        parcel.expiresAt === null ||
        parcel.expiresAt.getTime() > now.getTime()
      ) {
        return; // locked by an accept, withdrawn, cancelled or republished meanwhile
      }
      const pending = (await this.db.query(pendingIdsOfShipment, id)).map((r) => r.id);
      if (pending.length > 0) await this.db.lockSet([{ table: 'bkg_booking', keys: pending }]);
      for (const bookingId of pending) {
        const booking = await this.records.row(bookingId);
        if (!isPending(booking.status)) continue;
        await this.records.transition(
          booking,
          'CANCELLED_BY_SYSTEM',
          'CANCELLED:PARCEL_EXPIRED',
          SYSTEM,
          'PARCEL_EXPIRED',
        );
        await this.records.emit('marketplace.booking.cancelled', booking.id, {
          ...bookingFacts(booking, 'CANCELLED_BY_SYSTEM'),
          fromStatus: booking.status,
          cancelReason: 'PARCEL_EXPIRED',
        });
      }
      await this.shipments.expire(id, SYSTEM);
      await this.outbox.emit({
        name: 'marketplace.shipment.expired',
        aggregateType: 'shp_shipment',
        aggregateId: id,
        payload: { shipmentId: id, senderId: parcel.senderId },
      });
    });
  }
}

/**
 * `marketplace.sweep-trip-progress` (§10.3, every 5 min; TRIP-006, BR-11, network OP-9). Due: trips past their first
 * departure (PENDING_VERIFICATION, PUBLISHED, WITHDRAWN; `trips.listDueExpire`) and IN_PROGRESS trips past their last
 * arrival (`trips.listDueComplete`, OP-7). Locks the trip only (bookings read unlocked, §10.3):
 * - PENDING_VERIFICATION → EXPIRED (OP-9);
 * - PUBLISHED/WITHDRAWN with a live booking (AAP, CONFIRMED, IN_FULFILMENT; OP-25) → IN_PROGRESS, else → EXPIRED;
 * - IN_PROGRESS → COMPLETED only when `custody.tripDeliveriesTerminal` says so (custody spec §4.6, P6-02: every live
 *   booking has a terminal delivery); otherwise it stays and is re-checked every run (never completed by the timer).
 */
@Injectable()
export class TripProgressSweeper implements SweeperSpec {
  readonly name = 'marketplace.sweep-trip-progress';
  readonly cron = '*/5 * * * *';

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly trips: NetworkTrips,
    private readonly custody: CustodyDeliveries,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    const departed = await this.trips.listDueExpire(now, limit);
    const arrived = await this.trips.listDueComplete(now, limit);
    return [...new Set([...departed, ...arrived])];
  }

  async work(id: string): Promise<void> {
    await this.db.tx(async () => {
      await this.trips.lockForUpdate(id);
      const trip = await this.trips.getFacts(id);
      const now = this.clock.now().getTime();
      const departed = trip.firstDepartureAt !== null && trip.firstDepartureAt.getTime() <= now;
      const arrived = trip.lastArrivalAt !== null && trip.lastArrivalAt.getTime() <= now;
      switch (trip.status) {
        case 'PENDING_VERIFICATION':
          if (departed) await this.trips.expire(id, SYSTEM);
          return;
        case 'PUBLISHED':
        case 'WITHDRAWN':
          if (!departed) return;
          if ((await this.liveBookingIds(id)).length > 0) await this.trips.start(id, SYSTEM);
          else await this.trips.expire(id, SYSTEM);
          return;
        case 'IN_PROGRESS':
          if (
            arrived &&
            (await this.custody.tripDeliveriesTerminal(id, await this.liveBookingIds(id)))
          ) {
            await this.trips.complete(id, SYSTEM);
          }
          return;
        default:
          return; // cancelled, completed or expired meanwhile
      }
    });
  }

  private async liveBookingIds(tripId: string): Promise<string[]> {
    return (await this.db.query(liveIdsOfTrip, tripId)).map((r) => r.id);
  }
}

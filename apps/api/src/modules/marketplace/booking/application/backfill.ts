// `marketplace.backfill-deliveries` (custody spec §4.7, OP-25; marketplace OP-33, money OP-30; P6-02): a one-off run
// after the P6-02 migration in each environment. Bookings CONFIRMED in P4/P5 while `custody.createDelivery` was a
// no-op have no delivery. Each gets one, in its own transaction in the accept's order (shipment → booking → trip
// share → delivery inserts), unless its pickup stop's departure has passed: those are only listed for ops (alpha data).
// It emits no `marketplace.booking.confirmed`; the script (`src/backfill-deliveries.ts`) asks comms to send the
// recipient links of the deliveries created (`comms.sendRecipientLink`, OP-24).
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { NetworkTrips } from '../../../network/contracts/index.js';
import { confirmedWithoutDelivery } from '../infrastructure/booking.sql.js';
import { BookingRecords } from './booking-records.js';

/** More CONFIRMED bookings than alpha can hold; the run lists what it did not reach. */
const BACKFILL_MAX = 10_000;

export interface BackfillResult {
  readonly created: readonly { bookingId: string; shortCode: string; deliveryId: string }[];
  /** Pickup departure already passed: no delivery; ops resolves these bookings (alpha data only). */
  readonly departed: readonly { bookingId: string; shortCode: string }[];
  /** No longer CONFIRMED when its turn came (changed by another flow meanwhile). */
  readonly skipped: readonly { bookingId: string; shortCode: string }[];
}

@Injectable()
export class DeliveryBackfill {
  private readonly logger = new Logger('Marketplace');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly trips: NetworkTrips,
    private readonly records: BookingRecords,
  ) {}

  async run(): Promise<BackfillResult> {
    const ids = (await this.db.query(confirmedWithoutDelivery, BACKFILL_MAX)).map((r) => r.id);
    const created: { bookingId: string; shortCode: string; deliveryId: string }[] = [];
    const departed: { bookingId: string; shortCode: string }[] = [];
    const skipped: { bookingId: string; shortCode: string }[] = [];
    for (const id of ids) {
      const outcome = await this.db.tx(async () => {
        const unlocked = await this.records.row(id);
        await this.db.lockSet([
          { table: 'shp_shipment', keys: [unlocked.shipment_id] },
          { table: 'bkg_booking', keys: [id] },
          { table: 'rte_trip', keys: [unlocked.trip_id], mode: 'share' },
        ]);
        const row = await this.records.row(id);
        const ref = { bookingId: row.id, shortCode: row.short_code };
        if (row.status !== 'CONFIRMED') return { kind: 'skipped' as const, ref };
        const facts = await this.trips.getFacts(row.trip_id);
        const pickup = facts.stops.find(
          (s) => s.id.toLowerCase() === row.pickup_stop_id.toLowerCase(),
        );
        const departure =
          pickup?.estDeparture ?? pickup?.schedDeparture ?? pickup?.schedArrival ?? null;
        if (departure === null || departure.getTime() <= this.clock.now().getTime()) {
          return { kind: 'departed' as const, ref };
        }
        return {
          kind: 'created' as const,
          ref,
          deliveryId: await this.records.createDelivery(row),
        };
      });
      if (outcome.kind === 'created')
        created.push({ ...outcome.ref, deliveryId: outcome.deliveryId });
      else if (outcome.kind === 'departed') departed.push(outcome.ref);
      else skipped.push(outcome.ref);
    }
    this.logger.log({
      msg: 'delivery backfill finished',
      created: created.length,
      departed: departed.length,
      skipped: skipped.length,
    });
    return { created, departed, skipped };
  }
}

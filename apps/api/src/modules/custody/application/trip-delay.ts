// `custody.on-trip-delay` (custody spec §4.2 "Updates", OP-27; P6-02): a reported delay moves the sync deadline of every
// unverified stage round and the expected arrival of every live delivery of the trip. `window_starts_at` and
// `seat_reveal_at` never move; `overdue_alerted_at` stays as it is. Network has written the new estimates before the
// event, so the handler re-reads the trip facts and recomputes (idempotent: a redelivery changes nothing).
import type { EventPayload, HandoverStage } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Db } from '../../../platform/db/index.js';
import { OnEvent } from '../../../platform/outbox/index.js';
import { NetworkTrips } from '../../network/contracts/index.js';
import { expectedArrivalAt, syncDueAt } from '../domain/stage-times.js';
import {
  type DeliveryRow,
  liveDeliveriesOfTrip,
  stagesOfDelivery,
  updateExpectedArrival,
  updateSyncDue,
} from '../infrastructure/delivery.sql.js';

@Injectable()
export class TripDelayHandler {
  private readonly logger = new Logger('Custody');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly trips: NetworkTrips,
  ) {}

  /**
   * One transaction per delivery (spec §4.2): each runs detached from the handler transaction and locks its delivery
   * (rank 8) before its stage rounds (rank 9, arch §7.2). A redelivery recomputes the same values, so a retry after a
   * partial run is safe.
   */
  @OnEvent('network.trip.delay_reported', { handler: 'custody.on-trip-delay' })
  async onTripDelay(payload: EventPayload<'network.trip.delay_reported'>): Promise<void> {
    const deliveries = await this.db.query(liveDeliveriesOfTrip, payload.tripId);
    if (deliveries.length === 0) return;
    const facts = await this.trips.getFacts(payload.tripId);
    const syncMinutes = await this.config.get('CFG-HANDOVER-SYNC-MINUTES');
    let moved = 0;
    for (const d of deliveries) {
      moved += await this.db.detached(() =>
        this.db.tx(async () => {
          const stages = await this.stagesOf(d);
          await this.db.lockSet([
            { table: 'cur_delivery', keys: [d.id] },
            { table: 'cur_handover_stage', keys: stages.map((s) => s.id) },
          ]);
          const now = this.clock.now();
          let changed = await this.db.execute(
            updateExpectedArrival,
            d.id,
            expectedArrivalAt(facts.stops, d.delivery_stop_id),
            now,
          );
          for (const s of stages) {
            changed += await this.db.execute(
              updateSyncDue,
              s.id,
              syncDueAt(facts.stops, s.stopId, syncMinutes),
              now,
            );
          }
          return changed;
        }),
      );
    }
    this.logger.log({
      msg: 'delay applied to deliveries',
      tripId: payload.tripId,
      deliveries: deliveries.length,
      changedRows: moved,
    });
  }

  /** Unverified PICKUP and DELIVERY rounds with their stop (a RETURN round's stop is set by P7-03). */
  private async stagesOf(d: DeliveryRow): Promise<{ id: string; stopId: string }[]> {
    const stopOf: Partial<Record<HandoverStage, string>> = {
      PICKUP: d.pickup_stop_id,
      DELIVERY: d.delivery_stop_id,
    };
    const rows = await this.db.query(stagesOfDelivery, d.id);
    return rows.flatMap((s) => {
      const stopId = stopOf[s.stage];
      return s.verified_at === null && stopId !== undefined ? [{ id: s.id, stopId }] : [];
    });
  }
}

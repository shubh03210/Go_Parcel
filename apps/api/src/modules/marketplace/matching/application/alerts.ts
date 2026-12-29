// Match alerts both ways with the daily cap (marketplace spec §11; MATCH-005, PD-23; arch §8.3, §11.4; P4-06):
//   `marketplace.alert-senders-on-published` / `-on-capacity` — a trip became matchable or offers more capacity: the
//     senders of the OPEN parcels it matches (the reverse query, §4.1 from the trip's side), direction `TO_SENDER`;
//   `marketplace.alert-travelers` — a parcel was published: the travelers of the PUBLISHED trips matching it,
//     direction `TO_TRAVELER`.
// Each runs in the kernel handler transaction. Per user (in user-id order, so two handlers never wait on each other
// in opposite orders) it takes an advisory lock, counts the user's alerts of the IST day against
// `CFG-MATCH-ALERT-MAX-PER-DAY`, and logs each pair at most once ever (`ON CONFLICT DO NOTHING`); a logged pair emits
// `marketplace.match_alert.created`, which comms sends (§16). Switches that hide legs hide their alerts (§4.3); a
// restored trip alerts only pairs not alerted before (the unique key). Nothing about a recipient is in the event.
import type { AlertDirection, EventPayload } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { type EventMeta, OnEvent, Outbox } from '../../../../platform/outbox/index.js';
import { alertsSentToday, insertAlert, lockAlertUser } from '../infrastructure/alerts.sql.js';
import { MatchFinder } from './matching.js';

/** One (parcel, trip) pair to alert one user about. */
export interface AlertPair {
  readonly userId: string;
  readonly shipmentId: string;
  readonly tripId: string;
  readonly direction: AlertDirection;
}

/** `marketplace.alert_total{direction,outcome}` outcomes (§19). */
type AlertOutcome = 'SENT' | 'CAPPED' | 'DUPLICATE';

@Injectable()
export class MatchAlerts {
  private readonly logger = new Logger('MatchAlerts');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly finder: MatchFinder,
  ) {}

  @OnEvent('network.trip.published', { handler: 'marketplace.alert-senders-on-published' })
  onTripPublished(payload: EventPayload<'network.trip.published'>, meta: EventMeta): Promise<void> {
    return this.alertSenders(payload.tripId, meta);
  }

  @OnEvent('network.trip.capacity_increased', { handler: 'marketplace.alert-senders-on-capacity' })
  onCapacityIncreased(
    payload: EventPayload<'network.trip.capacity_increased'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.alertSenders(payload.tripId, meta);
  }

  @OnEvent('shipments.shipment.published', { handler: 'marketplace.alert-travelers' })
  async onShipmentPublished(
    payload: EventPayload<'shipments.shipment.published'>,
    meta: EventMeta,
  ): Promise<void> {
    const trips = await this.finder.alertPairsForShipment(payload.shipmentId);
    await this.send(
      trips.map((t) => ({
        userId: t.travelerId,
        shipmentId: payload.shipmentId,
        tripId: t.tripId,
        direction: 'TO_TRAVELER' as const,
      })),
      meta,
    );
  }

  private async alertSenders(tripId: string, meta: EventMeta): Promise<void> {
    const parcels = await this.finder.alertPairsForTrip(tripId);
    await this.send(
      parcels.map((p) => ({
        userId: p.senderId,
        shipmentId: p.shipmentId,
        tripId,
        direction: 'TO_SENDER' as const,
      })),
      meta,
    );
  }

  /** §11 steps 1–4 for the pairs of one event, in the caller's transaction. */
  async send(pairs: readonly AlertPair[], meta: Pick<EventMeta, 'eventId'>): Promise<void> {
    if (pairs.length === 0) return;
    const max = await this.config.get('CFG-MATCH-ALERT-MAX-PER-DAY');
    const byUser = new Map<string, AlertPair[]>();
    for (const pair of pairs) {
      const key = pair.userId.toLowerCase();
      byUser.set(key, [...(byUser.get(key) ?? []), pair]);
    }
    const now = this.clock.now();
    for (const userId of [...byUser.keys()].sort()) {
      await this.db.execute(lockAlertUser, userId);
      const [row] = await this.db.query(alertsSentToday, userId, now);
      let sent = row?.sent ?? 0;
      for (const pair of byUser.get(userId) ?? []) {
        if (sent >= max) {
          this.count(pair.direction, 'CAPPED');
          continue;
        }
        const id = uuidv7({ msecs: now.getTime() });
        const [inserted] = await this.db.query(
          insertAlert,
          id,
          now,
          pair.userId,
          pair.shipmentId,
          pair.tripId,
          pair.direction,
        );
        if (inserted === undefined) {
          this.count(pair.direction, 'DUPLICATE');
          continue;
        }
        sent++;
        await this.outbox.emit({
          name: 'marketplace.match_alert.created',
          aggregateType: 'mtc_alert_log',
          aggregateId: inserted.id,
          payload: {
            alertId: inserted.id,
            userId: pair.userId,
            shipmentId: pair.shipmentId,
            tripId: pair.tripId,
            direction: pair.direction,
          },
        });
        this.count(pair.direction, 'SENT');
      }
    }
    this.logger.debug({ msg: 'match alerts handled', eventId: meta.eventId, pairs: pairs.length });
  }

  private count(direction: AlertDirection, outcome: AlertOutcome): void {
    this.metrics.emit('marketplace.alert_total', 1, 'Count', { direction, outcome });
  }
}

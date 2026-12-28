// Review-item subscribers (backoffice spec §4; architecture §6.3: a higher module learns of a lower one only through
// its events). One kernel handler per `REVIEW_ITEM_SOURCES` row; each runs once per event (`plt_processed_event`)
// in the handler's transaction and inserts with `ON CONFLICT DO NOTHING` (replay-safe on `source_event_id`, and one
// open route item per trip, §4.2). P3: `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK`.
import type { EventPayload } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { type EventMeta, OnEvent } from '../../../../platform/outbox/index.js';
import { NetworkTrips } from '../../../network/contracts/index.js';
import { ROUTE_DISTANCE_FALLBACK_SOURCE } from '../domain/review-item-sources.js';
import { ReviewItems } from './review-items.js';

@Injectable()
export class ReviewItemSubscriber {
  private readonly logger = new Logger('ReviewItems');

  constructor(
    private readonly items: ReviewItems,
    private readonly trips: NetworkTrips,
  ) {}

  /** §4.1: one OPEN item for the trip; `sla_due_at` from the trip's first departure (§5.1). */
  @OnEvent(ROUTE_DISTANCE_FALLBACK_SOURCE.event, {
    handler: ROUTE_DISTANCE_FALLBACK_SOURCE.handler,
  })
  async onDistanceFallback(
    payload: EventPayload<'network.trip.distance_fallback'>,
    meta: EventMeta,
  ): Promise<void> {
    const source = ROUTE_DISTANCE_FALLBACK_SOURCE;
    const { tripId } = source.keys(payload);
    const facts = tripId === null ? null : await this.trips.getFacts(tripId);
    const id = await this.items.open({
      type: source.type,
      tripId,
      sourceEventId: meta.eventId,
      firstDepartureAt: facts?.firstDepartureAt ?? null,
      cause: source.event,
    });
    if (id === null) {
      this.logger.debug(
        `no new ${source.type} item for event ${meta.eventId} (replay or already open)`,
      );
    }
  }
}

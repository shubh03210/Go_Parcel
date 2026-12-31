// Review-item subscribers (backoffice spec §4; architecture §6.3: a higher module learns of a lower one only through
// its events). One kernel handler per `REVIEW_ITEM_SOURCES` row; each runs once per event (`plt_processed_event`)
// in the handler's transaction and inserts with `ON CONFLICT DO NOTHING` (replay-safe on `source_event_id`, and one
// open route item per trip, §4.2). P3: `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK`. P4-08a:
// `marketplace.reliability.threshold_reached` → `RELIABILITY_REVIEW` (one open review per traveler; marketplace spec
// §8.3, OP-21). P5-08: `money.beneficiary.name_review_needed` → `BENEFICIARY_NAME_REVIEW` (one open review per person;
// money spec §12.1, OP-14).
import type { EventPayload } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { type EventMeta, OnEvent } from '../../../../platform/outbox/index.js';
import { NetworkTrips } from '../../../network/contracts/index.js';
import {
  BENEFICIARY_NAME_REVIEW_SOURCE,
  RELIABILITY_REVIEW_SOURCE,
  ROUTE_DISTANCE_FALLBACK_SOURCE,
} from '../domain/review-item-sources.js';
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
    const { tripId, userId } = source.keys(payload);
    const facts = tripId === null ? null : await this.trips.getFacts(tripId);
    const id = await this.items.open({
      type: source.type,
      tripId,
      userId,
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

  /**
   * Marketplace spec §8.3 (OP-21): one OPEN `RELIABILITY_REVIEW` item for the traveler, `sla_due_at = created_at +
   * REVIEW_ITEM_SLA.RELIABILITY_REVIEW` (24 h [PROPOSED]); a second threshold event while one is open opens nothing.
   */
  @OnEvent(RELIABILITY_REVIEW_SOURCE.event, { handler: RELIABILITY_REVIEW_SOURCE.handler })
  async onReliabilityThreshold(
    payload: EventPayload<'marketplace.reliability.threshold_reached'>,
    meta: EventMeta,
  ): Promise<void> {
    const source = RELIABILITY_REVIEW_SOURCE;
    const { tripId, userId } = source.keys(payload);
    const id = await this.items.open({
      type: source.type,
      tripId,
      userId,
      sourceEventId: meta.eventId,
      firstDepartureAt: null,
      cause: source.event,
    });
    if (id === null) {
      this.logger.debug(
        `no new ${source.type} item for event ${meta.eventId} (replay or already open)`,
      );
    }
  }

  /**
   * Money spec §12.1 step 2 (OP-14): one OPEN `BENEFICIARY_NAME_REVIEW` item for the account holder, `sla_due_at =
   * created_at + REVIEW_ITEM_SLA.BENEFICIARY_NAME_REVIEW` (24 h [PROPOSED]); a second mismatch while one is open opens
   * nothing (the reviewer reads the person's pending account from money).
   */
  @OnEvent(BENEFICIARY_NAME_REVIEW_SOURCE.event, {
    handler: BENEFICIARY_NAME_REVIEW_SOURCE.handler,
  })
  async onBeneficiaryNameReview(
    payload: EventPayload<'money.beneficiary.name_review_needed'>,
    meta: EventMeta,
  ): Promise<void> {
    const source = BENEFICIARY_NAME_REVIEW_SOURCE;
    const { tripId, userId } = source.keys(payload);
    const id = await this.items.open({
      type: source.type,
      tripId,
      userId,
      sourceEventId: meta.eventId,
      firstDepartureAt: null,
      cause: source.event,
    });
    if (id === null) {
      this.logger.debug(
        `no new ${source.type} item for event ${meta.eventId} (replay or already open)`,
      );
    }
  }
}

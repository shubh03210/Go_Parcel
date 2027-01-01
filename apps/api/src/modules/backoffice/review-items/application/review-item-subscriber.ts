// Review-item subscribers (backoffice spec §4; architecture §6.3: a higher module learns of a lower one only through
// its events). One kernel handler per `REVIEW_ITEM_SOURCES` row; each runs once per event (`plt_processed_event`)
// in the handler's transaction and inserts with `ON CONFLICT DO NOTHING` (replay-safe on `source_event_id`, and one
// open route item per trip, §4.2). P3: `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK`. P4-08a:
// `marketplace.reliability.threshold_reached` → `RELIABILITY_REVIEW` (one open review per traveler; marketplace spec
// §8.3, OP-21). P5-08: `money.beneficiary.name_review_needed` → `BENEFICIARY_NAME_REVIEW` (one open review per person;
// money spec §12.1, OP-14). P6-05: the five custody facts (custody spec §8.6, OP-17) → one item per source event and
// at most one open item per `(type, delivery_id)`, with `delivery_id` and `booking_id` (and the trip for
// `DELIVERY_OVERDUE`).
import type { EventName, EventPayload } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { type EventMeta, OnEvent } from '../../../../platform/outbox/index.js';
import { Config } from '../../../../platform/config/index.js';
import { CustodyDeliveries } from '../../../custody/contracts/index.js';
import { NetworkTrips } from '../../../network/contracts/index.js';
import {
  BENEFICIARY_NAME_REVIEW_SOURCE,
  DELIVERY_OVERDUE_SOURCE,
  EARLY_DELIVERY_SOURCE,
  HANDOVER_SYNC_OVERDUE_SOURCE,
  PACKING_GAP_SOURCE,
  PHOTO_MISSING_SOURCE,
  RELIABILITY_REVIEW_SOURCE,
  ROUTE_DISTANCE_FALLBACK_SOURCE,
  type ReviewItemSource,
} from '../domain/review-item-sources.js';

const DAY_MS = 24 * 60 * 60 * 1000;
import { ReviewItems } from './review-items.js';

@Injectable()
export class ReviewItemSubscriber {
  private readonly logger = new Logger('ReviewItems');

  constructor(
    private readonly items: ReviewItems,
    private readonly trips: NetworkTrips,
    private readonly custody: CustodyDeliveries,
    private readonly config: Config,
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

  /** §8.6: `EARLY_DELIVERY`, due after `CFG-DISPUTE-SLA-DAYS` (arch §8.9); the hold is released only by the decision. */
  @OnEvent(EARLY_DELIVERY_SOURCE.event, { handler: EARLY_DELIVERY_SOURCE.handler })
  async onEarlyDelivery(
    payload: EventPayload<'custody.delivery.early_delivered'>,
    meta: EventMeta,
  ): Promise<void> {
    const days = await this.config.get('CFG-DISPUTE-SLA-DAYS');
    await this.openForDelivery(EARLY_DELIVERY_SOURCE, payload, meta, { slaMs: days * DAY_MS });
  }

  /** §8.6: `DELIVERY_OVERDUE` (HAND-013) with the delivery's trip. */
  @OnEvent(DELIVERY_OVERDUE_SOURCE.event, { handler: DELIVERY_OVERDUE_SOURCE.handler })
  async onDeliveryOverdue(
    payload: EventPayload<'custody.delivery.overdue'>,
    meta: EventMeta,
  ): Promise<void> {
    const delivery = await this.custody.get(payload.deliveryId);
    await this.openForDelivery(DELIVERY_OVERDUE_SOURCE, payload, meta, {
      tripId: delivery?.tripId ?? null,
    });
  }

  /** §8.6: `PHOTO_MISSING` (the event comes from `custody.sweep-photos`, P6-06). */
  @OnEvent(PHOTO_MISSING_SOURCE.event, { handler: PHOTO_MISSING_SOURCE.handler })
  async onPhotoMissing(
    payload: EventPayload<'custody.delivery.photo_missing'>,
    meta: EventMeta,
  ): Promise<void> {
    await this.openForDelivery(PHOTO_MISSING_SOURCE, payload, meta, {});
  }

  /** §8.6: `HANDOVER_SYNC_OVERDUE` for either cause (deadline passed, late offline verification). */
  @OnEvent(HANDOVER_SYNC_OVERDUE_SOURCE.event, { handler: HANDOVER_SYNC_OVERDUE_SOURCE.handler })
  async onSyncOverdue(
    payload: EventPayload<'custody.delivery.sync_overdue'>,
    meta: EventMeta,
  ): Promise<void> {
    await this.openForDelivery(HANDOVER_SYNC_OVERDUE_SOURCE, payload, meta, {});
  }

  /** §8.6: `PACKING_GAP` (arch §8.10 step 4). */
  @OnEvent(PACKING_GAP_SOURCE.event, { handler: PACKING_GAP_SOURCE.handler })
  async onPackingGap(
    payload: EventPayload<'custody.delivery.packing_gap'>,
    meta: EventMeta,
  ): Promise<void> {
    await this.openForDelivery(PACKING_GAP_SOURCE, payload, meta, {});
  }

  /** One OPEN item per source event; nothing when one of this type is already open for the delivery. */
  private async openForDelivery<N extends EventName>(
    source: ReviewItemSource<N>,
    payload: EventPayload<N>,
    meta: EventMeta,
    extra: { readonly tripId?: string | null; readonly slaMs?: number },
  ): Promise<void> {
    const keys = source.keys(payload);
    const id = await this.items.open({
      type: source.type,
      tripId: extra.tripId ?? keys.tripId,
      userId: keys.userId,
      deliveryId: keys.deliveryId ?? null,
      bookingId: keys.bookingId ?? null,
      sourceEventId: meta.eventId,
      firstDepartureAt: null,
      cause: source.event,
      ...(extra.slaMs === undefined ? {} : { slaMs: extra.slaMs }),
    });
    if (id === null) {
      this.logger.debug(
        `no new ${source.type} item for event ${meta.eventId} (replay or already open)`,
      );
    }
  }
}

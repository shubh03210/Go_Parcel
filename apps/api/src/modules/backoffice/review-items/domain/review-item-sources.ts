// Review-item sources and SLA (backoffice spec §4.1, §5.1; architecture §7.5 event → type mapping). Pure rules: the
// registry maps a published event to the item it opens; later phases add rows (P4-08a ✓, P6-05, P7-03) without
// changing the framework. Each row is one kernel handler, `backoffice.open-review-item-<type>` (the kernel's
// handler-name rule allows only lower case and hyphens after the module, platform spec §5.3).
import {
  type EventName,
  type EventPayload,
  REVIEW_ITEM_SLA,
  type ReviewItemType,
} from '@goparcel/contracts';

export interface ReviewItemSource<N extends EventName> {
  readonly event: N;
  readonly type: ReviewItemType;
  /** The kernel handler (and pg-boss queue) that opens the item. */
  readonly handler: string;
  /** The subject columns of the item, from the event's payload. */
  readonly keys: (payload: EventPayload<N>) => ReviewItemKeys;
}

/** The subject columns of a review item (schema §8.4): one of them names the subject of each type. */
export interface ReviewItemKeys {
  readonly tripId: string | null;
  readonly userId: string | null;
  /** The delivery and booking of a custody-raised item (P6-05, custody spec §8.6 "Keys"). */
  readonly deliveryId?: string;
  readonly bookingId?: string;
}

/** The keys of every custody-raised item: its delivery and booking, from the event (custody spec §8.6). */
const deliveryKeys = (payload: { deliveryId: string; bookingId: string }): ReviewItemKeys => ({
  tripId: null,
  userId: null,
  deliveryId: payload.deliveryId,
  bookingId: payload.bookingId,
});

/** `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK` with `trip_id = payload.tripId` (§4.1). */
export const ROUTE_DISTANCE_FALLBACK_SOURCE: ReviewItemSource<'network.trip.distance_fallback'> = {
  event: 'network.trip.distance_fallback',
  type: 'ROUTE_DISTANCE_FALLBACK',
  handler: 'backoffice.open-review-item-route-distance-fallback',
  keys: (payload) => ({ tripId: payload.tripId, userId: null }),
};

/**
 * `marketplace.reliability.threshold_reached` → `RELIABILITY_REVIEW` with `user_id = payload.travelerId`
 * (marketplace spec §8.3, OP-21; backoffice spec §4.1): one open review per traveler.
 */
export const RELIABILITY_REVIEW_SOURCE: ReviewItemSource<'marketplace.reliability.threshold_reached'> =
  {
    event: 'marketplace.reliability.threshold_reached',
    type: 'RELIABILITY_REVIEW',
    handler: 'backoffice.open-review-item-reliability-review',
    keys: (payload) => ({ tripId: null, userId: payload.travelerId }),
  };

/**
 * `money.beneficiary.name_review_needed` → `BENEFICIARY_NAME_REVIEW` with `user_id = payload.personId` (money spec
 * §12.1 step 2, OP-14; backoffice spec §4.1): one open name review per person; the decision is P9-07.
 */
export const BENEFICIARY_NAME_REVIEW_SOURCE: ReviewItemSource<'money.beneficiary.name_review_needed'> =
  {
    event: 'money.beneficiary.name_review_needed',
    type: 'BENEFICIARY_NAME_REVIEW',
    handler: 'backoffice.open-review-item-beneficiary-name-review',
    keys: (payload) => ({ tripId: null, userId: payload.personId }),
  };

// P6-05 (custody spec §8.6, OP-17; architecture §6.3 row 15): the five custody facts, one open item per `(type,
// delivery_id)`. `DELIVERY_OVERDUE` also names the trip (the subscriber reads it through `CustodyDeliveries.get`).

/** `custody.delivery.early_delivered` → `EARLY_DELIVERY` (arch §8.9; SLA `CFG-DISPUTE-SLA-DAYS`; decision P9-02). */
export const EARLY_DELIVERY_SOURCE: ReviewItemSource<'custody.delivery.early_delivered'> = {
  event: 'custody.delivery.early_delivered',
  type: 'EARLY_DELIVERY',
  handler: 'backoffice.open-review-item-early-delivery',
  keys: deliveryKeys,
};

/** `custody.delivery.overdue` → `DELIVERY_OVERDUE` (HAND-013; SLA 2 h [PROPOSED]). */
export const DELIVERY_OVERDUE_SOURCE: ReviewItemSource<'custody.delivery.overdue'> = {
  event: 'custody.delivery.overdue',
  type: 'DELIVERY_OVERDUE',
  handler: 'backoffice.open-review-item-delivery-overdue',
  keys: deliveryKeys,
};

/** `custody.delivery.photo_missing` → `PHOTO_MISSING` (HAND-004 AC 4; emitted from P6-06; SLA 24 h [PROPOSED]). */
export const PHOTO_MISSING_SOURCE: ReviewItemSource<'custody.delivery.photo_missing'> = {
  event: 'custody.delivery.photo_missing',
  type: 'PHOTO_MISSING',
  handler: 'backoffice.open-review-item-photo-missing',
  keys: deliveryKeys,
};

/** `custody.delivery.sync_overdue` (either cause) → `HANDOVER_SYNC_OVERDUE` (SLA 1 h [PROPOSED]). */
export const HANDOVER_SYNC_OVERDUE_SOURCE: ReviewItemSource<'custody.delivery.sync_overdue'> = {
  event: 'custody.delivery.sync_overdue',
  type: 'HANDOVER_SYNC_OVERDUE',
  handler: 'backoffice.open-review-item-handover-sync-overdue',
  keys: deliveryKeys,
};

/** `custody.delivery.packing_gap` → `PACKING_GAP` (arch §8.10 step 4; SLA 24 h [PROPOSED]). */
export const PACKING_GAP_SOURCE: ReviewItemSource<'custody.delivery.packing_gap'> = {
  event: 'custody.delivery.packing_gap',
  type: 'PACKING_GAP',
  handler: 'backoffice.open-review-item-packing-gap',
  keys: deliveryKeys,
};

/** Every source, by event (§4.1 `REVIEW_ITEM_SOURCES`). */
export const REVIEW_ITEM_SOURCES = {
  'network.trip.distance_fallback': ROUTE_DISTANCE_FALLBACK_SOURCE,
  'marketplace.reliability.threshold_reached': RELIABILITY_REVIEW_SOURCE,
  'money.beneficiary.name_review_needed': BENEFICIARY_NAME_REVIEW_SOURCE,
  'custody.delivery.early_delivered': EARLY_DELIVERY_SOURCE,
  'custody.delivery.overdue': DELIVERY_OVERDUE_SOURCE,
  'custody.delivery.photo_missing': PHOTO_MISSING_SOURCE,
  'custody.delivery.sync_overdue': HANDOVER_SYNC_OVERDUE_SOURCE,
  'custody.delivery.packing_gap': PACKING_GAP_SOURCE,
} as const satisfies Partial<{ [N in EventName]: ReviewItemSource<N> }>;

/**
 * `sla_due_at` of a new item (§5.1, OP-4): `createdAt + REVIEW_ITEM_SLA[type].maxMs`, or earlier when the type is
 * due before the trip departs (`first_departure_at − beforeDepartureMs`); never before `createdAt` (a trip leaving
 * within the margin makes the item due at once, so the next sweep alerts).
 */
export function reviewItemSlaDue(
  type: ReviewItemType,
  createdAt: Date,
  subject: { readonly firstDepartureAt: Date | null },
): Date {
  const sla: { readonly maxMs: number; readonly beforeDepartureMs?: number } =
    REVIEW_ITEM_SLA[type];
  let due = createdAt.getTime() + sla.maxMs;
  if (sla.beforeDepartureMs !== undefined && subject.firstDepartureAt !== null) {
    due = Math.min(due, subject.firstDepartureAt.getTime() - sla.beforeDepartureMs);
  }
  return new Date(Math.max(due, createdAt.getTime()));
}

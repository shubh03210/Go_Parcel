// Review-item sources and SLA (backoffice spec §4.1, §5.1; architecture §7.5 event → type mapping). Pure rules: the
// registry maps a published event to the item it opens; later phases add rows (P4-08a, P6-05, P7-03) without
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
  readonly keys: (payload: EventPayload<N>) => { readonly tripId: string | null };
}

/** `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK` with `trip_id = payload.tripId` (§4.1). */
export const ROUTE_DISTANCE_FALLBACK_SOURCE: ReviewItemSource<'network.trip.distance_fallback'> = {
  event: 'network.trip.distance_fallback',
  type: 'ROUTE_DISTANCE_FALLBACK',
  handler: 'backoffice.open-review-item-route-distance-fallback',
  keys: (payload) => ({ tripId: payload.tripId }),
};

/** Every source, by event (§4.1 `REVIEW_ITEM_SOURCES`). */
export const REVIEW_ITEM_SOURCES = {
  'network.trip.distance_fallback': ROUTE_DISTANCE_FALLBACK_SOURCE,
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

// Backoffice module value lists (review items): Database Schema §8.4; docs/approved/modules/backoffice.md §2, §3,
// §5, §15. `REVIEW_ITEM_TYPES` and `REVIEW_ITEM_STATUSES` are exactly CHECK constraints of the P3-08 migration; the
// database test compares them. Later tasks widen `REVIEW_ITEM_TYPES` with their own types and migrations (P4-08a
// `RELIABILITY_REVIEW`, P6-05, P7-03); the schema lists the final set.

/** `ops_review_item.type` (schema §8.4; backoffice spec §2.1): the types created so far. */
export const REVIEW_ITEM_TYPES = ['ROUTE_DISTANCE_FALLBACK'] as const;
export type ReviewItemType = (typeof REVIEW_ITEM_TYPES)[number];

/** `ops_review_item.status` (schema §8.4; backoffice spec §3). */
export const REVIEW_ITEM_STATUSES = ['OPEN', 'IN_PROGRESS', 'DECIDED', 'CLOSED'] as const;
export type ReviewItemStatus = (typeof REVIEW_ITEM_STATUSES)[number];

/** The states a staff member still has to act on: swept for the SLA, one open route item per trip (§2.1, §5.2). */
export const REVIEW_ITEM_OPEN_STATUSES = [
  'OPEN',
  'IN_PROGRESS',
] as const satisfies readonly ReviewItemStatus[];

/**
 * `ops_review_item.decision` (backoffice spec §3, §6, §15). The P3 decisions; later types add theirs (P9-02).
 * `SUBJECT_CLOSED`: the subject no longer needs a decision (trip cancelled, expired or completed; OP-3).
 */
export const REVIEW_ITEM_DECISIONS = [
  'ACCEPT_FALLBACK',
  'OVERRIDE_SEGMENT',
  'SUBJECT_CLOSED',
] as const;
export type ReviewItemDecision = (typeof REVIEW_ITEM_DECISIONS)[number];

/** `ops_state_event.aggregate_type` of a review item (backoffice spec §2.1; support cases join in P6). */
export const REVIEW_ITEM_AGGREGATE = 'review_item';

const HOUR_MS = 60 * 60 * 1000;

/**
 * The SLA of a review item per type (backoffice spec §5.1, OP-4; no PRD config key): `sla_due_at` is the earlier of
 * `created_at + maxMs` and, when the type names it and the trip has a departure, `first_departure_at −
 * beforeDepartureMs` — never earlier than `created_at`. [PROPOSED] values.
 */
export const REVIEW_ITEM_SLA = {
  ROUTE_DISTANCE_FALLBACK: { maxMs: 24 * HOUR_MS, beforeDepartureMs: 2 * HOUR_MS },
} as const satisfies Record<ReviewItemType, { maxMs: number; beforeDepartureMs?: number }>;

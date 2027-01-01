// Backoffice module value lists (review items): Database Schema §8.4; docs/approved/modules/backoffice.md §2, §3,
// §5, §15. `REVIEW_ITEM_TYPES` and `REVIEW_ITEM_STATUSES` are exactly CHECK constraints of the P3-08 migration; the
// database test compares them. Later tasks widen `REVIEW_ITEM_TYPES` with their own types and migrations (P4-08a
// `RELIABILITY_REVIEW`, P5-08 `BENEFICIARY_NAME_REVIEW`, P6-05, P7-03); the schema lists the final set.

/**
 * `ops_review_item.type` (schema §8.4; backoffice spec §2.1): the types created so far — `ROUTE_DISTANCE_FALLBACK`
 * (P3-08), `RELIABILITY_REVIEW` (P4-08a, `user_id` = the traveler; marketplace spec §8.3, OP-21) and
 * `BENEFICIARY_NAME_REVIEW` (P5-08, `user_id` = the account holder; money spec §12.1, OP-14), and the five custody
 * types of P6-05 (`delivery_id` and `booking_id` set; custody spec §8.6, OP-17): `EARLY_DELIVERY`, `DELIVERY_OVERDUE`,
 * `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP`.
 */
export const REVIEW_ITEM_TYPES = [
  'ROUTE_DISTANCE_FALLBACK',
  'RELIABILITY_REVIEW',
  'BENEFICIARY_NAME_REVIEW',
  'EARLY_DELIVERY',
  'DELIVERY_OVERDUE',
  'PHOTO_MISSING',
  'HANDOVER_SYNC_OVERDUE',
  'PACKING_GAP',
] as const;
export type ReviewItemType = (typeof REVIEW_ITEM_TYPES)[number];

/** The custody-raised types (custody spec §8.6): each names its delivery, one open item per `(type, delivery_id)`. */
export const DELIVERY_REVIEW_ITEM_TYPES = [
  'EARLY_DELIVERY',
  'DELIVERY_OVERDUE',
  'PHOTO_MISSING',
  'HANDOVER_SYNC_OVERDUE',
  'PACKING_GAP',
] as const satisfies readonly ReviewItemType[];

/** `ops_review_item.status` (schema §8.4; backoffice spec §3). */
export const REVIEW_ITEM_STATUSES = ['OPEN', 'IN_PROGRESS', 'DECIDED', 'CLOSED'] as const;
export type ReviewItemStatus = (typeof REVIEW_ITEM_STATUSES)[number];

/**
 * The states a staff member still has to act on: swept for the SLA, one open route item per trip and one open
 * reliability review per traveler (§2.1, §4.2, §5.2).
 */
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

/** `ops_state_event.aggregate_type` of a review item (backoffice spec §2.1). */
export const REVIEW_ITEM_AGGREGATE = 'review_item';

// Support cases (schema §8.4; custody spec §2.1, §3.5, §11, OP-17; backoffice spec §2.4, P6-01). Each list is exactly a
// CHECK constraint of the P6-01 migration; the database test compares them.

/** `ops_support_case.raised_by_type` (schema §8.4). */
export const SUPPORT_CASE_RAISED_BY_TYPES = ['USER', 'RECIPIENT', 'STAFF'] as const;
export type SupportCaseRaisedByType = (typeof SUPPORT_CASE_RAISED_BY_TYPES)[number];

/** `ops_support_case.category` (custody spec §11.1, OP-17). */
export const SUPPORT_CASE_CATEGORIES = [
  'RECIPIENT_REPORT',
  'ACCOUNT_RECOVERY',
  'CUSTODY',
  'BOOKING',
  'PAYMENT',
  'PRIVACY_CORRECTION',
  'OTHER',
] as const;
export type SupportCaseCategory = (typeof SUPPORT_CASE_CATEGORIES)[number];

/** `ops_support_case.status` (schema §8.4; custody spec §3.5; PRD SUP-001). */
export const SUPPORT_CASE_STATUSES = [
  'OPEN',
  'IN_PROGRESS',
  'WAITING_ON_USER',
  'RESOLVED',
  'CLOSED',
] as const;
export type SupportCaseStatus = (typeof SUPPORT_CASE_STATUSES)[number];

/** `ops_support_message.author_type` (schema §8.4). */
export const SUPPORT_AUTHOR_TYPES = ['USER', 'RECIPIENT', 'STAFF', 'SYSTEM'] as const;
export type SupportAuthorType = (typeof SUPPORT_AUTHOR_TYPES)[number];

/** `ops_state_event.aggregate_type` of a support case (custody spec §3.5, OP-17). */
export const SUPPORT_CASE_AGGREGATE = 'support_case';

const HOUR_MS = 60 * 60 * 1000;

/**
 * The SLA of a review item per type (backoffice spec §5.1, OP-4; no PRD config key): `sla_due_at` is the earlier of
 * `created_at + maxMs` and, when the type names it and the trip has a departure, `first_departure_at −
 * beforeDepartureMs` — never earlier than `created_at`. [PROPOSED] values.
 */
export const REVIEW_ITEM_SLA = {
  ROUTE_DISTANCE_FALLBACK: { maxMs: 24 * HOUR_MS, beforeDepartureMs: 2 * HOUR_MS },
  RELIABILITY_REVIEW: { maxMs: 24 * HOUR_MS },
  BENEFICIARY_NAME_REVIEW: { maxMs: 24 * HOUR_MS },
  // P6-05 (custody spec §8.6, §22, OP-17) [PROPOSED]. EARLY_DELIVERY follows `CFG-DISPUTE-SLA-DAYS` (arch §8.9; the
  // subscriber reads the key, this 5 d is its seed value and the fallback); the others are constants here.
  EARLY_DELIVERY: { maxMs: 5 * 24 * HOUR_MS },
  DELIVERY_OVERDUE: { maxMs: 2 * HOUR_MS },
  PHOTO_MISSING: { maxMs: 24 * HOUR_MS },
  HANDOVER_SYNC_OVERDUE: { maxMs: HOUR_MS },
  PACKING_GAP: { maxMs: 24 * HOUR_MS },
} as const satisfies Record<ReviewItemType, { maxMs: number; beforeDepartureMs?: number }>;

// --- P3 review queues (backoffice spec §6 … §11, P3-10a) ----------------------------------------------------

/** Longest staff note on a queue decision (backoffice spec §10); stored in the audit row, never personal data. */
export const REVIEW_NOTE_MAX = 500;

/** `purpose` of a staff ticket detail read: the `rte_sensitive_access` `PNR_VIEW` row (backoffice spec §7). */
export const TICKET_REVIEW_PURPOSE = 'TICKET_REVIEW';

/** `purpose` of a staff KYC detail read: the `idn_sensitive_access` `STAFF_REVEAL` rows (backoffice spec §8). */
export const KYC_REVIEW_PURPOSE = 'KYC_REVIEW';

/** `purpose` of a staff vehicle-document detail read, recorded by network's audit row (backoffice spec §9). */
export const VEHICLE_REVIEW_PURPOSE = 'VEHICLE_REVIEW';

/** The `queue` dimension of `backoffice.decisions_total{queue,decision}` (backoffice spec §15). */
export const REVIEW_QUEUES = ['KYC', 'TICKET', 'ROUTE_DISTANCE', 'VEHICLE_DOCUMENT'] as const;
export type ReviewQueue = (typeof REVIEW_QUEUES)[number];

/** Largest page of a queue list (backoffice spec §11: cursor pagination). */
export const REVIEW_PAGE_SIZE_MAX = 50;

/** Largest staff override of one segment distance, in metres (backoffice spec §6: 1 … 5,000,000). */
export const SEGMENT_OVERRIDE_MAX_M = 5_000_000;

// Review-item and state-event statements (backoffice spec §2 … §5; schema §8.4, §1.3). Time is always a parameter
// from the injected clock (platform spec §3.2). A review item changes only by a conditional statement that re-checks
// its state, under the rank-0 row lock where a flow locks it (§2.3). Every statement that sets a new `sla_due_at`
// also sets `sla_alerted_at = NULL` (architecture §7.6).
import type { ReviewItemDecision, ReviewItemStatus, ReviewItemType } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface ReviewItemRow {
  id: string;
  type: ReviewItemType;
  trip_id: string | null;
  user_id: string | null;
  source_event_id: string;
  status: ReviewItemStatus;
  decision: ReviewItemDecision | null;
  decided_by_staff_id: string | null;
  decided_at: Date | null;
  sla_due_at: Date;
  sla_alerted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const REVIEW_ITEM_COLUMNS = `id::text, type, trip_id::text, user_id::text, source_event_id::text, status, decision,
  decided_by_staff_id::text, decided_at, sla_due_at, sla_alerted_at, created_at, updated_at`;

/** The states a staff member still acts on (contracts REVIEW_ITEM_OPEN_STATUSES; the due index's filter). */
const OPEN = `status IN ('OPEN', 'IN_PROGRESS')`;

export const reviewItemById = defineSql<[string], ReviewItemRow>(`
  SELECT ${REVIEW_ITEM_COLUMNS} FROM app.ops_review_item WHERE id = $1::uuid`);

/**
 * A new OPEN item (§4.1). Any unique conflict leaves the table unchanged and returns no row: the same source event
 * again (`source_event_id`, replay), an open item of the same type for the trip (§4.2), an open reliability review
 * for the traveler (P4-08a) or an open item of the same type for the delivery (P6-05, custody spec §8.6). $1 id, $2 now,
 * $3 type, $4 trip, $5 user, $6 source event, $7 sla_due_at, $8 delivery, $9 booking.
 */
export const insertReviewItem = defineSql<
  [
    string,
    Date,
    ReviewItemType,
    string | null,
    string | null,
    string,
    Date,
    string | null,
    string | null,
  ],
  { id: string }
>(`
  INSERT INTO app.ops_review_item
    (id, created_at, updated_at, type, trip_id, user_id, source_event_id, status, sla_due_at, delivery_id, booking_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4::uuid, $5::uuid, $6::uuid, 'OPEN', $7::timestamptz,
          $8::uuid, $9::uuid)
  ON CONFLICT DO NOTHING
  RETURNING id::text`);

/** OPEN → IN_PROGRESS (§3 `start`). $1 id, $2 now. */
export const startReviewItem = defineSql<[string, Date], { id: string }>(`
  UPDATE app.ops_review_item SET status = 'IN_PROGRESS', updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'OPEN'
  RETURNING id::text`);

/**
 * OPEN or IN_PROGRESS → `$3` with the decision (§3): DECIDED by `decide`, CLOSED by `closeMoot`. $1 id, $2 now,
 * $3 new status, $4 decision, $5 deciding staff (NULL for SYSTEM).
 */
export const decideReviewItem = defineSql<
  [string, Date, 'DECIDED' | 'CLOSED', ReviewItemDecision, string | null],
  { id: string }
>(`
  UPDATE app.ops_review_item
     SET status = $3, decision = $4, decided_by_staff_id = $5::uuid, decided_at = $2::timestamptz,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND ${OPEN}
  RETURNING id::text`);

/** DECIDED → CLOSED (§3: same transaction as `decide` when the decision needs no follow-up). $1 id, $2 now. */
export const closeDecidedReviewItem = defineSql<[string, Date], { id: string }>(`
  UPDATE app.ops_review_item SET status = 'CLOSED', updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'DECIDED'
  RETURNING id::text`);

/** A new SLA period for an open item: `sla_alerted_at` is reset in the same statement (arch §7.6). $1 id, $2 now, $3 due. */
export const rescheduleReviewItemSla = defineSql<[string, Date, Date], { id: string }>(`
  UPDATE app.ops_review_item
     SET sla_due_at = $3::timestamptz, sla_alerted_at = NULL, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND ${OPEN}
  RETURNING id::text`);

/** $1 id, $2 now, $3 review item, $4 from, $5 to, $6 cause, $7 actor type, $8 actor id, $9 request id. */
export const insertReviewItemStateEvent = defineSql<
  [
    string,
    Date,
    string,
    ReviewItemStatus | null,
    ReviewItemStatus,
    string,
    string,
    string | null,
    string,
  ]
>(`
  INSERT INTO app.ops_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, 'review_item', $3::uuid, $4, $5, $6, $7, $8::uuid, $9)`);

/** Due ids of the SLA sweeper (§5.2), from the due index, oldest due first. $1 now, $2 limit. */
export const listReviewItemSlaDue = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.ops_review_item
   WHERE sla_due_at <= $1::timestamptz AND sla_alerted_at IS NULL AND ${OPEN}
   ORDER BY sla_due_at, id
   LIMIT $2`);

/**
 * The sweeper's command (§5.2): re-checks the due condition and sets `sla_alerted_at`; no status change. Returns no
 * row when the item no longer qualifies (alerted, decided, closed or given a later due time). $1 id, $2 now.
 */
export const markReviewItemSlaAlerted = defineSql<
  [string, Date],
  { type: ReviewItemType; sla_due_at: Date }
>(`
  UPDATE app.ops_review_item
     SET sla_alerted_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND sla_due_at <= $2::timestamptz AND sla_alerted_at IS NULL AND ${OPEN}
  RETURNING type, sla_due_at`);

/** Open items per type with the oldest creation time (§15 gauges). */
export const openReviewItemsByType = defineSql<
  [],
  { type: ReviewItemType; open: number; oldest: Date }
>(`
  SELECT type, count(*)::int AS open, min(created_at) AS oldest
    FROM app.ops_review_item WHERE ${OPEN}
   GROUP BY type`);

// --- Queue reads (backoffice spec §6, §11; P3-10a) ------------------------------------------------------------

/** 0 for an item the SLA sweeper alerted on (overdue first, §5.2 "Escalation"), else 1. */
const OVERDUE_RANK = `(CASE WHEN sla_alerted_at IS NULL THEN 1 ELSE 0 END)`;

/**
 * A queue page (§6, §11): items of `$1` (NULL: every type) in the statuses `$2`, overdue first, then oldest; keyset
 * after ($3 rank, $4 created_at, $5 id). $6 limit.
 */
export const listReviewItems = defineSql<
  [ReviewItemType | null, string[], number | null, Date | null, string | null, number],
  ReviewItemRow & { overdue_rank: number }
>(`
  SELECT ${REVIEW_ITEM_COLUMNS}, ${OVERDUE_RANK} AS overdue_rank
    FROM app.ops_review_item
   WHERE ($1::text IS NULL OR type = $1) AND status = ANY($2::text[])
     AND ($3::int IS NULL OR (${OVERDUE_RANK}, created_at, id) > ($3::int, $4::timestamptz, $5::uuid))
   ORDER BY ${OVERDUE_RANK}, created_at, id
   LIMIT $6`);

/** Queue counts (§11): open items of `$1` (NULL: every type) and how many of them are overdue. */
export const reviewItemCounts = defineSql<
  [ReviewItemType | null],
  { open: number; overdue: number }
>(`
  SELECT count(*)::int AS open, count(*) FILTER (WHERE sla_alerted_at IS NOT NULL)::int AS overdue
    FROM app.ops_review_item
   WHERE ($1::text IS NULL OR type = $1) AND ${OPEN}`);

/** An item's state events, oldest first (§6 detail). $1 review item. */
export const reviewItemStateEvents = defineSql<
  [string],
  {
    from_status: ReviewItemStatus | null;
    to_status: ReviewItemStatus;
    cause: string;
    actor_type: string;
    actor_id: string | null;
    created_at: Date;
  }
>(`
  SELECT from_status, to_status, cause, actor_type, actor_id::text, created_at
    FROM app.ops_state_event
   WHERE aggregate_type = 'review_item' AND aggregate_id = $1::uuid
   ORDER BY created_at, id`);

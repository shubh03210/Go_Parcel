// Delivery monitor statements (custody spec §13, App Flow §11.1, arch §13.4; P6-09a). Each view is one keyset query
// over `(sort_at, id)`, oldest first (the longest-waiting problem on top), bounded by the page size; the rows of a page
// are then read in two queries (deliveries, latest stage rounds), never one query per row. Only ids, statuses, times
// and counts: no names, phones, codes or ciphertext. Time is always a parameter from the injected clock.
//
// Indexes (migration `20270101180000_delivery_monitor_indexes`): `today` ranges over
// `cur_handover_stage_window_starts_at_idx`; `pending-sync`, `claims` and the lockouts of `exceptions` scan
// only unverified rounds through `cur_handover_stage_unverified_idx (sync_due_at) WHERE verified_at IS NULL`;
// `overdue` and the EXCEPTION status use `cur_delivery (status, updated_at)` ✓.
import type {
  DeliveryStatus,
  EvidenceStage,
  EvidenceStatus,
  ExceptionCause,
  HandoverStage,
  VerifiedBySide,
} from '@goparcel/contracts';
import { defineSql } from '../../../platform/db/index.js';

/** The delivery status in which a stage is live (contracts STAGE_LIVE_STATUS; custody spec §3.2). */
const STAGE_LIVE = `CASE s.stage WHEN 'PICKUP' THEN 'PENDING_PICKUP' WHEN 'DELIVERY' THEN 'IN_TRANSIT'
  WHEN 'RETURN' THEN 'RETURN_IN_TRANSIT' END`;

/** Only the latest round of each stage counts (earlier rounds are superseded; custody spec §3.2). */
const LATEST = `NOT EXISTS (SELECT 1 FROM app.cur_handover_stage n
                  WHERE n.delivery_id = s.delivery_id AND n.stage = s.stage AND n.round > s.round)`;

/** The keyset page over a `m(id, sort_at)` CTE. $1 cursor time, $2 cursor id (both null = first page), $3 limit. */
const page = (cte: string): string => `
  WITH m AS (${cte})
  SELECT id::text, sort_at FROM m
   WHERE $1::timestamptz IS NULL OR (sort_at, id) > ($1::timestamptz, $2::uuid)
   ORDER BY sort_at, id
   LIMIT $3`;

export interface MonitorKey {
  id: string;
  sort_at: Date;
}

type Keyset = [Date | null, string | null, number];

/** `today`: a stage round whose window starts in the IST day [$4, $5); sorted by that window. */
export const monitorToday = defineSql<[...Keyset, Date, Date], MonitorKey>(
  page(`
    SELECT s.delivery_id AS id, min(s.window_starts_at) AS sort_at
      FROM app.cur_handover_stage s
     WHERE s.window_starts_at >= $4::timestamptz AND s.window_starts_at < $5::timestamptz
     GROUP BY s.delivery_id`),
);

/** `overdue`: IN_TRANSIT past `expected_arrival_at` + grace ($4 = now − grace); sorted by expected arrival. */
export const monitorOverdue = defineSql<[...Keyset, Date], MonitorKey>(
  page(`
    SELECT d.id, d.expected_arrival_at AS sort_at FROM app.cur_delivery d
     WHERE d.status = 'IN_TRANSIT' AND d.expected_arrival_at <= $4::timestamptz`),
);

/**
 * `pending-sync`: latest rounds past `sync_due_at` unverified in the stage's live status, or holding a pending-sync
 * report (`report_pending_at`, OP-11 — deferred reports included, §7.3); sorted by the earliest such deadline. $4 now.
 */
export const monitorPendingSync = defineSql<[...Keyset, Date], MonitorKey>(
  page(`
    SELECT s.delivery_id AS id, min(s.sync_due_at) AS sort_at
      FROM app.cur_handover_stage s JOIN app.cur_delivery d ON d.id = s.delivery_id
     WHERE s.verified_at IS NULL AND ${LATEST}
       AND (s.report_pending_at IS NOT NULL OR (s.sync_due_at <= $4::timestamptz AND d.status = ${STAGE_LIVE}))
     GROUP BY s.delivery_id`),
);

/** `claims`: latest rounds with a handover claim and no verification, in the stage's live status; by first claim. */
export const monitorClaims = defineSql<Keyset, MonitorKey>(
  page(`
    SELECT s.delivery_id AS id, min(s.claimed_at) AS sort_at
      FROM app.cur_handover_stage s JOIN app.cur_delivery d ON d.id = s.delivery_id
     WHERE s.verified_at IS NULL AND s.claimed_at IS NOT NULL AND ${LATEST} AND d.status = ${STAGE_LIVE}
     GROUP BY s.delivery_id`),
);

/**
 * `exceptions`: status EXCEPTION (sorted by the time it entered it, from the state history) and lockouts (latest live
 * rounds with `locked_at`, unverified; sorted by `locked_at`); a delivery in both sorts by the earlier.
 */
export const monitorExceptions = defineSql<Keyset, MonitorKey>(
  page(`
    SELECT id, min(sort_at) AS sort_at FROM (
      SELECT d.id, coalesce((SELECT max(e.created_at) FROM app.cur_state_event e
                              WHERE e.aggregate_type = 'delivery' AND e.aggregate_id = d.id
                                AND e.to_status = 'EXCEPTION'), d.updated_at) AS sort_at
        FROM app.cur_delivery d WHERE d.status = 'EXCEPTION'
      UNION ALL
      SELECT s.delivery_id, s.locked_at
        FROM app.cur_handover_stage s JOIN app.cur_delivery d ON d.id = s.delivery_id
       WHERE s.verified_at IS NULL AND s.locked_at IS NOT NULL AND ${LATEST} AND d.status = ${STAGE_LIVE}
    ) x GROUP BY id`),
);

export interface MonitorDeliveryRow {
  id: string;
  booking_id: string;
  trip_id: string;
  status: DeliveryStatus;
  exception_cause: ExceptionCause | null;
  expected_arrival_at: Date;
  overdue_alerted_at: Date | null;
  early_delivery_flag: boolean;
  terminal_at: Date | null;
  created_at: Date;
}

const DELIVERY_COLUMNS = `id::text, booking_id::text, trip_id::text, status, exception_cause, expected_arrival_at,
  overdue_alerted_at, early_delivery_flag, terminal_at, created_at`;

/** The deliveries of a page (or the `early` ids backoffice passes). $1 ids. */
export const monitorDeliveries = defineSql<[string[]], MonitorDeliveryRow>(`
  SELECT ${DELIVERY_COLUMNS} FROM app.cur_delivery WHERE id = ANY($1::uuid[])`);

export interface MonitorStageRow {
  id: string;
  delivery_id: string;
  stage: HandoverStage;
  round: number;
  window_starts_at: Date;
  seat_reveal_at: Date;
  seat_revealed_at: Date | null;
  sync_due_at: Date;
  sync_alerted_at: Date | null;
  approach_30_at: Date | null;
  arrived_at: Date | null;
  verified_at: Date | null;
  verified_by_side: VerifiedBySide | null;
  claimed_at: Date | null;
  attempts: number;
  locked_at: Date | null;
  regenerated_count: number;
  report_pending_at: Date | null;
}

const STAGE_COLUMNS = `s.id::text, s.delivery_id::text, s.stage, s.round, s.window_starts_at, s.seat_reveal_at,
  s.seat_revealed_at, s.sync_due_at, s.sync_alerted_at, s.approach_30_at, s.arrived_at, s.verified_at,
  s.verified_by_side, s.claimed_at, s.attempts, s.locked_at, s.regenerated_count, s.report_pending_at`;

/** The latest round of each stage of the listed deliveries. $1 ids. */
export const monitorLatestStages = defineSql<[string[]], MonitorStageRow>(`
  SELECT ${STAGE_COLUMNS} FROM app.cur_handover_stage s
   WHERE s.delivery_id = ANY($1::uuid[]) AND ${LATEST}
   ORDER BY s.delivery_id, s.stage, s.round`);

/** Every stage round of one delivery (the detail). $1 delivery. */
export const monitorAllStages = defineSql<[string], MonitorStageRow>(`
  SELECT ${STAGE_COLUMNS} FROM app.cur_handover_stage s WHERE s.delivery_id = $1::uuid ORDER BY s.stage, s.round`);

/** The detail's handover claims (party and time only). $1 delivery. */
export const monitorClaimsOf = defineSql<
  [string],
  {
    id: string;
    stage: HandoverStage;
    round: number;
    party: string;
    claimed_at: Date | null;
    created_at: Date;
  }
>(`
  SELECT c.id::text, s.stage, s.round, c.claimed_by_party AS party, c.claimed_at, c.created_at
    FROM app.cur_handover_claim c JOIN app.cur_handover_stage s ON s.id = c.handover_stage_id
   WHERE s.delivery_id = $1::uuid ORDER BY c.created_at, c.id`);

/** The detail's state history (statuses, cause, actor type; no actor names). $1 delivery. */
export const monitorStateEvents = defineSql<
  [string],
  {
    id: string;
    created_at: Date;
    from_status: string | null;
    to_status: string;
    cause: string;
    actor_type: string;
  }
>(`
  SELECT id::text, created_at, from_status, to_status, cause, actor_type FROM app.cur_state_event
   WHERE aggregate_type = 'delivery' AND aggregate_id = $1::uuid ORDER BY created_at, id`);

/** The detail's custody events (type, actor type, times, flags). $1 delivery. */
export const monitorCustodyEvents = defineSql<
  [string],
  {
    id: string;
    created_at: Date;
    type: string;
    actor_type: string;
    verified_at: Date | null;
    claimed_at: Date | null;
    flags: string[] | null;
  }
>(`
  SELECT id::text, created_at, type, actor_type, verified_at, claimed_at, flags FROM app.cur_custody_event
   WHERE delivery_id = $1::uuid ORDER BY created_at, id`);

/** The detail's evidence metadata: never object keys, checksums or URLs (the view is §9.4, with a reason). */
export const monitorEvidence = defineSql<
  [string],
  {
    id: string;
    stage: string;
    status: string;
    uploaded_by_actor_type: string;
    captured_at: Date | null;
    uploaded_at: Date | null;
    due_at: Date | null;
    flagged_at: Date | null;
    size_bytes: number | null;
    legal_hold: boolean;
  }
>(`
  SELECT id::text, stage, status, uploaded_by_actor_type, captured_at, uploaded_at, due_at, flagged_at, size_bytes,
         legal_hold
    FROM app.cur_evidence WHERE delivery_id = $1::uuid ORDER BY created_at, id`);

/** The detail's reports: ids, kinds and times only (descriptions are read on the support case). $1 delivery. */
export const monitorReports = defineSql<
  [string],
  { id: string; kind: 'EXCEPTION' | 'RECIPIENT'; type: string; created_at: Date }
>(`
  SELECT id::text, 'EXCEPTION' AS kind, cause AS type, created_at FROM app.cur_exception_report
   WHERE delivery_id = $1::uuid
  UNION ALL
  SELECT id::text, 'RECIPIENT' AS kind, type, created_at FROM app.cur_recipient_report
   WHERE delivery_id = $1::uuid
  ORDER BY created_at, id`);

/** Evidence counts by stage and status (the party delivery view's summary, `GET /deliveries/{id}`). $1 delivery. */
export const evidenceCountsOf = defineSql<
  [string],
  { stage: EvidenceStage; status: EvidenceStatus; count: number }
>(`
  SELECT stage, status, count(*)::int AS count FROM app.cur_evidence
   WHERE delivery_id = $1::uuid GROUP BY stage, status ORDER BY stage, status`);

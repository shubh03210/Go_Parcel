// Custody statements of P6-05 (custody spec §8; schema §1.3a, §8.1): the reveal, sync and overdue sweeps, approach
// taps and the packing-gap check. Every "once" is a conditional UPDATE on a NULL marker column, so a second run, a
// second worker or a replayed request changes nothing and emits nothing. Times are parameters from the injected clock.
import type { HandoverStage } from '@goparcel/contracts';
import { defineSql } from '../../../platform/db/index.js';

/**
 * The live delivery status of each stage (contracts STAGE_LIVE_STATUS): a stage is revealed, alerted or tapped only
 * while its delivery is in that status (custody spec §3.2, §8.1, §8.3).
 */
const STAGE_LIVE = `CASE s.stage WHEN 'PICKUP' THEN 'PENDING_PICKUP' WHEN 'DELIVERY' THEN 'IN_TRANSIT'
  WHEN 'RETURN' THEN 'RETURN_IN_TRANSIT' END`;

/**
 * §8.1 `listDue`: unrevealed stage rounds whose `seat_reveal_at` has passed, in a delivery in the stage's live status,
 * oldest first (due index `(seat_reveal_at) WHERE seat_revealed_at IS NULL`). A DELIVERY round due while the parcel is
 * still PENDING_PICKUP waits for the pickup and is revealed at the first sweep after it. $1 now, $2 limit.
 */
export const dueRevealIds = defineSql<[Date, number], { id: string }>(`
  SELECT s.id::text FROM app.cur_handover_stage s JOIN app.cur_delivery d ON d.id = s.delivery_id
   WHERE s.seat_revealed_at IS NULL AND s.seat_reveal_at <= $1::timestamptz AND d.status = ${STAGE_LIVE}
   ORDER BY s.seat_reveal_at, s.id
   LIMIT $2`);

/** §8.1 `work`: the reveal, once; no row when already revealed (a second run or worker). $1 stage round, $2 now. */
export const markSeatRevealed = defineSql<[string, Date], { id: string }>(`
  UPDATE app.cur_handover_stage
     SET seat_revealed_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND seat_revealed_at IS NULL AND seat_reveal_at <= $2::timestamptz
  RETURNING id::text`);

/**
 * §8.3 `listDue` (OP-11): stage rounds past `sync_due_at` with neither a verification nor a pending-sync report, not yet
 * alerted, in a delivery in the stage's live status (due index `(sync_due_at) WHERE verified_at IS NULL AND
 * sync_alerted_at IS NULL`). $1 now, $2 limit.
 */
export const dueSyncIds = defineSql<[Date, number], { id: string }>(`
  SELECT s.id::text FROM app.cur_handover_stage s JOIN app.cur_delivery d ON d.id = s.delivery_id
   WHERE s.verified_at IS NULL AND s.sync_alerted_at IS NULL AND s.sync_due_at <= $1::timestamptz
     AND s.report_pending_at IS NULL AND d.status = ${STAGE_LIVE}
   ORDER BY s.sync_due_at, s.id
   LIMIT $2`);

/**
 * §8.3 `work`: the alert marker, once, re-checking every condition under the round's lock. $1 stage round, $2 now.
 */
export const markSyncAlerted = defineSql<[string, Date], { id: string }>(`
  UPDATE app.cur_handover_stage
     SET sync_alerted_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND verified_at IS NULL AND sync_alerted_at IS NULL AND report_pending_at IS NULL
     AND sync_due_at <= $2::timestamptz
  RETURNING id::text`);

/**
 * §8.4 `listDue` (HAND-013): IN_TRANSIT deliveries whose `expected_arrival_at` is at or before `$1` (= now − grace),
 * not yet alerted (due index `cur_delivery_overdue_due_idx`). $1 now − CFG-DELIVERY-OVERDUE-GRACE, $2 limit.
 */
export const dueOverdueIds = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.cur_delivery
   WHERE status = 'IN_TRANSIT' AND overdue_alerted_at IS NULL AND expected_arrival_at <= $1::timestamptz
   ORDER BY expected_arrival_at, id
   LIMIT $2`);

/**
 * §8.4 `work`: the alert marker, once; never a status change. $1 delivery, $2 now, $3 now − grace (a delay that moved
 * `expected_arrival_at` later since the read leaves the row alone).
 */
export const markOverdueAlerted = defineSql<
  [string, Date, Date],
  { id: string; booking_id: string; expected_arrival_at: Date }
>(`
  UPDATE app.cur_delivery
     SET overdue_alerted_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'IN_TRANSIT' AND overdue_alerted_at IS NULL
     AND expected_arrival_at <= $3::timestamptz
  RETURNING id::text, booking_id::text, expected_arrival_at`);

/** A stage round with its delivery's booking (the event payloads). $1 stage round. */
export const stageWithDelivery = defineSql<
  [string],
  { id: string; delivery_id: string; booking_id: string; stage: HandoverStage }
>(`
  SELECT s.id::text, s.delivery_id::text, d.booking_id::text, s.stage
    FROM app.cur_handover_stage s JOIN app.cur_delivery d ON d.id = s.delivery_id
   WHERE s.id = $1::uuid`);

/** §8.2: "30 min away", once per round (a repeat is a no-op). $1 stage round, $2 now. */
export const markApproach30 = defineSql<[string, Date], { id: string }>(`
  UPDATE app.cur_handover_stage
     SET approach_30_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND approach_30_at IS NULL
  RETURNING id::text`);

/** §8.2: "Arrived", once per round (a repeat is a no-op). $1 stage round, $2 now. */
export const markArrived = defineSql<[string, Date], { id: string }>(`
  UPDATE app.cur_handover_stage
     SET arrived_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND arrived_at IS NULL
  RETURNING id::text`);

/** The approach and reveal markers of a stage round (the approach response, the seat gate). $1 stage round. */
export const stageMarkers = defineSql<
  [string],
  { approach_30_at: Date | null; arrived_at: Date | null; seat_revealed_at: Date | null }
>(`
  SELECT approach_30_at, arrived_at, seat_revealed_at FROM app.cur_handover_stage WHERE id = $1::uuid`);

/**
 * §8.5: server receipt times of a delivery's packing photos: the sealed photo `$2` and the earliest STORED contents
 * photo (NULL when there is none). $1 delivery, $2 sealed evidence.
 */
export const packingTimes = defineSql<
  [string, string],
  { sealed_at: Date | null; contents_at: Date | null }
>(`
  SELECT (SELECT uploaded_at FROM app.cur_evidence
           WHERE id = $2::uuid AND delivery_id = $1::uuid AND stage = 'PACK_SEALED' AND status = 'STORED') AS sealed_at,
         (SELECT min(uploaded_at) FROM app.cur_evidence
           WHERE delivery_id = $1::uuid AND stage = 'PACK_CONTENTS' AND status = 'STORED') AS contents_at`);

/** §8.5 guard: whether the delivery already has its packing-gap state event. $1 delivery, $2 cause. */
export const hasDeliveryStateEvent = defineSql<[string, string], { found: boolean }>(`
  SELECT EXISTS (SELECT 1 FROM app.cur_state_event
                  WHERE aggregate_type = 'delivery' AND aggregate_id = $1::uuid AND cause = $2) AS found`);

// Custody statements of P6-02 (custody spec §4, §5.3; schema §8.1): the delivery, its stage rounds and code pairs, the
// state and sensitive-access logs. Times are parameters from the injected clock (platform spec §3.2). Codes and tokens
// are bytes here (ciphertext, HMAC, SHA-256); plain values never reach SQL.
import type { DeliveryStatus, HandoverSide, HandoverStage } from '@goparcel/contracts';
import { defineSql } from '../../../platform/db/index.js';

export interface DeliveryRow {
  id: string;
  booking_id: string;
  shipment_id: string;
  trip_id: string;
  sender_id: string;
  traveler_id: string;
  status: DeliveryStatus;
  pickup_stop_id: string;
  delivery_stop_id: string;
  expected_arrival_at: Date;
  terminal_at: Date | null;
  recipient_link_expires_at: Date | null;
  early_delivery_flag: boolean;
}

const DELIVERY_COLUMNS = `
  id::text, booking_id::text, shipment_id::text, trip_id::text, sender_id::text, traveler_id::text, status,
  pickup_stop_id::text, delivery_stop_id::text, expected_arrival_at, terminal_at, recipient_link_expires_at,
  early_delivery_flag`;

export const deliveryById = defineSql<[string], DeliveryRow>(`
  SELECT ${DELIVERY_COLUMNS} FROM app.cur_delivery WHERE id = $1::uuid`);

export const deliveryByBooking = defineSql<[string], DeliveryRow>(`
  SELECT ${DELIVERY_COLUMNS} FROM app.cur_delivery WHERE booking_id = $1::uuid`);

/** §4.6: the status of each listed booking's delivery (bookings without one have no row). */
export const deliveryStatusesOfBookings = defineSql<
  [readonly string[]],
  { booking_id: string; status: DeliveryStatus }
>(`
  SELECT booking_id::text, status FROM app.cur_delivery WHERE booking_id = ANY($1::uuid[])`);

/** §4.2 "Updates": the trip's deliveries still in a live status (index `(trip_id)`). */
export const liveDeliveriesOfTrip = defineSql<[string], DeliveryRow>(`
  SELECT ${DELIVERY_COLUMNS} FROM app.cur_delivery
   WHERE trip_id = $1::uuid AND status IN ('PENDING_PICKUP', 'IN_TRANSIT', 'EXCEPTION', 'RETURN_IN_TRANSIT')
   ORDER BY id`);

/**
 * §4.1 step 3: PENDING_PICKUP. ON CONFLICT on `booking_id` (UNIQUE) inserts nothing, so a replay keeps the first
 * delivery. $1 id, $2 now, $3 booking, $4 shipment, $5 trip, $6 sender, $7 traveler, $8 pickup stop, $9 delivery stop,
 * $10 expected_arrival_at, $11 recipient_token_hash, $12 recipient_token_enc.
 */
export const insertDelivery = defineSql<
  [string, Date, string, string, string, string, string, string, string, Date, Buffer, Buffer],
  { id: string }
>(`
  INSERT INTO app.cur_delivery
    (id, created_at, updated_at, booking_id, shipment_id, trip_id, sender_id, traveler_id, status, pickup_stop_id,
     delivery_stop_id, expected_arrival_at, recipient_token_hash, recipient_token_enc)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid,
          'PENDING_PICKUP', $8::uuid, $9::uuid, $10::timestamptz, $11, $12)
  ON CONFLICT (booking_id) DO NOTHING
  RETURNING id::text`);

/** §4.2 "Updates": a new expected arrival (unchanged columns otherwise). $1 id, $2 expected_arrival_at, $3 now. */
export const updateExpectedArrival = defineSql<[string, Date, Date]>(`
  UPDATE app.cur_delivery
     SET expected_arrival_at = $2::timestamptz, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND expected_arrival_at <> $2::timestamptz`);

/** The recipient token ciphertext of a delivery (§4.5; decrypted only for sending). */
export const recipientTokenOf = defineSql<
  [string],
  { recipient_token_enc: Uint8Array; recipient_link_expires_at: Date | null }
>(`
  SELECT recipient_token_enc, recipient_link_expires_at FROM app.cur_delivery WHERE id = $1::uuid`);

export interface StageRow {
  id: string;
  delivery_id: string;
  stage: HandoverStage;
  round: number;
  seat_reveal_at: Date;
  window_starts_at: Date;
  sync_due_at: Date;
  verified_at: Date | null;
  attempts: number;
  locked_at: Date | null;
  regenerated_count: number;
  claimed_at: Date | null;
  report_pending_at: Date | null;
}

const STAGE_COLUMNS = `
  id::text, delivery_id::text, stage, round, seat_reveal_at, window_starts_at, sync_due_at, verified_at, attempts,
  locked_at, regenerated_count, claimed_at, report_pending_at`;

/** Every stage round of a delivery, in stage then round order. */
export const stagesOfDelivery = defineSql<[string], StageRow>(`
  SELECT ${STAGE_COLUMNS} FROM app.cur_handover_stage WHERE delivery_id = $1::uuid ORDER BY stage, round`);

/** The latest round of one stage (custody spec §5.4 step 1), or nothing. */
export const latestStageRound = defineSql<[string, HandoverStage], StageRow>(`
  SELECT ${STAGE_COLUMNS} FROM app.cur_handover_stage
   WHERE delivery_id = $1::uuid AND stage = $2 ORDER BY round DESC LIMIT 1`);

export const stageById = defineSql<[string], StageRow>(`
  SELECT ${STAGE_COLUMNS} FROM app.cur_handover_stage WHERE id = $1::uuid`);

/**
 * §4.1 step 4: one stage round. $1 id, $2 now, $3 delivery, $4 stage, $5 round, $6 seat_reveal_at,
 * $7 window_starts_at, $8 sync_due_at.
 */
export const insertStage = defineSql<
  [string, Date, string, HandoverStage, number, Date, Date, Date]
>(`
  INSERT INTO app.cur_handover_stage
    (id, created_at, updated_at, delivery_id, stage, round, seat_reveal_at, window_starts_at, sync_due_at)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6::timestamptz, $7::timestamptz,
          $8::timestamptz)`);

/** §4.2 "Updates": a new sync deadline of an unverified stage round. $1 id, $2 sync_due_at, $3 now. */
export const updateSyncDue = defineSql<[string, Date, Date]>(`
  UPDATE app.cur_handover_stage
     SET sync_due_at = $2::timestamptz, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND verified_at IS NULL AND sync_due_at <> $2::timestamptz`);

/**
 * §5.3 step 2 (custody spec §3.2 "Regeneration"): LOCKED → WAITING, conditional on the round still locked and under
 * the cap. $1 id, $2 now, $3 CFG-CODE-REGEN-MAX.
 */
export const unlockRegenerated = defineSql<[string, Date, number], { regenerated_count: number }>(`
  UPDATE app.cur_handover_stage
     SET attempts = 0, locked_at = NULL, regenerated_count = regenerated_count + 1,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND locked_at IS NOT NULL AND verified_at IS NULL AND regenerated_count < $3
  RETURNING regenerated_count`);

/** §4.3: one code of a stage round. $1 id, $2 now, $3 stage round, $4 side, $5 code_enc, $6 code_hmac. */
export const insertCode = defineSql<[string, Date, string, HandoverSide, Buffer, Buffer]>(`
  INSERT INTO app.cur_handover_code (id, created_at, updated_at, handover_stage_id, side, code_enc, code_hmac)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6)`);

export const codesOfStage = defineSql<[string], { id: string; side: HandoverSide }>(`
  SELECT id::text, side FROM app.cur_handover_code WHERE handover_stage_id = $1::uuid ORDER BY side`);

/**
 * §5.3 step 2: a regenerated code, in place (UNIQUE `(handover_stage_id, side)`; `version` counts regenerations).
 * Any ops-issued marking ends with it. $1 id, $2 now, $3 code_enc, $4 code_hmac.
 */
export const replaceCode = defineSql<[string, Date, Buffer, Buffer]>(`
  UPDATE app.cur_handover_code
     SET code_enc = $3, code_hmac = $4, ops_issued = false, ops_expires_at = NULL, ops_issued_by_staff_id = NULL,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid`);

/**
 * One `cur_state_event` (schema §1.3). $1 id, $2 now, $3 aggregate_type, $4 aggregate_id, $5 from, $6 to, $7 cause,
 * $8 actor_type, $9 actor_id, $10 request_id.
 */
export const insertCustodyStateEvent = defineSql<
  [string, Date, string, string, string | null, string, string, string, string | null, string]
>(`
  INSERT INTO app.cur_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, $3, $4::uuid, $5, $6, $7, $8, $9::uuid, $10)`);

/**
 * One `cur_sensitive_access` (custody spec §4.5, §5.2, §18). $1 id, $2 now, $3 delivery, $4 kind, $5 viewer type,
 * $6 viewer id, $7 purpose.
 */
export const insertSensitiveAccess = defineSql<
  [string, Date, string, string, string, string | null, string]
>(`
  INSERT INTO app.cur_sensitive_access
    (id, created_at, delivery_id, kind, viewer_actor_type, viewer_actor_id, purpose)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5, $6::uuid, $7)`);

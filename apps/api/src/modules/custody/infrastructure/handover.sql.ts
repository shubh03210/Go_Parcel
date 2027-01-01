// Custody statements of P6-03 (custody spec §3.1, §5.2, §5.4, §6; schema §8.1): code reads, attempt counting,
// verification, delivery transitions, custody events and exception reports. Times come from the injected clock; codes
// are bytes here (ciphertext, HMAC); plain values never reach SQL.
import type {
  CustodyEventType,
  DeliveryStatus,
  ExceptionReportCause,
  HandoverSide,
  VerifiedBySide,
} from '@goparcel/contracts';
import { defineSql } from '../../../platform/db/index.js';

export interface CodeRow {
  id: string;
  side: HandoverSide;
  code_enc: Uint8Array;
  code_hmac: Uint8Array;
  ops_issued: boolean;
  ops_expires_at: Date | null;
}

/** One code of a stage round (UNIQUE `(handover_stage_id, side)`). */
export const codeOfSide = defineSql<[string, HandoverSide], CodeRow>(`
  SELECT id::text, side, code_enc, code_hmac, ops_issued, ops_expires_at
    FROM app.cur_handover_code WHERE handover_stage_id = $1::uuid AND side = $2`);

/**
 * §5.4 step 5 (after the 4xx rollback): one wrong attempt on an open round; at `$3` attempts the round locks. Zero rows
 * = the round was verified or locked meanwhile. $1 stage round, $2 now, $3 CFG-HANDOVER-CODE-MAX-ATTEMPTS.
 */
export const countWrongCode = defineSql<
  [string, Date, number],
  { attempts: number; locked_at: Date | null }
>(`
  UPDATE app.cur_handover_stage
     SET attempts = attempts + 1,
         locked_at = CASE WHEN attempts + 1 >= $3 THEN $2::timestamptz ELSE NULL END,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND verified_at IS NULL AND locked_at IS NULL
  RETURNING attempts, locked_at`);

/** §5.4 step 6: the round verified, once. $1 id, $2 now, $3 verified_by_side, $4 claimed_at (device, clamped). */
export const verifyStage = defineSql<
  [string, Date, VerifiedBySide, Date | null],
  { verified_at: Date }
>(`
  UPDATE app.cur_handover_stage
     SET verified_at = $2::timestamptz, verified_by_side = $3, claimed_at = COALESCE(claimed_at, $4::timestamptz),
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND verified_at IS NULL AND locked_at IS NULL
  RETURNING verified_at`);

/**
 * §3.1: one delivery transition, conditional on the current status. $1 id, $2 from, $3 to, $4 now, $5 terminal_at,
 * $6 recipient_link_expires_at, $7 exception_cause (NULL keeps the column).
 */
export const transitionDelivery = defineSql<
  [string, DeliveryStatus, DeliveryStatus, Date, Date | null, Date | null, string | null],
  { id: string }
>(`
  UPDATE app.cur_delivery
     SET status = $3, terminal_at = COALESCE($5::timestamptz, terminal_at),
         recipient_link_expires_at = COALESCE($6::timestamptz, recipient_link_expires_at),
         exception_cause = COALESCE($7, exception_cause),
         updated_at = $4::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/** §6.3 step 6: the early-delivery flag. $1 id, $2 now. */
export const setEarlyDelivery = defineSql<[string, Date]>(`
  UPDATE app.cur_delivery SET early_delivery_flag = true, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND NOT early_delivery_flag`);

/**
 * One `cur_custody_event` (append). $1 id, $2 now, $3 delivery, $4 type, $5 actor type, $6 actor id, $7 verified_at,
 * $8 claimed_at, $9 flags.
 */
export const insertCustodyEvent = defineSql<
  [
    string,
    Date,
    string,
    CustodyEventType,
    string,
    string | null,
    Date | null,
    Date | null,
    string[],
  ]
>(`
  INSERT INTO app.cur_custody_event
    (id, created_at, delivery_id, type, actor_type, actor_id, verified_at, claimed_at, flags)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5, $6::uuid, $7::timestamptz, $8::timestamptz, $9::text[])`);

/** §6.5 (OP-18): one exception report. $1 id, $2 now, $3 delivery, $4 cause, $5 description_enc, $6 reporter. */
export const insertExceptionReport = defineSql<
  [string, Date, string, ExceptionReportCause, Buffer, string]
>(`
  INSERT INTO app.cur_exception_report (id, created_at, delivery_id, cause, description_enc, reported_by_user_id)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5, $6::uuid)`);

export const exceptionReportById = defineSql<
  [string],
  {
    id: string;
    delivery_id: string;
    cause: ExceptionReportCause;
    description_enc: Uint8Array;
    reported_by_user_id: string;
    created_at: Date;
  }
>(`
  SELECT id::text, delivery_id::text, cause, description_enc, reported_by_user_id::text, created_at
    FROM app.cur_exception_report WHERE id = $1::uuid`);

/** §6.5: how many of the given evidence ids are EXCEPTION slots of the delivery. */
export const countExceptionEvidence = defineSql<[readonly string[], string], { n: number }>(`
  SELECT count(*)::int AS n FROM app.cur_evidence
   WHERE id = ANY($1::uuid[]) AND delivery_id = $2::uuid AND stage = 'EXCEPTION'`);

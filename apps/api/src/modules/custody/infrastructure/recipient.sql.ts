// Custody statements of P6-07 (custody spec §10; schema §3.4, §8.1): the recipient link lookup, the recipient OTP
// (supersede pattern, as `idn_otp_challenge`), the recipient session and the recipient report. Tokens, session secrets
// and codes are bytes here (SHA-256, HMAC); plain values never reach SQL. Times are parameters from the clock.
import type { RecipientOtpPurpose, RecipientReportType } from '@goparcel/contracts';
import { defineSql } from '../../../platform/db/index.js';
import type { DeliveryRow } from './delivery.sql.js';

const DELIVERY_COLUMNS = `
  id::text, booking_id::text, shipment_id::text, trip_id::text, sender_id::text, traveler_id::text, status,
  pickup_stop_id::text, delivery_stop_id::text, expected_arrival_at, terminal_at, recipient_link_expires_at,
  early_delivery_flag`;

/** §10: the delivery of a link (`recipient_token_hash` UNIQUE). $1 SHA-256 of the token. */
export const deliveryByTokenHash = defineSql<[Buffer], DeliveryRow>(`
  SELECT ${DELIVERY_COLUMNS} FROM app.cur_delivery WHERE recipient_token_hash = $1`);

export interface RecipientOtpRow {
  id: string;
  created_at: Date;
  expires_at: Date;
  attempts: number;
  max_attempts: number;
  consumed_at: Date | null;
  locked_at: Date | null;
  superseded_at: Date | null;
}

const OTP_COLUMNS = `
  id::text, created_at, expires_at, attempts, max_attempts, consumed_at, locked_at, superseded_at`;

/** The open OTP of `(delivery, purpose)` (at most one: partial unique `cur_recipient_otp_one_open_key`). */
export const openRecipientOtp = defineSql<[string, RecipientOtpPurpose], RecipientOtpRow>(`
  SELECT ${OTP_COLUMNS} FROM app.cur_recipient_otp
   WHERE delivery_id = $1::uuid AND purpose = $2
     AND consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL`);

/** One OTP of the delivery and purpose by id (the `CODE_REGEN` step names it). */
export const recipientOtpById = defineSql<[string, string, RecipientOtpPurpose], RecipientOtpRow>(`
  SELECT ${OTP_COLUMNS} FROM app.cur_recipient_otp
   WHERE id = $1::uuid AND delivery_id = $2::uuid AND purpose = $3`);

/** The newest OTP of `(delivery, purpose)`, whatever its state (decides the error of a `VIEW` verify). */
export const latestRecipientOtp = defineSql<[string, RecipientOtpPurpose], RecipientOtpRow>(`
  SELECT ${OTP_COLUMNS} FROM app.cur_recipient_otp
   WHERE delivery_id = $1::uuid AND purpose = $2
   ORDER BY created_at DESC, id DESC LIMIT 1`);

/** `CFG-OTP-RATE-LIMIT` per delivery: OTPs (both purposes) created since $2. */
export const recipientOtpsSince = defineSql<[string, Date], { n: number }>(`
  SELECT count(*)::int AS n FROM app.cur_recipient_otp WHERE delivery_id = $1::uuid AND created_at > $2::timestamptz`);

/** §10.2 step 1: the open OTP of `(delivery, purpose)` is superseded. $1 delivery, $2 purpose, $3 now. */
export const supersedeRecipientOtp = defineSql<[string, RecipientOtpPurpose, Date]>(`
  UPDATE app.cur_recipient_otp
     SET superseded_at = $3::timestamptz, updated_at = $3::timestamptz, version = version + 1
   WHERE delivery_id = $1::uuid AND purpose = $2
     AND consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL`);

/** $1 id, $2 now, $3 delivery, $4 purpose, $5 code_hmac (`otpHash(code, id)`), $6 expires_at, $7 max_attempts. */
export const insertRecipientOtp = defineSql<
  [string, Date, string, RecipientOtpPurpose, Buffer, Date, number]
>(`
  INSERT INTO app.cur_recipient_otp
    (id, created_at, updated_at, delivery_id, purpose, code_hmac, expires_at, max_attempts)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6::timestamptz, $7)`);

/** §10.2 step 2: the atomic consume. $1 id, $2 now, $3 code_hmac. */
export const consumeRecipientOtp = defineSql<[string, Date, Buffer], { id: string }>(`
  UPDATE app.cur_recipient_otp
     SET consumed_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid
     AND consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL
     AND attempts < max_attempts AND expires_at > $2::timestamptz AND code_hmac = $3
  RETURNING id::text`);

/** A wrong code, written after the 4xx rollback (`Idempotency.afterRollback`); the last allowed one locks. */
export const countWrongRecipientOtp = defineSql<[string, Date]>(`
  UPDATE app.cur_recipient_otp
     SET attempts = attempts + 1,
         locked_at = CASE WHEN attempts + 1 >= max_attempts THEN $2::timestamptz END,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid
     AND consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL
     AND attempts < max_attempts AND expires_at > $2::timestamptz`);

/** The send failed (synchronously or by delivery report; platform spec OP-10). $1 id, $2 now. */
export const markRecipientOtpDeliveryFailed = defineSql<[string, Date]>(`
  UPDATE app.cur_recipient_otp
     SET delivery_failed_at = COALESCE(delivery_failed_at, $2::timestamptz), updated_at = $2::timestamptz,
         version = version + 1
   WHERE id = $1::uuid`);

/** §10.2 step 2: a recipient session. $1 id, $2 now, $3 delivery, $4 session_hmac, $5 device_hash. */
export const insertRecipientSession = defineSql<[string, Date, string, Buffer, Buffer | null]>(`
  INSERT INTO app.cur_recipient_session (id, created_at, updated_at, delivery_id, session_hmac, device_hash)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5)`);

/** The live session of a cookie for this delivery (bound to one link: HAND-006 AC 1). $1 session_hmac, $2 delivery. */
export const liveRecipientSession = defineSql<[Buffer, string], { id: string }>(`
  SELECT id::text FROM app.cur_recipient_session
   WHERE session_hmac = $1 AND delivery_id = $2::uuid AND revoked_at IS NULL`);

/**
 * §10.6 (OP-7): one recipient report. $1 id, $2 now, $3 delivery, $4 session, $5 type, $6 description_enc,
 * $7 claimed_amount_paise.
 */
export const insertRecipientReport = defineSql<
  [string, Date, string, string, RecipientReportType, Buffer, number | null]
>(`
  INSERT INTO app.cur_recipient_report
    (id, created_at, delivery_id, session_id, type, description_enc, claimed_amount_paise)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4::uuid, $5, $6, $7)`);

export interface RecipientReportRow {
  id: string;
  created_at: Date;
  delivery_id: string;
  type: RecipientReportType;
  description_enc: Uint8Array;
  claimed_amount_paise: number | null;
}

export const recipientReportById = defineSql<[string], RecipientReportRow>(`
  SELECT id::text, created_at, delivery_id::text, type, description_enc, claimed_amount_paise
    FROM app.cur_recipient_report WHERE id = $1::uuid`);

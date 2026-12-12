// Raw SQL for recycled numbers, recovery, phone change, suspend and reinstate (access spec §9; schema §3.1, §3.5,
// §5.1, §5.2). Every time is a parameter from the injected clock (platform spec §3.2). Covered by
// test/access/recovery.test.ts.
import { defineSql } from '../../../platform/db/index.js';

/** Another live account on a number (§9.3: `PHONE_IN_USE`, OP-10). $1 phone_hmac, $2 own user_id. */
export const otherAccountOnPhone = defineSql<[Buffer, string], { id: string }>(`
  SELECT id::text AS id FROM app.idn_user
   WHERE phone_hmac = $1 AND status <> 'DELETED' AND id <> $2::uuid`);

/**
 * The match of a recovery or phone change (§9.3): the new number, and `phone_changed_at` for the payout hold
 * (money reads it, arch §8.1). The partial unique index refuses a number another live account took meanwhile.
 * $1 user_id, $2 now, $3 phone_enc, $4 phone_hmac, $5 phone_last4.
 */
export const replacePhone = defineSql<[string, Date, Buffer, Buffer, string]>(`
  UPDATE app.idn_user
     SET phone_enc = $3, phone_hmac = $4, phone_last4 = $5, phone_changed_at = $2::timestamptz,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status <> 'DELETED'`);

/**
 * PD-42 reset of the profile (§9.2): the personal fields only; language and preferences stay. $1 user_id, $2 now.
 */
export const resetProfilePersonalData = defineSql<[string, Date]>(`
  UPDATE app.usr_profile
     SET display_first_name = NULL, last_name_initial = NULL, email_enc = NULL, email_hmac = NULL,
         email_verified_at = NULL, emergency_contact_name_enc = NULL, emergency_contact_phone_enc = NULL,
         updated_at = $2::timestamptz, version = version + 1
   WHERE user_id = $1::uuid`);

/** PD-42 reset (§9.2, OP-7): the user's saved recipients are deleted. $1 user_id. */
export const deleteSavedRecipients = defineSql<[string], { id: string }>(`
  DELETE FROM app.usr_saved_recipient WHERE user_id = $1::uuid RETURNING id::text AS id`);

export interface StepChallengeRow {
  readonly purpose: string;
  readonly phone_hmac: Uint8Array;
  readonly user_id: string | null;
  readonly context_ref: string | null;
  readonly consumed_at: Date | null;
}

/** The challenge whose verify issued a step token (§9). $1 challenge id. */
export const stepChallenge = defineSql<[string], StepChallengeRow>(`
  SELECT purpose, phone_hmac, user_id::text AS user_id, context_ref, consumed_at
    FROM app.idn_otp_challenge WHERE id = $1::uuid`);

/**
 * Re-match attempts of one step token (§9.1 "one SUBMIT per step token"): `context_ref = 'step:<challengeId>'`.
 * $1 context_ref.
 */
export const stepAttempts = defineSql<[string], { id: string; status: string }>(`
  SELECT id::text AS id, status FROM app.kyc_attempt
   WHERE context_ref = $1 AND purpose <> 'KYC'
   ORDER BY created_at, id`);

/** The re-match attempt of a provider session (§9 `SUBMIT`), with its record's user. $1 provider_session_ref. */
export const rematchAttemptBySessionRef = defineSql<
  [string],
  { id: string; user_id: string; purpose: string; context_ref: string | null }
>(`
  SELECT a.id::text AS id, k.user_id::text AS user_id, a.purpose, a.context_ref
    FROM app.kyc_attempt a JOIN app.kyc_record k ON k.id = a.kyc_record_id
   WHERE a.provider_session_ref = $1 AND a.purpose <> 'KYC'`);

export interface UserStatusRow {
  readonly status: string;
  readonly status_reason: string | null;
}

/** The account status (§3.1), read after the caller locked the row. $1 user_id. */
export const userStatusById = defineSql<[string], UserStatusRow>(`
  SELECT status, status_reason FROM app.idn_user WHERE id = $1::uuid`);

/** A status change (§3.1), only from the status read under the lock. $1 user_id, $2 now, $3 from, $4 to, $5 reason. */
export const setUserStatus = defineSql<[string, Date, string, string, string | null]>(`
  UPDATE app.idn_user
     SET status = $4, status_reason = $5, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $3`);

/** Open restriction reasons, oldest first (§3.1 `status_reason` = the oldest open row's). $1 user_id. */
export const openRestrictionReasons = defineSql<[string], { reason: string }>(`
  SELECT reason FROM app.idn_restriction
   WHERE user_id = $1::uuid AND lifted_at IS NULL
   ORDER BY opened_at, id`);

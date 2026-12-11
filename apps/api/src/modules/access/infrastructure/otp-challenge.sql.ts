// Raw SQL on `idn_otp_challenge` (access spec §3.3, §4; schema §3.1, §5.5). Every time is a parameter from the
// injected clock (platform spec §3.2). Each statement is covered by test/access/otp.test.ts.
import { defineSql } from '../../../platform/db/index.js';

/** The open challenge of `(phone_hmac, purpose)`, for the resend cooldown (§4.1 step 3). $1 phone_hmac, $2 purpose. */
export const openChallengeCreatedAt = defineSql<[Buffer, string], { created_at: Date }>(`
  SELECT created_at FROM app.idn_otp_challenge
   WHERE phone_hmac = $1 AND purpose = $2
     AND consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL`);

/** Supersedes the open challenge of `(phone_hmac, purpose)` (§4.1 step 4; AUTH-001). $3 now. */
export const supersedeOpen = defineSql<[Buffer, string, Date]>(`
  UPDATE app.idn_otp_challenge
     SET superseded_at = $3::timestamptz, updated_at = $3::timestamptz, version = version + 1
   WHERE phone_hmac = $1 AND purpose = $2
     AND consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL`);

/**
 * The new challenge (§4.1 step 4). $1 id, $2 now, $3 phone_hmac, $4 purpose, $5 code_hmac, $6 expires_at,
 * $7 max_attempts, $8 ip_hmac, $9 device_hash, $10 user_id, $11 context_ref.
 */
export const insertChallenge = defineSql<
  [
    string,
    Date,
    Buffer,
    string,
    Buffer,
    Date,
    number,
    Buffer | null,
    Buffer | null,
    string | null,
    string | null,
  ]
>(`
  INSERT INTO app.idn_otp_challenge
    (id, created_at, updated_at, phone_hmac, purpose, code_hmac, expires_at, max_attempts,
     ip_hmac, device_hash, user_id, context_ref)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4, $5, $6::timestamptz, $7::smallint,
          $8, $9, $10::uuid, $11)`);

/** A synchronous send failure or a FAILED delivery report (§4.5, OP-5); the first failure time is kept. */
export const markDeliveryFailed = defineSql<[string, Date]>(`
  UPDATE app.idn_otp_challenge
     SET delivery_failed_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND delivery_failed_at IS NULL`);

export interface ConsumedRow {
  readonly id: string;
  readonly phone_hmac: Uint8Array;
  readonly purpose: string;
  readonly user_id: string | null;
  readonly context_ref: string | null;
}

/**
 * The one atomic consume (§4.2; arch §8.1; schema §3.1). $1 id, $2 purposes, $3 now, $4 code_hmac. When $5 is
 * true (contract `access.otp.consume`) the row must also belong to user $6 with context $7.
 */
export const consumeChallenge = defineSql<
  [string, string[], Date, Buffer, boolean, string | null, string | null],
  ConsumedRow
>(`
  UPDATE app.idn_otp_challenge
     SET consumed_at = $3::timestamptz, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND purpose = ANY($2::text[])
     AND consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL
     AND attempts < max_attempts AND expires_at > $3::timestamptz AND code_hmac = $4
     AND ($5::boolean IS FALSE OR (user_id = $6::uuid AND context_ref IS NOT DISTINCT FROM $7::text))
  RETURNING id::text AS id, phone_hmac, purpose, user_id::text AS user_id, context_ref`);

export interface ChallengeStateRow {
  readonly purpose: string;
  readonly user_id: string | null;
  readonly context_ref: string | null;
  readonly expires_at: Date;
  readonly consumed_at: Date | null;
  readonly locked_at: Date | null;
  readonly superseded_at: Date | null;
  readonly attempts: number;
  readonly max_attempts: number;
}

/** The one read that decides the error when the consume changed no row (§4.2). */
export const challengeState = defineSql<[string], ChallengeStateRow>(`
  SELECT purpose, user_id::text AS user_id, context_ref, expires_at, consumed_at, locked_at,
         superseded_at, attempts, max_attempts
    FROM app.idn_otp_challenge
   WHERE id = $1::uuid`);

/**
 * After-rollback hook of a wrong code (§4.2; platform spec §4.2): one more attempt, LOCKED at the limit. The
 * conditional UPDATE takes the row lock again itself. $1 id, $2 now.
 */
export const countWrongAttempt = defineSql<[string, Date]>(`
  UPDATE app.idn_otp_challenge
     SET attempts = attempts + 1,
         locked_at = CASE WHEN attempts + 1 >= max_attempts THEN $2::timestamptz END,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid
     AND consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL
     AND attempts < max_attempts AND expires_at > $2::timestamptz`);

/** Language of the account on this number, if any (§4.5: `usr_profile.language`). */
export const languageByPhone = defineSql<[Buffer], { language: string }>(`
  SELECT p.language
    FROM app.idn_user u JOIN app.usr_profile p ON p.user_id = u.id
   WHERE u.phone_hmac = $1 AND u.status <> 'DELETED'`);

export interface UserContactRow {
  readonly phone_enc: Uint8Array | null;
  readonly language: string | null;
}

/** The user's own number and language, for the contract purposes (§4.4). */
export const userContact = defineSql<[string], UserContactRow>(`
  SELECT u.phone_enc, p.language
    FROM app.idn_user u LEFT JOIN app.usr_profile p ON p.user_id = u.id
   WHERE u.id = $1::uuid AND u.status <> 'DELETED'`);

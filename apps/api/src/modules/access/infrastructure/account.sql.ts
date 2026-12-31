// Raw SQL for sign-up and login (access spec §2.1 "Rows created with an account", §4.3, §7.3; schema §3.1).
// Every time is a parameter from the injected clock (platform spec §3.2). Covered by test/access/sessions.test.ts.
import { defineSql } from '../../../platform/db/index.js';

export interface LoginAccountRow {
  readonly id: string;
  readonly status: string;
  /** `COALESCE(last_seen_at, created_at)`: the recycled-number rule (§4.3, PD-13, PD-42). */
  readonly last_active_at: Date;
  readonly display_first_name: string | null;
  /** A KYC face reference exists (§4.3 recycled number: the selfie step, else the PD-42 reset). */
  readonly has_face_reference: boolean;
  readonly phone_hmac: Uint8Array | null;
}

const LOGIN_ACCOUNT_COLUMNS = `u.id::text AS id, u.status,
  COALESCE(u.last_seen_at, u.created_at) AS last_active_at, p.display_first_name, u.phone_hmac,
  EXISTS (SELECT 1 FROM app.kyc_record k JOIN app.kyc_face_reference f ON f.kyc_record_id = k.id
           WHERE k.user_id = u.id) AS has_face_reference`;

/** The live account on a number, if any (§4.3). $1 phone_hmac. */
export const accountByPhone = defineSql<[Buffer], LoginAccountRow>(`
  SELECT ${LOGIN_ACCOUNT_COLUMNS}
    FROM app.idn_user u LEFT JOIN app.usr_profile p ON p.user_id = u.id
   WHERE u.phone_hmac = $1 AND u.status <> 'DELETED'`);

/** A live account by id (§9.1: the session after a recycled-number selfie). $1 user_id. */
export const accountById = defineSql<[string], LoginAccountRow>(`
  SELECT ${LOGIN_ACCOUNT_COLUMNS}
    FROM app.idn_user u LEFT JOIN app.usr_profile p ON p.user_id = u.id
   WHERE u.id = $1::uuid AND u.status <> 'DELETED'`);

/**
 * A new ACTIVE account (§2.1). A concurrent sign-up of the same number conflicts on the partial unique index
 * and inserts nothing; the caller then reads the other request's account. $1 id, $2 now, $3 phone_enc,
 * $4 phone_hmac, $5 phone_last4.
 */
export const insertUser = defineSql<[string, Date, Buffer, Buffer, string], { id: string }>(`
  INSERT INTO app.idn_user (id, created_at, updated_at, phone_enc, phone_hmac, phone_last4, status, last_seen_at)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4, $5, 'ACTIVE', $2::timestamptz)
  ON CONFLICT (phone_hmac) WHERE status <> 'DELETED' DO NOTHING
  RETURNING id::text AS id`);

/** The profile created with the account; first name NULL = profile incomplete (OP-6). $1 user_id, $2 now. */
export const insertProfile = defineSql<[string, Date]>(`
  INSERT INTO app.usr_profile (user_id, created_at, updated_at) VALUES ($1::uuid, $2::timestamptz, $2::timestamptz)`);

/** KYC NOT_STARTED with the account. $1 id, $2 user_id, $3 now. */
export const insertKycRecord = defineSql<[string, string, Date]>(`
  INSERT INTO app.kyc_record (id, user_id, created_at, updated_at)
  VALUES ($1::uuid, $2::uuid, $3::timestamptz, $3::timestamptz)`);

/** One accepted or declined legal text (§7.3; append-only). $1 id, $2 now, $3 user_id, $4 kind, $5 version, $6 accepted, $7 ip_hmac. */
export const insertConsent = defineSql<
  [string, Date, string, string, string, boolean, Buffer | null]
>(`
  INSERT INTO app.usr_consent (id, created_at, user_id, kind, version, accepted, ip_hmac)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5, $6, $7)`);

/** The latest consent row of each kind (§7.3 re-consent). $1 user_id. */
export const latestConsents = defineSql<
  [string],
  { kind: string; version: string; accepted: boolean }
>(`
  SELECT DISTINCT ON (kind) kind, version, accepted
    FROM app.usr_consent
   WHERE user_id = $1::uuid
   ORDER BY kind, created_at DESC, id DESC`);

/**
 * A state-event row (schema §1.3; access spec §3.1). $1 id, $2 now, $3 aggregate_id, $4 from_status,
 * $5 to_status, $6 cause, $7 actor_type, $8 actor_id, $9 request_id.
 */
export const insertUserStateEvent = defineSql<
  [string, Date, string, string | null, string, string, string, string | null, string]
>(`
  INSERT INTO app.idn_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, 'idn_user', $3::uuid, $4, $5, $6, $7, $8::uuid, $9)`);

/**
 * `access.markBeneficiaryChanged` (access spec §14; PD-56): a verified payout account was replaced, so the payout run
 * waits `CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE` from now (arch §8.1). $1 user_id, $2 now.
 */
export const markBeneficiaryChanged = defineSql<[string, Date], { id: string }>(`
  UPDATE app.idn_user
     SET beneficiary_changed_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status <> 'DELETED'
  RETURNING id::text AS id`);

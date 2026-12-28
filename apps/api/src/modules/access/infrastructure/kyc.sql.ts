// Raw SQL for KYC (access spec §2.1, §8; schema §5.8, §5.9). Every time is a parameter from the injected clock
// (platform spec §3.2). Covered by test/access/kyc.test.ts.
import { defineSql } from '../../../platform/db/index.js';

export interface KycRecordRow {
  readonly id: string;
  readonly user_id: string;
  readonly user_status: string;
  readonly status: string;
  readonly retries_used: number;
  readonly outcome_reason: string | null;
  readonly verified_at: Date | null;
  readonly reverify_requested_at: Date | null;
}

/** The user's KYC record with the account status. No row for an unknown or DELETED account. $1 user_id. */
export const kycRecordByUser = defineSql<[string], KycRecordRow>(`
  SELECT k.id::text AS id, k.user_id::text AS user_id, u.status AS user_status, k.status,
         k.retries_used::int AS retries_used, k.outcome_reason, k.verified_at, k.reverify_requested_at
    FROM app.kyc_record k JOIN app.idn_user u ON u.id = k.user_id
   WHERE k.user_id = $1::uuid AND u.status <> 'DELETED'`);

/** `access.getKycStatus` (access spec §14): the `kyc_v_kyc_status` read view. $1 user_id. */
export const kycStatusOfUser = defineSql<[string], { kyc_status: string }>(`
  SELECT kyc_status FROM app.kyc_v_kyc_status WHERE user_id = $1::uuid`);

/** `access.compareLegalName` (access spec §14, v1.7): the legal-name ciphertext of a VERIFIED record. $1 user_id. */
export const verifiedLegalName = defineSql<
  [string],
  { id: string; legal_name_enc: Buffer | null }
>(`
  SELECT id::text AS id, legal_name_enc FROM app.kyc_record WHERE user_id = $1::uuid AND status = 'VERIFIED'`);

/**
 * The record's status moves (`POST /kyc/sessions`, `requireReverify`), conditional on the status read under the
 * lock. $1 id, $2 now, $3 from, $4 to, $5 reverify_requested_at (kept when NULL is passed and `$6` is false),
 * $6 set reverify_requested_at.
 */
export const setKycStatus = defineSql<[string, Date, string, string, Date | null, boolean]>(`
  UPDATE app.kyc_record
     SET status = $4,
         reverify_requested_at = CASE WHEN $6::boolean THEN $5::timestamptz ELSE reverify_requested_at END,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $3`);

/**
 * The result of a KYC attempt (§8.3 steps 1 and 3): PENDING → VERIFIED | IN_REVIEW | REJECTED with the stored result. VERIFIED sets `verified_at` and clears
 * `reverify_requested_at`; REJECTED counts a retry. Fails with 23505 on `kyc_record_dedup_verified_key` when another
 * VERIFIED record holds the same dedup key. $1 id, $2 now, $3 status, $4 method, $5 legal_name_enc, $6 dob_enc,
 * $7 doc_type, $8 doc_last4, $9 provider, $10 provider_ref, $11 face_score_bp, $12 dedup_key_hmac,
 * $13 outcome_reason.
 */
export const writeKycOutcome = defineSql<
  [
    string,
    Date,
    string,
    string | null,
    Buffer | null,
    Buffer | null,
    string | null,
    string | null,
    string,
    string | null,
    number | null,
    Buffer | null,
    string | null,
  ]
>(`
  UPDATE app.kyc_record
     SET status = $3, method = $4, legal_name_enc = $5, dob_enc = $6, doc_type = $7, doc_last4 = $8,
         provider = $9, provider_ref = $10, face_score_bp = $11::int, dedup_key_hmac = $12, outcome_reason = $13,
         retries_used = retries_used + CASE WHEN $3 = 'REJECTED' THEN 1 ELSE 0 END,
         verified_at = CASE WHEN $3 = 'VERIFIED' THEN $2::timestamptz ELSE verified_at END,
         reverify_requested_at = CASE WHEN $3 = 'VERIFIED' THEN NULL ELSE reverify_requested_at END,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING'`);

/**
 * A state-event row of the KYC record (schema §1.3; access spec §3.5). $1 id, $2 now, $3 kyc_record id, $4 from,
 * $5 to, $6 cause, $7 actor_type, $8 actor_id, $9 request_id.
 */
export const insertKycStateEvent = defineSql<
  [string, Date, string, string | null, string, string, string, string | null, string]
>(`
  INSERT INTO app.kyc_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, 'kyc_record', $3::uuid, $4, $5, $6, $7, $8::uuid, $9)`);

export interface KycAttemptRow {
  readonly id: string;
  readonly kyc_record_id: string;
  readonly user_id: string;
  readonly purpose: string;
  readonly context_ref: string | null;
  readonly provider_session_ref: string | null;
  readonly status: string;
}

/** An attempt with its record's user. $1 attempt id. */
export const kycAttemptById = defineSql<[string], KycAttemptRow>(`
  SELECT a.id::text AS id, a.kyc_record_id::text AS kyc_record_id, k.user_id::text AS user_id, a.purpose,
         a.context_ref, a.provider_session_ref, a.status
    FROM app.kyc_attempt a JOIN app.kyc_record k ON k.id = a.kyc_record_id
   WHERE a.id = $1::uuid`);

/**
 * A new attempt, STARTED (§3.6). $1 id, $2 now, $3 kyc_record_id, $4 purpose, $5 context_ref,
 * $6 provider_session_ref.
 */
export const insertKycAttempt = defineSql<[string, Date, string, string, string | null, string]>(`
  INSERT INTO app.kyc_attempt
    (id, created_at, updated_at, kyc_record_id, purpose, context_ref, provider_session_ref, status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6, 'STARTED')`);

/** Open KYC attempts of a record → ERROR when a new session starts (§3.6, §8.2). $1 kyc_record_id, $2 now. */
export const abandonOpenKycAttempts = defineSql<[string, Date]>(`
  UPDATE app.kyc_attempt
     SET status = 'ERROR', failure_reason = 'ABANDONED', updated_at = $2::timestamptz, version = version + 1
   WHERE kyc_record_id = $1::uuid AND purpose = 'KYC' AND status IN ('STARTED', 'SUBMITTED')`);

/**
 * An open attempt → its final status (§3.6), once. $1 id, $2 now, $3 status, $4 face_score_bp, $5 failure_reason.
 */
export const finishKycAttempt = defineSql<[string, Date, string, number | null, string | null]>(`
  UPDATE app.kyc_attempt
     SET status = $3, face_score_bp = $4::int, failure_reason = $5, completed_at = $2::timestamptz,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status IN ('STARTED', 'SUBMITTED')`);

/** The earliest other record that produced the same duplicate signal (§8.3 step 2). $1 type, $2 hmac, $3 own id. */
export const dedupSignalMatch = defineSql<[string, Buffer, string], { kyc_record_id: string }>(`
  SELECT kyc_record_id::text AS kyc_record_id
    FROM app.kyc_dedup_signal
   WHERE signal_type = $1 AND signal_hmac = $2 AND kyc_record_id <> $3::uuid
   ORDER BY created_at, id
   LIMIT 1`);

/** The VERIFIED record holding a dedup key, other than this one. $1 dedup_key_hmac, $2 own id. */
export const verifiedDedupHolder = defineSql<[Buffer, string], { id: string }>(`
  SELECT id::text AS id FROM app.kyc_record
   WHERE dedup_key_hmac = $1 AND status = 'VERIFIED' AND id <> $2::uuid`);

/** One duplicate signal (append-only). $1 id, $2 now, $3 kyc_record_id, $4 type, $5 hmac, $6 matched record. */
export const insertDedupSignal = defineSql<[string, Date, string, string, Buffer, string | null]>(`
  INSERT INTO app.kyc_dedup_signal (id, created_at, kyc_record_id, signal_type, signal_hmac, matched_kyc_record_id)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5, $6::uuid)`);

/**
 * The face reference for re-match (arch §8.12): one per record, replaced by a re-verification. $1 id, $2 now,
 * $3 kyc_record_id, $4 provider_template_ref.
 */
export const upsertFaceTemplate = defineSql<[string, Date, string, string]>(`
  INSERT INTO app.kyc_face_reference (id, created_at, updated_at, kyc_record_id, kind, provider_template_ref)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, 'PROVIDER_TEMPLATE', $4)
  ON CONFLICT (kyc_record_id) DO UPDATE
    SET kind = 'PROVIDER_TEMPLATE', provider_template_ref = EXCLUDED.provider_template_ref,
        image_object_key = NULL, updated_at = EXCLUDED.updated_at,
        version = app.kyc_face_reference.version + 1`);

/** The face reference of a user's record (§8.6). $1 user_id. */
export const faceReferenceByUser = defineSql<
  [string],
  {
    kyc_record_id: string;
    kyc_status: string;
    kind: string | null;
    provider_template_ref: string | null;
    image_object_key: string | null;
  }
>(`
  SELECT k.id::text AS kyc_record_id, k.status AS kyc_status, f.kind, f.provider_template_ref, f.image_object_key
    FROM app.kyc_record k
    JOIN app.idn_user u ON u.id = k.user_id
    LEFT JOIN app.kyc_face_reference f ON f.kyc_record_id = k.id
   WHERE k.user_id = $1::uuid AND u.status <> 'DELETED'`);

/** The name from the verified legal name (§7.1, §8.3). $1 user_id, $2 now, $3 first name, $4 last-name initial. */
export const setNameFromKyc = defineSql<[string, Date, string, string | null]>(`
  UPDATE app.usr_profile
     SET display_first_name = $3, last_name_initial = $4, updated_at = $2::timestamptz, version = version + 1
   WHERE user_id = $1::uuid`);

// --- KYC-002 manual review (access spec §8.7; backoffice spec §8, P3-10a) ----------------------------------

export interface KycReviewRow {
  readonly id: string;
  readonly user_id: string;
  readonly status: string;
  readonly method: string | null;
  readonly face_score_bp: number | null;
  readonly doc_type: string | null;
  readonly doc_last4: string | null;
  readonly duplicate_matches: number;
  readonly in_review_since: Date;
  readonly cause: string;
}

const REVIEW_COLUMNS = `k.id::text AS id, k.user_id::text AS user_id, k.status, k.method, k.face_score_bp,
  k.doc_type, k.doc_last4,
  (SELECT count(*)::int FROM app.kyc_dedup_signal d
    WHERE d.kyc_record_id = k.id AND d.matched_kyc_record_id IS NOT NULL) AS duplicate_matches,
  e.created_at AS in_review_since, e.cause`;

/** The latest move to IN_REVIEW of a record: when it entered the queue and why (state-event cause). */
const LAST_IN_REVIEW = `JOIN LATERAL (
    SELECT created_at, cause FROM app.kyc_state_event
     WHERE aggregate_type = 'kyc_record' AND aggregate_id = k.id AND to_status = 'IN_REVIEW'
     ORDER BY created_at DESC, id DESC LIMIT 1) e ON true`;

/** `kyc.listInReview` (§8.7): IN_REVIEW records, oldest first, keyset after ($1, $2). $3 limit. No names. */
export const kycInReview = defineSql<[Date | null, string | null, number], KycReviewRow>(`
  SELECT ${REVIEW_COLUMNS}
    FROM app.kyc_record k
    JOIN app.idn_user u ON u.id = k.user_id AND u.status <> 'DELETED'
    ${LAST_IN_REVIEW}
   WHERE k.status = 'IN_REVIEW'
     AND ($1::timestamptz IS NULL OR (e.created_at, k.id) > ($1::timestamptz, $2::uuid))
   ORDER BY e.created_at, k.id
   LIMIT $3`);

/** Queue counts (§8.7): IN_REVIEW records, and those in review since before `$1` (past the SLA). */
export const kycInReviewCounts = defineSql<
  [Date],
  { in_review: number; overdue: number; oldest: Date | null }
>(`
  SELECT count(*)::int AS in_review,
         count(*) FILTER (WHERE e.created_at < $1::timestamptz)::int AS overdue,
         min(e.created_at) AS oldest
    FROM app.kyc_record k
    JOIN app.idn_user u ON u.id = k.user_id AND u.status <> 'DELETED'
    ${LAST_IN_REVIEW}
   WHERE k.status = 'IN_REVIEW'`);

export interface KycReviewDetailRow extends KycReviewRow {
  readonly legal_name_enc: Buffer | null;
  readonly dob_enc: Buffer | null;
  readonly provider: string | null;
  readonly provider_ref: string | null;
  readonly retries_used: number;
  readonly dedup_key_hmac: Buffer | null;
  readonly reverify_requested_at: Date | null;
}

/** `kyc.getForReview` / `kyc.decideReview` (§8.7): a record that was ever IN_REVIEW. $1 kyc_record id. */
export const kycReviewRecord = defineSql<[string], KycReviewDetailRow>(`
  SELECT ${REVIEW_COLUMNS}, k.legal_name_enc, k.dob_enc, k.provider, k.provider_ref,
         k.retries_used::int AS retries_used, k.dedup_key_hmac, k.reverify_requested_at
    FROM app.kyc_record k
    JOIN app.idn_user u ON u.id = k.user_id AND u.status <> 'DELETED'
    ${LAST_IN_REVIEW}
   WHERE k.id = $1::uuid`);

/** The record's KYC attempts, oldest first (§8.7 attempt history). $1 kyc_record id. */
export const kycAttemptsOfRecord = defineSql<
  [string],
  {
    id: string;
    status: string;
    face_score_bp: number | null;
    failure_reason: string | null;
    context_ref: string | null;
    created_at: Date;
    completed_at: Date | null;
  }
>(`
  SELECT id::text, status, face_score_bp, failure_reason, context_ref, created_at, completed_at
    FROM app.kyc_attempt
   WHERE kyc_record_id = $1::uuid AND purpose = 'KYC'
   ORDER BY created_at, id`);

/**
 * Duplicate signals of a record with the matched record's masked facts (§8.7: status, `doc_last4`, created date; no
 * name), plus another VERIFIED record holding the same dedup key. $1 kyc_record id.
 */
export const kycDuplicatesOfRecord = defineSql<
  [string],
  {
    kyc_record_id: string;
    signal_type: string;
    status: string;
    doc_last4: string | null;
    created_at: Date;
  }
>(`
  SELECT DISTINCT ON (m.id) m.id::text AS kyc_record_id, x.signal_type, m.status, m.doc_last4, m.created_at
    FROM (
      SELECT d.matched_kyc_record_id AS matched, d.signal_type, 0 AS pref
        FROM app.kyc_dedup_signal d
       WHERE d.kyc_record_id = $1::uuid AND d.matched_kyc_record_id IS NOT NULL
      UNION ALL
      SELECT v.id, 'DEDUP_KEY', 1
        FROM app.kyc_record k JOIN app.kyc_record v
          ON v.dedup_key_hmac = k.dedup_key_hmac AND v.status = 'VERIFIED' AND v.id <> k.id
       WHERE k.id = $1::uuid AND k.dedup_key_hmac IS NOT NULL
    ) x
    JOIN app.kyc_record m ON m.id = x.matched
   ORDER BY m.id, x.pref`);

/**
 * IN_REVIEW → VERIFIED by staff (§8.7 APPROVE): `verified_at`, the deciding staff member, `reverify_requested_at`
 * cleared; the legal name, birth date and dedup key are written when staff supplied them (NULL keeps the stored
 * value). Fails with 23505 when another VERIFIED record holds the dedup key. $1 id, $2 now, $3 staff,
 * $4 legal_name_enc, $5 dob_enc, $6 dedup_key_hmac.
 */
export const approveKycReview = defineSql<
  [string, Date, string, Buffer | null, Buffer | null, Buffer | null],
  { id: string }
>(`
  UPDATE app.kyc_record
     SET status = 'VERIFIED', verified_at = $2::timestamptz, decided_by_staff_id = $3::uuid,
         legal_name_enc = COALESCE($4, legal_name_enc), dob_enc = COALESCE($5, dob_enc),
         dedup_key_hmac = COALESCE($6, dedup_key_hmac), outcome_reason = NULL, reverify_requested_at = NULL,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'IN_REVIEW'
  RETURNING id::text`);

/**
 * IN_REVIEW → REJECTED by staff (§8.7 REJECT, REQUEST_RESUBMISSION): `outcome_reason` and the new `retries_used`.
 * $1 id, $2 now, $3 staff, $4 outcome_reason, $5 retries_used.
 */
export const rejectKycReview = defineSql<[string, Date, string, string, number], { id: string }>(`
  UPDATE app.kyc_record
     SET status = 'REJECTED', decided_by_staff_id = $3::uuid, outcome_reason = $4, retries_used = $5,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'IN_REVIEW'
  RETURNING id::text`);

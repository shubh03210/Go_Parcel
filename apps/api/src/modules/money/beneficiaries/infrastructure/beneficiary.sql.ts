// SQL of beneficiaries (money spec §12; schema §6.1). `pay_beneficiary` takes no lock rank: every change is a
// single-row conditional UPDATE (money spec §3, arch §7.2). Details and the name at the bank are ciphertexts.
import { defineSql } from '../../../../platform/db/index.js';

export interface BeneficiaryRow {
  readonly id: string;
  readonly person_id: string;
  readonly kind: string;
  readonly details_enc: Uint8Array | null;
  readonly masked: string;
  readonly name_match_bp: number | null;
  readonly payee_ref: string | null;
  readonly status: string;
  readonly verified_at: Date | null;
}

const COLUMNS = `id::text AS id, person_id::text AS person_id, kind, details_enc, masked, name_match_bp, payee_ref,
       status, verified_at`;

/** $1 id. */
export const beneficiaryById = defineSql<[string], BeneficiaryRow>(`
  SELECT ${COLUMNS} FROM app.pay_beneficiary WHERE id = $1::uuid`);

/** The person's VERIFIED account (at most one, partial unique index). $1 person_id. */
export const verifiedOfPerson = defineSql<[string], BeneficiaryRow>(`
  SELECT ${COLUMNS} FROM app.pay_beneficiary WHERE person_id = $1::uuid AND status = 'VERIFIED'`);

/** The person's newest PENDING account (also one in name review). $1 person_id. */
export const latestPendingOfPerson = defineSql<[string], BeneficiaryRow>(`
  SELECT ${COLUMNS} FROM app.pay_beneficiary WHERE person_id = $1::uuid AND status = 'PENDING'
   ORDER BY created_at DESC, id DESC LIMIT 1`);

/**
 * PENDING accounts a new start supersedes (money spec §12.1 step 1): those not in name review (`name_match_bp` NULL),
 * whose OTP and selfie steps cannot be resumed. $1 person_id.
 */
export const supersededPending = defineSql<[string], { id: string }>(`
  SELECT id::text AS id FROM app.pay_beneficiary
   WHERE person_id = $1::uuid AND status = 'PENDING' AND name_match_bp IS NULL`);

/** $1 id, $2 now, $3 person_id, $4 kind, $5 details_enc, $6 masked. */
export const insertBeneficiary = defineSql<[string, Date, string, string, Buffer, string]>(`
  INSERT INTO app.pay_beneficiary (id, created_at, updated_at, person_id, kind, details_enc, masked, status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6, 'PENDING')`);

/** PENDING → FAILED. $1 id, $2 now. */
export const failBeneficiary = defineSql<[string, Date], { id: string }>(`
  UPDATE app.pay_beneficiary SET status = 'FAILED', updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING'
  RETURNING id::text AS id`);

/** Name mismatch: stays PENDING with the name at the bank and `name_match_bp = 0`. $1 id, $2 now, $3 name_at_bank_enc. */
export const markNameReview = defineSql<[string, Date, Buffer], { id: string }>(`
  UPDATE app.pay_beneficiary
     SET name_at_bank_enc = $3, name_match_bp = 0, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING' AND name_match_bp IS NULL
  RETURNING id::text AS id`);

/** VERIFIED → REPLACED. $1 id, $2 now. */
export const replaceBeneficiary = defineSql<[string, Date], { id: string }>(`
  UPDATE app.pay_beneficiary
     SET status = 'REPLACED', replaced_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'VERIFIED'
  RETURNING id::text AS id`);

/**
 * PENDING → VERIFIED (name matched). $1 id, $2 now, $3 name_at_bank_enc, $4 provider_ref, $5 payee_ref.
 */
export const verifyBeneficiary = defineSql<
  [string, Date, Buffer, string | null, string | null],
  { id: string }
>(`
  UPDATE app.pay_beneficiary
     SET status = 'VERIFIED', verified_at = $2::timestamptz, name_at_bank_enc = $3, name_match_bp = 10000,
         provider_ref = $4, payee_ref = $5, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING' AND name_match_bp IS NULL
  RETURNING id::text AS id`);

/** Serialises the activations of one person (two accounts verified at once; the partial unique index backs it). */
export const lockPersonBeneficiaries = defineSql<[string], { locked: number }>(
  `SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('money.beneficiary:' || $1::text))`,
);

/** `beneficiary_changed_at` from the access read view `idn_v_user_status` (arch §8.1). $1 user_id. */
export const beneficiaryChangedAt = defineSql<[string], { beneficiary_changed_at: Date | null }>(`
  SELECT beneficiary_changed_at FROM app.idn_v_user_status WHERE user_id = $1::uuid`);

/**
 * `anonymiseSubject` (money spec §19; schema §10): ciphertexts nulled, the masked copy reduced to `****`. $1 person_id,
 * $2 now.
 */
export const anonymiseBeneficiaries = defineSql<[string, Date], { id: string }>(`
  UPDATE app.pay_beneficiary
     SET details_enc = NULL, name_at_bank_enc = NULL, masked = '****', updated_at = $2::timestamptz,
         version = version + 1
   WHERE person_id = $1::uuid AND (details_enc IS NOT NULL OR name_at_bank_enc IS NOT NULL OR masked <> '****')
  RETURNING id::text AS id`);

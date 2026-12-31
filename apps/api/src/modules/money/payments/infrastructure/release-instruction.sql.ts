// Release instructions (money spec §9; schema §6.1 `pay_release_instruction`; P5-06a): the row, the conditional
// transitions, the retry that moves to a new attempt and reference, the lookup of a `release:` reference of any
// attempt, the due lists of `money.sweep-release-instructions` (due index `pay_release_instruction_due_idx`) and
// `money.poll-pending`, and the `RETRIES_EXHAUSTED` item (OP-6). Time is a parameter from the injected clock
// (platform spec §3.2).
import type { ReleaseInstructionKind, ReleaseInstructionStatus } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface ReleaseInstructionRow {
  id: string;
  ref: string;
  kind: ReleaseInstructionKind;
  booking_id: string | null;
  payout_id: string | null;
  amount_paise: number;
  attempt_no: number;
  status: ReleaseInstructionStatus;
  submitted_at: Date | null;
  provider_ref: string | null;
}

const COLUMNS = `id::text, ref, kind, booking_id::text, payout_id::text, amount_paise, attempt_no, status,
  submitted_at, provider_ref`;

export const releaseInstructionById = defineSql<[string], ReleaseInstructionRow>(`
  SELECT ${COLUMNS} FROM app.pay_release_instruction WHERE id = $1::uuid`);

/**
 * The instruction a `release:` reference of any attempt names (money spec §9.1): `release:<owner>:<kind>` (attempt 1)
 * or `release:<owner>:<kind>:<n>`, the owner being the booking (PLATFORM_SHARE, RETAINED) or the payout (DEDUCTIONS).
 * $1 owner id, $2 kind.
 */
export const releaseInstructionByOwner = defineSql<
  [string, ReleaseInstructionKind],
  { id: string }
>(`
  SELECT id::text FROM app.pay_release_instruction
   WHERE kind = $2 AND (CASE WHEN $2 = 'DEDUCTIONS' THEN payout_id ELSE booking_id END) = $1::uuid
   ORDER BY created_at LIMIT 1`);

/**
 * The conditional status change (money spec §3): from `$2` only. $1 id, $2 from, $3 to, $4 now, $5 submitted_at,
 * $6 provider ref, $7 resolved_at (each kept when NULL). Zero rows = lost race.
 */
export const transitionReleaseInstruction = defineSql<
  [
    string,
    ReleaseInstructionStatus,
    ReleaseInstructionStatus,
    Date,
    Date | null,
    string | null,
    Date | null,
  ],
  { id: string }
>(`
  UPDATE app.pay_release_instruction
     SET status = $3, updated_at = $4::timestamptz, version = version + 1,
         submitted_at = COALESCE($5::timestamptz, submitted_at),
         provider_ref = COALESCE($6, provider_ref),
         resolved_at = COALESCE($7::timestamptz, resolved_at)
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/**
 * The retry (money spec §9): FAILED → SUBMITTED with the next attempt and its reference
 * `release:<owner>:<kind>:<n + 1>`, from attempt `$3` only. $1 id, $2 now. Zero rows = another worker retried first.
 */
export const retryReleaseInstruction = defineSql<
  [string, Date, number],
  { ref: string; attempt_no: number }
>(`
  UPDATE app.pay_release_instruction
     SET status = 'SUBMITTED', attempt_no = attempt_no + 1,
         ref = 'release:' || COALESCE(booking_id, payout_id)::text || ':' || kind || ':' || (attempt_no + 1),
         submitted_at = $2::timestamptz, provider_ref = NULL, resolved_at = NULL,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'FAILED' AND attempt_no = $3
  RETURNING ref, attempt_no`);

/** The provider's id of the current reference, kept once (status unchanged). $1 id, $2 ref, $3 provider id, $4 now. */
export const setReleaseProviderRef = defineSql<[string, string, string, Date]>(`
  UPDATE app.pay_release_instruction SET provider_ref = $3, updated_at = $4::timestamptz, version = version + 1
   WHERE id = $1::uuid AND ref = $2 AND provider_ref IS NULL`);

/**
 * `money.sweep-release-instructions` (§9): UNKNOWN instructions, and FAILED ones with attempts left (`attempt_no <
 * $1`); terminal rows drop out.
 */
export const dueReleaseInstructionIds = defineSql<[number, number], { id: string }>(`
  SELECT id::text FROM app.pay_release_instruction
   WHERE status = 'UNKNOWN' OR (status = 'FAILED' AND attempt_no < $1)
   ORDER BY submitted_at NULLS FIRST LIMIT $2`);

/** `money.poll-pending` (§6.5, §9.1): SUBMITTED instructions submitted before $1, oldest first. */
export const dueSubmittedReleaseIds = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.pay_release_instruction
   WHERE status = 'SUBMITTED' AND submitted_at <= $1::timestamptz
   ORDER BY submitted_at LIMIT $2`);

/** UNKNOWN instructions, oldest first (the money UNKNOWN alert and gauge, §7.5, §9). */
export const unknownReleaseInstructions = defineSql<
  [number],
  { id: string; submitted_at: Date | null }
>(`
  SELECT id::text, submitted_at FROM app.pay_release_instruction WHERE status = 'UNKNOWN'
   ORDER BY submitted_at NULLS FIRST LIMIT $1`);

/**
 * The `RETRIES_EXHAUSTED` item of an instruction's last failure (money spec §9, OP-6). $1 id, $2 now, $3 run date
 * (IST), $4 last ref, $5 amount, $6 booking, $7 instruction. Empty result = already open for that ref.
 */
export const insertReleaseRetriesExhaustedItem = defineSql<
  [string, Date, string, string, number, string | null, string],
  { id: string }
>(`
  INSERT INTO app.pay_reconciliation_item
    (id, created_at, updated_at, run_date, type, provider_ref, expected_paise, booking_id, target_type, target_id,
     status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::date, 'RETRIES_EXHAUSTED', $4, $5, $6::uuid,
    'RELEASE_INSTRUCTION', $7::uuid, 'OPEN')
  ON CONFLICT ("type", "provider_ref") WHERE "status" = 'OPEN' DO NOTHING
  RETURNING id::text`);

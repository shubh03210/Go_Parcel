// Refunds (money spec §7; schema §6.1 `pay_refund`; P5-05): the row with the provider payment id it refunds, the
// conditional transitions, the retry that moves to a new attempt and reference, the due lists of `money.poll-pending`
// and `money.resolve-unknown` (due index `pay_refund_due_idx`) and the `RETRIES_EXHAUSTED` item (OP-6). Time is a
// parameter from the injected clock (platform spec §3.2).
import type { RefundKind, RefundStatus } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface RefundRow {
  id: string;
  payment_attempt_id: string | null;
  dues_payment_link_id: string | null;
  booking_id: string | null;
  kind: RefundKind;
  amount_paise: number;
  ref: string;
  attempt_no: number;
  status: RefundStatus;
  submitted_at: Date | null;
  provider_refund_id: string | null;
  payer_person_id: string | null;
  /** The provider payment the refund returns: the attempt's, or the dues link's (P5-07). */
  provider_payment_id: string | null;
}

export const refundById = defineSql<[string], RefundRow>(`
  SELECT r.id::text, r.payment_attempt_id::text, r.dues_payment_link_id::text, r.booking_id::text, r.kind,
         r.amount_paise, r.ref, r.attempt_no, r.status, r.submitted_at, r.provider_refund_id,
         r.payer_person_id::text, COALESCE(a.provider_payment_id, l.provider_payment_id) AS provider_payment_id
    FROM app.pay_refund r LEFT JOIN app.pay_payment_attempt a ON a.id = r.payment_attempt_id
    LEFT JOIN app.pay_dues_payment_link l ON l.id = r.dues_payment_link_id
   WHERE r.id = $1::uuid`);

/**
 * A refund REQUESTED, `refund:<id>:1` (money spec §7.1). $1 id, $2 now, $3 attempt, $4 booking, $5 kind, $6 amount,
 * $7 reason, $8 actor type, $9 actor id, $10 approval, $11 payer.
 */
export const insertRefund = defineSql<
  [
    string,
    Date,
    string,
    string,
    RefundKind,
    number,
    string,
    string,
    string | null,
    string | null,
    string | null,
  ]
>(`
  INSERT INTO app.pay_refund
    (id, created_at, updated_at, payment_attempt_id, booking_id, kind, amount_paise, reason, ref, attempt_no, status,
     requested_by_actor_type, requested_by_actor_id, approval_id, payer_person_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4::uuid, $5, $6, $7, 'refund:' || $1::text || ':1',
    1, 'REQUESTED', $8, $9::uuid, $10::uuid, $11::uuid)`);

/**
 * The attempt's refunds that still hold (or will move) money: all but the terminal FAILED ones (`attempt_no` at
 * `$2` = CFG-REFUND-RETRIES). $1 attempt.
 */
export const heldRefundsOfAttempt = defineSql<[string, number], { total: string }>(`
  SELECT COALESCE(SUM(amount_paise), 0)::text AS total FROM app.pay_refund
   WHERE payment_attempt_id = $1::uuid AND NOT (status = 'FAILED' AND attempt_no >= $2)`);

/**
 * The conditional status change (money spec §3): from `$2` only. $1 id, $2 from, $3 to, $4 now, $5 submitted_at,
 * $6 provider refund id, $7 failure reason (each kept when NULL). Zero rows = lost race.
 */
export const transitionRefund = defineSql<
  [string, RefundStatus, RefundStatus, Date, Date | null, string | null, string | null],
  { id: string }
>(`
  UPDATE app.pay_refund
     SET status = $3, updated_at = $4::timestamptz, version = version + 1,
         submitted_at = COALESCE($5::timestamptz, submitted_at),
         provider_refund_id = COALESCE($6, provider_refund_id),
         failure_reason = COALESCE($7, failure_reason)
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/**
 * The retry (money spec §7.4): FAILED → SUBMITTED with the next attempt and its reference `refund:<id>:<n + 1>`, from
 * attempt `$3` only. $1 id, $2 now. Zero rows = another worker retried first.
 */
export const retryRefund = defineSql<[string, Date, number], { ref: string; attempt_no: number }>(`
  UPDATE app.pay_refund
     SET status = 'SUBMITTED', attempt_no = attempt_no + 1, ref = 'refund:' || id::text || ':' || (attempt_no + 1),
         submitted_at = $2::timestamptz, provider_refund_id = NULL, failure_reason = NULL,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'FAILED' AND attempt_no = $3
  RETURNING ref, attempt_no`);

/** The provider's id of the current reference, kept once (status unchanged). $1 id, $2 ref, $3 provider id, $4 now. */
export const setProviderRefundId = defineSql<[string, string, string, Date]>(`
  UPDATE app.pay_refund SET provider_refund_id = $3, updated_at = $4::timestamptz, version = version + 1
   WHERE id = $1::uuid AND ref = $2 AND provider_refund_id IS NULL`);

/** `money.poll-pending` (§6.5): SUBMITTED refunds submitted before $1, oldest first. */
export const dueSubmittedRefundIds = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.pay_refund
   WHERE status = 'SUBMITTED' AND submitted_at <= $1::timestamptz
   ORDER BY submitted_at LIMIT $2`);

/** `money.resolve-unknown` (§7.5, OP-6): UNKNOWN refunds, and FAILED ones with attempts left (`attempt_no < $1`). */
export const dueResolveRefundIds = defineSql<[number, number], { id: string }>(`
  SELECT id::text FROM app.pay_refund
   WHERE status = 'UNKNOWN' OR (status = 'FAILED' AND attempt_no < $1)
   ORDER BY submitted_at NULLS FIRST LIMIT $2`);

/** UNKNOWN refunds, oldest first (the alert and the gauge, §7.5). */
export const unknownRefunds = defineSql<[number], { id: string; submitted_at: Date | null }>(`
  SELECT id::text, submitted_at FROM app.pay_refund WHERE status = 'UNKNOWN'
   ORDER BY submitted_at NULLS FIRST LIMIT $1`);

/**
 * The `RETRIES_EXHAUSTED` item of a refund's last failure (money spec §7.4, OP-6). $1 id, $2 now, $3 run date (IST),
 * $4 last ref, $5 amount, $6 booking, $7 refund. Empty result = already open for that ref.
 */
export const insertRetriesExhaustedItem = defineSql<
  [string, Date, string, string, number, string | null, string],
  { id: string }
>(`
  INSERT INTO app.pay_reconciliation_item
    (id, created_at, updated_at, run_date, type, provider_ref, expected_paise, booking_id, target_type, target_id,
     status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::date, 'RETRIES_EXHAUSTED', $4, $5, $6::uuid, 'REFUND',
    $7::uuid, 'OPEN')
  ON CONFLICT ("type", "provider_ref") WHERE "status" = 'OPEN' DO NOTHING
  RETURNING id::text`);

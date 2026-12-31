// Payment attempts, their state events, provider-call log rows, automatic refunds and reconciliation items (money
// spec §6, §7.1; schema §6.1). Time is a parameter from the injected clock (platform spec §3.2).
import type { PaymentAttemptStatus, RefundKind, RefundStatus } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface AttemptRow {
  id: string;
  booking_id: string;
  amount_paise: number;
  provider: string;
  provider_order_ref: string;
  provider_order_id: string | null;
  provider_payment_id: string | null;
  status: PaymentAttemptStatus;
  captured_at: Date | null;
  expires_at: Date;
  failure_code: string | null;
  created_at: Date;
}

const ATTEMPT_COLUMNS = `id::text, booking_id::text, amount_paise, provider, provider_order_ref, provider_order_id,
  provider_payment_id, status, captured_at, expires_at, failure_code, created_at`;

export const attemptById = defineSql<[string], AttemptRow>(`
  SELECT ${ATTEMPT_COLUMNS} FROM app.pay_payment_attempt WHERE id = $1::uuid`);

/** The booking's attempts, oldest first (UUIDv7). */
export const attemptsOfBooking = defineSql<[string], AttemptRow>(`
  SELECT ${ATTEMPT_COLUMNS} FROM app.pay_payment_attempt WHERE booking_id = $1::uuid ORDER BY id`);

/** $1 id, $2 now, $3 booking, $4 amount, $5 provider, $6 expires_at. Status CREATED, ref `order:<id>`. */
export const insertAttempt = defineSql<[string, Date, string, number, string, Date]>(`
  INSERT INTO app.pay_payment_attempt
    (id, created_at, updated_at, booking_id, amount_paise, provider, provider_order_ref, status, expires_at)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, 'order:' || $1::text, 'CREATED',
    $6::timestamptz)`);

/**
 * The conditional status change (money spec §3): from `$2` only. $1 id, $2 from, $3 to, $4 now, $5 order id, $6 payment
 * id, $7 captured_at, $8 failure_code (each kept when NULL). Zero rows = lost race.
 */
export const transitionAttempt = defineSql<
  [string, string, string, Date, string | null, string | null, Date | null, string | null],
  { id: string }
>(`
  UPDATE app.pay_payment_attempt
     SET status = $3, updated_at = $4::timestamptz, version = version + 1,
         provider_order_id = COALESCE($5, provider_order_id),
         provider_payment_id = COALESCE($6, provider_payment_id),
         captured_at = COALESCE($7::timestamptz, captured_at),
         failure_code = COALESCE($8, failure_code)
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/** `money.poll-pending` due list (index `pay_payment_attempt_poll_due_idx`): CREATED/PENDING created before $1. */
export const dueAttemptIds = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.pay_payment_attempt
   WHERE status IN ('CREATED', 'PENDING') AND created_at <= $1::timestamptz
   ORDER BY created_at LIMIT $2`);

/** $1 id, $2 now, $3 aggregate type, $4 aggregate id, $5 from, $6 to, $7 cause, $8 actor type, $9 actor id, $10 request. */
export const insertPayStateEvent = defineSql<
  [string, Date, string, string, string | null, string, string, string, string | null, string]
>(`
  INSERT INTO app.pay_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, $3, $4::uuid, $5, $6, $7, $8, $9::uuid, $10)`);

/**
 * One `pay_provider_call` (money spec §19: ids, refs, outcome, status and duration only). $1 id, $2 now, $3 kind,
 * $4 target type, $5 target id, $6 ref, $7 attempt no, $8 outcome, $9 provider ref, $10 http status, $11 duration ms.
 */
export const insertProviderCall = defineSql<
  [
    string,
    Date,
    string,
    string,
    string,
    string,
    number,
    string,
    string | null,
    number | null,
    number,
  ]
>(`
  INSERT INTO app.pay_provider_call
    (id, created_at, kind, target_type, target_id, ref, attempt_no, outcome, provider_ref, http_status, duration_ms)
  VALUES ($1::uuid, $2::timestamptz, $3, $4, $5::uuid, $6, $7, $8, $9, $10, $11)`);

/** The AUTOMATIC refund of an attempt (partial unique `pay_refund_automatic_attempt_key`). */
export const automaticRefundOfAttempt = defineSql<[string], { id: string }>(`
  SELECT id::text FROM app.pay_refund WHERE payment_attempt_id = $1::uuid AND kind = 'AUTOMATIC'`);

/**
 * An AUTOMATIC refund, REQUESTED, `refund:<id>:1` (money spec §7.1). $1 id, $2 now, $3 attempt, $4 booking, $5 amount,
 * $6 reason, $7 payer (P5-05). Empty result = the attempt already has one.
 */
export const insertAutomaticRefund = defineSql<
  [string, Date, string, string, number, string, string],
  { id: string }
>(`
  INSERT INTO app.pay_refund
    (id, created_at, updated_at, payment_attempt_id, booking_id, kind, amount_paise, reason, ref, attempt_no, status,
     requested_by_actor_type, payer_person_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4::uuid, 'AUTOMATIC', $5, $6,
    'refund:' || $1::text || ':1', 1, 'REQUESTED', 'SYSTEM', $7::uuid)
  ON CONFLICT ("payment_attempt_id") WHERE "kind" = 'AUTOMATIC' DO NOTHING
  RETURNING id::text`);

/** The bookings' refunds, oldest first (the booking body's `payment.refunds`, OP-15). */
export const refundsOfBookings = defineSql<
  [string[]],
  { booking_id: string; kind: RefundKind; amount_paise: number; status: RefundStatus }
>(`
  SELECT booking_id::text, kind, amount_paise, status FROM app.pay_refund
   WHERE booking_id = ANY($1::uuid[]) ORDER BY id`);

/** The latest attempt of each booking (UUIDv7: the greatest id). */
export const latestAttemptsOfBookings = defineSql<
  [string[]],
  { booking_id: string; status: PaymentAttemptStatus; expires_at: Date }
>(`
  SELECT DISTINCT ON (booking_id) booking_id::text, status, expires_at FROM app.pay_payment_attempt
   WHERE booking_id = ANY($1::uuid[]) ORDER BY booking_id, id DESC`);

/**
 * An `AMOUNT_MISMATCH` reconciliation item for a captured payment (money spec §6.2). $1 id, $2 now, $3 run date (IST),
 * $4 provider payment id, $5 expected, $6 actual, $7 booking, $8 attempt. Empty result = already open for that payment.
 */
export const insertAmountMismatchItem = defineSql<
  [string, Date, string, string, number, number, string, string],
  { id: string }
>(`
  INSERT INTO app.pay_reconciliation_item
    (id, created_at, updated_at, run_date, type, provider_ref, expected_paise, actual_paise, booking_id, target_type,
     target_id, status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::date, 'AMOUNT_MISMATCH', $4, $5, $6, $7::uuid,
    'PAYMENT_ATTEMPT', $8::uuid, 'OPEN')
  ON CONFLICT ("type", "provider_ref") WHERE "status" = 'OPEN' DO NOTHING
  RETURNING id::text`);

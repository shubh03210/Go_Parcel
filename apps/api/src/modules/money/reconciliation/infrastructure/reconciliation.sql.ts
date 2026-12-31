// Reconciliation (money spec §13; schema §6.1 `pay_reconciliation_item`; P5-09). Time is a parameter from the injected
// clock (platform spec §3.2). Items are changed by single-row conditional statements and take no lock rank (§2.4).
import type {
  ReconciliationItemStatus,
  ReconciliationItemType,
  ReconciliationTargetType,
} from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface ReconciliationItemRow {
  id: string;
  created_at: Date;
  run_date: string;
  type: ReconciliationItemType;
  provider_ref: string | null;
  expected_paise: number | null;
  actual_paise: number | null;
  booking_id: string | null;
  target_type: ReconciliationTargetType | null;
  target_id: string | null;
  status: ReconciliationItemStatus;
  resolution: string | null;
  resolved_at: Date | null;
}

const ITEM_COLUMNS = `id::text, created_at, to_char(run_date, 'YYYY-MM-DD') AS run_date, type, provider_ref,
  expected_paise::int AS expected_paise, actual_paise::int AS actual_paise, booking_id::text, target_type,
  target_id::text, status, resolution, resolved_at`;

/**
 * §13.1 step 3: one OPEN item per `(type, provider_ref)`. A re-run updates the open item (amounts, `updated_at`); an
 * item of the same type and reference that finance (or the job) already RESOLVED is never opened again, so a re-run
 * of a date posts nothing twice. Empty result = already resolved. `created` = this statement inserted the row.
 * $1 id, $2 now, $3 run date, $4 type, $5 provider ref, $6 expected, $7 actual, $8 booking, $9 target type,
 * $10 target id.
 */
export const upsertOpenItem = defineSql<
  [
    string,
    Date,
    string,
    ReconciliationItemType,
    string,
    number | null,
    number | null,
    string | null,
    ReconciliationTargetType | null,
    string | null,
  ],
  { id: string; created: boolean }
>(`
  INSERT INTO app.pay_reconciliation_item AS r
    (id, created_at, updated_at, run_date, type, provider_ref, expected_paise, actual_paise, booking_id, target_type,
     target_id, status)
  SELECT $1::uuid, $2::timestamptz, $2::timestamptz, $3::date, $4, $5, $6::bigint, $7::bigint, $8::uuid, $9,
         $10::uuid, 'OPEN'
   WHERE NOT EXISTS (SELECT 1 FROM app.pay_reconciliation_item d
                      WHERE d.type = $4 AND d.provider_ref = $5 AND d.status = 'RESOLVED')
  ON CONFLICT ("type", "provider_ref") WHERE "status" = 'OPEN'
  DO UPDATE SET updated_at = EXCLUDED.updated_at, expected_paise = EXCLUDED.expected_paise,
                actual_paise = EXCLUDED.actual_paise, version = r.version + 1
  RETURNING id::text, (xmax = 0) AS created`);

export const itemById = defineSql<[string], ReconciliationItemRow>(`
  SELECT ${ITEM_COLUMNS} FROM app.pay_reconciliation_item WHERE id = $1::uuid`);

export const openItemByRef = defineSql<[ReconciliationItemType, string], ReconciliationItemRow>(`
  SELECT ${ITEM_COLUMNS} FROM app.pay_reconciliation_item
   WHERE type = $1 AND provider_ref = $2 AND status = 'OPEN'`);

/** Any item (open or resolved) of the type for the reference. */
export const anyItemByRef = defineSql<[ReconciliationItemType, string], { id: string }>(`
  SELECT id::text FROM app.pay_reconciliation_item WHERE type = $1 AND provider_ref = $2 LIMIT 1`);

/** OPEN → RESOLVED (§3). $1 id, $2 now, $3 resolution, $4 staff id (null = the job). Zero rows = not open. */
export const resolveItem = defineSql<
  [string, Date, string, string | null],
  { id: string; type: ReconciliationItemType }
>(`
  UPDATE app.pay_reconciliation_item
     SET status = 'RESOLVED', resolution = $3, resolved_by = $4::uuid, resolved_at = $2::timestamptz,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'OPEN'
  RETURNING id::text, type`);

export const openItems = defineSql<[number], ReconciliationItemRow>(`
  SELECT ${ITEM_COLUMNS} FROM app.pay_reconciliation_item WHERE status = 'OPEN'
   ORDER BY created_at, id LIMIT $1`);

/**
 * OPEN items that should hold the booking's payable items but have no active `RECONCILIATION` hold of theirs
 * (`recon:<itemId>`): MISSING_AT_PROVIDER and AMOUNT_MISMATCH always, RETRIES_EXHAUSTED when the booking has items
 * (§13.1 table).
 */
export const itemsMissingTheirHold = defineSql<[number], { id: string }>(`
  SELECT r.id::text FROM app.pay_reconciliation_item r
   WHERE r.status = 'OPEN' AND r.booking_id IS NOT NULL
     AND r.type IN ('MISSING_AT_PROVIDER', 'AMOUNT_MISMATCH', 'RETRIES_EXHAUSTED')
     AND NOT EXISTS (SELECT 1 FROM app.pay_hold h
                      WHERE h.type = 'RECONCILIATION' AND h.source_ref = 'recon:' || r.id::text
                        AND h.released_at IS NULL)
     AND (r.type <> 'RETRIES_EXHAUSTED'
          OR EXISTS (SELECT 1 FROM app.pay_payable_item i WHERE i.booking_id = r.booking_id))
   ORDER BY r.created_at, r.id LIMIT $1`);

export const bookingHasPayableItems = defineSql<[string], { found: boolean }>(`
  SELECT EXISTS (SELECT 1 FROM app.pay_payable_item WHERE booking_id = $1::uuid) AS found`);

/** The active `RECONCILIATION` holds an item placed (`source_ref = recon:<itemId>`). */
export const activeHoldsOfSource = defineSql<[string], { id: string }>(`
  SELECT id::text FROM app.pay_hold
   WHERE type = 'RECONCILIATION' AND source_ref = $1 AND released_at IS NULL ORDER BY id`);

/** OPEN items created before the cutoff (§13.1: older than 3 days → alert). */
export const staleOpenItems = defineSql<[Date], { n: number; oldest: Date | null }>(`
  SELECT count(*)::int AS n, min(created_at) AS oldest FROM app.pay_reconciliation_item
   WHERE status = 'OPEN' AND created_at < $1::timestamptz`);

// --- ledger facts and the money rows behind report rows --------------------------------------------------------

export interface LedgerFactRow {
  target_type: ReconciliationTargetType;
  target_id: string;
  ref: string;
  booking_id: string | null;
  at: Date;
  amount_paise: number;
}

/**
 * §13.1 step 2: the ledger facts of the window [$1, $2): attempts SUCCEEDED (by capture time), refunds SUCCEEDED,
 * release instructions DONE, dues links PAID.
 */
export const ledgerFactsBetween = defineSql<[Date, Date], LedgerFactRow>(`
  SELECT 'PAYMENT_ATTEMPT' AS target_type, id::text AS target_id, provider_order_ref AS ref,
         booking_id::text AS booking_id, captured_at AS at, amount_paise
    FROM app.pay_payment_attempt
   WHERE status = 'SUCCEEDED' AND captured_at >= $1::timestamptz AND captured_at < $2::timestamptz
  UNION ALL
  SELECT 'REFUND', id::text, ref, booking_id::text, updated_at, amount_paise
    FROM app.pay_refund
   WHERE status = 'SUCCEEDED' AND updated_at >= $1::timestamptz AND updated_at < $2::timestamptz
  UNION ALL
  SELECT 'RELEASE_INSTRUCTION', id::text, ref, booking_id::text, resolved_at, amount_paise
    FROM app.pay_release_instruction
   WHERE status = 'DONE' AND resolved_at >= $1::timestamptz AND resolved_at < $2::timestamptz
  UNION ALL
  SELECT 'DUES_PAYMENT_LINK', id::text, ref, NULL, paid_at, COALESCE(paid_amount_paise, amount_paise)
    FROM app.pay_dues_payment_link
   WHERE status = 'PAID' AND paid_at >= $1::timestamptz AND paid_at < $2::timestamptz
  ORDER BY at`);

export const attemptForRecon = defineSql<
  [string],
  {
    id: string;
    booking_id: string;
    amount_paise: number;
    status: string;
    provider_payment_id: string | null;
  }
>(`
  SELECT id::text, booking_id::text, amount_paise, status, provider_payment_id
    FROM app.pay_payment_attempt WHERE id = $1::uuid`);

export const refundForRecon = defineSql<
  [string],
  {
    id: string;
    booking_id: string | null;
    amount_paise: number;
    status: string;
    dues_payment_link_id: string | null;
  }
>(`
  SELECT id::text, booking_id::text, amount_paise, status, dues_payment_link_id::text
    FROM app.pay_refund WHERE id = $1::uuid`);

export const releaseForRecon = defineSql<
  [string],
  { id: string; booking_id: string | null; amount_paise: number; status: string }
>(`
  SELECT id::text, booking_id::text, amount_paise, status FROM app.pay_release_instruction WHERE id = $1::uuid`);

export const linkForRecon = defineSql<
  [string],
  {
    id: string;
    status: string;
    provider_payment_id: string | null;
    paid_amount_paise: number | null;
  }
>(`
  SELECT id::text, status, provider_payment_id, paid_amount_paise
    FROM app.pay_dues_payment_link WHERE id = $1::uuid`);

/** Serialises E4f per provider fee row (with the partial unique index as the backstop). */
export const lockFeeRow = defineSql<[string], { locked: number }>(`
  SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('money.e4f:' || $1::text))`);

export const e4fPosted = defineSql<[string], { found: boolean }>(`
  SELECT EXISTS (SELECT 1 FROM app.ldg_journal_entry
                  WHERE rule = 'E4f' AND provider_ref = $1 AND reverses_entry_id IS NULL) AS found`);

/** §13.2 `getReserveBalance`: Σ postings on the global `bank_reserve` account (global accounts have no balance row). */
export const reserveBalance = defineSql<[], { balance: number }>(`
  SELECT COALESCE(sum(p.amount_paise), 0)::float8 AS balance
    FROM app.ldg_posting p JOIN app.ldg_account a ON a.id = p.account_id
   WHERE a.code = 'bank_reserve'`);

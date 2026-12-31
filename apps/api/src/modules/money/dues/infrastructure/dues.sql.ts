// Dues statements (money spec §10; schema §6.1 `pay_dues_payment_link`, §6.2 `ldg_dues_item`, `ldg_dues_allocation`,
// `ldg_contingent_credit`, §11 `ldg_v_party_dues`; P5-07). Time is always a parameter from the injected clock (platform
// spec §3.2). `bigint` sums travel as text.
import type {
  ContingentCreditStatus,
  DuesLinkStatus,
  DuesRole,
  DuesSource,
} from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

// --- reads (§10.2) -------------------------------------------------------------------------------------------

export interface PartyDuesRow {
  sender_outstanding_paise: string;
  traveler_outstanding_paise: string;
  total_outstanding_paise: string;
  written_off_outstanding_paise: string;
  oldest_unpaid_at: Date | null;
}

/** The person's `ldg_v_party_dues` row (absent = nothing owed). */
export const partyDues = defineSql<[string], PartyDuesRow>(`
  SELECT sender_outstanding_paise::text, traveler_outstanding_paise::text, total_outstanding_paise::text,
         written_off_outstanding_paise::text, oldest_unpaid_at
    FROM app.ldg_v_party_dues WHERE person_id = $1::uuid`);

/**
 * `money.dues-policy` (§11): serialises the policy runs of one person until the transaction ends, so a run that read
 * the dues before a later posting committed cannot act after the run of that posting. $1 person.
 */
export const lockDuesPolicyPerson = defineSql<[string]>(
  `SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('money.dues-policy:' || $1::text))`,
);

/** `cashThrottled` (§10.2): the travelers of $1 whose traveler dues reach $2 (CFG-DUES-THROTTLE). One query. */
export const throttledTravelers = defineSql<[string[], number], { person_id: string }>(`
  SELECT person_id::text FROM app.ldg_v_party_dues
   WHERE person_id = ANY($1::uuid[]) AND traveler_outstanding_paise >= $2`);

export interface DuesItemRow {
  id: string;
  person_id: string;
  role: DuesRole;
  source: DuesSource;
  booking_id: string | null;
  amount_paise: number;
  paid_amount_paise: number;
  reversed_amount_paise: number;
  written_off_at: Date | null;
  reversal_decided_at: Date | null;
  created_at: Date;
}

const ITEM_COLUMNS = `id::text, person_id::text, role, source, booking_id::text, amount_paise, paid_amount_paise,
  reversed_amount_paise, written_off_at, reversal_decided_at, created_at`;

/**
 * The person's items with outstanding > 0 whose reversal is not decided (both roles, written-off included), oldest
 * first (arch §8.5.4 allocation rule; index `ldg_dues_item_outstanding_idx`).
 */
export const outstandingItemsOfPerson = defineSql<[string], DuesItemRow>(`
  SELECT ${ITEM_COLUMNS} FROM app.ldg_dues_item
   WHERE person_id = $1::uuid AND paid_amount_paise + reversed_amount_paise < amount_paise
     AND reversal_decided_at IS NULL
   ORDER BY created_at, id`);

export const duesItemsByIds = defineSql<[string[]], DuesItemRow>(`
  SELECT ${ITEM_COLUMNS} FROM app.ldg_dues_item WHERE id = ANY($1::uuid[]) ORDER BY created_at, id`);

export interface CreditRow {
  id: string;
  traveler_id: string;
  dues_item_id: string;
  booking_id: string | null;
  amount_paise: number;
  funded_amount_paise: number;
  status: ContingentCreditStatus;
  created_at: Date;
}

/** The live contingent credits of the items in the given statuses (`reversed_at` NULL), oldest first. */
export const creditsOfItems = defineSql<[string[], ContingentCreditStatus[]], CreditRow>(`
  SELECT id::text, traveler_id::text, dues_item_id::text, booking_id::text, amount_paise, funded_amount_paise, status,
         created_at
    FROM app.ldg_contingent_credit
   WHERE dues_item_id = ANY($1::uuid[]) AND status = ANY($2::text[]) AND reversed_at IS NULL
   ORDER BY created_at, id`);

// --- payment links (§10.3, §10.4) ------------------------------------------------------------------------------

export interface LinkRow {
  id: string;
  person_id: string;
  amount_paise: number;
  ref: string;
  provider_link_id: string | null;
  provider_payment_id: string | null;
  checkout_url: string | null;
  status: DuesLinkStatus;
  expires_at: Date;
  paid_amount_paise: number | null;
  paid_at: Date | null;
  created_at: Date;
}

const LINK_COLUMNS = `id::text, person_id::text, amount_paise, ref, provider_link_id, provider_payment_id, checkout_url,
  status, expires_at, paid_amount_paise, paid_at, created_at`;

export const linkById = defineSql<[string], LinkRow>(`
  SELECT ${LINK_COLUMNS} FROM app.pay_dues_payment_link WHERE id = $1::uuid`);

/** The person's OPEN link (at most one: partial unique `pay_dues_payment_link_open_person_key`). */
export const openLinkOfPerson = defineSql<[string], LinkRow>(`
  SELECT ${LINK_COLUMNS} FROM app.pay_dues_payment_link WHERE person_id = $1::uuid AND status = 'OPEN'`);

/** A new OPEN link, `ref = link:<id>`. $1 id, $2 now, $3 person, $4 amount, $5 expires. */
export const insertLink = defineSql<[string, Date, string, number, Date]>(`
  INSERT INTO app.pay_dues_payment_link (id, created_at, updated_at, person_id, amount_paise, ref, status, expires_at)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, 'link:' || $1::text, 'OPEN', $5::timestamptz)`);

/** Conditional status change from `$2`. $1 id, $3 to, $4 now. Zero rows = it moved on. */
export const transitionLink = defineSql<
  [string, DuesLinkStatus, DuesLinkStatus, Date],
  { id: string }
>(`
  UPDATE app.pay_dues_payment_link SET status = $3, updated_at = $4::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/** PAID from `$2` (OPEN, EXPIRED or CANCELLED) with what was paid. $1 id, $3 amount, $4 paid at, $5 payment id. */
export const markLinkPaid = defineSql<
  [string, DuesLinkStatus, number, Date, string],
  { id: string }
>(`
  UPDATE app.pay_dues_payment_link
     SET status = 'PAID', paid_amount_paise = $3, paid_at = $4::timestamptz, provider_payment_id = $5,
         updated_at = $4::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/** The provider's link id and URL, kept once. $1 id, $2 provider link id, $3 url, $4 now. */
export const setLinkProvider = defineSql<[string, string, string, Date]>(`
  UPDATE app.pay_dues_payment_link
     SET provider_link_id = $2, checkout_url = $3, updated_at = $4::timestamptz, version = version + 1
   WHERE id = $1::uuid AND provider_link_id IS NULL`);

/** `money.poll-pending` (§6.5, OP-19): OPEN links created before $1, oldest first. */
export const dueOpenLinkIds = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.pay_dues_payment_link
   WHERE status = 'OPEN' AND created_at <= $1::timestamptz
   ORDER BY created_at LIMIT $2`);

// --- applying a link payment (§10.5) ------------------------------------------------------------------------

/** $1 id, $2 now, $3 dues item, $4 source type, $5 source id, $6 amount, $7 journal. */
export const insertAllocation = defineSql<[string, Date, string, string, string, number, string]>(`
  INSERT INTO app.ldg_dues_allocation
    (id, created_at, updated_at, dues_item_id, source_type, source_id, amount_paise, journal_entry_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5::uuid, $6, $7::uuid)`);

/** The item's paid amount grows by $2 from the paid amount `$4` read under the lock. $1 id, $3 now. */
export const addPaidToItem = defineSql<[string, number, Date, number], { id: string }>(`
  UPDATE app.ldg_dues_item
     SET paid_amount_paise = paid_amount_paise + $2, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND paid_amount_paise = $4
  RETURNING id::text`);

/** Funding of a credit from (`$4` status, `$5` funded) to (`$2` status, `$3` funded). $1 id, $6 now. */
export const fundCredit = defineSql<
  [string, ContingentCreditStatus, number, ContingentCreditStatus, number, Date],
  { id: string }
>(`
  UPDATE app.ldg_contingent_credit
     SET status = $2, funded_amount_paise = $3, updated_at = $6::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $4 AND funded_amount_paise = $5
  RETURNING id::text`);

/** A `DUES_OVERPAYMENT` refund REQUESTED (§10.5 step 3), `refund:<id>:1`. $1 id, $2 now, $3 link, $4 amount, $5 payer. */
export const insertLinkRefund = defineSql<[string, Date, string, number, string]>(`
  INSERT INTO app.pay_refund
    (id, created_at, updated_at, dues_payment_link_id, kind, amount_paise, reason, ref, attempt_no, status,
     requested_by_actor_type, requested_by_actor_id, payer_person_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, 'DUES_OVERPAYMENT', $4, 'DUES_OVERPAYMENT',
    'refund:' || $1::text || ':1', 1, 'REQUESTED', 'SYSTEM', NULL, $5::uuid)`);

/** One `ldg_state_event` (contingent credits). */
export const insertLedgerStateEvent = defineSql<
  [string, Date, string, string, string | null, string, string, string, string | null, string]
>(`
  INSERT INTO app.ldg_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, $3, $4::uuid, $5, $6, $7, $8, $9::uuid, $10)`);

// --- write-off (§10.7, §10.8) -------------------------------------------------------------------------------

export interface CandidateRow {
  id: string;
  person_id: string;
  role: DuesRole;
}

/**
 * Write-off candidates (§10.7): (i) sender items unpaid since before $1 (now − CFG-SENDER-DUES-WRITEOFF-DAYS); (ii)
 * traveler `COMPENSATION_RECOVERY` items whose person's open `DUES` restriction began before $2 (now −
 * CFG-WRITEOFF-AFTER-DAYS; `idn_v_user_status.dues_restricted_since`, OP-18). Outstanding, not written off, reversal
 * not decided. `$3` limits the result to these ids (NULL = all).
 */
export const writeOffCandidates = defineSql<[Date, Date, string[] | null], CandidateRow>(`
  SELECT d.id::text, d.person_id::text, d.role
    FROM app.ldg_dues_item d
    LEFT JOIN app.idn_v_user_status u ON u.user_id = d.person_id
   WHERE d.paid_amount_paise + d.reversed_amount_paise < d.amount_paise
     AND d.written_off_at IS NULL AND d.reversal_decided_at IS NULL
     AND ($3::uuid[] IS NULL OR d.id = ANY($3::uuid[]))
     AND ((d.role = 'SENDER' AND d.created_at <= $1::timestamptz)
       OR (d.role = 'TRAVELER' AND d.source = 'COMPENSATION_RECOVERY' AND u.dues_restricted_since <= $2::timestamptz))
   ORDER BY d.created_at, d.id`);

/** $1 id, $2 now; from not written off only. */
export const writeOffItem = defineSql<[string, Date], { id: string }>(`
  UPDATE app.ldg_dues_item SET written_off_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND written_off_at IS NULL
  RETURNING id::text`);

/** OPEN / PARTIALLY_FUNDED → LAPSED. $1 id, $2 from status, $3 now. */
export const lapseCredit = defineSql<[string, ContingentCreditStatus, Date], { id: string }>(`
  UPDATE app.ldg_contingent_credit
     SET status = 'LAPSED', lapsed_at = $3::timestamptz, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

// --- dues-age (§10.6) ---------------------------------------------------------------------------------------

/**
 * People whose "rule met" (§11: total ≥ $1 CFG-DUES-BLOCK or oldest unpaid ≤ $2 now − CFG-DUES-MAX-AGE-DAYS) differs
 * from "`DUES` ∈ open_reasons" (`idn_v_user_status`; access is a lower layer).
 */
export const duesPolicyDrift = defineSql<[number, Date], { person_id: string }>(`
  SELECT u.user_id::text AS person_id
    FROM app.idn_v_user_status u
    LEFT JOIN app.ldg_v_party_dues d ON d.person_id = u.user_id
   WHERE (d.person_id IS NOT NULL OR 'DUES' = ANY(u.open_reasons))
     AND COALESCE(d.total_outstanding_paise >= $1 OR d.oldest_unpaid_at <= $2::timestamptz, false)
         <> ('DUES' = ANY(u.open_reasons))
   ORDER BY u.user_id`);

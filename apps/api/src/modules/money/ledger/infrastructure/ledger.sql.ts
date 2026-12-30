// Ledger statements (money spec §4; schema §6.2; arch §8.5.5). Time is always a parameter from the injected clock
// (platform spec §3.2). `bigint` amounts travel as text both ways, so no amount ever passes through a float.
import type { DuesRole, DuesSource, LedgerAccountType } from '@goparcel/contracts';
import { defineSql, type SqlStatement } from '../../../../platform/db/index.js';

/** $1 code, $2 party, $3 booking (NULLs match NULLs: the unique index is NULLS NOT DISTINCT). */
export const accountId = defineSql<[string, string | null, string | null], { id: string }>(`
  SELECT id::text FROM app.ldg_account
   WHERE code = $1 AND party_id IS NOT DISTINCT FROM $2::uuid AND booking_id IS NOT DISTINCT FROM $3::uuid`);

/** A sub-ledger row on first use (money spec §4.1); a concurrent creation wins quietly. */
export const insertAccount = defineSql<
  [string, Date, string, LedgerAccountType, string | null, string | null]
>(`
  INSERT INTO app.ldg_account (id, created_at, updated_at, code, type, party_id, booking_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4, $5::uuid, $6::uuid)
  ON CONFLICT (code, party_id, booking_id) DO NOTHING`);

/** $1 id, $2 now, $3 rule, $4 cause type, $5 cause id, $6 actor type, $7 actor id, $8 provider ref, $9 reverses, $10 occurred. */
export const insertJournalEntry = defineSql<
  [
    string,
    Date,
    string,
    string,
    string | null,
    string,
    string | null,
    string | null,
    string | null,
    Date,
  ]
>(`
  INSERT INTO app.ldg_journal_entry
    (id, created_at, rule, cause_type, cause_id, actor_type, actor_id, provider_ref, reverses_entry_id, occurred_at)
  VALUES ($1::uuid, $2::timestamptz, $3, $4, $5::uuid, $6, $7::uuid, $8, $9::uuid, $10::timestamptz)`);

/** $1 posting ids, $2 now, $3 journal, $4 account ids, $5 signed amounts (text). */
export const insertPostings = defineSql<[string[], Date, string, string[], string[]]>(`
  INSERT INTO app.ldg_posting (id, created_at, journal_entry_id, account_id, amount_paise)
  SELECT p.id, $2::timestamptz, $3::uuid, p.account_id, p.amount
    FROM unnest($1::uuid[], $4::uuid[], $5::bigint[]) AS p(id, account_id, amount)`);

/** $1 account, $2 delta (text), $3 now. Runs after the row is locked (rank 18) or is new. */
export const addToPartyBalance = defineSql<[string, string, Date]>(`
  INSERT INTO app.ldg_party_balance (account_id, balance_paise, version, updated_at)
  VALUES ($1::uuid, $2::bigint, 0, $3::timestamptz)
  ON CONFLICT (account_id) DO UPDATE
    SET balance_paise = app.ldg_party_balance.balance_paise + EXCLUDED.balance_paise,
        version = app.ldg_party_balance.version + 1,
        updated_at = EXCLUDED.updated_at`);

/** $1 id, $2 now, $3 person, $4 role, $5 source, $6 booking, $7 amount, $8 journal. */
export const insertDuesItem = defineSql<
  [string, Date, string, DuesRole, DuesSource, string | null, number, string]
>(`
  INSERT INTO app.ldg_dues_item
    (id, created_at, updated_at, person_id, role, source, booking_id, amount_paise, journal_entry_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6::uuid, $7, $8::uuid)`);

/** $1 id, $2 now, $3 traveler, $4 dues item, $5 booking, $6 amount. Created OPEN (arch §7.1). */
export const insertContingentCredit = defineSql<
  [string, Date, string, string, string | null, number]
>(`
  INSERT INTO app.ldg_contingent_credit
    (id, created_at, updated_at, traveler_id, dues_item_id, booking_id, amount_paise, status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4::uuid, $5::uuid, $6, 'OPEN')`);

// --- ledger.balance-proof (money spec §4.5): each check is one statement, so it reads one snapshot ---------------

export interface ProofRow {
  n: number;
  sample: string[] | null;
}

const proof = (findings: string): SqlStatement<[], ProofRow> =>
  defineSql<[], ProofRow>(`
    SELECT count(*)::int AS n, (array_agg(f.id ORDER BY f.id))[1:5] AS sample FROM (${findings}) AS f`);

/**
 * (a) Every party balance equals the sum of its account's postings; a sub-ledger account with postings and no
 * balance row is a difference too. Global accounts keep no balance row.
 */
export const proofPartyBalances = proof(`
  SELECT a.id::text AS id
    FROM app.ldg_account a
    LEFT JOIN app.ldg_party_balance b ON b.account_id = a.id
    LEFT JOIN (SELECT account_id, sum(amount_paise) AS total FROM app.ldg_posting GROUP BY account_id) s
      ON s.account_id = a.id
   WHERE (b.account_id IS NOT NULL OR (s.account_id IS NOT NULL AND (a.party_id IS NOT NULL OR a.booking_id IS NOT NULL)))
     AND COALESCE(b.balance_paise, 0) <> COALESCE(s.total, 0)`);

/** (b) All postings sum to zero; the sample names the journals that do not balance. */
export const proofPostingsSum = defineSql<[], ProofRow>(`
  SELECT CASE WHEN (SELECT COALESCE(sum(amount_paise), 0) FROM app.ldg_posting) = 0 THEN 0 ELSE 1 END AS n,
         (SELECT (array_agg(j.id ORDER BY j.id))[1:5]
            FROM (SELECT journal_entry_id::text AS id FROM app.ldg_posting
                   GROUP BY journal_entry_id HAVING sum(amount_paise) <> 0) j) AS sample`);

/** (c) Every dues item's paid amount equals the sum of its active (not reversed) allocations. */
export const proofDuesAllocations = proof(`
  SELECT d.id::text AS id
    FROM app.ldg_dues_item d
    LEFT JOIN (SELECT dues_item_id, sum(amount_paise) AS total FROM app.ldg_dues_allocation
                WHERE reversed_at IS NULL GROUP BY dues_item_id) a ON a.dues_item_id = d.id
   WHERE d.paid_amount_paise <> COALESCE(a.total, 0)`);

/**
 * (d) A contingent credit is funded at most its amount and at most its proportional share of its dues item's paid
 * part, rounded down (the remainder on full payment; arch §8.5.4 allocation rule, §8.5.5).
 */
export const proofContingentFunding = proof(`
  SELECT c.id::text AS id
    FROM app.ldg_contingent_credit c
    JOIN app.ldg_dues_item d ON d.id = c.dues_item_id
   WHERE c.funded_amount_paise > c.amount_paise
      OR c.funded_amount_paise > CASE WHEN d.paid_amount_paise >= d.amount_paise THEN c.amount_paise
                                      ELSE (c.amount_paise::bigint * d.paid_amount_paise) / d.amount_paise END`);

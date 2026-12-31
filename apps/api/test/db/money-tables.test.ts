// Money and ledger tables (Plan P5-01; schema §6.1, §6.2, §1.3, §11; docs/approved/modules/money.md §2):
// T-DB-MON-01 — CHECK lists equal the contracts, the chart-of-accounts seed, each CHECK and partial unique index
// rejects a bad row by direct SQL (two CREATED/PENDING attempts, two AUTOMATIC refunds per attempt, two OPEN links per
// person, two VERIFIED beneficiaries, two active holds with one `source_ref`, two PLATFORM_SHARE instructions per
// booking, …), balanced journals at commit, the foreign keys (none on the FK-less references; none yet on
// `pay_release_instruction.payout_id`), append-only tables refusing UPDATE/DELETE (trigger and grant), grants and the
// orphan checks; T-DB-MON-02 — the `ldg_v_party_dues` view. The registry (T-DB-05), the grant rule for every table
// (T-DB-03) and the append-only rule (T-DB-04) are also checked in database.test.ts.
import { randomUUID } from 'node:crypto';
import {
  ACTOR_TYPES,
  BENEFICIARY_KINDS,
  BENEFICIARY_STATUSES,
  CASH_CONFIRMATION_STAGES,
  CONTINGENT_CREDIT_STATUSES,
  DUES_ALLOCATION_SOURCE_TYPES,
  DUES_LINK_STATUSES,
  DUES_ROLES,
  DUES_SOURCES,
  HOLD_TARGET_TYPES,
  HOLD_TYPES,
  LEDGER_ACCOUNTS,
  LEDGER_ACCOUNT_CODES,
  LEDGER_ACCOUNT_TYPES,
  LEDGER_RULES,
  PAYABLE_ITEM_ROLES,
  PAYABLE_ITEM_SOURCES,
  PAYABLE_ITEM_STATUSES,
  PAYMENT_ADAPTERS,
  PAYMENT_ATTEMPT_STATUSES,
  PAYOUT_FUNDINGS,
  PROVIDER_CALL_KINDS,
  PROVIDER_CALL_OUTCOMES,
  RECONCILIATION_ITEM_STATUSES,
  RECONCILIATION_ITEM_TYPES,
  RECONCILIATION_TARGET_TYPES,
  REFUND_KINDS,
  REFUND_STATUSES,
  RELEASE_INSTRUCTION_KINDS,
  RELEASE_INSTRUCTION_STATUSES,
} from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MONEY_ORPHAN_CHECKS } from '../../src/modules/money/infrastructure/orphan-checks.js';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { CHECK, NOW, UNIQUE, insertRow, randomBytes, rows, sqlState } from '../support/rows';

const FOREIGN_KEY = '23503';
const APPEND_REJECTED = 'P0001';
const NO_PRIVILEGE = '42501';
const LATER = new Date(NOW.getTime() + 30 * 60_000);

const APPEND_TABLES = [
  'pay_provider_event',
  'pay_provider_call',
  'pay_state_event',
  'ldg_journal_entry',
  'ldg_posting',
  'ldg_state_event',
];
const MUTABLE_TABLES = [
  'pay_payment_attempt',
  'pay_refund',
  'pay_beneficiary',
  'pay_cash_confirmation',
  'pay_dues_payment_link',
  'pay_payable_item',
  'pay_hold',
  'pay_release_instruction',
  'pay_reconciliation_item',
  'pay_person_fy_gross',
  'ldg_account',
  'ldg_party_balance',
  'ldg_dues_item',
  'ldg_dues_allocation',
  'ldg_contingent_credit',
];

describe('money tables (P5-01)', () => {
  let db: MigratedDatabase;
  let owner: pg.Client;
  let worker: pg.Client;

  beforeAll(async () => {
    db = await startMigratedDatabase();
    [owner, worker] = await Promise.all([db.connect('owner'), db.connect('worker')]);
  }, 240_000);

  afterAll(async () => {
    await Promise.all([owner, worker].map((c) => c.end()));
    await db.stop();
  });

  /** The id of the seeded global account row for a chart code. */
  async function globalAccount(code: string): Promise<string> {
    const { rows: found } = await owner.query<{ id: string }>(
      `SELECT id FROM app.ldg_account WHERE code = $1 AND party_id IS NULL AND booking_id IS NULL`,
      [code],
    );
    return found[0]?.id ?? '';
  }

  /** A balanced two-line journal (Dr bank_operating, Cr owner_funding) in one statement; returns its id. */
  async function journal(rule = 'E21', amount = 100): Promise<string> {
    const id = randomUUID();
    await worker.query(
      `WITH j AS (INSERT INTO app.ldg_journal_entry (id, created_at, rule, cause_type, actor_type, occurred_at)
                  VALUES ($1, $2, $3, 'test', 'SYSTEM', $2) RETURNING id)
       INSERT INTO app.ldg_posting (id, created_at, journal_entry_id, account_id, amount_paise)
       SELECT gen_random_uuid(), $2, j.id, a.id, x.amount
         FROM j CROSS JOIN (VALUES ('bank_operating', $4::bigint), ('owner_funding', -$4::bigint)) AS x(code, amount)
         JOIN app.ldg_account a ON a.code = x.code AND a.party_id IS NULL AND a.booking_id IS NULL`,
      [id, NOW, rule, amount],
    );
    return id;
  }

  const attempt = (over: Record<string, unknown> = {}) => {
    const id = (over['id'] as string | undefined) ?? randomUUID();
    return insertRow(worker, 'pay_payment_attempt', {
      id,
      updated_at: NOW,
      booking_id: randomUUID(),
      amount_paise: 14_900,
      provider: 'fake',
      provider_order_ref: `order:${id}`,
      status: 'CREATED',
      expires_at: LATER,
      ...over,
    });
  };

  const link = (personId: string, over: Record<string, unknown> = {}) => {
    const id = (over['id'] as string | undefined) ?? randomUUID();
    return insertRow(worker, 'pay_dues_payment_link', {
      id,
      updated_at: NOW,
      person_id: personId,
      amount_paise: 5000,
      ref: `link:${id}`,
      status: 'OPEN',
      expires_at: LATER,
      ...over,
    });
  };

  const refund = (over: Record<string, unknown> = {}) => {
    const id = (over['id'] as string | undefined) ?? randomUUID();
    const attemptNo = (over['attempt_no'] as number | undefined) ?? 1;
    return insertRow(worker, 'pay_refund', {
      id,
      updated_at: NOW,
      kind: 'CANCELLATION',
      amount_paise: 14_900,
      ref: `refund:${id}:${String(attemptNo)}`,
      status: 'REQUESTED',
      requested_by_actor_type: 'SYSTEM',
      ...over,
    });
  };

  const duesItem = (personId: string, journalId: string, over: Record<string, unknown> = {}) =>
    insertRow(worker, 'ldg_dues_item', {
      id: randomUUID(),
      updated_at: NOW,
      person_id: personId,
      role: 'SENDER',
      source: 'CANCELLATION_FEE',
      amount_paise: 1000,
      journal_entry_id: journalId,
      ...over,
    });

  describe('T-DB-MON-01 CHECK value lists equal the contracts lists', () => {
    const cases: [string, string, readonly string[]][] = [
      ['pay_payment_attempt', 'pay_payment_attempt_status_chk', PAYMENT_ATTEMPT_STATUSES],
      ['pay_payment_attempt', 'pay_payment_attempt_provider_chk', PAYMENT_ADAPTERS],
      ['pay_provider_event', 'pay_provider_event_provider_chk', PAYMENT_ADAPTERS],
      ['pay_provider_call', 'pay_provider_call_kind_chk', PROVIDER_CALL_KINDS],
      ['pay_provider_call', 'pay_provider_call_outcome_chk', PROVIDER_CALL_OUTCOMES],
      ['pay_refund', 'pay_refund_kind_chk', REFUND_KINDS],
      ['pay_refund', 'pay_refund_status_chk', REFUND_STATUSES],
      ['pay_refund', 'pay_refund_requested_by_chk', ACTOR_TYPES],
      ['pay_beneficiary', 'pay_beneficiary_kind_chk', BENEFICIARY_KINDS],
      ['pay_beneficiary', 'pay_beneficiary_status_chk', BENEFICIARY_STATUSES],
      ['pay_cash_confirmation', 'pay_cash_confirmation_stage_chk', CASH_CONFIRMATION_STAGES],
      ['pay_dues_payment_link', 'pay_dues_payment_link_status_chk', DUES_LINK_STATUSES],
      ['pay_payable_item', 'pay_payable_item_role_chk', PAYABLE_ITEM_ROLES],
      ['pay_payable_item', 'pay_payable_item_source_chk', PAYABLE_ITEM_SOURCES],
      ['pay_payable_item', 'pay_payable_item_funding_chk', PAYOUT_FUNDINGS],
      ['pay_payable_item', 'pay_payable_item_status_chk', PAYABLE_ITEM_STATUSES],
      ['pay_hold', 'pay_hold_type_chk', HOLD_TYPES],
      ['pay_hold', 'pay_hold_target_type_chk', HOLD_TARGET_TYPES],
      ['pay_hold', 'pay_hold_placed_by_chk', ACTOR_TYPES],
      ['pay_hold', 'pay_hold_released_by_chk', ACTOR_TYPES],
      ['pay_release_instruction', 'pay_release_instruction_kind_chk', RELEASE_INSTRUCTION_KINDS],
      [
        'pay_release_instruction',
        'pay_release_instruction_status_chk',
        RELEASE_INSTRUCTION_STATUSES,
      ],
      ['pay_reconciliation_item', 'pay_reconciliation_item_type_chk', RECONCILIATION_ITEM_TYPES],
      [
        'pay_reconciliation_item',
        'pay_reconciliation_item_status_chk',
        RECONCILIATION_ITEM_STATUSES,
      ],
      [
        'pay_reconciliation_item',
        'pay_reconciliation_item_target_type_chk',
        RECONCILIATION_TARGET_TYPES,
      ],
      ['pay_state_event', 'pay_state_event_actor_type_chk', ACTOR_TYPES],
      ['ldg_account', 'ldg_account_code_chk', LEDGER_ACCOUNT_CODES],
      ['ldg_account', 'ldg_account_type_chk', LEDGER_ACCOUNT_TYPES],
      ['ldg_journal_entry', 'ldg_journal_entry_rule_chk', LEDGER_RULES],
      ['ldg_journal_entry', 'ldg_journal_entry_actor_type_chk', ACTOR_TYPES],
      ['ldg_dues_item', 'ldg_dues_item_role_chk', DUES_ROLES],
      ['ldg_dues_item', 'ldg_dues_item_source_chk', DUES_SOURCES],
      ['ldg_dues_allocation', 'ldg_dues_allocation_source_type_chk', DUES_ALLOCATION_SOURCE_TYPES],
      ['ldg_contingent_credit', 'ldg_contingent_credit_status_chk', CONTINGENT_CREDIT_STATUSES],
      ['ldg_state_event', 'ldg_state_event_actor_type_chk', ACTOR_TYPES],
    ];

    it.each(cases)('%s %s', async (table, name, list) => {
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
          WHERE c.conrelid = $1::regclass AND c.conname = $2`,
        [`app.${table}`, name],
      );
      expect(defs).toHaveLength(1);
      const values = [...(defs[0]?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1]);
      expect(values.sort()).toEqual([...list].sort());
    });

    it('all posting rule codes E1 … E29 with E4f, E6d, E23R, E25R; no E16, E18 or E19 (architecture §8.5.4)', () => {
      expect(LEDGER_RULES).toHaveLength(30);
      for (const code of ['E4f', 'E6d', 'E23R', 'E25R', 'E1', 'E29'])
        expect(LEDGER_RULES).toContain(code);
      for (const code of ['E16', 'E18', 'E19']) expect(LEDGER_RULES).not.toContain(code);
    });
  });

  describe('T-DB-MON-01 ldg_account: chart-of-accounts seed, scope and the NULLS NOT DISTINCT key', () => {
    it('one global row per chart account with its type (architecture §8.5.3; money spec §4.1)', async () => {
      const { rows: seeded } = await owner.query<{ code: string; type: string }>(
        `SELECT code, type FROM app.ldg_account WHERE party_id IS NULL AND booking_id IS NULL ORDER BY code`,
      );
      expect(seeded).toEqual(
        Object.entries(LEDGER_ACCOUNTS)
          .map(([code, a]) => ({ code, type: a.type }))
          .sort((x, y) => (x.code < y.code ? -1 : 1)),
      );
      expect(seeded).toHaveLength(25);
    });

    it('a second global row for a code, or a second sub-ledger row for one party or booking → unique violation', async () => {
      const account = (over: Record<string, unknown>) =>
        insertRow(worker, 'ldg_account', {
          id: randomUUID(),
          updated_at: NOW,
          code: 'traveler_earnings_pending',
          type: 'LIABILITY',
          ...over,
        });
      expect(await sqlState(account({}))).toBe(UNIQUE);
      const person = await rows.user(worker);
      await account({ party_id: person });
      expect(await sqlState(account({ party_id: person }))).toBe(UNIQUE);
      const bookingId = randomUUID();
      await account({ code: 'customer_funds_held', booking_id: bookingId });
      expect(await sqlState(account({ code: 'customer_funds_held', booking_id: bookingId }))).toBe(
        UNIQUE,
      );
    });

    it('scope: per-booking codes never name a party, per-party codes never a booking, global codes neither; code and type lists', async () => {
      const person = await rows.user(worker);
      const account = (code: string, over: Record<string, unknown>) =>
        insertRow(worker, 'ldg_account', {
          id: randomUUID(),
          updated_at: NOW,
          code,
          type: 'LIABILITY',
          ...over,
        });
      expect(await sqlState(account('customer_funds_held', { party_id: person }))).toBe(CHECK);
      expect(
        await sqlState(account('sender_payable', { party_id: person, booking_id: randomUUID() })),
      ).toBe(CHECK);
      expect(await sqlState(account('gst_payable', { booking_id: randomUUID() }))).toBe(CHECK);
      expect(await sqlState(account('gst_payable', { party_id: person }))).toBe(CHECK);
      expect(await sqlState(account('cash_box', {}))).toBe(CHECK);
      expect(await sqlState(account('sender_payable', { party_id: person, type: 'INCOME' }))).toBe(
        CHECK,
      );
      expect(await sqlState(account('sender_payable', { party_id: randomUUID() }))).toBe(
        FOREIGN_KEY,
      );
    });
  });

  describe('T-DB-MON-01 ledger journals: balanced at commit (deferred constraint trigger), append-only', () => {
    async function inTransaction(
      lines: number[],
      rule = 'E21',
    ): Promise<{ insert: string; commit: string }> {
      const id = randomUUID();
      const [bank, funding] = [
        await globalAccount('bank_operating'),
        await globalAccount('owner_funding'),
      ];
      await worker.query('BEGIN');
      let insert = 'ok';
      try {
        await worker.query(
          `INSERT INTO app.ldg_journal_entry (id, created_at, rule, cause_type, actor_type, occurred_at)
           VALUES ($1, $2, $3, 'test', 'SYSTEM', $2)`,
          [id, NOW, rule],
        );
        for (const [i, amount] of lines.entries()) {
          await worker.query(
            `INSERT INTO app.ldg_posting (id, created_at, journal_entry_id, account_id, amount_paise)
             VALUES ($1, $2, $3, $4, $5)`,
            [randomUUID(), NOW, id, i % 2 === 0 ? bank : funding, amount],
          );
        }
      } catch (error) {
        insert = (error as { code?: string }).code ?? 'no-code';
      }
      const commit = await sqlState(worker.query(insert === 'ok' ? 'COMMIT' : 'ROLLBACK'));
      return { insert, commit };
    }

    it('a balanced journal commits; lines are inserted one by one inside the transaction', async () => {
      expect(await inTransaction([100, -100])).toEqual({ insert: 'ok', commit: 'ok' });
      expect(await inTransaction([250, -100, 50, -200])).toEqual({ insert: 'ok', commit: 'ok' });
      // Unbalanced after the first two lines, balanced by the third: only the state at commit counts
      expect(await inTransaction([100, -60, -40])).toEqual({ insert: 'ok', commit: 'ok' });
    });

    it('an unbalanced journal, a one-line journal and a journal without postings fail at commit, not at insert', async () => {
      expect(await inTransaction([100, -99])).toEqual({ insert: 'ok', commit: CHECK });
      expect(await inTransaction([100])).toEqual({ insert: 'ok', commit: CHECK });
      expect(await inTransaction([])).toEqual({ insert: 'ok', commit: CHECK });
    });

    it('a zero line, an unknown rule and a self-reversal are refused at insert; reverses_entry_id references a journal', async () => {
      expect((await inTransaction([0, 0])).insert).toBe(CHECK);
      expect(await inTransaction([100, -100], 'E16')).toEqual({ insert: CHECK, commit: 'ok' });
      const id = randomUUID();
      expect(
        await sqlState(
          worker.query(
            `INSERT INTO app.ldg_journal_entry (id, created_at, rule, cause_type, actor_type, occurred_at, reverses_entry_id)
             VALUES ($1, $2, 'E1', 'test', 'SYSTEM', $2, $1)`,
            [id, NOW],
          ),
        ),
      ).toBe(CHECK);
      const reversed = await journal('E1');
      const reversal = randomUUID();
      await worker.query(
        `WITH j AS (INSERT INTO app.ldg_journal_entry
                      (id, created_at, rule, cause_type, actor_type, occurred_at, reverses_entry_id)
                    VALUES ($1, $2, 'E1', 'test', 'SYSTEM', $2, $3) RETURNING id)
         INSERT INTO app.ldg_posting (id, created_at, journal_entry_id, account_id, amount_paise)
         SELECT gen_random_uuid(), $2, j.id, a.id, x.amount
           FROM j CROSS JOIN (VALUES ('bank_operating', -100::bigint), ('owner_funding', 100::bigint)) AS x(code, amount)
           JOIN app.ldg_account a ON a.code = x.code AND a.party_id IS NULL AND a.booking_id IS NULL`,
        [reversal, NOW, reversed],
      );
      expect(
        await sqlState(
          worker.query(
            `INSERT INTO app.ldg_journal_entry (id, created_at, rule, cause_type, actor_type, occurred_at, reverses_entry_id)
             VALUES ($1, $2, 'E1', 'test', 'SYSTEM', $2, $3)`,
            [randomUUID(), NOW, randomUUID()],
          ),
        ),
      ).toBe(FOREIGN_KEY);
    });

    it('ldg_party_balance: one row per account, account FK; updatable, not deletable', async () => {
      const person = await rows.user(worker);
      const accountId = await insertRow(worker, 'ldg_account', {
        id: randomUUID(),
        updated_at: NOW,
        code: 'traveler_earnings_payable',
        type: 'LIABILITY',
        party_id: person,
      });
      const balance = () =>
        worker.query(`INSERT INTO app.ldg_party_balance (account_id, updated_at) VALUES ($1, $2)`, [
          accountId,
          NOW,
        ]);
      await balance();
      expect(await sqlState(balance())).toBe(UNIQUE);
      expect(
        await sqlState(
          worker.query(
            `INSERT INTO app.ldg_party_balance (account_id, updated_at) VALUES ($1, $2)`,
            [randomUUID(), NOW],
          ),
        ),
      ).toBe(FOREIGN_KEY);
      await worker.query(
        `UPDATE app.ldg_party_balance SET balance_paise = balance_paise + 500, version = version + 1
          WHERE account_id = $1`,
        [accountId],
      );
      expect(
        await sqlState(
          worker.query(`DELETE FROM app.ldg_party_balance WHERE account_id = $1`, [accountId]),
        ),
      ).toBe(NO_PRIVILEGE);
    });
  });

  describe('T-DB-MON-01 append tables refuse UPDATE and DELETE (trigger and grant; money spec §2.3)', () => {
    it.each(APPEND_TABLES)('%s', async (table) => {
      // A row exists in each table: one journal with its postings, plus one row per other table.
      await journal();
      await worker.query(
        `INSERT INTO app.pay_provider_event (id, created_at, provider, event_id, event_type, payload_enc, refs,
           signature_valid) VALUES ($1, $2, 'fake', $3, 'payment.captured', $4, ARRAY['order:x'], true)`,
        [randomUUID(), NOW, randomUUID(), randomBytes()],
      );
      await worker.query(
        `INSERT INTO app.pay_provider_call (id, created_at, kind, target_type, target_id, ref, attempt_no, outcome,
           duration_ms) VALUES ($1, $2, 'ORDER', 'PAYMENT_ATTEMPT', $3::uuid, 'order:' || $3::text, 1, 'OK', 42)`,
        [randomUUID(), NOW, randomUUID()],
      );
      for (const events of ['pay_state_event', 'ldg_state_event']) {
        await worker.query(
          `INSERT INTO app.${events} (id, created_at, aggregate_type, aggregate_id, to_status, cause, actor_type,
             request_id) VALUES ($1, $2, 'payment_attempt', $3, 'CREATED', 'CHECKOUT', 'SYSTEM', 'req-test')`,
          [randomUUID(), NOW, randomUUID()],
        );
      }
      expect(await sqlState(worker.query(`UPDATE app.${table} SET id = id`))).toBe(NO_PRIVILEGE);
      expect(await sqlState(worker.query(`DELETE FROM app.${table}`))).toBe(NO_PRIVILEGE);
      expect(await sqlState(owner.query(`UPDATE app.${table} SET id = id`))).toBe(APPEND_REJECTED);
      expect(await sqlState(owner.query(`DELETE FROM app.${table}`))).toBe(APPEND_REJECTED);
    });

    it('pay_provider_event: one row per provider event id; provider is an adapter name; refs default empty', async () => {
      const eventId = randomUUID();
      const event = (provider = 'fake') =>
        worker.query(
          `INSERT INTO app.pay_provider_event (id, created_at, provider, event_id, event_type, payload_enc,
             signature_valid) VALUES ($1, $2, $3, $4, 'payment.captured', $5, true)`,
          [randomUUID(), NOW, provider, eventId, randomBytes()],
        );
      await event();
      expect(await sqlState(event())).toBe(UNIQUE);
      expect(await sqlState(event('razorpay'))).toBe(CHECK);
      const { rows: found } = await owner.query<{ refs: string[] }>(
        `SELECT refs FROM app.pay_provider_event WHERE event_id = $1`,
        [eventId],
      );
      expect(found[0]?.refs).toEqual([]);
    });

    it('pay_provider_event: processed_at may be set once, from NULL, by the worker only (P5-03, money spec §5.5)', async () => {
      const id = randomUUID();
      await worker.query(
        `INSERT INTO app.pay_provider_event (id, created_at, provider, event_id, event_type, payload_enc,
           signature_valid) VALUES ($1, $2, 'fake', $3, 'payment.captured', $4, true)`,
        [id, NOW, randomUUID(), randomBytes()],
      );
      const mark = (client: pg.Client) =>
        client.query(`UPDATE app.pay_provider_event SET processed_at = $2 WHERE id = $1`, [
          id,
          NOW,
        ]);
      // Any other column, even together with processed_at: no privilege (worker) or the trigger (owner).
      expect(
        await sqlState(
          worker.query(
            `UPDATE app.pay_provider_event SET processed_at = $2, event_type = 'x' WHERE id = $1`,
            [id, NOW],
          ),
        ),
      ).toBe(NO_PRIVILEGE);
      expect(
        await sqlState(
          owner.query(
            `UPDATE app.pay_provider_event SET processed_at = $2, refs = ARRAY['order:y'] WHERE id = $1`,
            [id, NOW],
          ),
        ),
      ).toBe(APPEND_REJECTED);
      expect(await sqlState(mark(worker))).toBe('ok');
      // Once set, never changed again, by anyone.
      expect(await sqlState(mark(worker))).toBe(APPEND_REJECTED);
      expect(
        await sqlState(
          owner.query(`UPDATE app.pay_provider_event SET processed_at = NULL WHERE id = $1`, [id]),
        ),
      ).toBe(APPEND_REJECTED);
    });

    it('pay_provider_call: kind, outcome, attempt number ≥ 1', async () => {
      const call = (over: Record<string, unknown>) =>
        insertRow(worker, 'pay_provider_call', {
          id: randomUUID(),
          created_at: NOW,
          kind: 'REFUND',
          target_type: 'REFUND',
          target_id: randomUUID(),
          ref: 'refund:x:1',
          attempt_no: 1,
          outcome: 'TIMEOUT',
          duration_ms: 10_000,
          ...over,
        });
      expect(await sqlState(call({}))).toBe('ok');
      expect(await sqlState(call({ kind: 'CAPTURE' }))).toBe(CHECK);
      expect(await sqlState(call({ outcome: 'ERROR' }))).toBe(CHECK);
      expect(await sqlState(call({ attempt_no: 0 }))).toBe(CHECK);
    });
  });

  describe('T-DB-MON-01 pay_payment_attempt', () => {
    it('two CREATED/PENDING attempts for one booking → unique violation; a finished attempt does not count (OP-5 a)', async () => {
      const bookingId = randomUUID();
      await attempt({ booking_id: bookingId });
      expect(await sqlState(attempt({ booking_id: bookingId }))).toBe(UNIQUE);
      expect(await sqlState(attempt({ booking_id: bookingId, status: 'PENDING' }))).toBe(UNIQUE);
      const other = randomUUID();
      await attempt({ booking_id: other, status: 'PENDING' });
      expect(await sqlState(attempt({ booking_id: other }))).toBe(UNIQUE);
      const third = randomUUID();
      await attempt({ booking_id: third, status: 'FAILED' });
      await attempt({ booking_id: third, status: 'EXPIRED' });
      expect(await sqlState(attempt({ booking_id: third }))).toBe('ok');
    });

    it('status, provider (`fake` until the vendor is chosen), amount > 0, ref `order:<id>` unique, a success names payment and capture time', async () => {
      expect(await sqlState(attempt({ status: 'CAPTURED' }))).toBe(CHECK);
      expect(await sqlState(attempt({ provider: 'razorpay' }))).toBe(CHECK);
      expect(await sqlState(attempt({ amount_paise: 0 }))).toBe(CHECK);
      expect(await sqlState(attempt({ provider_order_ref: `order:${randomUUID()}` }))).toBe(CHECK);
      expect(await sqlState(attempt({ status: 'SUCCEEDED' }))).toBe(CHECK);
      expect(
        await sqlState(
          attempt({ status: 'SUCCEEDED', provider_payment_id: 'pay_1', captured_at: NOW }),
        ),
      ).toBe('ok');
    });

    it('booking_id has no FK (schema §9.2); poll-pending due index and booking index exist', async () => {
      expect(await sqlState(attempt({ booking_id: randomUUID() }))).toBe('ok');
      const { rows: defs } = await owner.query<{ name: string; def: string }>(
        `SELECT indexname AS name, indexdef AS def FROM pg_indexes
          WHERE schemaname = 'app' AND tablename = 'pay_payment_attempt' ORDER BY 1`,
      );
      const byName = Object.fromEntries(defs.map((d) => [d.name, d.def]));
      expect(byName['pay_payment_attempt_poll_due_idx']).toMatch(
        /\(status, created_at\) WHERE \(status = ANY \(ARRAY\['CREATED'::text, 'PENDING'::text\]\)\)/,
      );
      expect(byName['pay_payment_attempt_booking_id_idx']).toBeDefined();
    });
  });

  describe('T-DB-MON-01 pay_refund', () => {
    it('two AUTOMATIC refunds for one attempt → unique violation; other kinds may repeat', async () => {
      const attemptId = await attempt({
        status: 'SUCCEEDED',
        provider_payment_id: 'pay_2',
        captured_at: NOW,
      });
      await refund({ payment_attempt_id: attemptId, kind: 'AUTOMATIC' });
      expect(await sqlState(refund({ payment_attempt_id: attemptId, kind: 'AUTOMATIC' }))).toBe(
        UNIQUE,
      );
      await refund({ payment_attempt_id: attemptId, kind: 'MANUAL' });
      expect(await sqlState(refund({ payment_attempt_id: attemptId, kind: 'MANUAL' }))).toBe('ok');
    });

    it('exactly one of attempt and dues link; kind, status, amount, attempt number, ref `refund:<id>:<n>`, actor type; FKs', async () => {
      const attemptId = await attempt({ status: 'FAILED' });
      const person = await rows.user(worker);
      const linkId = await link(person, { status: 'PAID', paid_at: NOW, paid_amount_paise: 6000 });
      expect(await sqlState(refund({}))).toBe(CHECK);
      expect(
        await sqlState(refund({ payment_attempt_id: attemptId, dues_payment_link_id: linkId })),
      ).toBe(CHECK);
      expect(
        await sqlState(refund({ dues_payment_link_id: linkId, kind: 'DUES_OVERPAYMENT' })),
      ).toBe('ok');
      const base = { payment_attempt_id: attemptId };
      expect(await sqlState(refund({ ...base, kind: 'GOODWILL' }))).toBe(CHECK);
      expect(await sqlState(refund({ ...base, status: 'PENDING' }))).toBe(CHECK);
      expect(await sqlState(refund({ ...base, amount_paise: 0 }))).toBe(CHECK);
      expect(await sqlState(refund({ ...base, attempt_no: 0 }))).toBe(CHECK);
      expect(await sqlState(refund({ ...base, requested_by_actor_type: 'BOT' }))).toBe(CHECK);
      const id = randomUUID();
      expect(await sqlState(refund({ ...base, id, ref: `refund:${id}` }))).toBe(CHECK);
      expect(await sqlState(refund({ ...base, attempt_no: 2 }))).toBe('ok');
      expect(await sqlState(refund({ payment_attempt_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(await sqlState(refund({ dues_payment_link_id: randomUUID() }))).toBe(FOREIGN_KEY);
      // booking_id and approval_id have no FK (schema §9.2)
      expect(
        await sqlState(refund({ ...base, booking_id: randomUUID(), approval_id: randomUUID() })),
      ).toBe('ok');
    });

    it('the resolve-unknown / poll due index covers UNKNOWN, FAILED and SUBMITTED', async () => {
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'app' AND indexname = 'pay_refund_due_idx'`,
      );
      expect(defs[0]?.def).toMatch(
        /\(status, submitted_at\) WHERE \(status = ANY \(ARRAY\['UNKNOWN'::text, 'FAILED'::text, 'SUBMITTED'::text\]\)\)/,
      );
    });
  });

  describe('T-DB-MON-01 pay_dues_payment_link and pay_beneficiary', () => {
    it('two OPEN links for one person → unique violation; a closed link does not count', async () => {
      const person = await rows.user(worker);
      await link(person);
      expect(await sqlState(link(person))).toBe(UNIQUE);
      const other = await rows.user(worker);
      await link(other, { status: 'EXPIRED' });
      await link(other, { status: 'CANCELLED' });
      expect(await sqlState(link(other))).toBe('ok');
    });

    it('status, amount, ref `link:<id>`, a paid link records amount and time; person FK; checkout_url column (OP-5 c)', async () => {
      const person = await rows.user(worker);
      expect(await sqlState(link(person, { status: 'SENT' }))).toBe(CHECK);
      expect(await sqlState(link(person, { amount_paise: 0 }))).toBe(CHECK);
      expect(await sqlState(link(person, { ref: `link:${randomUUID()}` }))).toBe(CHECK);
      expect(await sqlState(link(person, { status: 'PAID' }))).toBe(CHECK);
      expect(await sqlState(link(person, { status: 'PAID', paid_at: NOW }))).toBe(CHECK);
      expect(
        await sqlState(
          link(person, {
            status: 'PAID',
            paid_at: NOW,
            paid_amount_paise: 5000,
            checkout_url: 'https://pay.example/l/1',
          }),
        ),
      ).toBe('ok');
      expect(await sqlState(link(randomUUID(), { status: 'EXPIRED' }))).toBe(FOREIGN_KEY);
    });

    it('two VERIFIED beneficiaries for one person → unique violation; kind, status, name match 0 … 10 000, verified/replaced times', async () => {
      const person = await rows.user(worker);
      const beneficiary = (over: Record<string, unknown>) =>
        insertRow(worker, 'pay_beneficiary', {
          id: randomUUID(),
          updated_at: NOW,
          person_id: person,
          kind: 'UPI',
          details_enc: randomBytes(),
          masked: 'ab****@okbank',
          status: 'PENDING',
          ...over,
        });
      const verified = { status: 'VERIFIED', verified_at: NOW, name_match_bp: 10_000 };
      await beneficiary(verified);
      expect(await sqlState(beneficiary(verified))).toBe(UNIQUE);
      expect(
        await sqlState(beneficiary({ ...verified, status: 'REPLACED', replaced_at: NOW })),
      ).toBe('ok');
      expect(await sqlState(beneficiary({ status: 'FAILED', name_match_bp: 0 }))).toBe('ok');
      expect(await sqlState(beneficiary({ kind: 'CARD' }))).toBe(CHECK);
      expect(await sqlState(beneficiary({ status: 'ACTIVE' }))).toBe(CHECK);
      expect(await sqlState(beneficiary({ name_match_bp: 10_001 }))).toBe(CHECK);
      expect(await sqlState(beneficiary({ status: 'VERIFIED' }))).toBe(CHECK);
      expect(await sqlState(beneficiary({ ...verified, status: 'REPLACED' }))).toBe(CHECK);
      expect(await sqlState(beneficiary({ replaced_at: NOW }))).toBe(CHECK);
      expect(await sqlState(beneficiary({ person_id: randomUUID() }))).toBe(FOREIGN_KEY);
    });
  });

  describe('T-DB-MON-01 pay_hold, pay_release_instruction, pay_reconciliation_item', () => {
    const hold = (over: Record<string, unknown>) =>
      insertRow(worker, 'pay_hold', {
        id: randomUUID(),
        updated_at: NOW,
        type: 'RECONCILIATION',
        target_type: 'BOOKING',
        target_id: randomUUID(),
        reason: 'reconciliation item',
        placed_by_actor_type: 'SYSTEM',
        ...over,
      });

    it('two active holds with one source_ref on one target → unique violation; released or other refs do not count (OP-5 d)', async () => {
      const target = { target_id: randomUUID(), source_ref: 'recon:1' };
      const first = await hold(target);
      expect(await sqlState(hold(target))).toBe(UNIQUE);
      expect(await sqlState(hold({ ...target, source_ref: 'recon:2' }))).toBe('ok');
      expect(await sqlState(hold({ ...target, type: 'DISPUTE' }))).toBe('ok');
      expect(await sqlState(hold({ target_id: target.target_id }))).toBe('ok');
      expect(await sqlState(hold({ target_id: target.target_id }))).toBe('ok');
      await worker.query(
        `UPDATE app.pay_hold SET released_at = $2, released_by_actor_type = 'SYSTEM' WHERE id = $1`,
        [first, NOW],
      );
      expect(await sqlState(hold(target))).toBe('ok');
    });

    it('type, target type, actor types; a release names who released it', async () => {
      expect(await sqlState(hold({ type: 'FRAUD' }))).toBe(CHECK);
      expect(await sqlState(hold({ target_type: 'TRIP' }))).toBe(CHECK);
      expect(await sqlState(hold({ placed_by_actor_type: 'BOT' }))).toBe(CHECK);
      expect(await sqlState(hold({ released_at: NOW }))).toBe(CHECK);
      expect(await sqlState(hold({ released_by_actor_type: 'STAFF' }))).toBe(CHECK);
      expect(
        await sqlState(
          hold({
            released_at: NOW,
            released_by_actor_type: 'STAFF',
            released_by_actor_id: randomUUID(),
          }),
        ),
      ).toBe('ok');
    });

    const instruction = (over: Record<string, unknown>) => {
      const bookingId = (over['booking_id'] as string | undefined) ?? randomUUID();
      return insertRow(worker, 'pay_release_instruction', {
        id: randomUUID(),
        updated_at: NOW,
        ref: `release:${bookingId}:${(over['kind'] as string | undefined) ?? 'PLATFORM_SHARE'}:${randomUUID()}`,
        kind: 'PLATFORM_SHARE',
        booking_id: bookingId,
        amount_paise: 2637,
        status: 'PLANNED',
        ...over,
      });
    };

    it('two PLATFORM_SHARE (or RETAINED) instructions for one booking → unique violation (OP-5 e)', async () => {
      const bookingId = randomUUID();
      await instruction({ booking_id: bookingId });
      expect(await sqlState(instruction({ booking_id: bookingId }))).toBe(UNIQUE);
      expect(await sqlState(instruction({ booking_id: bookingId, status: 'FAILED' }))).toBe(UNIQUE);
      await instruction({ booking_id: bookingId, kind: 'RETAINED' });
      expect(await sqlState(instruction({ booking_id: bookingId, kind: 'RETAINED' }))).toBe(UNIQUE);
    });

    it('kind, status, amount, attempt number; DEDUCTIONS names a payout (no FK until P8-01), the others a booking; ref unique', async () => {
      expect(await sqlState(instruction({ kind: 'FEES' }))).toBe(CHECK);
      expect(await sqlState(instruction({ status: 'PAID' }))).toBe(CHECK);
      expect(await sqlState(instruction({ amount_paise: -1 }))).toBe(CHECK);
      expect(await sqlState(instruction({ attempt_no: 0 }))).toBe(CHECK);
      expect(await sqlState(instruction({ booking_id: null }))).toBe(CHECK);
      expect(await sqlState(instruction({ payout_id: randomUUID() }))).toBe(CHECK);
      expect(await sqlState(instruction({ kind: 'DEDUCTIONS' }))).toBe(CHECK);
      const payoutId = randomUUID();
      expect(
        await sqlState(
          insertRow(worker, 'pay_release_instruction', {
            id: randomUUID(),
            updated_at: NOW,
            ref: `release:${payoutId}:DEDUCTIONS`,
            kind: 'DEDUCTIONS',
            payout_id: payoutId,
            amount_paise: 500,
            status: 'PLANNED',
          }),
        ),
      ).toBe('ok');
      const ref = `release:${randomUUID()}:PLATFORM_SHARE`;
      await instruction({ ref });
      expect(await sqlState(instruction({ ref }))).toBe(UNIQUE);
    });

    const reconItem = (over: Record<string, unknown>) =>
      insertRow(worker, 'pay_reconciliation_item', {
        id: randomUUID(),
        updated_at: NOW,
        run_date: '2026-12-30',
        type: 'STATUS_MISMATCH',
        provider_ref: `order:${randomUUID()}`,
        status: 'OPEN',
        ...over,
      });

    it('RETRIES_EXHAUSTED (OP-6); two OPEN items for one type and provider ref → unique violation (OP-5 f); target both or neither', async () => {
      const refundTarget = { target_type: 'REFUND', target_id: randomUUID() };
      expect(
        await sqlState(
          reconItem({ type: 'RETRIES_EXHAUSTED', provider_ref: null, ...refundTarget }),
        ),
      ).toBe('ok');
      const providerRef = `refund:${randomUUID()}:3`;
      await reconItem({ provider_ref: providerRef });
      expect(await sqlState(reconItem({ provider_ref: providerRef }))).toBe(UNIQUE);
      expect(
        await sqlState(reconItem({ provider_ref: providerRef, type: 'AMOUNT_MISMATCH' })),
      ).toBe('ok');
      expect(
        await sqlState(
          reconItem({ provider_ref: providerRef, status: 'RESOLVED', resolved_at: NOW }),
        ),
      ).toBe('ok');
      expect(await sqlState(reconItem({ type: 'DUPLICATE' }))).toBe(CHECK);
      expect(await sqlState(reconItem({ status: 'CLOSED' }))).toBe(CHECK);
      expect(await sqlState(reconItem({ target_type: 'PAYOUT', target_id: randomUUID() }))).toBe(
        CHECK,
      );
      expect(await sqlState(reconItem({ target_type: 'REFUND' }))).toBe(CHECK);
      expect(await sqlState(reconItem({ target_id: randomUUID() }))).toBe(CHECK);
      expect(await sqlState(reconItem({ status: 'RESOLVED' }))).toBe(CHECK);
      expect(await sqlState(reconItem({ resolved_at: NOW }))).toBe(CHECK);
    });
  });

  describe('T-DB-MON-01 pay_cash_confirmation, pay_person_fy_gross, pay_payable_item', () => {
    it('pay_cash_confirmation: one per delivery and stage; stage; amount; confirming user FK; delivery_id has no FK', async () => {
      const user = await rows.user(worker);
      const confirmation = (over: Record<string, unknown>) =>
        insertRow(worker, 'pay_cash_confirmation', {
          id: randomUUID(),
          updated_at: NOW,
          delivery_id: randomUUID(),
          stage: 'PICKUP',
          amount_paise: 14_900,
          confirmed_by_user_id: user,
          ...over,
        });
      const deliveryId = randomUUID();
      await confirmation({ delivery_id: deliveryId });
      expect(await sqlState(confirmation({ delivery_id: deliveryId }))).toBe(UNIQUE);
      expect(await sqlState(confirmation({ delivery_id: deliveryId, stage: 'DELIVERY' }))).toBe(
        'ok',
      );
      expect(await sqlState(confirmation({ stage: 'RETURN' }))).toBe(CHECK);
      expect(await sqlState(confirmation({ amount_paise: 0 }))).toBe(CHECK);
      expect(await sqlState(confirmation({ confirmed_by_user_id: randomUUID() }))).toBe(
        FOREIGN_KEY,
      );
    });

    it('pay_person_fy_gross: created empty; one row per person and financial year `yyyy-yy`; person FK', async () => {
      const { rows: count } = await owner.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.pay_person_fy_gross`,
      );
      expect(count[0]?.n).toBe(0);
      const person = await rows.user(worker);
      const gross = (fy: string, personId = person, paise = 12_263) =>
        worker.query(
          `INSERT INTO app.pay_person_fy_gross (person_id, fy, gross_paise, updated_at) VALUES ($1, $2, $3, $4)`,
          [personId, fy, paise, NOW],
        );
      await gross('2026-27');
      expect(await sqlState(gross('2026-27'))).toBe(UNIQUE);
      expect(await sqlState(gross('2027-28'))).toBe('ok');
      expect(await sqlState(gross('FY2026'))).toBe(CHECK);
      expect(await sqlState(gross('2028-29', person, -1))).toBe(CHECK);
      expect(await sqlState(gross('2026-27', randomUUID()))).toBe(FOREIGN_KEY);
    });

    it('pay_payable_item: lists, amount, DUES_FUNDED ⇔ contingent credit; person, credit and journal FKs; booking_id has no FK', async () => {
      const traveler = await rows.user(worker);
      const journalId = await journal('E15');
      const itemId = await duesItem(traveler, journalId, { role: 'TRAVELER' });
      const creditId = await insertRow(worker, 'ldg_contingent_credit', {
        id: randomUUID(),
        updated_at: NOW,
        traveler_id: traveler,
        dues_item_id: itemId,
        amount_paise: 800,
        status: 'OPEN',
      });
      const payable = (over: Record<string, unknown>) =>
        insertRow(worker, 'pay_payable_item', {
          id: randomUUID(),
          updated_at: NOW,
          person_id: traveler,
          person_role: 'TRAVELER',
          source: 'EARNING',
          funding: 'ESCROW',
          booking_id: randomUUID(),
          amount_paise: 12_263,
          status: 'PENDING_WINDOW',
          journal_entry_id: journalId,
          ...over,
        });
      expect(await sqlState(payable({}))).toBe('ok');
      expect(
        await sqlState(
          payable({ source: 'DUES_FUNDED', funding: 'MERCHANT', contingent_credit_id: creditId }),
        ),
      ).toBe('ok');
      expect(await sqlState(payable({ source: 'DUES_FUNDED' }))).toBe(CHECK);
      expect(await sqlState(payable({ contingent_credit_id: creditId }))).toBe(CHECK);
      expect(await sqlState(payable({ person_role: 'RECIPIENT' }))).toBe(CHECK);
      expect(await sqlState(payable({ source: 'TIP' }))).toBe(CHECK);
      expect(await sqlState(payable({ funding: 'BANK' }))).toBe(CHECK);
      expect(await sqlState(payable({ status: 'READY' }))).toBe(CHECK);
      expect(await sqlState(payable({ amount_paise: 0 }))).toBe(CHECK);
      expect(await sqlState(payable({ person_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(await sqlState(payable({ journal_entry_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(
        await sqlState(payable({ source: 'DUES_FUNDED', contingent_credit_id: randomUUID() })),
      ).toBe(FOREIGN_KEY);
    });
  });

  describe('T-DB-MON-01 ldg_dues_item, ldg_dues_allocation, ldg_contingent_credit', () => {
    it('ldg_dues_item: lists, amount, paid + reversed ≤ amount and never negative; one COD_OUTBOUND item per booking (E25)', async () => {
      const person = await rows.user(worker);
      const journalId = await journal('E23');
      const item = (over: Record<string, unknown>) => duesItem(person, journalId, over);
      expect(await sqlState(item({ role: 'RECIPIENT' }))).toBe(CHECK);
      expect(await sqlState(item({ source: 'LATE_FEE' }))).toBe(CHECK);
      expect(await sqlState(item({ amount_paise: 0 }))).toBe(CHECK);
      expect(await sqlState(item({ paid_amount_paise: -1 }))).toBe(CHECK);
      expect(await sqlState(item({ reversed_amount_paise: -1 }))).toBe(CHECK);
      expect(await sqlState(item({ paid_amount_paise: 600, reversed_amount_paise: 401 }))).toBe(
        CHECK,
      );
      expect(await sqlState(item({ paid_amount_paise: 600, reversed_amount_paise: 400 }))).toBe(
        'ok',
      );
      const bookingId = randomUUID();
      const outbound = { source: 'COD_OUTBOUND', role: 'SENDER', booking_id: bookingId };
      await item(outbound);
      expect(await sqlState(item(outbound))).toBe(UNIQUE);
      expect(await sqlState(item({ ...outbound, source: 'RETURN_LEG' }))).toBe('ok');
      expect(await sqlState(item({ person_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(await sqlState(item({ journal_entry_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(await sqlState(item({ reversal_journal_entry_id: randomUUID() }))).toBe(FOREIGN_KEY);
    });

    it('ldg_dues_allocation: source type, amount, a reversal names its journal; dues item FK; source_id has no FK', async () => {
      const person = await rows.user(worker);
      const journalId = await journal('E14');
      const itemId = await duesItem(person, journalId);
      const allocation = (over: Record<string, unknown>) =>
        insertRow(worker, 'ldg_dues_allocation', {
          id: randomUUID(),
          updated_at: NOW,
          dues_item_id: itemId,
          source_type: 'LINK',
          source_id: randomUUID(),
          amount_paise: 400,
          journal_entry_id: journalId,
          ...over,
        });
      expect(await sqlState(allocation({}))).toBe('ok');
      expect(await sqlState(allocation({ source_type: 'CASH' }))).toBe(CHECK);
      expect(await sqlState(allocation({ amount_paise: 0 }))).toBe(CHECK);
      expect(await sqlState(allocation({ reversed_at: NOW }))).toBe(CHECK);
      expect(await sqlState(allocation({ reversal_journal_entry_id: journalId }))).toBe(CHECK);
      expect(
        await sqlState(allocation({ reversed_at: NOW, reversal_journal_entry_id: journalId })),
      ).toBe('ok');
      expect(await sqlState(allocation({ dues_item_id: randomUUID() }))).toBe(FOREIGN_KEY);
    });

    it('ldg_contingent_credit: status, amount, 0 ≤ funded ≤ amount; traveler and dues item FKs', async () => {
      const traveler = await rows.user(worker);
      const journalId = await journal('E23');
      const itemId = await duesItem(traveler, journalId);
      const credit = (over: Record<string, unknown>) =>
        insertRow(worker, 'ldg_contingent_credit', {
          id: randomUUID(),
          updated_at: NOW,
          traveler_id: traveler,
          dues_item_id: itemId,
          booking_id: randomUUID(),
          amount_paise: 800,
          status: 'OPEN',
          ...over,
        });
      expect(await sqlState(credit({ status: 'PAID' }))).toBe(CHECK);
      expect(await sqlState(credit({ amount_paise: 0 }))).toBe(CHECK);
      expect(await sqlState(credit({ funded_amount_paise: -1 }))).toBe(CHECK);
      expect(await sqlState(credit({ funded_amount_paise: 801 }))).toBe(CHECK);
      expect(await sqlState(credit({ funded_amount_paise: 800, status: 'FUNDED' }))).toBe('ok');
      expect(await sqlState(credit({ traveler_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(await sqlState(credit({ dues_item_id: randomUUID() }))).toBe(FOREIGN_KEY);
    });
  });

  describe('T-DB-MON-01 foreign keys, grants and orphan checks', () => {
    it('foreign keys: inside money and to idn_user only; none on booking_id, delivery_id, target_id, source_id, approval_id or payout_id', async () => {
      const { rows: fks } = await owner.query<{ table: string; column: string; target: string }>(
        `SELECT t.relname AS table, a.attname AS column, (SELECT relname FROM pg_class WHERE oid = c.confrelid) AS target
           FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
          WHERE c.contype = 'f' AND (t.relname LIKE 'pay\\_%' OR t.relname LIKE 'ldg\\_%') ORDER BY 1, 2`,
      );
      expect(fks.map((f) => `${f.table}.${f.column} → ${f.target}`)).toEqual([
        'ldg_account.party_id → idn_user',
        'ldg_contingent_credit.dues_item_id → ldg_dues_item',
        'ldg_contingent_credit.traveler_id → idn_user',
        'ldg_dues_allocation.dues_item_id → ldg_dues_item',
        'ldg_dues_allocation.journal_entry_id → ldg_journal_entry',
        'ldg_dues_allocation.reversal_journal_entry_id → ldg_journal_entry',
        'ldg_dues_item.journal_entry_id → ldg_journal_entry',
        'ldg_dues_item.person_id → idn_user',
        'ldg_dues_item.reversal_journal_entry_id → ldg_journal_entry',
        'ldg_journal_entry.reverses_entry_id → ldg_journal_entry',
        'ldg_party_balance.account_id → ldg_account',
        'ldg_posting.account_id → ldg_account',
        'ldg_posting.journal_entry_id → ldg_journal_entry',
        'pay_beneficiary.person_id → idn_user',
        'pay_cash_confirmation.confirmed_by_user_id → idn_user',
        'pay_dues_payment_link.person_id → idn_user',
        'pay_payable_item.contingent_credit_id → ldg_contingent_credit',
        'pay_payable_item.journal_entry_id → ldg_journal_entry',
        'pay_payable_item.person_id → idn_user',
        'pay_person_fy_gross.person_id → idn_user',
        'pay_refund.dues_payment_link_id → pay_dues_payment_link',
        'pay_refund.payer_person_id → idn_user',
        'pay_refund.payment_attempt_id → pay_payment_attempt',
      ]);
    });

    it('no DELETE on any money table; append tables are SELECT, INSERT; the view is readable', async () => {
      const privileges = async (table: string, role: string) =>
        (
          await owner.query<{ privs: string[] }>(
            `SELECT array(SELECT p FROM unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
                           WHERE has_table_privilege($2, $1::regclass, p)) AS privs`,
            [`app.${table}`, role],
          )
        ).rows[0]?.privs;
      for (const role of ['api_rw', 'worker_rw']) {
        for (const table of MUTABLE_TABLES) {
          expect(await privileges(table, role), `${table} ${role}`).toEqual([
            'SELECT',
            'INSERT',
            'UPDATE',
          ]);
        }
        for (const table of APPEND_TABLES) {
          expect(await privileges(table, role), `${table} ${role}`).toEqual(['SELECT', 'INSERT']);
        }
        expect(await privileges('ldg_v_party_dues', role)).toEqual(['SELECT']);
      }
    });

    it('orphan checks (money spec §2.3): each finds a row whose booking, approval or delivery (P6-01) does not exist', async () => {
      const ghost = randomUUID();
      const attemptId = await attempt({ booking_id: ghost });
      const refundId = await refund({
        payment_attempt_id: attemptId,
        booking_id: ghost,
        approval_id: randomUUID(),
      });
      const traveler = await rows.user(worker);
      const payableId = await insertRow(worker, 'pay_payable_item', {
        id: randomUUID(),
        updated_at: NOW,
        person_id: traveler,
        person_role: 'TRAVELER',
        source: 'EARNING',
        funding: 'ESCROW',
        booking_id: ghost,
        amount_paise: 100,
        status: 'ELIGIBLE',
        journal_entry_id: await journal('E12'),
      });
      const releaseId = await insertRow(worker, 'pay_release_instruction', {
        id: randomUUID(),
        updated_at: NOW,
        ref: `release:${ghost}:RETAINED`,
        kind: 'RETAINED',
        booking_id: ghost,
        amount_paise: 100,
        status: 'PLANNED',
      });
      const reconId = await insertRow(worker, 'pay_reconciliation_item', {
        id: randomUUID(),
        updated_at: NOW,
        run_date: '2026-12-30',
        type: 'ESCROW_RESIDUAL',
        booking_id: ghost,
        status: 'OPEN',
      });
      // P6-01 (custody spec §2.2): a cash confirmation naming a delivery that does not exist
      const cashId = await insertRow(worker, 'pay_cash_confirmation', {
        id: randomUUID(),
        updated_at: NOW,
        delivery_id: ghost,
        stage: 'PICKUP',
        amount_paise: 14_900,
        confirmed_by_user_id: traveler,
      });
      const expected: Record<string, string> = {
        'money.cash-delivery': cashId,
        'money.attempt-booking': attemptId,
        'money.refund-booking': refundId,
        'money.payable-booking': payableId,
        'money.release-booking': releaseId,
        'money.recon-booking': reconId,
        'money.refund-approval': refundId,
      };
      expect(MONEY_ORPHAN_CHECKS.map((c) => c.name).sort()).toEqual(Object.keys(expected).sort());
      for (const check of MONEY_ORPHAN_CHECKS) {
        const { rows: found } = await owner.query<{ id: string }>(check.sql);
        expect(
          found.map((r) => r.id),
          check.name,
        ).toContain(expected[check.name]);
      }
    });
  });

  describe('T-DB-MON-02 ldg_v_party_dues (schema §11; money spec §2.2)', () => {
    const DAY = 86_400_000;

    it('written-off unpaid counted; reversal decided and fully reversed excluded; role split; oldest age; count', async () => {
      const person = await rows.user(worker);
      const settled = await rows.user(worker);
      const journalId = await journal('E23');
      const at = (days: number) => new Date(NOW.getTime() - days * DAY);
      const item = (personId: string, over: Record<string, unknown>) =>
        duesItem(personId, journalId, over);
      // Counted: 1000 sender unpaid; 500 sender, 200 paid, written off → 300; 700 traveler, the oldest
      await item(person, { amount_paise: 1000, created_at: at(2) });
      await item(person, {
        amount_paise: 500,
        paid_amount_paise: 200,
        written_off_at: NOW,
        created_at: at(5),
      });
      await item(person, { role: 'TRAVELER', amount_paise: 700, created_at: at(9) });
      // Not counted: reversal decided (waiting for a leg), fully reversed, fully paid, paid + reversed = amount
      await item(person, { amount_paise: 4000, reversal_decided_at: NOW, created_at: at(30) });
      await item(person, { amount_paise: 3000, reversed_amount_paise: 3000, created_at: at(31) });
      await item(person, { amount_paise: 2000, paid_amount_paise: 2000, created_at: at(32) });
      await item(person, {
        amount_paise: 900,
        paid_amount_paise: 400,
        reversed_amount_paise: 500,
        created_at: at(33),
      });
      await item(settled, { amount_paise: 800, paid_amount_paise: 800 });

      const { rows: found } = await owner.query<Record<string, unknown>>(
        `SELECT * FROM app.ldg_v_party_dues WHERE person_id = ANY($1::uuid[])`,
        [[person, settled]],
      );
      expect(found).toEqual([
        {
          person_id: person,
          sender_outstanding_paise: '1300',
          traveler_outstanding_paise: '700',
          total_outstanding_paise: '2000',
          written_off_outstanding_paise: '300',
          oldest_unpaid_at: at(9),
          open_item_count: 3,
        },
      ]);
    });

    it('a partly reversed item counts what is left; a written-off item stays until paid (PD-58)', async () => {
      const person = await rows.user(worker);
      const journalId = await journal('E23');
      const itemId = await duesItem(person, journalId, {
        role: 'TRAVELER',
        amount_paise: 1000,
        reversed_amount_paise: 250,
        written_off_at: NOW,
      });
      const read = async () =>
        (
          await owner.query<Record<string, unknown>>(
            `SELECT traveler_outstanding_paise, written_off_outstanding_paise, open_item_count
               FROM app.ldg_v_party_dues WHERE person_id = $1`,
            [person],
          )
        ).rows;
      expect(await read()).toEqual([
        {
          traveler_outstanding_paise: '750',
          written_off_outstanding_paise: '750',
          open_item_count: 1,
        },
      ]);
      await worker.query(`UPDATE app.ldg_dues_item SET paid_amount_paise = 750 WHERE id = $1`, [
        itemId,
      ]);
      expect(await read()).toEqual([]);
    });

    it('has exactly the specified columns; amounts are bigint', async () => {
      const { rows: cols } = await owner.query<{ name: string; type: string }>(
        `SELECT column_name AS name, data_type AS type FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name = 'ldg_v_party_dues' ORDER BY ordinal_position`,
      );
      expect(cols).toEqual([
        { name: 'person_id', type: 'uuid' },
        { name: 'sender_outstanding_paise', type: 'bigint' },
        { name: 'traveler_outstanding_paise', type: 'bigint' },
        { name: 'total_outstanding_paise', type: 'bigint' },
        { name: 'written_off_outstanding_paise', type: 'bigint' },
        { name: 'oldest_unpaid_at', type: 'timestamp with time zone' },
        { name: 'open_item_count', type: 'integer' },
      ]);
    });
  });
});

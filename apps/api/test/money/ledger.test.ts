// Ledger core on a migrated database (Plan P5-02; money spec §4; arch §8.5.4, §8.5.5): T-LDG-01 balanced journals at
// commit (deferred trigger), T-LDG-02 party balance in the posting transaction (and the dues-charge entry point,
// §4.4), T-LDG-03 no deadlock between postings touching the same accounts in opposite order, T-LDG-04 sub-ledger rules
// and the chart seed, T-LDG-06 `ledger.balance-proof`. Runs as worker_rw with deadlock retries off, so a deadlock
// would surface as an error instead of being retried.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MoneyLedger } from '../../src/modules/money/contracts/index.js';
import { MoneyModule } from '../../src/modules/money/money.module.js';
import { UnconfiguredPaymentProvider } from '../../src/modules/money/payments/infrastructure/provider/unconfigured-adapter.js';
import { PaymentsModule } from '../../src/modules/money/payments/payments.module.js';
import { AuditModule } from '../../src/platform/audit/index.js';
import { ConfigModule } from '../../src/platform/config/index.js';
import {
  BALANCE_PROOF_CRON,
  BALANCE_PROOF_JOB,
  BALANCE_PROOF_METRIC,
  BalanceProof,
} from '../../src/modules/money/ledger/application/balance-proof.js';
import { Ledger, type PostingInput } from '../../src/modules/money/ledger/application/ledger.js';
import {
  InvalidPostingError,
  type LedgerLine,
} from '../../src/modules/money/ledger/domain/lines.js';
import {
  e10RefundRequested,
  e15ContingentFunded,
  e1Capture,
  e24Unmatched,
  e4PlatformShare,
  type RuleJournal,
} from '../../src/modules/money/ledger/domain/rules.js';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { Db, DbModule } from '../../src/platform/db/index.js';
import { createLogger, PinoNestLogger } from '../../src/platform/logging/index.js';
import { MaintenanceModule } from '../../src/platform/maintenance/index.js';
import { METRICS_SINK, MetricsModule } from '../../src/platform/metrics/index.js';
import { OutboxModule } from '../../src/platform/outbox/index.js';
import { ScheduledJobRegistry, SweepModule } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { seedSenderDues } from '../support/money';
import { rows, sqlState, CHECK } from '../support/rows';

const NOW = '2026-12-30T06:00:00.000Z';
const SYSTEM = { type: 'SYSTEM' as const, id: '00000000-0000-0000-0000-000000000000' };

describe('ledger core (P5-02)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: TestingModule;
  let db: Db;
  let ledger: Ledger;
  const logs = captureLogs();
  const metricLines: string[] = [];

  const post = (j: RuleJournal, extra: Partial<PostingInput> = {}): Promise<string> =>
    db.tx(() =>
      ledger.post({
        ...j,
        cause: { type: 'test', id: null },
        actor: SYSTEM,
        occurredAt: new Date(NOW),
        ...extra,
      }),
    );

  /** The account row's balance (null = no balance row) and Σ of its postings. */
  const account = async (code: string, where: { party?: string; booking?: string } = {}) => {
    const { rows: found } = await owner.query<{
      id: string;
      balance: string | null;
      total: string;
    }>(
      `SELECT a.id::text, b.balance_paise::text AS balance,
              (SELECT COALESCE(sum(amount_paise), 0)::text FROM app.ldg_posting p WHERE p.account_id = a.id) AS total
         FROM app.ldg_account a LEFT JOIN app.ldg_party_balance b ON b.account_id = a.id
        WHERE a.code = $1 AND a.party_id IS NOT DISTINCT FROM $2::uuid AND a.booking_id IS NOT DISTINCT FROM $3::uuid`,
      [code, where.party ?? null, where.booking ?? null],
    );
    const row = found[0];
    return row === undefined
      ? undefined
      : {
          count: found.length,
          balance: row.balance === null ? null : Number(row.balance),
          total: Number(row.total),
        };
  };

  const count = async (sql: string, params: unknown[] = []): Promise<number> =>
    (await owner.query<{ n: number }>(`SELECT (${sql})::int AS n`, params)).rows[0]?.n ?? 0;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    @Global()
    @Module({
      providers: [{ provide: METRICS_SINK, useValue: (line: string) => metricLines.push(line) }],
      exports: [METRICS_SINK],
    })
    class TestMetricsModule {}
    app = await Test.createTestingModule({
      imports: [
        ClockModule,
        TestMetricsModule,
        MetricsModule,
        DbModule.forRoot({ url: database.urls.worker, poolMax: 6, maxRetries: 0 }),
        OutboxModule,
        MaintenanceModule,
        SweepModule,
        ConfigModule.forRoot({ stage: 'alpha' }),
        AuditModule,
        MoneyModule,
        // P5-04: the MoneyCheckout / MoneyRefunds contracts of MoneyModule delegate to the payments module.
        PaymentsModule.forRoot({ provider: new UnconfiguredPaymentProvider() }),
      ],
    })
      .overrideProvider(Clock)
      .useValue(new TestClock(NOW))
      .compile();
    app.useLogger(
      new PinoNestLogger(createLogger({ service: 'worker', destination: logs.stream })),
    );
    await app.init();
    db = app.get(Db);
    ledger = app.get(Ledger);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    logs.clear();
    metricLines.length = 0;
    // A clean ledger for each test: the chart seed (global rows) stays.
    await owner.query(`
      TRUNCATE app.ldg_posting, app.ldg_party_balance, app.ldg_dues_allocation, app.ldg_contingent_credit,
               app.ldg_dues_item, app.ldg_journal_entry, app.plt_outbox CASCADE;
      DELETE FROM app.ldg_account WHERE party_id IS NOT NULL OR booking_id IS NOT NULL;`);
  });

  it('T-LDG-01: an unbalanced or one-line journal fails at commit (deferred trigger), not at insert', async () => {
    const worker = await database.connect('worker');
    try {
      const { rows: acc } = await worker.query<{ id: string; code: string }>(
        `SELECT id::text, code FROM app.ldg_account WHERE code IN ('suspense', 'bank_operating') ORDER BY code`,
      );
      const [bank, suspense] = acc.map((a) => a.id);
      const journal = async (lines: [string | undefined, number][]): Promise<string> => {
        await worker.query('BEGIN');
        const id = randomUUID();
        await worker.query(
          `INSERT INTO app.ldg_journal_entry (id, created_at, rule, cause_type, actor_type, occurred_at)
           VALUES ($1, $2, 'E24', 'test', 'SYSTEM', $2)`,
          [id, NOW],
        );
        // Every insert succeeds: the check waits for the commit.
        for (const [accountId, amount] of lines) {
          await worker.query(
            `INSERT INTO app.ldg_posting (id, created_at, journal_entry_id, account_id, amount_paise)
             VALUES ($1, $2, $3, $4, $5)`,
            [randomUUID(), NOW, id, accountId, amount],
          );
        }
        return sqlState(worker.query('COMMIT'));
      };
      expect(
        await journal([
          [bank, 100],
          [suspense, -99],
        ]),
      ).toBe(CHECK);
      expect(await journal([[bank, 100]])).toBe(CHECK);
      expect(await journal([])).toBe(CHECK);
      expect(await count('SELECT count(*) FROM app.ldg_journal_entry')).toBe(0);
      // A balanced journal commits.
      await worker.query('BEGIN');
      const ok = randomUUID();
      await worker.query(
        `INSERT INTO app.ldg_journal_entry (id, created_at, rule, cause_type, actor_type, occurred_at)
         VALUES ($1, $2, 'E24', 'test', 'SYSTEM', $2)`,
        [ok, NOW],
      );
      for (const [accountId, amount] of [
        [bank, 100],
        [suspense, -100],
      ] as const) {
        await worker.query(
          `INSERT INTO app.ldg_posting (id, created_at, journal_entry_id, account_id, amount_paise)
           VALUES ($1, $2, $3, $4, $5)`,
          [randomUUID(), NOW, ok, accountId, amount],
        );
      }
      await worker.query('COMMIT');
      expect(await count('SELECT count(*) FROM app.ldg_posting')).toBe(2);
    } finally {
      await worker.end();
    }
    // The posting API refuses an unbalanced journal before writing anything.
    await expect(
      post({
        rule: 'E24',
        lines: [
          { account: 'suspense', amountPaise: 1 },
          { account: 'bank_operating', amountPaise: -2 },
        ],
      }),
    ).rejects.toBeInstanceOf(InvalidPostingError);
  });

  it('T-LDG-02: party balance = Σ postings after each post; a rollback leaves both unchanged', async () => {
    const booking = randomUUID();
    const journalId = await post(e1Capture({ bookingId: booking, pricePaise: 50_000 }), {
      cause: { type: 'pay_payment_attempt', id: randomUUID() },
      providerRef: 'order:test',
    });
    const { rows: journal } = await owner.query<Record<string, unknown>>(
      `SELECT rule, cause_type, provider_ref, actor_type FROM app.ldg_journal_entry WHERE id = $1`,
      [journalId],
    );
    expect(journal).toEqual([
      {
        rule: 'E1',
        cause_type: 'pay_payment_attempt',
        provider_ref: 'order:test',
        actor_type: 'SYSTEM',
      },
    ]);
    expect(await account('provider_escrow', { booking })).toEqual({
      count: 1,
      balance: 50_000,
      total: 50_000,
    });
    expect(await account('customer_funds_held', { booking })).toEqual({
      count: 1,
      balance: -50_000,
      total: -50_000,
    });

    await post(e10RefundRequested({ bookingId: booking, refundPaise: 20_000 }));
    expect(await account('customer_funds_held', { booking })).toEqual({
      count: 1,
      balance: -30_000,
      total: -30_000,
    });

    // Rollback: the journal, its postings and the balance change all disappear.
    const journals = await count('SELECT count(*) FROM app.ldg_journal_entry');
    await expect(
      db.tx(async () => {
        await ledger.post({
          ...e10RefundRequested({ bookingId: booking, refundPaise: 5_000 }),
          cause: { type: 'test', id: null },
          actor: SYSTEM,
          occurredAt: new Date(NOW),
        });
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await count('SELECT count(*) FROM app.ldg_journal_entry')).toBe(journals);
    expect(await account('customer_funds_held', { booking })).toEqual({
      count: 1,
      balance: -30_000,
      total: -30_000,
    });
  });

  it('T-LDG-02: postDuesCharge inserts the dues item, the OPEN contingent credit, the journal, the balances and both events', async () => {
    const sender = await rows.user(owner);
    const traveler = await rows.user(owner);
    const booking = randomUUID();
    const result = await seedSenderDues(db, app.get(MoneyLedger), {
      senderId: sender,
      feePaise: 10_000,
      traveler: { id: traveler, sharePaise: 4_000 },
      bookingId: booking,
    });
    const { rows: items } = await owner.query<Record<string, unknown>>(
      `SELECT person_id::text, role, source, booking_id::text, amount_paise, paid_amount_paise, journal_entry_id::text
         FROM app.ldg_dues_item WHERE id = $1`,
      [result.duesItemId],
    );
    expect(items).toEqual([
      {
        person_id: sender,
        role: 'SENDER',
        source: 'MISSED_HANDOVER_FEE',
        booking_id: booking,
        amount_paise: 10_000,
        paid_amount_paise: 0,
        journal_entry_id: result.journalEntryId,
      },
    ]);
    const { rows: credits } = await owner.query<Record<string, unknown>>(
      `SELECT traveler_id::text, dues_item_id::text, amount_paise, funded_amount_paise, status
         FROM app.ldg_contingent_credit WHERE id = $1`,
      [result.contingentCreditId],
    );
    expect(credits).toEqual([
      {
        traveler_id: traveler,
        dues_item_id: result.duesItemId,
        amount_paise: 4_000,
        funded_amount_paise: 0,
        status: 'OPEN',
      },
    ]);
    expect(await account('sender_dues_receivable', { party: sender })).toEqual({
      count: 1,
      balance: 10_000,
      total: 10_000,
    });
    expect(await account('traveler_earnings_contingent', { party: traveler })).toEqual({
      count: 1,
      balance: -4_000,
      total: -4_000,
    });
    expect((await account('missed_handover_fee_revenue'))?.balance).toBeNull();
    const { rows: events } = await owner.query<{ event_name: string; payload: unknown }>(
      `SELECT event_name, payload FROM app.plt_outbox ORDER BY event_name`,
    );
    expect(events).toEqual([
      { event_name: 'money.dues.changed', payload: { personId: sender } },
      {
        event_name: 'money.dues.item_created',
        payload: {
          personId: sender,
          duesItemId: result.duesItemId,
          role: 'SENDER',
          source: 'MISSED_HANDOVER_FEE',
          amountPaise: 10_000,
        },
      },
    ]);
    const { rows: dues } = await owner.query<{ sender: string }>(
      `SELECT sender_outstanding_paise::text AS sender FROM app.ldg_v_party_dues WHERE person_id = $1`,
      [sender],
    );
    expect(dues).toEqual([{ sender: '10000' }]);
    // A rule whose role does not match is refused; nothing is written.
    await expect(
      db.tx(() =>
        app.get(MoneyLedger).postDuesCharge({
          rule: 'E8',
          personId: sender,
          role: 'SENDER',
          source: 'CASH_COMMISSION',
          amountPaise: 100,
          creditLines: [{ account: 'commission_revenue', amountPaise: -100 }],
          cause: { type: 'test', id: null },
          actor: SYSTEM,
        }),
      ),
    ).rejects.toBeInstanceOf(InvalidPostingError);
    expect(await count('SELECT count(*) FROM app.ldg_dues_item')).toBe(1);
  });

  it('T-LDG-03: two postings touching the same accounts in opposite order never deadlock', async () => {
    for (let i = 0; i < 30; i++) {
      // New parties every round, so both transactions also race to create the same sub-ledger rows.
      const [t1, t2, t3] = [await rows.user(owner), await rows.user(owner), await rows.user(owner)];
      const forward: LedgerLine[] = [
        { account: 'traveler_earnings_contingent', partyId: t1, amountPaise: 100 },
        { account: 'traveler_earnings_payable', partyId: t2, amountPaise: 50 },
        { account: 'sender_payable', partyId: t3, amountPaise: -150 },
      ];
      const backward = [...forward].reverse().map((l) => ({ ...l, amountPaise: -l.amountPaise }));
      const results = await Promise.allSettled([
        post({ rule: 'E15', lines: forward }),
        post({ rule: 'E15', lines: backward }),
        post({ rule: 'E15', lines: forward }),
      ]);
      expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
      expect(await account('traveler_earnings_contingent', { party: t1 })).toEqual({
        count: 1,
        balance: 100,
        total: 100,
      });
      expect(await account('sender_payable', { party: t3 })).toEqual({
        count: 1,
        balance: -150,
        total: -150,
      });
    }
  });

  it('T-LDG-04: one account per booking; global accounts keep no balance row; E24 posts the global escrow row; lazy rows unique', async () => {
    const [b1, b2] = [randomUUID(), randomUUID()];
    await post(e1Capture({ bookingId: b1, pricePaise: 1_000 }));
    await post(e1Capture({ bookingId: b1, pricePaise: 2_000 }));
    await post(e1Capture({ bookingId: b2, pricePaise: 500 }));
    expect(await account('provider_escrow', { booking: b1 })).toEqual({
      count: 1,
      balance: 3_000,
      total: 3_000,
    });
    expect(await account('provider_escrow', { booking: b2 })).toEqual({
      count: 1,
      balance: 500,
      total: 500,
    });

    await post(e4PlatformShare({ bookingId: b1, commissionPaise: 150, gstPaise: 27 }));
    expect(await account('provider_merchant_balance')).toEqual({
      count: 1,
      balance: null,
      total: 177,
    });
    expect(await account('provider_escrow', { booking: b1 })).toEqual({
      count: 1,
      balance: 2_823,
      total: 2_823,
    });

    await post(e24Unmatched({ amountPaise: 999, holder: 'ESCROW' }));
    expect(await account('provider_escrow')).toEqual({ count: 1, balance: null, total: 999 });
    expect(await account('suspense')).toEqual({ count: 1, balance: null, total: -999 });
    // Global rows are never duplicated, and no global account has a balance row.
    expect(
      await count(
        `SELECT count(*) FROM app.ldg_account WHERE party_id IS NULL AND booking_id IS NULL`,
      ),
    ).toBe(25);
    expect(
      await count(`SELECT count(*) FROM app.ldg_party_balance b JOIN app.ldg_account a ON a.id = b.account_id
                    WHERE a.party_id IS NULL AND a.booking_id IS NULL`),
    ).toBe(0);

    // Scope mismatch refused by the posting API.
    await expect(
      post({
        rule: 'E1',
        lines: [
          { account: 'provider_escrow', bookingId: b1, amountPaise: 1 },
          { account: 'customer_funds_held', amountPaise: -1 },
        ],
      }),
    ).rejects.toThrow(/needs a booking/);

    // Lazy rows: many concurrent first uses of one new row create it once.
    const traveler = await rows.user(owner);
    const fund = () => post(e15ContingentFunded({ travelerId: traveler, fundedPaise: 10 }));
    await Promise.all([fund(), fund(), fund(), fund()]);
    expect(await account('traveler_earnings_payable', { party: traveler })).toEqual({
      count: 1,
      balance: -40,
      total: -40,
    });
    // The database refuses a duplicate global row too (NULLS NOT DISTINCT).
    expect(
      await sqlState(
        owner.query(
          `INSERT INTO app.ldg_account (id, updated_at, code, type) VALUES ($1, $2, 'suspense', 'LIABILITY')`,
          [randomUUID(), NOW],
        ),
      ),
    ).toBe('23505');
  });

  it('T-LDG-06: ledger.balance-proof — a clean ledger raises nothing; each tampered check raises one alert', async () => {
    expect(
      app
        .get(ScheduledJobRegistry)
        .all()
        .map((j) => [j.name, j.cron]),
    ).toContainEqual([BALANCE_PROOF_JOB, BALANCE_PROOF_CRON]);
    const proof = app.get(BalanceProof);
    const sender = await rows.user(owner);
    const traveler = await rows.user(owner);
    const booking = randomUUID();
    await post(e1Capture({ bookingId: booking, pricePaise: 50_000 }));
    const seeded = await seedSenderDues(db, app.get(MoneyLedger), {
      senderId: sender,
      feePaise: 9_000,
      traveler: { id: traveler, sharePaise: 3_000 },
    });
    // A third of the dues paid, and the credit funded its proportional third (allocation rule, arch §8.5.4).
    await owner.query(
      `INSERT INTO app.ldg_dues_allocation (id, updated_at, dues_item_id, source_type, source_id, amount_paise, journal_entry_id)
       VALUES ($1, $2, $3, 'LINK', $4, 3000, $5)`,
      [randomUUID(), NOW, seeded.duesItemId, randomUUID(), seeded.journalEntryId],
    );
    await owner.query(`UPDATE app.ldg_dues_item SET paid_amount_paise = 3000 WHERE id = $1;`, [
      seeded.duesItemId,
    ]);
    await owner.query(
      `UPDATE app.ldg_contingent_credit SET funded_amount_paise = 1000, status = 'PARTIALLY_FUNDED' WHERE id = $1`,
      [seeded.contingentCreditId],
    );

    expect(await proof.prove()).toEqual([]);
    expect(logs.lines().filter((l) => l['level'] === 'error')).toEqual([]);
    const metrics = metricLines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(metrics.map((m) => [m['check'], m[BALANCE_PROOF_METRIC]])).toEqual([
      ['party_balance', 0],
      ['postings_sum', 0],
      ['dues_allocations', 0],
      ['contingent_funding', 0],
    ]);

    // Tamper with each check once.
    const escrow = await owner.query<{ id: string }>(
      `SELECT id::text FROM app.ldg_account WHERE code = 'provider_escrow' AND booking_id = $1`,
      [booking],
    );
    const escrowId = escrow.rows[0]?.id;
    await owner.query(
      `UPDATE app.ldg_party_balance SET balance_paise = balance_paise + 1 WHERE account_id = $1`,
      [escrowId],
    );
    await owner.query(`UPDATE app.ldg_dues_item SET paid_amount_paise = 3500 WHERE id = $1`, [
      seeded.duesItemId,
    ]);
    await owner.query(
      `UPDATE app.ldg_contingent_credit SET funded_amount_paise = 2000 WHERE id = $1`,
      [seeded.contingentCreditId],
    );
    // An unbalanced journal can only exist past the triggers: the table owner disables them for one transaction.
    const broken = randomUUID();
    await owner.query(`BEGIN;
      ALTER TABLE app.ldg_journal_entry DISABLE TRIGGER ldg_journal_entry_balanced;
      ALTER TABLE app.ldg_posting DISABLE TRIGGER ldg_journal_balanced;`);
    await owner.query(
      `INSERT INTO app.ldg_journal_entry (id, created_at, rule, cause_type, actor_type, occurred_at)
       VALUES ($1, $2, 'E24', 'test', 'SYSTEM', $2)`,
      [broken, NOW],
    );
    await owner.query(
      `INSERT INTO app.ldg_posting (id, created_at, journal_entry_id, account_id, amount_paise)
       SELECT $1, $2, $3, id, 7 FROM app.ldg_account WHERE code = 'suspense'`,
      [randomUUID(), NOW, broken],
    );
    await owner.query(`ALTER TABLE app.ldg_journal_entry ENABLE TRIGGER ldg_journal_entry_balanced;
      ALTER TABLE app.ldg_posting ENABLE TRIGGER ldg_journal_balanced; COMMIT;`);
    logs.clear();
    metricLines.length = 0;

    const failures = await proof.prove();
    expect(failures).toEqual([
      { check: 'party_balance', count: 1, sample: [escrowId] },
      { check: 'postings_sum', count: 1, sample: [broken] },
      { check: 'dues_allocations', count: 1, sample: [seeded.duesItemId] },
      { check: 'contingent_funding', count: 1, sample: [seeded.contingentCreditId] },
    ]);
    const alerts = logs.lines().filter((l) => l['level'] === 'error');
    expect(alerts.map((l) => l['check'])).toEqual([
      'party_balance',
      'postings_sum',
      'dues_allocations',
      'contingent_funding',
    ]);
    expect(alerts.every((l) => l['alert'] === 'P1')).toBe(true);
    expect(
      metricLines
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .map((m) => [m['check'], m[BALANCE_PROOF_METRIC]]),
    ).toEqual([
      ['party_balance', 1],
      ['postings_sum', 1],
      ['dues_allocations', 1],
      ['contingent_funding', 1],
    ]);
    // It never corrects anything.
    expect(
      await count(`SELECT balance_paise FROM app.ldg_party_balance WHERE account_id = $1`, [
        escrowId,
      ]),
    ).toBe(50_001);
  });
});

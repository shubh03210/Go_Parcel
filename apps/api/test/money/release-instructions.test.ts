// Release-instruction state machine (money spec §9, §9.1; architecture §7.1, §8.7 M4, AD-35; Plan P5-06a; tests
// T-RIN-01 submit/DONE/E4, T-RIN-02, T-RIN-03, T-RIN-04). The money modules run as worker_rw on a migrated database;
// the `fake` adapter talks to the payment fake of apps/fake-providers (settle delay 30 s, so a transfer stays pending
// until the test settles it with `/__payments/movements/settle`). Webhooks are applied as `money.apply-provider-event`
// does (`ProviderTruth.applyRef`).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { MoneyReleases } from '../../src/modules/money/contracts/index.js';
import { Ledger } from '../../src/modules/money/ledger/application/ledger.js';
import { e1Capture } from '../../src/modules/money/ledger/domain/rules.js';
import { MoneyModule } from '../../src/modules/money/money.module.js';
import { PollPendingSweeper } from '../../src/modules/money/payments/application/poll-pending.js';
import { ProviderTruth } from '../../src/modules/money/payments/application/provider-truth.js';
import { SubmitReleaseHandler } from '../../src/modules/money/payments/application/release-instructions.js';
import { SweepReleaseInstructionsSweeper } from '../../src/modules/money/payments/application/sweep-release-instructions.js';
import { UNKNOWN_MONEY_GAUGE } from '../../src/modules/money/payments/application/unknown-money-alert.js';
import type { FakePaymentAdapter } from '../../src/modules/money/payments/infrastructure/provider/fake-adapter.js';
import { PaymentsModule } from '../../src/modules/money/payments/payments.module.js';
import { AuditModule } from '../../src/platform/audit/index.js';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { ConfigModule } from '../../src/platform/config/index.js';
import { Db, DbModule } from '../../src/platform/db/index.js';
import { createLogger, PinoNestLogger } from '../../src/platform/logging/index.js';
import { MaintenanceModule } from '../../src/platform/maintenance/index.js';
import { METRICS_SINK, MetricsModule } from '../../src/platform/metrics/index.js';
import { OutboxModule } from '../../src/platform/outbox/index.js';
import { Sweep, SweepModule } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { metricsNamed } from '../support/messaging-app';
import { fakePaymentAdapter, type PaymentsFake, startPaymentsFake } from '../support/payments';

const NOW = '2026-12-31T06:00:00.000Z';
const MINUTE = 60_000;
const PRICE = 14_900;
const SHARE = 1_770;
const SYSTEM = { type: 'SYSTEM', id: '00000000-0000-0000-0000-000000000000' } as const;

interface InstructionState {
  status: string;
  attempt_no: number;
  ref: string;
  provider_ref: string | null;
  submitted_at: Date | null;
  resolved_at: Date | null;
}

describe('release-instruction state machine (P5-06a)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: PaymentsFake;
  let port: FakePaymentAdapter;
  let app: TestingModule;
  let db: Db;
  const clock = new TestClock(NOW);
  const logs = captureLogs();
  const metricLines: string[] = [];

  const submit = (instructionId: string) =>
    app.get(SubmitReleaseHandler).onPlanned({ instructionId });
  const webhook = (ref: string) => app.get(ProviderTruth).applyRef(ref);
  const sweepReleases = () => app.get(Sweep).run(app.get(SweepReleaseInstructionsSweeper));
  const pollPending = () => app.get(Sweep).run(app.get(PollPendingSweeper));
  /** Moves the clock past the sweeper leases (2 min). */
  const later = (minutes = 3): void => {
    clock.advance(minutes * MINUTE);
  };

  const instruction = async (id: string): Promise<InstructionState> => {
    const { rows: found } = await owner.query<InstructionState>(
      `SELECT status, attempt_no, ref, provider_ref, submitted_at, resolved_at
         FROM app.pay_release_instruction WHERE id = $1`,
      [id],
    );
    const row = found[0];
    if (row === undefined) throw new Error(`no instruction ${id}`);
    return row;
  };
  const count = async (sql: string, params: unknown[] = []): Promise<number> =>
    (await owner.query<{ n: number }>(`SELECT (${sql})::int AS n`, params)).rows[0]?.n ?? 0;
  const e4s = (instructionId: string) =>
    count(`SELECT count(*) FROM app.ldg_journal_entry WHERE rule = 'E4' AND cause_id = $1`, [
      instructionId,
    ]);
  const exhaustedItems = (instructionId: string) =>
    count(
      `SELECT count(*) FROM app.pay_reconciliation_item
        WHERE type = 'RETRIES_EXHAUSTED' AND target_type = 'RELEASE_INSTRUCTION' AND target_id = $1
          AND status = 'OPEN'`,
      [instructionId],
    );
  const providerCalls = async (instructionId: string) =>
    (
      await owner.query<{ kind: string; ref: string; attempt_no: number; outcome: string }>(
        `SELECT kind, ref, attempt_no, outcome FROM app.pay_provider_call
          WHERE target_type = 'RELEASE_INSTRUCTION' AND target_id = $1 ORDER BY created_at, id`,
        [instructionId],
      )
    ).rows;
  const transferPosts = async () =>
    (await fake.calls()).filter((c) => c.method === 'POST' && c.path === '/transfers');

  /** A booking with its captured price in escrow (E1) and a PLATFORM_SHARE (or RETAINED) instruction PLANNED. */
  const planned = async (kind: 'PLATFORM_SHARE' | 'RETAINED' = 'PLATFORM_SHARE') => {
    const bookingId = randomUUID();
    await db.tx(() =>
      app.get(Ledger).post({
        ...e1Capture({ bookingId, pricePaise: PRICE }),
        cause: { type: 'test', id: null },
        actor: SYSTEM,
        occurredAt: clock.now(),
      }),
    );
    const plan = await db.tx(() =>
      app.get(MoneyReleases).plan({ kind, bookingId, amountPaise: SHARE, cause: 'COMPLETED' }),
    );
    return { bookingId, instructionId: plan.instructionId, ref: plan.ref };
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    fake = await startPaymentsFake();
    port = fakePaymentAdapter(fake.baseUrl, { timeoutMs: 2_000 });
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
        PaymentsModule.forRoot({ provider: port }),
      ],
    })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    app.useLogger(
      new PinoNestLogger(createLogger({ service: 'worker', destination: logs.stream })),
    );
    await app.init();
    db = app.get(Db);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await fake.reset();
    await fake.configure({ now: clock.now().toISOString(), settleDelayMs: 30_000 });
    metricLines.length = 0;
    logs.clear();
    // Each test sees only its own instructions in the sweeps (rows of earlier tests are closed directly).
    await owner.query(
      `UPDATE app.pay_release_instruction SET status = 'DONE' WHERE status IN ('SUBMITTED', 'UNKNOWN', 'FAILED')`,
    );
  });

  describe('submit and DONE (§9)', () => {
    it('T-RIN-01: plan → PLANNED; money.submit-release → SUBMITTED with transferHeld(release:<bookingId>:PLATFORM_SHARE) to the platform; DONE → E4 against the booking escrow once; duplicate webhook and redelivery change nothing; second plan → same row', async () => {
      const r = await planned();
      expect(await instruction(r.instructionId)).toMatchObject({
        status: 'PLANNED',
        attempt_no: 1,
        ref: `release:${r.bookingId}:PLATFORM_SHARE`,
      });
      expect(await transferPosts()).toHaveLength(0);

      await submit(r.instructionId);
      const submitted = await instruction(r.instructionId);
      expect(submitted.status).toBe('SUBMITTED');
      expect(submitted.provider_ref).not.toBeNull();
      expect(submitted.submitted_at?.toISOString()).toBe(clock.now().toISOString());
      expect(await providerCalls(r.instructionId)).toEqual([
        { kind: 'TRANSFER', ref: r.ref, attempt_no: 1, outcome: 'OK' },
      ]);
      // A redelivered `money.release.planned` submits nothing again; a second plan returns the same row.
      await submit(r.instructionId);
      const posts = await transferPosts();
      expect(posts).toHaveLength(1);
      const again = await db.tx(() =>
        app.get(MoneyReleases).plan({
          kind: 'PLATFORM_SHARE',
          bookingId: r.bookingId,
          amountPaise: SHARE,
          cause: 'COMPLETED',
        }),
      );
      expect(again).toEqual({ instructionId: r.instructionId, ref: r.ref, created: false });

      await fake.settleMovement({ kind: 'transfer', ref: r.ref, outcome: 'PROCESSED' });
      expect(await webhook(r.ref)).toEqual({ kind: 'RELEASE_APPLIED', result: 'DONE' });
      expect(await webhook(r.ref)).toEqual({ kind: 'RELEASE_APPLIED', result: 'UNCHANGED' });
      const done = await instruction(r.instructionId);
      expect(done.status).toBe('DONE');
      expect(done.resolved_at).not.toBeNull();
      expect(await e4s(r.instructionId)).toBe(1);
      // E4: Dr provider_merchant_balance / Cr provider_escrow of the booking (arch §8.5.4).
      const { rows: lines } = await owner.query<{
        code: string;
        booking_id: string | null;
        amount: string;
      }>(
        `SELECT a.code, a.booking_id::text, p.amount_paise::text AS amount
           FROM app.ldg_posting p JOIN app.ldg_account a ON a.id = p.account_id
           JOIN app.ldg_journal_entry j ON j.id = p.journal_entry_id
          WHERE j.rule = 'E4' AND j.cause_id = $1 ORDER BY a.code`,
        [r.instructionId],
      );
      expect(lines).toEqual([
        { code: 'provider_escrow', booking_id: r.bookingId, amount: String(-SHARE) },
        { code: 'provider_merchant_balance', booking_id: null, amount: String(SHARE) },
      ]);
      const states = await owner.query<{ from_status: string | null; to_status: string }>(
        `SELECT from_status, to_status FROM app.pay_state_event
          WHERE aggregate_type = 'pay_release_instruction' AND aggregate_id = $1 ORDER BY created_at, id`,
        [r.instructionId],
      );
      expect(states.rows.map((s) => [s.from_status, s.to_status])).toEqual([
        [null, 'PLANNED'],
        ['PLANNED', 'SUBMITTED'],
        ['SUBMITTED', 'DONE'],
      ]);
    });

    it('T-RIN-01: RETAINED instruction settled at once by the provider → DONE with E4 in the submit step', async () => {
      const r = await planned('RETAINED');
      await fake.configure({ settleDelayMs: 0 });
      await submit(r.instructionId);
      // The provider may answer already settled; otherwise the webhook (or poll) applies it.
      if ((await instruction(r.instructionId)).status !== 'DONE') await webhook(r.ref);
      expect((await instruction(r.instructionId)).status).toBe('DONE');
      expect(await e4s(r.instructionId)).toBe(1);
    });
  });

  describe('UNKNOWN resolution (§9)', () => {
    it('T-RIN-02: timeout → fetch still unknown → UNKNOWN; sweep: pending → stays UNKNOWN; fetchTransferByRef DONE → applied (E4 once)', async () => {
      const r = await planned();
      await fake.queue([
        { op: 'transfer', outcome: 'TIMEOUT', delayMs: 10 },
        { op: 'fetchTransfer', outcome: '5XX' },
      ]);
      await submit(r.instructionId);
      expect((await instruction(r.instructionId)).status).toBe('UNKNOWN');
      expect(await providerCalls(r.instructionId)).toEqual([
        { kind: 'TRANSFER', ref: r.ref, attempt_no: 1, outcome: 'TIMEOUT' },
      ]);
      later();
      await sweepReleases();
      expect((await instruction(r.instructionId)).status).toBe('UNKNOWN');
      await fake.settleMovement({ kind: 'transfer', ref: r.ref, outcome: 'PROCESSED' });
      later();
      await sweepReleases();
      expect((await instruction(r.instructionId)).status).toBe('DONE');
      expect(await e4s(r.instructionId)).toBe(1);
      expect(await transferPosts()).toHaveLength(1);
    });

    it('T-RIN-02: UNKNOWN → fetchTransferByRef FAILED → applied (FAILED, attempt 1, retried by the sweep)', async () => {
      const r = await planned();
      await fake.queue([
        { op: 'transfer', outcome: 'TIMEOUT', delayMs: 10 },
        { op: 'fetchTransfer', outcome: '5XX' },
      ]);
      await submit(r.instructionId);
      expect((await instruction(r.instructionId)).status).toBe('UNKNOWN');
      await fake.settleMovement({
        kind: 'transfer',
        ref: r.ref,
        outcome: 'FAILED',
        code: 'INSUFFICIENT_HELD',
      });
      later();
      await sweepReleases();
      expect(await instruction(r.instructionId)).toMatchObject({ status: 'FAILED', attempt_no: 1 });
      expect(await e4s(r.instructionId)).toBe(0);
    });

    it('T-RIN-02: timeout with nothing at the provider → UNKNOWN; not found < 10 min → wait; ≥ 10 min → resubmitted with the same ref (stays UNKNOWN until the result)', async () => {
      const r = await planned();
      await fake.queue([{ op: 'transfer', outcome: 'TIMEOUT', delayMs: 10, applyEffect: false }]);
      await submit(r.instructionId);
      expect((await instruction(r.instructionId)).status).toBe('UNKNOWN');
      later(); // 3 min after submission
      await sweepReleases();
      expect(await transferPosts()).toHaveLength(1);
      later(8); // 11 min
      await sweepReleases();
      expect(await transferPosts()).toHaveLength(2);
      const after = await instruction(r.instructionId);
      expect(after).toMatchObject({ status: 'UNKNOWN', ref: r.ref, attempt_no: 1 });
      expect(after.provider_ref).not.toBeNull();
      expect((await providerCalls(r.instructionId)).map((c) => [c.ref, c.outcome])).toEqual([
        [r.ref, 'TIMEOUT'],
        [r.ref, 'OK'],
      ]);
      await fake.settleMovement({ kind: 'transfer', ref: r.ref, outcome: 'PROCESSED' });
      await webhook(r.ref);
      expect((await instruction(r.instructionId)).status).toBe('DONE');
      expect(await e4s(r.instructionId)).toBe(1);
    });

    it('T-RIN-02: crash after the SUBMITTED commit (no transfer) → money.poll-pending waits < 10 min, resubmits by the same ref, then applies the result', async () => {
      const r = await planned();
      await owner.query(
        `UPDATE app.pay_release_instruction SET status = 'SUBMITTED', submitted_at = $2 WHERE id = $1`,
        [r.instructionId, clock.now()],
      );
      later();
      await pollPending();
      expect(await transferPosts()).toHaveLength(0);
      later(8);
      await pollPending();
      expect(await transferPosts()).toHaveLength(1);
      expect(await instruction(r.instructionId)).toMatchObject({ status: 'SUBMITTED', ref: r.ref });
      await fake.settleMovement({ kind: 'transfer', ref: r.ref, outcome: 'PROCESSED' });
      later();
      await pollPending();
      expect((await instruction(r.instructionId)).status).toBe('DONE');
      expect(await e4s(r.instructionId)).toBe(1);
    });
  });

  describe('FAILED and retries (§9, OP-22, OP-6)', () => {
    it('T-RIN-03: FAILED → SUBMITTED with …:2, …:3 (one pay_provider_call per ref); third FAILED → stays FAILED with exactly one RETRIES_EXHAUSTED item and leaves the due set', async () => {
      const r = await planned();
      await fake.queue([{ op: 'transfer', outcome: 'FAILED', code: 'BANK_DOWN' }]);
      await submit(r.instructionId);
      expect(await instruction(r.instructionId)).toMatchObject({ status: 'FAILED', attempt_no: 1 });

      await fake.queue([{ op: 'transfer', outcome: 'FAILED' }]);
      later();
      await sweepReleases();
      expect(await instruction(r.instructionId)).toMatchObject({
        status: 'FAILED',
        attempt_no: 2,
        ref: `${r.ref}:2`,
      });

      // The last attempt is accepted, then rejected (reported later by webhook).
      later();
      await sweepReleases();
      expect(await instruction(r.instructionId)).toMatchObject({
        status: 'SUBMITTED',
        attempt_no: 3,
        ref: `${r.ref}:3`,
      });
      await fake.settleMovement({
        kind: 'transfer',
        ref: `${r.ref}:3`,
        outcome: 'FAILED',
        code: 'ACCOUNT_BLOCKED',
      });
      expect(await webhook(`${r.ref}:3`)).toEqual({
        kind: 'RELEASE_APPLIED',
        result: 'FAILED_TERMINAL',
      });
      expect(await webhook(`${r.ref}:3`)).toEqual({ kind: 'RELEASE_APPLIED', result: 'UNCHANGED' });
      expect(await instruction(r.instructionId)).toMatchObject({ status: 'FAILED', attempt_no: 3 });
      expect(
        (await providerCalls(r.instructionId)).map((c) => [c.ref, c.attempt_no, c.outcome]),
      ).toEqual([
        [r.ref, 1, 'FAILED'],
        [`${r.ref}:2`, 2, 'FAILED'],
        [`${r.ref}:3`, 3, 'OK'],
      ]);
      expect(await exhaustedItems(r.instructionId)).toBe(1);
      expect(
        logs
          .lines()
          .filter(
            (l) =>
              l['msg'] ===
                'release instruction failed on its last attempt (reconciliation item for finance)' &&
              l['instructionId'] === r.instructionId,
          ),
      ).toHaveLength(1);
      expect(await e4s(r.instructionId)).toBe(0);
      // Out of the due set: the sweep neither lists nor calls it again.
      later();
      expect(
        await app.get(SweepReleaseInstructionsSweeper).listDue(clock.now(), 500),
      ).not.toContain(r.instructionId);
      const sweep = await sweepReleases();
      expect(sweep.failed).toBe(0);
      expect(await transferPosts()).toHaveLength(3);
      expect(await exhaustedItems(r.instructionId)).toBe(1);
    });

    it('T-RIN-03: success reported later on an earlier attempt’s ref (release:<b>:<kind>) while …:2 is pending → DONE once with one E4; the later failure of …:2 changes nothing', async () => {
      const r = await planned();
      // The provider answered "failed" for attempt 1, but the transfer exists after all.
      await fake.queue([{ op: 'transfer', outcome: 'FAILED', applyEffect: true }]);
      await submit(r.instructionId);
      expect((await instruction(r.instructionId)).status).toBe('FAILED');
      later();
      await sweepReleases();
      expect(await instruction(r.instructionId)).toMatchObject({
        status: 'SUBMITTED',
        attempt_no: 2,
        ref: `${r.ref}:2`,
      });
      await fake.settleMovement({ kind: 'transfer', ref: r.ref, outcome: 'PROCESSED' });
      expect(await webhook(r.ref)).toEqual({ kind: 'RELEASE_APPLIED', result: 'DONE' });
      expect(await webhook(r.ref)).toEqual({ kind: 'RELEASE_APPLIED', result: 'UNCHANGED' });
      await fake.settleMovement({ kind: 'transfer', ref: `${r.ref}:2`, outcome: 'FAILED' });
      expect(await webhook(`${r.ref}:2`)).toEqual({
        kind: 'RELEASE_APPLIED',
        result: 'UNCHANGED',
      });
      expect((await instruction(r.instructionId)).status).toBe('DONE');
      expect(await e4s(r.instructionId)).toBe(1);
      later();
      await sweepReleases();
      expect(await transferPosts()).toHaveLength(2);
    });

    it('T-RIN-03: a release ref naming no instruction, or malformed → UNKNOWN_REF', async () => {
      expect(await webhook(`release:${randomUUID()}:PLATFORM_SHARE`)).toEqual({
        kind: 'UNKNOWN_REF',
      });
      expect(await webhook('release:not-a-uuid:PLATFORM_SHARE')).toEqual({ kind: 'UNKNOWN_REF' });
    });
  });

  describe('alert and concurrency', () => {
    it('T-RIN-02: UNKNOWN longer than CFG-UNKNOWN-MONEY-ALERT-MINUTES → error log and gauge {kind=RELEASE_INSTRUCTION}, at most once per row per hour', async () => {
      const r = await planned();
      await fake.queue([{ op: 'transfer', outcome: 'TIMEOUT', delayMs: 10, applyEffect: false }]);
      await submit(r.instructionId);
      expect((await instruction(r.instructionId)).status).toBe('UNKNOWN');
      const alerts = () =>
        logs
          .lines()
          .filter(
            (l) =>
              l['msg'] === 'release instruction outcome unknown for too long' &&
              l['instructionId'] === r.instructionId,
          );
      const sweeper = app.get(SweepReleaseInstructionsSweeper);
      later(61);
      await sweeper.alertOnOldUnknown(clock.now());
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]).toMatchObject({
        alert: 'P2',
        kind: 'RELEASE_INSTRUCTION',
        ageMinutes: 61,
      });
      const gauge = metricsNamed(metricLines, UNKNOWN_MONEY_GAUGE).at(-1);
      expect(gauge).toMatchObject({ kind: 'RELEASE_INSTRUCTION' });
      expect(Number(gauge?.[UNKNOWN_MONEY_GAUGE])).toBeGreaterThanOrEqual(61 * 60);
      later(20);
      await sweeper.alertOnOldUnknown(clock.now());
      expect(alerts()).toHaveLength(1);
      await owner.query(
        `UPDATE app.pay_release_instruction SET status = 'DONE' WHERE status = 'UNKNOWN'`,
      );
      await sweeper.alertOnOldUnknown(clock.now());
      expect(metricsNamed(metricLines, UNKNOWN_MONEY_GAUGE).at(-1)?.[UNKNOWN_MONEY_GAUGE]).toBe(0);
    });

    it('T-RIN-02 (race): poll-pending, the release sweep and duplicate webhooks applying one success at once, repeated → exactly one DONE and one E4', async () => {
      for (let round = 0; round < 4; round += 1) {
        const r = await planned();
        await submit(r.instructionId);
        await fake.settleMovement({ kind: 'transfer', ref: r.ref, outcome: 'PROCESSED' });
        later();
        const results = await Promise.all([
          pollPending(),
          webhook(r.ref),
          webhook(r.ref),
          app.get(ProviderTruth).applyReleaseStatus(r.instructionId),
        ]);
        expect(results[0]).toMatchObject({ failed: 0 });
        expect((await instruction(r.instructionId)).status).toBe('DONE');
        expect(await e4s(r.instructionId)).toBe(1);
      }
    });

    it('T-RIN-04: two workers never submit one row twice (concurrent submits; concurrent retries of a FAILED row)', async () => {
      for (let round = 0; round < 3; round += 1) {
        await fake.reset();
        await fake.configure({ now: clock.now().toISOString(), settleDelayMs: 30_000 });
        const r = await planned();
        await Promise.all([
          submit(r.instructionId),
          submit(r.instructionId),
          submit(r.instructionId),
        ]);
        expect(await transferPosts()).toHaveLength(1);
        expect((await providerCalls(r.instructionId)).filter((c) => c.ref === r.ref)).toHaveLength(
          1,
        );

        const f = await planned();
        await fake.queue([{ op: 'transfer', outcome: 'FAILED' }]);
        await submit(f.instructionId);
        expect((await instruction(f.instructionId)).status).toBe('FAILED');
        later();
        await Promise.all([sweepReleases(), sweepReleases()]);
        const retried = await instruction(f.instructionId);
        expect(retried).toMatchObject({ status: 'SUBMITTED', attempt_no: 2 });
        expect(
          (await providerCalls(f.instructionId)).filter((c) => c.ref === `${f.ref}:2`),
        ).toHaveLength(1);
      }
    });
  });
});

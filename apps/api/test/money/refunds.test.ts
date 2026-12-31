// Refunds (money spec §7; PAY-005; architecture §8.6; Plan P5-05; tests T-RFD-01 … T-RFD-04, T-PAY-07 retry refs).
// The money modules run as worker_rw on a migrated database; the `fake` adapter talks to the payment fake of
// apps/fake-providers (settle delay 30 s, so a refund stays pending until the test settles it with
// `/__payments/movements/settle`). Webhooks are applied as `money.apply-provider-event` does (`ProviderTruth.applyRef`).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { MoneyRefunds } from '../../src/modules/money/contracts/index.js';
import { Ledger } from '../../src/modules/money/ledger/application/ledger.js';
import { e1Capture } from '../../src/modules/money/ledger/domain/rules.js';
import { MoneyModule } from '../../src/modules/money/money.module.js';
import { PollPendingSweeper } from '../../src/modules/money/payments/application/poll-pending.js';
import { ProviderTruth } from '../../src/modules/money/payments/application/provider-truth.js';
import { SubmitRefundHandler } from '../../src/modules/money/payments/application/refunds.js';
import {
  ResolveUnknownSweeper,
  UNKNOWN_MONEY_GAUGE,
} from '../../src/modules/money/payments/application/resolve-unknown.js';
import type { FakePaymentAdapter } from '../../src/modules/money/payments/infrastructure/provider/fake-adapter.js';
import { PaymentsModule } from '../../src/modules/money/payments/payments.module.js';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { AuditModule } from '../../src/platform/audit/index.js';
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
import { rows } from '../support/rows';

const NOW = '2026-12-31T06:00:00.000Z';
const MINUTE = 60_000;
const PRICE = 14_900;
const SYSTEM = { type: 'SYSTEM', id: '00000000-0000-0000-0000-000000000000' } as const;

interface RefundState {
  status: string;
  attempt_no: number;
  ref: string;
  provider_refund_id: string | null;
  failure_reason: string | null;
  submitted_at: Date | null;
  payer_person_id: string | null;
}

describe('refunds with UNKNOWN resolution and retry references (P5-05)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: PaymentsFake;
  let port: FakePaymentAdapter;
  let app: TestingModule;
  let db: Db;
  const clock = new TestClock(NOW);
  const logs = captureLogs();
  const metricLines: string[] = [];

  const refunds = () => app.get(MoneyRefunds);
  const submit = (refundId: string) =>
    app.get(SubmitRefundHandler).onRequested({
      refundId,
      kind: 'AUTOMATIC',
      reason: 'LATE_CAPTURE',
      amountPaise: PRICE,
    });
  const webhook = (ref: string) => app.get(ProviderTruth).applyRef(ref);
  const resolveUnknown = () => app.get(Sweep).run(app.get(ResolveUnknownSweeper));
  const pollPending = () => app.get(Sweep).run(app.get(PollPendingSweeper));
  /** Moves the clock past the sweeper leases (2 min). */
  const later = (minutes = 3): void => {
    clock.advance(minutes * MINUTE);
  };

  const refund = async (id: string): Promise<RefundState> => {
    const { rows: found } = await owner.query<RefundState>(
      `SELECT status, attempt_no, ref, provider_refund_id, failure_reason, submitted_at, payer_person_id::text
         FROM app.pay_refund WHERE id = $1`,
      [id],
    );
    const row = found[0];
    if (row === undefined) throw new Error(`no refund ${id}`);
    return row;
  };
  const count = async (sql: string, params: unknown[] = []): Promise<number> =>
    (await owner.query<{ n: number }>(`SELECT (${sql})::int AS n`, params)).rows[0]?.n ?? 0;
  const journals = (rule: string, refundId: string) =>
    count(`SELECT count(*) FROM app.ldg_journal_entry WHERE rule = $1 AND cause_id = $2`, [
      rule,
      refundId,
    ]);
  const events = async (name: string, refundId: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY id`,
        [name, refundId],
      )
    ).rows.map((r) => r.payload);
  const providerCalls = async (refundId: string) =>
    (
      await owner.query<{ ref: string; attempt_no: number; outcome: string }>(
        `SELECT ref, attempt_no, outcome FROM app.pay_provider_call
          WHERE target_type = 'REFUND' AND target_id = $1 ORDER BY created_at, id`,
        [refundId],
      )
    ).rows;
  const refundPosts = async () =>
    (await fake.calls()).filter((c) => c.method === 'POST' && c.path === '/refunds');

  /** A captured attempt (order and capture at the fake, the SUCCEEDED row and E1) and its payer. */
  const capturedAttempt = async () => {
    const attemptId = randomUUID();
    const bookingId = randomUUID();
    const payerId = await rows.user(owner);
    const ref = `order:${attemptId}`;
    const order = await port.createOrder(ref, PRICE, new Date(clock.now().getTime() + 30 * MINUTE));
    await fake.simulate({ orderRef: ref, outcome: 'CAPTURE' });
    const paid = await port.fetchOrderByRef(ref);
    const paymentId = paid.data?.payments[0]?.id;
    if (order.data === undefined || paymentId === undefined) throw new Error('fake order not paid');
    await owner.query(
      `INSERT INTO app.pay_payment_attempt
         (id, updated_at, booking_id, amount_paise, provider, provider_order_ref, provider_order_id,
          provider_payment_id, status, captured_at, expires_at)
       VALUES ($1, $2, $3, $4, 'fake', $5, $6, $7, 'SUCCEEDED', $2, $8)`,
      [
        attemptId,
        clock.now(),
        bookingId,
        PRICE,
        ref,
        order.data.id,
        paymentId,
        new Date(clock.now().getTime() + 30 * MINUTE),
      ],
    );
    await db.tx(() =>
      app.get(Ledger).post({
        ...e1Capture({ bookingId, pricePaise: PRICE }),
        cause: { type: 'test', id: null },
        actor: SYSTEM,
        occurredAt: clock.now(),
      }),
    );
    return { attemptId, bookingId, payerId };
  };

  /** An AUTOMATIC refund REQUESTED for a fresh captured attempt. */
  const requestedRefund = async () => {
    const attempt = await capturedAttempt();
    const { refundId } = await db.tx(() =>
      refunds().createAutomatic(attempt.attemptId, 'LATE_CAPTURE', attempt.payerId),
    );
    return { ...attempt, refundId };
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
  });

  describe('request and success (§7.1–§7.3)', () => {
    it('T-RFD-01: REQUESTED + E10 committed before the provider call; submit → SUBMITTED with refund:<id>:1; SUCCEEDED → E11 to booking escrow, money.refund.succeeded (payer); duplicate webhook → still one E11', async () => {
      const r = await requestedRefund();
      // Committed with E10 and the event, and nothing at the provider yet.
      expect(await refund(r.refundId)).toMatchObject({
        status: 'REQUESTED',
        attempt_no: 1,
        ref: `refund:${r.refundId}:1`,
        payer_person_id: r.payerId,
      });
      expect(await journals('E10', r.refundId)).toBe(1);
      expect(await events('money.refund.requested', r.refundId)).toHaveLength(1);
      expect(await refundPosts()).toHaveLength(0);

      await submit(r.refundId);
      const submitted = await refund(r.refundId);
      expect(submitted.status).toBe('SUBMITTED');
      expect(submitted.provider_refund_id).not.toBeNull();
      expect(submitted.submitted_at?.toISOString()).toBe(clock.now().toISOString());
      expect(await providerCalls(r.refundId)).toEqual([
        { ref: `refund:${r.refundId}:1`, attempt_no: 1, outcome: 'OK' },
      ]);
      // A redelivered `money.refund.requested` submits nothing again.
      await submit(r.refundId);
      expect(await refundPosts()).toHaveLength(1);

      await fake.settleMovement({
        kind: 'refund',
        ref: `refund:${r.refundId}:1`,
        outcome: 'PROCESSED',
      });
      expect(await webhook(`refund:${r.refundId}:1`)).toEqual({
        kind: 'REFUND_APPLIED',
        result: 'SUCCEEDED',
      });
      expect(await webhook(`refund:${r.refundId}:1`)).toEqual({
        kind: 'REFUND_APPLIED',
        result: 'UNCHANGED',
      });
      expect((await refund(r.refundId)).status).toBe('SUCCEEDED');
      expect(await journals('E11', r.refundId)).toBe(1);
      // E11 credits the booking's provider escrow (lines exactly as arch §8.5.4).
      const { rows: lines } = await owner.query<{
        code: string;
        booking_id: string | null;
        amount: string;
      }>(
        `SELECT a.code, a.booking_id::text, p.amount_paise::text AS amount
           FROM app.ldg_posting p JOIN app.ldg_account a ON a.id = p.account_id
           JOIN app.ldg_journal_entry j ON j.id = p.journal_entry_id
          WHERE j.rule = 'E11' AND j.cause_id = $1 ORDER BY a.code`,
        [r.refundId],
      );
      expect(lines).toEqual([
        { code: 'provider_escrow', booking_id: r.bookingId, amount: String(-PRICE) },
        { code: 'refunds_in_transit', booking_id: null, amount: String(PRICE) },
      ]);
      expect(await events('money.refund.succeeded', r.refundId)).toEqual([
        {
          refundId: r.refundId,
          bookingId: r.bookingId,
          personId: r.payerId,
          kind: 'AUTOMATIC',
          amountPaise: PRICE,
        },
      ]);
    });

    it('T-RFD-01: MoneyRefunds.request (CANCELLATION, part of the attempt) → REQUESTED with E10; more than the attempt still holds → STATE_CONFLICT; a refund of an attempt not SUCCEEDED → STATE_CONFLICT', async () => {
      const a = await capturedAttempt();
      const request = (amountPaise: number) =>
        db.tx(() =>
          refunds().request({
            attemptId: a.attemptId,
            bookingId: a.bookingId,
            kind: 'CANCELLATION',
            amountPaise,
            reason: 'SENDER_CANCELLED',
            actor: SYSTEM,
            payerId: a.payerId,
          }),
        );
      const { refundId } = await request(10_000);
      expect(await refund(refundId)).toMatchObject({ status: 'REQUESTED', attempt_no: 1 });
      expect(await journals('E10', refundId)).toBe(1);
      expect(await events('money.refund.requested', refundId)).toEqual([
        expect.objectContaining({ kind: 'CANCELLATION', amountPaise: 10_000, personId: a.payerId }),
      ]);
      await expect(request(PRICE - 10_000 + 1)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(request(PRICE - 10_000)).resolves.toBeDefined();
      await owner.query(`UPDATE app.pay_payment_attempt SET status = 'FAILED' WHERE id = $1`, [
        a.attemptId,
      ]);
      await expect(request(1)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    });
  });

  describe('UNKNOWN resolution (§7.2, §7.5)', () => {
    it('T-RFD-02: timeout → fetch by ref still unknown → UNKNOWN; resolve-unknown: pending → waits; found SUCCEEDED → applied (E11 once)', async () => {
      const r = await requestedRefund();
      await fake.queue([
        { op: 'refund', outcome: 'TIMEOUT', delayMs: 10 },
        { op: 'fetchRefund', outcome: '5XX' },
      ]);
      await submit(r.refundId);
      expect((await refund(r.refundId)).status).toBe('UNKNOWN');
      expect(await providerCalls(r.refundId)).toEqual([
        { ref: `refund:${r.refundId}:1`, attempt_no: 1, outcome: 'TIMEOUT' },
      ]);
      later();
      await resolveUnknown();
      expect((await refund(r.refundId)).status).toBe('UNKNOWN');
      await fake.settleMovement({
        kind: 'refund',
        ref: `refund:${r.refundId}:1`,
        outcome: 'PROCESSED',
      });
      later();
      await resolveUnknown();
      expect((await refund(r.refundId)).status).toBe('SUCCEEDED');
      expect(await journals('E11', r.refundId)).toBe(1);
      expect(await refundPosts()).toHaveLength(1);
    });

    it('T-RFD-02: timeout with nothing at the provider → UNKNOWN; not found < 10 min → wait; ≥ 10 min → resubmitted with the same ref (stays UNKNOWN until the result)', async () => {
      const r = await requestedRefund();
      await fake.queue([{ op: 'refund', outcome: 'TIMEOUT', delayMs: 10, applyEffect: false }]);
      await submit(r.refundId);
      expect((await refund(r.refundId)).status).toBe('UNKNOWN');
      later(); // 3 min after submission
      await resolveUnknown();
      expect(await refundPosts()).toHaveLength(1);
      later(8); // 11 min
      await resolveUnknown();
      const posts = await refundPosts();
      expect(posts).toHaveLength(2);
      const after = await refund(r.refundId);
      expect(after).toMatchObject({
        status: 'UNKNOWN',
        ref: `refund:${r.refundId}:1`,
        attempt_no: 1,
      });
      expect(after.provider_refund_id).not.toBeNull();
      expect((await providerCalls(r.refundId)).map((c) => [c.ref, c.outcome])).toEqual([
        [`refund:${r.refundId}:1`, 'TIMEOUT'],
        [`refund:${r.refundId}:1`, 'OK'],
      ]);
      await fake.settleMovement({
        kind: 'refund',
        ref: `refund:${r.refundId}:1`,
        outcome: 'PROCESSED',
      });
      await webhook(`refund:${r.refundId}:1`);
      expect((await refund(r.refundId)).status).toBe('SUCCEEDED');
    });

    it('T-RFD-02: crash after the SUBMITTED commit (no provider object) → money.poll-pending waits < 10 min, then resubmits by the same ref', async () => {
      const r = await requestedRefund();
      // The submit transaction committed, the process died before the provider call.
      await owner.query(
        `UPDATE app.pay_refund SET status = 'SUBMITTED', submitted_at = $2 WHERE id = $1`,
        [r.refundId, clock.now()],
      );
      later();
      await pollPending();
      expect(await refundPosts()).toHaveLength(0);
      later(8);
      await pollPending();
      expect(await refundPosts()).toHaveLength(1);
      const after = await refund(r.refundId);
      expect(after).toMatchObject({ status: 'SUBMITTED', ref: `refund:${r.refundId}:1` });
      expect(after.provider_refund_id).not.toBeNull();
      // The poll then applies the provider's result.
      await fake.settleMovement({
        kind: 'refund',
        ref: `refund:${r.refundId}:1`,
        outcome: 'PROCESSED',
      });
      later();
      await pollPending();
      expect((await refund(r.refundId)).status).toBe('SUCCEEDED');
      expect(await journals('E11', r.refundId)).toBe(1);
    });
  });

  describe('FAILED and retries (§7.4, OP-22, OP-6)', () => {
    it('T-RFD-03, T-PAY-07: FAILED → retries refund:<id>:2, :3 (one pay_provider_call per ref); third FAILED → terminal, one RETRIES_EXHAUSTED item, one money.refund.failed; then out of the due set', async () => {
      const r = await requestedRefund();
      await fake.queue([{ op: 'refund', outcome: 'FAILED', code: 'BANK_DOWN' }]);
      await submit(r.refundId);
      expect(await refund(r.refundId)).toMatchObject({
        status: 'FAILED',
        attempt_no: 1,
        failure_reason: 'BANK_DOWN',
      });

      await fake.queue([{ op: 'refund', outcome: 'FAILED' }]);
      later();
      await resolveUnknown();
      expect(await refund(r.refundId)).toMatchObject({
        status: 'FAILED',
        attempt_no: 2,
        ref: `refund:${r.refundId}:2`,
      });

      // The last attempt is accepted, then the bank rejects it (reported later by webhook).
      later();
      await resolveUnknown();
      expect(await refund(r.refundId)).toMatchObject({
        status: 'SUBMITTED',
        attempt_no: 3,
        ref: `refund:${r.refundId}:3`,
      });
      await fake.settleMovement({
        kind: 'refund',
        ref: `refund:${r.refundId}:3`,
        outcome: 'FAILED',
        code: 'ACCOUNT_CLOSED',
      });
      expect(await webhook(`refund:${r.refundId}:3`)).toEqual({
        kind: 'REFUND_APPLIED',
        result: 'FAILED_TERMINAL',
      });
      expect(await webhook(`refund:${r.refundId}:3`)).toEqual({
        kind: 'REFUND_APPLIED',
        result: 'UNCHANGED',
      });
      expect(await refund(r.refundId)).toMatchObject({ status: 'FAILED', attempt_no: 3 });
      expect(
        (await providerCalls(r.refundId)).map((c) => [c.ref, c.attempt_no, c.outcome]),
      ).toEqual([
        [`refund:${r.refundId}:1`, 1, 'FAILED'],
        [`refund:${r.refundId}:2`, 2, 'FAILED'],
        [`refund:${r.refundId}:3`, 3, 'OK'],
      ]);
      expect(
        await count(
          `SELECT count(*) FROM app.pay_reconciliation_item
            WHERE type = 'RETRIES_EXHAUSTED' AND target_type = 'REFUND' AND target_id = $1 AND status = 'OPEN'`,
          [r.refundId],
        ),
      ).toBe(1);
      expect(await events('money.refund.failed', r.refundId)).toEqual([
        {
          refundId: r.refundId,
          bookingId: r.bookingId,
          personId: r.payerId,
          kind: 'AUTOMATIC',
          amountPaise: PRICE,
        },
      ]);
      expect(await journals('E11', r.refundId)).toBe(0);
      later();
      const sweep = await resolveUnknown();
      expect(await refundPosts()).toHaveLength(3);
      expect(sweep.failed).toBe(0);
    });

    it('T-RFD-03: FAILED-then-SUCCEEDED (the provider later reports success on the old ref) → applied once, no double E11, no retry', async () => {
      const r = await requestedRefund();
      // The provider answered "failed" but the refund went through after all.
      await fake.queue([{ op: 'refund', outcome: 'FAILED', applyEffect: true }]);
      await submit(r.refundId);
      expect((await refund(r.refundId)).status).toBe('FAILED');
      await fake.settleMovement({
        kind: 'refund',
        ref: `refund:${r.refundId}:1`,
        outcome: 'PROCESSED',
      });
      expect(await webhook(`refund:${r.refundId}:1`)).toEqual({
        kind: 'REFUND_APPLIED',
        result: 'SUCCEEDED',
      });
      expect(await webhook(`refund:${r.refundId}:1`)).toEqual({
        kind: 'REFUND_APPLIED',
        result: 'UNCHANGED',
      });
      expect((await refund(r.refundId)).status).toBe('SUCCEEDED');
      expect(await journals('E11', r.refundId)).toBe(1);
      expect(await events('money.refund.succeeded', r.refundId)).toHaveLength(1);
      later();
      await resolveUnknown();
      expect(await refundPosts()).toHaveLength(1);
    });
  });

  describe('alert and concurrency', () => {
    it('T-RFD-04: UNKNOWN older than CFG-UNKNOWN-MONEY-ALERT-MINUTES → error log, Sentry alert and gauge; at most once per row per hour', async () => {
      const r = await requestedRefund();
      await fake.queue([{ op: 'refund', outcome: 'TIMEOUT', delayMs: 10, applyEffect: false }]);
      await submit(r.refundId);
      expect((await refund(r.refundId)).status).toBe('UNKNOWN');
      const alerts = () =>
        logs
          .lines()
          .filter(
            (l) =>
              l['msg'] === 'refund outcome unknown for too long' && l['refundId'] === r.refundId,
          );

      later(30);
      await app.get(ResolveUnknownSweeper).alertOnOldUnknown(clock.now());
      expect(alerts()).toHaveLength(0);
      const gauge = metricsNamed(metricLines, UNKNOWN_MONEY_GAUGE).at(-1);
      expect(gauge).toMatchObject({ kind: 'REFUND' });
      expect(Number(gauge?.[UNKNOWN_MONEY_GAUGE])).toBeGreaterThanOrEqual(30 * 60);

      later(31); // 61 min
      await app.get(ResolveUnknownSweeper).alertOnOldUnknown(clock.now());
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]).toMatchObject({ alert: 'P2', kind: 'REFUND', ageMinutes: 61 });
      later(20);
      await app.get(ResolveUnknownSweeper).alertOnOldUnknown(clock.now());
      expect(alerts()).toHaveLength(1);
      later(45);
      await app.get(ResolveUnknownSweeper).alertOnOldUnknown(clock.now());
      expect(alerts()).toHaveLength(2);
      // No personal data in the alert (ids and ages only).
      expect(JSON.stringify(alerts())).not.toContain(r.payerId);
      // Resolved: out of the alert set and the gauge drops.
      await owner.query(`UPDATE app.pay_refund SET status = 'SUCCEEDED' WHERE status = 'UNKNOWN'`);
      await app.get(ResolveUnknownSweeper).alertOnOldUnknown(clock.now());
      expect(metricsNamed(metricLines, UNKNOWN_MONEY_GAUGE).at(-1)?.[UNKNOWN_MONEY_GAUGE]).toBe(0);
    });

    it('T-RFD-02 (race): poll-pending, resolve-unknown and duplicate webhooks applying one success at once, repeated → exactly one SUCCEEDED, one E11, one event', async () => {
      for (let round = 0; round < 4; round += 1) {
        const r = await requestedRefund();
        await submit(r.refundId);
        await fake.settleMovement({
          kind: 'refund',
          ref: `refund:${r.refundId}:1`,
          outcome: 'PROCESSED',
        });
        later();
        const results = await Promise.all([
          pollPending(),
          webhook(`refund:${r.refundId}:1`),
          webhook(`refund:${r.refundId}:1`),
          app.get(ProviderTruth).applyRefundStatus(r.refundId),
        ]);
        expect(results[0]).toMatchObject({ failed: 0 });
        expect((await refund(r.refundId)).status).toBe('SUCCEEDED');
        expect(await journals('E11', r.refundId)).toBe(1);
        expect(await events('money.refund.succeeded', r.refundId)).toHaveLength(1);
      }
    });
  });
});

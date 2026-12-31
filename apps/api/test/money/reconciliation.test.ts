// Reconciliation and reserve commands (money spec §13; architecture §8.6 reconciliation table, §8.5.4 E4f, E22, E24;
// Plan P5-09; tests T-RCN-01 … T-RCN-08). The money modules run as worker_rw on a migrated database with the kernel
// approvals; the `fake` adapter talks to the payment fake of apps/fake-providers, whose settlement report is built
// from its captures and settled movements, changed per test with `/__payments/settlement-rows`. Webhooks are not
// delivered (`webhookUrl` unset), so only reconciliation applies what the provider did. Run date D = 2026-12-31 (IST).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Actor } from '@goparcel/contracts';
import { Global, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { PendingApprovalStore } from '../../src/modules/backoffice/backoffice.module.js';
import {
  MoneyPayables,
  MoneyReconciliation,
  MoneyRefunds,
  MoneyReserve,
} from '../../src/modules/money/contracts/index.js';
import { Ledger } from '../../src/modules/money/ledger/application/ledger.js';
import { e1Capture } from '../../src/modules/money/ledger/domain/rules.js';
import { MoneyModule } from '../../src/modules/money/money.module.js';
import { SubmitRefundHandler } from '../../src/modules/money/payments/application/refunds.js';
import type { FakePaymentAdapter } from '../../src/modules/money/payments/infrastructure/provider/fake-adapter.js';
import { PaymentsModule } from '../../src/modules/money/payments/payments.module.js';
import {
  ReconcileJob,
  SettlementReportUnavailable,
} from '../../src/modules/money/reconciliation/application/reconcile.js';
import { Approvals, ApprovalsModule } from '../../src/platform/approvals/index.js';
import { AuditModule } from '../../src/platform/audit/index.js';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { ConfigModule } from '../../src/platform/config/index.js';
import { Db, DbModule } from '../../src/platform/db/index.js';
import { createLogger, PinoNestLogger } from '../../src/platform/logging/index.js';
import { MaintenanceModule } from '../../src/platform/maintenance/index.js';
import { METRICS_SINK, MetricsModule } from '../../src/platform/metrics/index.js';
import { OutboxModule } from '../../src/platform/outbox/index.js';
import { SweepModule } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { fakePaymentAdapter, type PaymentsFake, startPaymentsFake } from '../support/payments';
import { rows } from '../support/rows';

const NOW = '2026-12-31T06:00:00.000Z';
const D = '2026-12-31';
const DAY = 24 * 60 * 60_000;
const MINUTE = 60_000;
const PRICE = 14_900;
const FEE = 298; // 2 % of PRICE, the fake's fee schedule
const SYSTEM = { type: 'SYSTEM', id: '00000000-0000-0000-0000-000000000000' } as const;

interface ItemRow {
  id: string;
  type: string;
  status: string;
  provider_ref: string | null;
  expected_paise: number | null;
  actual_paise: number | null;
  booking_id: string | null;
  target_type: string | null;
  target_id: string | null;
  resolution: string | null;
}

describe('reconciliation (P5-09)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: PaymentsFake;
  let port: FakePaymentAdapter;
  let app: TestingModule;
  let db: Db;
  const clock = new TestClock(NOW);
  const logs = captureLogs();
  const metricLines: string[] = [];

  const job = () => app.get(ReconcileJob);
  const reconcile = (date = D) => job().reconcile(date);

  const many = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> =>
    (await owner.query<T>(sql, params)).rows;
  const count = async (sql: string, params: unknown[] = []): Promise<number> =>
    (await owner.query<{ n: number }>(`SELECT (${sql})::int AS n`, params)).rows[0]?.n ?? 0;
  const itemsFor = (providerRef: string) =>
    many<ItemRow>(
      `SELECT id::text, type, status, provider_ref, expected_paise::int, actual_paise::int, booking_id::text,
              target_type, target_id::text, resolution
         FROM app.pay_reconciliation_item WHERE provider_ref = $1 ORDER BY created_at, id`,
      [providerRef],
    );
  /** Lines of the journals of a rule with the provider reference: account code, booking row, signed amount. */
  const journalLines = (rule: string, providerRef: string) =>
    many<{ code: string; booking_id: string | null; amount: number }>(
      `SELECT a.code, a.booking_id::text, p.amount_paise::int AS amount
         FROM app.ldg_journal_entry j JOIN app.ldg_posting p ON p.journal_entry_id = j.id
         JOIN app.ldg_account a ON a.id = p.account_id
        WHERE j.rule = $1 AND j.provider_ref = $2 ORDER BY p.amount_paise DESC`,
      [rule, providerRef],
    );
  const journals = (rule: string, providerRef: string) =>
    count(`SELECT count(*) FROM app.ldg_journal_entry WHERE rule = $1 AND provider_ref = $2`, [
      rule,
      providerRef,
    ]);
  const activeReconHolds = (bookingId: string) =>
    many<{ id: string; source_ref: string }>(
      `SELECT id::text, source_ref FROM app.pay_hold
        WHERE type = 'RECONCILIATION' AND target_type = 'BOOKING' AND target_id = $1 AND released_at IS NULL`,
      [bookingId],
    );
  const itemStatus = async (itemId: string) =>
    (
      await many<{ status: string }>(`SELECT status FROM app.pay_payable_item WHERE id = $1`, [
        itemId,
      ])
    )[0]?.status;
  const staff = async (roles: Actor['roles']): Promise<Actor> => ({
    type: 'STAFF',
    id: await rows.staff(owner),
    roles: roles ?? [],
  });

  /** An order at the fake and its capture (at the fake's clock unless `capturedAt`); the provider payment id. */
  const captureAtProvider = async (ref: string, capturedAt?: string) => {
    const order = await port.createOrder(ref, PRICE, new Date(clock.now().getTime() + 30 * MINUTE));
    await fake.simulate({
      orderRef: ref,
      outcome: 'CAPTURE',
      ...(capturedAt === undefined ? {} : { capturedAt }),
    });
    const paid = await port.fetchOrderByRef(ref);
    const paymentId = paid.data?.payments[0]?.id;
    if (order.data === undefined || paymentId === undefined) throw new Error('fake order not paid');
    return { orderId: order.data.id, paymentId };
  };

  /**
   * A captured attempt: order and capture at the fake, the SUCCEEDED row (ledger capture time `ledgerAt`, default now)
   * and E1. Returns the ids and the E1 journal.
   */
  const capturedAttempt = async (ledgerAt = clock.now()) => {
    const attemptId = randomUUID();
    const bookingId = randomUUID();
    const ref = `order:${attemptId}`;
    const { orderId, paymentId } = await captureAtProvider(ref);
    await owner.query(
      `INSERT INTO app.pay_payment_attempt
         (id, updated_at, booking_id, amount_paise, provider, provider_order_ref, provider_order_id,
          provider_payment_id, status, captured_at, expires_at)
       VALUES ($1, $2, $3, $4, 'fake', $5, $6, $7, 'SUCCEEDED', $8, $9)`,
      [
        attemptId,
        clock.now(),
        bookingId,
        PRICE,
        ref,
        orderId,
        paymentId,
        ledgerAt,
        new Date(clock.now().getTime() + 30 * MINUTE),
      ],
    );
    const journalEntryId = await db.tx(() =>
      app.get(Ledger).post({
        ...e1Capture({ bookingId, pricePaise: PRICE }),
        cause: { type: 'test', id: null },
        actor: SYSTEM,
        occurredAt: clock.now(),
      }),
    );
    return { attemptId, bookingId, ref, paymentId, journalEntryId };
  };

  /** A traveler's payable item on the booking (ELIGIBLE). */
  const payableItem = async (bookingId: string, journalEntryId: string) => {
    const personId = await rows.user(owner);
    const { itemId } = await db.tx(() =>
      app.get(MoneyPayables).create({
        personId,
        personRole: 'TRAVELER',
        source: 'EARNING',
        funding: 'ESCROW',
        bookingId,
        amountPaise: 8_000,
        journalEntryId,
        start: 'ELIGIBLE',
      }),
    );
    return itemId;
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
        DbModule.forRoot({ url: database.urls.worker, poolMax: 6, maxRetries: 3 }),
        OutboxModule,
        MaintenanceModule,
        SweepModule,
        ConfigModule.forRoot({ stage: 'alpha' }),
        AuditModule,
        ApprovalsModule.forRoot({ storeClass: PendingApprovalStore }),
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
    job().retryDelaysMs = [10, 10];
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await fake.reset();
    await fake.configure({
      now: clock.now().toISOString(),
      webhookUrl: null,
      settleDelayMs: 30_000,
    });
    metricLines.length = 0;
    logs.clear();
  });

  it('T-RCN-01: orphan capture — a known attempt is applied (normal capture, item resolved); an unknown ref and a second payment on a paid order post E24 to the global escrow with an open item; the job is registered at 07:00 IST', async () => {
    expect({ name: job().name, cron: job().cron }).toEqual({
      name: 'money.reconcile',
      cron: '0 7 * * *',
    });
    // Known attempt still PENDING (the webhook never came): provider truth applies it.
    const attemptId = randomUUID();
    const bookingId = randomUUID();
    const ref = `order:${attemptId}`;
    const order = await port.createOrder(ref, PRICE, new Date(clock.now().getTime() + 30 * MINUTE));
    await owner.query(
      `INSERT INTO app.pay_payment_attempt
         (id, updated_at, booking_id, amount_paise, provider, provider_order_ref, provider_order_id, status, expires_at)
       VALUES ($1, $2, $3, $4, 'fake', $5, $6, 'PENDING', $7)`,
      [
        attemptId,
        clock.now(),
        bookingId,
        PRICE,
        ref,
        order.data?.id,
        new Date(clock.now().getTime() + 30 * MINUTE),
      ],
    );
    await fake.simulate({ orderRef: ref, outcome: 'CAPTURE' });
    const knownPayment = (await port.fetchOrderByRef(ref)).data?.payments[0]?.id ?? '';
    // Unknown reference: a capture no attempt accounts for.
    const strayRef = `order:${randomUUID()}`;
    await fake.simulate({ orderRef: strayRef, outcome: 'CAPTURE', amountPaise: 5_000 });
    const strayRow = (await port.fetchSettlementReport(D)).data?.find((r) => r.ref === strayRef);
    expect(strayRow).toBeDefined();
    // A second payment on an order whose attempt already succeeded with another payment.
    const paid = await capturedAttempt();
    await fake.simulate({ orderRef: paid.ref, outcome: 'CAPTURE' });
    const second = (await port.fetchSettlementReport(D)).data?.find(
      (r) => r.ref === paid.ref && r.providerId !== paid.paymentId,
    );
    expect(second).toBeDefined();

    expect(await reconcile()).toMatchObject({ date: D, unresolved: 0 });

    const attempt = (
      await many<{ status: string; provider_payment_id: string }>(
        `SELECT status, provider_payment_id FROM app.pay_payment_attempt WHERE id = $1`,
        [attemptId],
      )
    )[0];
    expect(attempt).toEqual({ status: 'SUCCEEDED', provider_payment_id: knownPayment });
    expect(
      await count(
        `SELECT count(*) FROM app.ldg_journal_entry WHERE rule = 'E1' AND cause_id = $1`,
        [attemptId],
      ),
    ).toBe(1);
    expect(await itemsFor(knownPayment)).toMatchObject([
      { type: 'ORPHAN_CAPTURE', status: 'RESOLVED', resolution: 'APPLIED', booking_id: bookingId },
    ]);
    expect(await journals('E24', knownPayment)).toBe(0);
    // The known capture's fee comes from the booking's escrow.
    expect(await journalLines('E4f', knownPayment)).toEqual([
      { code: 'gateway_fees', booking_id: null, amount: FEE },
      { code: 'provider_escrow', booking_id: bookingId, amount: -FEE },
    ]);

    const strayId = strayRow?.providerId ?? '';
    expect(await itemsFor(strayId)).toMatchObject([
      { type: 'ORPHAN_CAPTURE', status: 'OPEN', actual_paise: 5_000, target_type: null },
    ]);
    expect(await journalLines('E24', strayId)).toEqual([
      { code: 'provider_escrow', booking_id: null, amount: 5_000 },
      { code: 'suspense', booking_id: null, amount: -5_000 },
    ]);
    const secondId = second?.providerId ?? '';
    expect(await itemsFor(secondId)).toMatchObject([
      {
        type: 'ORPHAN_CAPTURE',
        status: 'OPEN',
        target_type: 'PAYMENT_ATTEMPT',
        target_id: paid.attemptId,
      },
    ]);
    expect(await journals('E24', secondId)).toBe(1);
    expect(metricLines.some((l) => l.includes('money.reconcile.items_total'))).toBe(true);

    // A re-run of the date changes nothing.
    await reconcile();
    expect(await itemsFor(strayId)).toHaveLength(1);
    expect(await journals('E24', strayId)).toBe(1);
    expect(await journals('E24', secondId)).toBe(1);
    expect(await journals('E4f', knownPayment)).toBe(1);
    expect(await itemsFor(knownPayment)).toHaveLength(1);
  });

  it('T-RCN-02: a ledger fact not yet in a report → SETTLEMENT_PENDING, re-checked next run and resolved when the row appears; a report that cannot be read concludes nothing', async () => {
    // The ledger saw the capture yesterday (D-1); the provider settles it on D.
    const a = await capturedAttempt(new Date(clock.now().getTime() - DAY));
    await reconcile('2026-12-30');
    expect(await itemsFor(a.ref)).toMatchObject([
      {
        type: 'SETTLEMENT_PENDING',
        status: 'OPEN',
        expected_paise: PRICE,
        booking_id: a.bookingId,
        target_type: 'PAYMENT_ATTEMPT',
        target_id: a.attemptId,
      },
    ]);
    expect(await activeReconHolds(a.bookingId)).toEqual([]);
    // Re-run of the same date: still one item.
    await reconcile('2026-12-30');
    expect(await itemsFor(a.ref)).toHaveLength(1);

    await reconcile(D);
    expect(await itemsFor(a.ref)).toMatchObject([
      { type: 'SETTLEMENT_PENDING', status: 'RESOLVED', resolution: 'FOUND' },
    ]);
    expect(await itemsFor(a.paymentId)).toEqual([]);

    // Report unavailable after the retries: the run stops before concluding anything, with an alert.
    const b = await capturedAttempt();
    await fake.settlementRows({ remove: [b.paymentId] });
    await fake.queue([
      { op: 'settlementReport', outcome: 'TIMEOUT' },
      { op: 'settlementReport', outcome: '5XX' },
      { op: 'settlementReport', outcome: '5XX' },
    ]);
    await expect(reconcile(D)).rejects.toBeInstanceOf(SettlementReportUnavailable);
    expect(await itemsFor(b.ref)).toEqual([]);
    expect(logs.lines().some((e) => String(e.msg).includes('settlement report unavailable'))).toBe(
      true,
    );
  });

  it('T-RCN-03: missing at the provider after CFG-SETTLEMENT-TOLERANCE-DAYS → MISSING_AT_PROVIDER and a RECONCILIATION hold on the booking (its payable items ON_HOLD); the pending item is closed', async () => {
    const a = await capturedAttempt(new Date(clock.now().getTime() - 3 * DAY)); // ledger D-3
    const item = await payableItem(a.bookingId, a.journalEntryId);
    await fake.settlementRows({ remove: [a.paymentId] });
    await reconcile('2026-12-30'); // age 2 < 3 → pending
    expect(await itemsFor(a.ref)).toMatchObject([{ type: 'SETTLEMENT_PENDING', status: 'OPEN' }]);
    expect(await itemStatus(item)).toBe('ELIGIBLE');

    await reconcile(D); // age 3 → missing
    const found = await itemsFor(a.ref);
    expect(found).toMatchObject([
      { type: 'SETTLEMENT_PENDING', status: 'RESOLVED', resolution: 'MISSING_AT_PROVIDER' },
      {
        type: 'MISSING_AT_PROVIDER',
        status: 'OPEN',
        booking_id: a.bookingId,
        expected_paise: PRICE,
      },
    ]);
    const missing = found[1];
    expect(await activeReconHolds(a.bookingId)).toEqual([
      expect.objectContaining({ source_ref: `recon:${missing?.id ?? ''}` }),
    ]);
    expect(await itemStatus(item)).toBe('ON_HOLD');
    // Re-run: no second item, no second hold.
    await reconcile(D);
    expect(await itemsFor(a.ref)).toHaveLength(2);
    expect(await activeReconHolds(a.bookingId)).toHaveLength(1);
  });

  it('T-RCN-04: amount mismatch → AMOUNT_MISMATCH, hold and E24 for the difference d = provider − ledger (lines swapped when d < 0)', async () => {
    const more = await capturedAttempt();
    const less = await capturedAttempt();
    await fake.settlementRows({
      alter: [
        { id: more.paymentId, amount: PRICE + 500, fee: 308 },
        { id: less.paymentId, amount: PRICE - 300, fee: 292 },
      ],
    });
    await reconcile();
    expect(await itemsFor(more.paymentId)).toMatchObject([
      {
        type: 'AMOUNT_MISMATCH',
        status: 'OPEN',
        expected_paise: PRICE,
        actual_paise: PRICE + 500,
        booking_id: more.bookingId,
        target_type: 'PAYMENT_ATTEMPT',
      },
    ]);
    expect(await journalLines('E24', more.paymentId)).toEqual([
      { code: 'provider_escrow', booking_id: null, amount: 500 },
      { code: 'suspense', booking_id: null, amount: -500 },
    ]);
    expect(await journalLines('E24', less.paymentId)).toEqual([
      { code: 'suspense', booking_id: null, amount: 300 },
      { code: 'provider_escrow', booking_id: null, amount: -300 },
    ]);
    expect(await activeReconHolds(more.bookingId)).toHaveLength(1);
    expect(await activeReconHolds(less.bookingId)).toHaveLength(1);
    await reconcile();
    expect(await journals('E24', more.paymentId)).toBe(1);
    expect(await itemsFor(more.paymentId)).toHaveLength(1);
  });

  it('T-RCN-05: every fee row posts E4f once; a fee other than the adapter fee schedule opens FEE_VARIANCE (no hold)', async () => {
    const normal = await capturedAttempt();
    const odd = await capturedAttempt();
    await fake.settlementRows({ alter: [{ id: odd.paymentId, fee: 400 }] });
    await reconcile();
    expect(await journalLines('E4f', normal.paymentId)).toEqual([
      { code: 'gateway_fees', booking_id: null, amount: FEE },
      { code: 'provider_escrow', booking_id: normal.bookingId, amount: -FEE },
    ]);
    expect(await itemsFor(normal.paymentId)).toEqual([]);
    expect(await journalLines('E4f', odd.paymentId)).toEqual([
      { code: 'gateway_fees', booking_id: null, amount: 400 },
      { code: 'provider_escrow', booking_id: odd.bookingId, amount: -400 },
    ]);
    expect(await itemsFor(odd.paymentId)).toMatchObject([
      { type: 'FEE_VARIANCE', status: 'OPEN', expected_paise: FEE, actual_paise: 400 },
    ]);
    expect(await activeReconHolds(odd.bookingId)).toEqual([]);
    await reconcile();
    expect(await journals('E4f', normal.paymentId)).toBe(1);
    expect(await journals('E4f', odd.paymentId)).toBe(1);
    expect(await itemsFor(odd.paymentId)).toHaveLength(1);
  });

  it('T-RCN-06: status mismatch — a refund the provider processed but GoParcel still has SUBMITTED → provider truth applied (SUCCEEDED, E11), item resolved', async () => {
    const a = await capturedAttempt();
    const payerId = await rows.user(owner);
    const { refundId } = await db.tx(() =>
      app.get(MoneyRefunds).createAutomatic(a.attemptId, 'LATE_CAPTURE', payerId),
    );
    await app.get(SubmitRefundHandler).onRequested({
      refundId,
      kind: 'AUTOMATIC',
      reason: 'LATE_CAPTURE',
      amountPaise: PRICE,
    });
    await fake.settleMovement({
      kind: 'refund',
      ref: `refund:${refundId}:1`,
      outcome: 'PROCESSED',
    });
    const row = (await port.fetchSettlementReport(D)).data?.find(
      (r) => r.ref === `refund:${refundId}:1`,
    );
    expect(row?.kind).toBe('REFUND');

    await reconcile();
    expect(
      (
        await many<{ status: string }>(`SELECT status FROM app.pay_refund WHERE id = $1`, [
          refundId,
        ])
      )[0],
    ).toEqual({ status: 'SUCCEEDED' });
    expect(
      await count(
        `SELECT count(*) FROM app.ldg_journal_entry WHERE rule = 'E11' AND cause_id = $1`,
        [refundId],
      ),
    ).toBe(1);
    expect(await itemsFor(row?.providerId ?? '')).toMatchObject([
      { type: 'STATUS_MISMATCH', status: 'RESOLVED', resolution: 'APPLIED', target_id: refundId },
    ]);
    await reconcile();
    expect(await itemsFor(row?.providerId ?? '')).toHaveLength(1);
  });

  it('T-RCN-07: resolving an item releases its holds (FINANCE, reason code, audited); a resolved item is never reopened by a re-run; RETRIES_EXHAUSTED holds a booking with payable items; two runs of one date at once change nothing twice', async () => {
    const a = await capturedAttempt();
    const payable = await payableItem(a.bookingId, a.journalEntryId);
    await fake.settlementRows({ alter: [{ id: a.paymentId, amount: PRICE + 100, fee: 300 }] });
    await reconcile();
    const [item] = await itemsFor(a.paymentId);
    expect(item?.type).toBe('AMOUNT_MISMATCH');
    expect(await itemStatus(payable)).toBe('ON_HOLD');

    const recon = app.get(MoneyReconciliation);
    expect((await recon.listOpen()).some((i) => i.id === item?.id)).toBe(true);
    await expect(
      recon.resolve(item?.id ?? '', await staff(['OPS']), 'PROVIDER_CONFIRMED'),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const finance = await staff(['FINANCE']);
    await expect(recon.resolve(item?.id ?? '', finance, 'not a code')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(recon.resolve(randomUUID(), finance, 'PROVIDER_CONFIRMED')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await recon.resolve(item?.id ?? '', finance, 'PROVIDER_CONFIRMED');
    expect(await itemsFor(a.paymentId)).toMatchObject([
      { status: 'RESOLVED', resolution: 'PROVIDER_CONFIRMED' },
    ]);
    expect(await activeReconHolds(a.bookingId)).toEqual([]);
    expect(await itemStatus(payable)).toBe('ELIGIBLE');
    expect(
      await count(
        `SELECT count(*) FROM app.plt_audit_log WHERE action = 'RECONCILIATION_RESOLVE' AND entity_id = $1`,
        [item?.id],
      ),
    ).toBe(1);
    expect(
      await count(
        `SELECT count(*) FROM app.pay_state_event WHERE aggregate_type = 'pay_reconciliation_item'
            AND aggregate_id = $1 AND to_status = 'RESOLVED'`,
        [item?.id],
      ),
    ).toBe(1);
    await expect(
      recon.resolve(item?.id ?? '', finance, 'PROVIDER_CONFIRMED'),
    ).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    // A re-run of the date does not reopen it nor post E24 again.
    await reconcile();
    expect(await itemsFor(a.paymentId)).toHaveLength(1);
    expect(await journals('E24', a.paymentId)).toBe(1);
    expect(await itemStatus(payable)).toBe('ELIGIBLE');

    // RETRIES_EXHAUSTED (§7.4): the refund's last attempt fails → item and, the booking having items, its hold.
    const b = await capturedAttempt();
    const bPayable = await payableItem(b.bookingId, b.journalEntryId);
    const payerId = await rows.user(owner);
    const { refundId } = await db.tx(() =>
      app.get(MoneyRefunds).createAutomatic(b.attemptId, 'LATE_CAPTURE', payerId),
    );
    await owner.query(`UPDATE app.pay_refund SET attempt_no = 3, ref = $2 WHERE id = $1`, [
      refundId,
      `refund:${refundId}:3`,
    ]);
    await fake.queue([{ op: 'refund', outcome: 'FAILED', code: 'BANK_REJECTED' }]);
    await app.get(SubmitRefundHandler).onRequested({
      refundId,
      kind: 'AUTOMATIC',
      reason: 'LATE_CAPTURE',
      amountPaise: PRICE,
    });
    const [exhausted] = await itemsFor(`refund:${refundId}:3`);
    expect(exhausted).toMatchObject({ type: 'RETRIES_EXHAUSTED', status: 'OPEN' });
    expect(await activeReconHolds(b.bookingId)).toEqual([
      expect.objectContaining({ source_ref: `recon:${exhausted?.id ?? ''}` }),
    ]);
    expect(await itemStatus(bPayable)).toBe('ON_HOLD');
    // Without payable items no hold; the daily run places it once items exist.
    const c = await capturedAttempt();
    const cItemId = randomUUID();
    await owner.query(
      `INSERT INTO app.pay_reconciliation_item
         (id, updated_at, run_date, type, provider_ref, booking_id, status)
       VALUES ($1, $2, $3, 'RETRIES_EXHAUSTED', $4, $5, 'OPEN')`,
      [cItemId, clock.now(), D, `release:${c.bookingId}:PLATFORM_SHARE`, c.bookingId],
    );
    await reconcile();
    expect(await activeReconHolds(c.bookingId)).toEqual([]);
    await payableItem(c.bookingId, c.journalEntryId);
    await reconcile();
    expect(await activeReconHolds(c.bookingId)).toEqual([
      expect.objectContaining({ source_ref: `recon:${cItemId}` }),
    ]);

    // Two runs of one date at once: one item, one E24, one E4f for a new orphan.
    const strayRef = `order:${randomUUID()}`;
    await fake.simulate({ orderRef: strayRef, outcome: 'CAPTURE', amountPaise: 7_000 });
    const stray = (await port.fetchSettlementReport(D)).data?.find((r) => r.ref === strayRef);
    await Promise.all([reconcile(), reconcile()]);
    expect(await itemsFor(stray?.providerId ?? '')).toHaveLength(1);
    expect(await journals('E24', stray?.providerId ?? '')).toBe(1);
    expect(await journals('E4f', stray?.providerId ?? '')).toBe(1);
  });

  it('T-RCN-08: reserve fund and top-up are two-person (FINANCE proposes, another FINANCE or SA approves) and post E22; the reserve balance follows', async () => {
    const reserve = app.get(MoneyReserve);
    const approvals = app.get(Approvals);
    const before = (await reserve.getReserveBalance()).balancePaise;
    await expect(
      reserve.proposeFund({
        amountPaise: 100_000,
        reason: 'OWNER_FUNDING',
        staff: await staff(['OPS']),
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const financeA = await staff(['FINANCE']);
    await expect(
      reserve.proposeFund({ amountPaise: 0, reason: 'OWNER_FUNDING', staff: financeA }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    const fund = await reserve.proposeFund({
      amountPaise: 100_000,
      reason: 'OWNER_FUNDING',
      staff: financeA,
    });
    // Nothing posts before the second person approves; the proposer cannot approve.
    expect((await reserve.getReserveBalance()).balancePaise).toBe(before);
    await expect(approvals.approve(fund.approvalId, financeA)).rejects.toBeDefined();
    await approvals.approve(fund.approvalId, await staff(['FINANCE']));
    expect((await reserve.getReserveBalance()).balancePaise).toBe(before + 100_000);
    expect(
      await many<{ code: string; amount: number }>(
        `SELECT a.code, p.amount_paise::int AS amount
           FROM app.ldg_journal_entry j JOIN app.ldg_posting p ON p.journal_entry_id = j.id
           JOIN app.ldg_account a ON a.id = p.account_id
          WHERE j.rule = 'E22' AND j.cause_id = $1 ORDER BY p.amount_paise DESC`,
        [fund.approvalId],
      ),
    ).toEqual([
      { code: 'bank_reserve', amount: 100_000 },
      { code: 'owner_funding', amount: -100_000 },
    ]);

    const topUp = await reserve.proposeTopUp({
      amountPaise: 30_000,
      reason: 'MERCHANT_TOP_UP',
      staff: financeA,
    });
    await approvals.approve(topUp.approvalId, await staff(['SENIOR_ADMIN']));
    expect((await reserve.getReserveBalance()).balancePaise).toBe(before + 70_000);
    expect(
      await many<{ code: string; amount: number }>(
        `SELECT a.code, p.amount_paise::int AS amount
           FROM app.ldg_journal_entry j JOIN app.ldg_posting p ON p.journal_entry_id = j.id
           JOIN app.ldg_account a ON a.id = p.account_id
          WHERE j.rule = 'E22' AND j.cause_id = $1 ORDER BY p.amount_paise DESC`,
        [topUp.approvalId],
      ),
    ).toEqual([
      { code: 'provider_merchant_balance', amount: 30_000 },
      { code: 'bank_reserve', amount: -30_000 },
    ]);
  });
});

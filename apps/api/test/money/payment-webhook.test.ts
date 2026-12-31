// Payment webhook and `money.apply-provider-event` (money spec §5.4, §5.5; architecture §8.6 "Webhooks"; Plan P5-03;
// tests T-PAY-02, T-PAY-03). The HTTP app runs as api_rw and the worker modules as worker_rw on a migrated database;
// the `fake` adapter talks to the payment fake of apps/fake-providers, whose signed webhooks reach the app.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Global, type INestApplication, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PaymentsModule } from '../../src/modules/money/payments/payments.module.js';
import { AuthzModule } from '../../src/platform/authz/index.js';
import { ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { CryptoModule } from '../../src/platform/crypto/index.js';
import { DbModule } from '../../src/platform/db/index.js';
import { PlatformHttpModule } from '../../src/platform/http/index.js';
import { IdempotencyModule } from '../../src/platform/idempotency/index.js';
import { captureWebhookRawBody } from '../../src/platform/messaging/index.js';
import { METRICS_SINK, MetricsModule } from '../../src/platform/metrics/index.js';
import { OutboxModule } from '../../src/platform/outbox/index.js';
import { RateLimitModule } from '../../src/platform/rate-limit/index.js';
import { StageModule } from '../../src/platform/stage/index.js';
import { AuditModule } from '../../src/platform/audit/index.js';
import { Config } from '../../src/platform/config/index.js';
import { SweepModule } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { TEST_CRYPTO_KEYS } from '../support/fake-crypto';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { metricsNamed, startMessagingApp } from '../support/messaging-app';
import {
  fakePaymentAdapter,
  PAYMENT_WEBHOOK_PATH,
  type PaymentsFake,
  signedPaymentWebhook,
  startPaymentsFake,
} from '../support/payments';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const NOW = '2026-12-30T06:00:00.000Z';

describe('payment webhook and provider events (P5-03)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: PaymentsFake;
  let app: INestApplication;
  let server: Server;
  let worker: TestWorker;
  const clock = new TestClock(NOW);
  const logs = captureLogs();
  const workerLogs = captureLogs();
  const metricLines: string[] = [];

  const post = (raw: string, headers: Record<string, string>, provider = 'fake') => {
    const req = request(server).post(`/api/v1/webhooks/${provider}`);
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req.send(raw);
  };
  const postEvent = (event: Parameters<typeof signedPaymentWebhook>[0]) => {
    const { raw, headers } = signedPaymentWebhook(event);
    return post(raw, headers);
  };
  const events = async () =>
    (
      await owner.query<{
        id: string;
        event_id: string;
        event_type: string;
        refs: string[];
        processed_at: Date | null;
        signature_valid: boolean;
        payload_enc: Buffer;
      }>(
        'SELECT id::text, event_id, event_type, refs, processed_at, signature_valid, payload_enc FROM app.pay_provider_event ORDER BY created_at, id',
      )
    ).rows;
  const outbox = async () =>
    (
      await owner.query<{ aggregate_id: string; payload: { providerEventId: string } }>(
        `SELECT aggregate_id::text, payload FROM app.plt_outbox WHERE event_name = 'money.provider_event.received'
          ORDER BY created_at, id`,
      )
    ).rows;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    fake = await startPaymentsFake();
    const port = fakePaymentAdapter(fake.baseUrl);
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs,
      metricLines,
      payments: port,
    });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: workerLogs,
      metricLines: [],
      payments: port,
    });
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await app.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await fake.reset();
    await owner.query('TRUNCATE app.plt_outbox, app.plt_processed_event');
    // pay_provider_event is append-only: rows of earlier tests stay; each test uses fresh event ids.
    metricLines.length = 0;
    workerLogs.clear();
  });

  describe('T-PAY-02 store + outbox, duplicates, signature, provider', () => {
    it('T-PAY-02: a valid webhook → 200, one event row (payload encrypted, refs kept), one outbox row', async () => {
      const before = (await events()).length;
      const id = `evt_${randomUUID()}`;
      const ref = `order:${randomUUID()}`;
      const { raw, headers } = signedPaymentWebhook({
        id,
        type: 'payment.captured',
        ref,
        payload: { amount: 49_900 },
      });
      await post(raw, headers).expect(200);
      const all = await events();
      expect(all).toHaveLength(before + 1);
      const row = all[all.length - 1];
      expect(row).toMatchObject({
        event_id: id,
        event_type: 'payment.captured',
        refs: [ref],
        processed_at: null,
        signature_valid: true,
      });
      expect(row?.payload_enc.toString('utf8')).not.toContain(ref);
      expect(await outbox()).toEqual([
        { aggregate_id: row?.id, payload: { providerEventId: row?.id } },
      ]);
      expect(metricsNamed(metricLines, 'money.webhook_total')).toEqual([
        expect.objectContaining({ outcome: 'STORED' }),
      ]);
    });

    it('T-PAY-02: the same event id again → 200, nothing new (no second outbox row)', async () => {
      const { raw, headers } = signedPaymentWebhook({
        id: `evt_${randomUUID()}`,
        type: 'payment.failed',
        ref: `order:${randomUUID()}`,
      });
      await post(raw, headers).expect(200);
      const count = (await events()).length;
      await post(raw, headers).expect(200);
      await post(raw, headers).expect(200);
      expect(await events()).toHaveLength(count);
      expect(await outbox()).toHaveLength(1);
      expect(metricsNamed(metricLines, 'money.webhook_total').map((m) => m['outcome'])).toEqual([
        'STORED',
        'DUPLICATE',
        'DUPLICATE',
      ]);
    });

    it('T-PAY-02: a bad or missing signature → 401, nothing stored', async () => {
      const count = (await events()).length;
      const signed = signedPaymentWebhook({
        id: `evt_${randomUUID()}`,
        type: 'payment.captured',
        ref: `order:${randomUUID()}`,
      });
      const wrong = signedPaymentWebhook({ id: 'x', type: 'x' }, 'not-the-webhook-secret');
      const res = await post(signed.raw, {
        ...signed.headers,
        'x-fake-signature': wrong.headers['x-fake-signature'] ?? '',
      }).expect(401);
      expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
      await post(signed.raw, { 'content-type': 'application/json' }).expect(401);
      await post(signed.raw.replace('payment.captured', 'payment.failed'), signed.headers).expect(
        401,
      );
      expect(await events()).toHaveLength(count);
      expect(await outbox()).toHaveLength(0);
      expect(metricsNamed(metricLines, 'money.webhook_total').map((m) => m['outcome'])).toEqual([
        'INVALID',
        'INVALID',
        'INVALID',
      ]);
    });

    it('T-PAY-02: a provider other than the configured adapter → 404; the WhatsApp webhook keeps its own route', async () => {
      const { raw, headers } = signedPaymentWebhook({
        id: `evt_${randomUUID()}`,
        type: 'payment.captured',
      });
      await post(raw, headers, 'razorpay').expect(404);
      // Static `/webhooks/whatsapp` is matched before `/webhooks/:provider`: its signature check answers, not ours.
      const res = await post(raw, headers, 'whatsapp').expect(401);
      expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
      expect(metricsNamed(metricLines, 'money.webhook_total')).toEqual([]);
    });

    it('T-PAY-02: the fake checkout Pay reaches the webhook signed, end to end', async () => {
      const address = server.address() as AddressInfo;
      await fake.configure({
        webhookUrl: `http://127.0.0.1:${String(address.port)}${PAYMENT_WEBHOOK_PATH}`,
      });
      try {
        const port = fakePaymentAdapter(fake.baseUrl);
        const ref = `order:${randomUUID()}`;
        await port.createOrder(ref, 49_900, new Date('2030-01-01T00:00:00.000Z'));
        await fake.simulate({ orderRef: ref, outcome: 'CAPTURE' });
        const [sent] = await fake.webhooks();
        expect(sent).toMatchObject({ type: 'payment.captured', deliveredStatus: 200 });
        expect((await events()).some((e) => e.event_id === sent?.id && e.refs[0] === ref)).toBe(
          true,
        );
        // The provider retries the same event (duplicate delivery): still one row and one outbox row.
        await fake.replay([sent?.id ?? '']);
        expect((await events()).filter((e) => e.event_id === sent?.id)).toHaveLength(1);
        expect(await outbox()).toHaveLength(1);
      } finally {
        await fake.configure({ webhookUrl: null });
      }
    });
  });

  describe('T-PAY-03 database busy or down', () => {
    it('T-PAY-03: the event table locked past the lock timeout → 503; the provider retry after release → stored once', async () => {
      const { raw, headers } = signedPaymentWebhook({
        id: `evt_${randomUUID()}`,
        type: 'payment.captured',
        ref: `order:${randomUUID()}`,
      });
      const count = (await events()).length;
      const locker = await database.connect('owner');
      try {
        await locker.query('BEGIN');
        await locker.query('LOCK TABLE app.pay_provider_event IN ACCESS EXCLUSIVE MODE');
        const res = await post(raw, headers).expect(503);
        expect(res.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
        await locker.query('ROLLBACK');
      } finally {
        await locker.end();
      }
      expect(await events()).toHaveLength(count);
      await post(raw, headers).expect(200);
      await post(raw, headers).expect(200);
      expect(await events()).toHaveLength(count + 1);
      expect(await outbox()).toHaveLength(1);
      expect(metricsNamed(metricLines, 'money.webhook_total').map((m) => m['outcome'])).toEqual([
        'UNAVAILABLE',
        'STORED',
        'DUPLICATE',
      ]);
    }, 30_000);
  });

  describe('money.apply-provider-event (money spec §5.4, §5.5 step 4)', () => {
    const attempt = async (amountPaise = 49_900): Promise<string> => {
      const id = randomUUID();
      await owner.query(
        `INSERT INTO app.pay_payment_attempt (id, updated_at, booking_id, amount_paise, provider, provider_order_ref, status, expires_at)
         VALUES ($1::uuid, $2, $3, $4, 'fake', 'order:' || $1::text, 'PENDING', $5)`,
        [id, NOW, randomUUID(), amountPaise, '2030-01-01T00:00:00Z'],
      );
      return id;
    };

    it('T-PAY-02: the handler fetches each named object by reference (provider truth), then sets processed_at once', async () => {
      const attemptId = await attempt();
      const port = fakePaymentAdapter(fake.baseUrl);
      await port.createOrder(`order:${attemptId}`, 49_900, new Date('2030-01-01T00:00:00.000Z'));
      await fake.reset();
      const id = `evt_${randomUUID()}`;
      const { raw, headers } = signedPaymentWebhook({
        id,
        type: 'payment.captured',
        ref: `order:${attemptId}`,
      });
      await post(raw, headers).expect(200);
      expect(await worker.drain(['money'])).toBe(1);
      const row = (await events()).find((e) => e.event_id === id);
      expect(row?.processed_at?.toISOString()).toBe(NOW);
      // Provider truth: the order was fetched by its reference, not taken from the webhook.
      expect(await fake.calls()).toEqual([
        expect.objectContaining({
          method: 'GET',
          path: '/orders',
          query: { ref: `order:${attemptId}` },
        }),
      ]);
      // Redelivery of the outbox event: the kernel dedupe and `processed_at` keep it at one application.
      await owner.query('UPDATE app.plt_outbox SET relayed_at = NULL');
      await worker.drain(['money']);
      expect((await fake.calls()).length).toBe(1);
    });

    it('T-PAY-02: an unknown reference is logged (reference only) and left to reconciliation; payout refs wait for P8', async () => {
      const orphan = `order:${randomUUID()}`;
      const id = `evt_${randomUUID()}`;
      await postEvent({ id, type: 'payment.captured', ref: orphan }).expect(200);
      const payoutId = `evt_${randomUUID()}`;
      await postEvent({
        id: payoutId,
        type: 'payout.processed',
        ref: `payout:${randomUUID()}:ESCROW`,
      }).expect(200);
      await worker.drain(['money']);
      const rows = await events();
      expect(rows.find((e) => e.event_id === id)?.processed_at).not.toBeNull();
      expect(rows.find((e) => e.event_id === payoutId)?.processed_at).not.toBeNull();
      const warnings = workerLogs
        .lines()
        .filter(
          (l) => l['msg'] === 'provider event names an unknown reference (left to reconciliation)',
        );
      expect(warnings).toEqual([
        expect.objectContaining({ ref: orphan, eventType: 'payment.captured' }),
      ]);
      expect(await fake.calls()).toEqual([]);
    });

    it('T-PAY-02: a provider timeout changes nothing (the next poll retries) and the event still counts as processed', async () => {
      const attemptId = await attempt();
      await fake.queue([{ op: 'fetchOrder', outcome: '5XX' }]);
      const id = `evt_${randomUUID()}`;
      const { raw, headers } = signedPaymentWebhook({
        id,
        type: 'payment.captured',
        ref: `order:${attemptId}`,
      });
      await post(raw, headers).expect(200);
      await worker.drain(['money']);
      expect((await events()).find((e) => e.event_id === id)?.processed_at).not.toBeNull();
      const { rows } = await owner.query<{ status: string }>(
        'SELECT status FROM app.pay_payment_attempt WHERE id = $1',
        [attemptId],
      );
      expect(rows[0]?.status).toBe('PENDING');
    });
  });
});

describe('payment webhook with the database down (P5-03)', () => {
  it('T-PAY-03: a signed webhook while the database is unreachable → 503', async () => {
    @Global()
    @Module({
      // Config reads the database at start; the webhook route never needs it.
      providers: [
        { provide: METRICS_SINK, useValue: () => undefined },
        { provide: Config, useValue: { get: () => Promise.reject(new Error('no db')) } },
      ],
      exports: [METRICS_SINK, Config],
    })
    class StubsModule {}
    const mod = await Test.createTestingModule({
      imports: [
        StubsModule,
        ClockModule,
        MetricsModule,
        PlatformHttpModule,
        DbModule.forRoot({ url: 'postgresql://api_rw:x@127.0.0.1:1/goparcel', poolMax: 1 }),
        OutboxModule,
        AuditModule,
        CryptoModule.forRoot(TEST_CRYPTO_KEYS),
        RateLimitModule,
        StageModule.forRoot({ stage: 'alpha', env: {} }),
        AuthzModule.forRoot(),
        IdempotencyModule,
        SweepModule,
        PaymentsModule.forRoot({
          provider: fakePaymentAdapter('http://127.0.0.1:1/payments'),
          serveWebhook: true,
        }),
      ],
    }).compile();
    const down = mod.createNestApplication({ logger: false });
    captureWebhookRawBody(down);
    await down.init();
    try {
      const { raw, headers } = signedPaymentWebhook({
        id: 'evt_down',
        type: 'payment.captured',
        ref: `order:${randomUUID()}`,
      });
      const req = request(down.getHttpServer() as Server).post(PAYMENT_WEBHOOK_PATH);
      for (const [k, v] of Object.entries(headers)) req.set(k, v);
      const res = await req.send(raw).expect(503);
      expect(res.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    } finally {
      await down.close();
    }
  }, 30_000);
});

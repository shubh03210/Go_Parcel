// WhatsApp delivery webhook, delivery reports and channel health (Plan P2-02, P2-12; platform spec §14.8,
// §14.9, §14.11; tests T-MSG-07, T-MSG-08, T-MSG-09, T-MSG-10, T-MSG-12, T-MSG-13 webhook half). Runs the
// HTTP app as api_rw on a migrated database, the WhatsApp adapter against the fake-provider server.
import 'reflect-metadata';
import type { Server } from 'node:http';
import { Global, type INestApplication, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { AuditModule } from '../../src/platform/audit/index.js';
import { AuthzModule } from '../../src/platform/authz/index.js';
import { ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { CryptoModule } from '../../src/platform/crypto/index.js';
import { DbModule } from '../../src/platform/db/index.js';
import { PlatformHttpModule } from '../../src/platform/http/index.js';
import { IdempotencyModule } from '../../src/platform/idempotency/index.js';
import {
  captureWebhookRawBody,
  Messaging,
  MessagingHealth,
  MessagingModule,
} from '../../src/platform/messaging/index.js';
import { METRICS_SINK, MetricsModule } from '../../src/platform/metrics/index.js';
import { OutboxModule } from '../../src/platform/outbox/index.js';
import { RateLimitModule } from '../../src/platform/rate-limit/index.js';
import { StageModule } from '../../src/platform/stage/index.js';
import { MessagingIncidents } from '../../src/platform/switches/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { TEST_CRYPTO_KEYS } from '../support/fake-crypto';
import {
  fakeWhatsApp,
  metricsNamed,
  startMessagingApp,
  TEST_WEBHOOK_SECRETS,
} from '../support/messaging-app';
import {
  type FakeProviders,
  signWebhook,
  startFakeProviders,
  type WebhookStatus,
  whatsappStatusBody,
} from '../support/whatsapp';

const STAFF = '+919876543210';
const CODE = '482916';
const PATH = '/api/v1/webhooks/whatsapp';
const STAFF_ID = '0193b0a0-0000-7000-8000-00000000aaaa';
let n = 0;
const nextSubject = () => {
  n += 1;
  return {
    type: 'idn_otp_challenge' as const,
    id: `0193b0a0-0000-7000-8000-${n.toString(16).padStart(12, '0')}`,
  };
};

describe('WhatsApp webhook and channel health (P2-02)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: FakeProviders;
  let app: INestApplication;
  let server: Server;
  let messaging: Messaging;
  const clock = new TestClock('2026-12-11T06:00:00.000Z');
  const logs = captureLogs();
  const metricLines: string[] = [];

  const post = (statuses: readonly WebhookStatus[], signature?: string | null) => {
    const raw = whatsappStatusBody(statuses);
    const req = request(server).post(PATH).set('Content-Type', 'application/json');
    if (signature !== null) req.set('X-Hub-Signature-256', signature ?? signWebhook(raw));
    return req.send(raw);
  };
  const row = async (id: string | null) =>
    (
      await owner.query<Record<string, unknown>>(
        `SELECT * FROM app.plt_message_dispatch WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const events = async (id: string | null) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox
          WHERE aggregate_id = $1 AND event_name = 'platform.message.delivery_reported'`,
        [id],
      )
    ).rows.map((r) => r.payload);
  const sendCode = async () => {
    const result = await messaging.sendAuthCode({
      to: STAFF,
      code: CODE,
      language: 'en',
      subject: nextSubject(),
    });
    if (!result.ok) throw new Error(`send failed: ${result.failure}`);
    return result;
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    fake = await startFakeProviders();
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: {
        adapter: fakeWhatsApp(fake.whatsappUrl),
        allowList: [STAFF],
        webhook: TEST_WEBHOOK_SECRETS,
      },
      clock,
      logs,
      metricLines,
    });
    server = app.getHttpServer() as Server;
    messaging = app.get(Messaging);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await fake.clear();
    metricLines.length = 0;
  });

  describe('handshake and signature (§14.8)', () => {
    it('T-MSG-07: GET with the right verify token echoes hub.challenge; a wrong token or mode → 403', async () => {
      const ok = await request(server)
        .get(PATH)
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': TEST_WEBHOOK_SECRETS.verifyToken,
          'hub.challenge': '1158201444',
        })
        .expect(200);
      expect(ok.text).toBe('1158201444');
      expect(ok.headers['content-type']).toMatch(/^text\/plain/);
      for (const query of [
        { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' },
        {
          'hub.mode': 'unsubscribe',
          'hub.verify_token': TEST_WEBHOOK_SECRETS.verifyToken,
          'hub.challenge': '1',
        },
        { 'hub.mode': 'subscribe', 'hub.challenge': '1' },
      ]) {
        const refused = await request(server).get(PATH).query(query).expect(403);
        expect(refused.body).toMatchObject({ code: 'FORBIDDEN' });
      }
    });

    it('T-MSG-07: POST with a valid signature → 200; missing or wrong → 401, nothing stored, counted', async () => {
      const sent = await sendCode();
      const delivered: WebhookStatus[] = [
        { id: sent.providerMessageId, status: 'delivered', at: clock.now() },
      ];
      const raw = whatsappStatusBody(delivered);
      await post(delivered, null).expect(401);
      await post(delivered, signWebhook(raw, 'another-secret-another-secret')).expect(401);
      await post(delivered, 'sha256=zz').expect(401);
      expect(await row(sent.messageId)).toMatchObject({ status: 'SENT' });
      const failures = metricsNamed(metricLines, 'webhook.failures');
      expect(failures).toHaveLength(3);
      for (const f of failures) {
        expect(f).toMatchObject({ provider: 'whatsapp', reason: 'signature' });
      }
      const ok = await post(delivered).expect(200);
      expect(ok.text).toBe('');
      expect(await row(sent.messageId)).toMatchObject({ status: 'DELIVERED' });
    });

    it('a signed body that does not parse → 200, counted as parse failure; no Idempotency-Key needed', async () => {
      const raw = '{"entry":"not-a-list"}';
      await request(server)
        .post(PATH)
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', signWebhook(raw))
        .send(raw)
        .expect(200);
      expect(metricsNamed(metricLines, 'webhook.failures')).toEqual([
        expect.objectContaining({ reason: 'parse' }),
      ]);
    });

    it('more than 10 signature failures in 15 min raise one alert', async () => {
      const mark = logs.lines().length;
      for (let i = 0; i < 12; i++) await post([], 'sha256=00').expect(401);
      const alerts = logs
        .lines()
        .slice(mark)
        .filter((l) => l['alert'] === 'messaging.webhook-signatures');
      expect(alerts).toHaveLength(1);
    });

    it('a body over 1 MB is refused', async () => {
      const raw = JSON.stringify({ entry: [], pad: 'x'.repeat(1024 * 1024) });
      await request(server)
        .post(PATH)
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', signWebhook(raw))
        .send(raw)
        .expect(400);
    });
  });

  describe('delivery reports (§14.8)', () => {
    it('T-MSG-08: failed → FAILED with its class, one event, nothing re-sent; the same status twice → one event', async () => {
      const sent = await sendCode();
      const failed: WebhookStatus[] = [
        { id: sent.providerMessageId, status: 'failed', at: clock.now(), errorCode: 131026 },
      ];
      await post(failed).expect(200);
      await post(failed).expect(200);
      expect(await row(sent.messageId)).toMatchObject({
        status: 'FAILED',
        failure_class: 'RECIPIENT',
        provider_error_code: 131026,
      });
      expect(await events(sent.messageId)).toEqual([
        {
          messageId: sent.messageId,
          providerMessageId: sent.providerMessageId,
          subjectType: 'idn_otp_challenge',
          subjectId: expect.any(String) as unknown,
          status: 'FAILED',
          failureClass: 'RECIPIENT',
        },
      ]);
      expect(await fake.calls('whatsapp')).toHaveLength(1);
    });

    it('T-MSG-08: read before delivered → one DELIVERED event; failed after delivered is ignored', async () => {
      const sent = await sendCode();
      const id = sent.providerMessageId;
      const t = clock.now();
      await post([{ id, status: 'read', at: new Date(t.getTime() + 3_000) }]).expect(200);
      await post([{ id, status: 'delivered', at: new Date(t.getTime() + 2_000) }]).expect(200);
      await post([{ id, status: 'sent', at: t }]).expect(200);
      await post([{ id, status: 'failed', at: t, errorCode: 131000 }]).expect(200);
      expect(await row(sent.messageId)).toMatchObject({
        status: 'READ',
        failure_class: null,
        delivered_at: new Date(t.getTime() + 3_000),
        read_at: new Date(t.getTime() + 3_000),
      });
      expect((await events(sent.messageId)).map((e) => e['status'])).toEqual(['DELIVERED']);
      expect(
        metricsNamed(metricLines, 'messaging.delivery_reports').map((m) => m['status']),
      ).toEqual(['read', 'delivered', 'sent', 'failed']);
    });

    it('T-MSG-12: a delivered AUTH message emits messaging.otp_delivery_seconds; a notification does not', async () => {
      const sent = await sendCode();
      const at = new Date(clock.now().getTime() + 7_000);
      await post([{ id: sent.providerMessageId, status: 'delivered', at }]).expect(200);
      expect(metricsNamed(metricLines, 'messaging.otp_delivery_seconds')).toEqual([
        expect.objectContaining({ 'messaging.otp_delivery_seconds': 7, adapter: 'whatsapp-cloud' }),
      ]);
      const note = await messaging.sendTemplate({
        to: STAFF,
        template: 'parcel_update',
        language: 'en',
        bodyParams: [],
        subject: { type: 'ntf_notification', id: nextSubject().id },
      });
      if (!note.ok) throw new Error('notification not sent');
      await post([{ id: note.providerMessageId, status: 'delivered', at }]).expect(200);
      expect(metricsNamed(metricLines, 'messaging.otp_delivery_seconds')).toHaveLength(1);
      expect((await events(note.messageId)).map((e) => e['status'])).toEqual(['DELIVERED']);
    });

    it('T-MSG-09: an unknown wamid < 2 min old → 503, accepted once the send commits; older → 200 and dropped', async () => {
      const late = 'wamid.late_1';
      await post([
        { id: late, status: 'delivered', at: new Date(clock.now().getTime() - 30_000) },
      ]).expect(503);
      await fake.queueWhatsApp([{ status: 200, body: { messages: [{ id: late }] } }]);
      const sent = await sendCode();
      expect(sent.providerMessageId).toBe(late);
      await post([{ id: late, status: 'delivered', at: clock.now() }]).expect(200);
      expect(await row(sent.messageId)).toMatchObject({ status: 'DELIVERED' });

      await post([
        { id: 'wamid.never', status: 'delivered', at: new Date(clock.now().getTime() - 180_000) },
      ]).expect(200);
    });

    it('T-MSG-13: the webhook never logs its body: no number, last 10 digits or code anywhere', () => {
      const text = logs.text() + metricLines.join('\n');
      expect(logs.lines().length).toBeGreaterThan(0);
      for (const secret of [STAFF, '919876543210', '9876543210', CODE]) {
        expect(text).not.toContain(secret);
      }
    });
  });

  describe('channel health (§14.9)', () => {
    const insertRows = async (
      count: number,
      fields: {
        status: string;
        failureClass?: string;
        requestedAgoMin: number;
        sentAgoMin?: number;
      },
    ) => {
      const now = clock.now().getTime();
      const ago = (min: number) => new Date(now - min * 60_000);
      for (let i = 0; i < count; i++) {
        await owner.query(
          `INSERT INTO app.plt_message_dispatch
             (id, updated_at, kind, subject_type, subject_id, channel, adapter, template, language, status,
              failure_class, requested_at, sent_at, failed_at)
           VALUES (gen_random_uuid(), $1, 'AUTH', 'idn_otp_challenge', gen_random_uuid(), 'WHATSAPP',
                   'whatsapp-cloud', 'goparcel_auth_code', 'en', $2, $3, $1, $4,
                   CASE WHEN $2 = 'FAILED' THEN $1::timestamptz END)`,
          [
            ago(fields.requestedAgoMin),
            fields.status,
            fields.failureClass ?? null,
            fields.sentAgoMin === undefined ? null : ago(fields.sentAgoMin),
          ],
        );
      }
    };
    const incidents = async () =>
      (
        await owner.query<{ opened_by: string; closed_at: Date | null }>(
          `SELECT opened_by, closed_at FROM app.plt_messaging_incident ORDER BY opened_at`,
        )
      ).rows;
    const alertsSince = (mark: number, key: string) =>
      logs
        .lines()
        .slice(mark)
        .filter((l) => l['alert'] === key);

    beforeEach(async () => {
      await owner.query(`DELETE FROM app.plt_message_dispatch`);
      await app.get(MessagingIncidents).close(STAFF_ID);
      clock.advance(60 * 60_000); // every test starts past the alert throttle
    });

    it('T-MSG-10: below the minimum volume nothing opens', async () => {
      await insertRows(9, { status: 'FAILED', failureClass: 'PROVIDER', requestedAgoMin: 2 });
      expect(await app.get(MessagingHealth).run()).toMatchObject({
        action: 'none',
        decided: false,
      });
      // RECIPIENT failures never count.
      await insertRows(20, { status: 'FAILED', failureClass: 'RECIPIENT', requestedAgoMin: 2 });
      expect(await app.get(MessagingHealth).run()).toMatchObject({ action: 'none' });
      expect((await incidents()).filter((i) => i.closed_at === null)).toEqual([]);
    });

    it('T-MSG-10: failing sends open exactly one incident (SYSTEM) and alert; a second run opens none; recovery alerts once, never closes', async () => {
      const before = (await incidents()).length;
      const mark = logs.lines().length;
      await insertRows(6, { status: 'FAILED', failureClass: 'CIRCUIT_OPEN', requestedAgoMin: 3 });
      await insertRows(4, { status: 'SENT', requestedAgoMin: 3, sentAgoMin: 3 });
      const health = app.get(MessagingHealth);
      expect(await health.run()).toMatchObject({ action: 'opened', sendFailing: true });
      expect(await health.run()).toMatchObject({ action: 'still-failing' });
      const all = await incidents();
      expect(all).toHaveLength(before + 1);
      expect(all.at(-1)).toMatchObject({ opened_by: 'SYSTEM', closed_at: null });
      expect(alertsSince(mark, 'messaging.channel-failing')).toHaveLength(1);
      expect(metricsNamed(metricLines, 'messaging.incident_open').at(-1)).toMatchObject({
        'messaging.incident_open': 1,
      });

      // GET /api/v1/meta shows it (cache ≤ 30 s).
      clock.advance(31_000);
      const meta = await request(server).get('/api/v1/meta').expect(200);
      expect(meta.body).toEqual({ stage: 'alpha', messagingIncident: true });

      // Recovery: the failures age out of the window and healthy traffic arrives.
      clock.advance(11 * 60_000);
      await insertRows(10, { status: 'SENT', requestedAgoMin: 1, sentAgoMin: 1 });
      expect(await health.run()).toMatchObject({ action: 'healthy-again' });
      expect(await health.run()).toMatchObject({ action: 'none' });
      expect(alertsSince(mark, 'messaging.channel-healthy')).toHaveLength(1);
      expect((await incidents()).at(-1)).toMatchObject({ closed_at: null });
    });

    it('T-MSG-10: too few delivery reports open one incident', async () => {
      await insertRows(9, { status: 'SENT', requestedAgoMin: 10, sentAgoMin: 10 });
      await insertRows(1, { status: 'DELIVERED', requestedAgoMin: 10, sentAgoMin: 10 });
      expect(await app.get(MessagingHealth).run()).toMatchObject({
        action: 'opened',
        deliveryFailing: true,
        sendFailing: false,
      });
      expect((await incidents()).filter((i) => i.closed_at === null)).toHaveLength(1);
    });

    it('T-MSG-10: enough deliveries (≥ 20 %) is healthy', async () => {
      await insertRows(8, { status: 'SENT', requestedAgoMin: 10, sentAgoMin: 10 });
      await insertRows(2, { status: 'READ', requestedAgoMin: 10, sentAgoMin: 10 });
      expect(await app.get(MessagingHealth).run()).toMatchObject({
        action: 'none',
        deliveryFailing: false,
        decided: true,
      });
    });
  });
});

describe('WhatsApp webhook with the database down (P2-02)', () => {
  it('T-MSG-09: a signed report while the database is unreachable → 503', async () => {
    @Global()
    @Module({
      providers: [
        {
          provide: Config,
          useValue: { get: () => Promise.resolve({ max: 5, windowMinutes: 60 }) },
        },
        { provide: MessagingIncidents, useValue: {} },
        { provide: METRICS_SINK, useValue: () => undefined },
      ],
      exports: [Config, MessagingIncidents, METRICS_SINK],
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
        MessagingModule.forRoot(
          {
            adapter: fakeWhatsApp('http://127.0.0.1:1/whatsapp'),
            allowList: [STAFF],
            webhook: TEST_WEBHOOK_SECRETS,
          },
          { serveWebhook: true },
        ),
      ],
    }).compile();
    const down = mod.createNestApplication({ logger: false });
    captureWebhookRawBody(down);
    await down.init();
    try {
      const raw = whatsappStatusBody([{ id: 'wamid.x', status: 'delivered', at: new Date(0) }]);
      const res = await request(down.getHttpServer() as Server)
        .post(PATH)
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', signWebhook(raw))
        .send(raw)
        .expect(503);
      expect(res.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    } finally {
      await down.close();
    }
  });
});

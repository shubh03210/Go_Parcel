// Kernel messaging: sends, dispatch record, alpha allow-list, OTP budgets, breaker (Plan P2-02; platform spec
// §14.2–§14.7, §14.11; tests T-MSG-01 (console), T-MSG-02, T-MSG-03, T-MSG-05, T-MSG-06 (rows), T-MSG-13).
// Runs the HTTP app as api_rw on a migrated database, the WhatsApp adapter against the fake-provider server.
import 'reflect-metadata';
import { setTimeout as sleep } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import {
  ConsoleMessagingAdapter,
  GLOBAL_OTP_BUCKET,
  Messaging,
  MessagingAdapter,
} from '../../src/platform/messaging/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import {
  fakeWhatsApp,
  metricsNamed,
  startMessagingApp,
  TEST_WEBHOOK_SECRETS,
} from '../support/messaging-app';
import { type FakeProviders, startFakeProviders } from '../support/whatsapp';

const STAFF = '+919876543210';
const OTHER = '+919812345678';
const CODE = '482916';
const subject = (n: number) => ({
  type: 'idn_otp_challenge' as const,
  id: `0193b0a0-0000-7000-8000-${n.toString(16).padStart(12, '0')}`,
});

interface Row {
  id: string;
  kind: string;
  status: string;
  failure_class: string | null;
  provider_message_id: string | null;
  sent_at: Date | null;
  delivered_at: Date | null;
}

describe('kernel messaging (P2-02)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: FakeProviders;
  let app: INestApplication;
  let consoleApp: INestApplication;
  let messaging: Messaging;
  const clock = new TestClock('2026-12-11T06:00:00.000Z');
  const logs = captureLogs();
  const metricLines: string[] = [];

  const row = async (id: string | null): Promise<Row | undefined> =>
    (await owner.query<Row>(`SELECT * FROM app.plt_message_dispatch WHERE id = $1`, [id])).rows[0];
  const events = async (id: string) =>
    (
      await owner.query<{ event_name: string; payload: Record<string, unknown> }>(
        `SELECT event_name, payload FROM app.plt_outbox WHERE aggregate_id = $1 ORDER BY created_at`,
        [id],
      )
    ).rows;
  const sends = async () => (await fake.calls('whatsapp')).length;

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
    consoleApp = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: new ConsoleMessagingAdapter(false), allowList: [] },
      clock,
      logs,
      metricLines,
    });
    messaging = app.get(Messaging);
  }, 240_000);

  afterAll(async () => {
    await consoleApp.close();
    await app.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await fake.clear();
    metricLines.length = 0;
  });

  it('T-MSG-02: REQUESTED is committed before the provider call, SENT with the wamid after', async () => {
    await fake.queueWhatsApp([
      { status: 200, body: { messages: [{ id: 'wamid.slow_1' }] }, delayMs: 200 },
    ]);
    const pending = messaging.sendAuthCode({
      to: STAFF,
      code: CODE,
      language: 'en',
      subject: subject(1),
    });
    await sleep(100);
    const during = await owner.query<Row>(
      `SELECT * FROM app.plt_message_dispatch WHERE subject_id = $1`,
      [subject(1).id],
    );
    expect(during.rows).toEqual([
      expect.objectContaining({ status: 'REQUESTED', provider_message_id: null, kind: 'AUTH' }),
    ]);
    const result = await pending;
    expect(result).toEqual({
      ok: true,
      messageId: during.rows[0]?.id,
      providerMessageId: 'wamid.slow_1',
    });
    expect(await row(result.messageId)).toMatchObject({
      status: 'SENT',
      provider_message_id: 'wamid.slow_1',
      sent_at: clock.now(),
    });
    expect(metricsNamed(metricLines, 'messaging.sends')).toEqual([
      expect.objectContaining({ adapter: 'whatsapp-cloud', kind: 'AUTH', outcome: 'SENT' }),
    ]);
  });

  it('T-MSG-02: a provider timeout leaves FAILED / PROVIDER; the row holds no number, code or parameters', async () => {
    await fake.queueWhatsApp([{ status: 200, body: {}, delayMs: 1_000 }]);
    const result = await messaging.sendAuthCode({
      to: STAFF,
      code: CODE,
      language: 'hi',
      subject: subject(2),
    });
    expect(result).toMatchObject({ ok: false, failure: 'PROVIDER' });
    expect(await row(result.messageId)).toMatchObject({
      status: 'FAILED',
      failure_class: 'PROVIDER',
    });
    await messaging.sendTemplate({
      to: STAFF,
      template: 'parcel_update',
      language: 'en',
      bodyParams: ['PARAM-ONE'],
      urlButtonParam: 'r/PARAM-TWO',
      subject: { type: 'ntf_notification', id: subject(3).id },
    });
    const all = await owner.query<{ r: string }>(
      `SELECT row_to_json(d)::text AS r FROM app.plt_message_dispatch d`,
    );
    const stored = all.rows.map((r) => r.r).join('\n');
    for (const secret of ['9876543210', CODE, 'PARAM-ONE', 'PARAM-TWO']) {
      expect(stored).not.toContain(secret);
    }
    const columns = await owner.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'app' AND table_name = 'plt_message_dispatch'`,
    );
    const names = columns.rows.map((c) => c.column_name);
    expect(names).toContain('template');
    for (const name of names) expect(name).not.toMatch(/phone|^to$|^code$|param|body|hmac/);
  });

  it('T-MSG-03: alpha sends to a listed number; an unlisted one is SUPPRESSED and never reaches the provider', async () => {
    const listed = await messaging.sendAuthCode({
      to: STAFF,
      code: CODE,
      language: 'en',
      subject: subject(10),
    });
    expect(listed.ok).toBe(true);
    expect(await sends()).toBe(1);

    const otp = await messaging.sendAuthCode({
      to: OTHER,
      code: CODE,
      language: 'en',
      subject: subject(11),
    });
    const notification = await messaging.sendTemplate({
      to: OTHER,
      template: 'parcel_update',
      language: 'en',
      bodyParams: [],
      subject: { type: 'ntf_notification', id: subject(12).id },
    });
    for (const result of [otp, notification]) {
      expect(result).toMatchObject({ ok: false, failure: 'SUPPRESSED_ALPHA' });
      expect(await row(result.messageId)).toMatchObject({
        status: 'SUPPRESSED',
        failure_class: null,
      });
    }
    expect(await sends()).toBe(1);
    expect(metricsNamed(metricLines, 'messaging.sends').map((m) => m['outcome'])).toEqual([
      'SENT',
      'SUPPRESSED',
      'SUPPRESSED',
    ]);
  });

  it('T-MSG-01: console delivers to anyone, keeps the code in sent(), marks the row DELIVERED and emits the event', async () => {
    const adapter = consoleApp.get<MessagingAdapter, ConsoleMessagingAdapter>(MessagingAdapter);
    const result = await consoleApp.get(Messaging).sendAuthCode({
      to: OTHER,
      code: CODE,
      language: 'en',
      subject: subject(20),
    });
    expect(result).toMatchObject({
      ok: true,
      providerMessageId: expect.stringMatching(/^console:/) as unknown,
    });
    expect(adapter.sent().at(-1)).toMatchObject({ to: OTHER, code: CODE, kind: 'AUTH' });
    const stored = await row(result.messageId);
    expect(stored).toMatchObject({ status: 'DELIVERED', kind: 'AUTH' });
    expect(stored?.sent_at).not.toBeNull();
    expect(stored?.delivered_at).not.toBeNull();
    expect(await events(result.messageId ?? '')).toEqual([
      {
        event_name: 'platform.message.delivery_reported',
        payload: {
          messageId: result.messageId,
          providerMessageId: result.ok ? result.providerMessageId : null,
          subjectType: 'idn_otp_challenge',
          subjectId: subject(20).id,
          status: 'DELIVERED',
          failureClass: null,
        },
      },
    ]);
    expect(await sends()).toBe(0);
  });

  it('programming errors throw: invalid input, or a call inside a transaction', async () => {
    await expect(
      messaging.sendAuthCode({
        to: '9876543210',
        code: CODE,
        language: 'en',
        subject: subject(30),
      }),
    ).rejects.toThrow(/E\.164/);
    await expect(
      messaging.sendAuthCode({ to: STAFF, code: 'abc', language: 'en', subject: subject(30) }),
    ).rejects.toThrow(/digits/);
    const { Db } = await import('../../src/platform/db/index.js');
    await expect(
      app
        .get(Db)
        .tx(() =>
          messaging.sendAuthCode({ to: STAFF, code: CODE, language: 'en', subject: subject(30) }),
        ),
    ).rejects.toThrow(/inside a transaction/);
  });

  describe('OTP budgets (§14.6)', () => {
    const crypto = () => app.get(Crypto);
    // Numbers of one test share a prefix that no other test uses.
    const number = (prefix: string, i: number) => `+91${prefix}${String(i).padStart(5, '0')}`;

    it('T-MSG-05: the per-number budget follows CFG-OTP-RATE-LIMIT (5 per 60 min)', async () => {
      for (let i = 0; i < 5; i++) {
        expect(await messaging.otpBudget.take({ phone: number('90001', 1) })).toEqual({ ok: true });
      }
      expect(await messaging.otpBudget.take({ phone: number('90001', 1) })).toEqual({
        ok: false,
        scope: 'phone',
        retryAfterSeconds: 720,
      });
      clock.advance(720_000);
      expect(await messaging.otpBudget.take({ phone: number('90001', 1) })).toEqual({ ok: true });
      expect(metricsNamed(metricLines, 'messaging.otp_budget_refusals')).toEqual([
        expect.objectContaining({ scope: 'phone' }),
      ]);
    });

    it('T-MSG-05: IP (60/h), device (10/h) and prefix (200/day) budgets refuse at their size', async () => {
      const ipHmac = crypto().blindIndex('RATE_LIMIT', '203.0.113.7');
      for (let i = 0; i < 60; i++) {
        const r = await messaging.otpBudget.take({
          phone: number(`9010${String(i % 10)}`, i),
          ipHmac,
        });
        expect(r.ok).toBe(true);
      }
      expect(await messaging.otpBudget.take({ phone: number('90200', 1), ipHmac })).toMatchObject({
        ok: false,
        scope: 'ip',
      });

      const deviceHash = crypto().blindIndex('RATE_LIMIT', 'device-1');
      for (let i = 0; i < 10; i++) {
        expect((await messaging.otpBudget.take({ phone: number('90300', i), deviceHash })).ok).toBe(
          true,
        );
      }
      expect(
        await messaging.otpBudget.take({ phone: number('90300', 99), deviceHash }),
      ).toMatchObject({ ok: false, scope: 'device' });

      for (let i = 0; i < 200; i++) {
        expect((await messaging.otpBudget.take({ phone: number('90400', i) })).ok).toBe(true);
      }
      expect(await messaging.otpBudget.take({ phone: number('90400', 999) })).toMatchObject({
        ok: false,
        scope: 'prefix',
      });
    });

    it('T-MSG-05: 50 parallel takes on a 10-token budget → exactly 10 pass', async () => {
      const deviceHash = crypto().blindIndex('RATE_LIMIT', 'device-parallel');
      const results = await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          messaging.otpBudget.take({ phone: number('90500', i), deviceHash }),
        ),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(10);
      expect(results.filter((r) => !r.ok && r.scope === 'device')).toHaveLength(40);
    });

    it('T-MSG-05: the global budget refuses inside sendAuthCode with BUDGET_EXHAUSTED and alerts once per 15 min', async () => {
      await owner.query(
        `INSERT INTO app.plt_rate_limit_bucket (bucket_key, tokens, refilled_at) VALUES ($1, 0, $2)
         ON CONFLICT (bucket_key) DO UPDATE SET tokens = 0, refilled_at = $2`,
        [GLOBAL_OTP_BUCKET, clock.now()],
      );
      const mark = logs.lines().length;
      for (let i = 0; i < 2; i++) {
        expect(
          await messaging.sendAuthCode({
            to: STAFF,
            code: CODE,
            language: 'en',
            subject: subject(40),
          }),
        ).toEqual({ ok: false, messageId: null, failure: 'BUDGET_EXHAUSTED' });
      }
      expect(await sends()).toBe(0);
      const alerts = logs
        .lines()
        .slice(mark)
        .filter((l) => l['alert'] === 'messaging.otp-budget-tripped');
      expect(alerts).toHaveLength(1);
      // Notifications have no OTP budget.
      const note = await messaging.sendTemplate({
        to: STAFF,
        template: 'parcel_update',
        language: 'en',
        bodyParams: [],
        subject: { type: 'ntf_notification', id: subject(41).id },
      });
      expect(note.ok).toBe(true);
      expect(
        metricsNamed(metricLines, 'messaging.otp_budget_refusals').map((m) => m['scope']),
      ).toEqual(['global', 'global']);
      await owner.query(`DELETE FROM app.plt_rate_limit_bucket WHERE bucket_key = $1`, [
        GLOBAL_OTP_BUCKET,
      ]);
    });
  });

  it('T-MSG-06: 5 PROVIDER failures open the breaker: FAILED / CIRCUIT_OPEN rows, no provider call for 30 s', async () => {
    // RECIPIENT failures never open it.
    await fake.queueWhatsApp(
      Array.from({ length: 6 }, () => ({ status: 400, body: { error: { code: 131026 } } })),
    );
    for (let i = 0; i < 6; i++) {
      const r = await messaging.sendAuthCode({
        to: STAFF,
        code: CODE,
        language: 'en',
        subject: subject(50),
      });
      expect(r).toMatchObject({ ok: false, failure: 'RECIPIENT' });
    }
    await fake.queueWhatsApp(
      Array.from({ length: 5 }, () => ({ status: 503, body: { error: { code: 131000 } } })),
    );
    for (let i = 0; i < 5; i++) {
      const r = await messaging.sendAuthCode({
        to: STAFF,
        code: CODE,
        language: 'en',
        subject: subject(51),
      });
      expect(r).toMatchObject({ ok: false, failure: 'PROVIDER' });
    }
    expect(await sends()).toBe(11);
    const open = await messaging.sendAuthCode({
      to: STAFF,
      code: CODE,
      language: 'en',
      subject: subject(52),
    });
    expect(open).toMatchObject({ ok: false, failure: 'CIRCUIT_OPEN' });
    expect(await row(open.messageId)).toMatchObject({
      status: 'FAILED',
      failure_class: 'CIRCUIT_OPEN',
    });
    expect(await sends()).toBe(11);
    messaging.emitCircuitGauge();
    expect(metricsNamed(metricLines, 'messaging.circuit_open').at(-1)).toMatchObject({
      'messaging.circuit_open': 1,
      adapter: 'whatsapp-cloud',
    });

    clock.advance(30_000);
    const probe = await messaging.sendAuthCode({
      to: STAFF,
      code: CODE,
      language: 'en',
      subject: subject(53),
    });
    expect(probe.ok).toBe(true);
    expect(await sends()).toBe(12);
    const after = await messaging.sendAuthCode({
      to: STAFF,
      code: CODE,
      language: 'en',
      subject: subject(54),
    });
    expect(after.ok).toBe(true);
  });

  it('a CONFIGURATION failure alerts at once', async () => {
    const mark = logs.lines().length;
    await fake.queueWhatsApp([{ status: 401, body: { error: { code: 190 } } }]);
    const r = await messaging.sendAuthCode({
      to: STAFF,
      code: CODE,
      language: 'en',
      subject: subject(60),
    });
    expect(r).toMatchObject({ ok: false, failure: 'CONFIGURATION' });
    expect(await row(r.messageId)).toMatchObject({
      status: 'FAILED',
      failure_class: 'CONFIGURATION',
    });
    expect(
      logs
        .lines()
        .slice(mark)
        .filter((l) => l['alert'] === 'messaging.configuration'),
    ).toHaveLength(1);
    expect(metricsNamed(metricLines, 'messaging.provider_errors')).toEqual([
      expect.objectContaining({ adapter: 'whatsapp-cloud', failureClass: 'CONFIGURATION' }),
    ]);
  });

  it('T-MSG-13: no log line or metric holds the number, its last 10 digits or the code', () => {
    const text = logs.text() + metricLines.join('\n');
    expect(logs.lines().length).toBeGreaterThan(0);
    for (const secret of [STAFF, OTHER, '9876543210', '9812345678', CODE]) {
      expect(text).not.toContain(secret);
    }
  });
});

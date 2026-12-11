// Messaging adapters, breaker and Stage A guard (Plan P2-02; platform spec §14.3, §14.5, §14.7; tests
// T-MSG-01, T-MSG-04, T-MSG-06, T-MSG-13 adapter half). Unit: no database; the WhatsApp adapter talks to the
// fake-provider server in-process.
import 'reflect-metadata';
import { Global, Logger, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AUTH_TEMPLATE_NAMES,
  LOCAL_TEST_WHATSAPP_API_KEY,
  LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID,
} from '@goparcel/contracts';
import { ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { CryptoModule } from '../../src/platform/crypto/index.js';
import { DbModule } from '../../src/platform/db/index.js';
import { createLogger, PinoNestLogger } from '../../src/platform/logging/index.js';
import {
  CircuitBreaker,
  classifyGraphError,
  ConsoleMessagingAdapter,
  GRAPH_API_VERSION,
  type MessagingAdapter,
  MessagingModule,
  WhatsAppCloudMessagingAdapter,
} from '../../src/platform/messaging/index.js';
import { MetricsModule } from '../../src/platform/metrics/index.js';
import { OutboxModule } from '../../src/platform/outbox/index.js';
import { RateLimitModule } from '../../src/platform/rate-limit/index.js';
import { LiveCredentialsInAlphaError, StageModule } from '../../src/platform/stage/index.js';
import { MessagingIncidents } from '../../src/platform/switches/index.js';
import { captureLogs } from '../support/capture-logs';
import { TEST_CRYPTO_KEYS } from '../support/fake-crypto';
import { type FakeProviders, startFakeProviders } from '../support/whatsapp';

const TO = '+919876543210';
const CODE = '482916';

describe('messaging adapters (P2-02)', () => {
  let fake: FakeProviders;
  let wa: WhatsAppCloudMessagingAdapter;
  const logs = captureLogs();

  beforeAll(async () => {
    fake = await startFakeProviders();
    wa = new WhatsAppCloudMessagingAdapter({
      graphUrl: fake.whatsappUrl,
      apiKey: LOCAL_TEST_WHATSAPP_API_KEY,
      phoneNumberId: LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID,
      authTimeoutMs: 300,
      templateTimeoutMs: 300,
    });
    Logger.overrideLogger(
      new PinoNestLogger(createLogger({ service: 'api', destination: logs.stream })),
    );
  });

  afterAll(async () => {
    Logger.overrideLogger(false);
    await fake.stop();
  });

  beforeEach(async () => {
    await fake.clear();
    logs.clear();
  });

  it('T-MSG-01: whatsapp-cloud sends the authentication template (en and hi) and returns the wamid', async () => {
    for (const language of ['en', 'hi'] as const) {
      const result = await wa.deliverAuthCode(TO, CODE, language);
      expect(result).toMatchObject({ accepted: true });
      expect(result.accepted && result.providerMessageId).toMatch(/^wamid\.fake_/);
    }
    const calls = await fake.calls('whatsapp');
    expect(calls).toHaveLength(2);
    for (const [i, language] of (['en', 'hi'] as const).entries()) {
      expect(calls[i]).toMatchObject({
        method: 'POST',
        path: `/${GRAPH_API_VERSION}/${LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID}/messages`,
        authorization: `Bearer ${LOCAL_TEST_WHATSAPP_API_KEY}`,
        body: {
          messaging_product: 'whatsapp',
          to: '919876543210',
          type: 'template',
          template: {
            name: AUTH_TEMPLATE_NAMES[language],
            language: { code: language },
            components: [
              { type: 'body', parameters: [{ type: 'text', text: CODE }] },
              {
                type: 'button',
                sub_type: 'url',
                index: '0',
                parameters: [{ type: 'text', text: CODE }],
              },
            ],
          },
        },
      });
    }
  });

  it('T-MSG-01: other templates carry the body parameters in order and the optional URL button', async () => {
    await wa.deliverTemplate(
      TO,
      { template: 'parcel_update', bodyParams: ['A', 'B'], urlButtonParam: 'r/abc' },
      'hi',
    );
    const [call] = await fake.calls('whatsapp');
    expect(call?.body).toMatchObject({
      template: {
        name: 'parcel_update',
        language: { code: 'hi' },
        components: [
          { type: 'body', parameters: [{ text: 'A' }, { text: 'B' }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ text: 'r/abc' }] },
        ],
      },
    });
  });

  it('T-MSG-01: recorded Graph errors map to RECIPIENT / PROVIDER / CONFIGURATION', async () => {
    // Recorded Graph error bodies (Meta "WhatsApp Cloud API error codes").
    const recorded = [
      [
        400,
        {
          error: {
            message: 'Recipient phone number not in allowed list',
            code: 131030,
            type: 'OAuthException',
          },
        },
        'RECIPIENT',
      ],
      [400, { error: { message: 'Message undeliverable', code: 131026 } }, 'RECIPIENT'],
      [429, { error: { message: 'Rate limit hit', code: 130429 } }, 'PROVIDER'],
      [500, { error: { message: 'Something went wrong', code: 131000 } }, 'PROVIDER'],
      [503, { error: { message: 'Service unavailable', code: 2 } }, 'PROVIDER'],
      [502, 'Bad Gateway', 'PROVIDER'],
      [
        401,
        { error: { message: 'Error validating access token', code: 190, error_subcode: 463 } },
        'CONFIGURATION',
      ],
      [403, { error: { message: 'Permission denied', code: 200 } }, 'CONFIGURATION'],
      [
        404,
        { error: { message: 'Template name does not exist in the translation', code: 132001 } },
        'CONFIGURATION',
      ],
      [
        400,
        { error: { message: 'Number of parameters does not match', code: 132000 } },
        'CONFIGURATION',
      ],
      [400, { error: { message: 'Unknown', code: 999999 } }, 'CONFIGURATION'],
    ] as const;
    await fake.queueWhatsApp(recorded.map(([status, body]) => ({ status, body })));
    for (const [, body, failure] of recorded) {
      const result = await wa.deliverAuthCode(TO, CODE, 'en');
      const code = typeof body === 'string' ? undefined : body.error.code;
      expect(result).toEqual(
        code === undefined
          ? { accepted: false, failure }
          : { accepted: false, failure, providerErrorCode: code },
      );
    }
    // Without an HTTP status (delivery webhook): unknown codes count as PROVIDER.
    expect(classifyGraphError(undefined, 131026)).toBe('RECIPIENT');
    expect(classifyGraphError(undefined, 999999)).toBe('PROVIDER');
    expect(classifyGraphError(undefined, undefined)).toBe('PROVIDER');
  });

  it('T-MSG-01: a timeout or a 200 without a message id is PROVIDER', async () => {
    await fake.queueWhatsApp([
      { status: 200, body: {}, delayMs: 1_000 },
      { status: 200, body: { messages: [] } },
    ]);
    expect(await wa.deliverAuthCode(TO, CODE, 'en')).toEqual({
      accepted: false,
      failure: 'PROVIDER',
    });
    expect(await wa.deliverAuthCode(TO, CODE, 'en')).toEqual({
      accepted: false,
      failure: 'PROVIDER',
    });
  });

  it('T-MSG-13: the adapter never logs the number, its last 10 digits or the code', async () => {
    await fake.queueWhatsApp([{ status: 400, body: { error: { code: 131026 } } }]);
    await wa.deliverAuthCode(TO, CODE, 'en');
    await wa.deliverAuthCode(TO, CODE, 'en');
    const text = logs.text();
    expect(text).toContain('send refused');
    for (const secret of [TO, '9876543210', CODE]) expect(text).not.toContain(secret);
  });

  it('T-MSG-01: console keeps the last 100 messages and prints one stdout line only when asked (local)', async () => {
    const printed: string[] = [];
    const local = new ConsoleMessagingAdapter(true, (line) => printed.push(line));
    const ci = new ConsoleMessagingAdapter(false, (line) => printed.push(line));
    const result = await local.deliverAuthCode(TO, CODE, 'en');
    expect(result).toMatchObject({ accepted: true, deliveredAtOnce: true });
    expect(printed).toEqual([`[console-messaging] ****3210 AUTH code ${CODE}`]);
    for (let i = 0; i < 105; i++) {
      await ci.deliverTemplate(TO, { template: 't', bodyParams: [String(i)] }, 'en');
    }
    expect(printed).toHaveLength(1);
    expect(ci.sent()).toHaveLength(100);
    expect(ci.sent()[0]?.bodyParams).toEqual(['5']);
    expect(local.sent()[0]).toMatchObject({ to: TO, kind: 'AUTH', code: CODE });
    expect(local.reachesPeople).toBe(false);
  });
});

describe('circuit breaker (P2-02)', () => {
  it('T-MSG-06: 5 failures open it for 30 s; HALF_OPEN lets one probe through; success closes', () => {
    const clock = new TestClock('2026-12-11T06:00:00.000Z');
    const breaker = new CircuitBreaker(clock, { failuresToOpen: 5, openMs: 30_000 });
    for (let i = 0; i < 4; i++) {
      expect(breaker.tryAcquire()).toBe(true);
      breaker.record('failure');
    }
    expect(breaker.state()).toBe('CLOSED');
    expect(breaker.tryAcquire()).toBe(true);
    breaker.record('failure');
    expect(breaker.state()).toBe('OPEN');
    expect(breaker.tryAcquire()).toBe(false);
    clock.advance(29_999);
    expect(breaker.tryAcquire()).toBe(false);
    clock.advance(1);
    expect(breaker.state()).toBe('HALF_OPEN');
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false); // one probe at a time
    breaker.record('failure'); // failed probe → OPEN again
    expect(breaker.state()).toBe('OPEN');
    clock.advance(30_000);
    expect(breaker.tryAcquire()).toBe(true);
    breaker.record('success');
    expect(breaker.state()).toBe('CLOSED');
  });

  it('T-MSG-06: RECIPIENT failures neither count nor reset; a success resets the count', () => {
    const clock = new TestClock('2026-12-11T06:00:00.000Z');
    const breaker = new CircuitBreaker(clock, { failuresToOpen: 5, openMs: 30_000 });
    for (let i = 0; i < 20; i++) breaker.record('neutral');
    expect(breaker.state()).toBe('CLOSED');
    for (let i = 0; i < 4; i++) breaker.record('failure');
    breaker.record('neutral');
    breaker.record('failure');
    expect(breaker.state()).toBe('OPEN');
    clock.advance(30_000);
    breaker.tryAcquire();
    breaker.record('success');
    for (let i = 0; i < 4; i++) breaker.record('failure');
    breaker.record('success');
    for (let i = 0; i < 4; i++) breaker.record('failure');
    expect(breaker.state()).toBe('CLOSED');
  });
});

describe('Stage A live-credential guard for messaging (P2-02)', () => {
  @Global()
  @Module({
    providers: [
      { provide: Config, useValue: { get: () => Promise.resolve({ max: 5, windowMinutes: 60 }) } },
      // The health job is not run here; the real one reads the database.
      { provide: MessagingIncidents, useValue: {} },
    ],
    exports: [Config, MessagingIncidents],
  })
  class FakeConfigModule {}

  const start = async (adapter: MessagingAdapter, allowList: string[]) => {
    const mod = await Test.createTestingModule({
      imports: [
        FakeConfigModule,
        ClockModule,
        MetricsModule,
        // Never connected: nothing is sent during start.
        DbModule.forRoot({ url: 'postgresql://unused:unused@127.0.0.1:1/unused', poolMax: 1 }),
        OutboxModule,
        CryptoModule.forRoot(TEST_CRYPTO_KEYS),
        RateLimitModule,
        StageModule.forRoot({ stage: 'alpha', env: {} }),
        MessagingModule.forRoot({ adapter, allowList }),
      ],
    }).compile();
    mod.useLogger(false);
    try {
      await mod.init();
    } finally {
      await mod.close();
    }
  };
  const whatsapp = () =>
    new WhatsAppCloudMessagingAdapter({
      graphUrl: 'https://graph.facebook.com',
      apiKey: 'unused-token-unused-token',
      phoneNumberId: '1',
    });

  it('T-MSG-04: alpha + whatsapp-cloud + empty allow-list → refused, naming messaging.whatsapp-cloud', async () => {
    const refusal = start(whatsapp(), []);
    await expect(refusal).rejects.toBeInstanceOf(LiveCredentialsInAlphaError);
    await expect(refusal).rejects.toMatchObject({ adapters: ['messaging.whatsapp-cloud'] });
  });

  it('T-MSG-04: with an allow-list it starts; console never counts as live', async () => {
    await expect(start(whatsapp(), ['+919876543210'])).resolves.toBeUndefined();
    await expect(start(new ConsoleMessagingAdapter(false), [])).resolves.toBeUndefined();
  });
});

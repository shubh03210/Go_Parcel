// Kernel logging, Sentry scrubbing and EMF metrics (Plan P1-16; platform spec §9.1–§9.3; test T-LOG-01).
// Unit: no database.
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import type { Actor } from '@goparcel/contracts';
import { TestClock } from '../../src/platform/clock/index.js';
import {
  createLogger,
  isRedactedKey,
  PinoNestLogger,
  redact,
  REDACTED,
  scrubEvent,
  sentryInitOptions,
  setPseudonymizer,
} from '../../src/platform/logging/index.js';
import { Metrics } from '../../src/platform/metrics/index.js';
import { RequestContext } from '../../src/platform/request/index.js';
import { captureLogs as captureLines } from '../support/capture-logs';

/** Every field on the spec's redaction list, with a value that must never appear in the output. */
const SECRETS = {
  phone: 'S1-9876543210',
  recipientPhone: 'S2-9123456780',
  pnr: 'S3-PNR4512',
  seat: 'S4-SEAT23',
  coach: 'S5-COACHB2',
  token: 'S6-TOKEN',
  code: 'S7-482913',
  otp: 'S8-1234',
  documentNumber: 'S9-DOC',
  pan: 'S10-ABCDE1234F',
  recipientName: 'S11-Asha',
  email: 'S12-asha@example.com',
  refreshToken: 'S13-RT',
  // WhatsApp fields holding the number (platform spec §14.11, T-MSG-13)
  wa_id: 'S18-919876543210',
  recipient_id: 'S19-919123456780',
} as const;
const RECIPIENT_TOKEN = 'S14-recipienttoken';
const HEADERS = { authorization: 'Bearer S15-JWT', cookie: 'sid=S16', 'set-cookie': 'sid=S17' };

const USER: Actor = { type: 'USER', id: '0193b0a0-0000-7000-8000-000000000001' };

describe('logging (P1-16)', () => {
  afterEach(() => {
    setPseudonymizer(undefined);
  });

  it('T-LOG-01: no listed field, header or recipient token reaches the output, at any depth', () => {
    const out = captureLines();
    const log = createLogger({ service: 'api', destination: out.stream });
    log.info(
      {
        ...SECRETS,
        nested: { deeper: [{ ...SECRETS }] },
        req: { headers: HEADERS, url: `/api/v1/recipient/${RECIPIENT_TOKEN}?x=1` },
        res: { headers: { 'set-cookie': HEADERS['set-cookie'] } },
      },
      `opened /recipient/${RECIPIENT_TOKEN}`,
    );
    log.warn(`link https://goparcel.in/recipient/${RECIPIENT_TOKEN}/track`);
    log.error({ err: new Error(`failed for /recipient/${RECIPIENT_TOKEN}`) }, 'boom');

    const text = out.text();
    for (const value of [...Object.values(SECRETS), RECIPIENT_TOKEN, ...Object.values(HEADERS)]) {
      expect(text, value).not.toContain(value);
    }
    expect(text).toContain('/recipient/[redacted]');
    const [first] = out.lines();
    expect(first).toMatchObject({ level: 'info', service: 'api', phone: REDACTED, pnr: REDACTED });
    expect(first?.['msg']).toBe('opened /recipient/[redacted]');
  });

  it('keeps ordinary fields and marks cycles', () => {
    const cyclic: Record<string, unknown> = { route: '/t', status: 200 };
    cyclic['self'] = cyclic;
    expect(redact(cyclic)).toEqual({ route: '/t', status: 200, self: '[circular]' });
    expect(isRedactedKey('reasonCode')).toBe(false);
    expect(isRedactedKey('accessToken')).toBe(true);
    expect(isRedactedKey('senderPhoneLast4')).toBe(true);
  });

  it('adds requestId, actorType and a pseudonym (never the raw actor id) inside a request', () => {
    const out = captureLines();
    const log = createLogger({ service: 'worker', destination: out.stream });
    setPseudonymizer((id) => `p-${id.slice(-4)}`);
    RequestContext.run({ requestId: 'req-1', actor: USER }, () => {
      log.info('inside');
      log.info({ requestId: 'explicit' }, 'explicit wins');
    });
    log.info('outside');
    const [inside, explicit, outside] = out.lines();
    expect(inside).toMatchObject({ requestId: 'req-1', actorType: 'USER', actor: 'p-0001' });
    expect(explicit?.['requestId']).toBe('explicit');
    expect(out.text().match(/"requestId"/g)).toHaveLength(2);
    expect(outside).not.toHaveProperty('requestId');
    expect(out.text()).not.toContain(USER.id);
  });

  it('without the pseudonym key the actor stays anonymous', () => {
    const out = captureLines();
    const log = createLogger({ service: 'api', destination: out.stream });
    RequestContext.run({ requestId: 'r', actor: USER }, () => {
      log.info('x');
    });
    expect(out.lines()[0]).toMatchObject({ actorType: 'USER' });
    expect(out.lines()[0]).not.toHaveProperty('actor');
    expect(out.text()).not.toContain(USER.id);
  });

  it("serves as Nest's logger: context, structured lines and errors", () => {
    const out = captureLines();
    const nest = new PinoNestLogger(createLogger({ service: 'api', destination: out.stream }));
    Logger.overrideLogger(nest);
    try {
      new Logger('Config').log('pool 8');
      new Logger('Http').log({ msg: 'request', route: '/t', status: 200 });
      new Logger('Startup').error('refused', 'Error: refused\n    at x', 'Startup');
      nest.error(new Error('as error'), 'Boot');
      new Logger('Check').error({ msg: 'orphans found', check: 'x.y', count: 2 });
    } finally {
      Logger.overrideLogger(false);
    }
    const [a, b, c, d, e] = out.lines();
    expect(a).toMatchObject({ level: 'info', context: 'Config', msg: 'pool 8' });
    expect(b).toMatchObject({ context: 'Http', msg: 'request', route: '/t', status: 200 });
    expect(c).toMatchObject({ level: 'error', context: 'Startup', msg: 'refused' });
    expect(d).toMatchObject({ level: 'error', context: 'Boot', msg: 'as error' });
    expect(e).toMatchObject({ level: 'error', context: 'Check', msg: 'orphans found', count: 2 });
  });
});

describe('Sentry scrubbing (P1-16)', () => {
  it('drops bodies, cookies, query strings and user; redacts headers, URLs, extras and breadcrumbs', () => {
    const event = scrubEvent({
      type: undefined,
      message: `failed /recipient/${RECIPIENT_TOKEN}`,
      user: { id: USER.id },
      request: {
        url: `https://api.goparcel.in/recipient/${RECIPIENT_TOKEN}`,
        data: { ...SECRETS },
        cookies: { sid: 'S16' },
        query_string: 'otp=S8-1234',
        headers: { ...HEADERS, 'x-request-id': 'r-1' },
      },
      extra: { ...SECRETS },
      exception: { values: [{ type: 'Error', value: `bad /recipient/${RECIPIENT_TOKEN}` }] },
      breadcrumbs: [{ message: 'b', data: { phone: SECRETS.phone } }],
    });
    const text = JSON.stringify(event);
    for (const value of [
      ...Object.values(SECRETS),
      RECIPIENT_TOKEN,
      ...Object.values(HEADERS),
      USER.id,
    ]) {
      expect(text, value).not.toContain(value);
    }
    expect(event.request).toMatchObject({ headers: { 'x-request-id': 'r-1' } });
    expect(event.request).not.toHaveProperty('data');
  });

  it('names the service, never the host, and sets the release only when known (P1-19)', () => {
    const dsn = 'https://k@o1.ingest.sentry.io/2';
    const api = sentryInitOptions({ dsn, environment: 'dev', release: 'abc1234', service: 'api' });
    expect(api.serverName).toBe('api');
    expect(api.release).toBe('abc1234');
    expect(api.environment).toBe('dev');
    expect(api.tracesSampleRate).toBe(0);
    const worker = sentryInitOptions({
      dsn,
      environment: 'dev',
      release: undefined,
      service: 'worker',
    });
    expect(worker.serverName).toBe('worker');
    expect(worker).not.toHaveProperty('release');
  });
});

describe('EMF metrics (P1-16)', () => {
  it('writes one CloudWatch EMF line per value in the GoParcel namespace', () => {
    const lines: string[] = [];
    const metrics = new Metrics(new TestClock('2026-12-10T06:00:00.000Z'), (l) => lines.push(l));
    metrics.emit('http.latency_ms', 12, 'Milliseconds', { route: '/t', statusClass: '2xx' });
    metrics.emit('outbox.lag_seconds', Number.NaN, 'Seconds');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      _aws: {
        Timestamp: Date.parse('2026-12-10T06:00:00.000Z'),
        CloudWatchMetrics: [
          {
            Namespace: 'GoParcel',
            Dimensions: [['route', 'statusClass']],
            Metrics: [{ Name: 'http.latency_ms', Unit: 'Milliseconds' }],
          },
        ],
      },
      route: '/t',
      statusClass: '2xx',
      'http.latency_ms': 12,
    });
  });
});

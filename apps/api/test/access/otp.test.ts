// OTP request and verify (Plan P2-03; access spec §4, §17: T-OTP-01 … T-OTP-09, and the contracts
// `access.otp.issue` / `access.otp.consume` of §14). Runs the HTTP app as api_rw on a migrated database with a
// fake messaging adapter (access spec §16) and a test clock.
//
// The verify route `POST /auth/otp/verify` answers with a session, which is built in P2-04, so T-OTP-02 and
// T-OTP-07 … T-OTP-09 drive the verify core (`OtpVerifier`) directly; "one session" in T-OTP-07 is "one consume"
// here, and P2-04 repeats them through HTTP.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { INestApplication } from '@nestjs/common';
import { OTP_REQUEST_MIN_MS } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { AccessOtp } from '../../src/modules/access/contracts/index.js';
import {
  OtpVerifier,
  USER_VERIFY_PURPOSES,
} from '../../src/modules/access/application/otp-verifier.js';
import { RecordOtpDelivery } from '../../src/modules/access/application/record-otp-delivery.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db, defineSql } from '../../src/platform/db/index.js';
import { DomainError, StoredResponse } from '../../src/platform/errors/index.js';
import { Idempotency } from '../../src/platform/idempotency/index.js';
import { DeliveryReports } from '../../src/platform/messaging/index.js';
import { eventSubscriptions } from '../../src/platform/outbox/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { metricsNamed, startMessagingApp } from '../support/messaging-app';

const TTL_MS = 5 * 60_000; // CFG-OTP-TTL (config.yaml)
const COOLDOWN_S = 30; // CFG-OTP-RESEND-COOLDOWN
const MAX_ATTEMPTS = 5; // CFG-OTP-MAX-ATTEMPTS
const RATE_MAX = 5; // CFG-OTP-RATE-LIMIT.max

interface ChallengeRow {
  id: string;
  purpose: string;
  code_hmac: Buffer;
  expires_at: Date;
  attempts: number;
  max_attempts: number;
  consumed_at: Date | null;
  locked_at: Date | null;
  superseded_at: Date | null;
  delivery_failed_at: Date | null;
  ip_hmac: Buffer | null;
  device_hash: Buffer | null;
  user_id: string | null;
  context_ref: string | null;
  version: number;
}

const touchContext = defineSql<[string, string]>(
  `UPDATE app.idn_otp_challenge SET context_ref = $2 WHERE id = $1::uuid`,
);

describe('access OTP (P2-03)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let crypto: Crypto;
  let db: Db;
  let verifier: OtpVerifier;
  let accessOtp: AccessOtp;
  const adapter = new FakeMessagingAdapter();
  const clock = new TestClock('2026-12-12T06:00:00.000Z');
  const logs = captureLogs();
  const metricLines: string[] = [];

  let seq = 0;
  /** A fresh Indian mobile number per call. */
  const newPhone = (): string => `+9197${String(++seq).padStart(8, '0')}`;

  const requestOtp = (phone: string, cookie?: string) => {
    const req = request(server).post('/api/v1/auth/otp');
    if (cookie !== undefined) req.set('Cookie', cookie);
    return req.send({ phone, purpose: 'LOGIN', language: 'en' });
  };

  const challenges = async (phone: string): Promise<ChallengeRow[]> =>
    (
      await owner.query<ChallengeRow>(
        `SELECT * FROM app.idn_otp_challenge WHERE phone_hmac = $1 ORDER BY created_at, id`,
        [crypto.blindIndex('PHONE', phone)],
      )
    ).rows;
  const challenge = async (id: string): Promise<ChallengeRow> => {
    const row = (
      await owner.query<ChallengeRow>(`SELECT * FROM app.idn_otp_challenge WHERE id = $1`, [id])
    ).rows[0];
    if (row === undefined) throw new Error(`no challenge ${id}`);
    return row;
  };
  const openOf = (rows: readonly ChallengeRow[]) =>
    rows.filter((r) => r.consumed_at === null && r.locked_at === null && r.superseded_at === null);

  /** An ACTIVE account with a profile (P2-04 creates these at sign-up). */
  const addUser = async (phone: string, language: 'en' | 'hi' = 'en'): Promise<string> => {
    const id = randomUUID();
    const now = clock.now();
    await owner.query(
      `INSERT INTO app.idn_user (id, updated_at, phone_enc, phone_hmac, phone_last4, status)
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE')`,
      [
        id,
        now,
        await crypto.encrypt(Buffer.from(phone, 'utf8'), `idn_user.phone_enc:${id}`),
        crypto.blindIndex('PHONE', phone),
        phone.slice(-4),
      ],
    );
    await owner.query(
      `INSERT INTO app.usr_profile (user_id, updated_at, language) VALUES ($1, $2, $3)`,
      [id, now, language],
    );
    return id;
  };

  /** The verify core inside the kernel savepoint, as the exempt verify routes run it (§4.2). */
  const verify = (challengeId: string, code: string) =>
    verifier.verifyExempt(() =>
      verifier.consume({ challengeId, code, purposes: USER_VERIFY_PURPOSES }),
    );
  const wrong = (code: string): string => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  const withoutRequestId = (body: Record<string, unknown>) => ({ ...body, requestId: null });

  /** Issues a LOGIN code and returns the challenge id and the code the fake adapter received. */
  const issued = async (phone = newPhone()) => {
    const res = await requestOtp(phone).expect(200);
    const code = adapter.last()?.code;
    if (code === undefined) throw new Error('no code was sent');
    return { phone, challengeId: (res.body as { challengeId: string }).challengeId, code };
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter, allowList: [] },
      clock,
      logs,
      metricLines,
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    crypto = app.get(Crypto);
    db = app.get(Db);
    verifier = app.get(OtpVerifier);
    accessOtp = app.get(AccessOtp);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    // Every test starts with full budgets (all requests come from one IP).
    await owner.query(`DELETE FROM app.plt_rate_limit_bucket`);
    adapter.clear();
    metricLines.length = 0;
  });

  describe('request (§4.1)', () => {
    it('T-OTP-01: one open challenge per number, one WhatsApp send with its code, gp_did cookie', async () => {
      const phone = newPhone();
      const res = await requestOtp(phone).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.body as {
        challengeId: string;
        expiresAt: string;
        resendAfterSeconds: number;
      };
      expect(body).toEqual({
        challengeId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
        expiresAt: new Date(clock.now().getTime() + TTL_MS).toISOString(),
        resendAfterSeconds: COOLDOWN_S,
      });

      const rows = await challenges(phone);
      expect(rows).toHaveLength(1);
      expect(openOf(rows)).toHaveLength(1);
      const [row] = rows;
      expect(row).toMatchObject({
        id: body.challengeId,
        purpose: 'LOGIN',
        attempts: 0,
        max_attempts: MAX_ATTEMPTS,
        user_id: null,
        context_ref: null,
        delivery_failed_at: null,
      });
      expect(row?.ip_hmac).toBeInstanceOf(Buffer);

      expect(adapter.sends).toHaveLength(1);
      const sent = adapter.sends[0];
      expect(sent).toMatchObject({ to: phone, language: 'en' });
      expect(sent?.code).toMatch(/^\d{6}$/);
      expect(row?.code_hmac.equals(crypto.otpHash(sent?.code ?? '', body.challengeId))).toBe(true);

      // Device id (§4.6): HttpOnly, Secure, SameSite=Lax, 128 random bits; its blind index is the device hash.
      const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0] ?? '';
      expect(cookie).toMatch(
        /^gp_did=[A-Za-z0-9_-]{22}; Path=\/api\/v1\/auth; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/,
      );
      const did = cookie.slice('gp_did='.length, cookie.indexOf(';'));
      expect(row?.device_hash?.equals(crypto.blindIndex('RATE_LIMIT', did))).toBe(true);

      // A returning device keeps its id: no new cookie, same device hash.
      clock.advance((COOLDOWN_S + 1) * 1000);
      const again = await requestOtp(phone, `gp_did=${did}`).expect(200);
      expect(again.headers['set-cookie']).toBeUndefined();
      const open = openOf(await challenges(phone));
      expect(open[0]?.device_hash?.equals(crypto.blindIndex('RATE_LIMIT', did))).toBe(true);
    });

    it('T-OTP-02: a new request after the cooldown supersedes the open challenge; its code then fails', async () => {
      const first = await issued();
      clock.advance((COOLDOWN_S + 1) * 1000);
      const second = await issued(first.phone);
      const rows = await challenges(first.phone);
      expect(rows.map((r) => r.superseded_at !== null)).toEqual([true, false]);
      await expect(verify(first.challengeId, first.code)).rejects.toMatchObject({
        code: 'OTP_INVALID',
      });
      await expect(verify(second.challengeId, second.code)).resolves.toMatchObject({
        challengeId: second.challengeId,
        purpose: 'LOGIN',
        userId: null,
      });
    });

    it('a LOGIN request never supersedes another purpose (arch §11.4)', async () => {
      const phone = newPhone();
      const other = randomUUID();
      await owner.query(
        `INSERT INTO app.idn_otp_challenge
           (id, updated_at, phone_hmac, purpose, code_hmac, expires_at, max_attempts)
         VALUES ($1, $2, $3, 'PHONE_CHANGE', $4, $5, 5)`,
        [
          other,
          clock.now(),
          crypto.blindIndex('PHONE', phone),
          crypto.otpHash('123456', other),
          new Date(clock.now().getTime() + TTL_MS),
        ],
      );
      await requestOtp(phone).expect(200);
      expect((await challenge(other)).superseded_at).toBeNull();
      expect(
        openOf(await challenges(phone))
          .map((r) => r.purpose)
          .sort(),
      ).toEqual(['LOGIN', 'PHONE_CHANGE']);
    });

    it('two requests at once for one number: one challenge, the other inside the cooldown', async () => {
      const phone = newPhone();
      const results = await Promise.all([requestOtp(phone), requestOtp(phone)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 429]);
      expect(openOf(await challenges(phone))).toHaveLength(1);
      expect(adapter.sends).toHaveLength(1);
    });

    it('T-OTP-03: delivery failure recorded on the challenge, never re-sent; cooldown; synchronous failure → OTP_NOT_SENT', async () => {
      const { phone, challengeId } = await issued();
      const sent = adapter.last();

      // A "failed" delivery report (platform webhook → event → access.record-otp-delivery).
      const outcome = await app.get(DeliveryReports).apply({
        providerMessageId: sent?.providerMessageId ?? '',
        status: 'failed',
        at: clock.now(),
        failureClass: 'RECIPIENT',
      });
      expect(outcome).toBe('applied');
      const [event] = (
        await owner.query<{ payload: Record<string, unknown> }>(
          `SELECT payload FROM app.plt_outbox
            WHERE event_name = 'platform.message.delivery_reported' AND payload->>'subjectId' = $1`,
          [challengeId],
        )
      ).rows;
      expect(event?.payload).toMatchObject({ subjectType: 'idn_otp_challenge', status: 'FAILED' });
      await db.tx(() =>
        app
          .get(RecordOtpDelivery)
          .handle(event?.payload as Parameters<RecordOtpDelivery['handle']>[0]),
      );
      const failed = await challenge(challengeId);
      expect(failed.delivery_failed_at).toEqual(clock.now());
      expect(openOf([failed])).toHaveLength(1);
      expect(adapter.sends).toHaveLength(1); // no second send of any kind

      // Resend before the cooldown → 429 with Retry-After; after it → a new challenge.
      clock.advance(10_000);
      const early = await requestOtp(phone).expect(429);
      expect(early.headers['retry-after']).toBe(String(COOLDOWN_S - 10));
      expect(early.body).toMatchObject({ code: 'RATE_LIMITED' });
      expect(adapter.sends).toHaveLength(1);
      clock.advance((COOLDOWN_S - 10) * 1000);
      const resent = await requestOtp(phone).expect(200);
      expect((resent.body as { challengeId: string }).challengeId).not.toBe(challengeId);
      expect(adapter.sends).toHaveLength(2);

      // Synchronous failure: 503 OTP_NOT_SENT, recorded on the (still open) challenge, metric counted.
      const other = newPhone();
      adapter.failNext('PROVIDER');
      const refused = await requestOtp(other).expect(503);
      expect(refused.body).toMatchObject({
        code: 'OTP_NOT_SENT',
        resendAfterSeconds: COOLDOWN_S,
      });
      const [row] = await challenges(other);
      expect(row?.delivery_failed_at).toEqual(clock.now());
      expect(openOf(await challenges(other))).toHaveLength(1);
      expect(metricsNamed(metricLines, 'otp.send_failed')).toEqual([
        expect.objectContaining({ purpose: 'LOGIN', failure: 'PROVIDER', 'otp.send_failed': 1 }),
      ]);
    });

    it('T-OTP-04: past CFG-OTP-RATE-LIMIT → 429, no send, the same body for known and unknown numbers', async () => {
      const known = newPhone();
      await addUser(known);
      const unknown = newPhone();
      for (let i = 0; i < RATE_MAX; i++) {
        await requestOtp(known).expect(200);
        await requestOtp(unknown).expect(200);
        clock.advance((COOLDOWN_S + 1) * 1000);
      }
      expect(adapter.sends).toHaveLength(2 * RATE_MAX);
      const a = await requestOtp(known).expect(429);
      const b = await requestOtp(unknown).expect(429);
      expect(adapter.sends).toHaveLength(2 * RATE_MAX);
      expect(a.headers['retry-after']).toMatch(/^\d+$/);
      expect(a.headers['retry-after']).toBe(b.headers['retry-after']);
      expect(withoutRequestId(a.body as Record<string, unknown>)).toEqual(
        withoutRequestId(b.body as Record<string, unknown>),
      );
      expect(a.body).toMatchObject({ code: 'RATE_LIMITED', status: 429 });
      // No new challenge for the refused requests.
      expect(await challenges(known)).toHaveLength(RATE_MAX);
    });

    it('T-OTP-05: known and unknown numbers get the same body after the same minimum duration', async () => {
      const COUNT = 200;
      const BATCH = 5; // per class, run together
      const known = Array.from({ length: COUNT }, () => newPhone());
      const unknown = Array.from({ length: COUNT }, () => newPhone());
      for (const phone of known) await addUser(phone);

      const durations: Record<'known' | 'unknown', number[]> = { known: [], unknown: [] };
      const shapes = new Set<string>();
      const timed = async (kind: 'known' | 'unknown', phone: string): Promise<void> => {
        const started = performance.now();
        const res = await requestOtp(phone);
        durations[kind].push(performance.now() - started);
        expect(res.status).toBe(200);
        shapes.add(JSON.stringify({ ...(res.body as object), challengeId: 'x' }));
      };
      for (let i = 0; i < COUNT; i += BATCH) {
        // All requests come from one test IP: start each batch with full budgets.
        await owner.query(`DELETE FROM app.plt_rate_limit_bucket`);
        await Promise.all([
          ...known.slice(i, i + BATCH).map((p) => timed('known', p)),
          ...unknown.slice(i, i + BATCH).map((p) => timed('unknown', p)),
        ]);
      }
      const median = (xs: number[]): number => {
        const s = [...xs].sort((x, y) => x - y);
        return (
          ((s[Math.floor((s.length - 1) / 2)] ?? 0) + (s[Math.ceil((s.length - 1) / 2)] ?? 0)) / 2
        );
      };
      expect(shapes.size).toBe(1); // byte-identical apart from the random challenge id
      expect(Math.min(...durations.known)).toBeGreaterThanOrEqual(OTP_REQUEST_MIN_MS);
      expect(Math.min(...durations.unknown)).toBeGreaterThanOrEqual(OTP_REQUEST_MIN_MS);
      expect(Math.abs(median(durations.known) - median(durations.unknown))).toBeLessThan(50);
    }, 240_000);

    it('a known number gets the code in its account language', async () => {
      const phone = newPhone();
      await addUser(phone, 'hi');
      await requestOtp(phone).expect(200);
      expect(adapter.last()).toMatchObject({ to: phone, language: 'hi' });
    });

    it('refuses a non-Indian number and any purpose but LOGIN (VALIDATION_FAILED)', async () => {
      const bad = await request(server)
        .post('/api/v1/auth/otp')
        .send({ phone: '+14155550123', purpose: 'LOGIN', language: 'en' })
        .expect(400);
      expect(bad.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(JSON.stringify(bad.body)).not.toContain('4155550123');
      await request(server)
        .post('/api/v1/auth/otp')
        .send({ phone: newPhone(), purpose: 'STAFF_LOGIN', language: 'en' })
        .expect(400);
      expect(adapter.sends).toHaveLength(0);
    });

    it('logs no phone number and no code', async () => {
      logs.clear();
      const { phone, code } = await issued();
      adapter.failNext('CONFIGURATION');
      await requestOtp(newPhone()).expect(503);
      const text = logs.text();
      expect(text).not.toContain(phone.slice(3));
      expect(text).not.toContain(code);
    });
  });

  describe('delivery reports (§4.5)', () => {
    it('T-OTP-06: a DELIVERED report changes nothing on the challenge; other subject types are ignored', async () => {
      const { challengeId } = await issued();
      const before = await challenge(challengeId);
      await app.get(DeliveryReports).apply({
        providerMessageId: adapter.last()?.providerMessageId ?? '',
        status: 'delivered',
        at: clock.now(),
      });
      const [event] = (
        await owner.query<{ payload: Record<string, unknown> }>(
          `SELECT payload FROM app.plt_outbox
            WHERE event_name = 'platform.message.delivery_reported' AND payload->>'subjectId' = $1`,
          [challengeId],
        )
      ).rows;
      expect(event?.payload).toMatchObject({ status: 'DELIVERED' });
      const handler = app.get(RecordOtpDelivery);
      await db.tx(() =>
        handler.handle(event?.payload as Parameters<RecordOtpDelivery['handle']>[0]),
      );
      // A FAILED report for another kind of subject, even with this id, is not access's.
      await db.tx(() =>
        handler.handle({
          messageId: randomUUID(),
          providerMessageId: 'fake:other',
          subjectType: 'ntf_notification',
          subjectId: challengeId,
          status: 'FAILED',
          failureClass: 'PROVIDER',
        }),
      );
      expect(await challenge(challengeId)).toEqual(before);
    });

    it('subscribes access.record-otp-delivery to platform.message.delivery_reported', () => {
      expect(eventSubscriptions()).toContainEqual(
        expect.objectContaining({
          event: 'platform.message.delivery_reported',
          handler: 'access.record-otp-delivery',
          module: 'access',
        }),
      );
    });
  });

  describe('verify core (§4.2)', () => {
    it('T-OTP-07: two parallel correct verifies → one consume, the other OTP_ALREADY_USED', async () => {
      const { challengeId, code } = await issued();
      const results = await Promise.allSettled([
        verify(challengeId, code),
        verify(challengeId, code),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(rejected?.reason).toMatchObject({
        code: 'OTP_ALREADY_USED',
      });
      expect((await challenge(challengeId)).consumed_at).toEqual(clock.now());
    });

    it('T-OTP-08: the correct code after CFG-OTP-TTL → OTP_EXPIRED, nothing consumed', async () => {
      const { challengeId, code } = await issued();
      clock.advance(TTL_MS);
      await expect(verify(challengeId, code)).rejects.toMatchObject({ code: 'OTP_EXPIRED' });
      expect(await challenge(challengeId)).toMatchObject({ consumed_at: null, attempts: 0 });
    });

    it('T-OTP-09: wrong codes count after the rollback; at CFG-OTP-MAX-ATTEMPTS → OTP_LOCKED, then the correct code fails', async () => {
      const { challengeId, code } = await issued();
      const { challengeId: otherId } = await issued();
      for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
        // The caller's own writes in the same transaction are undone; the attempt count is not.
        const run = verifier.verifyExempt(async () => {
          await db.execute(touchContext, otherId, 'should-roll-back');
          return verifier.consume({ challengeId, code: wrong(code), purposes: ['LOGIN'] });
        });
        await expect(run).rejects.toMatchObject({
          code: 'OTP_INVALID',
          extra: { attemptsLeft: MAX_ATTEMPTS - attempt },
        });
        expect((await challenge(challengeId)).attempts).toBe(attempt);
        expect((await challenge(otherId)).context_ref).toBeNull();
      }
      await expect(verify(challengeId, wrong(code))).rejects.toMatchObject({ code: 'OTP_LOCKED' });
      const locked = await challenge(challengeId);
      expect(locked).toMatchObject({ attempts: MAX_ATTEMPTS, locked_at: clock.now() });
      await expect(verify(challengeId, code)).rejects.toMatchObject({ code: 'OTP_LOCKED' });
      expect((await challenge(challengeId)).consumed_at).toBeNull();
    });

    it('an unknown challenge or a purpose the path does not accept → OTP_INVALID, nothing counted', async () => {
      await expect(verify(randomUUID(), '123456')).rejects.toMatchObject({ code: 'OTP_INVALID' });
      const { challengeId, code } = await issued();
      await expect(
        verifier.verifyExempt(() =>
          verifier.consume({ challengeId, code, purposes: ['STAFF_LOGIN'] }),
        ),
      ).rejects.toMatchObject({ code: 'OTP_INVALID' });
      expect((await challenge(challengeId)).attempts).toBe(0);
      await expect(verify(challengeId, code)).resolves.toMatchObject({ challengeId });
      await expect(verify(challengeId, code)).rejects.toMatchObject({ code: 'OTP_ALREADY_USED' });
    });

    it('otp-verify:ip takes 30 verifies per 10 minutes, then RATE_LIMITED', async () => {
      for (let i = 0; i < 30; i++) await verifier.takeVerifyLimit('203.0.113.7');
      await expect(verifier.takeVerifyLimit('203.0.113.7')).rejects.toMatchObject({
        code: 'RATE_LIMITED',
      });
      await expect(verifier.takeVerifyLimit('203.0.113.8')).resolves.toBeUndefined();
    });
  });

  describe('contracts access.otp.issue / access.otp.consume (§4.4, §14)', () => {
    it('issues to the user’s own number in the user’s language, with user and context', async () => {
      const phone = newPhone();
      const userId = await addUser(phone, 'hi');
      const contextRef = `beneficiary:${randomUUID()}`;
      const out = await accessOtp.issue(userId, 'BENEFICIARY_CHANGE', contextRef);
      expect(adapter.last()).toMatchObject({ to: phone, language: 'hi' });
      expect(await challenge(out.challengeId)).toMatchObject({
        purpose: 'BENEFICIARY_CHANGE',
        user_id: userId,
        context_ref: contextRef,
        ip_hmac: null,
        device_hash: null,
      });
      // A login code for the same number is a different purpose: both stay open.
      await requestOtp(phone).expect(200);
      expect(openOf(await challenges(phone))).toHaveLength(2);
    });

    it('consumes only for the same user and context, counting wrong codes in the caller’s idempotent request', async () => {
      const userId = await addUser(newPhone());
      const otherUser = await addUser(newPhone());
      const { challengeId } = await accessOtp.issue(userId, 'DELETION', null);
      const code = adapter.last()?.code ?? '';

      // A wrong code inside the caller's idempotent request: stored as a 4xx, attempt counted by the hook.
      const idempotency = app.get(Idempotency);
      await expect(
        idempotency.run(
          {
            actor: { type: 'USER', id: userId },
            key: randomUUID(),
            hash: Buffer.alloc(32),
            successStatus: 200,
            requestId: undefined,
          },
          () => accessOtp.consume(challengeId, wrong(code), 'DELETION', userId, null),
        ),
      ).rejects.toBeInstanceOf(StoredResponse);
      expect((await challenge(challengeId)).attempts).toBe(1);

      const consume = (purpose: 'DELETION' | 'CODE_REGEN', user: string, ctx: string | null) =>
        verifier.verifyExempt(() => accessOtp.consume(challengeId, code, purpose, user, ctx));
      await expect(consume('DELETION', otherUser, null)).rejects.toMatchObject({
        code: 'OTP_INVALID',
      });
      await expect(consume('DELETION', userId, 'delivery:x:PICKUP')).rejects.toMatchObject({
        code: 'OTP_INVALID',
      });
      await expect(consume('CODE_REGEN', userId, null)).rejects.toMatchObject({
        code: 'OTP_INVALID',
      });
      expect((await challenge(challengeId)).attempts).toBe(1);
      await expect(consume('DELETION', userId, null)).resolves.toBeUndefined();
      expect((await challenge(challengeId)).consumed_at).toEqual(clock.now());
    });

    it('a LOGIN challenge cannot be consumed through the contract; issue refuses other purposes and transactions', async () => {
      const phone = newPhone();
      const userId = await addUser(phone);
      const { challengeId, code } = await issued(phone);
      await expect(
        verifier.verifyExempt(() =>
          accessOtp.consume(challengeId, code, 'CODE_REGEN', userId, null),
        ),
      ).rejects.toMatchObject({ code: 'OTP_INVALID' });
      await expect(accessOtp.issue(userId, 'LOGIN' as unknown as 'DELETION', null)).rejects.toThrow(
        /not a contract purpose/,
      );
      await expect(db.tx(() => accessOtp.issue(userId, 'DELETION', null))).rejects.toThrow(
        /outside a transaction/,
      );
      await expect(accessOtp.issue(randomUUID(), 'DELETION', null)).rejects.toBeInstanceOf(
        DomainError,
      );
    });
  });
});

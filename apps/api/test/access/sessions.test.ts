// Sessions, tokens and the sign-in result (Plan P2-04; access spec §4.2, §4.3, §5, §11.1, §11.3, §17:
// T-SES-01 … T-SES-04, T-AUTH-01, the session part of T-AUTH-02, the HTTP versions of T-OTP-02, T-OTP-07 …
// T-OTP-09, and the API parts of T-SEC-01 and T-SEC-02). Runs the HTTP app as api_rw on a migrated database
// with a fake messaging adapter and a test clock. T-SES-05 (two browser tabs, Web Locks) is an E2E test of the
// web client (P2-10).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { LEGAL_DOCUMENTS, type UserStatus } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import {
  AccessActorResolver,
  resolvedSessionOf,
} from '../../src/modules/access/application/access-actor-resolver.js';
import { SessionCache } from '../../src/modules/access/application/session-cache.js';
import { Sessions } from '../../src/modules/access/application/sessions.js';
import { Tokens } from '../../src/modules/access/application/tokens.js';
import { AccessSessions } from '../../src/modules/access/contracts/index.js';
import {
  AccountStatusGuard,
  ServesAccountStatus,
} from '../../src/modules/access/http/account-status.guard.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { RequestContext } from '../../src/platform/request/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';

const TTL_MS = 5 * 60_000; // CFG-OTP-TTL
const MAX_ATTEMPTS = 5; // CFG-OTP-MAX-ATTEMPTS
const COOLDOWN_S = 30; // CFG-OTP-RESEND-COOLDOWN
const DAY_MS = 24 * 60 * 60 * 1000;
const IDLE_DAYS = 30; // CFG-SESSION-IDLE
const MAX_DAYS = 90; // CFG-SESSION-MAX
const STAFF_IDLE_MIN = 30; // CFG-STAFF-SESSION-IDLE
const CONSENT = {
  terms: LEGAL_DOCUMENTS.TERMS.current,
  privacy: LEGAL_DOCUMENTS.PRIVACY.current,
};

interface SessionRowDb {
  id: string;
  family_id: string;
  parent_session_id: string | null;
  subject_type: string;
  user_id: string | null;
  staff_user_id: string | null;
  refresh_token_hmac: Buffer;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  rotated_at: Date | null;
  revoked_at: Date | null;
  revoke_reason: string | null;
  ip_hmac: Buffer | null;
  user_agent_hash: Buffer | null;
}

interface SignedIn {
  phone: string;
  userId: string;
  accessToken: string;
  cookie: string;
  body: Record<string, unknown>;
}

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

/** `gp_rt=<value>` from a response, or undefined. */
function refreshCookieOf(res: request.Response): { pair: string; header: string } | undefined {
  const header = ([] as string[])
    .concat((res.headers['set-cookie'] as string[] | string | undefined) ?? [])
    .find((c) => c.startsWith('gp_rt='));
  if (header === undefined) return undefined;
  return { pair: header.slice(0, header.indexOf(';')), header };
}

describe('access sessions (P2-04)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let crypto: Crypto;
  let db: Db;
  let tokens: Tokens;
  let sessions: Sessions;
  let resolver: AccessActorResolver;
  const adapter = new FakeMessagingAdapter();
  const clock = new TestClock('2026-12-12T06:00:00.000Z');
  const logs = captureLogs();

  let seq = 0;
  const newPhone = (): string => `+9196${String(++seq).padStart(8, '0')}`;

  const issue = async (phone: string): Promise<{ challengeId: string; code: string }> => {
    const res = await request(server)
      .post('/api/v1/auth/otp')
      .send({ phone, purpose: 'LOGIN', language: 'en' })
      .expect(200);
    const code = adapter.last()?.code;
    if (code === undefined) throw new Error('no code sent');
    return { challengeId: (res.body as { challengeId: string }).challengeId, code };
  };

  const verify = (body: Record<string, unknown>, headers: Record<string, string> = {}) => {
    const req = request(server).post('/api/v1/auth/otp/verify');
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req.send(body);
  };

  const signIn = async (phone = newPhone()): Promise<SignedIn> => {
    const { challengeId, code } = await issue(phone);
    const res = await verify({ challengeId, code, phone, consent: CONSENT }).expect(200);
    const body = res.body as Record<string, unknown>;
    const cookie = refreshCookieOf(res);
    if (cookie === undefined) throw new Error('no refresh cookie');
    const accessToken = body['accessToken'] as string;
    return {
      phone,
      userId: claimsOf(accessToken)['sub'] as string,
      accessToken,
      cookie: cookie.pair,
      body,
    };
  };

  const refresh = (cookie: string | undefined, headers: Record<string, string> = {}) => {
    const req = request(server).post('/api/v1/auth/refresh');
    if (cookie !== undefined) req.set('Cookie', cookie);
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req.send();
  };

  const logout = (path: 'logout' | 'logout-all', accessToken?: string, cookie?: string) => {
    const req = request(server).post(`/api/v1/auth/${path}`).set('Idempotency-Key', randomUUID());
    if (accessToken !== undefined) req.set('Authorization', `Bearer ${accessToken}`);
    if (cookie !== undefined) req.set('Cookie', cookie);
    return req.send();
  };

  /** The resolver's view of a request with this token on this path (a stand-in for any authenticated route). */
  const resolveOn = (
    r: AccessActorResolver,
    token: string,
    url = '/api/v1/me',
  ): Promise<{ type: string; id: string } | null> =>
    r.resolve({ headers: { authorization: `Bearer ${token}` }, url } as unknown as IncomingMessage);

  const sessionsOf = async (userId: string): Promise<SessionRowDb[]> =>
    (
      await owner.query<SessionRowDb>(
        `SELECT * FROM app.idn_session WHERE user_id = $1 ORDER BY created_at, id`,
        [userId],
      )
    ).rows;
  const challengeRow = async (id: string) =>
    (
      await owner.query<{ attempts: number; consumed_at: Date | null; locked_at: Date | null }>(
        `SELECT attempts, consumed_at, locked_at FROM app.idn_otp_challenge WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const usersOnPhone = async (phone: string) =>
    (
      await owner.query<{ id: string; status: string }>(
        `SELECT id, status FROM app.idn_user WHERE phone_hmac = $1`,
        [crypto.blindIndex('PHONE', phone)],
      )
    ).rows;

  /** An ACTIVE account inserted directly (no consents), last active `daysAgo` days ago. */
  const addUser = async (phone: string, daysAgo = 0): Promise<string> => {
    const id = randomUUID();
    const at = new Date(clock.now().getTime() - daysAgo * DAY_MS);
    await owner.query(
      `INSERT INTO app.idn_user (id, created_at, updated_at, phone_enc, phone_hmac, phone_last4, status)
       VALUES ($1, $2, $2, $3, $4, $5, 'ACTIVE')`,
      [
        id,
        at,
        await crypto.encrypt(Buffer.from(phone, 'utf8'), `idn_user.phone_enc:${id}`),
        crypto.blindIndex('PHONE', phone),
        phone.slice(-4),
      ],
    );
    await owner.query(
      `INSERT INTO app.usr_profile (user_id, updated_at, display_first_name) VALUES ($1, $2, 'Asha')`,
      [id, at],
    );
    return id;
  };

  /** An ACTIVE staff user with roles (P2-05 creates these through the seed and approvals). */
  const addStaff = async (roles: string[]): Promise<string> => {
    const id = randomUUID();
    const phone = newPhone();
    await owner.query(
      `INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac)
       VALUES ($1, $2, 'Staff Tester', $3, $4)`,
      [id, clock.now(), Buffer.from('x'), crypto.blindIndex('PHONE', phone)],
    );
    for (const role of roles) {
      await owner.query(
        `INSERT INTO app.idn_staff_role_grant (id, updated_at, staff_user_id, role, granted_at)
         VALUES ($1, $2, $3, $4, $2)`,
        [randomUUID(), clock.now(), id, role],
      );
    }
    return id;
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
      metricLines: [],
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    crypto = app.get(Crypto);
    db = app.get(Db);
    tokens = app.get(Tokens);
    sessions = app.get(Sessions);
    resolver = app.get(AccessActorResolver);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    // All requests come from one test IP: start with full budgets.
    await owner.query(`DELETE FROM app.plt_rate_limit_bucket`);
    adapter.clear();
  });

  describe('POST /auth/otp/verify (§4.2, §4.3)', () => {
    it('T-AUTH-01: a new number → account rows with the sent consent versions, SIGN_UP event, session and cookie', async () => {
      const phone = newPhone();
      const { challengeId, code } = await issue(phone);
      const res = await verify({ challengeId, code, phone, consent: CONSENT }).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.body as Record<string, unknown>;
      expect(body).toEqual({
        result: 'SESSION',
        accessToken: expect.any(String) as unknown,
        expiresAt: new Date(clock.now().getTime() + 600_000).toISOString(),
        isNew: true,
        needsProfile: true,
        reconsent: [],
        status: 'ACTIVE',
      });

      const [user] = await usersOnPhone(phone);
      expect(user?.status).toBe('ACTIVE');
      const userId = user?.id ?? '';
      const stored = (
        await owner.query<{ phone_enc: Buffer; phone_last4: string; last_seen_at: Date }>(
          `SELECT phone_enc, phone_last4, last_seen_at FROM app.idn_user WHERE id = $1`,
          [userId],
        )
      ).rows[0];
      expect(stored?.phone_last4).toBe(phone.slice(-4));
      expect(stored?.phone_enc.toString('utf8')).not.toContain(phone.slice(3));
      expect(
        (
          await crypto.decrypt(stored?.phone_enc ?? Buffer.alloc(0), `idn_user.phone_enc:${userId}`)
        ).toString(),
      ).toBe(phone);
      expect(stored?.last_seen_at).toEqual(clock.now());
      const profile = await owner.query(
        `SELECT display_first_name, language FROM app.usr_profile WHERE user_id = $1`,
        [userId],
      );
      expect(profile.rows).toEqual([{ display_first_name: null, language: 'en' }]);
      const kyc = await owner.query(`SELECT status FROM app.kyc_record WHERE user_id = $1`, [
        userId,
      ]);
      expect(kyc.rows).toEqual([{ status: 'NOT_STARTED' }]);
      const consents = await owner.query<{
        kind: string;
        version: string;
        accepted: boolean;
        ip_hmac: Buffer;
      }>(
        `SELECT kind, version, accepted, ip_hmac FROM app.usr_consent WHERE user_id = $1 ORDER BY kind`,
        [userId],
      );
      expect(
        consents.rows.map(({ kind, version, accepted }) => ({ kind, version, accepted })),
      ).toEqual([
        { kind: 'PRIVACY', version: CONSENT.privacy, accepted: true },
        { kind: 'TERMS', version: CONSENT.terms, accepted: true },
      ]);
      expect(consents.rows[0]?.ip_hmac).toBeInstanceOf(Buffer);
      const events = await owner.query(
        `SELECT aggregate_type, from_status, to_status, cause, actor_type, actor_id::text AS actor_id
           FROM app.idn_state_event WHERE aggregate_id = $1`,
        [userId],
      );
      expect(events.rows).toEqual([
        {
          aggregate_type: 'idn_user',
          from_status: null,
          to_status: 'ACTIVE',
          cause: 'SIGN_UP',
          actor_type: 'USER',
          actor_id: userId,
        },
      ]);

      // Access token (§5.1): EdDSA, kid, claims sub/sid/typ/iat/exp; 600 s.
      const token = body['accessToken'] as string;
      const header = JSON.parse(
        Buffer.from(token.split('.')[0] ?? '', 'base64url').toString(),
      ) as Record<string, unknown>;
      expect(header).toMatchObject({ alg: 'EdDSA', kid: 'local-test-1' });
      const claims = claimsOf(token);
      const iat = Math.floor(clock.now().getTime() / 1000);
      expect(claims).toEqual({
        sub: userId,
        sid: expect.any(String) as unknown,
        typ: 'user',
        iat,
        exp: iat + 600,
      });

      // Refresh cookie (§5.1) and its stored HMAC (OP-8).
      const cookie = refreshCookieOf(res);
      expect(cookie?.header).toMatch(
        /^gp_rt=[A-Za-z0-9_-]{43}; Max-Age=7776000; Path=\/api\/v1\/auth\/refresh; HttpOnly; Secure; SameSite=Strict$/,
      );
      const [session] = await sessionsOf(userId);
      expect(session).toMatchObject({
        id: claims['sid'],
        subject_type: 'USER',
        parent_session_id: null,
        idle_expires_at: new Date(clock.now().getTime() + IDLE_DAYS * DAY_MS),
        absolute_expires_at: new Date(clock.now().getTime() + MAX_DAYS * DAY_MS),
        revoked_at: null,
        rotated_at: null,
      });
      expect(
        session?.refresh_token_hmac.equals(
          crypto.blindIndex('SESSION', cookie?.pair.slice('gp_rt='.length) ?? ''),
        ),
      ).toBe(true);
      expect(session?.ip_hmac).toBeInstanceOf(Buffer);
      expect(await resolveOn(resolver, token)).toEqual({ type: 'USER', id: userId });
    });

    it('an existing account → a session with isNew false; reconsent lists TERMS and PRIVACY when never accepted', async () => {
      const phone = newPhone();
      const userId = await addUser(phone);
      const { challengeId, code } = await issue(phone);
      // No consent needed for an existing account.
      const res = await verify({ challengeId, code, phone }).expect(200);
      expect(res.body).toMatchObject({
        result: 'SESSION',
        isNew: false,
        needsProfile: false,
        reconsent: ['TERMS', 'PRIVACY'],
        status: 'ACTIVE',
      });
      expect(claimsOf((res.body as { accessToken: string }).accessToken)['sub']).toBe(userId);
      expect(await usersOnPhone(phone)).toHaveLength(1);
      // An old accepted version is listed too (raised minimumAccepted, §7.3).
      await owner.query(
        `INSERT INTO app.usr_consent (id, created_at, user_id, kind, version, accepted)
         VALUES ($1, $2, $3, 'TERMS', '2000-01-01', true), ($4, $2, $3, 'PRIVACY', $5, true)`,
        [randomUUID(), clock.now(), userId, randomUUID(), CONSENT.privacy],
      );
      clock.advance((COOLDOWN_S + 1) * 1000);
      const again = await issue(phone);
      const res2 = await verify({ ...again, phone }).expect(200);
      expect((res2.body as { reconsent: string[] }).reconsent).toEqual(['TERMS']);
    });

    it('a new number without consent → VALIDATION_FAILED; the code stays usable', async () => {
      const phone = newPhone();
      const { challengeId, code } = await issue(phone);
      const res = await verify({ challengeId, code, phone }).expect(400);
      expect(res.body).toMatchObject({
        code: 'VALIDATION_FAILED',
        errors: [{ path: 'consent', code: 'required' }],
      });
      expect(await challengeRow(challengeId)).toMatchObject({ consumed_at: null, attempts: 0 });
      expect(await usersOnPhone(phone)).toHaveLength(0);
      await verify({ challengeId, code, phone, consent: CONSENT }).expect(200);
    });

    it('the phone must be the number the code was sent to (OTP_INVALID, not consumed, not counted)', async () => {
      const phone = newPhone();
      const { challengeId, code } = await issue(phone);
      const res = await verify({ challengeId, code, phone: newPhone(), consent: CONSENT }).expect(
        401,
      );
      expect(res.body).toMatchObject({ code: 'OTP_INVALID' });
      expect(await challengeRow(challengeId)).toMatchObject({ consumed_at: null, attempts: 0 });
      await verify({ challengeId, code, phone, consent: CONSENT }).expect(200);
    });

    it('T-AUTH-02 (session part): a SUSPENDED account signs in with status SUSPENDED; the guard limits it', async () => {
      const phone = newPhone();
      const userId = await addUser(phone);
      await owner.query(
        `UPDATE app.idn_user SET status = 'SUSPENDED', status_reason = 'STAFF' WHERE id = $1`,
        [userId],
      );
      const { challengeId, code } = await issue(phone);
      const res = await verify({ challengeId, code, phone }).expect(200);
      expect(res.body).toMatchObject({ result: 'SESSION', status: 'SUSPENDED', isNew: false });
      const token = (res.body as { accessToken: string }).accessToken;
      // Logout serves SUSPENDED (§11.3).
      await logout('logout', token).expect(204);
    });

    it('recycled number without KYC (inactive > CFG-RECYCLED-NUMBER-DAYS): PD-42 reset, then a session with needsProfile (P2-08; details in recovery.test.ts)', async () => {
      const phone = newPhone();
      const userId = await addUser(phone, 91);
      const { challengeId, code } = await issue(phone);
      const res = await verify({ challengeId, code, phone }).expect(200);
      expect(res.body).toMatchObject({ result: 'SESSION', isNew: false, needsProfile: true });
      expect(await sessionsOf(userId)).toHaveLength(1);
      expect(await challengeRow(challengeId)).toMatchObject({
        consumed_at: expect.any(Date) as unknown,
      });
    });

    it('T-OTP-02 (HTTP): after a new request the superseded code fails OTP_INVALID', async () => {
      const phone = newPhone();
      const first = await issue(phone);
      clock.advance((COOLDOWN_S + 1) * 1000);
      const second = await issue(phone);
      const res = await verify({ ...first, phone, consent: CONSENT }).expect(401);
      expect(res.body).toMatchObject({ code: 'OTP_INVALID' });
      await verify({ ...second, phone, consent: CONSENT }).expect(200);
    });

    it('T-OTP-07 (HTTP): two parallel correct verifies → one session, the other OTP_ALREADY_USED', async () => {
      const phone = newPhone();
      const { challengeId, code } = await issue(phone);
      const body = { challengeId, code, phone, consent: CONSENT };
      const results = await Promise.all([verify(body), verify(body)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)?.body).toMatchObject({
        code: 'OTP_ALREADY_USED',
      });
      const users = await usersOnPhone(phone);
      expect(users).toHaveLength(1);
      expect(await sessionsOf(users[0]?.id ?? '')).toHaveLength(1);
    });

    it('T-OTP-08 (HTTP): the correct code after CFG-OTP-TTL → OTP_EXPIRED, no account, no session', async () => {
      const phone = newPhone();
      const { challengeId, code } = await issue(phone);
      clock.advance(TTL_MS);
      const res = await verify({ challengeId, code, phone, consent: CONSENT }).expect(401);
      expect(res.body).toMatchObject({ code: 'OTP_EXPIRED' });
      expect(refreshCookieOf(res)).toBeUndefined();
      expect(await usersOnPhone(phone)).toHaveLength(0);
    });

    it('T-OTP-09 (HTTP): attemptsLeft decreases and survives the 4xx; at the limit OTP_LOCKED, then the correct code fails', async () => {
      const phone = newPhone();
      const { challengeId, code } = await issue(phone);
      const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
      for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
        const res = await verify({ challengeId, code: wrong, phone, consent: CONSENT }).expect(401);
        expect(res.body).toMatchObject({
          code: 'OTP_INVALID',
          attemptsLeft: MAX_ATTEMPTS - attempt,
        });
        expect((await challengeRow(challengeId))?.attempts).toBe(attempt);
      }
      const locked = await verify({ challengeId, code: wrong, phone, consent: CONSENT }).expect(
        401,
      );
      expect(locked.body).toMatchObject({ code: 'OTP_LOCKED' });
      const after = await verify({ challengeId, code, phone, consent: CONSENT }).expect(401);
      expect(after.body).toMatchObject({ code: 'OTP_LOCKED' });
      expect(await usersOnPhone(phone)).toHaveLength(0);
    });

    it('otp-verify:ip: the 31st verify in 10 minutes → 429 RATE_LIMITED', async () => {
      const body = { challengeId: randomUUID(), code: '123456', phone: newPhone() };
      for (let i = 0; i < 30; i++) await verify(body).expect(401);
      const res = await verify(body).expect(429);
      expect(res.headers['retry-after']).toMatch(/^\d+$/);
    });

    it('is public and idempotency-exempt; malformed bodies → VALIDATION_FAILED', async () => {
      await verify({ challengeId: 'x', code: '12', phone: '+14155550123' }).expect(400);
      await verify({
        challengeId: randomUUID(),
        code: '123456',
        phone: newPhone(),
        consent: { terms: 'v1', privacy: CONSENT.privacy },
      }).expect(400);
    });
  });

  describe('refresh (§5.2)', () => {
    it('T-SES-03: refresh rotates — new row in the family, parent rotated, same absolute expiry, new idle expiry', async () => {
      const s = await signIn();
      const [first] = await sessionsOf(s.userId);
      clock.advance(60_000);
      const res = await refresh(s.cookie).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.body as { accessToken: string; expiresAt: string };
      expect(body.expiresAt).toBe(new Date(clock.now().getTime() + 600_000).toISOString());
      const next = refreshCookieOf(res);
      expect(next?.pair).not.toBe(s.cookie);
      const rows = await sessionsOf(s.userId);
      expect(rows).toHaveLength(2);
      const [parent, child] = rows;
      expect(parent).toMatchObject({ id: first?.id, rotated_at: clock.now(), revoked_at: null });
      expect(child).toMatchObject({
        family_id: first?.family_id,
        parent_session_id: first?.id,
        absolute_expires_at: first?.absolute_expires_at,
        idle_expires_at: new Date(clock.now().getTime() + IDLE_DAYS * DAY_MS),
        rotated_at: null,
        revoked_at: null,
      });
      // Max-Age counts down to the family's absolute expiry.
      expect(next?.header).toContain(`Max-Age=${String(MAX_DAYS * 86_400 - 60)};`);
      expect(claimsOf(body.accessToken)['sid']).toBe(child?.id);
      // The previous access token keeps working until it expires (its row is rotated, not revoked).
      expect(await resolveOn(resolver, s.accessToken)).toEqual({ type: 'USER', id: s.userId });
      expect(await resolveOn(resolver, body.accessToken)).toEqual({ type: 'USER', id: s.userId });
    });

    it('T-SES-03: after the idle expiry → 401 and the cookie is cleared', async () => {
      const s = await signIn();
      clock.advance(IDLE_DAYS * DAY_MS);
      const res = await refresh(s.cookie).expect(401);
      expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
      expect(refreshCookieOf(res)?.header).toBe(
        'gp_rt=; Max-Age=0; Path=/api/v1/auth/refresh; HttpOnly; Secure; SameSite=Strict',
      );
    });

    it('T-SES-03: refreshing within the idle time never outlives the absolute expiry', async () => {
      const s = await signIn();
      let cookie = s.cookie;
      for (let day = 29; day < MAX_DAYS; day += 29) {
        clock.advance(29 * DAY_MS);
        await owner.query(`DELETE FROM app.plt_rate_limit_bucket`);
        const res = await refresh(cookie).expect(200);
        cookie = refreshCookieOf(res)?.pair ?? '';
      }
      clock.advance((MAX_DAYS - 87) * DAY_MS); // day 90
      await refresh(cookie).expect(401);
    });

    it('T-SES-02: a refresh token used twice → the whole family revoked (REUSE), event emitted, cookie cleared', async () => {
      const s = await signIn();
      const other = await signIn(); // another device of someone else: untouched
      const first = await refresh(s.cookie).expect(200);
      const rotated = refreshCookieOf(first)?.pair ?? '';
      const reused = await refresh(s.cookie).expect(401);
      expect(reused.body).toMatchObject({ code: 'UNAUTHENTICATED' });
      expect(refreshCookieOf(reused)?.header).toMatch(/^gp_rt=; Max-Age=0;/);
      const rows = await sessionsOf(s.userId);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.revoke_reason)).toEqual(['REUSE', 'REUSE']);
      // The legitimate holder's newest token is dead too, and so are both access tokens.
      await refresh(rotated).expect(401);
      expect(await resolveOn(resolver, s.accessToken)).toBeNull();
      expect(
        await resolveOn(resolver, (first.body as { accessToken: string }).accessToken),
      ).toBeNull();
      const events = await owner.query<{
        payload: Record<string, unknown>;
        aggregate_type: string;
      }>(
        `SELECT payload, aggregate_type FROM app.plt_outbox
          WHERE event_name = 'access.session.reuse_detected' AND payload->>'subjectId' = $1`,
        [s.userId],
      );
      expect(events.rows).toEqual([
        {
          aggregate_type: 'idn_session',
          payload: { subjectType: 'USER', subjectId: s.userId, familyId: rows[0]?.family_id },
        },
      ]);
      expect(await resolveOn(resolver, other.accessToken)).toEqual({
        type: 'USER',
        id: other.userId,
      });
    });

    it('T-SES-02: a concurrent double refresh → reuse; the family ends revoked', async () => {
      const s = await signIn();
      const results = await Promise.all([refresh(s.cookie), refresh(s.cookie)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
      const rows = await sessionsOf(s.userId);
      expect(rows.every((r) => r.revoke_reason === 'REUSE')).toBe(true);
      const events = await owner.query(
        `SELECT 1 FROM app.plt_outbox WHERE event_name = 'access.session.reuse_detected' AND payload->>'subjectId' = $1`,
        [s.userId],
      );
      expect(events.rowCount).toBe(1);
    });

    it('a missing, malformed or unknown cookie → 401 with the cookie cleared', async () => {
      for (const cookie of [undefined, 'gp_rt=abc', `gp_rt=${'A'.repeat(43)}`]) {
        const res = await refresh(cookie).expect(401);
        expect(refreshCookieOf(res)?.header).toMatch(/^gp_rt=; Max-Age=0;/);
      }
    });

    it('T-SEC-01 (refresh): a foreign Origin → 401 without touching the session; its own host is accepted', async () => {
      const s = await signIn();
      const foreign = await refresh(s.cookie, { Origin: 'https://evil.example' }).expect(401);
      expect(refreshCookieOf(foreign)).toBeUndefined();
      await refresh(s.cookie, { Origin: 'null' }).expect(401);
      const [row] = await sessionsOf(s.userId);
      expect(row?.rotated_at).toBeNull();
      // Same origin as the Host header the API received.
      const own = await request(server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', s.cookie)
        .set('Host', 'app.goparcel.test')
        .set('Origin', 'https://app.goparcel.test')
        .send();
      expect(own.status).toBe(200);
    });

    it('refresh:ip: the 121st refresh in an hour → 429', async () => {
      for (let i = 0; i < 120; i++) await refresh(undefined).expect(401);
      await refresh(undefined).expect(429);
    });
  });

  describe('logout and revocation (§5.3, §5.4)', () => {
    it('T-SES-04 + T-SES-01: logout revokes this session only, at once on this instance; the cookie is cleared', async () => {
      const phone = newPhone();
      const a = await signIn(phone);
      clock.advance((COOLDOWN_S + 1) * 1000);
      const b = await signIn(phone); // the same user on a second device
      expect(b.userId).toBe(a.userId);
      // Both tokens are cached as valid on this instance.
      expect(await resolveOn(resolver, a.accessToken)).not.toBeNull();
      const res = await logout('logout', a.accessToken).expect(204);
      expect(refreshCookieOf(res)?.header).toBe(
        'gp_rt=; Max-Age=0; Path=/api/v1/auth/refresh; HttpOnly; Secure; SameSite=Strict',
      );
      // Immediately refused on this instance, although the entry was cached (no clock advance).
      await logout('logout', a.accessToken).expect(401);
      await refresh(a.cookie).expect(401);
      expect(await resolveOn(resolver, b.accessToken)).toEqual({ type: 'USER', id: a.userId });
      const rows = await sessionsOf(a.userId);
      expect(rows.map((r) => r.revoke_reason)).toEqual(['LOGOUT', null]);
    });

    it('T-SES-01: another instance refuses a revoked user session within 30 s (its cache)', async () => {
      const s = await signIn();
      const config = app.get(Config);
      const otherInstance = new AccessActorResolver(
        tokens,
        db,
        clock,
        config,
        new SessionCache(clock),
      );
      expect(await resolveOn(otherInstance, s.accessToken)).toEqual({ type: 'USER', id: s.userId });
      await logout('logout', s.accessToken).expect(204);
      expect(await resolveOn(resolver, s.accessToken)).toBeNull();
      // Stale for at most 30 s on the other instance (arch §8.1; access spec OP-24) …
      clock.advance(29_000);
      expect(await resolveOn(otherInstance, s.accessToken)).not.toBeNull();
      clock.advance(1_000);
      expect(await resolveOn(otherInstance, s.accessToken)).toBeNull();
    });

    it('T-SES-04: logout-all revokes every session of the user; signing in again works at once', async () => {
      const phone = newPhone();
      const a = await signIn(phone);
      clock.advance((COOLDOWN_S + 1) * 1000);
      const b = await signIn(phone);
      await logout('logout-all', b.accessToken).expect(204);
      expect((await sessionsOf(a.userId)).map((r) => r.revoke_reason)).toEqual([
        'LOGOUT_ALL',
        'LOGOUT_ALL',
      ]);
      expect(await resolveOn(resolver, a.accessToken)).toBeNull();
      expect(await resolveOn(resolver, b.accessToken)).toBeNull();
      clock.advance((COOLDOWN_S + 1) * 1000);
      const c = await signIn(phone);
      expect(await resolveOn(resolver, c.accessToken)).toEqual({ type: 'USER', id: a.userId });
    });

    it('T-SES-04: suspension, phone change and recovery revoke all sessions with their reasons (AccessSessions.revokeAll)', async () => {
      const contract = app.get(AccessSessions);
      for (const reason of ['SUSPENDED', 'PHONE_CHANGE', 'RECOVERY'] as const) {
        const phone = newPhone();
        const a = await signIn(phone);
        clock.advance((COOLDOWN_S + 1) * 1000);
        const b = await signIn(phone);
        expect(await db.tx(() => contract.revokeAll({ type: 'USER', id: a.userId }, reason))).toBe(
          2,
        );
        expect((await sessionsOf(a.userId)).map((r) => r.revoke_reason)).toEqual([reason, reason]);
        expect(await resolveOn(resolver, a.accessToken)).toBeNull();
        expect(await resolveOn(resolver, b.accessToken)).toBeNull();
        await refresh(b.cookie).expect(401);
      }
    });

    it('T-SEC-01: logout and logout-all with cookies only (no access token) → 401', async () => {
      const s = await signIn();
      await logout('logout', undefined, s.cookie).expect(401);
      await logout('logout-all', undefined, s.cookie).expect(401);
      expect((await sessionsOf(s.userId))[0]?.revoked_at).toBeNull();
    });

    it('logout is not idempotency-exempt: without an Idempotency-Key → 400 and nothing revoked', async () => {
      const s = await signIn();
      await request(server)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${s.accessToken}`)
        .send()
        .expect(400);
      expect((await sessionsOf(s.userId))[0]?.revoked_at).toBeNull();
    });
  });

  describe('ActorResolver (§5.4) and tokens (§5.1)', () => {
    it('T-SEC-02 (API): a user token on /api/v1/admin/* and a staff token on user routes resolve to no one', async () => {
      const s = await signIn();
      expect(await resolveOn(resolver, s.accessToken, '/api/v1/admin/me')).toBeNull();
      expect(await resolveOn(resolver, s.accessToken, '/api/v1/administrator')).not.toBeNull();
      const staffId = await addStaff(['OPS', 'SUPPORT']);
      const staff = await sessions.create({ type: 'STAFF', id: staffId }, { ip: '203.0.113.9' });
      expect(staff.roles).toEqual(['OPS', 'SUPPORT']);
      const token = (
        await tokens.signAccess({
          typ: 'staff',
          sub: staffId,
          sid: staff.sessionId,
          roles: staff.roles ?? [],
        })
      ).token;
      expect(await resolveOn(resolver, token, '/api/v1/me')).toBeNull();
      expect(await resolveOn(resolver, token, '/api/v1/admin/me')).toEqual({
        type: 'STAFF',
        id: staffId,
        roles: ['OPS', 'SUPPORT'],
      });
    });

    it('T-SES-01 (staff): staff sessions are read directly — revoked → refused at once everywhere; idle expiry slides', async () => {
      const staffId = await addStaff(['SENIOR_ADMIN']);
      const staff = await sessions.create({ type: 'STAFF', id: staffId }, { ip: '203.0.113.9' });
      const [row] = (
        await owner.query<SessionRowDb>(`SELECT * FROM app.idn_session WHERE id = $1`, [
          staff.sessionId,
        ])
      ).rows;
      expect(row?.idle_expires_at).toEqual(
        new Date(clock.now().getTime() + STAFF_IDLE_MIN * 60_000),
      );
      expect(row?.absolute_expires_at).toEqual(new Date(clock.now().getTime() + 12 * 60 * 60_000));
      const token = (
        await tokens.signAccess({
          typ: 'staff',
          sub: staffId,
          sid: staff.sessionId,
          roles: ['SENIOR_ADMIN'],
        })
      ).token;
      const otherInstance = new AccessActorResolver(
        tokens,
        db,
        clock,
        app.get(Config),
        new SessionCache(clock),
      );

      // Activity slides the idle expiry (at most once a minute).
      clock.advance(5 * 60_000);
      expect(await resolveOn(otherInstance, token, '/api/v1/admin/me')).not.toBeNull();
      const slid = (
        await owner.query<SessionRowDb>(`SELECT * FROM app.idn_session WHERE id = $1`, [
          staff.sessionId,
        ])
      ).rows[0];
      expect(slid?.idle_expires_at).toEqual(
        new Date(clock.now().getTime() + STAFF_IDLE_MIN * 60_000),
      );

      await db.tx(() => app.get(AccessSessions).revokeAll({ type: 'STAFF', id: staffId }, 'ADMIN'));
      expect(await resolveOn(otherInstance, token, '/api/v1/admin/me')).toBeNull();
      expect(await resolveOn(resolver, token, '/api/v1/admin/me')).toBeNull();
    });

    it('staff idle expiry → no actor; a DISABLED staff user → no actor', async () => {
      const staffId = await addStaff(['OPS']);
      const staff = await sessions.create({ type: 'STAFF', id: staffId }, { ip: '203.0.113.9' });
      const sign = async () =>
        (
          await tokens.signAccess({
            typ: 'staff',
            sub: staffId,
            sid: staff.sessionId,
            roles: ['OPS'],
          })
        ).token;
      clock.advance(STAFF_IDLE_MIN * 60_000);
      expect(await resolveOn(resolver, await sign(), '/api/v1/admin/me')).toBeNull();

      const other = await addStaff(['OPS']);
      const s2 = await sessions.create({ type: 'STAFF', id: other }, { ip: '203.0.113.9' });
      const t2 = (
        await tokens.signAccess({ typ: 'staff', sub: other, sid: s2.sessionId, roles: ['OPS'] })
      ).token;
      expect(await resolveOn(resolver, t2, '/api/v1/admin/me')).not.toBeNull();
      await owner.query(`UPDATE app.idn_staff_user SET status = 'DISABLED' WHERE id = $1`, [other]);
      expect(await resolveOn(resolver, t2, '/api/v1/admin/me')).toBeNull();
      // A staff refresh re-reads the status (§5.2).
      expect(await sessions.refresh(s2.refreshToken, 'STAFF', { ip: '203.0.113.9' })).toEqual({
        kind: 'REFUSED',
      });
    });

    it('expired, tampered, unknown-kid and step tokens are refused; a user session cannot be refreshed as staff', async () => {
      const s = await signIn();
      const [head, payload, sig] = s.accessToken.split('.');
      const forged = Buffer.from(
        JSON.stringify({ ...claimsOf(s.accessToken), sub: randomUUID() }),
      ).toString('base64url');
      expect(await resolveOn(resolver, `${head ?? ''}.${forged}.${sig ?? ''}`)).toBeNull();
      const otherKid = Buffer.from(
        JSON.stringify({ alg: 'EdDSA', kid: 'other', typ: 'JWT' }),
      ).toString('base64url');
      expect(await resolveOn(resolver, `${otherKid}.${payload ?? ''}.${sig ?? ''}`)).toBeNull();
      const step = await tokens.signStep({
        sub: s.userId,
        purpose: 'RECYCLED_REMATCH',
        chal: randomUUID(),
      });
      expect(await resolveOn(resolver, step.token)).toBeNull();
      expect(await tokens.verifyStep(step.token, 'RECYCLED_REMATCH')).toMatchObject({
        sub: s.userId,
      });
      expect(await tokens.verifyStep(step.token, 'TOTP_ENROLMENT')).toBeNull();
      expect(await tokens.verifyStep(s.accessToken, 'RECYCLED_REMATCH')).toBeNull();
      clock.advance(600_000);
      expect(await resolveOn(resolver, s.accessToken)).toBeNull();
      expect(await tokens.verifyStep(step.token, 'RECYCLED_REMATCH')).toBeNull();
      expect(
        await sessions.refresh(s.cookie.slice('gp_rt='.length), 'STAFF', { ip: '1.2.3.4' }),
      ).toEqual({ kind: 'REFUSED' });
    });
  });

  describe('account-status guard (§11.3)', () => {
    class Routes {
      byDefault(): void {}
      @ServesAccountStatus('SUSPENDED')
      servesSuspended(): void {}
    }
    /** The route handler as Nest passes it to guards (the prototype method). */
    const handlerOf = (name: 'byDefault' | 'servesSuspended'): (() => void) =>
      Reflect.get<object, string>(Routes.prototype, name) as () => void;
    const guard = new AccountStatusGuard(new Reflector());
    const contextFor = (req: IncomingMessage, handler: () => void): ExecutionContext =>
      ({
        getType: () => 'http',
        getHandler: () => handler,
        getClass: () => Routes,
        switchToHttp: () => ({ getRequest: () => req }),
      }) as unknown as ExecutionContext;

    const check = async (status: UserStatus, handler: () => void): Promise<unknown> => {
      const phone = newPhone();
      const userId = await addUser(phone);
      const session = await sessions.create({ type: 'USER', id: userId }, { ip: '203.0.113.9' });
      await owner.query(`UPDATE app.idn_user SET status = $2, status_reason = $3 WHERE id = $1`, [
        userId,
        status,
        status === 'ACTIVE' ? null : 'STAFF',
      ]);
      const token = (await tokens.signAccess({ typ: 'user', sub: userId, sid: session.sessionId }))
        .token;
      const req = {
        headers: { authorization: `Bearer ${token}` },
        url: '/api/v1/me',
      } as unknown as IncomingMessage;
      const actor = await resolver.resolve(req);
      expect(resolvedSessionOf(req)?.status).toBe(status);
      return RequestContext.run({ requestId: 'test', ...(actor ? { actor } : {}) }, () => {
        try {
          return guard.canActivate(contextFor(req, handler));
        } catch (error) {
          return error;
        }
      });
    };

    it('serves ACTIVE and RESTRICTED everywhere; SUSPENDED only where declared, else ACCOUNT_SUSPENDED', async () => {
      expect(await check('ACTIVE', handlerOf('byDefault'))).toBe(true);
      expect(await check('RESTRICTED', handlerOf('byDefault'))).toBe(true);
      expect(await check('SUSPENDED', handlerOf('byDefault'))).toMatchObject({
        code: 'ACCOUNT_SUSPENDED',
      });
      expect(await check('SUSPENDED', handlerOf('servesSuspended'))).toBe(true);
      expect(await check('PENDING_DELETION', handlerOf('byDefault'))).toMatchObject({
        code: 'FORBIDDEN',
      });
    });
  });

  it('logs no phone number, code, access token or refresh token', async () => {
    logs.clear();
    const s = await signIn();
    await refresh(s.cookie).expect(200);
    const text = logs.text();
    expect(text).not.toContain(s.phone.slice(3));
    expect(text).not.toContain(s.accessToken);
    expect(text).not.toContain(s.cookie.slice('gp_rt='.length));
  });
});

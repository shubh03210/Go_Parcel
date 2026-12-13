// Staff sign-in, the first senior administrators, staff commands and two-person approvals (Plan P2-05; access spec
// §6, §11.2, §17: T-STF-01 … T-STF-06, the staff parts of T-DB-ACC-01, T-SEC-01 and T-SEC-02; the backoffice
// `adm_pending_approval` store and approval endpoints, OP-15). Runs the HTTP app as api_rw on a migrated database
// with a fake messaging adapter and a test clock. The tests build on each other in order: the seed creates the two
// senior administrators every later test signs in with.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import {
  STAFF_COMMANDS,
  STAFF_ROLES,
  type StaffCommandName,
  type StaffRole,
} from '@goparcel/contracts';
import { Secret } from 'otpauth';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { Sessions } from '../../src/modules/access/application/sessions.js';
import { StaffSeed, StaffSeedRefused } from '../../src/modules/access/application/staff-seed.js';
import { Tokens } from '../../src/modules/access/application/tokens.js';
import { totpCodeAt } from '../../src/modules/access/application/totp.js';
import { Audit } from '../../src/platform/audit/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { OrphanChecks } from '../../src/platform/maintenance/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';

const MIN_MS = 600; // OTP_REQUEST_MIN_MS
const STAFF_IDLE_MIN = 30; // CFG-STAFF-SESSION-IDLE
const HOUR_MS = 60 * 60 * 1000;

interface Person {
  readonly name: string;
  readonly phone: string;
  staffUserId: string;
  secret: Buffer;
}

interface StaffSignedIn {
  readonly accessToken: string;
  readonly cookie: string;
  readonly staffUserId: string;
}

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

const secretOf = (otpauthUri: string): Buffer =>
  Buffer.from(Secret.fromBase32(new URL(otpauthUri).searchParams.get('secret') ?? '').bytes);

function staffCookieOf(res: request.Response): { pair: string; header: string } | undefined {
  const header = ([] as string[])
    .concat((res.headers['set-cookie'] as string[] | string | undefined) ?? [])
    .find((c) => c.startsWith('gp_srt='));
  if (header === undefined) return undefined;
  return { pair: header.slice(0, header.indexOf(';')), header };
}

describe('staff (P2-05)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let crypto: Crypto;
  let seeder: StaffSeed;
  const adapter = new FakeMessagingAdapter();
  const clock = new TestClock('2026-12-12T06:00:00.000Z');
  const logs = captureLogs();

  const adminA: Person = {
    name: 'Asha Admin',
    phone: '+919700000001',
    staffUserId: '',
    secret: Buffer.alloc(0),
  };
  const adminB: Person = {
    name: 'Bala Admin',
    phone: '+919700000002',
    staffUserId: '',
    secret: Buffer.alloc(0),
  };
  const opsC = { name: 'Chitra Ops', phone: '+919700000003', staffUserId: '' };
  let seq = 100;
  const newPhone = (): string => `+9197000${String(++seq).padStart(5, '0')}`;

  const otp = (phone: string) => request(server).post('/api/v1/admin/auth/otp').send({ phone });

  const codeFor = (phone: string): string => {
    const code = adapter.sends.filter((s) => s.to === phone).at(-1)?.code;
    if (code === undefined) throw new Error('no code sent');
    return code;
  };

  const verify = (body: Record<string, unknown>) =>
    request(server).post('/api/v1/admin/auth/verify').send(body);

  /** OTP + TOTP at a fresh 30-s step (also past the resend cooldown). */
  const signIn = async (person: { phone: string; secret: Buffer }): Promise<StaffSignedIn> => {
    clock.advance(31_000);
    const challengeId = ((await otp(person.phone).expect(200)).body as { challengeId: string })
      .challengeId;
    const res = await verify({
      challengeId,
      code: codeFor(person.phone),
      totp: totpCodeAt(person.secret, clock.now()),
    }).expect(200);
    const cookie = staffCookieOf(res);
    if (cookie === undefined) throw new Error('no staff refresh cookie');
    const accessToken = (res.body as { accessToken: string }).accessToken;
    return {
      accessToken,
      cookie: cookie.pair,
      staffUserId: claimsOf(accessToken)['sub'] as string,
    };
  };

  const call = (
    method: 'get' | 'post',
    path: string,
    token: string | undefined,
    body?: Record<string, unknown>,
  ) => {
    const req = request(server)[method](path);
    if (token !== undefined) req.set('Authorization', `Bearer ${token}`);
    if (method === 'post') req.set('Idempotency-Key', randomUUID());
    return body === undefined ? req.send() : req.send(body);
  };

  const audits = async (action: string, entityId?: string) =>
    (
      await owner.query<{
        actor_type: string;
        actor_id: string | null;
        action: string;
        entity_type: string;
        entity_id: string | null;
        reason_code: string | null;
        note: string | null;
        before: unknown;
        after: unknown;
      }>(
        `SELECT actor_type, actor_id::text AS actor_id, action, entity_type, entity_id::text AS entity_id,
                reason_code, note, before, after
           FROM app.plt_audit_log
          WHERE action = $1 AND ($2::uuid IS NULL OR entity_id = $2::uuid)
          ORDER BY created_at, id`,
        [action, entityId ?? null],
      )
    ).rows;

  const staffRow = async (id: string) =>
    (
      await owner.query<{
        name: string;
        phone_enc: Buffer;
        totp_secret_enc: Buffer | null;
        totp_enrolled_at: Date | null;
        totp_last_step: string | null;
        last_login_at: Date | null;
        status: string;
      }>(`SELECT * FROM app.idn_staff_user WHERE id = $1`, [id])
    ).rows[0];

  const grantsOf = async (id: string) =>
    (
      await owner.query<{
        role: string;
        granted_by: string | null;
        approved_by: string | null;
        approval_id: string | null;
        revoked_at: Date | null;
        revoked_by: string | null;
      }>(
        `SELECT role, granted_by::text AS granted_by, approved_by::text AS approved_by,
                approval_id::text AS approval_id, revoked_at, revoked_by::text AS revoked_by
           FROM app.idn_staff_role_grant WHERE staff_user_id = $1 ORDER BY created_at`,
        [id],
      )
    ).rows;

  const approvalRow = async (id: string) =>
    (
      await owner.query<{
        command: string;
        payload: unknown;
        reason: string;
        status: string;
        proposed_by_staff_id: string;
        decided_by_staff_id: string | null;
        decided_at: Date | null;
        executed_at: Date | null;
        expires_at: Date;
      }>(
        `SELECT command, payload, reason, status, proposed_by_staff_id::text AS proposed_by_staff_id,
                decided_by_staff_id::text AS decided_by_staff_id, decided_at, executed_at, expires_at
           FROM app.adm_pending_approval WHERE id = $1`,
        [id],
      )
    ).rows[0];

  /** A staff member with roles, inserted directly, and an access token (authorisation matrix only). */
  const staffWithRoles = async (roles: readonly StaffRole[]): Promise<StaffSignedIn> => {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac)
       VALUES ($1, $2, 'Matrix Tester', $3, $4)`,
      [id, clock.now(), Buffer.from('x'), crypto.blindIndex('PHONE', newPhone())],
    );
    for (const role of roles) {
      await owner.query(
        `INSERT INTO app.idn_staff_role_grant (id, updated_at, staff_user_id, role, granted_at)
         VALUES ($1, $2, $3, $4, $2)`,
        [randomUUID(), clock.now(), id, role],
      );
    }
    const session = await app.get(Sessions).create({ type: 'STAFF', id }, { ip: '203.0.113.7' });
    const access = await app.get(Tokens).signAccess({
      typ: 'staff',
      sub: id,
      sid: session.sessionId,
      roles: session.roles ?? [],
    });
    return { accessToken: access.token, cookie: '', staffUserId: id };
  };

  /** Proposes `STAFF_ROLE_GRANT` as `by`: 202 APPROVAL_REQUIRED; returns the approval id. */
  const proposeGrant = async (by: StaffSignedIn, staffUserId: string, role: StaffRole) => {
    const res = await call(
      'post',
      `/api/v1/admin/staff/${staffUserId}/role-grants`,
      by.accessToken,
      {
        role,
        reason: 'NEW_HIRE',
      },
    ).expect(202);
    const body = res.body as { code: string; approvalId: string; status: number };
    expect(body.code).toBe('APPROVAL_REQUIRED');
    return body.approvalId;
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
    seeder = new StaffSeed(app.get(Db), clock, crypto, app.get(Audit));
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    // All requests come from one test IP: start every test with full buckets.
    await owner.query(`DELETE FROM app.plt_rate_limit_bucket`);
  });

  describe('staff:seed (§6.3)', () => {
    it('T-STF-03: refuses one person, a repeated number and a non-Indian number', async () => {
      await expect(seeder.seed([adminA])).rejects.toBeInstanceOf(StaffSeedRefused);
      await expect(seeder.seed([adminA, adminA])).rejects.toThrow(/twice/);
      await expect(seeder.seed([adminA, { name: 'X Y', phone: '+14155550100' }])).rejects.toThrow(
        /Indian/,
      );
      expect((await owner.query(`SELECT 1 FROM app.idn_staff_user`)).rowCount).toBe(0);
    });

    it('T-STF-03: two senior administrators with NULL grantor, approver and approval; audited as SYSTEM; then refuses', async () => {
      const seeded = await seeder.seed([adminA, adminB]);
      expect(seeded).toHaveLength(2);
      for (const [i, person] of [adminA, adminB].entries()) {
        const s = seeded[i];
        if (s === undefined) throw new Error('missing');
        person.staffUserId = s.staffUserId;
        person.secret = secretOf(s.otpauthUri);
        expect(s.otpauthUri).toMatch(/^otpauth:\/\/totp\/GoParcel:staff-[0-9a-f]{8}\?/);
        expect(s.otpauthUri).not.toContain(person.phone.slice(3));
        expect(s.phoneLast4).toBe(person.phone.slice(-4));
        const row = await staffRow(s.staffUserId);
        expect(row?.status).toBe('ACTIVE');
        // Confirmed by the first sign-in code (§6.1 step 3, OP-14 (a)).
        expect(row?.totp_enrolled_at).toBeNull();
        // T-DB-ACC-01: phone and TOTP secret only as ciphertext.
        expect(row?.phone_enc.toString('utf8')).not.toContain(person.phone.slice(3));
        expect(row?.totp_secret_enc?.includes(person.secret)).toBe(false);
        expect(
          await crypto.decrypt(
            row?.totp_secret_enc ?? Buffer.alloc(0),
            `idn_staff_user.totp_secret_enc:${s.staffUserId}`,
          ),
        ).toEqual(person.secret);
        expect(await grantsOf(s.staffUserId)).toEqual([
          {
            role: 'SENIOR_ADMIN',
            granted_by: null,
            approved_by: null,
            approval_id: null,
            revoked_at: null,
            revoked_by: null,
          },
        ]);
        const [audit] = await audits('STAFF_SEED', s.staffUserId);
        expect(audit).toMatchObject({ actor_type: 'SYSTEM', actor_id: null });
        expect(JSON.stringify(audit?.after)).not.toContain(person.phone.slice(3));
        expect(JSON.stringify(audit?.after)).not.toContain(person.name);
      }
      await expect(
        seeder.seed([
          { name: 'Late Comer', phone: newPhone() },
          { name: 'Late Two', phone: newPhone() },
        ]),
      ).rejects.toThrow(/already exists/);
    });
  });

  describe('sign-in (§6.1)', () => {
    it('T-STF-03: the first code of a seeded secret confirms the enrolment and signs in', async () => {
      const a = await signIn(adminA);
      expect(a.staffUserId).toBe(adminA.staffUserId);
      expect(claimsOf(a.accessToken)).toMatchObject({ typ: 'staff', roles: ['SENIOR_ADMIN'] });
      const row = await staffRow(adminA.staffUserId);
      expect(row?.totp_enrolled_at).toEqual(clock.now());
      expect(row?.last_login_at).toEqual(clock.now());
      expect(row?.totp_last_step).toBe(String(Math.floor(clock.now().getTime() / 30_000)));
      expect(await audits('STAFF_TOTP_ENROLLED', adminA.staffUserId)).toHaveLength(1);
      expect((await audits('STAFF_LOGIN', adminA.staffUserId))[0]).toMatchObject({
        actor_type: 'STAFF',
        actor_id: adminA.staffUserId,
      });
    });

    it('STAFF_LOGIN request: the challenge names the staff member; the cookie is gp_srt on the admin refresh path', async () => {
      clock.advance(31_000);
      const res = await otp(adminB.phone).expect(200);
      expect(Object.keys(res.body as object).sort()).toEqual(['challengeId', 'expiresAt']);
      const { challengeId } = res.body as { challengeId: string };
      const challenge = (
        await owner.query<{ purpose: string; context_ref: string; user_id: string | null }>(
          `SELECT purpose, context_ref, user_id FROM app.idn_otp_challenge WHERE id = $1`,
          [challengeId],
        )
      ).rows[0];
      expect(challenge).toEqual({
        purpose: 'STAFF_LOGIN',
        context_ref: `staff:${adminB.staffUserId}`,
        user_id: null,
      });
      const signed = await verify({
        challengeId,
        code: codeFor(adminB.phone),
        totp: totpCodeAt(adminB.secret, clock.now()),
      }).expect(200);
      expect((signed.body as { result: string }).result).toBe('SESSION');
      expect(staffCookieOf(signed)?.header).toMatch(
        /^gp_srt=[A-Za-z0-9_-]{43}; Max-Age=43200; Path=\/api\/v1\/admin\/auth\/refresh; HttpOnly; Secure; SameSite=Strict$/,
      );
    });

    it('unknown and DISABLED numbers: the same body, no challenge row, no send, the same minimum duration', async () => {
      const disabled = await staffWithRoles(['OPS']);
      const disabledPhone = newPhone();
      await owner.query(
        `UPDATE app.idn_staff_user SET status = 'DISABLED', phone_hmac = $2 WHERE id = $1`,
        [disabled.staffUserId, crypto.blindIndex('PHONE', disabledPhone)],
      );
      const before = (await owner.query(`SELECT count(*)::int AS n FROM app.idn_otp_challenge`))
        .rows[0] as { n: number };
      adapter.clear();
      for (const phone of [newPhone(), disabledPhone]) {
        const started = Date.now();
        const res = await otp(phone).expect(200);
        expect(Date.now() - started).toBeGreaterThanOrEqual(MIN_MS - 5);
        expect(Object.keys(res.body as object).sort()).toEqual(['challengeId', 'expiresAt']);
        expect((res.body as { expiresAt: string }).expiresAt).toBe(
          new Date(clock.now().getTime() + 5 * 60_000).toISOString(),
        );
        // A repeat inside the cooldown is refused like a known number's.
        await otp(phone).expect(429);
        // Verifying the made-up challenge fails like an unknown one.
        const fake = (res.body as { challengeId: string }).challengeId;
        expect(
          (
            (await verify({ challengeId: fake, code: '123456', totp: '123456' }).expect(401))
              .body as {
              code: string;
            }
          ).code,
        ).toBe('OTP_INVALID');
      }
      expect(adapter.sends).toHaveLength(0);
      const after = (await owner.query(`SELECT count(*)::int AS n FROM app.idn_otp_challenge`))
        .rows[0] as { n: number };
      expect(after.n).toBe(before.n);
      // A known number is padded as well.
      clock.advance(31_000);
      const started = Date.now();
      await otp(adminA.phone).expect(200);
      expect(Date.now() - started).toBeGreaterThanOrEqual(MIN_MS - 5);
    });

    it('T-STF-01: wrong TOTP → TOTP_INVALID, OTP not consumed, one attempt counted; then OTP + TOTP → session; a replayed step → TOTP_INVALID', async () => {
      clock.advance(31_000);
      const { challengeId } = (await otp(adminA.phone).expect(200)).body as {
        challengeId: string;
      };
      const code = codeFor(adminA.phone);
      const good = totpCodeAt(adminA.secret, clock.now());
      const wrong = good === '000000' ? '000001' : '000000';
      const bad = await verify({ challengeId, code, totp: wrong }).expect(401);
      expect((bad.body as { code: string }).code).toBe('TOTP_INVALID');
      expect(staffCookieOf(bad)).toBeUndefined();
      // Missing TOTP once enrolled: also TOTP_INVALID, also counted.
      expect(
        ((await verify({ challengeId, code }).expect(401)).body as { code: string }).code,
      ).toBe('TOTP_INVALID');
      const challenge = (
        await owner.query<{ attempts: number; consumed_at: Date | null }>(
          `SELECT attempts, consumed_at FROM app.idn_otp_challenge WHERE id = $1`,
          [challengeId],
        )
      ).rows[0];
      expect(challenge).toEqual({ attempts: 2, consumed_at: null });
      const failures = await audits('STAFF_LOGIN_FAILED', adminA.staffUserId);
      expect(failures.slice(-2).map((f) => f.reason_code)).toEqual([
        'TOTP_INVALID',
        'TOTP_INVALID',
      ]);
      expect(
        await owner.query(
          `SELECT 1 FROM app.idn_session WHERE staff_user_id = $1 AND created_at = $2`,
          [adminA.staffUserId, clock.now()],
        ),
      ).toMatchObject({ rowCount: 0 });

      // Both factors right → session.
      await verify({ challengeId, code, totp: good }).expect(200);

      // The same step again (a new OTP, the old authenticator code): replay → refused.
      clock.advance(30_000);
      const second = (await otp(adminA.phone).expect(200)).body as { challengeId: string };
      const replay = await verify({
        challengeId: second.challengeId,
        code: codeFor(adminA.phone),
        totp: good,
      }).expect(401);
      expect((replay.body as { code: string }).code).toBe('TOTP_INVALID');
    });

    it('a wrong OTP is audited as a failure with actor SYSTEM (no staff member known yet)', async () => {
      clock.advance(31_000);
      const { challengeId } = (await otp(adminB.phone).expect(200)).body as {
        challengeId: string;
      };
      const code = codeFor(adminB.phone);
      const res = await verify({
        challengeId,
        code: code === '000000' ? '000001' : '000000',
        totp: totpCodeAt(adminB.secret, clock.now()),
      }).expect(401);
      expect((res.body as { code: string }).code).toBe('OTP_INVALID');
      const [failure] = (await audits('STAFF_LOGIN_FAILED', challengeId)).slice(-1);
      expect(failure).toMatchObject({
        actor_type: 'SYSTEM',
        entity_type: 'idn_otp_challenge',
        reason_code: 'OTP_INVALID',
      });
    });

    it('totp:staff: the sixth TOTP check in 15 minutes → 429', async () => {
      clock.advance(31_000);
      const { challengeId } = (await otp(adminB.phone).expect(200)).body as {
        challengeId: string;
      };
      for (let i = 0; i < 4; i++) {
        await verify({ challengeId, code: codeFor(adminB.phone), totp: '000000' });
      }
      // The fifth check locks the OTP (5 attempts); the sixth TOTP check is over the bucket.
      await verify({ challengeId, code: codeFor(adminB.phone), totp: '000000' });
      await verify({ challengeId, code: codeFor(adminB.phone), totp: '000000' }).expect(429);
    });
  });

  describe('staff sessions (§6.2, §11.2)', () => {
    it('GET /admin/me: name and roles; a user token there → 401', async () => {
      const a = await signIn(adminA);
      const me = await call('get', '/api/v1/admin/me', a.accessToken).expect(200);
      expect(me.body).toEqual({
        id: adminA.staffUserId,
        name: adminA.name,
        roles: ['SENIOR_ADMIN'],
      });
      await call('get', '/api/v1/admin/me', undefined).expect(401);
    });

    it('refresh rotates gp_srt and re-reads roles; T-SEC-01: a foreign Origin → 401; logout clears it', async () => {
      const a = await signIn(adminA);
      await request(server)
        .post('/api/v1/admin/auth/refresh')
        .set('Cookie', a.cookie)
        .set('Origin', 'https://evil.example')
        .send()
        .expect(401);
      // The user refresh route never accepts a staff session.
      await request(server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', `gp_rt=${a.cookie.slice('gp_srt='.length)}`)
        .send()
        .expect(401);
      const res = await request(server)
        .post('/api/v1/admin/auth/refresh')
        .set('Cookie', a.cookie)
        .send()
        .expect(200);
      const rotated = staffCookieOf(res);
      expect(rotated?.pair).not.toBe(a.cookie);
      const token = (res.body as { accessToken: string }).accessToken;
      expect(claimsOf(token)).toMatchObject({ typ: 'staff', roles: ['SENIOR_ADMIN'] });

      // T-SEC-01: a staff mutation with cookies only → 401.
      await request(server)
        .post('/api/v1/admin/auth/logout')
        .set('Cookie', rotated?.pair ?? '')
        .set('Idempotency-Key', randomUUID())
        .send()
        .expect(401);
      const out = await call('post', '/api/v1/admin/auth/logout', token).expect(204);
      expect(staffCookieOf(out)?.header).toMatch(
        /^gp_srt=; Max-Age=0; Path=\/api\/v1\/admin\/auth\/refresh;/,
      );
      await call('get', '/api/v1/admin/me', token).expect(401);
    });

    it('T-STF-02: no activity for CFG-STAFF-SESSION-IDLE → 401; activity slides it', async () => {
      const b = await signIn(adminB);
      clock.advance(20 * 60_000);
      await call('get', '/api/v1/admin/me', (await refreshed(b)).accessToken).expect(200);
      clock.advance(20 * 60_000);
      const fresh = await refreshed(b);
      await call('get', '/api/v1/admin/me', fresh.accessToken).expect(200);
      clock.advance(STAFF_IDLE_MIN * 60_000);
      await call('get', '/api/v1/admin/me', fresh.accessToken).expect(401);
    });
  });

  /** A new access token for the same session family (refresh), so long waits do not outlive the 10-min token. */
  let current = new Map<string, string>();
  async function refreshed(s: StaffSignedIn): Promise<StaffSignedIn> {
    const cookie = current.get(s.staffUserId) ?? s.cookie;
    const res = await request(server)
      .post('/api/v1/admin/auth/refresh')
      .set('Cookie', cookie)
      .send()
      .expect(200);
    const next = staffCookieOf(res)?.pair ?? '';
    current = new Map(current).set(s.staffUserId, next);
    return {
      accessToken: (res.body as { accessToken: string }).accessToken,
      cookie: next,
      staffUserId: s.staffUserId,
    };
  }

  describe('staff commands and approvals (§6.4, §6.5, OP-13, OP-15)', () => {
    it('T-STF-06 STAFF_CREATE: an ACTIVE account with no roles, one audit row with masked after; a number in use → 409', async () => {
      const a = await signIn(adminA);
      const res = await call('post', '/api/v1/admin/staff', a.accessToken, {
        name: opsC.name,
        phone: opsC.phone,
        reason: 'NEW_HIRE',
      }).expect(201);
      opsC.staffUserId = (res.body as { staffUserId: string }).staffUserId;
      const row = await staffRow(opsC.staffUserId);
      expect(row).toMatchObject({ name: opsC.name, status: 'ACTIVE', totp_secret_enc: null });
      expect(
        (
          await crypto.decrypt(
            row?.phone_enc ?? Buffer.alloc(0),
            `idn_staff_user.phone_enc:${opsC.staffUserId}`,
          )
        ).toString(),
      ).toBe(opsC.phone);
      expect(await grantsOf(opsC.staffUserId)).toEqual([]);
      const rows = await audits('STAFF_CREATE', opsC.staffUserId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actor_type: 'STAFF',
        actor_id: adminA.staffUserId,
        reason_code: 'NEW_HIRE',
        before: null,
        after: {
          staffUserId: opsC.staffUserId,
          status: 'ACTIVE',
          roles: [],
          phoneLast4: opsC.phone.slice(-4),
        },
      });
      const dup = await call('post', '/api/v1/admin/staff', a.accessToken, {
        name: 'Someone Else',
        phone: opsC.phone,
        reason: 'NEW_HIRE',
      }).expect(409);
      expect((dup.body as { code: string }).code).toBe('STATE_CONFLICT');
      // Reasons are codes, never free text.
      await call('post', '/api/v1/admin/staff', a.accessToken, {
        name: 'Someone Else',
        phone: newPhone(),
        reason: 'hired because Ravi asked',
      }).expect(400);
    });

    it('T-STF-04: a grant proposed by A and approved by B → a grant row with both ids; A approving → 403 + AUTHZ_DENIED', async () => {
      const a = await signIn(adminA);
      const b = await signIn(adminB);
      const approvalId = await proposeGrant(a, opsC.staffUserId, 'OPS');
      expect(await approvalRow(approvalId)).toMatchObject({
        command: 'STAFF_ROLE_GRANT',
        payload: {
          targetType: 'idn_staff_user',
          targetId: opsC.staffUserId,
          data: { staffUserId: opsC.staffUserId, role: 'OPS' },
        },
        reason: 'NEW_HIRE',
        status: 'PENDING',
        proposed_by_staff_id: adminA.staffUserId,
        decided_by_staff_id: null,
        expires_at: new Date(clock.now().getTime() + 24 * HOUR_MS),
      });
      expect(await grantsOf(opsC.staffUserId)).toEqual([]);

      // B sees it in the queue.
      const list = await call('get', '/api/v1/admin/approvals', b.accessToken).expect(200);
      expect((list.body as { items: { id: string }[] }).items.map((i) => i.id)).toContain(
        approvalId,
      );

      const denied = await call(
        'post',
        `/api/v1/admin/approvals/${approvalId}/approve`,
        a.accessToken,
      ).expect(403);
      expect((denied.body as { code: string }).code).toBe('FORBIDDEN');
      const deniedRows = (await audits('AUTHZ_DENIED')).filter(
        (r) => r.actor_id === adminA.staffUserId,
      );
      expect(deniedRows.at(-1)).toMatchObject({ note: 'STAFF_ROLE_GRANT' });
      expect((await approvalRow(approvalId))?.status).toBe('PENDING');

      await call('post', `/api/v1/admin/approvals/${approvalId}/approve`, b.accessToken).expect(
        204,
      );
      expect(await grantsOf(opsC.staffUserId)).toEqual([
        {
          role: 'OPS',
          granted_by: adminA.staffUserId,
          approved_by: adminB.staffUserId,
          approval_id: approvalId,
          revoked_at: null,
          revoked_by: null,
        },
      ]);
      expect(await approvalRow(approvalId)).toMatchObject({
        status: 'APPROVED',
        decided_by_staff_id: adminB.staffUserId,
        decided_at: clock.now(),
        executed_at: clock.now(),
      });
      // T-STF-06: one STAFF_ROLE_GRANT row in the approver's transaction; the kernel's proposal and execution rows.
      const grantAudit = await audits('STAFF_ROLE_GRANT', opsC.staffUserId);
      expect(grantAudit).toHaveLength(1);
      expect(grantAudit[0]).toMatchObject({
        actor_id: adminB.staffUserId,
        reason_code: 'NEW_HIRE',
        before: { roles: [] },
        after: { roles: ['OPS'], grantedBy: adminA.staffUserId, approvedBy: adminB.staffUserId },
      });
      expect(await audits('APPROVAL_PROPOSED:STAFF_ROLE_GRANT', opsC.staffUserId)).toHaveLength(1);
      expect(await audits('APPROVAL_EXECUTED:STAFF_ROLE_GRANT', opsC.staffUserId)).toHaveLength(1);

      // Executed once; already granted → a new proposal is refused.
      await call('post', `/api/v1/admin/approvals/${approvalId}/approve`, b.accessToken).expect(
        404,
      );
      const again = await call(
        'post',
        `/api/v1/admin/staff/${opsC.staffUserId}/role-grants`,
        a.accessToken,
        {
          role: 'OPS',
          reason: 'NEW_HIRE',
        },
      ).expect(409);
      expect((again.body as { code: string }).code).toBe('STATE_CONFLICT');
      await call('post', `/api/v1/admin/staff/${randomUUID()}/role-grants`, a.accessToken, {
        role: 'OPS',
        reason: 'NEW_HIRE',
      }).expect(404);
    });

    it('T-STF-03: without an authenticator the OTP gives TOTP_ENROLMENT_REQUIRED; the first code confirms it; the step token works once', async () => {
      clock.advance(31_000);
      const { challengeId } = (await otp(opsC.phone).expect(200)).body as { challengeId: string };
      const res = await verify({ challengeId, code: codeFor(opsC.phone) }).expect(200);
      const body = res.body as { result: string; stepToken: string; otpauthUri: string };
      expect(body.result).toBe('TOTP_ENROLMENT_REQUIRED');
      expect(staffCookieOf(res)).toBeUndefined();
      const secret = secretOf(body.otpauthUri);
      const row = await staffRow(opsC.staffUserId);
      expect(row?.totp_enrolled_at).toBeNull();
      expect(
        await crypto.decrypt(
          row?.totp_secret_enc ?? Buffer.alloc(0),
          `idn_staff_user.totp_secret_enc:${opsC.staffUserId}`,
        ),
      ).toEqual(secret);
      // The OTP was consumed.
      expect(
        (
          (await verify({ challengeId, code: codeFor(opsC.phone) }).expect(409)).body as {
            code: string;
          }
        ).code,
      ).toBe('OTP_ALREADY_USED');
      expect(await audits('STAFF_TOTP_ENROLMENT_STARTED', opsC.staffUserId)).toHaveLength(1);

      const enrol = (totp: string) =>
        request(server)
          .post('/api/v1/admin/auth/totp-enrolment')
          .send({ stepToken: body.stepToken, totp });
      const now = totpCodeAt(secret, clock.now());
      expect(
        ((await enrol(now === '000000' ? '000001' : '000000').expect(401)).body as { code: string })
          .code,
      ).toBe('TOTP_INVALID');
      const ok = await enrol(now).expect(200);
      expect(claimsOf((ok.body as { accessToken: string }).accessToken)).toMatchObject({
        typ: 'staff',
        sub: opsC.staffUserId,
        roles: ['OPS'],
      });
      expect(staffCookieOf(ok)).toBeDefined();
      expect((await staffRow(opsC.staffUserId))?.totp_enrolled_at).toEqual(clock.now());
      // Used: the same step token again → 401.
      clock.advance(30_000);
      await enrol(totpCodeAt(secret, clock.now())).expect(401);
      // A bad step token → 401.
      await request(server)
        .post('/api/v1/admin/auth/totp-enrolment')
        .send({ stepToken: 'x.y.z', totp: '123456' })
        .expect(401);
      Object.assign(opsC, { secret });
    });

    it('T-STF-05: the authorisation matrix over every access staff command — a role without permission → 403 and AUTHZ_DENIED', async () => {
      const ACCESS_COMMANDS: readonly StaffCommandName[] = [
        'STAFF_CREATE',
        'STAFF_ROLE_GRANT',
        'STAFF_ROLE_REVOKE',
      ];
      const routeOf = (command: StaffCommandName): [string, Record<string, unknown>] => {
        switch (command) {
          case 'STAFF_CREATE':
            return [
              '/api/v1/admin/staff',
              { name: 'Matrix New', phone: newPhone(), reason: 'NEW_HIRE' },
            ];
          case 'STAFF_ROLE_GRANT':
            return [
              `/api/v1/admin/staff/${opsC.staffUserId}/role-grants`,
              { role: 'FINANCE', reason: 'NEW_HIRE' },
            ];
          case 'STAFF_ROLE_REVOKE':
            return [
              `/api/v1/admin/staff/${opsC.staffUserId}/role-grants/OPS/revoke`,
              { reason: 'ROLE_CHANGE' },
            ];
          default:
            throw new Error(`no route for ${command}`);
        }
      };
      for (const command of ACCESS_COMMANDS) {
        const permitted: readonly StaffRole[] = STAFF_COMMANDS[command].roles;
        for (const role of STAFF_ROLES.filter((r) => !permitted.includes(r))) {
          const actor = await staffWithRoles([role]);
          const [path, body] = routeOf(command);
          const res = await call('post', path, actor.accessToken, body).expect(403);
          expect((res.body as { code: string }).code, `${command} as ${role}`).toBe('FORBIDDEN');
          const rows = (await audits('AUTHZ_DENIED')).filter(
            (r) => r.actor_id === actor.staffUserId,
          );
          expect(rows, `${command} as ${role}`).toHaveLength(1);
          expect(rows[0]).toMatchObject({ note: command, after: { command, roles: [role] } });
        }
      }
      // Approving a two-person command also needs a permitted role.
      const a = await signIn(adminA);
      const approvalId = await proposeGrant(a, opsC.staffUserId, 'SUPPORT');
      const ops = await staffWithRoles(['OPS']);
      await call('post', `/api/v1/admin/approvals/${approvalId}/approve`, ops.accessToken).expect(
        403,
      );
      expect(
        (await audits('AUTHZ_DENIED')).filter((r) => r.actor_id === ops.staffUserId)[0],
      ).toMatchObject({
        note: 'STAFF_ROLE_GRANT',
      });
      // An OPS member sees no approvals they could decide.
      const list = await call('get', '/api/v1/admin/approvals', ops.accessToken).expect(200);
      expect(list.body).toEqual({ items: [] });
      // Reject (B): nothing executes.
      const b = await signIn(adminB);
      await call('post', `/api/v1/admin/approvals/${approvalId}/reject`, a.accessToken).expect(403);
      await call('post', `/api/v1/admin/approvals/${approvalId}/reject`, b.accessToken).expect(204);
      expect(await approvalRow(approvalId)).toMatchObject({
        status: 'REJECTED',
        decided_by_staff_id: adminB.staffUserId,
        executed_at: null,
      });
      expect(await audits('APPROVAL_REJECTED:STAFF_ROLE_GRANT', opsC.staffUserId)).toHaveLength(1);
      expect((await grantsOf(opsC.staffUserId)).map((g) => g.role)).toEqual(['OPS']);
      await call('post', `/api/v1/admin/approvals/${approvalId}/approve`, b.accessToken).expect(
        404,
      );
      await call('post', `/api/v1/admin/approvals/not-a-uuid/approve`, b.accessToken).expect(404);
    });

    it('an expired approval is set to EXPIRED when read and cannot be approved', async () => {
      const a = await signIn(adminA);
      const b = await signIn(adminB);
      const first = await proposeGrant(a, opsC.staffUserId, 'FINANCE');
      await owner.query(`UPDATE app.adm_pending_approval SET expires_at = $2 WHERE id = $1`, [
        first,
        clock.now(),
      ]);
      await call('post', `/api/v1/admin/approvals/${first}/approve`, b.accessToken).expect(404);
      expect((await approvalRow(first))?.status).toBe('EXPIRED');
      // The list also marks due ones.
      const second = await proposeGrant(a, opsC.staffUserId, 'FINANCE');
      await owner.query(`UPDATE app.adm_pending_approval SET expires_at = $2 WHERE id = $1`, [
        second,
        clock.now(),
      ]);
      const list = await call('get', '/api/v1/admin/approvals', b.accessToken).expect(200);
      expect((list.body as { items: { id: string }[] }).items.map((i) => i.id)).not.toContain(
        second,
      );
      expect((await approvalRow(second))?.status).toBe('EXPIRED');
      expect((await grantsOf(opsC.staffUserId)).map((g) => g.role)).toEqual(['OPS']);
    });

    it("T-STF-04: a revoke approved by a second administrator ends the grant and revokes the person's sessions (ADMIN)", async () => {
      const c = await signIn(opsC as unknown as Person);
      await call('get', '/api/v1/admin/me', c.accessToken).expect(200);
      const a = await signIn(adminA);
      const b = await signIn(adminB);
      await call(
        'post',
        `/api/v1/admin/staff/${opsC.staffUserId}/role-grants/FINANCE/revoke`,
        a.accessToken,
        {
          reason: 'ROLE_CHANGE',
        },
      ).expect(404);
      const res = await call(
        'post',
        `/api/v1/admin/staff/${opsC.staffUserId}/role-grants/OPS/revoke`,
        a.accessToken,
        { reason: 'ROLE_CHANGE' },
      ).expect(202);
      const { approvalId } = res.body as { approvalId: string };
      await call('get', '/api/v1/admin/me', c.accessToken).expect(200);
      await call('post', `/api/v1/admin/approvals/${approvalId}/approve`, b.accessToken).expect(
        204,
      );
      const [grant] = await grantsOf(opsC.staffUserId);
      expect(grant).toMatchObject({
        role: 'OPS',
        revoked_at: clock.now(),
        revoked_by: adminA.staffUserId,
      });
      // Staff sessions are read directly: refused at once (§6.2).
      await call('get', '/api/v1/admin/me', c.accessToken).expect(401);
      const sessions = await owner.query<{ revoke_reason: string | null }>(
        `SELECT revoke_reason FROM app.idn_session WHERE staff_user_id = $1`,
        [opsC.staffUserId],
      );
      expect(sessions.rows.length).toBeGreaterThan(0);
      expect(new Set(sessions.rows.map((r) => r.revoke_reason))).toEqual(new Set(['ADMIN']));
      const [audit] = await audits('STAFF_ROLE_REVOKE', opsC.staffUserId);
      expect(audit).toMatchObject({
        actor_id: adminB.staffUserId,
        reason_code: 'ROLE_CHANGE',
        before: { roles: ['OPS'] },
        after: { roles: [], revokedBy: adminA.staffUserId, approvedBy: adminB.staffUserId },
      });
    });

    it('a senior-administrator removal that would leave fewer than two is refused', async () => {
      const a = await signIn(adminA);
      const res = await call(
        'post',
        `/api/v1/admin/staff/${adminB.staffUserId}/role-grants/SENIOR_ADMIN/revoke`,
        a.accessToken,
        { reason: 'ROLE_CHANGE' },
      ).expect(409);
      expect(res.body).toMatchObject({ code: 'STATE_CONFLICT' });
    });

    it('T-STF-03: enrolment outside the window after the first grant is refused (OP-14 (a)); no grant → refused', async () => {
      const a = await signIn(adminA);
      const b = await signIn(adminB);
      const phone = newPhone();
      const created = await call('post', '/api/v1/admin/staff', a.accessToken, {
        name: 'Late Enroller',
        phone,
        reason: 'NEW_HIRE',
      }).expect(201);
      const id = (created.body as { staffUserId: string }).staffUserId;

      // No role yet: no enrolment.
      clock.advance(31_000);
      let challenge = (await otp(phone).expect(200)).body as { challengeId: string };
      expect(
        (
          (await verify({ challengeId: challenge.challengeId, code: codeFor(phone) }).expect(403))
            .body as { code: string }
        ).code,
      ).toBe('FORBIDDEN');

      const approvalId = await proposeGrant(a, id, 'SUPPORT');
      await call('post', `/api/v1/admin/approvals/${approvalId}/approve`, b.accessToken).expect(
        204,
      );
      clock.advance(72 * HOUR_MS + 60_000);
      challenge = (await otp(phone).expect(200)).body as { challengeId: string };
      const res = await verify({ challengeId: challenge.challengeId, code: codeFor(phone) }).expect(
        403,
      );
      expect((res.body as { code: string }).code).toBe('FORBIDDEN');
      expect((await staffRow(id))?.totp_secret_enc).toBeNull();
      const failures = await audits('STAFF_LOGIN_FAILED', id);
      expect(failures.at(-1)).toMatchObject({
        actor_type: 'STAFF',
        reason_code: 'TOTP_ENROLMENT_WINDOW',
      });
    });
  });

  describe('registration and privacy', () => {
    it('orphan checks for adm_pending_approval and staff references are registered and find nothing', async () => {
      const checks = app.get(OrphanChecks);
      expect(checks.names()).toEqual(
        expect.arrayContaining([
          'backoffice.staff-grant-approval',
          'backoffice.switch-approval',
          'backoffice.switch-change-approval',
          'access.switch-staff',
          'access.switch-change-staff',
          'access.messaging-incident-staff',
        ]),
      );
      expect(await checks.run()).toEqual([]);
    });

    it('T-DB-ACC-01: logs contain no staff number, OTP code or TOTP secret', () => {
      const text = logs.text();
      for (const person of [adminA, adminB, opsC]) {
        expect(text).not.toContain(person.phone.slice(3));
      }
      for (const send of adapter.sends) expect(text).not.toContain(`"${send.code}"`);
      expect(text).not.toContain('otpauth://');
      expect(text).not.toContain(adminA.secret.toString('hex'));
    });
  });
});

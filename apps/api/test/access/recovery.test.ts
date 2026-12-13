// Recovery, recycled numbers, phone change, suspend and reinstate (Plan P2-08; access spec §4.3, §9, §11.1, §13.1,
// §17: T-REC-01 … T-REC-06, the suspension, phone-change and recovery parts of T-SES-04, T-RST-05, the reinstatement
// part of T-RST-08, T-STF-06 for USER_SUSPEND and USER_REINSTATE, and the new number of T-DB-ACC-01). Runs the HTTP
// app as api_rw on a migrated database with a fake messaging adapter, the Stage A KYC stub and a test clock.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import {
  type Actor,
  LEGAL_DOCUMENTS,
  OTP_REQUEST_MIN_MS,
  type StaffRole,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { Sessions } from '../../src/modules/access/application/sessions.js';
import { Tokens } from '../../src/modules/access/application/tokens.js';
import { AccessAccounts } from '../../src/modules/access/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeKycProvider } from '../support/fake-kyc';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';

const COOLDOWN_S = 30; // CFG-OTP-RESEND-COOLDOWN
const DAY_MS = 24 * 60 * 60 * 1000;
const RECYCLED_DAYS = 90; // CFG-RECYCLED-NUMBER-DAYS
const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const KYC_PURPOSE = LEGAL_DOCUMENTS.KYC_PURPOSE.current;

interface SignedIn {
  phone: string;
  userId: string;
  token: string;
  cookie: string;
}

interface Staff {
  id: string;
  roles: StaffRole[];
  token: string;
  actor: Actor;
}

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

function refreshCookieOf(res: request.Response): string | undefined {
  return ([] as string[])
    .concat((res.headers['set-cookie'] as string[] | string | undefined) ?? [])
    .find((c) => c.startsWith('gp_rt='));
}

describe('access recovery, recycled numbers, phone change, suspend (P2-08)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let crypto: Crypto;
  let accounts: AccessAccounts;
  const messaging = new FakeMessagingAdapter();
  const clock = new TestClock('2026-12-12T06:00:00.000Z');
  const kyc = new FakeKycProvider(clock);
  const logs = captureLogs();
  const phonesUsed: string[] = [];

  let seq = 0;
  const newPhone = (): string => {
    const phone = `+9197${String(++seq).padStart(8, '0')}`;
    phonesUsed.push(phone);
    return phone;
  };

  // ---- HTTP helpers --------------------------------------------------------------------------------------

  const issueLogin = async (phone: string): Promise<{ challengeId: string; code: string }> => {
    clock.advance((COOLDOWN_S + 1) * 1000);
    const res = await request(server)
      .post('/api/v1/auth/otp')
      .send({ phone, purpose: 'LOGIN', language: 'en' })
      .expect(200);
    const sent = messaging.last();
    if (sent?.to !== phone) throw new Error('no code sent');
    return { challengeId: (res.body as { challengeId: string }).challengeId, code: sent.code };
  };
  const verify = (body: Record<string, unknown>) =>
    request(server).post('/api/v1/auth/otp/verify').send(body);

  const signIn = async (phone = newPhone()): Promise<SignedIn> => {
    const { challengeId, code } = await issueLogin(phone);
    const res = await verify({ challengeId, code, phone, consent: CONSENT }).expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const cookie = refreshCookieOf(res);
    if (cookie === undefined) throw new Error('no refresh cookie');
    return {
      phone,
      userId: claimsOf(token)['sub'] as string,
      token,
      cookie: cookie.slice(0, cookie.indexOf(';')),
    };
  };

  /** A signed-in user whose KYC is VERIFIED with the stub (a face reference stored). */
  const verifiedUser = async (phone = newPhone()): Promise<SignedIn> => {
    const s = await signIn(phone);
    clock.advance(1000);
    const started = await request(server)
      .post('/api/v1/kyc/sessions')
      .set('Authorization', `Bearer ${s.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ method: 'DIGILOCKER', kycPurposeVersion: KYC_PURPOSE })
      .expect(201);
    clock.advance(1000);
    await request(server)
      .post(`/api/v1/kyc/sessions/${(started.body as { attemptId: string }).attemptId}/stub-result`)
      .set('Authorization', `Bearer ${s.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ outcome: 'PASS' })
      .expect(200);
    return s;
  };

  const phoneChange = (body: Record<string, unknown>, token?: string) => {
    clock.advance((COOLDOWN_S + 1) * 1000);
    const req = request(server).post('/api/v1/auth/phone-change');
    if (token !== undefined) req.set('Authorization', `Bearer ${token}`);
    return req.send({ language: 'en', ...body });
  };

  /** Phone change or recovery up to the verify of the new number's code; returns the verify response. */
  const toVerify = async (
    newNumber: string,
    body: Record<string, unknown>,
    token?: string,
  ): Promise<request.Response> => {
    const res = await phoneChange({ newPhone: newNumber, ...body }, token).expect(200);
    const sent = messaging.last();
    if (sent?.to !== newNumber) throw new Error('no code sent to the new number');
    return verify({
      challengeId: (res.body as { challengeId: string }).challengeId,
      code: sent.code,
      phone: newNumber,
    });
  };

  const selfie = (body: Record<string, unknown>) =>
    request(server).post('/api/v1/auth/recovery/selfie').send(body);
  const stubSelfie = (stepToken: string, attemptId: string, outcome: 'MATCH' | 'NO_MATCH') =>
    request(server)
      .post('/api/v1/auth/recovery/selfie/stub-result')
      .send({ stepToken, attemptId, outcome });

  /** START, the stub outcome, SUBMIT; returns the SUBMIT response. */
  const selfieRound = async (
    stepToken: string,
    outcome: 'MATCH' | 'NO_MATCH',
    phone?: string,
  ): Promise<request.Response> => {
    const started = await selfie({ action: 'START', stepToken }).expect(200);
    const url = (started.body as { provider: { url: string } }).provider.url;
    const attemptId = new URL(url, 'http://x').searchParams.get('attemptId') ?? '';
    const chosen = await stubSelfie(stepToken, attemptId, outcome).expect(200);
    return selfie({
      action: 'SUBMIT',
      stepToken,
      providerSessionRef: (chosen.body as { providerSessionRef: string }).providerSessionRef,
      ...(phone === undefined ? {} : { phone }),
    });
  };

  const getMe = (token: string) =>
    request(server).get('/api/v1/me').set('Authorization', `Bearer ${token}`).send();

  // ---- database helpers ----------------------------------------------------------------------------------

  const userRow = async (userId: string) =>
    (
      await owner.query<{
        status: string;
        status_reason: string | null;
        phone_enc: Buffer;
        phone_hmac: Buffer;
        phone_last4: string;
        phone_changed_at: Date | null;
        last_seen_at: Date | null;
      }>(
        `SELECT status, status_reason, phone_enc, phone_hmac, phone_last4, phone_changed_at, last_seen_at
           FROM app.idn_user WHERE id = $1`,
        [userId],
      )
    ).rows[0];
  const sessionsOf = async (userId: string) =>
    (
      await owner.query<{ revoked_at: Date | null; revoke_reason: string | null }>(
        `SELECT revoked_at, revoke_reason FROM app.idn_session WHERE user_id = $1 ORDER BY created_at, id`,
        [userId],
      )
    ).rows;
  const eventsOf = async (name: string, userId: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox
          WHERE event_name = $1 AND payload->>'userId' = $2 ORDER BY created_at, id`,
        [name, userId],
      )
    ).rows.map((r) => r.payload);
  const stateEventsOf = async (userId: string) =>
    (
      await owner.query<{
        id: string;
        from_status: string | null;
        to_status: string;
        cause: string;
        actor_type: string;
        actor_id: string | null;
      }>(
        `SELECT id::text AS id, from_status, to_status, cause, actor_type, actor_id::text AS actor_id
           FROM app.idn_state_event WHERE aggregate_id = $1 ORDER BY created_at, id`,
        [userId],
      )
    ).rows;
  const audits = async (action: string, entityId: string) =>
    (
      await owner.query<{
        actor_type: string;
        actor_id: string | null;
        reason_code: string | null;
        before: unknown;
        after: unknown;
      }>(
        `SELECT actor_type, actor_id::text AS actor_id, reason_code, before, after FROM app.plt_audit_log
          WHERE action = $1 AND entity_id = $2 ORDER BY created_at, id`,
        [action, entityId],
      )
    ).rows;
  const attemptsOf = async (userId: string) =>
    (
      await owner.query<{
        id: string;
        purpose: string;
        status: string;
        context_ref: string | null;
      }>(
        `SELECT a.id::text AS id, a.purpose, a.status, a.context_ref
           FROM app.kyc_attempt a JOIN app.kyc_record k ON k.id = a.kyc_record_id
          WHERE k.user_id = $1 AND a.purpose <> 'KYC' ORDER BY a.created_at, a.id`,
        [userId],
      )
    ).rows;
  const kycStatusOf = async (userId: string) =>
    (
      await owner.query<{ status: string }>(
        `SELECT status FROM app.kyc_record WHERE user_id = $1`,
        [userId],
      )
    ).rows[0]?.status;
  const challengeOf = async (id: string) =>
    (
      await owner.query<{
        consumed_at: Date | null;
        user_id: string | null;
        context_ref: string | null;
      }>(
        `SELECT consumed_at, user_id::text AS user_id, context_ref FROM app.idn_otp_challenge WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const usersOnPhone = async (phone: string) =>
    (
      await owner.query<{ id: string }>(
        `SELECT id::text AS id FROM app.idn_user WHERE phone_hmac = $1 AND status <> 'DELETED'`,
        [crypto.blindIndex('PHONE', phone)],
      )
    ).rows.map((r) => r.id);

  /** Inactive for `days` days (`COALESCE(last_seen_at, created_at)`, §4.3). */
  const age = async (userId: string, days: number): Promise<void> => {
    const at = new Date(clock.now().getTime() - days * DAY_MS);
    await owner.query(
      `UPDATE app.idn_user SET last_seen_at = $2, created_at = LEAST(created_at, $2) WHERE id = $1`,
      [userId, at],
    );
  };

  const addStaff = async (roles: StaffRole[]): Promise<Staff> => {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac, totp_enrolled_at, totp_secret_enc)
       VALUES ($1, $2, 'Staff Tester', $3, $4, $2, $3)`,
      [id, clock.now(), Buffer.from('x'), crypto.blindIndex('PHONE', newPhone())],
    );
    for (const role of roles) {
      await owner.query(
        `INSERT INTO app.idn_staff_role_grant (id, updated_at, staff_user_id, role, granted_at)
         VALUES ($1, $2, $3, $4, $2)`,
        [randomUUID(), clock.now(), id, role],
      );
    }
    const session = await app.get(Sessions).create({ type: 'STAFF', id }, { ip: '127.0.0.1' });
    const access = await app
      .get(Tokens)
      .signAccess({ typ: 'staff', sub: id, sid: session.sessionId, roles });
    return { id, roles, token: access.token, actor: { type: 'STAFF', id, roles } };
  };

  const approve = (staff: Staff, approvalId: string) =>
    request(server)
      .post(`/api/v1/admin/approvals/${approvalId}/approve`)
      .set('Authorization', `Bearer ${staff.token}`)
      .set('Idempotency-Key', randomUUID())
      .send();

  const openRestriction = async (
    userId: string,
    reason: string,
    staffId: string,
  ): Promise<void> => {
    await owner.query(
      `INSERT INTO app.idn_restriction
         (id, created_at, updated_at, user_id, reason, opened_at, opened_by_actor_type, opened_by_actor_id)
       VALUES ($1, $2, $2, $3, $4, $2, 'STAFF', $5)`,
      [randomUUID(), clock.now(), userId, reason, staffId],
    );
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs,
      metricLines: [],
      kyc,
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    crypto = app.get(Crypto);
    accounts = app.get(AccessAccounts);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await owner.query(`DELETE FROM app.plt_rate_limit_bucket`);
    messaging.clear();
  });

  // ---------------------------------------------------------------------------------------------------------
  describe('recycled numbers (§4.3, §9.1, §9.2; PD-13, PD-42)', () => {
    it('T-REC-03: no KYC, inactive > CFG-RECYCLED-NUMBER-DAYS → personal data cleared before the session, needsProfile, event', async () => {
      const s = await signIn();
      await request(server)
        .patch('/api/v1/me')
        .set('Authorization', `Bearer ${s.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          displayFirstName: 'Asha',
          email: 'asha@example.in',
          emergencyContact: { name: 'Ravi Kumar', phone: newPhone() },
        })
        .expect(200);
      await request(server)
        .patch('/api/v1/me/preferences')
        .set('Authorization', `Bearer ${s.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({ language: 'hi' })
        .expect(200);
      await owner.query(
        `INSERT INTO app.usr_saved_recipient (id, created_at, updated_at, user_id, name_enc, phone_enc, phone_hmac)
         VALUES ($1, $2, $2, $3, '\\x01', '\\x02', '\\x03'), ($4, $2, $2, $3, '\\x01', '\\x02', '\\x04')`,
        [randomUUID(), clock.now(), s.userId, randomUUID()],
      );
      await age(s.userId, RECYCLED_DAYS + 1);

      const { challengeId, code } = await issueLogin(s.phone);
      const res = await verify({ challengeId, code, phone: s.phone }).expect(200);
      expect(res.body).toMatchObject({
        result: 'SESSION',
        isNew: false,
        needsProfile: true,
        status: 'ACTIVE',
      });
      expect(claimsOf((res.body as { accessToken: string }).accessToken)['sub']).toBe(s.userId);

      const profile = (
        await owner.query<Record<string, unknown>>(
          `SELECT display_first_name, last_name_initial, email_enc, email_hmac, email_verified_at,
                  emergency_contact_name_enc, emergency_contact_phone_enc, language
             FROM app.usr_profile WHERE user_id = $1`,
          [s.userId],
        )
      ).rows[0];
      expect(profile).toEqual({
        display_first_name: null,
        last_name_initial: null,
        email_enc: null,
        email_hmac: null,
        email_verified_at: null,
        emergency_contact_name_enc: null,
        emergency_contact_phone_enc: null,
        language: 'hi',
      });
      const saved = await owner.query(`SELECT 1 FROM app.usr_saved_recipient WHERE user_id = $1`, [
        s.userId,
      ]);
      expect(saved.rowCount).toBe(0);
      expect(await eventsOf('access.user.personal_data_reset', s.userId)).toEqual([
        { userId: s.userId },
      ]);
      expect((await userRow(s.userId))?.last_seen_at).toEqual(clock.now());
      const me = await getMe((res.body as { accessToken: string }).accessToken).expect(200);
      expect(me.body).toMatchObject({ profile: { needsProfile: true, email: null } });
    });

    it('inactive exactly CFG-RECYCLED-NUMBER-DAYS (not more): an ordinary sign-in, nothing cleared', async () => {
      const s = await signIn();
      await request(server)
        .patch('/api/v1/me')
        .set('Authorization', `Bearer ${s.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({ displayFirstName: 'Meera' })
        .expect(200);
      await age(s.userId, RECYCLED_DAYS);
      // The OTP request moves the clock 31 s, so the account is just past 90 days: keep it inside by a minute.
      await owner.query(
        `UPDATE app.idn_user SET last_seen_at = last_seen_at + interval '1 minute' WHERE id = $1`,
        [s.userId],
      );
      const { challengeId, code } = await issueLogin(s.phone);
      const res = await verify({ challengeId, code, phone: s.phone }).expect(200);
      expect(res.body).toMatchObject({ result: 'SESSION', needsProfile: false });
      expect(await eventsOf('access.user.personal_data_reset', s.userId)).toEqual([]);
    });

    it('T-REC-04: with KYC → SELFIE_REQUIRED (no session); a match → session and last_seen_at; a second SUBMIT → 401', async () => {
      const s = await verifiedUser();
      await age(s.userId, RECYCLED_DAYS + 1);
      const before = (await sessionsOf(s.userId)).length;

      const { challengeId, code } = await issueLogin(s.phone);
      const res = await verify({ challengeId, code, phone: s.phone }).expect(200);
      expect(res.body).toEqual({
        result: 'SELFIE_REQUIRED',
        stepToken: expect.any(String) as unknown,
      });
      const stepToken = (res.body as { stepToken: string }).stepToken;
      expect(claimsOf(stepToken)).toMatchObject({
        typ: 'step',
        purpose: 'RECYCLED_REMATCH',
        sub: s.userId,
        chal: challengeId,
      });
      expect((await challengeOf(challengeId))?.consumed_at).not.toBeNull();
      expect(await sessionsOf(s.userId)).toHaveLength(before);
      // The step token is not an access token.
      await getMe(stepToken).expect(401);

      const started = await selfie({ action: 'START', stepToken }).expect(200);
      const url = (started.body as { provider: { url: string } }).provider.url;
      expect(url).toMatch(/^\/kyc\/selfie\?attemptId=[0-9a-f-]{36}$/);
      const attemptId = url.slice(url.indexOf('=') + 1);
      const chosen = await stubSelfie(stepToken, attemptId, 'MATCH').expect(200);
      const providerSessionRef = (chosen.body as { providerSessionRef: string }).providerSessionRef;
      const done = await selfie({ action: 'SUBMIT', stepToken, providerSessionRef }).expect(200);
      expect(done.body).toMatchObject({
        result: 'SESSION',
        isNew: false,
        needsProfile: false,
        status: 'ACTIVE',
      });
      expect(refreshCookieOf(done)).toBeDefined();
      const token = (done.body as { accessToken: string }).accessToken;
      expect(claimsOf(token)['sub']).toBe(s.userId);
      await getMe(token).expect(200);
      expect(await sessionsOf(s.userId)).toHaveLength(before + 1);
      expect((await userRow(s.userId))?.last_seen_at).toEqual(clock.now());
      expect(await attemptsOf(s.userId)).toEqual([
        {
          id: attemptId,
          purpose: 'RECYCLED_REMATCH',
          status: 'PASSED',
          context_ref: `step:${challengeId}`,
        },
      ]);
      expect(await kycStatusOf(s.userId)).toBe('VERIFIED');

      // One SUBMIT per step token; no new START either.
      const again = await selfie({ action: 'SUBMIT', stepToken, providerSessionRef }).expect(401);
      expect(again.body).toMatchObject({ code: 'UNAUTHENTICATED' });
      await selfie({ action: 'START', stepToken }).expect(401);
    });

    it('T-REC-04: no match → 403 SELFIE_MISMATCH, no session, access.recovery.rematch_failed { NO_MATCH }; then 401', async () => {
      const s = await verifiedUser();
      await age(s.userId, RECYCLED_DAYS + 1);
      const before = (await sessionsOf(s.userId)).length;
      const { challengeId, code } = await issueLogin(s.phone);
      const stepToken = (
        (await verify({ challengeId, code, phone: s.phone }).expect(200)).body as {
          stepToken: string;
        }
      ).stepToken;

      const res = await selfieRound(stepToken, 'NO_MATCH');
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'SELFIE_MISMATCH' });
      expect(refreshCookieOf(res)).toBeUndefined();
      expect(await sessionsOf(s.userId)).toHaveLength(before);
      const [attempt] = await attemptsOf(s.userId);
      expect(attempt).toMatchObject({ purpose: 'RECYCLED_REMATCH', status: 'FAILED' });
      expect(await eventsOf('access.recovery.rematch_failed', s.userId)).toEqual([
        {
          userId: s.userId,
          kycAttemptId: attempt?.id,
          purpose: 'RECYCLED_REMATCH',
          cause: 'NO_MATCH',
        },
      ]);
      await selfie({ action: 'START', stepToken }).expect(401);
    });
  });

  // ---------------------------------------------------------------------------------------------------------
  describe('POST /auth/phone-change (§9.3 step 1, OP-10)', () => {
    it('constant response: a known and an unknown old number get the same body, after at least OTP_REQUEST_MIN_MS', async () => {
      const known = await signIn();
      const bodies: Record<string, unknown>[] = [];
      for (const oldPhone of [known.phone, newPhone()]) {
        const target = newPhone();
        const started = performance.now();
        const res = await phoneChange({ oldPhone, newPhone: target }).expect(200);
        expect(performance.now() - started).toBeGreaterThanOrEqual(OTP_REQUEST_MIN_MS - 5);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(messaging.last()?.to).toBe(target);
        bodies.push(res.body as Record<string, unknown>);
        const challenge = await challengeOf((res.body as { challengeId: string }).challengeId);
        expect(challenge?.context_ref).toBe(
          `new_phone_hmac:${crypto.blindIndex('PHONE', target).toString('hex')}`,
        );
        expect(challenge?.user_id).toBe(oldPhone === known.phone ? known.userId : null);
      }
      expect(Object.keys(bodies[0] ?? {}).sort()).toEqual(Object.keys(bodies[1] ?? {}).sort());
      expect(Object.keys(bodies[0] ?? {}).sort()).toEqual([
        'challengeId',
        'expiresAt',
        'resendAfterSeconds',
      ]);
    });

    it('validation: oldPhone required logged out, refused signed in; the same number twice; a bad token → 401', async () => {
      const s = await signIn();
      const sent = messaging.sends.length;
      const cases: [Record<string, unknown>, string | undefined, string, string][] = [
        [{ newPhone: newPhone() }, undefined, 'oldPhone', 'required'],
        [{ newPhone: s.phone, oldPhone: s.phone }, undefined, 'newPhone', 'same_as_old'],
        [{ newPhone: newPhone(), oldPhone: newPhone() }, s.token, 'oldPhone', 'not_allowed'],
        [{ newPhone: s.phone }, s.token, 'newPhone', 'same_as_current'],
      ];
      for (const [body, token, path, code] of cases) {
        const res = await phoneChange(body, token).expect(400);
        expect(res.body).toMatchObject({ code: 'VALIDATION_FAILED', errors: [{ path, code }] });
      }
      await phoneChange({ newPhone: newPhone() }, 'not-a-token').expect(401);
      expect(messaging.sends).toHaveLength(sent);
    });

    it('signed in while SUSPENDED → 403 ACCOUNT_SUSPENDED, no code', async () => {
      const s = await signIn();
      await owner.query(
        `UPDATE app.idn_user SET status = 'SUSPENDED', status_reason = 'STAFF' WHERE id = $1`,
        [s.userId],
      );
      const sent = messaging.sends.length;
      const res = await phoneChange({ newPhone: newPhone() }, s.token).expect(403);
      expect(res.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
      expect(messaging.sends).toHaveLength(sent);
    });
  });

  // ---------------------------------------------------------------------------------------------------------
  describe('phone change and recovery (§9.3; AUTH-004, PD-45)', () => {
    for (const mode of ['recovery', 'phone change'] as const) {
      const purpose = mode === 'recovery' ? 'RECOVERY_REMATCH' : 'PHONE_CHANGE_REMATCH';
      const reason = mode === 'recovery' ? 'RECOVERY' : 'PHONE_CHANGE';

      it(`T-REC-02 + T-SES-04 (${mode}): a match → number replaced, phone_changed_at, every session revoked (${reason}), KYC still VERIFIED`, async () => {
        const s = await verifiedUser();
        const second = await signIn(s.phone);
        const target = newPhone();
        const res = await toVerify(
          target,
          mode === 'recovery' ? { oldPhone: s.phone } : {},
          mode === 'recovery' ? undefined : s.token,
        );
        expect(res.status).toBe(200);
        expect(res.body).toEqual({
          result: 'SELFIE_REQUIRED',
          stepToken: expect.any(String) as unknown,
        });
        const stepToken = (res.body as { stepToken: string }).stepToken;
        expect(claimsOf(stepToken)).toMatchObject({ purpose, sub: s.userId });

        const done = await selfieRound(stepToken, 'MATCH', target);
        expect(done.status).toBe(200);
        expect(done.body).toEqual({ result: 'PHONE_CHANGED' });
        expect(refreshCookieOf(done)).toMatch(/Max-Age=0/);

        const user = await userRow(s.userId);
        expect(user?.phone_hmac).toEqual(crypto.blindIndex('PHONE', target));
        expect(user?.phone_last4).toBe(target.slice(-4));
        expect(
          (
            await crypto.decrypt(
              user?.phone_enc ?? Buffer.alloc(0),
              `idn_user.phone_enc:${s.userId}`,
            )
          ).toString('utf8'),
        ).toBe(target);
        // T-DB-ACC-01: the number is stored only as ciphertext.
        expect(user?.phone_enc.includes(Buffer.from(target.slice(3)))).toBe(false);
        expect(user?.phone_changed_at).toEqual(clock.now());
        const revoked = await sessionsOf(s.userId);
        expect(revoked.length).toBeGreaterThanOrEqual(2);
        expect(revoked.every((r) => r.revoked_at !== null && r.revoke_reason === reason)).toBe(
          true,
        );
        await getMe(s.token).expect(401);
        await getMe(second.token).expect(401);
        await request(server).post('/api/v1/auth/refresh').set('Cookie', second.cookie).expect(401);

        // PD-45: KYC unchanged, no re-verification.
        expect(await kycStatusOf(s.userId)).toBe('VERIFIED');
        expect(await eventsOf('access.kyc.reverify_required', s.userId)).toEqual([]);
        expect(await eventsOf('access.recovery.rematch_failed', s.userId)).toEqual([]);
        expect((await attemptsOf(s.userId)).map((a) => [a.purpose, a.status])).toEqual([
          [purpose, 'PASSED'],
        ]);

        // The new number signs in to the same account; the old number is free again.
        const { challengeId, code } = await issueLogin(target);
        const login = await verify({ challengeId, code, phone: target }).expect(200);
        expect(claimsOf((login.body as { accessToken: string }).accessToken)['sub']).toBe(s.userId);
        expect(await usersOnPhone(s.phone)).toEqual([]);
      });

      it(`T-REC-01 (${mode}): no match → SELFIE_MISMATCH, number unchanged, sessions kept, rematch_failed { NO_MATCH }`, async () => {
        const s = await verifiedUser();
        const target = newPhone();
        const res = await toVerify(
          target,
          mode === 'recovery' ? { oldPhone: s.phone } : {},
          mode === 'recovery' ? undefined : s.token,
        );
        const stepToken = (res.body as { stepToken: string }).stepToken;
        const done = await selfieRound(stepToken, 'NO_MATCH', target);
        expect(done.status).toBe(403);
        expect(done.body).toMatchObject({ code: 'SELFIE_MISMATCH' });

        const user = await userRow(s.userId);
        expect(user?.phone_hmac).toEqual(crypto.blindIndex('PHONE', s.phone));
        expect(user?.phone_changed_at).toBeNull();
        expect((await sessionsOf(s.userId)).every((r) => r.revoked_at === null)).toBe(true);
        await getMe(s.token).expect(200);
        const [attempt] = await attemptsOf(s.userId);
        expect(await eventsOf('access.recovery.rematch_failed', s.userId)).toEqual([
          { userId: s.userId, kycAttemptId: attempt?.id, purpose, cause: 'NO_MATCH' },
        ]);
        // One SUBMIT per step token.
        await selfie({ action: 'START', stepToken }).expect(401);
      });

      it(`T-REC-05 (${mode}): no KYC on file → SUPPORT_NEEDED, rematch_failed { NO_KYC_ON_FILE }, number unchanged`, async () => {
        const s = await signIn();
        const target = newPhone();
        const res = await toVerify(
          target,
          mode === 'recovery' ? { oldPhone: s.phone } : {},
          mode === 'recovery' ? undefined : s.token,
        );
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ result: 'SUPPORT_NEEDED' });
        expect(await eventsOf('access.recovery.rematch_failed', s.userId)).toEqual([
          { userId: s.userId, purpose, cause: 'NO_KYC_ON_FILE' },
        ]);
        expect((await userRow(s.userId))?.phone_hmac).toEqual(crypto.blindIndex('PHONE', s.phone));
        expect(await usersOnPhone(target)).toEqual([]);
      });

      it(`T-REC-06 (${mode}): a new number in use → PHONE_IN_USE after the OTP step only (and again at the match)`, async () => {
        const s = await verifiedUser();
        const other = await signIn();
        // The request does not reveal it.
        const res = await toVerify(
          other.phone,
          mode === 'recovery' ? { oldPhone: s.phone } : {},
          mode === 'recovery' ? undefined : s.token,
        );
        expect(res.status).toBe(409);
        expect(res.body).toMatchObject({ code: 'PHONE_IN_USE' });

        // Free at the verify, taken before the selfie's SUBMIT: refused at the match, nothing changes.
        const target = newPhone();
        const step = await toVerify(
          target,
          mode === 'recovery' ? { oldPhone: s.phone } : {},
          mode === 'recovery' ? undefined : s.token,
        );
        const stepToken = (step.body as { stepToken: string }).stepToken;
        await signIn(target);
        const done = await selfieRound(stepToken, 'MATCH', target);
        expect(done.status).toBe(409);
        expect(done.body).toMatchObject({ code: 'PHONE_IN_USE' });
        expect((await userRow(s.userId))?.phone_hmac).toEqual(crypto.blindIndex('PHONE', s.phone));
        expect((await sessionsOf(s.userId)).every((r) => r.revoked_at === null)).toBe(true);
      });
    }

    it('logged-out recovery of an unknown old number → SUPPORT_NEEDED, no event (OP-10)', async () => {
      const target = newPhone();
      const res = await toVerify(target, { oldPhone: newPhone() });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ result: 'SUPPORT_NEEDED' });
      const events = await owner.query(
        `SELECT 1 FROM app.plt_outbox WHERE event_name = 'access.recovery.rematch_failed' AND created_at = $1`,
        [clock.now()],
      );
      expect(events.rowCount).toBe(0);
      expect(await usersOnPhone(target)).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------------------------------------
  describe('POST /auth/recovery/selfie guards (§9.1, §11.1)', () => {
    const stepFor = async (): Promise<{ s: SignedIn; stepToken: string; target: string }> => {
      const s = await verifiedUser();
      const target = newPhone();
      const res = await toVerify(target, {}, s.token);
      expect(res.status).toBe(200);
      return { s, stepToken: (res.body as { stepToken: string }).stepToken, target };
    };

    it('a bad or foreign step token → 401; a staff enrolment step token → 401', async () => {
      await selfie({ action: 'START', stepToken: 'x.y.z' }).expect(401);
      const s = await signIn();
      const enrol = await app
        .get(Tokens)
        .signStep({ sub: s.userId, purpose: 'TOTP_ENROLMENT', chal: randomUUID() });
      await selfie({ action: 'START', stepToken: enrol.token }).expect(401);
      // A step token whose challenge was never consumed.
      const forged = await app
        .get(Tokens)
        .signStep({ sub: s.userId, purpose: 'PHONE_CHANGE_REMATCH', chal: randomUUID() });
      await selfie({ action: 'START', stepToken: forged.token }).expect(401);
    });

    it('selfie:step: three STARTs per step token, the fourth → 429', async () => {
      const { stepToken } = await stepFor();
      for (let i = 0; i < 3; i++) await selfie({ action: 'START', stepToken }).expect(200);
      const res = await selfie({ action: 'START', stepToken }).expect(429);
      expect(res.body).toMatchObject({ code: 'RATE_LIMITED' });
    });

    it('SUBMIT: the new number is required and must be the one the code was sent to; another provider session → 404', async () => {
      const { s, stepToken, target } = await stepFor();
      const started = await selfie({ action: 'START', stepToken }).expect(200);
      const url = (started.body as { provider: { url: string } }).provider.url;
      const attemptId = url.slice(url.indexOf('=') + 1);
      const chosen = await stubSelfie(stepToken, attemptId, 'MATCH').expect(200);
      const providerSessionRef = (chosen.body as { providerSessionRef: string }).providerSessionRef;

      let res = await selfie({ action: 'SUBMIT', stepToken, providerSessionRef }).expect(400);
      expect(res.body).toMatchObject({ errors: [{ path: 'phone', code: 'required' }] });
      res = await selfie({
        action: 'SUBMIT',
        stepToken,
        providerSessionRef,
        phone: newPhone(),
      }).expect(400);
      expect(res.body).toMatchObject({ errors: [{ path: 'phone', code: 'mismatch' }] });
      await selfie({ action: 'SUBMIT', stepToken }).expect(400);
      await selfie({
        action: 'SUBMIT',
        stepToken,
        providerSessionRef: 'stub-rematch-unknown',
        phone: target,
      }).expect(404);
      // Another user's step cannot use this provider session; the stub route refuses a foreign attempt too.
      const other = await stepFor();
      await selfie({
        action: 'SUBMIT',
        stepToken: other.stepToken,
        providerSessionRef,
        phone: other.target,
      }).expect(404);
      await stubSelfie(other.stepToken, attemptId, 'MATCH').expect(404);

      // Nothing was used up: the right SUBMIT still works.
      await selfie({ action: 'SUBMIT', stepToken, providerSessionRef, phone: target }).expect(200);
      expect((await userRow(s.userId))?.phone_hmac).toEqual(crypto.blindIndex('PHONE', target));
    });
  });

  // ---------------------------------------------------------------------------------------------------------
  describe('suspend and reinstate (§9.4)', () => {
    it('T-RST-05 + T-SES-04 + T-STF-06: suspend → SUSPENDED with the reason, sessions revoked, state event, event once, audit', async () => {
      const ops = await addStaff(['OPS']);
      const s = await signIn();
      const second = await signIn(s.phone);
      expect(await accounts.suspend(s.userId, 'RISK', ops.actor)).toBe(true);

      expect(await userRow(s.userId)).toMatchObject({ status: 'SUSPENDED', status_reason: 'RISK' });
      const revoked = await sessionsOf(s.userId);
      expect(revoked.map((r) => r.revoke_reason)).toEqual(['SUSPENDED', 'SUSPENDED']);
      await getMe(s.token).expect(401);
      await getMe(second.token).expect(401);

      const states = await stateEventsOf(s.userId);
      // The creation event and the suspension can share a timestamp, so pick by target status.
      const suspended = states.find((e) => e.to_status === 'SUSPENDED');
      expect(suspended).toMatchObject({
        from_status: 'ACTIVE',
        to_status: 'SUSPENDED',
        cause: 'RISK',
        actor_type: 'STAFF',
        actor_id: ops.id,
      });
      expect(await eventsOf('access.user.suspended', s.userId)).toEqual([
        { userId: s.userId, stateEventId: suspended?.id },
      ]);
      expect(await audits('USER_SUSPEND', s.userId)).toEqual([
        {
          actor_type: 'STAFF',
          actor_id: ops.id,
          reason_code: 'RISK',
          before: { status: 'ACTIVE', statusReason: null },
          after: {
            status: 'SUSPENDED',
            statusReason: 'RISK',
            stateEventId: suspended?.id,
            revokedSessions: 2,
          },
        },
      ]);

      // Already SUSPENDED: a no-op, no second event.
      expect(await accounts.suspend(s.userId, 'STAFF', ops.actor)).toBe(false);
      expect(await eventsOf('access.user.suspended', s.userId)).toHaveLength(1);
      expect((await userRow(s.userId))?.status_reason).toBe('RISK');

      // A SUSPENDED account still signs in, limited by the status guard (T-AUTH-02).
      const { challengeId, code } = await issueLogin(s.phone);
      const login = await verify({ challengeId, code, phone: s.phone }).expect(200);
      expect(login.body).toMatchObject({ result: 'SESSION', status: 'SUSPENDED' });
    });

    it('suspend: RESTRICTED → SUSPENDED (rows kept); PENDING_DELETION → STATE_CONFLICT; unknown → NOT_FOUND; who may run it', async () => {
      const ops = await addStaff(['OPS']);
      const support = await addStaff(['SUPPORT']);
      const restricted = await signIn();
      await openRestriction(restricted.userId, 'STAFF', ops.id);
      await owner.query(
        `UPDATE app.idn_user SET status = 'RESTRICTED', status_reason = 'STAFF' WHERE id = $1`,
        [restricted.userId],
      );
      const system: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
      expect(await accounts.suspend(restricted.userId, 'RELIABILITY', system)).toBe(true);
      expect(await userRow(restricted.userId)).toMatchObject({
        status: 'SUSPENDED',
        status_reason: 'RELIABILITY',
      });
      expect(
        (await stateEventsOf(restricted.userId)).find((e) => e.to_status === 'SUSPENDED'),
      ).toMatchObject({
        from_status: 'RESTRICTED',
        actor_type: 'SYSTEM',
        actor_id: null,
      });
      const rows = await owner.query(
        `SELECT 1 FROM app.idn_restriction WHERE user_id = $1 AND lifted_at IS NULL`,
        [restricted.userId],
      );
      expect(rows.rowCount).toBe(1);

      const pending = await signIn();
      await owner.query(`UPDATE app.idn_user SET status = 'PENDING_DELETION' WHERE id = $1`, [
        pending.userId,
      ]);
      await expect(accounts.suspend(pending.userId, 'STAFF', ops.actor)).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        extra: { currentStatus: 'PENDING_DELETION' },
      });
      await expect(accounts.suspend(randomUUID(), 'STAFF', ops.actor)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      const active = await signIn();
      await expect(accounts.suspend(active.userId, 'STAFF', support.actor)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(
        accounts.suspend(active.userId, 'STAFF', { type: 'USER', id: active.userId }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect((await userRow(active.userId))?.status).toBe('ACTIVE');
      expect(await eventsOf('access.user.suspended', active.userId)).toEqual([]);
    });

    it('T-RST-08 (reinstate) + T-STF-06: two senior administrators → RESTRICTED while a row is open, ACTIVE otherwise; the proposer approving → 403', async () => {
      const ops = await addStaff(['OPS']);
      const a = await addStaff(['SENIOR_ADMIN']);
      const b = await addStaff(['SENIOR_ADMIN']);

      // A suspended user with an open STAFF restriction.
      const withRow = await signIn();
      await openRestriction(withRow.userId, 'STAFF', ops.id);
      await owner.query(
        `UPDATE app.idn_user SET status = 'RESTRICTED', status_reason = 'STAFF' WHERE id = $1`,
        [withRow.userId],
      );
      await accounts.suspend(withRow.userId, 'DISPUTE', ops.actor);

      // Only a suspended account; only senior administrators propose.
      const active = await signIn();
      await expect(
        accounts.proposeReinstate(active.userId, 'APPEAL_UPHELD', a.actor),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT', extra: { currentStatus: 'ACTIVE' } });
      await expect(
        accounts.proposeReinstate(withRow.userId, 'APPEAL_UPHELD', ops.actor),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        accounts.proposeReinstate(withRow.userId, 'free text', a.actor),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

      const { approvalId } = await accounts.proposeReinstate(
        withRow.userId,
        'APPEAL_UPHELD',
        a.actor,
      );
      expect((await userRow(withRow.userId))?.status).toBe('SUSPENDED');
      const self = await approve(a, approvalId).expect(403);
      expect(self.body).toMatchObject({ code: 'FORBIDDEN' });
      await approve(b, approvalId).expect(204);

      expect(await userRow(withRow.userId)).toMatchObject({
        status: 'RESTRICTED',
        status_reason: 'STAFF',
      });
      expect(
        (await stateEventsOf(withRow.userId)).find((e) => e.cause === 'REINSTATED'),
      ).toMatchObject({
        from_status: 'SUSPENDED',
        to_status: 'RESTRICTED',
        cause: 'REINSTATED',
        actor_type: 'STAFF',
        actor_id: b.id,
      });
      expect(await eventsOf('access.user.reinstated', withRow.userId)).toEqual([
        { userId: withRow.userId, status: 'RESTRICTED' },
      ]);
      expect(await audits('USER_REINSTATE', withRow.userId)).toEqual([
        {
          actor_type: 'STAFF',
          actor_id: b.id,
          reason_code: 'APPEAL_UPHELD',
          before: { status: 'SUSPENDED', statusReason: 'DISPUTE' },
          after: expect.objectContaining({
            status: 'RESTRICTED',
            statusReason: 'STAFF',
            proposedBy: a.id,
            approvedBy: b.id,
            approvalId,
          }) as unknown,
        },
      ]);
      expect(await audits('APPROVAL_PROPOSED:USER_REINSTATE', withRow.userId)).toHaveLength(1);
      expect(await audits('APPROVAL_EXECUTED:USER_REINSTATE', withRow.userId)).toHaveLength(1);
      // Executed once.
      await approve(b, approvalId).expect(404);

      // Without open rows → ACTIVE, no reason.
      const plain = await signIn();
      await accounts.suspend(plain.userId, 'STAFF', ops.actor);
      const second = await accounts.proposeReinstate(plain.userId, 'APPEAL_UPHELD', b.actor);
      await approve(a, second.approvalId).expect(204);
      expect(await userRow(plain.userId)).toMatchObject({ status: 'ACTIVE', status_reason: null });
      expect(await eventsOf('access.user.reinstated', plain.userId)).toEqual([
        { userId: plain.userId, status: 'ACTIVE' },
      ]);
      // The user signs in again and is served normally.
      const { challengeId, code } = await issueLogin(plain.phone);
      const login = await verify({ challengeId, code, phone: plain.phone }).expect(200);
      expect(login.body).toMatchObject({ status: 'ACTIVE' });
    });

    it('reinstate is checked again at execution: no longer SUSPENDED → 409, the approval stays pending', async () => {
      const ops = await addStaff(['OPS']);
      const a = await addStaff(['SENIOR_ADMIN']);
      const b = await addStaff(['SENIOR_ADMIN']);
      const s = await signIn();
      await accounts.suspend(s.userId, 'STAFF', ops.actor);
      const { approvalId } = await accounts.proposeReinstate(s.userId, 'APPEAL_UPHELD', a.actor);
      await owner.query(
        `UPDATE app.idn_user SET status = 'ACTIVE', status_reason = NULL WHERE id = $1`,
        [s.userId],
      );
      const res = await approve(b, approvalId).expect(409);
      expect(res.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'ACTIVE' });
      const row = await owner.query<{ status: string }>(
        `SELECT status FROM app.adm_pending_approval WHERE id = $1`,
        [approvalId],
      );
      expect(row.rows[0]?.status).toBe('PENDING');
      expect(await eventsOf('access.user.reinstated', s.userId)).toEqual([]);
    });
  });

  it('T-DB-ACC-01 (logs): no phone number used by these tests appears in the logs', () => {
    const text = logs.text();
    expect(text.length).toBeGreaterThan(0);
    for (const phone of phonesUsed) expect(text.includes(phone.slice(3)), phone).toBe(false);
  });
});

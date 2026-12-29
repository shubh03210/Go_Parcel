// Profile, preferences, consents and re-consent (Plan P2-06; access spec §7, §9.5, §11.1, §11.3, §14, §17:
// T-PRF-01, T-PRF-02, T-PRF-04, the rest of T-AUTH-02, and the GET /me part of T-RST-03). Runs the HTTP app as
// api_rw on a migrated database with a fake messaging adapter and a test clock. T-PRF-04's "KYC start records
// KYC_PURPOSE" is P2-07 (POST /kyc/sessions); T-PRF-03 is an E2E test of the web app (P2-10).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { LEGAL_DOCUMENTS, MARKETING_CONSENT_VERSION } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { AccessProfiles } from '../../src/modules/access/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';

const COOLDOWN_S = 30; // CFG-OTP-RESEND-COOLDOWN
const MAX_RETRIES = 3; // CFG-KYC-MAX-RETRIES
const CONSENT = {
  terms: LEGAL_DOCUMENTS.TERMS.current,
  privacy: LEGAL_DOCUMENTS.PRIVACY.current,
};

interface SignedIn {
  phone: string;
  userId: string;
  token: string;
  body: Record<string, unknown>;
}

interface ConsentRow {
  kind: string;
  version: string;
  accepted: boolean;
  ip_hmac: Buffer | null;
  created_at: Date;
}

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

describe('access profile, preferences and consents (P2-06)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let crypto: Crypto;
  let db: Db;
  let profiles: AccessProfiles;
  const adapter = new FakeMessagingAdapter();
  const clock = new TestClock('2026-12-12T06:00:00.000Z');
  const logs = captureLogs();

  let seq = 0;
  const newPhone = (): string => `+9197${String(++seq).padStart(8, '0')}`;

  const signIn = async (phone = newPhone(), withConsent = true): Promise<SignedIn> => {
    clock.advance((COOLDOWN_S + 1) * 1000);
    const otp = await request(server)
      .post('/api/v1/auth/otp')
      .send({ phone, purpose: 'LOGIN', language: 'en' })
      .expect(200);
    const code = adapter.last()?.code;
    if (code === undefined) throw new Error('no code sent');
    const res = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({
        challengeId: (otp.body as { challengeId: string }).challengeId,
        code,
        phone,
        ...(withConsent ? { consent: CONSENT } : {}),
      })
      .expect(200);
    const body = res.body as Record<string, unknown>;
    const token = body['accessToken'] as string;
    return { phone, userId: claimsOf(token)['sub'] as string, token, body };
  };

  const getMe = (token: string) =>
    request(server).get('/api/v1/me').set('Authorization', `Bearer ${token}`).send();
  const patchMe = (token: string, body: unknown, key: string = randomUUID()) =>
    request(server)
      .patch('/api/v1/me')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send(body as object);
  const getPrefs = (token: string) =>
    request(server).get('/api/v1/me/preferences').set('Authorization', `Bearer ${token}`).send();
  const patchPrefs = (token: string, body: unknown) =>
    request(server)
      .patch('/api/v1/me/preferences')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body as object);

  const consentsOf = async (userId: string, kind?: string): Promise<ConsentRow[]> =>
    (
      await owner.query<ConsentRow>(
        `SELECT kind, version, accepted, ip_hmac, created_at FROM app.usr_consent
          WHERE user_id = $1 AND ($2::text IS NULL OR kind = $2) ORDER BY created_at, id`,
        [userId, kind ?? null],
      )
    ).rows;
  const profileRow = async (userId: string) =>
    (
      await owner.query<{
        display_first_name: string | null;
        language: string;
        email_enc: Buffer | null;
        email_hmac: Buffer | null;
        email_verified_at: Date | null;
        emergency_contact_name_enc: Buffer | null;
        emergency_contact_phone_enc: Buffer | null;
        whatsapp_opt_in: boolean;
        whatsapp_opt_in_at: Date | null;
        whatsapp_opt_in_version: string | null;
        marketing_opt_in: boolean;
      }>(`SELECT * FROM app.usr_profile WHERE user_id = $1`, [userId])
    ).rows[0];
  const decrypt = async (value: Buffer | null | undefined, context: string): Promise<string> =>
    (await crypto.decrypt(value ?? Buffer.alloc(0), context)).toString('utf8');
  /** KYC VERIFIED with the name from the legal name (what P2-07's result does). */
  const verifyKyc = async (userId: string, first: string, initial: string): Promise<void> => {
    await owner.query(
      `UPDATE app.kyc_record SET status = 'VERIFIED', verified_at = $2, updated_at = $2 WHERE user_id = $1`,
      [userId, clock.now()],
    );
    await owner.query(
      `UPDATE app.usr_profile SET display_first_name = $2, last_name_initial = $3 WHERE user_id = $1`,
      [userId, first, initial],
    );
  };
  const setStatus = (userId: string, status: string, reason: string | null = null) =>
    owner.query(`UPDATE app.idn_user SET status = $2, status_reason = $3 WHERE id = $1`, [
      userId,
      status,
      reason,
    ]);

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
    profiles = app.get(AccessProfiles);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await owner.query(`DELETE FROM app.plt_rate_limit_bucket`);
    adapter.clear();
  });

  describe('GET /me (§7.4)', () => {
    it('a new account: own data, defaults, needsProfile, no-store; marketing off by default (T-PRF-02)', async () => {
      const s = await signIn();
      const res = await getMe(s.token).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        id: s.userId,
        status: 'ACTIVE',
        statusReason: null,
        restrictionReasons: [],
        phoneLast4: s.phone.slice(-4),
        profile: {
          displayFirstName: null,
          lastNameInitial: null,
          nameFromKyc: false,
          email: null,
          emailVerified: false,
          emergencyContact: null,
          needsProfile: true,
        },
        preferences: { language: 'en', whatsappOptIn: false, marketingOptIn: false },
        kyc: { status: 'NOT_STARTED', retriesLeft: MAX_RETRIES },
        reconsent: [],
        hasEmergencyContact: false,
        deletionDueAt: null,
      });
    });

    it('needs a user token; retriesLeft counts down and never goes below zero', async () => {
      await request(server).get('/api/v1/me').expect(401);
      const s = await signIn();
      await owner.query(
        `UPDATE app.kyc_record SET status = 'REJECTED', retries_used = 2 WHERE user_id = $1`,
        [s.userId],
      );
      expect((await getMe(s.token).expect(200)).body).toMatchObject({
        kyc: { status: 'REJECTED', retriesLeft: 1 },
      });
      await owner.query(`UPDATE app.kyc_record SET retries_used = 5 WHERE user_id = $1`, [
        s.userId,
      ]);
      expect((await getMe(s.token).expect(200)).body).toMatchObject({ kyc: { retriesLeft: 0 } });
    });

    it('T-RST-03 (GET /me part): every open reason, ordered DUES, RELIABILITY, then the others by opening time', async () => {
      const s = await signIn();
      const opened = (minutes: number) => new Date(clock.now().getTime() - minutes * 60_000);
      for (const [reason, at] of [
        ['STAFF', opened(40)],
        ['RISK', opened(30)],
        ['RELIABILITY', opened(20)],
        ['DUES', opened(10)],
      ] as const) {
        await owner.query(
          `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
           VALUES ($1, $2, $3, $4, $2, 'SYSTEM')`,
          [randomUUID(), at, s.userId, reason],
        );
      }
      // A lifted row is not listed.
      await owner.query(
        `INSERT INTO app.idn_restriction
           (id, updated_at, user_id, reason, opened_at, opened_by_actor_type, lifted_at, lifted_by_actor_type)
         VALUES ($1, $2, $3, 'RISK', $2, 'SYSTEM', $2, 'SYSTEM')`,
        [randomUUID(), opened(50), s.userId],
      );
      await setStatus(s.userId, 'RESTRICTED', 'STAFF');
      expect((await getMe(s.token).expect(200)).body).toMatchObject({
        status: 'RESTRICTED',
        statusReason: 'STAFF',
        restrictionReasons: ['DUES', 'RELIABILITY', 'STAFF', 'RISK'],
      });
    });
  });

  describe('PATCH /me (§7.1) — T-PRF-01', () => {
    it('first name 2–40 characters, trimmed; needsProfile until named, also in the next session response', async () => {
      const s = await signIn();
      for (const bad of ['A', ' B ', 'x'.repeat(41), 'Asha\nRao', '😀', '']) {
        const res = await patchMe(s.token, { displayFirstName: bad }).expect(400);
        expect(res.body).toMatchObject({
          code: 'VALIDATION_FAILED',
          errors: [expect.objectContaining({ path: 'displayFirstName' })],
        });
      }
      expect((await profileRow(s.userId))?.display_first_name).toBeNull();

      const res = await patchMe(s.token, { displayFirstName: '  Asha  ' }).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toMatchObject({
        profile: { displayFirstName: 'Asha', needsProfile: false, nameFromKyc: false },
      });
      await patchMe(s.token, { displayFirstName: 'x'.repeat(40) }).expect(200);
      await patchMe(s.token, { displayFirstName: 'आशा' }).expect(200);
      expect((await profileRow(s.userId))?.display_first_name).toBe('आशा');

      const again = await signIn(s.phone, false);
      expect(again.body).toMatchObject({ needsProfile: false, isNew: false });
    });

    it('read-only after KYC VERIFIED: another name → read_only; the same name and other fields still work', async () => {
      const s = await signIn();
      await verifyKyc(s.userId, 'Priya', 'S');
      const res = await patchMe(s.token, { displayFirstName: 'Other' }).expect(400);
      expect(res.body).toMatchObject({
        code: 'VALIDATION_FAILED',
        errors: [{ path: 'displayFirstName', code: 'read_only' }],
      });
      expect((await profileRow(s.userId))?.display_first_name).toBe('Priya');
      const ok = await patchMe(s.token, {
        displayFirstName: 'Priya',
        email: 'priya@example.com',
      }).expect(200);
      expect(ok.body).toMatchObject({
        profile: {
          displayFirstName: 'Priya',
          lastNameInitial: 'S',
          nameFromKyc: true,
          email: 'priya@example.com',
        },
        kyc: { status: 'VERIFIED' },
      });
      // Still read-only while re-verification is required (the name came from the legal name).
      await owner.query(
        `UPDATE app.kyc_record SET status = 'REVERIFY_REQUIRED' WHERE user_id = $1`,
        [s.userId],
      );
      await patchMe(s.token, { displayFirstName: 'Other' }).expect(400);
    });

    it('emergency contact phone normalised to E.164 and encrypted; email lower-cased, encrypted, unverified; null removes', async () => {
      const s = await signIn();
      const res = await patchMe(s.token, {
        email: '  Asha.Rao@Example.COM ',
        emergencyContact: { name: ' Ravi Rao ', phone: '098765 43210' },
      });
      // z.email() does not trim: surrounding spaces are a validation error.
      expect(res.status).toBe(400);
      const ok = await patchMe(s.token, {
        email: 'Asha.Rao@Example.COM',
        emergencyContact: { name: ' Ravi Rao ', phone: '098765 43210' },
      }).expect(200);
      expect(ok.body).toMatchObject({
        profile: {
          email: 'asha.rao@example.com',
          emailVerified: false,
          emergencyContact: { name: 'Ravi Rao', phone: '+919876543210' },
        },
        hasEmergencyContact: true,
      });

      const row = await profileRow(s.userId);
      for (const value of [
        row?.email_enc,
        row?.emergency_contact_name_enc,
        row?.emergency_contact_phone_enc,
      ]) {
        expect(value).toBeInstanceOf(Buffer);
        const text = value?.toString('latin1') ?? '';
        for (const plain of ['asha.rao', 'Ravi', '9876543210']) expect(text).not.toContain(plain);
      }
      expect(await decrypt(row?.email_enc, `usr_profile.email_enc:${s.userId}`)).toBe(
        'asha.rao@example.com',
      );
      expect(
        await decrypt(
          row?.emergency_contact_phone_enc,
          `usr_profile.emergency_contact_phone_enc:${s.userId}`,
        ),
      ).toBe('+919876543210');
      expect(
        await decrypt(
          row?.emergency_contact_name_enc,
          `usr_profile.emergency_contact_name_enc:${s.userId}`,
        ),
      ).toBe('Ravi Rao');
      // Field binding: the ciphertext does not open under another row's or column's context.
      await expect(
        decrypt(row?.email_enc, `usr_profile.email_enc:${randomUUID()}`),
      ).rejects.toThrow();
      expect(row?.email_hmac).toEqual(crypto.blindIndex('EMAIL', 'asha.rao@example.com'));
      expect(row?.email_verified_at).toBeNull();

      await patchMe(s.token, { emergencyContact: { name: 'Ravi', phone: '12345' } }).expect(400);
      const cleared = await patchMe(s.token, { email: null, emergencyContact: null }).expect(200);
      expect(cleared.body).toMatchObject({
        profile: { email: null, emergencyContact: null },
        hasEmergencyContact: false,
      });
      expect(await profileRow(s.userId)).toMatchObject({
        email_enc: null,
        email_hmac: null,
        emergency_contact_name_enc: null,
        emergency_contact_phone_enc: null,
      });
    });

    it('is idempotent: no key → 400; a replay returns the stored body and writes nothing again; unknown fields → 400', async () => {
      const s = await signIn();
      const noKey = await request(server)
        .patch('/api/v1/me')
        .set('Authorization', `Bearer ${s.token}`)
        .send({ displayFirstName: 'Asha' })
        .expect(400);
      expect(noKey.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
      const key = randomUUID();
      const body = { consents: [{ kind: 'TERMS', version: LEGAL_DOCUMENTS.TERMS.current }] };
      const first = await patchMe(s.token, body, key).expect(200);
      const replay = await patchMe(s.token, body, key).expect(200);
      expect(replay.body).toEqual(first.body);
      expect(await consentsOf(s.userId, 'TERMS')).toHaveLength(2); // sign-up + one acceptance
      await patchMe(s.token, { phone: '+919876543210' }).expect(400);
      await patchMe(s.token, { lastNameInitial: 'R' }).expect(400);
    });

    it('T-SEC-01: cookies alone never authenticate PATCH /me or PATCH /me/preferences', async () => {
      for (const path of ['/api/v1/me', '/api/v1/me/preferences']) {
        await request(server)
          .patch(path)
          .set('Cookie', 'gp_rt=anything')
          .set('Idempotency-Key', randomUUID())
          .send({})
          .expect(401);
      }
    });
  });

  describe('PATCH /me/preferences (§7.2) — T-PRF-02', () => {
    it('WhatsApp opt-in records time, text version and a WHATSAPP consent; opt-out records accepted = false', async () => {
      const s = await signIn();
      expect((await getPrefs(s.token).expect(200)).body).toEqual({
        language: 'en',
        whatsappOptIn: false,
        marketingOptIn: false,
      });
      const optInAt = clock.now();
      const res = await patchPrefs(s.token, { whatsappOptIn: true, language: 'hi' }).expect(200);
      expect(res.body).toEqual({ language: 'hi', whatsappOptIn: true, marketingOptIn: false });
      expect(await profileRow(s.userId)).toMatchObject({
        language: 'hi',
        whatsapp_opt_in: true,
        whatsapp_opt_in_at: optInAt,
        whatsapp_opt_in_version: LEGAL_DOCUMENTS.WHATSAPP.current,
      });
      const [optIn] = await consentsOf(s.userId, 'WHATSAPP');
      expect(optIn).toMatchObject({
        version: LEGAL_DOCUMENTS.WHATSAPP.current,
        accepted: true,
        created_at: optInAt,
      });
      expect(optIn?.ip_hmac).toBeInstanceOf(Buffer);

      // The same value again changes nothing.
      clock.advance(60_000);
      await patchPrefs(s.token, { whatsappOptIn: true }).expect(200);
      expect(await consentsOf(s.userId, 'WHATSAPP')).toHaveLength(1);

      clock.advance(60_000);
      const optOutAt = clock.now();
      await patchPrefs(s.token, { whatsappOptIn: false }).expect(200);
      expect(await profileRow(s.userId)).toMatchObject({
        whatsapp_opt_in: false,
        whatsapp_opt_in_at: optOutAt,
      });
      expect((await consentsOf(s.userId, 'WHATSAPP')).map((c) => c.accepted)).toEqual([
        true,
        false,
      ]);
      // An opt-out is not a re-consent case.
      expect((await getMe(s.token).expect(200)).body).toMatchObject({ reconsent: [] });
    });

    it('marketing is off by default; opting in and out records MARKETING consents; bad values → 400', async () => {
      const s = await signIn();
      expect((await profileRow(s.userId))?.marketing_opt_in).toBe(false);
      await patchPrefs(s.token, { marketingOptIn: true }).expect(200);
      clock.advance(1000);
      await patchPrefs(s.token, { marketingOptIn: false }).expect(200);
      expect((await consentsOf(s.userId, 'MARKETING')).map((c) => [c.version, c.accepted])).toEqual(
        [
          [MARKETING_CONSENT_VERSION, true],
          [MARKETING_CONSENT_VERSION, false],
        ],
      );
      for (const bad of [{ language: 'fr' }, { whatsappOptIn: 'yes' }, { other: true }]) {
        await patchPrefs(s.token, bad).expect(400);
      }
    });
  });

  describe('consents and re-consent (§7.3) — T-PRF-04', () => {
    it('sign-up records TERMS and PRIVACY with the versions sent', async () => {
      const s = await signIn();
      const rows = (await consentsOf(s.userId)).map((c) => [c.kind, c.version, c.accepted]);
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          ['TERMS', CONSENT.terms, true],
          ['PRIVACY', CONSENT.privacy, true],
        ]),
      );
    });

    it('an accepted version below minimumAccepted → reconsent[] on GET /me and the session, until PATCH /me { consents }', async () => {
      const s = await signIn();
      // The user accepted an older text than the minimum now required (a raised minimumAccepted).
      clock.advance(1000);
      await owner.query(
        `INSERT INTO app.usr_consent (id, created_at, user_id, kind, version, accepted)
         VALUES ($1, $2, $3, 'TERMS', '2026-01-01', true)`,
        [randomUUID(), clock.now(), s.userId],
      );
      expect((await getMe(s.token).expect(200)).body).toMatchObject({ reconsent: ['TERMS'] });
      const session = await signIn(s.phone, false);
      expect(session.body).toMatchObject({ reconsent: ['TERMS'] });

      clock.advance(1000);
      const res = await patchMe(s.token, {
        consents: [{ kind: 'TERMS', version: LEGAL_DOCUMENTS.TERMS.current }],
      }).expect(200);
      expect(res.body).toMatchObject({ reconsent: [] });
      expect((await consentsOf(s.userId, 'TERMS')).at(-1)).toMatchObject({
        version: LEGAL_DOCUMENTS.TERMS.current,
        accepted: true,
      });
      expect((await signIn(s.phone, false)).body).toMatchObject({ reconsent: [] });
    });

    it('versions must lie between minimumAccepted and current; each kind once; WHATSAPP only re-accepts an opt-in', async () => {
      const s = await signIn();
      const res = await patchMe(s.token, {
        consents: [
          { kind: 'TERMS', version: '2020-01-01' },
          { kind: 'PRIVACY', version: '2999-01-01' },
          { kind: 'TERMS', version: LEGAL_DOCUMENTS.TERMS.current },
          { kind: 'WHATSAPP', version: LEGAL_DOCUMENTS.WHATSAPP.current },
        ],
      }).expect(400);
      expect(res.body).toMatchObject({
        code: 'VALIDATION_FAILED',
        errors: [
          { path: 'consents.0.version', code: 'outdated' },
          { path: 'consents.1.version', code: 'unknown_version' },
          { path: 'consents.2.kind', code: 'duplicate' },
          { path: 'consents.3.kind', code: 'not_opted_in' },
        ],
      });
      await patchMe(s.token, { consents: [{ kind: 'MARKETING', version: '2026-12-01' }] }).expect(
        400,
      );
      await patchMe(s.token, { consents: [{ kind: 'TERMS', version: '1 Dec 2026' }] }).expect(400);
      expect(await consentsOf(s.userId)).toHaveLength(2); // only the sign-up rows
    });

    it('an outdated WhatsApp opt-in is listed and re-accepted through PATCH /me, refreshing the opt-in version', async () => {
      const s = await signIn();
      await patchPrefs(s.token, { whatsappOptIn: true }).expect(200);
      clock.advance(1000);
      await owner.query(
        `INSERT INTO app.usr_consent (id, created_at, user_id, kind, version, accepted)
         VALUES ($1, $2, $3, 'WHATSAPP', '2026-01-01', true)`,
        [randomUUID(), clock.now(), s.userId],
      );
      await owner.query(
        `UPDATE app.usr_profile SET whatsapp_opt_in_version = '2026-01-01' WHERE user_id = $1`,
        [s.userId],
      );
      expect((await getMe(s.token).expect(200)).body).toMatchObject({ reconsent: ['WHATSAPP'] });
      clock.advance(1000);
      await patchMe(s.token, {
        consents: [{ kind: 'WHATSAPP', version: LEGAL_DOCUMENTS.WHATSAPP.current }],
      }).expect(200);
      expect(await profileRow(s.userId)).toMatchObject({
        whatsapp_opt_in: true,
        whatsapp_opt_in_version: LEGAL_DOCUMENTS.WHATSAPP.current,
        whatsapp_opt_in_at: clock.now(),
      });
      expect((await getMe(s.token).expect(200)).body).toMatchObject({ reconsent: [] });
    });
  });

  describe('account status (§11.3) — T-AUTH-02', () => {
    it('SUSPENDED: GET /me works; preferences → ACCOUNT_SUSPENDED; PATCH /me only with consents[]', async () => {
      const s0 = await signIn();
      await setStatus(s0.userId, 'SUSPENDED', 'STAFF');
      const s = await signIn(s0.phone, false); // a fresh session reads the SUSPENDED status
      expect(s.body).toMatchObject({ status: 'SUSPENDED' });

      expect((await getMe(s.token).expect(200)).body).toMatchObject({
        status: 'SUSPENDED',
        statusReason: 'STAFF',
      });
      for (const res of [
        await getPrefs(s.token),
        await patchPrefs(s.token, { language: 'hi' }),
        await patchMe(s.token, { displayFirstName: 'Asha' }),
        await patchMe(s.token, {
          email: 'a@example.com',
          consents: [{ kind: 'TERMS', version: LEGAL_DOCUMENTS.TERMS.current }],
        }),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
      }
      expect(await profileRow(s.userId)).toMatchObject({
        display_first_name: null,
        language: 'en',
        email_enc: null,
      });
      await patchMe(s.token, {
        consents: [{ kind: 'PRIVACY', version: LEGAL_DOCUMENTS.PRIVACY.current }],
      }).expect(200);
      expect(await consentsOf(s.userId, 'PRIVACY')).toHaveLength(2);
    });

    it('a suspension after sign-in is enforced by the edit itself, under its lock (the guard may be up to 30 s old)', async () => {
      const s = await signIn();
      await setStatus(s.userId, 'SUSPENDED', 'RISK');
      expect((await patchMe(s.token, { displayFirstName: 'Asha' }).expect(403)).body).toMatchObject(
        { code: 'ACCOUNT_SUSPENDED' },
      );
      expect((await patchPrefs(s.token, { language: 'hi' }).expect(403)).body).toMatchObject({
        code: 'ACCOUNT_SUSPENDED',
      });
      await patchMe(s.token, {
        consents: [{ kind: 'TERMS', version: LEGAL_DOCUMENTS.TERMS.current }],
      }).expect(200);
    });

    it('RESTRICTED edits the profile and preferences', async () => {
      const s = await signIn();
      await setStatus(s.userId, 'RESTRICTED', 'STAFF');
      await patchMe(s.token, { displayFirstName: 'Asha' }).expect(200);
      await patchPrefs(s.token, { marketingOptIn: true }).expect(200);
    });
  });

  describe('contracts for other modules (§9.5, §14)', () => {
    it('getNotificationPreferences: status, language and opt-ins per known user; no decryption', async () => {
      const a = await signIn();
      const b = await signIn();
      await patchPrefs(a.token, { whatsappOptIn: true, language: 'hi' }).expect(200);
      await setStatus(b.userId, 'SUSPENDED', 'STAFF');
      const unknown = randomUUID();
      const prefs = await profiles.getNotificationPreferences([
        a.userId,
        b.userId,
        unknown,
        a.userId,
      ]);
      expect(Object.fromEntries(prefs)).toEqual({
        [a.userId]: {
          status: 'ACTIVE',
          language: 'hi',
          whatsappOptIn: true,
          marketingOptIn: false,
        },
        [b.userId]: {
          status: 'SUSPENDED',
          language: 'en',
          whatsappOptIn: false,
          marketingOptIn: false,
        },
      });
      expect((await profiles.getNotificationPreferences([])).size).toBe(0);
    });

    it('getContactForNotification: phone and language, logged in idn_sensitive_access on the caller transaction; null when deleted or released', async () => {
      const s = await signIn();
      const notificationId = randomUUID();
      const contact = await db.tx(() =>
        profiles.getContactForNotification(s.userId, notificationId),
      );
      expect(contact).toEqual({ phoneE164: s.phone, language: 'en' });
      const log = await owner.query(
        `SELECT kind, field, viewer_actor_type, viewer_actor_id, purpose, created_at
           FROM app.idn_sensitive_access WHERE user_id = $1`,
        [s.userId],
      );
      expect(log.rows).toEqual([
        {
          kind: 'CONTACT_DECRYPT',
          field: 'phone',
          viewer_actor_type: 'SYSTEM',
          viewer_actor_id: null,
          purpose: `notification:${notificationId}`,
          created_at: clock.now(),
        },
      ]);
      // Rolled back with the caller's transaction.
      await expect(
        db.tx(async () => {
          await profiles.getContactForNotification(s.userId, randomUUID());
          throw new Error('caller failed');
        }),
      ).rejects.toThrow('caller failed');
      expect(
        (await owner.query(`SELECT 1 FROM app.idn_sensitive_access WHERE user_id = $1`, [s.userId]))
          .rowCount,
      ).toBe(1);

      expect(await profiles.getContactForNotification(randomUUID(), notificationId)).toBeNull();
      const released = await signIn();
      await owner.query(
        `UPDATE app.idn_user SET phone_enc = NULL, phone_hmac = NULL, phone_released_at = $2 WHERE id = $1`,
        [released.userId, clock.now()],
      );
      expect(await profiles.getContactForNotification(released.userId, notificationId)).toBeNull();
      const deleted = await signIn();
      await setStatus(deleted.userId, 'DELETED');
      expect(await profiles.getContactForNotification(deleted.userId, notificationId)).toBeNull();
      expect(
        (
          await owner.query(`SELECT 1 FROM app.idn_sensitive_access WHERE user_id = ANY($1)`, [
            [released.userId, deleted.userId],
          ])
        ).rowCount,
      ).toBe(0);
    });

    it('getPublicIdentity: first name, last-name initial and the KYC badge only', async () => {
      const s = await signIn();
      await patchMe(s.token, { displayFirstName: 'Asha', email: 'asha@example.com' }).expect(200);
      expect(await profiles.getPublicIdentity(s.userId)).toEqual({
        firstName: 'Asha',
        lastNameInitial: null,
        kycVerified: false,
      });
      await verifyKyc(s.userId, 'Asha', 'R');
      expect(await profiles.getPublicIdentity(s.userId)).toEqual({
        firstName: 'Asha',
        lastNameInitial: 'R',
        kycVerified: true,
      });
      await owner.query(
        `UPDATE app.kyc_record SET status = 'REVERIFY_REQUIRED' WHERE user_id = $1`,
        [s.userId],
      );
      expect(await profiles.getPublicIdentity(s.userId)).toMatchObject({ kycVerified: false });
      expect(await profiles.getPublicIdentity(randomUUID())).toBeNull();
      await setStatus(s.userId, 'DELETED');
      expect(await profiles.getPublicIdentity(s.userId)).toBeNull();
    });

    it('getPublicIdentities (marketplace OP-9): the same fields for many users in one read; unknown and DELETED absent', async () => {
      const [a, b, gone] = [await signIn(), await signIn(), await signIn()];
      await patchMe(a.token, { displayFirstName: 'Asha' }).expect(200);
      await verifyKyc(a.userId, 'Asha', 'R');
      await setStatus(gone.userId, 'DELETED');
      const unknown = randomUUID();
      const found = await profiles.getPublicIdentities([
        a.userId,
        b.userId,
        gone.userId,
        unknown,
        a.userId.toUpperCase(),
      ]);
      expect([...found.keys()].sort()).toEqual([a.userId, b.userId].sort());
      expect(found.get(a.userId)).toEqual(await profiles.getPublicIdentity(a.userId));
      expect(found.get(a.userId)).toEqual({
        firstName: 'Asha',
        lastNameInitial: 'R',
        kycVerified: true,
      });
      // No KYC record yet: no badge (the single read returns null for such a user).
      expect(found.get(b.userId)).toMatchObject({ kycVerified: false });
      expect(await profiles.getPublicIdentities([])).toEqual(new Map());
    });
  });

  it('logs no email, emergency contact or phone number', async () => {
    logs.clear();
    const s = await signIn();
    await patchMe(s.token, {
      displayFirstName: 'Meera',
      email: 'meera.logcheck@example.com',
      emergencyContact: { name: 'Kiran Logcheck', phone: '+91 91234 56789' },
    }).expect(200);
    await getMe(s.token).expect(200);
    await patchMe(s.token, { email: 'not-an-email' }).expect(400);
    const text = logs.text();
    for (const secret of ['meera.logcheck', 'Logcheck', '9123456789', s.phone.slice(3)]) {
      expect(text).not.toContain(secret);
    }
  });
});

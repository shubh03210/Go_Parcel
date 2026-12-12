// KYC with the stub adapter (Plan P2-07; access spec §8, §11.1, §11.3, §13.1, §14, §17: T-KYC-01 … T-KYC-06, the
// "KYC start records KYC_PURPOSE" part of T-PRF-04, and the legal name and birth date of T-DB-ACC-01). Runs the HTTP
// app as api_rw on a migrated database with a fake messaging adapter, the fake KYC provider (the stub with a
// "provider down" switch) and a test clock.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { LEGAL_DOCUMENTS, SYSTEM_ACTOR_ID } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { AccessModule } from '../../src/modules/access/access.module.js';
import { Kyc } from '../../src/modules/access/application/kyc.js';
import type { KycProviderResult } from '../../src/modules/access/application/kyc-provider.js';
import { AccessKyc, AccessRematch } from '../../src/modules/access/contracts/index.js';
import { StubKycAdapter } from '../../src/modules/access/infrastructure/stub-kyc-adapter.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { TEST_JWT_KEYS } from '../support/fake-crypto';
import { FakeKycProvider } from '../support/fake-kyc';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';

const COOLDOWN_S = 30; // CFG-OTP-RESEND-COOLDOWN
const MAX_RETRIES = 3; // CFG-KYC-MAX-RETRIES
const KYC_PURPOSE = LEGAL_DOCUMENTS.KYC_PURPOSE.current;
const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const SYSTEM = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID } as const;

interface SignedIn {
  phone: string;
  userId: string;
  token: string;
}

interface RecordRow {
  id: string;
  status: string;
  method: string | null;
  legal_name_enc: Buffer | null;
  dob_enc: Buffer | null;
  doc_type: string | null;
  doc_last4: string | null;
  provider: string | null;
  provider_ref: string | null;
  face_score_bp: number | null;
  dedup_key_hmac: Buffer | null;
  retries_used: number;
  outcome_reason: string | null;
  verified_at: Date | null;
  reverify_requested_at: Date | null;
}

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

describe('access KYC with the stub adapter (P2-07)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let crypto: Crypto;
  const messaging = new FakeMessagingAdapter();
  const clock = new TestClock('2026-12-12T06:00:00.000Z');
  const kyc = new FakeKycProvider(clock);
  const logs = captureLogs();

  let seq = 0;
  const newPhone = (): string => `+9196${String(++seq).padStart(8, '0')}`;

  const signIn = async (phone = newPhone()): Promise<SignedIn> => {
    clock.advance((COOLDOWN_S + 1) * 1000);
    const otp = await request(server)
      .post('/api/v1/auth/otp')
      .send({ phone, purpose: 'LOGIN', language: 'en' })
      .expect(200);
    const code = messaging.last()?.code;
    if (code === undefined) throw new Error('no code sent');
    const res = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({
        challengeId: (otp.body as { challengeId: string }).challengeId,
        code,
        phone,
        consent: CONSENT,
      })
      .expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    return { phone, userId: claimsOf(token)['sub'] as string, token };
  };

  // Each step one second later, so rows written by consecutive steps order by time.
  const startKyc = (token: string, body: Record<string, unknown> = {}) => {
    clock.advance(1000);
    return request(server)
      .post('/api/v1/kyc/sessions')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ method: 'DIGILOCKER', kycPurposeVersion: KYC_PURPOSE, ...body });
  };
  const stubResult = (token: string, attemptId: string, outcome: string) => {
    clock.advance(1000);
    return request(server)
      .post(`/api/v1/kyc/sessions/${attemptId}/stub-result`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ outcome });
  };
  const kycStatus = (token: string) =>
    request(server).get('/api/v1/kyc/status').set('Authorization', `Bearer ${token}`).send();
  const getMe = (token: string) =>
    request(server).get('/api/v1/me').set('Authorization', `Bearer ${token}`).send();

  /** Start a session and apply one stub outcome; returns the attempt id. */
  const verifyWith = async (s: SignedIn, outcome: string, expected: number = 200) => {
    const started = await startKyc(s.token).expect(201);
    const attemptId = (started.body as { attemptId: string }).attemptId;
    await stubResult(s.token, attemptId, outcome).expect(expected);
    return attemptId;
  };

  const recordOf = async (userId: string): Promise<RecordRow> => {
    const row = (
      await owner.query<RecordRow>(
        `SELECT id, status, method, legal_name_enc, dob_enc, doc_type, doc_last4, provider, provider_ref,
                face_score_bp, dedup_key_hmac, retries_used, outcome_reason, verified_at, reverify_requested_at
           FROM app.kyc_record WHERE user_id = $1`,
        [userId],
      )
    ).rows[0];
    if (row === undefined) throw new Error('no KYC record');
    return row;
  };
  const attemptsOf = async (kycRecordId: string) =>
    (
      await owner.query<{
        id: string;
        purpose: string;
        status: string;
        context_ref: string | null;
        failure_reason: string | null;
        face_score_bp: number | null;
        completed_at: Date | null;
      }>(
        `SELECT id, purpose, status, context_ref, failure_reason, face_score_bp, completed_at
           FROM app.kyc_attempt WHERE kyc_record_id = $1 ORDER BY created_at, id`,
        [kycRecordId],
      )
    ).rows;
  const stateEventsOf = async (kycRecordId: string) =>
    (
      await owner.query<{
        from_status: string | null;
        to_status: string;
        cause: string;
        actor_type: string;
        actor_id: string | null;
      }>(
        `SELECT from_status, to_status, cause, actor_type, actor_id FROM app.kyc_state_event
          WHERE aggregate_id = $1 ORDER BY created_at, id`,
        [kycRecordId],
      )
    ).rows;
  const eventsOf = async (name: string, userId: string) =>
    (
      await owner.query<{ payload: Record<string, unknown>; aggregate_type: string }>(
        `SELECT payload, aggregate_type FROM app.plt_outbox
          WHERE event_name = $1 AND payload->>'userId' = $2 ORDER BY created_at, id`,
        [name, userId],
      )
    ).rows;
  const decrypt = async (value: Buffer | null, context: string): Promise<string> =>
    (await crypto.decrypt(value ?? Buffer.alloc(0), context)).toString('utf8');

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
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await owner.query(`DELETE FROM app.plt_rate_limit_bucket`);
    messaging.clear();
    kyc.down = false;
  });

  describe('POST /kyc/sessions (§8.2)', () => {
    it('starts: KYC_PURPOSE consent (T-PRF-04), PENDING with a state event, a STARTED attempt, the stub panel URL', async () => {
      const s = await signIn();
      const res = await startKyc(s.token).expect(201);
      const body = res.body as { attemptId: string; provider: { url: string } };
      expect(body.provider.url).toBe(`/kyc/verify?attemptId=${body.attemptId}`);

      const record = await recordOf(s.userId);
      expect(record.status).toBe('PENDING');
      expect(await attemptsOf(record.id)).toEqual([
        expect.objectContaining({
          id: body.attemptId,
          purpose: 'KYC',
          status: 'STARTED',
          context_ref: null,
        }),
      ]);
      expect(await stateEventsOf(record.id)).toEqual([
        {
          from_status: 'NOT_STARTED',
          to_status: 'PENDING',
          cause: 'SESSION_STARTED',
          actor_type: 'USER',
          actor_id: s.userId,
        },
      ]);
      const consents = (
        await owner.query<{ version: string; accepted: boolean; ip_hmac: Buffer | null }>(
          `SELECT version, accepted, ip_hmac FROM app.usr_consent WHERE user_id = $1 AND kind = 'KYC_PURPOSE'`,
          [s.userId],
        )
      ).rows;
      expect(consents.map((c) => [c.version, c.accepted, c.ip_hmac?.length])).toEqual([
        [KYC_PURPOSE, true, 32],
      ]);
      expect((await kycStatus(s.token).expect(200)).body).toEqual({
        status: 'PENDING',
        retriesLeft: MAX_RETRIES,
        outcomeReason: null,
        verifiedAt: null,
      });
    });

    it('T-PRF-04: the KYC purpose version must lie between minimumAccepted and current; nothing is recorded', async () => {
      const s = await signIn();
      for (const [version, code] of [
        ['2020-01-01', 'outdated'],
        ['2999-01-01', 'unknown_version'],
      ] as const) {
        const res = await startKyc(s.token, { kycPurposeVersion: version }).expect(400);
        expect(res.body).toMatchObject({
          code: 'VALIDATION_FAILED',
          errors: [{ path: 'kycPurposeVersion', code }],
        });
      }
      await startKyc(s.token, { kycPurposeVersion: 'yesterday' }).expect(400);
      await startKyc(s.token, { method: 'AADHAAR_NUMBER' }).expect(400);
      expect((await recordOf(s.userId)).status).toBe('NOT_STARTED');
      const { rows } = await owner.query(
        `SELECT 1 FROM app.usr_consent WHERE user_id = $1 AND kind = 'KYC_PURPOSE'`,
        [s.userId],
      );
      expect(rows).toEqual([]);
    });

    it('a new session abandons the open attempt (ERROR) and keeps PENDING without a second state event', async () => {
      const s = await signIn();
      const first = (await startKyc(s.token).expect(201)).body as { attemptId: string };
      const second = (await startKyc(s.token).expect(201)).body as { attemptId: string };
      const record = await recordOf(s.userId);
      expect(await attemptsOf(record.id)).toEqual([
        expect.objectContaining({
          id: first.attemptId,
          status: 'ERROR',
          failure_reason: 'ABANDONED',
        }),
        expect.objectContaining({ id: second.attemptId, status: 'STARTED' }),
      ]);
      expect(await stateEventsOf(record.id)).toHaveLength(1);
      const stale = await stubResult(s.token, first.attemptId, 'PASS').expect(409);
      expect(stale.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'ERROR' });
      await stubResult(s.token, second.attemptId, 'PASS').expect(200);
    });

    it('T-KYC-01: provider down → 503 KYC_UNAVAILABLE and nothing changes (no consent, no attempt)', async () => {
      const s = await signIn();
      kyc.down = true;
      const res = await startKyc(s.token).expect(503);
      expect(res.body).toMatchObject({ code: 'KYC_UNAVAILABLE' });
      const record = await recordOf(s.userId);
      expect(record.status).toBe('NOT_STARTED');
      expect(await attemptsOf(record.id)).toEqual([]);
      expect(await stateEventsOf(record.id)).toEqual([]);
      const { rows } = await owner.query(
        `SELECT 1 FROM app.usr_consent WHERE user_id = $1 AND kind = 'KYC_PURPOSE'`,
        [s.userId],
      );
      expect(rows).toEqual([]);
      kyc.down = false;
      await startKyc(s.token).expect(201);
    });

    it('§11.3: refused for SUSPENDED (ACCOUNT_SUSPENDED); GET /kyc/status still answers', async () => {
      const s = await signIn();
      await owner.query(
        `UPDATE app.idn_user SET status = 'SUSPENDED', status_reason = 'STAFF' WHERE id = $1`,
        [s.userId],
      );
      const again = await signIn(s.phone);
      expect((await startKyc(again.token).expect(403)).body).toMatchObject({
        code: 'ACCOUNT_SUSPENDED',
      });
      expect((await kycStatus(again.token).expect(200)).body).toMatchObject({
        status: 'NOT_STARTED',
      });
      await request(server).get('/api/v1/kyc/status').expect(401);
    });

    it('§4.6: kyc:user allows 10 sessions per day, then 429', async () => {
      const s = await signIn();
      for (let i = 0; i < 10; i++) await startKyc(s.token).expect(201);
      expect((await startKyc(s.token).expect(429)).body).toMatchObject({ code: 'RATE_LIMITED' });
    });
  });

  describe('results (§8.3)', () => {
    it('T-KYC-01 pass → VERIFIED: legal data stored (encrypted), name replaced, face reference, event, state event', async () => {
      const s = await signIn();
      await request(server)
        .patch('/api/v1/me')
        .set('Authorization', `Bearer ${s.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({ displayFirstName: 'Chosen' })
        .expect(200);
      const attemptId = await verifyWith(s, 'PASS');

      const record = await recordOf(s.userId);
      expect(record).toMatchObject({
        status: 'VERIFIED',
        method: 'DIGILOCKER',
        doc_type: 'AADHAAR',
        provider: 'stub',
        face_score_bp: 9400,
        retries_used: 0,
        outcome_reason: null,
        reverify_requested_at: null,
      });
      expect(record.doc_last4).toMatch(/^\d{4}$/);
      expect(record.verified_at).toEqual(clock.now());
      expect(record.dedup_key_hmac).toBeInstanceOf(Buffer);
      const legalName = await decrypt(
        record.legal_name_enc,
        `kyc_record.legal_name_enc:${record.id}`,
      );
      expect(legalName).toMatch(/^Asha [A-Z][a-z]{6}$/);
      expect(await decrypt(record.dob_enc, `kyc_record.dob_enc:${record.id}`)).toBe('1990-05-17');

      // §7.1: the name now comes from the legal name and is read-only.
      const me = (await getMe(s.token).expect(200)).body as {
        profile: Record<string, unknown>;
        kyc: Record<string, unknown>;
      };
      expect(me.profile).toMatchObject({
        displayFirstName: 'Asha',
        lastNameInitial: legalName.charAt(5),
        nameFromKyc: true,
      });
      expect(me.kyc).toEqual({ status: 'VERIFIED', retriesLeft: MAX_RETRIES });
      expect((await kycStatus(s.token).expect(200)).body).toEqual({
        status: 'VERIFIED',
        retriesLeft: MAX_RETRIES,
        outcomeReason: null,
        verifiedAt: clock.now().toISOString(),
      });

      const face = (
        await owner.query<{ kind: string; provider_template_ref: string | null }>(
          `SELECT kind, provider_template_ref FROM app.kyc_face_reference WHERE kyc_record_id = $1`,
          [record.id],
        )
      ).rows;
      expect(face).toHaveLength(1);
      expect(face[0]).toMatchObject({ kind: 'PROVIDER_TEMPLATE' });
      expect(face[0]?.provider_template_ref ?? '').toMatch(/^stub-face:/);
      expect(await attemptsOf(record.id)).toEqual([
        expect.objectContaining({
          id: attemptId,
          status: 'PASSED',
          face_score_bp: 9400,
          completed_at: clock.now(),
        }),
      ]);
      expect((await stateEventsOf(record.id)).at(-1)).toEqual({
        from_status: 'PENDING',
        to_status: 'VERIFIED',
        cause: 'AUTO_PASS',
        actor_type: 'PROVIDER',
        actor_id: null,
      });
      const events = await eventsOf('access.kyc.verified', s.userId);
      expect(events).toEqual([
        {
          aggregate_type: 'kyc_record',
          payload: { userId: s.userId, kycRecordId: record.id, reverification: false },
        },
      ]);
      const signals = (
        await owner.query<{ signal_type: string; matched_kyc_record_id: string | null }>(
          `SELECT signal_type, matched_kyc_record_id FROM app.kyc_dedup_signal WHERE kyc_record_id = $1 ORDER BY signal_type`,
          [record.id],
        )
      ).rows;
      expect(signals).toEqual([
        { signal_type: 'NAME_DOB_FACE', matched_kyc_record_id: null },
        { signal_type: 'PROVIDER_TOKEN', matched_kyc_record_id: null },
      ]);

      // A verified user cannot start again; a replayed result is a state conflict.
      expect((await startKyc(s.token).expect(409)).body).toMatchObject({
        code: 'KYC_SESSION_NOT_ALLOWED',
        kycStatus: 'VERIFIED',
        retriesLeft: MAX_RETRIES,
      });
      expect((await stubResult(s.token, attemptId, 'PASS').expect(409)).body).toMatchObject({
        code: 'STATE_CONFLICT',
      });
    });

    it('T-KYC-01 fail → REJECTED and retries_used + 1; after CFG-KYC-MAX-RETRIES → KYC_SESSION_NOT_ALLOWED', async () => {
      const s = await signIn();
      for (let i = 1; i <= MAX_RETRIES; i++) {
        const attemptId = await verifyWith(s, 'FAIL');
        const record = await recordOf(s.userId);
        expect(record).toMatchObject({
          status: 'REJECTED',
          retries_used: i,
          outcome_reason: 'FACE_MISMATCH',
          verified_at: null,
        });
        expect((await attemptsOf(record.id)).at(-1)).toMatchObject({
          id: attemptId,
          status: 'FAILED',
          failure_reason: 'FACE_MISMATCH',
        });
        expect((await kycStatus(s.token).expect(200)).body).toEqual({
          status: 'REJECTED',
          retriesLeft: MAX_RETRIES - i,
          outcomeReason: 'FACE_MISMATCH',
          verifiedAt: null,
        });
      }
      const record = await recordOf(s.userId);
      expect((await eventsOf('access.kyc.rejected', s.userId)).map((e) => e.payload)).toEqual(
        [2, 1, 0].map((retriesLeft) => ({
          userId: s.userId,
          kycRecordId: record.id,
          outcomeReason: 'FACE_MISMATCH',
          retriesLeft,
        })),
      );
      expect((await startKyc(s.token).expect(409)).body).toMatchObject({
        code: 'KYC_SESSION_NOT_ALLOWED',
        kycStatus: 'REJECTED',
        retriesLeft: 0,
      });
      // The name is untouched by a rejection.
      expect((await getMe(s.token).expect(200)).body).toMatchObject({
        profile: { displayFirstName: null, nameFromKyc: false },
      });
    });

    it('T-KYC-01: provider down at the result → 503 KYC_UNAVAILABLE, still PENDING; a later result applies', async () => {
      const s = await signIn();
      const started = (await startKyc(s.token).expect(201)).body as { attemptId: string };
      expect(
        (await stubResult(s.token, started.attemptId, 'PROVIDER_DOWN').expect(503)).body,
      ).toMatchObject({
        code: 'KYC_UNAVAILABLE',
      });
      const record = await recordOf(s.userId);
      expect(record.status).toBe('PENDING');
      expect(await attemptsOf(record.id)).toEqual([expect.objectContaining({ status: 'STARTED' })]);
      await stubResult(s.token, started.attemptId, 'PASS').expect(200);
    });

    it('inconclusive → IN_REVIEW with access.kyc.in_review { INCONCLUSIVE }; no new session while in review', async () => {
      const s = await signIn();
      await verifyWith(s, 'INCONCLUSIVE');
      const record = await recordOf(s.userId);
      expect(record).toMatchObject({ status: 'IN_REVIEW', retries_used: 0, outcome_reason: null });
      expect((await eventsOf('access.kyc.in_review', s.userId)).map((e) => e.payload)).toEqual([
        { userId: s.userId, kycRecordId: record.id, cause: 'INCONCLUSIVE' },
      ]);
      expect((await attemptsOf(record.id)).at(-1)).toMatchObject({
        status: 'INCONCLUSIVE',
        failure_reason: 'INCONCLUSIVE',
      });
      expect((await startKyc(s.token).expect(409)).body).toMatchObject({
        code: 'KYC_SESSION_NOT_ALLOWED',
        kycStatus: 'IN_REVIEW',
      });
    });

    it('T-KYC-02: a second account with the same identity → IN_REVIEW, dedup signals, in_review { DUPLICATE_IDENTITY }', async () => {
      const a = await signIn();
      await verifyWith(a, 'DUPLICATE');
      const first = await recordOf(a.userId);
      expect(first.status).toBe('VERIFIED');

      const b = await signIn();
      await verifyWith(b, 'DUPLICATE');
      const second = await recordOf(b.userId);
      expect(second.status).toBe('IN_REVIEW');
      expect(second.verified_at).toBeNull();
      const signals = (
        await owner.query<{ signal_type: string; matched_kyc_record_id: string | null }>(
          `SELECT signal_type, matched_kyc_record_id FROM app.kyc_dedup_signal WHERE kyc_record_id = $1 ORDER BY signal_type`,
          [second.id],
        )
      ).rows;
      expect(signals).toEqual([
        { signal_type: 'NAME_DOB_FACE', matched_kyc_record_id: first.id },
        { signal_type: 'PROVIDER_TOKEN', matched_kyc_record_id: first.id },
      ]);
      expect((await eventsOf('access.kyc.in_review', b.userId)).map((e) => e.payload)).toEqual([
        {
          userId: b.userId,
          kycRecordId: second.id,
          cause: 'DUPLICATE_IDENTITY',
          matchedKycRecordId: first.id,
        },
      ]);
      expect(await eventsOf('access.kyc.verified', b.userId)).toEqual([]);
      // The second account keeps its own name: nothing from the duplicate identity is shown.
      expect((await getMe(b.token).expect(200)).body).toMatchObject({
        profile: { displayFirstName: null, nameFromKyc: false },
      });
    });

    it('T-KYC-02: two accounts verifying the same identity at once → one VERIFIED, the other IN_REVIEW (unique index)', async () => {
      const kycService = app.get(Kyc, { strict: false });
      const db = app.get(Db);
      const a = await signIn();
      const b = await signIn();
      const attemptA = ((await startKyc(a.token).expect(201)).body as { attemptId: string })
        .attemptId;
      const attemptB = ((await startKyc(b.token).expect(201)).body as { attemptId: string })
        .attemptId;
      const result = (legalName: string): KycProviderResult => ({
        checks: 'PASSED',
        failureReason: null,
        method: 'PASSPORT',
        legalName,
        dateOfBirth: '1985-01-0' + String((legalName.length % 9) + 1),
        docType: 'PASSPORT',
        docLast4: '4321',
        provider: 'stub',
        providerRef: randomUUID(),
        faceScoreBp: 9000,
        identityToken: 'race-identity',
        faceTemplateRef: null,
      });
      // A's transaction holds its VERIFIED row uncommitted while B decides VERIFIED too; B's update then waits on
      // the partial unique index and fails when A commits, so B falls back to the duplicate path.
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = db.tx(async () => {
        const status = await kycService.applyResult(attemptA, result('Meera Race'));
        await gate;
        return status;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const second = kycService.applyResult(attemptB, result('Kavya Racer'));
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();
      expect(await first).toBe('VERIFIED');
      expect(await second).toBe('IN_REVIEW');
      const recordA = await recordOf(a.userId);
      expect((await eventsOf('access.kyc.in_review', b.userId)).map((e) => e.payload)).toEqual([
        {
          userId: b.userId,
          kycRecordId: (await recordOf(b.userId)).id,
          cause: 'DUPLICATE_IDENTITY',
          matchedKycRecordId: recordA.id,
        },
      ]);
    });

    it('T-KYC-03: the full document number is in no app table and in no log', async () => {
      const s = await signIn();
      await verifyWith(s, 'PASS');
      const number = kyc.documentNumbers.at(-1);
      expect(number).toMatch(/^[2-9]\d{11}$/);
      const record = await recordOf(s.userId);
      expect(record.doc_last4).toBe(number?.slice(-4));
      const legalName = await decrypt(
        record.legal_name_enc,
        `kyc_record.legal_name_enc:${record.id}`,
      );

      const tables = (
        await owner.query<{ table_name: string }>(
          `SELECT table_name FROM information_schema.tables
            WHERE table_schema = 'app' AND table_type = 'BASE TABLE' ORDER BY table_name`,
        )
      ).rows.map((r) => r.table_name);
      expect(tables).toContain('kyc_record');
      let dump = '';
      for (const table of tables) {
        const { rows } = await owner.query<{ row: string }>(
          `SELECT t::text AS row FROM app."${table}" t`,
        );
        dump += rows.map((r) => r.row).join('\n');
      }
      expect(dump).toContain(record.id);
      for (const secret of [number ?? 'missing', legalName, '1990-05-17']) {
        expect(dump).not.toContain(secret);
        expect(logs.text()).not.toContain(secret);
      }
    });

    it('T-KYC-04 (OP-17): under CFG-MIN-AGE → REJECTED (UNDER_AGE), counted as a retry', async () => {
      const s = await signIn();
      await verifyWith(s, 'UNDER_AGE');
      const record = await recordOf(s.userId);
      expect(record).toMatchObject({
        status: 'REJECTED',
        retries_used: 1,
        outcome_reason: 'UNDER_AGE',
      });
      expect((await eventsOf('access.kyc.rejected', s.userId)).map((e) => e.payload)).toEqual([
        { userId: s.userId, kycRecordId: record.id, outcomeReason: 'UNDER_AGE', retriesLeft: 2 },
      ]);
      expect((await stateEventsOf(record.id)).at(-1)).toMatchObject({
        to_status: 'REJECTED',
        cause: 'UNDER_AGE',
      });
    });

    it('stub-result: only for the user’s own open attempt (NOT_FOUND otherwise)', async () => {
      const s = await signIn();
      const other = await signIn();
      const started = (await startKyc(s.token).expect(201)).body as { attemptId: string };
      await stubResult(other.token, started.attemptId, 'PASS').expect(404);
      await stubResult(s.token, randomUUID(), 'PASS').expect(404);
      await stubResult(s.token, 'not-a-uuid', 'PASS').expect(404);
      await stubResult(s.token, started.attemptId, 'MAYBE').expect(400);
      expect((await recordOf(s.userId)).status).toBe('PENDING');
    });
  });

  describe('resume and re-verification (§8.4, §8.5)', () => {
    it('T-KYC-05: resume is kept on the attempt and returned in access.kyc.verified', async () => {
      const s = await signIn();
      const entityId = randomUUID();
      const started = (
        await startKyc(s.token, { resume: { action: 'PUBLISH_PARCEL', entityId } }).expect(201)
      ).body as { attemptId: string };
      const record = await recordOf(s.userId);
      expect((await attemptsOf(record.id))[0]?.context_ref).toBe(
        `resume:PUBLISH_PARCEL:${entityId}`,
      );
      await stubResult(s.token, started.attemptId, 'PASS').expect(200);
      expect((await eventsOf('access.kyc.verified', s.userId)).map((e) => e.payload)).toEqual([
        {
          userId: s.userId,
          kycRecordId: record.id,
          reverification: false,
          resumeAction: 'PUBLISH_PARCEL',
          resumeEntityId: entityId,
        },
      ]);
      await startKyc(s.token, { resume: { action: 'FLY', entityId } }).expect(400);
    });

    it('T-KYC-06: requireReverify → REVERIFY_REQUIRED and one event; a new session → PENDING → VERIFIED with reverification', async () => {
      const contract = app.get(AccessKyc);
      const s = await signIn();
      await expect(contract.requireReverify(s.userId, 'RISK_FLAG', SYSTEM)).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        extra: { currentStatus: 'NOT_STARTED' },
      });
      await verifyWith(s, 'PASS');
      const verifiedAt = (await recordOf(s.userId)).verified_at;

      clock.advance(60_000);
      expect(await contract.requireReverify(s.userId, 'DOCUMENT_EXPIRED', SYSTEM)).toBe(true);
      expect(await contract.requireReverify(s.userId, 'OPS_REQUEST', SYSTEM)).toBe(false);
      const record = await recordOf(s.userId);
      expect(record).toMatchObject({
        status: 'REVERIFY_REQUIRED',
        reverify_requested_at: clock.now(),
      });
      expect(record.verified_at).toEqual(verifiedAt);
      expect(
        (await eventsOf('access.kyc.reverify_required', s.userId)).map((e) => e.payload),
      ).toEqual([{ userId: s.userId, kycRecordId: record.id, cause: 'DOCUMENT_EXPIRED' }]);
      expect((await stateEventsOf(record.id)).at(-1)).toEqual({
        from_status: 'VERIFIED',
        to_status: 'REVERIFY_REQUIRED',
        cause: 'DOCUMENT_EXPIRED',
        actor_type: 'SYSTEM',
        actor_id: null,
      });
      // §7.1 (v1.3): the name stays read-only while re-verification is required.
      expect((await getMe(s.token).expect(200)).body).toMatchObject({
        profile: { nameFromKyc: true },
        kyc: { status: 'REVERIFY_REQUIRED' },
      });

      clock.advance(60_000);
      const again = (await startKyc(s.token).expect(201)).body as { attemptId: string };
      expect((await recordOf(s.userId)).status).toBe('PENDING');
      await stubResult(s.token, again.attemptId, 'PASS').expect(200);
      const after = await recordOf(s.userId);
      expect(after).toMatchObject({
        status: 'VERIFIED',
        verified_at: clock.now(),
        reverify_requested_at: null,
      });
      expect((await eventsOf('access.kyc.verified', s.userId)).map((e) => e.payload)).toEqual([
        { userId: s.userId, kycRecordId: record.id, reverification: false },
        { userId: s.userId, kycRecordId: record.id, reverification: true },
      ]);
      expect((await stateEventsOf(record.id)).map((e) => e.to_status)).toEqual([
        'PENDING',
        'VERIFIED',
        'REVERIFY_REQUIRED',
        'PENDING',
        'VERIFIED',
      ]);
      await expect(
        contract.requireReverify(randomUUID(), 'RISK_FLAG', SYSTEM),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('face re-match contract (§8.6)', () => {
    it('start and submit against the face reference; one submit per attempt; no reference → STATE_CONFLICT', async () => {
      const rematch = app.get(AccessRematch);
      const none = await signIn();
      await expect(rematch.start(none.userId, 'RECOVERY_REMATCH', null)).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        extra: { currentStatus: 'NOT_STARTED' },
      });

      const s = await signIn();
      await verifyWith(s, 'PASS');
      const record = await recordOf(s.userId);
      const started = await rematch.start(s.userId, 'RECOVERY_REMATCH', 'challenge:abc');
      expect(started.provider.url).toBe(`/kyc/selfie?attemptId=${started.attemptId}`);
      const [row] = (
        await owner.query<{
          purpose: string;
          context_ref: string;
          provider_session_ref: string;
          status: string;
        }>(
          `SELECT purpose, context_ref, provider_session_ref, status FROM app.kyc_attempt WHERE id = $1`,
          [started.attemptId],
        )
      ).rows;
      expect(row).toMatchObject({
        purpose: 'RECOVERY_REMATCH',
        context_ref: 'challenge:abc',
        status: 'STARTED',
      });
      const ref = row?.provider_session_ref ?? '';

      await expect(rematch.submit(started.attemptId, 'another-session')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(await rematch.submit(started.attemptId, ref)).toEqual({
        attemptId: started.attemptId,
        userId: s.userId,
        purpose: 'RECOVERY_REMATCH',
        contextRef: 'challenge:abc',
        matched: true,
      });
      await expect(rematch.submit(started.attemptId, ref)).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
        extra: { currentStatus: 'PASSED' },
      });

      clock.advance(1000);
      const second = await rematch.start(s.userId, 'PHONE_CHANGE_REMATCH', null);
      const [secondRow] = (
        await owner.query<{ provider_session_ref: string }>(
          `SELECT provider_session_ref FROM app.kyc_attempt WHERE id = $1`,
          [second.attemptId],
        )
      ).rows;
      kyc.chooseRematch(secondRow?.provider_session_ref ?? '', false);
      expect(
        await rematch.submit(second.attemptId, secondRow?.provider_session_ref ?? ''),
      ).toMatchObject({
        matched: false,
      });
      expect(
        (await attemptsOf(record.id)).map((a) => [a.purpose, a.status, a.failure_reason]),
      ).toEqual([
        ['KYC', 'PASSED', null],
        ['RECOVERY_REMATCH', 'PASSED', null],
        ['PHONE_CHANGE_REMATCH', 'FAILED', 'NO_MATCH'],
      ]);
      // A re-match never changes the KYC status (PD-45).
      expect((await recordOf(s.userId)).status).toBe('VERIFIED');
    });
  });

  it('OP-16: the stub refuses to load when APP_STAGE=pilot', () => {
    expect(() =>
      AccessModule.forRoot({
        serveHttp: true,
        jwt: TEST_JWT_KEYS,
        kyc: new StubKycAdapter(clock),
        appStage: 'pilot',
      }),
    ).toThrow(/APP_STAGE=pilot/);
  });
});

// Beneficiaries (Plan P5-08; money spec §12, §19, §22; KYC-004, PD-07, PD-13, PD-56, PD-59): T-BEN-01 … T-BEN-07, the
// beneficiary part of T-PRV-MON-01, and the backoffice name-review subscriber (backoffice spec §4.1, T-REV-19). The
// routes run over HTTP (api_rw, signed-in users whose KYC is VERIFIED with the stub); the `fake` adapter talks to the
// payment fake of apps/fake-providers, whose validation fixture keys on the account's last digits (`…0001` = the
// configured name at the bank, `…0002` = another name, `…0009` invalid). The selfie outcome is picked on the fake KYC
// provider (the web stub panel is P5-10). Events run through the worker's handlers (backoffice, comms).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { LEGAL_DOCUMENTS } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { BeneficiaryReads } from '../../src/modules/money/beneficiaries/application/beneficiary-reads.js';
import { MoneyBeneficiaries } from '../../src/modules/money/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeKycProvider } from '../support/fake-kyc';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';
import { fakePaymentAdapter, type PaymentsFake, startPaymentsFake } from '../support/payments';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const KYC_PURPOSE = LEGAL_DOCUMENTS.KYC_PURPOSE.current;
const HOUR = 60 * 60_000;

const MATCH_ACCOUNT = '123456780001';
const MISMATCH_ACCOUNT = '123456780002';
const INVALID_ACCOUNT = '123456780009';
const IFSC = 'HDFC0001234';
const MATCH_UPI = 'asha.0001@okbank';

interface Person {
  token: string;
  userId: string;
  legalName: string;
}

interface Started {
  beneficiaryId: string;
  masked: string;
  challengeId: string;
  code: string;
  sessionRef: string;
}

describe('beneficiaries: start, OTP + selfie, validation, name review, payee, replacement (P5-08)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: PaymentsFake;
  let app: INestApplication;
  let server: Server;
  let worker: TestWorker;
  const clock = new TestClock('2026-12-31T06:00:00.000Z');
  const messaging = new FakeMessagingAdapter();
  const kyc = new FakeKycProvider(clock);
  const logs = captureLogs();
  const workerLogs = captureLogs();

  // --- HTTP ------------------------------------------------------------------------------------------------
  const auth = (r: request.Test, p: Person) => r.set('Authorization', `Bearer ${p.token}`);
  const getMine = (p: Person) => auth(request(server).get('/api/v1/me/beneficiaries'), p);
  const postStart = (p: Person, body: Record<string, unknown>) => {
    clock.advance(31_000); // OTP resend cool-down
    return auth(request(server).post('/api/v1/me/beneficiaries'), p)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  };
  const postVerify = (p: Person, id: string, body: Record<string, unknown>) =>
    auth(request(server).post(`/api/v1/me/beneficiaries/${id}/verify`), p)
      .set('Idempotency-Key', randomUUID())
      .send(body);

  let phoneSeq = 0;
  const signIn = async (): Promise<{ token: string; userId: string }> => {
    clock.advance(31_000);
    const phone = `+9196${String(++phoneSeq).padStart(8, '0')}`;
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
    const userId = (
      JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        sub: string;
      }
    ).sub;
    return { token, userId };
  };
  /** A signed-in person whose KYC is VERIFIED with the stub (legal name and face reference stored). */
  const verifiedPerson = async (): Promise<Person> => {
    const s = await signIn();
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
    const legalName = kyc.legalNames.at(-1);
    if (legalName === undefined) throw new Error('no legal name');
    return { ...s, legalName };
  };

  /** Step 1 (201) with the code sent by WhatsApp and the selfie session; the bank fixture answers the person's name. */
  const start = async (p: Person, body: Record<string, unknown>): Promise<Started> => {
    await fake.configure({ matchName: p.legalName });
    const res = await postStart(p, body).expect(201);
    const b = res.body as {
      beneficiaryId: string;
      masked: string;
      otp: { challengeId: string };
      rematch: { attemptId: string };
    };
    const code = messaging.last()?.code;
    const sessionRef = kyc.rematchSessions.get(b.rematch.attemptId);
    if (code === undefined || sessionRef === undefined)
      throw new Error('no code or selfie session');
    return {
      beneficiaryId: b.beneficiaryId,
      masked: b.masked,
      challengeId: b.otp.challengeId,
      code,
      sessionRef,
    };
  };
  const verifyBody = (s: Started) => ({
    challengeId: s.challengeId,
    code: s.code,
    rematchProviderRef: s.sessionRef,
  });
  const bank = (accountNumber: string) => ({ kind: 'BANK', accountNumber, ifsc: IFSC });
  /** Steps 1–3 to VERIFIED. */
  const addAccount = async (p: Person, body: Record<string, unknown>) => {
    const s = await start(p, body);
    const res = await postVerify(p, s.beneficiaryId, verifyBody(s)).expect(200);
    return { started: s, body: res.body as Record<string, unknown> };
  };

  // --- reads ---------------------------------------------------------------------------------------------------
  const beneficiary = async (id: string) =>
    (
      await owner.query<{
        status: string;
        name_match_bp: number | null;
        payee_ref: string | null;
        verified_at: Date | null;
        replaced_at: Date | null;
        details_enc: Buffer | null;
        name_at_bank_enc: Buffer | null;
        masked: string;
      }>(
        `SELECT status, name_match_bp, payee_ref, verified_at, replaced_at, details_enc, name_at_bank_enc, masked
           FROM app.pay_beneficiary WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const changedAt = async (userId: string) =>
    (
      await owner.query<{ beneficiary_changed_at: Date | null }>(
        `SELECT beneficiary_changed_at FROM app.idn_user WHERE id = $1`,
        [userId],
      )
    ).rows[0]?.beneficiary_changed_at;
  const outbox = async (name: string, aggregateId: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY id`,
        [name, aggregateId],
      )
    ).rows.map((r) => r.payload);
  const stateEvents = async (id: string) =>
    (
      await owner.query<{ from_status: string | null; to_status: string; cause: string }>(
        `SELECT from_status, to_status, cause FROM app.pay_state_event WHERE aggregate_id = $1 ORDER BY id`,
        [id],
      )
    ).rows;
  const reviewItems = async (userId: string) =>
    (
      await owner.query<{ type: string; status: string; sla_due_at: Date; created_at: Date }>(
        `SELECT type, status, sla_due_at, created_at FROM app.ops_review_item WHERE user_id = $1 ORDER BY id`,
        [userId],
      )
    ).rows;
  const notifications = async (userId: string) =>
    (
      await owner.query<{ template_code: string; deep_link_path: string | null }>(
        `SELECT template_code, deep_link_path FROM app.ntf_notification WHERE user_id = $1 ORDER BY id`,
        [userId],
      )
    ).rows;
  const providerCalls = async (id: string) =>
    (
      await owner.query<{ kind: string; ref: string }>(
        `SELECT kind, ref FROM app.pay_provider_call WHERE target_id = $1 ORDER BY id`,
        [id],
      )
    ).rows;
  const payeeCalls = async () =>
    (await fake.calls()).filter((c) => c.method === 'POST' && c.path.endsWith('/payees'));

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    fake = await startPaymentsFake();
    const port = fakePaymentAdapter(fake.baseUrl, { timeoutMs: 2_000 });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs,
      metricLines: [],
      kyc,
      payments: port,
    });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: workerLogs,
      metricLines: [],
      payments: port,
    });
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await app.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await fake.reset();
    await fake.configure({ now: clock.now().toISOString(), webhookUrl: null });
    await worker.drain(['backoffice', 'comms']);
  });

  it('T-BEN-01: first account — OTP + selfie + validation → VERIFIED, no markBeneficiaryChanged, no hold, no notice', async () => {
    const p = await verifiedPerson();
    const { started, body } = await addAccount(p, bank(MATCH_ACCOUNT));
    expect(started.masked).toBe('XXXXXX0001 · IFSC HDFC0…');
    expect(body).toEqual({
      status: 'VERIFIED',
      beneficiaryId: started.beneficiaryId,
      masked: started.masked,
      verifiedAt: clock.now().toISOString(),
      holdUntil: null,
    });
    expect(await beneficiary(started.beneficiaryId)).toMatchObject({
      status: 'VERIFIED',
      name_match_bp: 10_000,
      payee_ref: null,
      verified_at: clock.now(),
      replaced_at: null,
    });
    expect(await changedAt(p.userId)).toBeNull();
    expect(await outbox('money.beneficiary.verified', started.beneficiaryId)).toEqual([
      { personId: p.userId, beneficiaryId: started.beneficiaryId, replaced: false },
    ]);
    expect(await stateEvents(started.beneficiaryId)).toEqual([
      { from_status: null, to_status: 'PENDING', cause: 'STARTED' },
      { from_status: 'PENDING', to_status: 'VERIFIED', cause: 'VERIFIED' },
    ]);
    expect((await getMine(p).expect(200)).body).toEqual({
      current: {
        id: started.beneficiaryId,
        kind: 'BANK',
        masked: started.masked,
        verifiedAt: clock.now().toISOString(),
      },
      pending: null,
      holdUntil: null,
    });
    await worker.drain(['backoffice', 'comms']);
    expect(
      (await notifications(p.userId)).filter((n) => n.template_code === 'PAYOUT_ACCOUNT_CHANGED'),
    ).toEqual([]);
    // §12.2: the read for the P8 payout run.
    expect(await app.get(MoneyBeneficiaries).getVerified(p.userId)).toEqual({
      beneficiaryId: started.beneficiaryId,
      kind: 'BANK',
      masked: started.masked,
      payeeRef: null,
    });
  });

  it('T-BEN-02: replacement — old REPLACED, markBeneficiaryChanged, PAYOUT_ACCOUNT_CHANGED, hold notice in GET', async () => {
    const p = await verifiedPerson();
    const first = await addAccount(p, bank(MATCH_ACCOUNT));
    clock.advance(60_000);
    const second = await addAccount(p, { kind: 'UPI', upiId: MATCH_UPI });
    const holdUntil = new Date(clock.now().getTime() + 72 * HOUR).toISOString();
    expect(second.started.masked).toBe('as****@okbank');
    expect(second.body).toMatchObject({ status: 'VERIFIED', holdUntil });
    expect(await beneficiary(first.started.beneficiaryId)).toMatchObject({
      status: 'REPLACED',
      replaced_at: clock.now(),
    });
    expect(await beneficiary(second.started.beneficiaryId)).toMatchObject({ status: 'VERIFIED' });
    expect(await changedAt(p.userId)).toEqual(clock.now());
    expect(await outbox('money.beneficiary.verified', second.started.beneficiaryId)).toEqual([
      { personId: p.userId, beneficiaryId: second.started.beneficiaryId, replaced: true },
    ]);
    expect(await stateEvents(first.started.beneficiaryId)).toContainEqual({
      from_status: 'VERIFIED',
      to_status: 'REPLACED',
      cause: 'REPLACED',
    });
    expect((await getMine(p).expect(200)).body).toEqual({
      current: {
        id: second.started.beneficiaryId,
        kind: 'UPI',
        masked: 'as****@okbank',
        verifiedAt: clock.now().toISOString(),
      },
      pending: null,
      holdUntil,
    });
    await worker.drain(['backoffice', 'comms']);
    expect(
      (await notifications(p.userId)).filter((n) => n.template_code === 'PAYOUT_ACCOUNT_CHANGED'),
    ).toEqual([
      { template_code: 'PAYOUT_ACCOUNT_CHANGED', deep_link_path: '/money/payout-account' },
    ]);
    // The hold notice disappears once the cooling period has passed.
    // (Read through the use case: the access token has expired by then.)
    clock.advance(72 * HOUR + 1000);
    expect(await app.get(BeneficiaryReads).view(p.userId)).toMatchObject({ holdUntil: null });
  });

  it('T-BEN-02 (concurrency): two accounts verified at once → one VERIFIED, the other REPLACED, never two VERIFIED', async () => {
    const p = await verifiedPerson();
    const a = await start(p, bank(MATCH_ACCOUNT));
    const b = await start(p, { kind: 'UPI', upiId: MATCH_UPI });
    // A start supersedes the earlier PENDING row (its OTP and selfie cannot be resumed).
    expect((await beneficiary(a.beneficiaryId))?.status).toBe('FAILED');
    expect(await stateEvents(a.beneficiaryId)).toContainEqual({
      from_status: 'PENDING',
      to_status: 'FAILED',
      cause: 'SUPERSEDED',
    });
    // Two verify requests of the same account at once: the OTP is consumed once.
    const [r1, r2] = await Promise.all([
      postVerify(p, b.beneficiaryId, verifyBody(b)),
      postVerify(p, b.beneficiaryId, verifyBody(b)),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect(['OTP_ALREADY_USED', 'STATE_CONFLICT']).toContain((loser.body as { code: string }).code);
    const { rows } = await owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM app.pay_beneficiary WHERE person_id = $1 AND status = 'VERIFIED'`,
      [p.userId],
    );
    expect(rows[0]?.n).toBe('1');
  });

  it('T-BEN-03: wrong OTP → OTP_INVALID; selfie mismatch → SELFIE_MISMATCH; the beneficiary stays PENDING', async () => {
    const p = await verifiedPerson();
    const s = await start(p, bank(MATCH_ACCOUNT));
    const wrong = s.code === '000000' ? '111111' : '000000';
    const bad = await postVerify(p, s.beneficiaryId, { ...verifyBody(s), code: wrong }).expect(401);
    expect(bad.body).toMatchObject({
      code: 'OTP_INVALID',
      attemptsLeft: expect.any(Number) as unknown,
    });
    expect((await beneficiary(s.beneficiaryId))?.status).toBe('PENDING');
    // The wrong code was counted after the rollback; the right one still works for the selfie step.
    kyc.chooseRematch(s.sessionRef, false);
    const mismatch = await postVerify(p, s.beneficiaryId, verifyBody(s)).expect(403);
    expect(mismatch.body).toMatchObject({ code: 'SELFIE_MISMATCH' });
    expect(await beneficiary(s.beneficiaryId)).toMatchObject({
      status: 'PENDING',
      name_match_bp: null,
    });
    expect(await providerCalls(s.beneficiaryId)).toEqual([]);
    // The code and the re-match were used: a replay with another key cannot pass the selfie step.
    const again = await postVerify(p, s.beneficiaryId, verifyBody(s)).expect(409);
    expect(again.body).toMatchObject({ code: 'OTP_ALREADY_USED' });
    expect(await outbox('money.beneficiary.verified', s.beneficiaryId)).toEqual([]);
    // Someone else's beneficiary, or an unknown id → NOT_FOUND.
    const other = await verifiedPerson();
    await postVerify(other, s.beneficiaryId, verifyBody(s)).expect(404);
    await postVerify(other, 'not-a-uuid', verifyBody(s)).expect(404);
  });

  it('T-BEN-03 (P5-10 stub panel): the in-page selfie stub route gives the session to verify with; NO_MATCH → SELFIE_MISMATCH; own open re-match only', async () => {
    const p = await verifiedPerson();
    await fake.configure({ matchName: p.legalName });
    const started = (await postStart(p, bank(MATCH_ACCOUNT)).expect(201)).body as {
      beneficiaryId: string;
      otp: { challengeId: string };
      rematch: { attemptId: string; provider: { url: string } };
    };
    const code = messaging.last()?.code ?? '';
    const stub = (r: request.Test) => r.set('Idempotency-Key', randomUUID());
    const choose = (who: Person, attemptId: string, outcome: string) =>
      stub(auth(request(server).post(`/api/v1/kyc/rematch/${attemptId}/stub-result`), who)).send({
        outcome,
      });
    // Another person, an unknown or malformed id, an unknown outcome → refused; a KYC attempt is not a re-match.
    const other = await verifiedPerson();
    await choose(other, started.rematch.attemptId, 'MATCH').expect(404);
    await choose(p, randomUUID(), 'MATCH').expect(404);
    await choose(p, 'not-a-uuid', 'MATCH').expect(404);
    await choose(p, started.rematch.attemptId, 'MAYBE').expect(400);
    const picked = await choose(p, started.rematch.attemptId, 'NO_MATCH').expect(200);
    const ref = (picked.body as { providerSessionRef: string }).providerSessionRef;
    expect(ref).toBe(kyc.rematchSessions.get(started.rematch.attemptId));
    const mismatch = await postVerify(p, started.beneficiaryId, {
      challengeId: started.otp.challengeId,
      code,
      rematchProviderRef: ref,
    }).expect(403);
    expect(mismatch.body).toMatchObject({ code: 'SELFIE_MISMATCH' });
    expect((await beneficiary(started.beneficiaryId))?.status).toBe('PENDING');
    // The re-match was used: the stub refuses a finished attempt.
    await choose(p, started.rematch.attemptId, 'MATCH').expect(404);

    // A new start, MATCH on the stub panel → VERIFIED.
    const again = (await postStart(p, bank(MATCH_ACCOUNT)).expect(201)).body as typeof started;
    const code2 = messaging.last()?.code ?? '';
    const ok = await choose(p, again.rematch.attemptId, 'MATCH').expect(200);
    await postVerify(p, again.beneficiaryId, {
      challengeId: again.otp.challengeId,
      code: code2,
      rematchProviderRef: (ok.body as { providerSessionRef: string }).providerSessionRef,
    }).expect(200);
    expect((await beneficiary(again.beneficiaryId))?.status).toBe('VERIFIED');
  });

  it('T-BEN-04: provider rejects the account → FAILED, BENEFICIARY_INVALID with the reason; TIMEOUT → PAYMENT_UNAVAILABLE, stays PENDING', async () => {
    const p = await verifiedPerson();
    const s = await start(p, bank(INVALID_ACCOUNT));
    const res = await postVerify(p, s.beneficiaryId, verifyBody(s)).expect(409);
    expect(res.body).toMatchObject({ code: 'BENEFICIARY_INVALID', reason: 'ACCOUNT_INVALID' });
    expect((await beneficiary(s.beneficiaryId))?.status).toBe('FAILED');
    expect(await stateEvents(s.beneficiaryId)).toContainEqual({
      from_status: 'PENDING',
      to_status: 'FAILED',
      cause: 'ACCOUNT_INVALID',
    });
    expect(await providerCalls(s.beneficiaryId)).toEqual([
      { kind: 'VALIDATE', ref: `beneficiary:${s.beneficiaryId}` },
    ]);
    await postVerify(p, s.beneficiaryId, verifyBody(s)).expect(409);

    const t = await start(p, bank(MATCH_ACCOUNT));
    await fake.queue([{ op: 'validateBeneficiary', outcome: 'TIMEOUT' }]);
    const unavailable = await postVerify(p, t.beneficiaryId, verifyBody(t)).expect(503);
    expect(unavailable.body).toMatchObject({ code: 'PAYMENT_UNAVAILABLE', retryAfterSeconds: 30 });
    expect((await beneficiary(t.beneficiaryId))?.status).toBe('PENDING');
    // Retried with a new start (new OTP and selfie): verified.
    const retry = await start(p, bank(MATCH_ACCOUNT));
    await postVerify(p, retry.beneficiaryId, verifyBody(retry)).expect(200);
    expect((await beneficiary(t.beneficiaryId))?.status).toBe('FAILED');
  });

  it('T-BEN-05 / T-REV-19: name mismatch → PENDING, name_match_bp 0, 202 IN_REVIEW, one BENEFICIARY_NAME_REVIEW item per person', async () => {
    const p = await verifiedPerson();
    const s = await start(p, bank(MISMATCH_ACCOUNT));
    const res = await postVerify(p, s.beneficiaryId, verifyBody(s)).expect(202);
    expect(res.body).toEqual({
      status: 'IN_REVIEW',
      beneficiaryId: s.beneficiaryId,
      masked: 'XXXXXX0002 · IFSC HDFC0…',
      verifiedAt: null,
      holdUntil: null,
    });
    const row = await beneficiary(s.beneficiaryId);
    expect(row).toMatchObject({ status: 'PENDING', name_match_bp: 0 });
    expect(row?.name_at_bank_enc).not.toBeNull();
    expect(await outbox('money.beneficiary.name_review_needed', s.beneficiaryId)).toEqual([
      { personId: p.userId, beneficiaryId: s.beneficiaryId },
    ]);
    expect(await changedAt(p.userId)).toBeNull();
    expect((await getMine(p).expect(200)).body).toEqual({
      current: null,
      pending: { id: s.beneficiaryId, kind: 'BANK', masked: s.masked, status: 'IN_REVIEW' },
      holdUntil: null,
    });
    await worker.drain(['backoffice', 'comms']);
    const items = await reviewItems(p.userId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: 'BENEFICIARY_NAME_REVIEW', status: 'OPEN' });
    expect(items[0]?.sla_due_at.getTime()).toBe((items[0]?.created_at.getTime() ?? 0) + 24 * HOUR);
    // An account in review cannot be verified again; a second mismatch while one is open opens no second item.
    await postVerify(p, s.beneficiaryId, verifyBody(s)).expect(409);
    const s2 = await start(p, bank(MISMATCH_ACCOUNT));
    expect((await beneficiary(s.beneficiaryId))?.status).toBe('PENDING'); // not superseded while in review
    await postVerify(p, s2.beneficiaryId, verifyBody(s2)).expect(202);
    await worker.drain(['backoffice', 'comms']);
    expect(await reviewItems(p.userId)).toHaveLength(1);
  });

  it('T-BEN-06: payee registration only when the adapter requires it', async () => {
    const p = await verifiedPerson();
    const off = await addAccount(p, bank(MATCH_ACCOUNT));
    expect((await beneficiary(off.started.beneficiaryId))?.payee_ref).toBeNull();
    expect(await payeeCalls()).toEqual([]);

    await fake.capabilities(true);
    const on = await addAccount(p, { kind: 'UPI', upiId: MATCH_UPI });
    const id = on.started.beneficiaryId;
    expect((await beneficiary(id))?.payee_ref).toMatch(/^payee_/);
    expect(await payeeCalls()).toHaveLength(1);
    expect(await providerCalls(id)).toEqual([
      { kind: 'VALIDATE', ref: `beneficiary:${id}` },
      { kind: 'REGISTER_PAYEE', ref: `payee:${id}` },
    ]);
    expect(await app.get(MoneyBeneficiaries).getVerified(p.userId)).toMatchObject({
      beneficiaryId: id,
      payeeRef: (await beneficiary(id))?.payee_ref,
    });

    // Registration unreachable → PAYMENT_UNAVAILABLE, the account stays PENDING.
    const t = await start(p, bank(MATCH_ACCOUNT));
    await fake.queue([{ op: 'registerPayee', outcome: 'TIMEOUT' }]);
    await postVerify(p, t.beneficiaryId, verifyBody(t)).expect(503);
    expect((await beneficiary(t.beneficiaryId))?.status).toBe('PENDING');
    expect((await beneficiary(id))?.status).toBe('VERIFIED');
  });

  it('T-BEN-07: KYC not verified → KYC_REQUIRED; format errors name paths only; rate limit; SUSPENDED served', async () => {
    const plain = await signIn();
    const notVerified = { ...plain, legalName: '' };
    const res = await postStart(notVerified, bank(MATCH_ACCOUNT)).expect(403);
    expect(res.body).toMatchObject({ code: 'KYC_REQUIRED', kycStatus: 'NOT_STARTED' });

    const p = await verifiedPerson();
    const invalid = await postStart(p, {
      kind: 'BANK',
      accountNumber: '12ab',
      ifsc: 'hdfc1',
    }).expect(400);
    expect((invalid.body as { code: string }).code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(invalid.body)).not.toContain('12ab');
    expect(JSON.stringify(invalid.body)).not.toContain('hdfc1');
    const paths = (invalid.body as { errors: { path: string }[] }).errors.map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(['accountNumber', 'ifsc']));
    await postStart(p, { kind: 'UPI', upiId: 'no-at-sign' }).expect(400);
    await postStart(p, { kind: 'UPI', accountNumber: MATCH_ACCOUNT }).expect(400);

    // SUSPENDED accounts are served (App Flow §3.3).
    const q = await verifiedPerson();
    await owner.query(`UPDATE app.idn_user SET status = 'SUSPENDED' WHERE id = $1`, [q.userId]);
    await getMine(q).expect(200);
    // BENEFICIARY_RATE_LIMIT: 5 starts per user per day (every attempt counts, as the other write limits).
    // (The per-number OTP send budget, 5 per hour, is emptied between starts: this checks the start limit alone.)
    for (let i = 0; i < 5; i += 1) {
      await owner.query(`DELETE FROM app.plt_rate_limit_bucket WHERE bucket_key LIKE 'otp:%'`);
      await start(q, bank(MATCH_ACCOUNT));
    }
    await owner.query(`DELETE FROM app.plt_rate_limit_bucket WHERE bucket_key LIKE 'otp:%'`);
    const limited = await postStart(q, bank(MATCH_ACCOUNT)).expect(429);
    expect(limited.body).toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('T-BEN-07 (privacy): details encrypted at rest, masked in responses, anonymised by anonymiseSubject', async () => {
    const p = await verifiedPerson();
    const { started } = await addAccount(p, bank(MATCH_ACCOUNT));
    const row = await beneficiary(started.beneficiaryId);
    expect(row?.details_enc).not.toBeNull();
    expect(row?.details_enc?.toString('latin1')).not.toContain(MATCH_ACCOUNT);
    expect(row?.name_at_bank_enc?.toString('latin1')).not.toContain(p.legalName);
    const mine = JSON.stringify((await getMine(p).expect(200)).body);
    expect(mine).not.toContain(MATCH_ACCOUNT);
    expect(mine).not.toContain(IFSC);

    expect(await app.get(MoneyBeneficiaries).anonymiseSubject(p.userId)).toBe(1);
    expect(await beneficiary(started.beneficiaryId)).toMatchObject({
      details_enc: null,
      name_at_bank_enc: null,
      masked: '****',
      status: 'VERIFIED',
    });
    expect(await app.get(MoneyBeneficiaries).anonymiseSubject(p.userId)).toBe(0);
  });

  it('T-PRV-MON-01 (beneficiary flows): no UPI ID, account number, IFSC, name at the bank or OTP in logs, events or the provider call log', async () => {
    const p = await verifiedPerson();
    const first = await addAccount(p, bank(MATCH_ACCOUNT));
    const second = await addAccount(p, { kind: 'UPI', upiId: MATCH_UPI });
    const review = await start(p, bank(MISMATCH_ACCOUNT));
    await postVerify(p, review.beneficiaryId, verifyBody(review)).expect(202);
    const invalid = await start(p, bank(INVALID_ACCOUNT));
    await postVerify(p, invalid.beneficiaryId, verifyBody(invalid)).expect(409);
    await worker.drain(['backoffice', 'comms']);

    const secrets = [
      MATCH_ACCOUNT,
      MISMATCH_ACCOUNT,
      INVALID_ACCOUNT,
      IFSC,
      MATCH_UPI,
      p.legalName,
      'Rahul Mismatch',
      first.started.code,
      second.started.code,
    ];
    const text = [
      logs.text(),
      workerLogs.text(),
      JSON.stringify(
        (
          await owner.query(
            `SELECT payload FROM app.plt_outbox WHERE event_name LIKE 'money.beneficiary.%'`,
          )
        ).rows,
      ),
      JSON.stringify((await owner.query(`SELECT * FROM app.pay_provider_call`)).rows),
      JSON.stringify((await owner.query(`SELECT * FROM app.pay_state_event`)).rows),
    ].join('\n');
    for (const secret of secrets) expect(text).not.toContain(secret);
  });
});

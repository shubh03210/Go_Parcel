// Travel Partner profile, vehicles and vehicle documents through HTTP and the `vehicles.*` contracts against a
// migrated database (Plan P3-05; network spec §3.3, §8, §10.1, §11; KYC-005, PD-19, OP-13, OP-14, OP-24; tests
// T-TRV-01, T-TRV-02 (upload; the publish half is in trips.test.ts), T-TRV-03, T-TRV-04 and the vehicle part of
// T-DB-NET-01); P3-09 adds the master-data reads GET /cities and GET /places (network spec §10.1, OP-4; the
// endpoint half of T-NET-08 and T-NET-09).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { type Actor, LEGAL_DOCUMENTS } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { NetworkVehicles } from '../../src/modules/network/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { sha256Hex } from '../../src/platform/files/index.js';
import { Switches } from '../../src/platform/switches/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { InMemoryObjectStorage, jpegBytes, pdfBytes } from '../support/in-memory-storage';
import { startMessagingApp } from '../support/messaging-app';
import { insertRow, rows } from '../support/rows';

const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const LEGAL_NAME = 'Asha Kumari Verma';

interface User {
  token: string;
  userId: string;
}

type Body = Record<string, unknown>;

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

describe('network Travel Partner profile, vehicles and documents (P3-05)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let vehicles: NetworkVehicles;
  let crypto: Crypto;
  let staff: Actor;
  const clock = new TestClock('2026-12-20T00:00:00Z');
  const storage = new InMemoryObjectStorage(clock);
  const messaging = new FakeMessagingAdapter();

  const send = (method: 'post' | 'patch', u: User, path: string, body: Body = {}) =>
    request(server)
      [method](`/api/v1${path}`)
      .set('Authorization', `Bearer ${u.token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const post = (u: User, path: string, body?: Body) => send('post', u, path, body);
  const patch = (u: User, path: string, body: Body) => send('patch', u, path, body);
  const get = (u: User, path: string) =>
    request(server).get(`/api/v1${path}`).set('Authorization', `Bearer ${u.token}`);

  let phoneSeq = 0;
  const signIn = async (): Promise<User> => {
    clock.advance(31_000);
    const phone = `+9197${String(++phoneSeq).padStart(8, '0')}`;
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
    return { token, userId: claimsOf(token)['sub'] as string };
  };
  /** A signed-in user whose profile exists with the rules accepted, and a VERIFIED KYC legal name. */
  const partner = async (): Promise<User> => {
    const u = await signIn();
    await patch(u, '/me/travel-settings', { rulesAccepted: true }).expect(200);
    let [record] = (
      await owner.query<{ id: string }>('SELECT id::text FROM app.kyc_record WHERE user_id = $1', [
        u.userId,
      ])
    ).rows;
    if (record === undefined) {
      record = { id: randomUUID() };
      await insertRow(owner, 'kyc_record', {
        id: record.id,
        updated_at: clock.now(),
        user_id: u.userId,
      });
    }
    const recordId = record.id;
    const name = await crypto.encrypt(
      Buffer.from(LEGAL_NAME, 'utf8'),
      `kyc_record.legal_name_enc:${recordId}`,
    );
    await owner.query(
      `UPDATE app.kyc_record SET status = 'VERIFIED', verified_at = $2, legal_name_enc = $3 WHERE id = $1`,
      [recordId, clock.now(), name],
    );
    return u;
  };
  let plateSeq = 1000;
  const addVehicle = async (u: User, registration = `MP09AB${String(++plateSeq)}`) => {
    const res = await post(u, '/vehicles', {
      registration,
      makeModel: 'Maruti Swift',
      colour: 'White',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body as { vehicleId: string }).vehicleId;
  };
  /** Upload URL, PUT to the store, complete. Returns the document id. */
  const uploadDocument = async (u: User, vehicleId: string, fields: Body): Promise<string> => {
    // Ids are UUIDv7 from the test clock: without a step, two uploads in the same millisecond tie on created_at
    // and their id order is random, so "the newest document of a kind" would be nondeterministic.
    clock.advance(1_000);
    const bytes = jpegBytes();
    const res = await post(u, `/vehicles/${vehicleId}/documents`, {
      contentType: 'image/jpeg',
      byteSize: bytes.length,
      ...fields,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const body = res.body as { documentId: string; upload: { url: string } };
    expect(storage.put(body.upload.url, bytes, 'image/jpeg')).toBe(200);
    const done = await post(u, `/vehicles/${vehicleId}/documents/${body.documentId}/complete`, {
      sha256: sha256Hex(bytes),
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toEqual({ status: 'PENDING' });
    return body.documentId;
  };
  const vehicleStatus = async (vehicleId: string) =>
    (
      await owner.query<{ status: string; verified_at: Date | null }>(
        'SELECT status, verified_at FROM app.trv_vehicle WHERE id = $1',
        [vehicleId],
      )
    ).rows[0];
  const vehicleEvents = async (vehicleId: string) =>
    (
      await owner.query<{ from_status: string | null; to_status: string; cause: string }>(
        `SELECT from_status, to_status, cause FROM app.trv_state_event
          WHERE aggregate_id = $1 ORDER BY created_at, id`,
        [vehicleId],
      )
    ).rows;
  const setOnboarding = async (state: 'ON' | 'PAUSED'): Promise<void> => {
    await owner.query(
      `UPDATE app.plt_switch SET state = $1 WHERE key = 'SWITCH-TRAVELER-ONBOARDING' AND scope_id IS NULL`,
      [state],
    );
    await app.get(Switches).reload();
  };
  const codeOf = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      if (error instanceof DomainError) return error.code;
      throw error;
    }
    return 'ok';
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
      storage,
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    vehicles = app.get(NetworkVehicles);
    crypto = app.get(Crypto);
    staff = { type: 'STAFF', id: await rows.staff(owner), roles: ['OPS'] };
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  it('PATCH /me/travel-settings creates the profile with any body, records the rules once and the cash opt-in (PD-19, OP-24)', async () => {
    const u = await signIn();
    expect((await get(u, '/me/travel-settings').expect(200)).body).toEqual({
      exists: false,
      cashOptIn: false,
      rulesAcceptedAt: null,
      hasPublishedTrip: false,
      vehicles: [],
    });
    expect((await patch(u, '/me/travel-settings', {}).expect(200)).body).toMatchObject({
      exists: true,
      cashOptIn: false,
      rulesAcceptedAt: null,
    });
    // No rules accepted yet: no trip and no vehicle (OP-24).
    expect((await post(u, '/trips', { mode: 'BUS' }).expect(409)).body).toMatchObject({
      code: 'TRAVEL_SETUP_REQUIRED',
    });
    expect(
      (
        await post(u, '/vehicles', {
          registration: 'MP09ZZ0001',
          makeModel: 'Maruti Swift',
          colour: 'White',
        }).expect(409)
      ).body,
    ).toMatchObject({ code: 'TRAVEL_SETUP_REQUIRED' });

    const accepted = (await patch(u, '/me/travel-settings', { rulesAccepted: true }).expect(200))
      .body as { rulesAcceptedAt: string };
    expect(accepted.rulesAcceptedAt).toBe(clock.now().toISOString());
    clock.advance(60_000);
    const again = (await patch(u, '/me/travel-settings', { rulesAccepted: true }).expect(200))
      .body as { rulesAcceptedAt: string };
    expect(again.rulesAcceptedAt).toBe(accepted.rulesAcceptedAt);
    await patch(u, '/me/travel-settings', { rulesAccepted: false }).expect(200);

    const on = await patch(u, '/me/travel-settings', { cashOptIn: true }).expect(200);
    expect(on.body).toMatchObject({ cashOptIn: true });
    const profile = (
      await owner.query<{ cash_opt_in_at: Date | null; rules_accepted_at: Date | null }>(
        'SELECT cash_opt_in_at, rules_accepted_at FROM app.trv_traveler_profile WHERE user_id = $1',
        [u.userId],
      )
    ).rows[0];
    expect(profile?.cash_opt_in_at).toEqual(clock.now());
    expect(profile?.rules_accepted_at?.toISOString()).toBe(accepted.rulesAcceptedAt);
    await post(u, '/trips', { mode: 'BUS' }).expect(201);
    await patch(u, '/me/travel-settings', { cashOptIn: 'yes' }).expect(400);
  });

  it('T-TRV-01: onboarding paused — creating a profile, adding a vehicle and a first cash opt-in → SERVICE_PAUSED; an existing profile toggling cash after an earlier opt-in → OK', async () => {
    const newcomer = await signIn();
    const existing = await partner();
    const optedBefore = await partner();
    await patch(optedBefore, '/me/travel-settings', { cashOptIn: true }).expect(200);
    await patch(optedBefore, '/me/travel-settings', { cashOptIn: false }).expect(200);

    await setOnboarding('PAUSED');
    try {
      const paused = { code: 'SERVICE_PAUSED', switchKey: 'SWITCH-TRAVELER-ONBOARDING' };
      expect((await patch(newcomer, '/me/travel-settings', {}).expect(409)).body).toMatchObject(
        paused,
      );
      expect((await get(newcomer, '/me/travel-settings').expect(200)).body).toMatchObject({
        exists: false,
      });
      expect(
        (
          await post(existing, '/vehicles', {
            registration: 'MP09ZZ0002',
            makeModel: 'Maruti Swift',
            colour: 'White',
          }).expect(409)
        ).body,
      ).toMatchObject(paused);
      expect(
        (await patch(existing, '/me/travel-settings', { cashOptIn: true }).expect(409)).body,
      ).toMatchObject(paused);
      // Existing Travel Partners are not affected otherwise (arch §7.7).
      await patch(existing, '/me/travel-settings', { rulesAccepted: true }).expect(200);
      await post(existing, '/trips', { mode: 'BUS' }).expect(201);
      expect(
        (await patch(optedBefore, '/me/travel-settings', { cashOptIn: true }).expect(200)).body,
      ).toMatchObject({ cashOptIn: true });
      await patch(optedBefore, '/me/travel-settings', { cashOptIn: false }).expect(200);
    } finally {
      await setOnboarding('ON');
    }
    await patch(newcomer, '/me/travel-settings', {}).expect(200);
    await patch(existing, '/me/travel-settings', { cashOptIn: true }).expect(200);
  });

  it('a RESTRICTED account cannot create a profile or opt in to cash for the first time (ACCOUNT_RESTRICTED); turning cash off still works', async () => {
    const u = await partner();
    const fresh = await signIn();
    for (const user of [u, fresh]) {
      await owner.query(
        `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
         VALUES ($1, $2, $3, 'RISK', $2, 'SYSTEM')`,
        [randomUUID(), clock.now(), user.userId],
      );
      await owner.query(
        `UPDATE app.idn_user SET status = 'RESTRICTED', status_reason = 'RISK' WHERE id = $1`,
        [user.userId],
      );
    }
    expect((await patch(fresh, '/me/travel-settings', {}).expect(403)).body).toMatchObject({
      code: 'ACCOUNT_RESTRICTED',
      restrictionReasons: ['RISK'],
    });
    expect(
      (await patch(u, '/me/travel-settings', { cashOptIn: true }).expect(403)).body,
    ).toMatchObject({ code: 'ACCOUNT_RESTRICTED' });
    await patch(u, '/me/travel-settings', { cashOptIn: false }).expect(200);
    expect(
      (
        await post(u, '/vehicles', {
          registration: 'MP09ZZ0003',
          makeModel: 'Maruti Swift',
          colour: 'White',
        }).expect(403)
      ).body,
    ).toMatchObject({ code: 'ACCOUNT_RESTRICTED' });
  });

  it('POST /vehicles normalises the registration; GET /vehicles masks it; a bad registration → VALIDATION_FAILED', async () => {
    const u = await partner();
    const vehicleId = await addVehicle(u, 'mp 09-ab 4321');
    const list = (await get(u, '/vehicles').expect(200)).body as { items: Body[] };
    expect(list.items).toEqual([
      {
        id: vehicleId,
        registrationMasked: 'MP09AB••21',
        makeModel: 'Maruti Swift',
        colour: 'White',
        status: 'PENDING',
        verifiedAt: null,
        documents: [],
        insuranceExpiresOn: null,
      },
    ]);
    expect(JSON.stringify(list)).not.toContain('MP09AB4321');
    expect(await vehicleEvents(vehicleId)).toEqual([
      { from_status: null, to_status: 'PENDING', cause: 'CREATED' },
    ]);
    expect((await get(u, '/me/travel-settings').expect(200)).body).toMatchObject({
      vehicles: [{ id: vehicleId, status: 'PENDING' }],
    });
    const bad = await post(u, '/vehicles', {
      registration: 'NOT A PLATE',
      makeModel: 'Maruti Swift',
      colour: 'White',
    }).expect(400);
    expect(bad.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    // Another user's vehicle does not exist for this user.
    const other = await partner();
    await post(other, `/vehicles/${vehicleId}/documents`, {
      kind: 'REGISTRATION',
      contentType: 'image/jpeg',
      byteSize: 100,
    }).expect(404);
    expect(
      ((await get(other, '/vehicles').expect(200)).body as { items: unknown[] }).items,
    ).toEqual([]);
  });

  it('T-TRV-02 (upload): an already-expired insurance → VEHICLE_INSURANCE_EXPIRED; insurance without expiresOn → VALIDATION_FAILED; documents accept JPEG, WebP and PDF', async () => {
    const u = await partner();
    const vehicleId = await addVehicle(u);
    expect(
      (
        await post(u, `/vehicles/${vehicleId}/documents`, {
          kind: 'INSURANCE',
          expiresOn: '2026-12-19',
          contentType: 'image/jpeg',
          byteSize: 100,
        }).expect(409)
      ).body,
    ).toMatchObject({ code: 'VEHICLE_INSURANCE_EXPIRED' });
    expect(
      (
        await post(u, `/vehicles/${vehicleId}/documents`, {
          kind: 'INSURANCE',
          contentType: 'image/jpeg',
          byteSize: 100,
        }).expect(400)
      ).body,
    ).toMatchObject({ errors: [{ path: 'expiresOn', code: 'required' }] });
    await post(u, `/vehicles/${vehicleId}/documents`, {
      kind: 'REGISTRATION',
      contentType: 'image/png',
      byteSize: 100,
    }).expect(400);
    // Valid today (India time) is accepted.
    await uploadDocument(u, vehicleId, { kind: 'INSURANCE', expiresOn: '2026-12-20' });
    const pdf = pdfBytes();
    const res = await post(u, `/vehicles/${vehicleId}/documents`, {
      kind: 'REGISTRATION',
      contentType: 'application/pdf',
      byteSize: pdf.length,
    }).expect(201);
    const body = res.body as { documentId: string; upload: { url: string } };
    // Not uploaded yet → upload_missing; then the real file; a repeat complete returns the status.
    expect(
      (
        await post(u, `/vehicles/${vehicleId}/documents/${body.documentId}/complete`, {
          sha256: sha256Hex(pdf),
        }).expect(400)
      ).body,
    ).toMatchObject({ errors: [{ path: 'upload', code: 'upload_missing' }] });
    expect(storage.put(body.upload.url, pdf, 'application/pdf')).toBe(200);
    for (let i = 0; i < 2; i++) {
      expect(
        (
          await post(u, `/vehicles/${vehicleId}/documents/${body.documentId}/complete`, {
            sha256: sha256Hex(pdf),
          }).expect(200)
        ).body,
      ).toEqual({ status: 'PENDING' });
    }
  });

  it('T-TRV-03: licence nameOnDocument MISMATCH → staff approve without nameMatchConfirmed is refused; with it → approved and audited; a MATCH needs no confirmation', async () => {
    const u = await partner();
    const vehicleId = await addVehicle(u);
    const licence = await uploadDocument(u, vehicleId, {
      kind: 'DRIVING_LICENCE',
      number: 'MP0920190001234',
      nameOnDocument: 'Ravi Shankar',
    });
    let refused: unknown;
    try {
      await vehicles.decideDocument(licence, 'APPROVE', {}, staff);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(DomainError);
    expect((refused as DomainError).code).toBe('VALIDATION_FAILED');
    expect((refused as DomainError).extra).toMatchObject({
      errors: [{ path: 'nameMatchConfirmed', code: 'name_mismatch' }],
      nameComparison: 'MISMATCH',
    });
    expect(
      await vehicles.decideDocument(licence, 'APPROVE', { nameMatchConfirmed: true }, staff),
    ).toEqual({ documentStatus: 'VERIFIED', vehicleStatus: 'PENDING' });
    const audit = (
      await owner.query<{ action: string; actor_id: string; after: Record<string, unknown> }>(
        `SELECT action, actor_id::text, after FROM app.plt_audit_log
          WHERE entity_id = $1 AND action = 'VEHICLE_REVIEW_DECIDE'`,
        [licence],
      )
    ).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor_id).toBe(staff.id);
    expect(audit[0]?.after).toMatchObject({
      decision: 'APPROVE',
      kind: 'DRIVING_LICENCE',
      kycComparison: 'MISMATCH',
      matchConfirmedByStaff: true,
    });
    expect(JSON.stringify(audit)).not.toContain('Ravi');
    // A decided document cannot be decided again.
    expect(
      await codeOf(vehicles.decideDocument(licence, 'REJECT', { reason: 'OTHER' }, staff)),
    ).toBe('STATE_CONFLICT');

    const second = await addVehicle(u);
    const matching = await uploadDocument(u, second, {
      kind: 'DRIVING_LICENCE',
      nameOnDocument: 'VERMA, Asha K.',
    });
    expect(await vehicles.decideDocument(matching, 'APPROVE', {}, staff)).toMatchObject({
      documentStatus: 'VERIFIED',
    });
    // Only staff decide.
    const user: Actor = { type: 'USER', id: u.userId };
    expect(await codeOf(vehicles.decideDocument(matching, 'APPROVE', {}, user))).toBe('FORBIDDEN');
  });

  it('T-TRV-04: the vehicle is VERIFIED only after the three newest documents are VERIFIED; a new document makes it PENDING again; a rejection → REJECTED until a new upload; duplicate registration → STATE_CONFLICT', async () => {
    const u = await partner();
    const vehicleId = await addVehicle(u, 'MP04CD5678');
    const other = await partner();
    expect(
      (
        await post(other, '/vehicles', {
          registration: 'mp04 cd5678',
          makeModel: 'Tata Nexon',
          colour: 'Blue',
        }).expect(409)
      ).body,
    ).toEqual(expect.objectContaining({ code: 'STATE_CONFLICT' }));

    const licence = await uploadDocument(u, vehicleId, {
      kind: 'DRIVING_LICENCE',
      nameOnDocument: LEGAL_NAME,
    });
    const registration = await uploadDocument(u, vehicleId, {
      kind: 'REGISTRATION',
      number: 'MP04CD5678',
    });
    const insurance = await uploadDocument(u, vehicleId, {
      kind: 'INSURANCE',
      number: 'POL-778899',
      expiresOn: '2027-06-30',
    });
    const queue = await vehicles.listPendingDocuments({ limit: 500 });
    expect(queue.items.map((i) => i.documentId)).toEqual(
      expect.arrayContaining([licence, registration, insurance]),
    );
    expect(queue.items.find((i) => i.documentId === licence)).toMatchObject({
      vehicleId,
      ownerId: u.userId,
      kind: 'DRIVING_LICENCE',
    });

    await vehicles.decideDocument(licence, 'APPROVE', {}, staff);
    await vehicles.decideDocument(registration, 'APPROVE', {}, staff);
    expect((await vehicleStatus(vehicleId))?.status).toBe('PENDING');
    expect(await vehicles.decideDocument(insurance, 'APPROVE', {}, staff)).toEqual({
      documentStatus: 'VERIFIED',
      vehicleStatus: 'VERIFIED',
    });
    expect((await vehicleStatus(vehicleId))?.verified_at).toEqual(clock.now());
    const listed = ((await get(u, '/vehicles').expect(200)).body as { items: Body[] }).items[0];
    expect(listed).toMatchObject({
      status: 'VERIFIED',
      insuranceExpiresOn: '2027-06-30',
      verifiedAt: clock.now().toISOString(),
    });
    expect((listed?.['documents'] as Body[]).map((d) => [d['kind'], d['status']]).sort()).toEqual([
      ['DRIVING_LICENCE', 'VERIFIED'],
      ['INSURANCE', 'VERIFIED'],
      ['REGISTRATION', 'VERIFIED'],
    ]);

    // An update of the insurance sends the vehicle back to review.
    const newer = await uploadDocument(u, vehicleId, {
      kind: 'INSURANCE',
      expiresOn: '2027-12-31',
    });
    expect((await vehicleStatus(vehicleId))?.status).toBe('PENDING');
    // A rejection with its reason → REJECTED; reason required.
    expect(await codeOf(vehicles.decideDocument(newer, 'REJECT', {}, staff))).toBe(
      'VALIDATION_FAILED',
    );
    expect(await vehicles.decideDocument(newer, 'REJECT', { reason: 'EXPIRED' }, staff)).toEqual({
      documentStatus: 'REJECTED',
      vehicleStatus: 'REJECTED',
    });
    const fixed = await uploadDocument(u, vehicleId, {
      kind: 'INSURANCE',
      expiresOn: '2027-12-31',
    });
    expect((await vehicleStatus(vehicleId))?.status).toBe('PENDING');
    await vehicles.decideDocument(fixed, 'APPROVE', {}, staff);
    expect((await vehicleStatus(vehicleId))?.status).toBe('VERIFIED');
    expect(
      (await vehicleEvents(vehicleId)).map((e) => [e.from_status, e.to_status, e.cause]),
    ).toEqual([
      [null, 'PENDING', 'CREATED'],
      ['PENDING', 'VERIFIED', 'APPROVED'],
      ['VERIFIED', 'PENDING', 'DOCUMENTS_SUBMITTED'],
      ['PENDING', 'REJECTED', 'REJECTED:EXPIRED'],
      ['REJECTED', 'PENDING', 'DOCUMENTS_SUBMITTED'],
      ['PENDING', 'VERIFIED', 'APPROVED'],
    ]);
  });

  it('T-DB-NET-01 (vehicles): registration, document number and name stored only as ciphertext (registration also as a blind index); getDocumentForReview decrypts them and is audited with its purpose', async () => {
    const u = await partner();
    const vehicleId = await addVehicle(u, 'MP20EF9012');
    const licence = await uploadDocument(u, vehicleId, {
      kind: 'DRIVING_LICENCE',
      number: 'DL-0420110012345',
      nameOnDocument: LEGAL_NAME,
    });
    const vehicle = (
      await owner.query<{ registration_enc: Buffer; registration_hmac: Buffer }>(
        'SELECT registration_enc, registration_hmac FROM app.trv_vehicle WHERE id = $1',
        [vehicleId],
      )
    ).rows[0];
    expect(vehicle?.registration_enc.toString('latin1')).not.toContain('MP20EF9012');
    expect(vehicle?.registration_hmac.equals(crypto.blindIndex('REGISTRATION', 'MP20EF9012'))).toBe(
      true,
    );
    const document = (
      await owner.query<{ number_enc: Buffer; name_on_doc_enc: Buffer }>(
        'SELECT number_enc, name_on_doc_enc FROM app.trv_vehicle_document WHERE id = $1',
        [licence],
      )
    ).rows[0];
    expect(document?.number_enc.toString('latin1')).not.toContain('0420110012345');
    expect(document?.name_on_doc_enc.toString('latin1')).not.toContain('Asha');

    const review = await vehicles.getDocumentForReview(licence, staff, 'VEHICLE_REVIEW');
    expect(review).toMatchObject({
      documentId: licence,
      vehicleId,
      ownerId: u.userId,
      kind: 'DRIVING_LICENCE',
      status: 'PENDING',
      registration: 'MP20EF9012',
      number: 'DL-0420110012345',
      nameOnDocument: LEGAL_NAME,
      nameComparison: 'MATCH',
    });
    expect(review.downloadUrl).toMatch(/^memory:\/\/download\//);
    const audit = (
      await owner.query<{ note: string; actor_id: string }>(
        `SELECT note, actor_id::text FROM app.plt_audit_log
          WHERE entity_id = $1 AND action = 'VEHICLE_DOCUMENT_VIEW'`,
        [licence],
      )
    ).rows;
    expect(audit).toEqual([{ note: 'VEHICLE_REVIEW', actor_id: staff.id }]);
  });
  it('T-NET-08: GET /cities lists the active cities by name; pilotOnly=true only the pilot ones; an inactive city is left out', async () => {
    const u = await signIn();
    const hidden = await rows.city(owner, { name: 'Zz Inactive City', active: false });
    const extra = await rows.city(owner, { name: 'Zz Other City', is_pilot: false });
    const all = await get(u, '/cities').expect(200);
    const items = (
      all.body as { items: { id: string; name: string; nameHi: unknown; state: string }[] }
    ).items;
    expect(items.map((c) => c.id)).toContain(extra);
    expect(items.map((c) => c.id)).not.toContain(hidden);
    const names = items.map((c) => c.name);
    expect(names).toEqual([...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(Object.keys(items[0] ?? {}).sort()).toEqual(['id', 'name', 'nameHi', 'state']);
    expect(items[0]?.nameHi).toBeNull();
    const pilot = await get(u, '/cities?pilotOnly=true').expect(200);
    expect((pilot.body as { items: { name: string }[] }).items.map((c) => c.name)).toEqual([
      'Bhopal',
      'Indore',
      'Satna',
    ]);
    await get(u, '/cities?pilotOnly=yes').expect(400);
  });

  it('T-NET-08 / T-NET-09: GET /places filters by city and type; a meeting point only when public and active (ROUTE-002)', async () => {
    const u = await signIn();
    const cityId = await rows.city(owner, { name: 'Zz Places City' });
    const open = await rows.place(owner, cityId, { type: 'MEETING_POINT', name: 'A public point' });
    const closed = await rows.place(owner, cityId, {
      type: 'MEETING_POINT',
      name: 'B private point',
      is_public: false,
    });
    const gone = await rows.place(owner, cityId, {
      type: 'MEETING_POINT',
      name: 'C retired point',
      active: false,
    });
    const stand = await rows.place(owner, cityId, { type: 'BUS_STAND', name: 'D bus stand' });
    type Place = { id: string; type: string; cityId: string; code: unknown; location: unknown };
    const list = async (query: string): Promise<Place[]> =>
      ((await get(u, `/places?${query}`).expect(200)).body as { items: Place[] }).items;

    const points = await list(`cityId=${cityId}&type=MEETING_POINT`);
    expect(points.map((p) => p.id)).toEqual([open]);
    expect(points.map((p) => p.id)).not.toContain(closed);
    expect(points.map((p) => p.id)).not.toContain(gone);
    expect(points[0]).toMatchObject({
      type: 'MEETING_POINT',
      cityId,
      code: null,
      location: { lat: 28.6, lon: 77.2 },
    });
    expect((await list(`cityId=${cityId}`)).map((p) => p.id)).toEqual([open, stand]);
    // Seeded stations carry their station code.
    const stations = await list('type=STATION');
    expect(stations.length).toBeGreaterThan(0);
    expect(stations.every((p) => p.type === 'STATION' && typeof p.code === 'string')).toBe(true);
    await get(u, '/places?type=AIRPORT').expect(400);
    await get(u, '/places?cityId=not-a-uuid').expect(400);
  });
});

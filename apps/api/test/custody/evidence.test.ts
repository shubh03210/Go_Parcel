// Evidence photos (Plan P6-06; custody spec §3.3, §9, §21 T-EVD-01 … 05, 07, OP-12, OP-13; arch §8.10; HAND-003,
// HAND-004 AC 4, HAND-007, BR-15, BR-29). Bookings are inserted as rows (owner); deliveries are created and handovers
// verified through the custody contracts on the worker's modules; the evidence routes run over HTTP in the app (api_rw)
// for parties signed in with a WhatsApp OTP and staff with access tokens. One in-memory object store is shared by the
// app and the worker (the phone's PUT and the browser's GET go through it); the replica is made by the kernel handler
// through `worker.drain(['platform'])`; the photo sweeper runs through the kernel sweep (twice and concurrently).
import 'reflect-metadata';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EVIDENCE_PER_STAGE_MAX,
  LEGAL_DOCUMENTS,
  LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY,
  SHORT_CODE_ALPHABET,
  type StaffRole,
} from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import { readStoredZip, verifyEvidenceZip } from '../../scripts/evidence-verify.mts';
import { Sessions } from '../../src/modules/access/application/sessions.js';
import { Tokens } from '../../src/modules/access/application/tokens.js';
import { PhotoSweeper } from '../../src/modules/custody/application/evidence.js';
import { codeAad } from '../../src/modules/custody/application/handover-codes.js';
import {
  CustodyDeliveries,
  CustodyEvidence,
  CustodyHandover,
} from '../../src/modules/custody/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto, LocalEd25519Signer } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { FileIntegrity } from '../../src/platform/files/index.js';
import { Sweep } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { InMemoryObjectStorage, jpegBytes } from '../support/in-memory-storage';
import { startMessagingApp } from '../support/messaging-app';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PRICE = 14_900;

type Body = Record<string, unknown>;

const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
/** A distinct JPEG per call (the body differs), so each photo has its own checksum. */
let photoSeq = 0;
const photo = (size = 4096): Uint8Array => {
  const bytes = jpegBytes(size);
  bytes[100] = ++photoSeq % 256;
  bytes[101] = Math.floor(photoSeq / 256) % 256;
  return bytes;
};
/** A JPEG with an EXIF (APP1) segment, as a phone camera writes one. */
const jpegWithExif = (): Uint8Array => {
  const body = photo(2048);
  const app1 = [
    0xff,
    0xe1,
    0x00,
    0x10,
    ...Buffer.from('Exif\0\0'),
    ...new Array<number>(8).fill(0),
  ];
  return new Uint8Array([0xff, 0xd8, ...app1, ...body.subarray(2)]);
};

interface Setup {
  bookingId: string;
  tripId: string;
  senderId: string;
  travelerId: string;
  deliveryId: string;
}

interface StaffMember {
  token: string;
  staffId: string;
}

describe('evidence: upload, checksum, replica, photo sweep, integrity, staff access, signed export (P6-06)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let category: string;
  const clock = new TestClock('2027-01-01T00:00:00Z');
  const storage = new InMemoryObjectStorage(clock);
  const messaging = new FakeMessagingAdapter();
  const logs = captureLogs();
  const workerLogs = captureLogs();
  const workerMetrics: string[] = [];
  const tokens = new Map<string, string>();
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- parties ---------------------------------------------------------------------------------------------
  let phoneSeq = 0;
  const phones = new Map<string, string>();
  /** A new user (OTP sign-in), or — with `again` — a fresh access token for one (tokens live 10 minutes). */
  const signIn = async (again?: string): Promise<string> => {
    clock.advance(31_000);
    const phone =
      again === undefined
        ? `+9193${String(++phoneSeq).padStart(8, '0')}`
        : (phones.get(again) ?? '');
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
        consent: { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current },
      })
      .expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const sub = (
      JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        sub: string;
      }
    ).sub;
    tokens.set(sub, token);
    phones.set(sub, phone);
    if (again !== undefined) return sub;
    await owner.query(`DELETE FROM app.kyc_record WHERE user_id = $1`, [sub]);
    await insertRow(owner, 'kyc_record', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: sub,
      status: 'VERIFIED',
      verified_at: clock.now(),
    });
    return sub;
  };

  let staffSeq = 0;
  const staffWith = async (roles: readonly StaffRole[]): Promise<StaffMember> => {
    const staffId = randomUUID();
    const crypto = app.get(Crypto);
    await owner.query(
      `INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac)
       VALUES ($1, $2, 'Evidence Tester', $3, $4)`,
      [
        staffId,
        clock.now(),
        Buffer.from('x'),
        crypto.blindIndex('PHONE', `+9194${String(++staffSeq).padStart(8, '0')}`),
      ],
    );
    for (const role of roles) {
      await owner.query(
        `INSERT INTO app.idn_staff_role_grant (id, updated_at, staff_user_id, role, granted_at)
         VALUES ($1, $2, $3, $4, $2)`,
        [randomUUID(), clock.now(), staffId, role],
      );
    }
    const open = await app
      .get(Sessions)
      .create({ type: 'STAFF', id: staffId }, { ip: '203.0.113.9' });
    const token = (
      await app.get(Tokens).signAccess({
        typ: 'staff',
        sub: staffId,
        sid: open.sessionId,
        roles: open.roles ?? [],
      })
    ).token;
    return { token, staffId };
  };

  // --- rows ------------------------------------------------------------------------------------------------
  /** A CONFIRMED online booking on a bus trip A (+1 day) → B (+1 day 4 h) with its delivery (PENDING_PICKUP). */
  const setup = async (): Promise<Setup> => {
    const travelerId = await signIn();
    const senderId = await signIn();
    const departs = at(DAY);
    const tripId = await rows.trip(owner, travelerId, {
      mode: 'BUS',
      status: 'PUBLISHED',
      travel_date: departs.toISOString().slice(0, 10),
      first_departure_at: departs,
      last_arrival_at: at(DAY + 4 * HOUR),
      published_at: at(-HOUR),
      cash_enabled: false,
    });
    const stops: string[] = [];
    for (const [seq, offset] of [DAY, DAY + 4 * HOUR].entries()) {
      const city = await rows.city(owner);
      const place = await rows.place(owner, city, {
        type: 'BUS_STAND',
        name: `Stop ${String(seq)} ${randomUUID().slice(0, 4)}`,
      });
      stops.push(
        await rows.stop(owner, tripId, place, {
          seq,
          sched_arrival: seq === 0 ? null : at(offset),
          sched_departure: seq === 0 ? at(offset) : null,
          halt_minutes: 10,
          cum_distance_m: seq * 100_000,
          distance_source: seq === 0 ? 'SCHEDULE' : 'ROUTING',
        }),
      );
    }
    const shipmentId = randomUUID();
    const crypto = worker.app.get(Crypto);
    const enc = (column: string, value: string) =>
      crypto.encrypt(Buffer.from(value, 'utf8'), `shp_shipment.${column}:${shipmentId}`);
    await rows.shipment(owner, senderId, {
      ...publishedShipment(await rows.city(owner), await rows.city(owner), category),
      id: shipmentId,
      status: 'LOCKED',
      recipient_name_enc: await enc('recipient_name_enc', 'Ravi'),
      recipient_phone_enc: await enc(
        'recipient_phone_enc',
        `+9198${String(randomInt(10_000_000, 99_999_999))}`,
      ),
    });
    const quoteId = await insertRow(owner, 'prc_quote', {
      id: randomUUID(),
      created_at: clock.now(),
      shipment_id: shipmentId,
      trip_id: tripId,
      pickup_stop_id: stops[0],
      delivery_stop_id: stops[1],
      distance_m: 190_000,
      distance_source: 'ROUTING',
      band_code: 'B2',
      price_paise: PRICE,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      payment_method: 'ONLINE',
      config_version: 'test',
      valid_until: at(HOUR),
    });
    const bookingId = await insertRow(owner, 'bkg_booking', {
      id: randomUUID(),
      updated_at: clock.now(),
      short_code: shortCode(),
      shipment_id: shipmentId,
      trip_id: tripId,
      sender_id: senderId,
      traveler_id: travelerId,
      initiator: 'SENDER',
      pickup_stop_id: stops[0],
      delivery_stop_id: stops[1],
      quote_id: quoteId,
      price_paise: PRICE,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      declared_value_paise: 100_000,
      config_snapshot: JSON.stringify({}),
      payment_method: 'ONLINE',
      status: 'CONFIRMED',
      accepted_at: clock.now(),
      confirmed_at: clock.now(),
    });
    const db = worker.app.get(Db);
    const custody = worker.app.get(CustodyDeliveries, { strict: false });
    const { deliveryId } = await db.tx(() =>
      custody.createDelivery({
        bookingId,
        shipmentId,
        tripId,
        senderId,
        travelerId,
        pickupStopId: stops[0] ?? '',
        deliveryStopId: stops[1] ?? '',
        paymentMethod: 'ONLINE',
      }),
    );
    await owner.query(`UPDATE app.bkg_booking SET delivery_id = $2 WHERE id = $1`, [
      bookingId,
      deliveryId,
    ]);
    return { bookingId, tripId, senderId, travelerId, deliveryId };
  };

  /** The traveler enters the counterparty's code of `stage` through the custody contract, then the transition. */
  const verify = async (s: Setup, stage: 'PICKUP' | 'DELIVERY'): Promise<void> => {
    const crypto = worker.app.get(Crypto);
    const db = worker.app.get(Db);
    const handover = worker.app.get(CustodyHandover, { strict: false });
    const { rows: found } = await owner.query<{ id: string; code_enc: Buffer }>(
      `SELECT c.id::text, c.code_enc FROM app.cur_handover_code c
         JOIN app.cur_handover_stage st ON st.id = c.handover_stage_id
        WHERE st.delivery_id = $1 AND st.stage = $2 AND c.side = 'COUNTERPARTY'`,
      [s.deliveryId, stage],
    );
    const row = found[0];
    if (row === undefined) throw new Error('no code');
    const code = (await crypto.decrypt(row.code_enc, codeAad(row.id))).toString('utf8');
    const actor = { type: 'USER' as const, id: s.travelerId };
    await db.tx(async () => {
      await handover.lockForHandover(s.deliveryId, stage);
      const result = await handover.verifyCode({
        deliveryId: s.deliveryId,
        stage,
        submittedBy: 'TRAVELER',
        code,
        actor,
      });
      if (result.outcome !== 'VERIFIED') throw new Error('not verified');
      const mark = {
        deliveryId: s.deliveryId,
        verifiedAt: result.verifiedAt,
        claimedAt: null,
        flags: [],
        actor,
      };
      if (stage === 'PICKUP') await handover.markPickedUp(mark);
      else await handover.markDelivered(mark);
    });
  };

  // --- HTTP ------------------------------------------------------------------------------------------------
  const post = (userId: string, path: string, body: Body = {}, key: string = randomUUID()) =>
    request(server)
      .post(`/api/v1/deliveries/${path}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`)
      .set('Idempotency-Key', key)
      .send(body);
  const list = (userId: string, deliveryId: string) =>
    request(server)
      .get(`/api/v1/deliveries/${deliveryId}/evidence`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`);
  const adminPost = (s: StaffMember, path: string, body: Body = {}) =>
    request(server)
      .post(`/api/v1/admin/deliveries/${path}`)
      .set('Authorization', `Bearer ${s.token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const uploadRequest = (stage: string, bytes: Uint8Array, overrides: Body = {}) => ({
    stage,
    sha256: sha(bytes),
    sizeBytes: bytes.length,
    contentType: 'image/jpeg',
    capturedAt: at(-MINUTE).toISOString(),
    ...overrides,
  });
  /** Request → PUT → complete; returns the evidence id and the complete response. */
  const upload = async (
    userId: string,
    deliveryId: string,
    stage: string,
    bytes: Uint8Array = photo(),
  ): Promise<{ evidenceId: string; res: request.Response }> => {
    const grant = await post(userId, `${deliveryId}/evidence`, uploadRequest(stage, bytes));
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    const { evidenceId, uploadUrl } = grant.body as { evidenceId: string; uploadUrl: string };
    expect(storage.put(uploadUrl, bytes, 'image/jpeg')).toBe(200);
    const res = await post(userId, `${deliveryId}/evidence/${evidenceId}/complete`);
    return { evidenceId, res };
  };

  // --- reads -----------------------------------------------------------------------------------------------
  const evidenceRow = async (id: string) =>
    (
      await owner.query<{
        status: string;
        object_key: string | null;
        uploaded_at: Date | null;
        flagged_at: Date | null;
        due_at: Date | null;
        stage: string;
        sha256: Buffer | null;
      }>(
        `SELECT status, object_key, uploaded_at, flagged_at, due_at, stage, sha256 FROM app.cur_evidence
          WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const slots = async (deliveryId: string, stage: string) =>
    (
      await owner.query<{ id: string; status: string; due_at: Date | null }>(
        `SELECT id::text, status, due_at FROM app.cur_evidence WHERE delivery_id = $1 AND stage = $2 ORDER BY id`,
        [deliveryId, stage],
      )
    ).rows;
  const events = async (name: string, aggregateId: string): Promise<Body[]> =>
    (
      await owner.query<{ payload: Body }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY id`,
        [name, aggregateId],
      )
    ).rows.map((r) => r.payload);
  const replicaEvents = async (objectKey: string): Promise<number> =>
    (
      await owner.query(
        `SELECT 1 FROM app.plt_outbox WHERE event_name = 'platform.file.verified' AND payload->>'objectKey' = $1`,
        [objectKey],
      )
    ).rowCount ?? 0;
  const accessRows = async (evidenceId: string) =>
    (
      await owner.query<{ staff_user_id: string; reason_code: string; note: string | null }>(
        `SELECT staff_user_id::text, reason_code, note FROM app.cur_evidence_access WHERE evidence_id = $1 ORDER BY id`,
        [evidenceId],
      )
    ).rows;
  const audits = async (action: string, entityId: string) =>
    (
      await owner.query<{ actor_id: string; reason_code: string | null; after: Body | null }>(
        `SELECT actor_id::text, reason_code, after FROM app.plt_audit_log WHERE action = $1 AND entity_id = $2`,
        [action, entityId],
      )
    ).rows;
  const object = (bucket: string, key: string): Uint8Array | undefined =>
    storage.objects.get(`${bucket}/${key}`)?.bytes;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    category = await rows.category(owner);
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: workerLogs,
      metricLines: workerMetrics,
      storage,
    });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs,
      metricLines: [],
      storage,
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await worker.close();
    await owner.end();
    await database.stop();
  });

  it('T-EVD-01: create → upload → complete: STORED with the server uploaded_at, replication scheduled in the same transaction, replica byte-identical; bad checksum → CHECKSUM_MISMATCH, row PENDING, retry works; duplicate and concurrent complete store once; EXIF photo → CHECKSUM_MISMATCH METADATA', async () => {
    const s = await setup();
    await verify(s, 'PICKUP');
    // OP-12: the verification opened one PENDING PICKUP slot for the traveler.
    const [slot] = await slots(s.deliveryId, 'PICKUP');
    expect(slot?.status).toBe('PENDING');

    const bytes = photo();
    clock.advance(1000);
    const completedAt = at(0);
    const { evidenceId, res } = await upload(s.travelerId, s.deliveryId, 'PICKUP', bytes);
    expect(evidenceId).toBe(slot?.id); // the slot is reused
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({
      evidenceId,
      stage: 'PICKUP',
      status: 'STORED',
      uploadedAt: completedAt.toISOString(),
    });
    const stored = await evidenceRow(evidenceId);
    expect(stored?.status).toBe('STORED');
    expect(stored?.uploaded_at?.toISOString()).toBe(completedAt.toISOString());
    const key = stored?.object_key ?? '';
    expect(key).toBe(`evidence/${s.deliveryId}/${evidenceId}.jpg`);
    expect(await replicaEvents(key)).toBe(1);
    expect(await events('custody.evidence.stored', s.deliveryId)).toEqual([
      { evidenceId, deliveryId: s.deliveryId, stage: 'PICKUP' },
    ]);
    await worker.drain(['platform']);
    expect(Buffer.from(object('evidence-replica', key) ?? [])).toEqual(Buffer.from(bytes));

    // Duplicate complete (a new key) and a replay answer the same; nothing is emitted again.
    const again = await post(s.travelerId, `${s.deliveryId}/evidence/${evidenceId}/complete`);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(res.body);
    expect(await replicaEvents(key)).toBe(1);

    // A second photo whose bytes do not match the announced checksum.
    const announced = photo();
    const sent = photo();
    const grant = await post(
      s.travelerId,
      `${s.deliveryId}/evidence`,
      uploadRequest('PICKUP', announced),
    );
    expect(grant.status).toBe(201);
    const second = grant.body as { evidenceId: string; uploadUrl: string };
    expect(storage.put(second.uploadUrl, sent, 'image/jpeg')).toBe(200);
    const bad = await post(s.travelerId, `${s.deliveryId}/evidence/${second.evidenceId}/complete`);
    expect(bad.status).toBe(422);
    expect(bad.body).toMatchObject({ code: 'CHECKSUM_MISMATCH', reason: 'CHECKSUM_MISMATCH' });
    expect((await evidenceRow(second.evidenceId))?.status).toBe('PENDING');
    expect(object('evidence', `evidence/${s.deliveryId}/${second.evidenceId}.jpg`)).toBeUndefined();
    // The retry reuses the row with a new URL; now the right bytes.
    const retry = await post(
      s.travelerId,
      `${s.deliveryId}/evidence`,
      uploadRequest('PICKUP', announced),
    );
    expect(retry.status).toBe(201);
    expect((retry.body as { evidenceId: string }).evidenceId).toBe(second.evidenceId);
    expect(
      storage.put((retry.body as { uploadUrl: string }).uploadUrl, announced, 'image/jpeg'),
    ).toBe(200);
    // Two completes at once: both succeed, one store, one replication.
    const [c1, c2] = await Promise.all([
      post(s.travelerId, `${s.deliveryId}/evidence/${second.evidenceId}/complete`),
      post(s.travelerId, `${s.deliveryId}/evidence/${second.evidenceId}/complete`),
    ]);
    expect([c1.status, c2.status]).toEqual([200, 200]);
    expect(c1.body).toEqual(c2.body);
    expect(await replicaEvents(`evidence/${s.deliveryId}/${second.evidenceId}.jpg`)).toBe(1);
    expect(await events('custody.evidence.stored', s.deliveryId)).toHaveLength(2);

    // A photo that carries EXIF metadata (not from the in-page camera) is refused and deleted.
    const exif = jpegWithExif();
    const third = await post(
      s.travelerId,
      `${s.deliveryId}/evidence`,
      uploadRequest('PICKUP', exif),
    );
    const thirdGrant = third.body as { evidenceId: string; uploadUrl: string };
    expect(storage.put(thirdGrant.uploadUrl, exif, 'image/jpeg')).toBe(200);
    const refused = await post(
      s.travelerId,
      `${s.deliveryId}/evidence/${thirdGrant.evidenceId}/complete`,
    );
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ code: 'CHECKSUM_MISMATCH', reason: 'METADATA' });
    expect((await evidenceRow(thirdGrant.evidenceId))?.status).toBe('PENDING');

    // Too large for CFG-PHOTO-MAX-KB → VALIDATION_FAILED before any URL; a stranger → NOT_FOUND.
    const big = await post(
      s.travelerId,
      `${s.deliveryId}/evidence`,
      uploadRequest('PICKUP', bytes, { sizeBytes: 801 * 1024 }),
    );
    expect(big.status).toBe(400);
    const stranger = await signIn();
    expect(
      (await post(stranger, `${s.deliveryId}/evidence`, uploadRequest('PICKUP', bytes))).status,
    ).toBe(404);
    expect((await post(stranger, `${s.deliveryId}/evidence/${evidenceId}/complete`)).status).toBe(
      404,
    );
  });

  it('T-EVD-02: verified pickup with no photo → custody stays; after CFG-UPLOAD-RETRY-MINUTES → photo_missing once (sweep twice and concurrently), one PHOTO_MISSING item; a late upload still stores', async () => {
    const s = await setup();
    await verify(s, 'PICKUP');
    const [slot] = await slots(s.deliveryId, 'PICKUP');
    if (slot === undefined) throw new Error('no slot');
    const verifiedAt = (
      await owner.query<{ verified_at: Date }>(
        `SELECT verified_at FROM app.cur_handover_stage WHERE delivery_id = $1 AND stage = 'PICKUP'`,
        [s.deliveryId],
      )
    ).rows[0]?.verified_at;
    expect(slot.due_at?.getTime()).toBe((verifiedAt?.getTime() ?? 0) + 10 * MINUTE);
    const sweeper = worker.app.get(PhotoSweeper, { strict: false });
    const sweep = worker.app.get(Sweep);
    await sweep.run(sweeper); // not yet due
    expect(await events('custody.delivery.photo_missing', s.deliveryId)).toEqual([]);

    clock.advance(10 * MINUTE + 1000);
    await signIn(s.travelerId);
    await sweep.run(sweeper);
    await sweep.run(sweeper);
    await Promise.all([sweep.run(sweeper), sweep.run(sweeper)]);
    await Promise.all([sweeper.work(slot.id), sweeper.work(slot.id)]);
    expect(await events('custody.delivery.photo_missing', s.deliveryId)).toEqual([
      { deliveryId: s.deliveryId, bookingId: s.bookingId, stage: 'PICKUP' },
    ]);
    const flagged = await evidenceRow(slot.id);
    expect(flagged?.status).toBe('PENDING');
    expect(flagged?.flagged_at).not.toBeNull();
    const status = await owner.query<{ status: string }>(
      `SELECT status FROM app.cur_delivery WHERE id = $1`,
      [s.deliveryId],
    );
    expect(status.rows[0]?.status).toBe('IN_TRANSIT'); // custody is never reversed (BR-29)
    await worker.drain(['backoffice']);
    const items = await owner.query<{ type: string; booking_id: string }>(
      `SELECT type, booking_id::text FROM app.ops_review_item WHERE delivery_id = $1`,
      [s.deliveryId],
    );
    expect(items.rows).toEqual([{ type: 'PHOTO_MISSING', booking_id: s.bookingId }]);

    // A late upload still stores; the flag stays.
    const late = await upload(s.travelerId, s.deliveryId, 'PICKUP');
    expect(late.evidenceId).toBe(slot.id);
    expect(late.res.status).toBe(200);
    expect((await evidenceRow(slot.id))?.flagged_at).not.toBeNull();
    await sweep.run(sweeper);
    expect(await events('custody.delivery.photo_missing', s.deliveryId)).toHaveLength(1);
  });

  it('T-EVD-05: packing photos only by the sender before pickup; at most EVIDENCE_PER_STAGE_MAX per stage; a handover photo only after its verification; the sealed photo calls the packing-gap check (once)', async () => {
    const s = await setup();
    const bytes = photo();
    // The traveler may not upload packing photos; the sender may not upload handover photos.
    const byTraveler = await post(
      s.travelerId,
      `${s.deliveryId}/evidence`,
      uploadRequest('PACK_CONTENTS', bytes),
    );
    expect(byTraveler.status).toBe(400);
    const bySender = await post(
      s.senderId,
      `${s.deliveryId}/evidence`,
      uploadRequest('PICKUP', bytes),
    );
    expect(bySender.status).toBe(400);
    // Before the verification: no handover photo.
    const early = await post(
      s.travelerId,
      `${s.deliveryId}/evidence`,
      uploadRequest('PICKUP', bytes),
    );
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ currentStatus: 'NOT_VERIFIED' });

    // Contents photos up to the maximum, then the sealed photo much later → one packing gap.
    const contents: string[] = [];
    for (let n = 0; n < EVIDENCE_PER_STAGE_MAX; n++) {
      const { evidenceId, res } = await upload(s.senderId, s.deliveryId, 'PACK_CONTENTS');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      contents.push(evidenceId);
    }
    const fifth = await post(
      s.senderId,
      `${s.deliveryId}/evidence`,
      uploadRequest('PACK_CONTENTS', photo()),
    );
    expect(fifth.status).toBe(400);
    expect(fifth.body).toMatchObject({ errors: [{ path: 'stage', code: 'too_many_photos' }] });
    // A packing slot has a due time but is never flagged by the photo sweep (handover stages only).
    const packSlots = await slots(s.deliveryId, 'PACK_CONTENTS');
    expect(packSlots.every((r) => r.due_at !== null)).toBe(true);

    clock.advance(20 * MINUTE);
    await signIn(s.senderId);
    const sealed = await upload(s.senderId, s.deliveryId, 'PACK_SEALED');
    expect(sealed.res.status).toBe(200);
    expect(await events('custody.delivery.packing_gap', s.deliveryId)).toHaveLength(1);
    const sealed2 = await upload(s.senderId, s.deliveryId, 'PACK_SEALED');
    expect(sealed2.res.status).toBe(200);
    expect(await events('custody.delivery.packing_gap', s.deliveryId)).toHaveLength(1);

    // After the pickup the sender's packing session is over.
    await verify(s, 'PICKUP');
    const after = await post(
      s.senderId,
      `${s.deliveryId}/evidence`,
      uploadRequest('PACK_SEALED', photo()),
    );
    expect(after.status).toBe(409);
    expect(after.body).toMatchObject({ currentStatus: 'IN_TRANSIT' });
  });

  let exportCase:
    { s: Setup; pickupId: string; deliveryPhotoId: string; packId: string } | undefined;

  it('T-EVD-03: sender sees every photo, traveler only own handover photos, recipient only the delivery photo, finance refused; staff view without reason → VALIDATION_FAILED; with reason → URL ≤ 5 min and one cur_evidence_access row', async () => {
    const s = await setup();
    const evidence = app.get(CustodyEvidence, { strict: false });
    const pack = await upload(s.senderId, s.deliveryId, 'PACK_CONTENTS');
    clock.advance(1000);
    await verify(s, 'PICKUP');
    clock.advance(1000);
    const pickup = await upload(s.travelerId, s.deliveryId, 'PICKUP');
    clock.advance(1000);
    expect(await evidence.recipientDeliveryPhoto(s.deliveryId)).toBeNull();
    await owner.query(`UPDATE app.cur_delivery SET expected_arrival_at = $2 WHERE id = $1`, [
      s.deliveryId,
      at(-HOUR),
    ]);
    await verify(s, 'DELIVERY');
    clock.advance(1000);
    const deliveryPhotoBytes = photo();
    const delivered = await upload(s.travelerId, s.deliveryId, 'DELIVERY', deliveryPhotoBytes);
    expect(delivered.res.status).toBe(200);
    exportCase = {
      s,
      pickupId: pickup.evidenceId,
      deliveryPhotoId: delivered.evidenceId,
      packId: pack.evidenceId,
    };

    const senderList = await list(s.senderId, s.deliveryId);
    expect(senderList.status).toBe(200);
    expect((senderList.body as { items: { stage: string }[] }).items.map((i) => i.stage)).toEqual([
      'PACK_CONTENTS',
      'PICKUP',
      'DELIVERY',
    ]);
    expect(senderList.headers['cache-control']).toBe('no-store');
    const travelerList = await list(s.travelerId, s.deliveryId);
    expect((travelerList.body as { items: { stage: string }[] }).items.map((i) => i.stage)).toEqual(
      ['PICKUP', 'DELIVERY'],
    );
    const stranger = await signIn();
    expect((await list(stranger, s.deliveryId)).status).toBe(404);
    // The signed URL works and expires after 5 minutes.
    const item = (senderList.body as { items: { url: string; urlExpiresAt: string }[] }).items[2];
    expect(new Date(item?.urlExpiresAt ?? 0).getTime() - clock.now().getTime()).toBeLessThanOrEqual(
      5 * MINUTE,
    );
    expect(Buffer.from(storage.get(item?.url ?? '').bytes ?? [])).toEqual(
      Buffer.from(deliveryPhotoBytes),
    );

    // Recipient: the delivery photo only (P6-07 serves it behind the recipient session).
    const recipient = await evidence.recipientDeliveryPhoto(s.deliveryId);
    expect(Buffer.from(storage.get(recipient?.url ?? '').bytes ?? [])).toEqual(
      Buffer.from(deliveryPhotoBytes),
    );

    // Staff: finance refused (audited by the kernel), no reason → VALIDATION_FAILED, with reason → one access row.
    const finance = await staffWith(['FINANCE']);
    const support = await staffWith(['SUPPORT']);
    const path = `${s.deliveryId}/evidence/${pickup.evidenceId}/view`;
    expect((await adminPost(finance, path, { reasonCode: 'SUPPORT_CASE' })).status).toBe(403);
    expect((await adminPost(support, path, {})).status).toBe(400);
    expect((await adminPost(support, path, { reasonCode: 'EXPORT' })).status).toBe(400);
    expect(await accessRows(pickup.evidenceId)).toEqual([]);
    const view = await adminPost(support, path, { reasonCode: 'SUPPORT_CASE' });
    expect(view.status, JSON.stringify(view.body)).toBe(200);
    const viewed = view.body as { url: string; expiresAt: string; stage: string };
    expect(viewed.stage).toBe('PICKUP');
    expect(new Date(viewed.expiresAt).getTime() - clock.now().getTime()).toBeLessThanOrEqual(
      5 * MINUTE,
    );
    expect(storage.get(viewed.url).status).toBe(200);
    expect(await accessRows(pickup.evidenceId)).toEqual([
      { staff_user_id: support.staffId, reason_code: 'SUPPORT_CASE', note: null },
    ]);
    expect(await audits('EVIDENCE_VIEW', pickup.evidenceId)).toMatchObject([
      { actor_id: support.staffId, reason_code: 'SUPPORT_CASE' },
    ]);
    const denied = await owner.query(
      `SELECT 1 FROM app.plt_audit_log WHERE action = 'AUTHZ_DENIED' AND actor_id = $1`,
      [finance.staffId],
    );
    expect(denied.rowCount).toBe(1);
    clock.advance(5 * MINUTE + 1000);
    expect(storage.get(viewed.url).status).toBe(400);
    // Another delivery's photo through this delivery → NOT_FOUND.
    const other = await setup();
    expect(
      (
        await adminPost(support, `${other.deliveryId}/evidence/${pickup.evidenceId}/view`, {
          reasonCode: 'LEGAL',
        })
      ).status,
    ).toBe(404);
  });

  it('T-EVD-07: export ZIP: manifest lists every STORED file with matching SHA-256; the detached signature verifies with the public key; a changed byte in any file or the manifest fails verification; access rows and audit written; refused for support, finance and without a reason', async () => {
    if (exportCase === undefined) throw new Error('T-EVD-03 sets up the delivery');
    const { s, pickupId, deliveryPhotoId, packId } = exportCase;
    const ops = await staffWith(['OPS']);
    const support = await staffWith(['SUPPORT']);
    const finance = await staffWith(['FINANCE']);
    const path = `${s.deliveryId}/evidence-export`;
    expect((await adminPost(support, path, { reasonCode: 'LEGAL' })).status).toBe(403);
    expect((await adminPost(finance, path, { reasonCode: 'LEGAL' })).status).toBe(403);
    expect((await adminPost(ops, path, {})).status).toBe(400);
    const empty = await setup();
    expect(
      (await adminPost(ops, `${empty.deliveryId}/evidence-export`, { reasonCode: 'LEGAL' })).status,
    ).toBe(409);

    const res = await adminPost(ops, path, { reasonCode: 'LEGAL' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const body = res.body as {
      exportId: string;
      downloadUrl: string;
      expiresAt: string;
      fileCount: number;
      manifestSha256: string;
      keyId: string;
    };
    expect(body.fileCount).toBe(3);
    expect(body.keyId).toBe('local-evidence-export-1');
    expect(new Date(body.expiresAt).getTime() - clock.now().getTime()).toBeLessThanOrEqual(
      5 * MINUTE,
    );
    const fetched = storage.get(body.downloadUrl);
    expect(fetched.status).toBe(200);
    const zip = Buffer.from(fetched.bytes ?? []);
    expect(
      object('evidence-export', `evidence_export/${s.deliveryId}/${body.exportId}.zip`),
    ).toBeDefined();

    // The trusted public key is the published one (here: the local test key's public half).
    const publicKey = LocalEd25519Signer.fromEnv(
      LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY,
    ).publicKeyPem();
    const ok = verifyEvidenceZip(zip, publicKey);
    expect(ok).toMatchObject({
      ok: true,
      problems: [],
      exportId: body.exportId,
      fileCount: 3,
      trustedKey: true,
    });
    expect(verifyEvidenceZip(zip).ok).toBe(true); // the bundle's own PUBLIC_KEY.txt

    const entries = readStoredZip(zip);
    const manifestBytes = entries.get('manifest.json') ?? Buffer.alloc(0);
    expect(createHash('sha256').update(manifestBytes).digest('hex')).toBe(body.manifestSha256);
    const manifest = JSON.parse(manifestBytes.toString('utf8')) as {
      deliveryId: string;
      bookingId: string;
      createdByStaffId: string;
      reason: string;
      files: { evidenceId: string; sha256: string; fileName: string; stage: string }[];
      custodyEvents: { type: string }[];
    };
    expect(manifest).toMatchObject({
      deliveryId: s.deliveryId,
      bookingId: s.bookingId,
      createdByStaffId: ops.staffId,
      reason: 'LEGAL',
    });
    const stored = await owner.query<{ id: string; sha256: Buffer }>(
      `SELECT id::text, sha256 FROM app.cur_evidence WHERE delivery_id = $1 AND status = 'STORED' ORDER BY uploaded_at, created_at, id`,
      [s.deliveryId],
    );
    expect(manifest.files.map((f) => [f.evidenceId, f.sha256])).toEqual(
      stored.rows.map((r) => [r.id, r.sha256.toString('hex')]),
    );
    expect(manifest.files.map((f) => f.evidenceId).sort()).toEqual(
      [packId, pickupId, deliveryPhotoId].sort(),
    );
    expect(manifest.custodyEvents.map((e) => e.type)).toEqual(['PICKED_UP', 'DELIVERED']);
    // No names or phones anywhere in the manifest.
    expect(manifestBytes.toString('utf8')).not.toMatch(/\+91|Ravi/);

    // One changed byte anywhere — a photo, the manifest, the signature — fails verification.
    const flip = (name: string): Buffer => {
      const copy = Buffer.from(zip);
      const data = entries.get(name) ?? Buffer.alloc(0);
      const offset = copy.indexOf(data);
      const at = offset + Math.floor(data.length / 2);
      copy[at] = (copy[at] ?? 0) ^ 0x01;
      return copy;
    };
    const photoName = manifest.files[0]?.fileName ?? '';
    for (const name of [photoName, 'manifest.json', 'manifest.sig']) {
      const result = verifyEvidenceZip(flip(name), publicKey);
      expect(result.ok, name).toBe(false);
    }
    // Even with a recomputed CRC (a careful forger), a changed photo fails on its SHA-256 and a changed manifest on the
    // signature.
    const { buildZip } = await import('../../src/modules/custody/domain/evidence-bundle.js');
    const forge = (name: string): Buffer => {
      const changed = [...entries.entries()].map(([n, b]) => {
        if (n !== name) return { name: n, bytes: b };
        const copy = Buffer.from(b);
        const mid = Math.floor(copy.length / 2);
        copy[mid] = (copy[mid] ?? 0) ^ 0x01;
        return { name: n, bytes: copy };
      });
      return buildZip(changed, clock.now());
    };
    expect(verifyEvidenceZip(forge(photoName), publicKey).problems).toEqual([
      `${photoName}: size or SHA-256 differs from the manifest`,
    ]);
    expect(verifyEvidenceZip(forge('manifest.json'), publicKey).ok).toBe(false);
    // Another key does not verify it.
    const other = (await import('node:crypto')).generateKeyPairSync('ed25519').publicKey.export({
      format: 'pem',
      type: 'spki',
    });
    expect(verifyEvidenceZip(zip, other).problems).toContain(
      'signature: does not verify over manifest.json',
    );

    // One EXPORT access row per photo, one audit row with the ids and hashes.
    for (const id of [packId, pickupId, deliveryPhotoId]) {
      expect((await accessRows(id)).filter((r) => r.reason_code === 'EXPORT')).toEqual([
        { staff_user_id: ops.staffId, reason_code: 'EXPORT', note: `export:${body.exportId}` },
      ]);
    }
    expect(await audits('EVIDENCE_EXPORT', s.deliveryId)).toMatchObject([
      {
        actor_id: ops.staffId,
        reason_code: 'LEGAL',
        after: { exportId: body.exportId, fileCount: 3, manifestSha256: body.manifestSha256 },
      },
    ]);
  });

  it('T-EVD-04: corrupted primary in the sample → INTEGRITY_FAILED (state event), the replica served, alert; the export reads the replica', async () => {
    if (exportCase === undefined) throw new Error('T-EVD-03 sets up the delivery');
    const { s, pickupId } = exportCase;
    await worker.drain(['platform']); // replicas of every stored photo so far
    const key = (await evidenceRow(pickupId))?.object_key ?? '';
    const original = Buffer.from(object('evidence', key) ?? []);
    storage.corrupt('evidence', key);
    const result = await worker.app.get(FileIntegrity).run();
    expect(result.problems).toContainEqual({
      source: 'custody.evidence',
      problem: 'PRIMARY_MISMATCH',
    });
    expect((await evidenceRow(pickupId))?.status).toBe('INTEGRITY_FAILED');
    const events = await owner.query<{ from_status: string; to_status: string; cause: string }>(
      `SELECT from_status, to_status, cause FROM app.cur_state_event WHERE aggregate_type = 'evidence' AND aggregate_id = $1
        ORDER BY id`,
      [pickupId],
    );
    expect(events.rows.at(-1)).toEqual({
      from_status: 'STORED',
      to_status: 'INTEGRITY_FAILED',
      cause: 'INTEGRITY_MISMATCH',
    });
    // The alert: the kernel's `files.integrity` problem above and custody's integrity-failure metric.
    expect(workerMetrics.some((l) => l.includes('custody.evidence.integrity_failed_total'))).toBe(
      true,
    );
    // A second sweep changes nothing (the row is not sampled again).
    await worker.app.get(FileIntegrity).run();
    expect(
      (
        await owner.query(
          `SELECT 1 FROM app.cur_state_event WHERE aggregate_id = $1 AND to_status = 'INTEGRITY_FAILED'`,
          [pickupId],
        )
      ).rowCount,
    ).toBe(1);

    // The sender's list serves the replica (the original bytes), flagged.
    await signIn(s.senderId);
    const listed = await list(s.senderId, s.deliveryId);
    const item = (
      listed.body as { items: { evidenceId: string; url: string; integrityFailed: boolean }[] }
    ).items.find((i) => i.evidenceId === pickupId);
    expect(item?.integrityFailed).toBe(true);
    expect(Buffer.from(storage.get(item?.url ?? '').bytes ?? [])).toEqual(original);

    // The export takes the replica and still verifies.
    const ops = await staffWith(['SENIOR_ADMIN']);
    const res = await adminPost(ops, `${s.deliveryId}/evidence-export`, {
      reasonCode: 'INTEGRITY',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const zip = Buffer.from(
      storage.get((res.body as { downloadUrl: string }).downloadUrl).bytes ?? [],
    );
    const publicKey = LocalEd25519Signer.fromEnv(
      LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY,
    ).publicKeyPem();
    expect(verifyEvidenceZip(zip, publicKey).ok).toBe(true);
    const manifest = JSON.parse(
      (readStoredZip(zip).get('manifest.json') ?? Buffer.alloc(0)).toString('utf8'),
    ) as {
      files: { evidenceId: string; copy: string; status: string }[];
    };
    expect(manifest.files.find((f) => f.evidenceId === pickupId)).toMatchObject({
      copy: 'replica',
      status: 'INTEGRITY_FAILED',
    });
  });

  it('T-PRV-CUS-01 (evidence): no photo bytes, checksum, key material, URL or phone in logs, events or error bodies', async () => {
    const text = logs.text() + workerLogs.text();
    expect(text).not.toMatch(/memory:\/\/(upload|download)/);
    expect(text).not.toMatch(/"d":"/);
    expect(text).not.toMatch(/\+9193\d{8}/);
    const payloads = (
      await owner.query<{ payload: Body }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name IN ('custody.evidence.stored', 'custody.delivery.photo_missing')`,
      )
    ).rows.map((r) => JSON.stringify(r.payload));
    expect(payloads.length).toBeGreaterThan(0);
    for (const p of payloads) expect(p).not.toMatch(/sha256|url|objectKey/i);
  });
});

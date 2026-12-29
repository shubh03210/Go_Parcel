// Trips through HTTP and the network contracts against a migrated database with the alpha seed corridor (Plan P3-04;
// network spec §3, §4, §5, §9, §10.1, §11, §13; tests T-TRP-01 … T-TRP-32 and T-DB-NET-01). The trip routes run in
// the HTTP app (api_rw); the OCR handler, staff ticket decisions and the §5/§14 contracts run in the worker's modules
// (worker_rw). Both share the fake adapters, an in-memory object store and a test clock.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { type Actor, LEGAL_DOCUMENTS } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import {
  NetworkCapacity,
  NetworkMatching,
  NetworkTickets,
  NetworkTrips,
} from '../../src/modules/network/contracts/index.js';
import type { NetworkAdapterFactories } from '../../src/modules/network/routes/infrastructure/adapters-from-env.js';
import { FakeRoutingAdapter } from '../../src/modules/network/routes/infrastructure/fake-routing.js';
import { FakeTrainDataAdapter } from '../../src/modules/network/routes/infrastructure/fake-train-data.js';
import { StubTicketOcrAdapter } from '../../src/modules/network/routes/infrastructure/stub-ticket-ocr.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { sha256Hex } from '../../src/platform/files/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { InMemoryObjectStorage, jpegBytes, pdfBytes, pngBytes } from '../support/in-memory-storage';
import { metricsNamed, startMessagingApp } from '../support/messaging-app';
import { CHECK, insertRow, rows, sqlState } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const DATE = '2026-12-21';
const PNR = '4815162342';
const LEGAL_NAME = 'Asha Kumari Verma';
const at = (hhmm: string, date = DATE): string => `${date}T${hhmm}:00.000Z`;

interface Traveler {
  token: string;
  userId: string;
}

type Body = Record<string, unknown>;

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

describe('network trips (P3-04)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let worker: TestWorker;
  let crypto: Crypto;
  let db: Db;
  let trips: NetworkTrips;
  /** The HTTP process's contracts: stop edits need api_rw's DELETE on rte_trip_stop (OP-7). */
  let apiTrips: NetworkTrips;
  let apiDb: Db;
  let tickets: NetworkTickets;
  let capacity: NetworkCapacity;
  let matching: NetworkMatching;
  let staff: Actor;
  const clock = new TestClock('2026-12-20T00:00:00Z');
  const train = new FakeTrainDataAdapter(clock);
  const routing = new FakeRoutingAdapter();
  const ocr = new StubTicketOcrAdapter();
  const adapters: NetworkAdapterFactories = {
    trainData: () => train,
    routing: () => routing,
    ticketOcr: () => ocr,
  };
  const storage = new InMemoryObjectStorage(clock);
  const messaging = new FakeMessagingAdapter();
  const apiMetrics: string[] = [];
  const workerMetrics: string[] = [];
  const places = new Map<string, string>();
  const place = (key: string): string => {
    const id = places.get(key);
    if (id === undefined) throw new Error(`no seed place ${key}`);
    return id;
  };

  // --- HTTP helpers ---------------------------------------------------------------------------------------
  const send = (method: 'post' | 'patch', token: string, path: string, body: Body = {}) =>
    request(server)
      [method](`/api/v1${path}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const post = (t: Traveler, path: string, body?: Body) => send('post', t.token, path, body);
  const patch = (t: Traveler, path: string, body: Body) => send('patch', t.token, path, body);
  const get = (t: Traveler, path: string) =>
    request(server).get(`/api/v1${path}`).set('Authorization', `Bearer ${t.token}`);

  let phoneSeq = 0;
  /** A signed-in user with (by default) a Travel Partner profile and a VERIFIED KYC record. */
  const traveler = async (
    options: { profile?: boolean; kyc?: boolean; cashOptIn?: boolean } = {},
  ): Promise<Traveler> => {
    clock.advance(31_000); // OTP resend cool-down
    const phone = `+9198${String(++phoneSeq).padStart(8, '0')}`;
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
    const userId = claimsOf(token)['sub'] as string;
    if (options.profile !== false) {
      await owner.query(
        `INSERT INTO app.trv_traveler_profile (user_id, updated_at, rules_accepted_at, cash_opt_in, cash_opt_in_at)
         VALUES ($1, $2, $2, $3, $4)`,
        [
          userId,
          clock.now(),
          options.cashOptIn ?? false,
          options.cashOptIn === true ? clock.now() : null,
        ],
      );
    }
    if (options.kyc !== false) await verifyKyc(userId);
    return { token, userId };
  };
  const verifyKyc = async (userId: string): Promise<void> => {
    let [record] = (
      await owner.query<{ id: string }>('SELECT id::text FROM app.kyc_record WHERE user_id = $1', [
        userId,
      ])
    ).rows;
    if (record === undefined) {
      record = { id: randomUUID() };
      await insertRow(owner, 'kyc_record', {
        id: record.id,
        updated_at: clock.now(),
        user_id: userId,
      });
    }
    const name = await crypto.encrypt(
      Buffer.from(LEGAL_NAME, 'utf8'),
      `kyc_record.legal_name_enc:${record.id}`,
    );
    await owner.query(
      `UPDATE app.kyc_record SET status = 'VERIFIED', verified_at = $2, legal_name_enc = $3 WHERE id = $1`,
      [record.id, clock.now(), name],
    );
  };
  const verifiedVehicle = async (
    userId: string,
    insuranceUntil = '2027-06-30',
  ): Promise<string> => {
    const vehicleId = await rows.vehicle(owner, userId, {
      status: 'VERIFIED',
      verified_at: clock.now(),
    });
    await insertRow(owner, 'trv_vehicle_document', {
      id: randomUUID(),
      updated_at: clock.now(),
      vehicle_id: vehicleId,
      kind: 'INSURANCE',
      object_key: `vehicle/${vehicleId}/insurance.jpg`,
      status: 'VERIFIED',
      expires_on: insuranceUntil,
    });
    return vehicleId;
  };

  const busPatch = (over: Body = {}): Body => ({
    stops: [
      { placeId: place('Sarwate Bus Stand'), schedArrival: at('02:00'), haltMinutes: 0 },
      { placeId: place('Nadra Bus Stand'), schedArrival: at('07:00'), haltMinutes: 0 },
    ],
    coach: 'B1',
    seat: '12',
    capacity: { S: 2, weightCapG: 5000 },
    ...over,
  });
  const trainPatch = (over: Body = {}): Body => ({
    trainNumber: '12345',
    travelDate: DATE,
    stops: [
      { placeId: place('INDB'), schedDeparture: at('00:30') },
      { placeId: place('BPL'), schedArrival: at('03:55'), schedDeparture: at('04:05') },
    ],
    coach: 'S4',
    seat: '33',
    pnr: PNR,
    capacity: { S: 1, M: 1, weightCapG: 8000 },
    ...over,
  });
  const carPatch = (vehicleId: string, over: Body = {}): Body => ({
    vehicleId,
    stops: [
      {
        placeId: place('Indore Junction main entrance'),
        schedArrival: at('03:00'),
        haltMinutes: 10,
      },
      {
        placeId: place('Bhopal Junction main entrance (platform 1 side)'),
        schedArrival: at('08:00'),
        haltMinutes: 10,
      },
    ],
    capacity: { S: 2, M: 1, weightCapG: 10_000 },
    ...over,
  });

  /** POST /trips then PATCH with the given fields; returns the trip id. */
  const draft = async (t: Traveler, mode: string, fields: Body = {}): Promise<string> => {
    const created = await post(t, '/trips', { mode }).expect(201);
    const id = (created.body as { id: string }).id;
    if (Object.keys(fields).length > 0) await patch(t, `/trips/${id}`, fields).expect(200);
    return id;
  };
  /** Ticket upload: URL, PUT to the store, complete with the SHA-256. Returns the proof id. */
  const uploadTicket = async (
    t: Traveler,
    tripId: string,
    bytes: Uint8Array = jpegBytes(),
    contentType = 'image/jpeg',
  ): Promise<string> => {
    const res = await post(t, `/trips/${tripId}/ticket`, {
      contentType,
      byteSize: bytes.length,
    }).expect(201);
    const body = res.body as { proofId: string; upload: { url: string } };
    expect(storage.put(body.upload.url, bytes, contentType)).toBe(200);
    const done = await post(t, `/trips/${tripId}/ticket/${body.proofId}/complete`, {
      sha256: sha256Hex(bytes),
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    return body.proofId;
  };
  const publish = (t: Traveler, tripId: string) => post(t, `/trips/${tripId}/publish`);

  // --- database helpers -----------------------------------------------------------------------------------
  const tripRow = async (tripId: string) =>
    (
      await owner.query<{
        status: string;
        cancel_reason: string | null;
        cancel_note: string | null;
        published_at: Date | null;
        distance_review: boolean;
        pnr_enc: Buffer | null;
        coach_enc: Buffer | null;
        seat_enc: Buffer | null;
        seat_position_enc: Buffer | null;
        travel_date: string | null;
      }>(`SELECT *, travel_date::text AS travel_date FROM app.rte_trip WHERE id = $1`, [tripId])
    ).rows[0];
  const stopsOf = async (tripId: string) =>
    (
      await owner.query<{
        seq: number;
        sched_arrival: Date | null;
        sched_departure: Date | null;
        est_arrival: Date | null;
        est_departure: Date | null;
        cum_distance_m: number | null;
        distance_source: string | null;
      }>('SELECT * FROM app.rte_trip_stop WHERE trip_id = $1 ORDER BY seq', [tripId])
    ).rows;
  const stateEvents = async (tripId: string) =>
    (
      await owner.query<{
        from_status: string | null;
        to_status: string;
        cause: string;
        actor_type: string;
      }>(
        `SELECT from_status, to_status, cause, actor_type FROM app.rte_state_event
          WHERE aggregate_id = $1 ORDER BY created_at, id`,
        [tripId],
      )
    ).rows;
  const eventsOf = async (name: string, tripId: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY created_at, id`,
        [name, tripId],
      )
    ).rows.map((r) => r.payload);
  const proofRow = async (proofId: string) =>
    (
      await owner.query<{
        verification_status: string;
        ocr_status: string;
        reject_reason: string | null;
        ocr_result_enc: Buffer | null;
      }>('SELECT * FROM app.rte_ticket_proof WHERE id = $1', [proofId])
    ).rows[0];
  const setSwitch = (key: string, state: 'ON' | 'PAUSED') =>
    owner.query(`UPDATE app.plt_switch SET state = $2 WHERE key = $1 AND scope_id IS NULL`, [
      key,
      state,
    ]);
  const drainOcr = () => worker.drain(['network']);
  /** Handles every earlier ticket first, so the queued OCR answer goes to the next ticket. */
  const nextOcr = async (result: Parameters<StubTicketOcrAdapter['next']>[0]): Promise<void> => {
    await drainOcr();
    ocr.next(result);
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
  /** A train trip published as PENDING_VERIFICATION with an uploaded ticket. */
  const pendingTrainTrip = async (t: Traveler, fields: Body = {}) => {
    const tripId = await draft(t, 'TRAIN', trainPatch(fields));
    const proofId = await uploadTicket(t, tripId);
    expect((await publish(t, tripId).expect(200)).body).toEqual({
      status: 'PENDING_VERIFICATION',
      distanceReview: false,
    });
    return { tripId, proofId };
  };
  /** A published car trip (no ticket). */
  const publishedCarTrip = async (t: Traveler, fields: Body = {}) => {
    const vehicleId = await verifiedVehicle(t.userId);
    const tripId = await draft(t, 'CAR', carPatch(vehicleId, fields));
    await publish(t, tripId).expect(200);
    return tripId;
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    const seeded = await owner.query<{ id: string; key: string }>(
      `SELECT id::text, COALESCE(code, name) AS key FROM app.rte_place`,
    );
    for (const p of seeded.rows) places.set(p.key, p.id);
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: apiMetrics,
      network: adapters,
      storage,
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: workerMetrics,
      network: { adapters, providers: { timeoutMs: 200 } },
      storage,
    });
    crypto = worker.app.get(Crypto);
    db = worker.app.get(Db);
    trips = worker.app.get(NetworkTrips);
    tickets = worker.app.get(NetworkTickets);
    capacity = worker.app.get(NetworkCapacity);
    matching = worker.app.get(NetworkMatching);
    apiTrips = app.get(NetworkTrips);
    apiDb = app.get(Db);
    staff = { type: 'STAFF', id: await rows.staff(owner), roles: ['OPS'] };
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await app.close();
    await owner.end();
    await database.stop();
  });

  it('T-TRP-12: drafts autosave — POST then several PATCH with partial data, all stored, no completeness errors', async () => {
    const t = await traveler();
    const created = await post(t, '/trips', { mode: 'BUS' }).expect(201);
    const trip = created.body as Body & { id: string };
    expect(trip).toMatchObject({
      mode: 'BUS',
      status: 'DRAFT',
      stops: [],
      capacity: null,
      ticket: null,
    });
    expect(await stateEvents(trip.id)).toEqual([
      { from_status: null, to_status: 'DRAFT', cause: 'CREATED', actor_type: 'USER' },
    ]);
    await patch(t, `/trips/${trip.id}`, { coach: 'B1' }).expect(200);
    await patch(t, `/trips/${trip.id}`, {
      stops: [{ placeId: place('Sarwate Bus Stand'), schedArrival: at('02:00') }],
    }).expect(200);
    const res = await patch(t, `/trips/${trip.id}`, {
      capacity: { S: 1, weightCapG: 1000 },
    }).expect(200);
    expect(res.body).toMatchObject({
      status: 'DRAFT',
      coach: 'B1',
      seat: null,
      stops: [{ seq: 0, placeId: place('Sarwate Bus Stand'), schedArrival: at('02:00') }],
      capacity: { S: { total: 1, used: 0 }, M: { total: 0, used: 0 }, weightCapG: 1000 },
    });
    // Another user's trip is not found (no existence leak).
    const other = await traveler();
    await get(other, `/trips/${trip.id}`).expect(404);
    await patch(other, `/trips/${trip.id}`, { coach: 'B2' }).expect(404);
    // The owner's list, newest first, with a cursor.
    await draft(t, 'CAR');
    const page = await get(t, '/trips?limit=1').expect(200);
    const list = page.body as { items: { id: string }[]; nextCursor: string | null };
    expect(list.items).toHaveLength(1);
    expect(list.nextCursor).not.toBeNull();
    const next = await get(t, `/trips?limit=1&cursor=${list.nextCursor ?? ''}`).expect(200);
    expect((next.body as { items: { id: string }[] }).items.map((i) => i.id)).toEqual([trip.id]);
  });

  it('POST /trips needs the Travel Partner setup (TRAVEL_SETUP_REQUIRED) but no KYC', async () => {
    const none = await traveler({ profile: false });
    expect((await post(none, '/trips', { mode: 'BUS' }).expect(409)).body).toMatchObject({
      code: 'TRAVEL_SETUP_REQUIRED',
    });
    await owner.query(
      `INSERT INTO app.trv_traveler_profile (user_id, updated_at) VALUES ($1, $2)`,
      [none.userId, clock.now()],
    );
    await post(none, '/trips', { mode: 'BUS' }).expect(409); // rules not accepted yet (OP-24)
    await owner.query(
      `UPDATE app.trv_traveler_profile SET rules_accepted_at = $2 WHERE user_id = $1`,
      [none.userId, clock.now()],
    );
    await post(none, '/trips', { mode: 'BUS' }).expect(201);
  });

  it('T-TRP-04: invalid mode, unknown place, duplicate place, non-increasing arrival, same origin/destination → VALIDATION_FAILED with paths', async () => {
    const t = await traveler();
    const mode = await post(t, '/trips', { mode: 'BIKE' }).expect(400);
    expect(mode.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(JSON.stringify(mode.body)).toContain('mode');
    const id = await draft(t, 'BUS');
    const res = await patch(t, `/trips/${id}`, {
      stops: [
        { placeId: place('Sarwate Bus Stand'), schedArrival: at('02:00') },
        { placeId: randomUUID(), schedArrival: at('03:00') },
        { placeId: place('Sarwate Bus Stand'), schedArrival: at('04:00') },
        { placeId: place('Nadra Bus Stand'), schedArrival: at('01:00') },
      ],
    }).expect(400);
    expect((res.body as { errors: unknown[] }).errors).toEqual([
      { path: 'stops[1].placeId', code: 'unknown_place' },
      { path: 'stops[2].placeId', code: 'duplicate' },
      { path: 'stops[3].schedArrival', code: 'not_increasing' },
    ]);
    // Same origin and destination city (two Indore bus stands) is a publish-time error.
    await patch(
      t,
      `/trips/${id}`,
      busPatch({
        stops: [
          { placeId: place('Sarwate Bus Stand'), schedArrival: at('02:00') },
          { placeId: place('Gangwal Bus Stand'), schedArrival: at('03:00') },
        ],
      }),
    ).expect(200);
    await uploadTicket(t, id);
    const pub = await publish(t, id).expect(400);
    expect((pub.body as { errors: unknown[] }).errors).toEqual([
      { path: 'stops', code: 'same_origin_destination' },
    ]);
    expect((await tripRow(id))?.status).toBe('DRAFT');
  });

  it('T-TRP-01: a bus or train draft complete except the ticket → TICKET_REQUIRED; the trip stays DRAFT', async () => {
    const t = await traveler();
    const bus = await draft(t, 'BUS', busPatch());
    expect((await publish(t, bus).expect(409)).body).toMatchObject({ code: 'TICKET_REQUIRED' });
    expect((await tripRow(bus))?.status).toBe('DRAFT');
    const trainTrip = await draft(t, 'TRAIN', trainPatch());
    expect((await publish(t, trainTrip).expect(409)).body).toMatchObject({
      code: 'TICKET_REQUIRED',
    });
    // An upload URL without completion is still no ticket.
    await post(t, `/trips/${trainTrip}/ticket`, {
      contentType: 'image/jpeg',
      byteSize: 100,
    }).expect(201);
    await publish(t, trainTrip).expect(409);
    expect((await tripRow(trainTrip))?.status).toBe('DRAFT');
    expect(metricsNamed(apiMetrics, 'network.trip.publish_total')).toContainEqual(
      expect.objectContaining({ mode: 'BUS', outcome: 'TICKET_REQUIRED' }),
    );
  });

  it('T-TRP-06: the server computes bus departures; a car halt below CFG-SHORT-HALT-WARN-MINUTES fails at publish; bus halt 0 is accepted', async () => {
    const t = await traveler();
    const bus = await draft(
      t,
      'BUS',
      busPatch({
        stops: [
          { placeId: place('Sarwate Bus Stand'), schedArrival: at('02:00'), haltMinutes: 0 },
          {
            placeId: place('ISBT Bhopal (Inter State Bus Terminal)'),
            schedArrival: at('06:00'),
            schedDeparture: at('09:00'), // ignored: arrival + halt
            haltMinutes: 15,
          },
          { placeId: place('Satna Bus Stand'), schedArrival: at('12:00'), haltMinutes: 0 },
        ],
      }),
    );
    const stops = await stopsOf(bus);
    expect(stops[1]?.sched_departure?.toISOString()).toBe(at('06:15'));
    expect(stops[0]?.sched_departure?.toISOString()).toBe(at('02:00'));
    await uploadTicket(t, bus);
    expect((await publish(t, bus).expect(200)).body).toMatchObject({
      status: 'PENDING_VERIFICATION',
    });

    const c = await traveler();
    const vehicleId = await verifiedVehicle(c.userId);
    const car = await draft(
      c,
      'CAR',
      carPatch(vehicleId, {
        stops: [
          {
            placeId: place('Indore Junction main entrance'),
            schedArrival: at('03:00'),
            haltMinutes: 4,
          },
          {
            placeId: place('Bhopal Junction main entrance (platform 1 side)'),
            schedArrival: at('08:00'),
            haltMinutes: 10,
          },
        ],
      }),
    );
    expect((await publish(c, car).expect(400)).body).toMatchObject({
      errors: [{ path: 'stops[0].haltMinutes', code: 'below_minimum' }],
    });
  });

  it('T-TRP-07: pattern failures are field errors; GEN with a seat position is accepted; coach, seat and PNR are stored only as ciphertext', async () => {
    const t = await traveler();
    const id = await draft(t, 'TRAIN');
    const bad = await patch(t, `/trips/${id}`, {
      trainNumber: '12A45',
      coach: 'abc',
      pnr: '12345',
    }).expect(400);
    const paths = (bad.body as { errors: { path: string }[] }).errors.map((e) => e.path).sort();
    expect(paths).toEqual(['coach', 'pnr', 'trainNumber']);
    expect(
      (await patch(t, `/trips/${id}`, { seatPosition: 'Window, upper berth' }).expect(400)).body,
    ).toMatchObject({ errors: [{ path: 'seatPosition', code: 'general_coach_only' }] });
    const res = await patch(t, `/trips/${id}`, {
      coach: 'GEN',
      seatPosition: 'Near the door',
      pnr: PNR,
    }).expect(200);
    expect(res.body).toMatchObject({ coach: 'GEN', seatPosition: 'Near the door', pnrSet: true });
    expect(JSON.stringify(res.body)).not.toContain(PNR);
    const row = await tripRow(id);
    for (const column of [row?.coach_enc, row?.seat_position_enc, row?.pnr_enc]) {
      expect(column).toBeInstanceOf(Buffer);
      expect(column?.toString('latin1')).not.toMatch(/Near the door|4815162342/);
    }
    // Another mode's field.
    const bus = await draft(t, 'BUS');
    expect((await patch(t, `/trips/${bus}`, { pnr: PNR }).expect(400)).body).toMatchObject({
      errors: [{ path: 'pnr', code: 'not_for_mode' }],
    });
  });

  it('T-TRP-08: ticket upload URLs accept JPEG, WebP and PDF up to the limit and refuse other types; complete verifies the SHA-256', async () => {
    const t = await traveler();
    const id = await draft(t, 'TRAIN', trainPatch());
    await uploadTicket(t, id, pdfBytes(), 'application/pdf');
    await post(t, `/trips/${id}/ticket`, { contentType: 'image/webp', byteSize: 1000 }).expect(201);
    await post(t, `/trips/${id}/ticket`, { contentType: 'image/png', byteSize: 1000 }).expect(400);
    await post(t, `/trips/${id}/ticket`, {
      contentType: 'image/jpeg',
      byteSize: 10 * 1024 * 1024 + 1,
    }).expect(400);
    // A wrong SHA-256, and bytes of another type.
    const bytes = jpegBytes();
    const res = await post(t, `/trips/${id}/ticket`, {
      contentType: 'image/jpeg',
      byteSize: bytes.length,
    }).expect(201);
    const body = res.body as { proofId: string; upload: { url: string; method: string } };
    expect(body.upload.method).toBe('PUT');
    storage.put(body.upload.url, bytes, 'image/jpeg');
    expect(
      (
        await post(t, `/trips/${id}/ticket/${body.proofId}/complete`, {
          sha256: sha256Hex(pngBytes()),
        }).expect(400)
      ).body,
    ).toMatchObject({ errors: [{ path: 'upload', code: 'checksum_mismatch' }] });
    const png = pngBytes();
    const second = await post(t, `/trips/${id}/ticket`, {
      contentType: 'image/jpeg',
      byteSize: png.length,
    }).expect(201);
    const sb = second.body as { proofId: string; upload: { url: string } };
    storage.put(sb.upload.url, png, 'image/jpeg');
    expect(
      (
        await post(t, `/trips/${id}/ticket/${sb.proofId}/complete`, {
          sha256: sha256Hex(png),
        }).expect(400)
      ).body,
    ).toMatchObject({ errors: [{ path: 'upload', code: 'wrong_type' }] });
    // Car trips have no ticket.
    const car = await draft(t, 'CAR');
    expect(
      (
        await post(t, `/trips/${car}/ticket`, { contentType: 'image/jpeg', byteSize: 10 }).expect(
          400,
        )
      ).body,
    ).toMatchObject({ errors: [{ path: 'mode', code: 'no_ticket_for_mode' }] });
  });

  it('T-TRP-09: car publish with a PENDING vehicle → vehicle_not_verified; another user’s vehicle → the same', async () => {
    const t = await traveler();
    const pending = await rows.vehicle(owner, t.userId);
    const id = await draft(t, 'CAR', carPatch(pending));
    expect((await publish(t, id).expect(400)).body).toMatchObject({
      errors: [{ path: 'vehicleId', code: 'vehicle_not_verified' }],
    });
    const someone = await traveler();
    const theirs = await verifiedVehicle(someone.userId);
    expect((await patch(t, `/trips/${id}`, { vehicleId: theirs }).expect(400)).body).toMatchObject({
      errors: [{ path: 'vehicleId', code: 'vehicle_not_verified' }],
    });
  });

  it('T-TRV-02 (publish): insurance valid until the day before the trip ends → VEHICLE_INSURANCE_EXPIRED; valid on the last day → publishes (OP-13)', async () => {
    // The car trip runs on DATE (2026-12-21, India time). Insurance expiring 20 Dec does not cover it.
    const late = await traveler();
    const expired = await verifiedVehicle(late.userId, '2026-12-20');
    const refused = await draft(late, 'CAR', carPatch(expired));
    expect((await publish(late, refused).expect(409)).body).toMatchObject({
      code: 'VEHICLE_INSURANCE_EXPIRED',
    });
    expect((await tripRow(refused))?.status).toBe('DRAFT');
    const onTime = await traveler();
    const lastDay = await verifiedVehicle(onTime.userId, DATE);
    const ok = await draft(onTime, 'CAR', carPatch(lastDay));
    expect((await publish(onTime, ok).expect(200)).body).toMatchObject({ status: 'PUBLISHED' });
  });

  it('T-TRP-10: an L slot on a train → class_not_allowed; weight above CFG-MODE-WEIGHT-CAP → above_mode_cap', async () => {
    const t = await traveler();
    const id = await draft(t, 'TRAIN');
    const res = await patch(t, `/trips/${id}`, {
      capacity: { S: 1, L: 1, weightCapG: 15_001 },
    }).expect(400);
    expect((res.body as { errors: unknown[] }).errors).toEqual([
      { path: 'capacity.L', code: 'class_not_allowed' },
      { path: 'capacity.weightCapG', code: 'above_mode_cap' },
    ]);
    await patch(t, `/trips/${id}`, { capacity: { S: 1, M: 1, weightCapG: 15_000 } }).expect(200);
  });

  it('T-TRP-11: a new trip copies the cash opt-in; cashEnabled true without opt-in → cash_not_opted_in', async () => {
    const opted = await traveler({ cashOptIn: true });
    expect((await post(opted, '/trips', { mode: 'BUS' }).expect(201)).body).toMatchObject({
      cashEnabled: true,
    });
    const t = await traveler();
    const created = await post(t, '/trips', { mode: 'BUS' }).expect(201);
    const trip = created.body as { id: string; cashEnabled: boolean };
    expect(trip.cashEnabled).toBe(false);
    expect(
      (await patch(t, `/trips/${trip.id}`, { cashEnabled: true }).expect(400)).body,
    ).toMatchObject({
      errors: [{ path: 'cashEnabled', code: 'cash_not_opted_in' }],
    });
  });

  it('T-TRP-16: KYC NOT_STARTED — draft and autosave work; publish → KYC_REQUIRED with kycStatus; the draft is kept', async () => {
    const t = await traveler({ kyc: false });
    const vehicleId = await verifiedVehicle(t.userId);
    const id = await draft(t, 'CAR', carPatch(vehicleId));
    const res = await publish(t, id).expect(403);
    expect(res.body).toMatchObject({ code: 'KYC_REQUIRED', kycStatus: 'NOT_STARTED' });
    expect((await tripRow(id))?.status).toBe('DRAFT');
  });

  it('T-TRP-15: RESTRICTED (DUES + RISK) → ACCOUNT_RESTRICTED with both reasons; SUSPENDED → ACCOUNT_SUSPENDED by the route guard', async () => {
    const t = await traveler();
    const vehicleId = await verifiedVehicle(t.userId);
    const id = await draft(t, 'CAR', carPatch(vehicleId));
    for (const [reason, minutes] of [
      ['RISK', 20],
      ['DUES', 10],
    ] as const) {
      await owner.query(
        `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
         VALUES ($1, $2, $3, $4, $2, 'SYSTEM')`,
        [randomUUID(), new Date(clock.now().getTime() - minutes * 60_000), t.userId, reason],
      );
    }
    await owner.query(
      `UPDATE app.idn_user SET status = 'RESTRICTED', status_reason = 'DUES' WHERE id = $1`,
      [t.userId],
    );
    expect((await publish(t, id).expect(403)).body).toMatchObject({
      code: 'ACCOUNT_RESTRICTED',
      restrictionReasons: ['DUES', 'RISK'],
    });
    // A restricted traveler may still cancel (no account guard on cancel).
    const other = await draft(t, 'BUS');
    await post(t, `/trips/${other}/cancel`, { reason: 'PLANS_CHANGED' }).expect(200);

    await owner.query(
      `UPDATE app.idn_user SET status = 'SUSPENDED', status_reason = 'RISK' WHERE id = $1`,
      [t.userId],
    );
    expect((await publish(t, id).expect(403)).body).toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
    // The owner still reads own trips (App Flow §3.3).
    await get(t, `/trips/${id}`).expect(200);
    await get(t, '/trips').expect(200);
    expect((await tripRow(id))?.status).toBe('DRAFT');
  });

  it('T-TRP-05: first departure at now + CFG-TRIP-MIN-LEAD − 1 min → TRIP_TOO_SOON; at + lead → accepted', async () => {
    const t = await traveler();
    const vehicleId = await verifiedVehicle(t.userId);
    const lead = 3 * 3_600_000;
    const iso = (ms: number) => new Date(clock.now().getTime() + ms).toISOString();
    const stopsAt = (startMs: number) => [
      {
        placeId: place('Indore Junction main entrance'),
        schedArrival: iso(startMs - 10 * 60_000),
        haltMinutes: 10,
      },
      {
        placeId: place('Bhopal Junction main entrance (platform 1 side)'),
        schedArrival: iso(startMs + 5 * 3_600_000),
        haltMinutes: 10,
      },
    ];
    const id = await draft(t, 'CAR', carPatch(vehicleId, { stops: stopsAt(lead - 60_000) }));
    expect((await publish(t, id).expect(409)).body).toMatchObject({ code: 'TRIP_TOO_SOON' });
    await patch(t, `/trips/${id}`, { stops: stopsAt(lead) }).expect(200);
    expect((await publish(t, id).expect(200)).body).toMatchObject({ status: 'PUBLISHED' });
  });

  it('T-TRP-17: train publish with a pending proof → PENDING_VERIFICATION; staff approve → PUBLISHED with network.trip.published; car → PUBLISHED at once with two state events', async () => {
    const t = await traveler();
    const { tripId, proofId } = await pendingTrainTrip(t);
    expect((await stateEvents(tripId)).map((e) => e.cause)).toEqual(['CREATED', 'SUBMITTED']);
    expect(await eventsOf('network.trip.published', tripId)).toEqual([]);
    await drainOcr(); // Stage A stub: UNAVAILABLE → manual review
    await tickets.decide(proofId, 'APPROVE', null, staff);
    expect((await tripRow(tripId))?.status).toBe('PUBLISHED');
    expect(await eventsOf('network.trip.published', tripId)).toEqual([
      { tripId, travelerId: t.userId, mode: 'TRAIN', firstDepartureAt: at('00:30') },
    ]);
    expect(await eventsOf('network.trip.verified', tripId)).toEqual([
      { tripId, travelerId: t.userId, by: 'STAFF' },
    ]);
    expect((await proofRow(proofId))?.verification_status).toBe('VERIFIED');
    // Train distance from the schedule (T-NET-02 through publish).
    expect((await stopsOf(tripId)).map((s) => [s.cum_distance_m, s.distance_source])).toEqual([
      [0, 'SCHEDULE'],
      [215_000, 'SCHEDULE'],
    ]);

    const c = await traveler();
    const car = await publishedCarTrip(c);
    expect((await stateEvents(car)).map((e) => [e.from_status, e.to_status, e.cause])).toEqual([
      [null, 'DRAFT', 'CREATED'],
      ['DRAFT', 'PENDING_VERIFICATION', 'SUBMITTED'],
      ['PENDING_VERIFICATION', 'PUBLISHED', 'NO_TICKET_NEEDED'],
    ]);
    expect(await eventsOf('network.trip.published', car)).toHaveLength(1);
    expect((await tripRow(car))?.travel_date).toBe(DATE);
  });

  it('T-TRP-13: SWITCH-MODE-BUS paused → bus publish SERVICE_PAUSED (switchKey), train publish works; the draft is kept', async () => {
    const t = await traveler();
    const bus = await draft(t, 'BUS', busPatch());
    await uploadTicket(t, bus);
    await setSwitch('SWITCH-MODE-BUS', 'PAUSED');
    try {
      expect((await publish(t, bus).expect(409)).body).toMatchObject({
        code: 'SERVICE_PAUSED',
        switchKey: 'SWITCH-MODE-BUS',
      });
      expect((await tripRow(bus))?.status).toBe('DRAFT');
      const t2 = await traveler();
      await pendingTrainTrip(t2);
    } finally {
      await setSwitch('SWITCH-MODE-BUS', 'ON');
    }
    await publish(t, bus).expect(200);
  });

  it('T-TRP-14: onboarding paused — a traveler with no published trip ever → SERVICE_PAUSED; one with an earlier published (even cancelled) trip publishes', async () => {
    const veteran = await traveler();
    const earlier = await publishedCarTrip(veteran);
    await post(veteran, `/trips/${earlier}/cancel`, { reason: 'PLANS_CHANGED' }).expect(200);
    const newcomer = await traveler();
    const vehicleId = await verifiedVehicle(newcomer.userId);
    const first = await draft(newcomer, 'CAR', carPatch(vehicleId));
    await setSwitch('SWITCH-TRAVELER-ONBOARDING', 'PAUSED');
    try {
      expect((await publish(newcomer, first).expect(409)).body).toMatchObject({
        code: 'SERVICE_PAUSED',
        switchKey: 'SWITCH-TRAVELER-ONBOARDING',
      });
      await publishedCarTrip(veteran);
    } finally {
      await setSwitch('SWITCH-TRAVELER-ONBOARDING', 'ON');
    }
  });

  describe('P3-11 publish-gate matrix (trips)', () => {
    const MODES = ['TRAIN', 'BUS', 'CAR'] as const;
    /** A complete draft of the mode, ready to publish (train and bus with an uploaded ticket). */
    const ready = async (t: Traveler, mode: (typeof MODES)[number]): Promise<string> => {
      if (mode === 'CAR') return draft(t, 'CAR', carPatch(await verifiedVehicle(t.userId)));
      const id = await draft(t, mode, mode === 'TRAIN' ? trainPatch() : busPatch());
      await uploadTicket(t, id);
      return id;
    };
    const restrict = async (userId: string, status: 'RESTRICTED' | 'SUSPENDED') => {
      await owner.query(
        `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
         VALUES ($1, $2, $3, 'STAFF', $2, 'SYSTEM')`,
        [randomUUID(), clock.now(), userId],
      );
      await owner.query(
        `UPDATE app.idn_user SET status = $2, status_reason = 'STAFF' WHERE id = $1`,
        [userId, status],
      );
    };
    const pauseCityPairs = (state: 'ON' | 'PAUSED') =>
      owner.query(
        `INSERT INTO app.plt_switch (id, key, scope_id, state, reason, changed_at)
         SELECT gen_random_uuid(), 'SWITCH-CITY-PAIR', id, $1, 'test', $2 FROM app.rte_city_pair_distance
         ON CONFLICT (key, scope_id) DO UPDATE SET state = EXCLUDED.state`,
        [state, clock.now()],
      );

    it('T-TRP-13 (matrix): each SWITCH-MODE-<mode> pauses only its own mode; SWITCH-NEW-BOOKINGS and SWITCH-CITY-PAIR do not gate a trip publish', async () => {
      const keys = [
        'SWITCH-MODE-TRAIN',
        'SWITCH-MODE-BUS',
        'SWITCH-MODE-CAR',
        'SWITCH-NEW-BOOKINGS',
        'SWITCH-CITY-PAIR',
      ] as const;
      for (const key of keys) {
        const pause = (state: 'ON' | 'PAUSED') =>
          key === 'SWITCH-CITY-PAIR' ? pauseCityPairs(state) : setSwitch(key, state);
        await pause('PAUSED');
        try {
          for (const mode of MODES) {
            const t = await traveler();
            const id = await ready(t, mode);
            const res = await publish(t, id);
            if (key === `SWITCH-MODE-${mode}`) {
              expect(res.status, `${key} × ${mode}`).toBe(409);
              expect(res.body).toMatchObject({ code: 'SERVICE_PAUSED', switchKey: key });
              expect((await tripRow(id))?.status).toBe('DRAFT');
            } else {
              expect(res.status, `${key} × ${mode}: ${JSON.stringify(res.body)}`).toBe(200);
            }
          }
        } finally {
          await pause('ON');
        }
      }
    }, 180_000);

    it('T-TRP-14 (matrix): onboarding paused — the first trip of every mode → SERVICE_PAUSED; a traveler with an earlier published (cancelled) trip publishes every mode', async () => {
      const veterans: Traveler[] = [];
      for (let i = 0; i < MODES.length; i++) {
        const v = await traveler();
        const earlier = await publishedCarTrip(v);
        await post(v, `/trips/${earlier}/cancel`, { reason: 'PLANS_CHANGED' }).expect(200);
        veterans.push(v);
      }
      await setSwitch('SWITCH-TRAVELER-ONBOARDING', 'PAUSED');
      try {
        for (const [i, mode] of MODES.entries()) {
          const newcomer = await traveler();
          const first = await ready(newcomer, mode);
          expect((await publish(newcomer, first).expect(409)).body).toMatchObject({
            code: 'SERVICE_PAUSED',
            switchKey: 'SWITCH-TRAVELER-ONBOARDING',
          });
          expect((await tripRow(first))?.status).toBe('DRAFT');
          const veteran = veterans[i];
          if (veteran === undefined) throw new Error('no veteran');
          const res = await publish(veteran, await ready(veteran, mode));
          expect(res.status, `${mode}: ${JSON.stringify(res.body)}`).toBe(200);
        }
      } finally {
        await setSwitch('SWITCH-TRAVELER-ONBOARDING', 'ON');
      }
    }, 180_000);

    it('T-TRP-15 / T-TRP-16 (order): with the mode paused, KYC not verified → KYC_REQUIRED, RESTRICTED → ACCOUNT_RESTRICTED with the open reasons, SUSPENDED → ACCOUNT_SUSPENDED — account and KYC come before the switches (§4.3)', async () => {
      const unverified = await traveler({ kyc: false });
      const restricted = await traveler();
      const suspended = await traveler();
      const drafts = new Map<Traveler, string>();
      for (const t of [unverified, restricted, suspended]) drafts.set(t, await ready(t, 'CAR'));
      await restrict(restricted.userId, 'RESTRICTED');
      await restrict(suspended.userId, 'SUSPENDED');
      await setSwitch('SWITCH-MODE-CAR', 'PAUSED');
      await setSwitch('SWITCH-TRAVELER-ONBOARDING', 'PAUSED');
      try {
        expect(
          (await publish(unverified, drafts.get(unverified) ?? '').expect(403)).body,
        ).toMatchObject({ code: 'KYC_REQUIRED', kycStatus: 'NOT_STARTED' });
        expect(
          (await publish(restricted, drafts.get(restricted) ?? '').expect(403)).body,
        ).toMatchObject({ code: 'ACCOUNT_RESTRICTED', restrictionReasons: ['STAFF'] });
        expect(
          (await publish(suspended, drafts.get(suspended) ?? '').expect(403)).body,
        ).toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
      } finally {
        await setSwitch('SWITCH-MODE-CAR', 'ON');
        await setSwitch('SWITCH-TRAVELER-ONBOARDING', 'ON');
      }
      for (const id of drafts.values()) expect((await tripRow(id))?.status).toBe('DRAFT');
    }, 180_000);
  });

  it('T-TRP-21: overlapping scheduled times → TRIP_OVERLAP; overlapping DRAFT or CANCELLED trips do not block; a concurrent double publish has one winner', async () => {
    const t = await traveler();
    const vehicleId = await verifiedVehicle(t.userId);
    const cancelled = await publishedCarTrip(t);
    await post(t, `/trips/${cancelled}/cancel`, { reason: 'OTHER', note: 'Changed plans' }).expect(
      200,
    );
    await draft(t, 'CAR', carPatch(vehicleId)); // an overlapping draft
    const first = await draft(t, 'CAR', carPatch(vehicleId));
    await publish(t, first).expect(200);
    const second = await draft(t, 'CAR', carPatch(vehicleId));
    expect((await publish(t, second).expect(409)).body).toMatchObject({ code: 'TRIP_OVERLAP' });
    expect((await tripRow(second))?.status).toBe('DRAFT');

    const u = await traveler();
    const uVehicle = await verifiedVehicle(u.userId);
    const a = await draft(u, 'CAR', carPatch(uVehicle));
    const b = await draft(u, 'CAR', carPatch(uVehicle));
    const results = await Promise.all([publish(u, a), publish(u, b)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body).toMatchObject({ code: 'TRIP_OVERLAP' });
  });

  it('T-TRP-02: the PNR is never returned — owner GET shows pnrSet only; no network user route or read contract carries its digits', async () => {
    const t = await traveler();
    const { tripId, proofId } = await pendingTrainTrip(t);
    await drainOcr();
    await tickets.decide(proofId, 'APPROVE', null, staff);
    const responses = [
      await get(t, `/trips/${tripId}`).expect(200),
      await get(t, '/trips').expect(200),
      await patch(t, `/trips/${tripId}`, { capacity: { S: 2, M: 1, weightCapG: 8000 } }).expect(
        200,
      ),
      await post(t, `/trips/${tripId}/delay`, { delayMinutes: 5, reason: 'OWN' }).expect(200),
    ];
    expect((responses[0]?.body as { pnrSet: boolean }).pnrSet).toBe(true);
    for (const res of responses) expect(JSON.stringify(res.body)).not.toContain(PNR);
    const facts = await trips.getFacts(tripId);
    const stops = await matching.listStops({ tripIds: [tripId] }, { shortHaltMinutes: 5 });
    expect(stops.length).toBeGreaterThan(0);
    expect(JSON.stringify([facts, stops])).not.toContain(PNR);
  });

  it('T-TRP-03 / T-TRP-18 / T-TRP-19: only PUBLISHED trips are matchable; car stops only at public meeting points; short halts are flagged', async () => {
    const indore = (
      await owner.query<{ city_id: string }>(
        'SELECT city_id::text FROM app.rte_place WHERE id = $1',
        [place('Sarwate Bus Stand')],
      )
    ).rows[0]?.city_id;
    const privatePoint = await rows.place(owner, indore ?? '', {
      type: 'MEETING_POINT',
      name: 'Private courtyard',
      is_public: false,
      location: 'POINT(75.86 22.72)',
    });
    const t = await traveler();
    const vehicleId = await verifiedVehicle(t.userId);
    const car = await draft(
      t,
      'CAR',
      carPatch(vehicleId, {
        stops: [
          {
            placeId: place('Indore Junction main entrance'),
            schedArrival: at('03:00'),
            haltMinutes: 10,
          },
          { placeId: place('Sarwate Bus Stand'), schedArrival: at('03:30'), haltMinutes: 10 },
          { placeId: privatePoint, schedArrival: at('04:00'), haltMinutes: 10 },
          {
            placeId: place('Bhopal Junction main entrance (platform 1 side)'),
            schedArrival: at('08:00'),
            haltMinutes: 10,
          },
        ],
      }),
    );
    await publish(t, car).expect(200);
    const carStops = await matching.listStops({ tripIds: [car] }, { shortHaltMinutes: 5 });
    expect(carStops.map((s) => s.seq)).toEqual([0, 3]);

    // A bus stop with a 1-minute halt is matchable and flagged.
    const b = await traveler();
    const bus = await draft(
      b,
      'BUS',
      busPatch({
        stops: [
          { placeId: place('Sarwate Bus Stand'), schedArrival: at('02:00'), haltMinutes: 0 },
          {
            placeId: place('ISBT Bhopal (Inter State Bus Terminal)'),
            schedArrival: at('06:00'),
            haltMinutes: 1,
          },
          { placeId: place('Satna Bus Stand'), schedArrival: at('12:00'), haltMinutes: 0 },
        ],
      }),
    );
    const proofId = await uploadTicket(b, bus);
    await publish(b, bus).expect(200);
    expect(await matching.listStops({ tripIds: [bus] }, { shortHaltMinutes: 5 })).toEqual([]);
    await drainOcr();
    await tickets.decide(proofId, 'APPROVE', null, staff);
    const busStops = await matching.listStops({ tripIds: [bus] }, { shortHaltMinutes: 5 });
    expect(busStops.map((s) => [s.seq, s.haltMinutes, s.shortHalt])).toEqual([
      [0, 0, true],
      [1, 1, true],
      [2, 0, true],
    ]);
    expect((await get(b, `/trips/${bus}`).expect(200)).body).toMatchObject({
      stops: [{ shortHalt: true }, { haltMinutes: 1, shortHalt: true }, { shortHalt: true }],
    });
    // DRAFT trips are not matchable.
    const d = await draft(b, 'BUS', busPatch());
    expect(await matching.listStops({ tripIds: [d] }, { shortHaltMinutes: 5 })).toEqual([]);
    expect(await matching.cashEligibility([bus])).toEqual([
      { tripId: bus, travelerId: b.userId, cashAllowed: false },
    ]);
  });

  it('T-TRP-20 / T-TRP-22 / T-TRP-23: OCR — a clear match verifies and publishes; name MISMATCH, date or number mismatch, low confidence, FAILED and UNAVAILABLE queue the ticket', async () => {
    const good = {
      kind: 'OCR' as const,
      name: 'Verma Asha',
      date: DATE,
      number: '12345',
      origin: 'INDB',
      destination: 'Bhopal Junction',
      confidence: 0.97,
    };
    const run = async (result: Parameters<StubTicketOcrAdapter['next']>[0] | null) => {
      const t = await traveler();
      await drainOcr();
      if (result !== null) ocr.next(result);
      const { tripId, proofId } = await pendingTrainTrip(t);
      await drainOcr();
      return {
        tripId,
        proofId,
        status: (await tripRow(tripId))?.status,
        proof: await proofRow(proofId),
      };
    };
    const match = await run(good);
    expect(match.status).toBe('PUBLISHED');
    expect(match.proof).toMatchObject({ verification_status: 'VERIFIED', ocr_status: 'DONE' });
    expect(await eventsOf('network.trip.verified', match.tripId)).toEqual([
      expect.objectContaining({ by: 'OCR' }),
    ]);
    const unnamed = await run({
      kind: 'OCR',
      date: DATE,
      number: '12345',
      origin: 'INDB',
      destination: 'BPL',
      confidence: 0.97,
    });
    expect(unnamed.proof?.verification_status).toBe('VERIFIED');

    const queued = [
      await run({ ...good, name: 'Ravi Shankar' }),
      await run({ ...good, date: '2026-12-22' }),
      await run({ ...good, number: '54321' }),
      await run({ ...good, confidence: 0.5 }),
      await run({ kind: 'OCR', confidence: 0.99 }),
      await run(null), // Stage A stub: UNAVAILABLE
    ];
    expect(
      queued.map((q) => [q.status, q.proof?.verification_status, q.proof?.ocr_status]),
    ).toEqual([
      ['PENDING_VERIFICATION', 'PENDING', 'DONE'],
      ['PENDING_VERIFICATION', 'PENDING', 'DONE'],
      ['PENDING_VERIFICATION', 'PENDING', 'DONE'],
      ['PENDING_VERIFICATION', 'PENDING', 'DONE'],
      ['PENDING_VERIFICATION', 'PENDING', 'FAILED'],
      ['PENDING_VERIFICATION', 'PENDING', 'UNAVAILABLE'],
    ]);
    const pending = await tickets.listPending({ limit: 500 });
    for (const q of queued) {
      expect(pending.items.map((i) => i.proofId)).toContain(q.proofId);
    }
    expect(pending.items.map((i) => i.proofId)).not.toContain(match.proofId);

    // T-TRP-23: a clear match while the mode switch was paused meanwhile → stays PENDING_VERIFICATION, counted.
    const late = await traveler();
    await nextOcr(good);
    const { tripId, proofId } = await pendingTrainTrip(late);
    await setSwitch('SWITCH-MODE-TRAIN', 'PAUSED');
    try {
      await drainOcr();
    } finally {
      await setSwitch('SWITCH-MODE-TRAIN', 'ON');
    }
    expect((await tripRow(tripId))?.status).toBe('PENDING_VERIFICATION');
    expect((await proofRow(proofId))?.verification_status).toBe('PENDING');
    expect(metricsNamed(workerMetrics, 'network.ticket.recheck_failed_total')).toContainEqual(
      expect.objectContaining({ code: 'SERVICE_PAUSED' }),
    );
  });

  it('T-TRP-24: no provider call carries a PNR (train data, routing and OCR get ids, numbers and dates only)', () => {
    expect(train.calls.length).toBeGreaterThan(0);
    expect(routing.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify([train.calls, routing.calls])).not.toContain(PNR);
  });

  it('T-TRP-25: reject → DRAFT, proof REJECTED with reason, network.trip.ticket_rejected; a new upload is allowed; approving a non-current proof → STATE_CONFLICT', async () => {
    const t = await traveler();
    const { tripId, proofId } = await pendingTrainTrip(t);
    await drainOcr();
    expect(await codeOf(tickets.decide(proofId, 'REJECT', null, staff))).toBe('VALIDATION_FAILED');
    await tickets.decide(proofId, 'REJECT', 'NAME_MISMATCH', staff);
    expect((await tripRow(tripId))?.status).toBe('DRAFT');
    expect(await proofRow(proofId)).toMatchObject({
      verification_status: 'REJECTED',
      reject_reason: 'NAME_MISMATCH',
    });
    expect(await eventsOf('network.trip.ticket_rejected', tripId)).toEqual([
      { tripId, travelerId: t.userId, proofId, reason: 'NAME_MISMATCH', reuploadAllowed: false },
    ]);
    expect((await stateEvents(tripId)).at(-1)).toMatchObject({
      to_status: 'DRAFT',
      cause: 'TICKET_REJECTED',
      actor_type: 'STAFF',
    });
    expect((await get(t, `/trips/${tripId}`).expect(200)).body).toMatchObject({
      ticket: { proofId, status: 'REJECTED', rejectReason: 'NAME_MISMATCH' },
    });
    const next = await uploadTicket(t, tripId);
    expect(await codeOf(tickets.decide(proofId, 'APPROVE', null, staff))).toBe('STATE_CONFLICT');
    await publish(t, tripId).expect(200);
    await drainOcr();
    await tickets.decide(next, 'ASK_REUPLOAD', 'UNREADABLE', staff);
    expect((await stateEvents(tripId)).at(-1)?.cause).toBe('TICKET_REUPLOAD_REQUESTED');
  });

  it('T-TRP-26: editing the stops of a PUBLISHED trip recomputes distances (material); a capacity increase is not material and emits network.trip.capacity_increased', async () => {
    const t = await traveler();
    const bus = await draft(t, 'BUS', busPatch());
    const proofId = await uploadTicket(t, bus);
    await publish(t, bus).expect(200);
    await drainOcr();
    await tickets.decide(proofId, 'APPROVE', null, staff);
    const before = await stopsOf(bus);
    const edit = {
      stops: [
        { placeId: place('Sarwate Bus Stand'), schedArrival: at('02:00'), haltMinutes: 0 },
        { placeId: place('Gangwal Bus Stand'), schedArrival: at('02:30'), haltMinutes: 5 },
        { placeId: place('Nadra Bus Stand'), schedArrival: at('07:00'), haltMinutes: 0 },
      ],
    };
    const plan = await apiTrips.prepareEdit(bus, edit);
    const result = await apiDb.tx(() =>
      apiTrips.edit(bus, edit, {
        actor: { type: 'USER', id: t.userId },
        hasLiveBooking: false,
        plan,
      }),
    );
    expect(result).toEqual({ material: true });
    const after = await stopsOf(bus);
    expect(after).toHaveLength(3);
    expect(after.every((s) => s.cum_distance_m !== null && s.distance_source === 'ROUTING')).toBe(
      true,
    );
    expect(after[2]?.cum_distance_m).not.toBe(before[1]?.cum_distance_m);
    expect((await tripRow(bus))?.status).toBe('PUBLISHED');

    const more = { capacity: { S: 3, weightCapG: 6000 } };
    expect(
      await db.tx(() =>
        trips.edit(bus, more, { actor: { type: 'USER', id: t.userId }, hasLiveBooking: false }),
      ),
    ).toEqual({ material: false });
    expect(await eventsOf('network.trip.capacity_increased', bus)).toEqual([{ tripId: bus }]);
  });

  it('T-TRP-27: a PNR change on a PUBLISHED trip with no live booking → PENDING_VERIFICATION (OP-8); a new upload is required and allowed', async () => {
    const t = await traveler();
    const { tripId, proofId } = await pendingTrainTrip(t);
    await drainOcr();
    await tickets.decide(proofId, 'APPROVE', null, staff);
    // In PENDING_VERIFICATION ticket fields cannot change; elsewhere a PUBLISHED trip can.
    await patch(t, `/trips/${tripId}`, { pnr: '1111111111' }).expect(200);
    expect((await tripRow(tripId))?.status).toBe('PENDING_VERIFICATION');
    expect((await stateEvents(tripId)).at(-1)).toMatchObject({
      from_status: 'PUBLISHED',
      to_status: 'PENDING_VERIFICATION',
      cause: 'TICKET_FIELDS_CHANGED',
    });
    expect(
      (await patch(t, `/trips/${tripId}`, { pnr: '2222222222' }).expect(409)).body,
    ).toMatchObject({
      code: 'STATE_CONFLICT',
    });
    const next = await uploadTicket(t, tripId);
    await drainOcr();
    await tickets.decide(next, 'APPROVE', null, staff);
    expect((await tripRow(tripId))?.status).toBe('PUBLISHED');
  });

  it('T-TRP-28 (int): trips.edit with hasLiveBooking — stops change → TRIP_LOCKED; capacity increase OK; decrease → TRIP_LOCKED', async () => {
    const t = await traveler();
    const car = await publishedCarTrip(t);
    const actor: Actor = { type: 'USER', id: t.userId };
    const live = (patchBody: Body) =>
      codeOf(db.tx(() => trips.edit(car, patchBody, { actor, hasLiveBooking: true })));
    expect(
      await live({
        stops: [
          {
            placeId: place('Indore Junction main entrance'),
            schedArrival: at('03:05'),
            haltMinutes: 10,
          },
          {
            placeId: place('Bhopal Junction main entrance (platform 1 side)'),
            schedArrival: at('08:00'),
            haltMinutes: 10,
          },
        ],
      }),
    ).toBe('TRIP_LOCKED');
    expect(await live({ capacity: { S: 3, M: 1, weightCapG: 12_000 } })).toBe('ok');
    expect(await live({ capacity: { S: 1, M: 1, weightCapG: 12_000 } })).toBe('TRIP_LOCKED');
    expect(await live({ cashEnabled: false })).toBe('ok'); // unchanged value: no change
  });

  it('T-TRP-29: slots_used 2 and a new total of 1 → below_reserved; the CHECK rejects it in SQL too', async () => {
    const t = await traveler();
    const car = await publishedCarTrip(t);
    await capacity.reserve(car, 'S', 1000);
    await capacity.reserve(car, 'S', 1000);
    expect((await capacity.get(car))?.slots.S).toEqual({ total: 2, used: 2, free: 0 });
    expect(await codeOf(capacity.reserve(car, 'S', 1000))).toBe('CAPACITY_UNAVAILABLE');
    // `capacity.list` (marketplace OP-8): the same view for many trips in one unlocked read; unknown ids absent.
    const listed = await capacity.list([car, randomUUID(), car]);
    expect([...listed.keys()]).toEqual([car]);
    expect(listed.get(car)).toEqual(await capacity.get(car));
    const res = await patch(t, `/trips/${car}`, {
      capacity: { S: 1, M: 1, weightCapG: 10_000 },
    }).expect(400);
    expect(res.body).toMatchObject({ errors: [{ path: 'capacity.S', code: 'below_reserved' }] });
    expect(
      await sqlState(
        owner.query(
          `UPDATE app.rte_trip_capacity SET slots_total = 1 WHERE trip_id = $1 AND size_class = 'S'`,
          [car],
        ),
      ),
    ).toBe(CHECK);
    await capacity.release(car, 'S', 1000);
    expect((await capacity.get(car))?.weightUsedG).toBe(1000);
  });

  it('T-TRP-30: cancel DRAFT / PENDING_VERIFICATION / PUBLISHED with a reason → CANCELLED with a state event; IN_PROGRESS → CANCEL_NOT_ALLOWED; OTHER without a note → VALIDATION_FAILED', async () => {
    const t = await traveler();
    const d = await draft(t, 'BUS');
    expect(
      (await post(t, `/trips/${d}/cancel`, { reason: 'OTHER' }).expect(400)).body,
    ).toMatchObject({
      errors: [{ path: 'note', code: 'required' }],
    });
    expect(
      (await post(t, `/trips/${d}/cancel`, { reason: 'PLANS_CHANGED' }).expect(200)).body,
    ).toEqual({
      status: 'CANCELLED',
    });
    expect(await tripRow(d)).toMatchObject({ status: 'CANCELLED', cancel_reason: 'PLANS_CHANGED' });
    expect((await stateEvents(d)).at(-1)).toMatchObject({
      from_status: 'DRAFT',
      to_status: 'CANCELLED',
      cause: 'CANCELLED:PLANS_CHANGED',
    });
    const { tripId: pending } = await pendingTrainTrip(t);
    await post(t, `/trips/${pending}/cancel`, { reason: 'OTHER', note: 'Exam rescheduled' }).expect(
      200,
    );
    expect(await tripRow(pending)).toMatchObject({
      cancel_reason: 'OTHER',
      cancel_note: 'Exam rescheduled',
    });

    const c = await traveler();
    const published = await publishedCarTrip(c);
    // Ops cancel through the contract (PD-48): a staff actor.
    await db.tx(() => trips.cancel(published, 'TRAVEL_CANCELLED_BY_OPERATOR', staff));
    expect((await stateEvents(published)).at(-1)).toMatchObject({ actor_type: 'STAFF' });
    const running = await publishedCarTrip(await traveler());
    await trips.start(running);
    expect(await codeOf(trips.cancel(running, 'PLANS_CHANGED', staff))).toBe('CANCEL_NOT_ALLOWED');
  });

  it('T-TRP-31: delay 45 min from seq 2 (OUTSIDE_CONTROL) shifts estimates from seq 2, keeps the schedule, emits network.trip.delay_reported and stores the reason', async () => {
    const t = await traveler();
    const vehicleId = await verifiedVehicle(t.userId);
    const car = await draft(
      t,
      'CAR',
      carPatch(vehicleId, {
        stops: [
          {
            placeId: place('Indore Junction main entrance'),
            schedArrival: at('03:00'),
            haltMinutes: 10,
          },
          { placeId: place('Rajwada (palace front)'), schedArrival: at('03:30'), haltMinutes: 10 },
          { placeId: place('ISBT Bhopal entrance'), schedArrival: at('07:30'), haltMinutes: 10 },
          {
            placeId: place('Bhopal Junction main entrance (platform 1 side)'),
            schedArrival: at('08:00'),
            haltMinutes: 10,
          },
        ],
      }),
    );
    // A draft cannot report a delay.
    expect(
      (await post(t, `/trips/${car}/delay`, { delayMinutes: 10, reason: 'OWN' }).expect(409)).body,
    ).toMatchObject({
      code: 'STATE_CONFLICT',
    });
    await publish(t, car).expect(200);
    const res = await post(t, `/trips/${car}/delay`, {
      delayMinutes: 45,
      fromSeq: 2,
      reason: 'OUTSIDE_CONTROL',
    }).expect(200);
    const stops = (
      res.body as { stops: { seq: number; estArrival: string | null; schedArrival: string }[] }
    ).stops;
    expect(stops.map((s) => [s.seq, s.estArrival])).toEqual([
      [0, null],
      [1, null],
      [2, at('08:15')],
      [3, at('08:45')],
    ]);
    expect(stops[2]?.schedArrival).toBe(at('07:30'));
    expect(await eventsOf('network.trip.delay_reported', car)).toEqual([
      { tripId: car, fromSeq: 2, delayMinutes: 45, reason: 'OUTSIDE_CONTROL', source: 'TRAVELER' },
    ]);
    const delays = await owner.query<{ reason: string; source: string; actor_type: string }>(
      'SELECT reason, source, actor_type FROM app.rte_trip_delay WHERE trip_id = $1',
      [car],
    );
    expect(delays.rows).toEqual([
      { reason: 'OUTSIDE_CONTROL', source: 'TRAVELER', actor_type: 'USER' },
    ]);
    // A second delay adds to the current estimate.
    await post(t, `/trips/${car}/delay`, { delayMinutes: 15, fromSeq: 3, reason: 'OWN' }).expect(
      200,
    );
    expect((await stopsOf(car))[3]?.est_arrival?.toISOString()).toBe(at('09:00'));
  });

  it('T-TRP-32 (int): every allowed transition succeeds with a state event; others → STATE_CONFLICT; restore after departure refused', async () => {
    /** A trip of a new traveler in `status` (separate travelers keep the overlap constraint out of the way). */
    const tripIn = async (status: string): Promise<string> =>
      rows.trip(owner, await rows.user(owner), {
        status,
        ...(status === 'DRAFT'
          ? {}
          : {
              travel_date: '2027-01-10',
              first_departure_at: new Date('2027-01-10T05:00:00Z'),
              last_arrival_at: new Date('2027-01-10T12:00:00Z'),
            }),
        ...(status === 'CANCELLED'
          ? { cancelled_at: clock.now(), cancel_reason: 'PLANS_CHANGED' }
          : {}),
      });
    const commands = {
      withdraw: (id: string) => trips.withdraw(id, 'DUES'),
      restore: (id: string) => trips.restore(id),
      start: (id: string) => trips.start(id),
      expire: (id: string) => trips.expire(id),
      complete: (id: string) => trips.complete(id),
    };
    const allowed: Record<keyof typeof commands, string[]> = {
      withdraw: ['PUBLISHED'],
      restore: ['WITHDRAWN'],
      start: ['PUBLISHED', 'WITHDRAWN'],
      expire: ['PENDING_VERIFICATION', 'PUBLISHED', 'WITHDRAWN'],
      complete: ['IN_PROGRESS'],
    };
    const statuses = [
      'DRAFT',
      'PENDING_VERIFICATION',
      'PUBLISHED',
      'WITHDRAWN',
      'IN_PROGRESS',
      'COMPLETED',
      'CANCELLED',
      'EXPIRED',
    ];
    for (const [name, run] of Object.entries(commands) as [
      keyof typeof commands,
      (id: string) => Promise<void>,
    ][]) {
      for (const status of statuses) {
        const id = await tripIn(status);
        const code = await codeOf(run(id));
        const ok = allowed[name].includes(status);
        expect(code, `${name} from ${status}`).toBe(ok ? 'ok' : 'STATE_CONFLICT');
        expect((await stateEvents(id)).length, `${name} from ${status}`).toBe(ok ? 1 : 0);
      }
    }
    // restore after the first departure is refused.
    const late = await tripIn('WITHDRAWN');
    await owner.query(`UPDATE app.rte_trip SET first_departure_at = $2 WHERE id = $1`, [
      late,
      new Date(clock.now().getTime() - 60_000),
    ]);
    expect(await codeOf(trips.restore(late))).toBe('STATE_CONFLICT');
    // The sweeper reads (P4-05).
    const due = await tripIn('PENDING_VERIFICATION');
    await owner.query(`UPDATE app.rte_trip SET first_departure_at = $2 WHERE id = $1`, [
      due,
      new Date(clock.now().getTime() - 60_000),
    ]);
    expect(await trips.listDueExpire(clock.now())).toContain(due);
    expect(await trips.listDueStart(clock.now())).not.toContain(due);
  });

  it('T-DB-NET-01: PNR, coach, seat and the OCR result are stored only as ciphertext; tickets.getForReview writes one PNR_VIEW row; revealSeat writes SEAT_REVEAL with the booking id', async () => {
    const t = await traveler();
    await nextOcr({
      kind: 'OCR',
      name: 'Somebody Else',
      date: DATE,
      number: '12345',
      confidence: 0.99,
    });
    const { tripId, proofId } = await pendingTrainTrip(t);
    await drainOcr();
    const proof = await proofRow(proofId);
    expect(proof?.ocr_result_enc).toBeInstanceOf(Buffer);
    expect(proof?.ocr_result_enc?.toString('latin1')).not.toContain('Somebody');
    const row = await tripRow(tripId);
    expect(row?.pnr_enc?.toString('latin1')).not.toContain(PNR);
    for (const [column, value, plain] of [
      ['pnr_enc', row?.pnr_enc, PNR],
      ['coach_enc', row?.coach_enc, 'S4'],
      ['seat_enc', row?.seat_enc, '33'],
    ] as const) {
      expect(value?.equals(Buffer.from(plain))).toBe(false);
      // Bound to its column and trip (AAD `rte_trip.<column>:<tripId>`).
      expect(
        (await crypto.decrypt(value ?? Buffer.alloc(0), `rte_trip.${column}:${tripId}`)).toString(),
      ).toBe(plain);
    }

    const review = await tickets.getForReview(proofId, staff, 'TICKET_REVIEW');
    expect(review).toMatchObject({
      proofId,
      tripId,
      pnr: PNR,
      nameComparison: 'MISMATCH',
      originPlaceId: place('INDB'),
    });
    expect(review.ocr).toMatchObject({ name: 'Somebody Else' });
    expect(review.downloadUrl).toMatch(/^memory:\/\/download\//);
    const access = await owner.query<{
      kind: string;
      viewer_actor_type: string;
      viewer_actor_id: string;
      purpose: string;
      booking_id: string | null;
    }>(
      'SELECT kind, viewer_actor_type, viewer_actor_id::text, purpose, booking_id::text FROM app.rte_sensitive_access WHERE trip_id = $1',
      [tripId],
    );
    expect(access.rows).toEqual([
      {
        kind: 'PNR_VIEW',
        viewer_actor_type: 'STAFF',
        viewer_actor_id: staff.id,
        purpose: 'TICKET_REVIEW',
        booking_id: null,
      },
    ]);
    expect(await codeOf(tickets.getForReview(proofId, { type: 'USER', id: t.userId }, 'x'))).toBe(
      'FORBIDDEN',
    );

    const bookingId = randomUUID();
    const seat = await trips.revealSeat(tripId, bookingId, { type: 'USER', id: randomUUID() });
    expect(seat).toEqual({ coach: 'S4', seat: '33', seatPosition: null });
    const reveal = await owner.query<{ kind: string; booking_id: string }>(
      `SELECT kind, booking_id::text FROM app.rte_sensitive_access WHERE trip_id = $1 AND kind = 'SEAT_REVEAL'`,
      [tripId],
    );
    expect(reveal.rows).toEqual([{ kind: 'SEAT_REVEAL', booking_id: bookingId }]);

    // Retention (§11.3, P9): secrets of ended trips are nulled.
    await post(t, `/trips/${tripId}/cancel`, { reason: 'PLANS_CHANGED' }).expect(200);
    expect(
      await trips.purgeTripSecrets(new Date(clock.now().getTime() + 1000)),
    ).toBeGreaterThanOrEqual(1);
    expect(await tripRow(tripId)).toMatchObject({ pnr_enc: null, coach_enc: null, seat_enc: null });
  });

  it('cities and city pairs for higher modules (§14)', async () => {
    const cities = await owner.query<{ id: string }>(
      'SELECT city_a_id::text AS id FROM app.rte_city_pair_distance UNION SELECT city_b_id::text FROM app.rte_city_pair_distance LIMIT 2',
    );
    const [a, b] = cities.rows.map((r) => r.id);
    expect((await matching.cities([a ?? '', b ?? ''])).length).toBe(2);
    const pairA = await matching.cityPair(a ?? '', b ?? '');
    const pairB = await matching.cityPair(b ?? '', a ?? '');
    expect(pairA).toEqual(pairB);
  });
});

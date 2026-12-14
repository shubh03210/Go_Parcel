// Train data, route distance, segment cache, fallback and `network.train-status` against a migrated database with the
// alpha seed corridor (Plan P3-03; network spec §4.1, §6, §7.1–§7.3, §12.1; tests T-NET-01 … T-NET-05, T-NET-07 and
// T-NET-11). The schedule prefill runs through HTTP (api_rw); distance and the job run in the worker's modules
// (worker_rw) on the shared fake adapters and a test clock. Publish itself is P3-04: these tests drive the two halves
// it calls — `RouteDistance.resolve` before the transaction and `RouteDistance.apply` inside it, with the trip locked.
import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { LEGAL_DOCUMENTS } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { RouteDistance } from '../../src/modules/network/routes/application/route-distance.js';
import { ProviderCallInTransactionError } from '../../src/modules/network/routes/application/providers.js';
import {
  TRAIN_STATUS_JOB,
  TrainStatus,
} from '../../src/modules/network/routes/application/train-status.js';
import type { NetworkAdapterFactories } from '../../src/modules/network/routes/infrastructure/adapters-from-env.js';
import {
  FAKE_ROAD_FACTOR,
  FakeRoutingAdapter,
  greatCircleM,
} from '../../src/modules/network/routes/infrastructure/fake-routing.js';
import { FakeTrainDataAdapter } from '../../src/modules/network/routes/infrastructure/fake-train-data.js';
import { upsertRoutedSegment } from '../../src/modules/network/routes/infrastructure/routes.sql.js';
import { StubTicketOcrAdapter } from '../../src/modules/network/routes/infrastructure/stub-ticket-ocr.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Db } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { ScheduledJobRegistry } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { metricsNamed, startMessagingApp } from '../support/messaging-app';
import { rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const DATE = '2026-12-21';

interface Place {
  id: string;
  lat: number;
  lon: number;
}

interface StopRow {
  seq: number;
  cum_distance_m: number | null;
  distance_source: string | null;
  est_arrival: Date | null;
  est_departure: Date | null;
}

describe('network train data and route distance (P3-03)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let worker: TestWorker;
  let distance: RouteDistance;
  let db: Db;
  const clock = new TestClock('2026-12-21T00:00:00Z'); // 05:30 IST, a Monday
  const train = new FakeTrainDataAdapter(clock);
  const routing = new FakeRoutingAdapter();
  const adapters: NetworkAdapterFactories = {
    trainData: () => train,
    routing: () => routing,
    ticketOcr: () => new StubTicketOcrAdapter(),
  };
  const messaging = new FakeMessagingAdapter();
  const apiMetrics: string[] = [];
  const workerMetrics: string[] = [];
  const places = new Map<string, Place>();
  const place = (key: string): Place => {
    const p = places.get(key);
    if (p === undefined) throw new Error(`no seed place ${key}`);
    return p;
  };

  let phoneSeq = 0;
  const signIn = async (): Promise<string> => {
    clock.advance(31_000); // OTP resend cool-down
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
    return (res.body as { accessToken: string }).accessToken;
  };

  /** A trip with stops at the given places (DRAFT unless `trip` says otherwise). */
  const trip = async (
    mode: 'TRAIN' | 'BUS' | 'CAR',
    stops: { place: string; arr?: string; dep?: string }[],
    over: Record<string, unknown> = {},
  ): Promise<string> => {
    const traveler = await rows.user(owner);
    const id = await rows.trip(owner, traveler, { mode, ...over });
    for (const [seq, s] of stops.entries()) {
      await rows.stop(owner, id, place(s.place).id, {
        seq,
        sched_arrival: s.arr ?? null,
        sched_departure: s.dep ?? null,
      });
    }
    return id;
  };
  const stopsOf = async (tripId: string): Promise<StopRow[]> =>
    (
      await owner.query<StopRow>(
        `SELECT seq, cum_distance_m, distance_source, est_arrival, est_departure
           FROM app.rte_trip_stop WHERE trip_id = $1 ORDER BY seq`,
        [tripId],
      )
    ).rows;
  const tripRow = async (tripId: string) =>
    (
      await owner.query<{ status: string; distance_review: boolean }>(
        'SELECT status, distance_review FROM app.rte_trip WHERE id = $1',
        [tripId],
      )
    ).rows[0];
  const eventsOf = async (name: string, tripId: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2
          ORDER BY created_at, id`,
        [name, tripId],
      )
    ).rows.map((r) => r.payload);
  const segmentRow = async (from: string, to: string, mode: string) =>
    (
      await owner.query<{ distance_m: number; source: string; override_reason: string | null }>(
        `SELECT distance_m, source, override_reason FROM app.rte_segment_distance
          WHERE from_place_id = $1 AND to_place_id = $2 AND mode = $3`,
        [place(from).id, place(to).id, mode],
      )
    ).rows[0];
  /** What publish does (P3-04): resolve before the transaction, apply inside it with the trip locked. */
  const publishDistance = async (tripId: string) => {
    const outcome = await distance.resolve(tripId);
    const applied = await db.tx(async () => {
      await db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
      return distance.apply(tripId, outcome);
    });
    return { outcome, applied };
  };
  const road = (a: string, b: string): number =>
    Math.round(greatCircleM(place(a), place(b)) * FAKE_ROAD_FACTOR);

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    const seeded = await owner.query<{ id: string; key: string; lat: number; lon: number }>(
      `SELECT id::text, COALESCE(code, name) AS key,
              ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lon
         FROM app.rte_place`,
    );
    for (const p of seeded.rows) places.set(p.key, { id: p.id, lat: p.lat, lon: p.lon });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: apiMetrics,
      network: adapters,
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
    });
    distance = worker.app.get(RouteDistance);
    db = worker.app.get(Db);
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await app.close();
    await owner.end();
    await database.stop();
  });

  it('T-NET-01: GET /trains/{number}/schedule maps the stops to stations; unknown stations dropped and counted; provider down → available false', async () => {
    const token = await signIn();
    const get = (number: string, date = DATE) =>
      request(server)
        .get(`/api/v1/trains/${number}/schedule`)
        .query({ date })
        .set('Authorization', `Bearer ${token}`);

    const res = await get('12345').expect(200);
    const body = res.body as {
      available: boolean;
      droppedStations: number;
      stops: {
        placeId: string;
        stationCode: string;
        schedArrival: string | null;
        schedDeparture: string | null;
        haltMinutes: number;
        cumDistanceM: number;
      }[];
    };
    expect(body.available).toBe(true);
    // ZZQ is not on the master list (OP-16): dropped, counted, the others keep the schedule's km.
    expect(body.droppedStations).toBe(1);
    expect(body.stops.map((s) => s.stationCode)).toEqual([
      'INDB',
      'DWX',
      'MKC',
      'SEH',
      'BPL',
      'BHS',
      'BINA',
      'SGO',
      'DMO',
      'KMZ',
      'MYR',
      'STA',
    ]);
    expect(body.stops[0]).toEqual({
      placeId: place('INDB').id,
      stationCode: 'INDB',
      schedArrival: null,
      schedDeparture: '2026-12-21T00:30:00.000Z', // 06:00 IST
      haltMinutes: 0,
      cumDistanceM: 0,
    });
    expect(body.stops.find((s) => s.stationCode === 'BPL')).toMatchObject({
      placeId: place('BPL').id,
      schedArrival: '2026-12-21T03:55:00.000Z',
      schedDeparture: '2026-12-21T04:05:00.000Z',
      haltMinutes: 10,
      cumDistanceM: 215_000,
    });
    expect(body.stops.at(-1)?.schedDeparture).toBeNull();
    expect(metricsNamed(apiMetrics, 'network.schedule.dropped_stations_total')).toEqual([
      expect.objectContaining({ 'network.schedule.dropped_stations_total': 1 }),
    ]);
    expect(res.headers['cache-control']).toBe('no-store');

    // Provider down (fixture 99999) → 200 { available: false }; unknown train → 404; bad input → 400.
    expect((await get('99999').expect(200)).body).toEqual({ available: false });
    expect((await get('11111').expect(404)).body).toMatchObject({ code: 'NOT_FOUND' });
    expect((await get('12A45').expect(400)).body).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ path: 'number', code: 'invalid_format' }],
    });
    expect((await get('12345', '21-12-2026').expect(400)).body).toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    // Signed-in users only.
    await request(server).get('/api/v1/trains/12345/schedule').query({ date: DATE }).expect(401);
    // Only the train number and the date reach the provider.
    expect(train.calls).toContainEqual({
      op: 'getSchedule',
      trainNumber: '12345',
      date: DATE,
    });
  });

  it('T-NET-02: a train trip takes its distances from the schedule, relative to its origin, SCHEDULE on every stop', async () => {
    const id = await trip('TRAIN', [{ place: 'DWX' }, { place: 'BPL' }, { place: 'STA' }], {
      train_number: '12345',
      travel_date: DATE,
    });
    const { applied } = await publishDistance(id);
    expect(applied).toEqual({ distanceReview: false, fallbackSegments: [] });
    expect((await stopsOf(id)).map((s) => [s.cum_distance_m, s.distance_source])).toEqual([
      [0, 'SCHEDULE'],
      [177_000, 'SCHEDULE'],
      [680_000, 'SCHEDULE'],
    ]);
    expect(await eventsOf('network.trip.distance_fallback', id)).toEqual([]);
    // Trains are not cached per place pair (§7.1).
    expect(await segmentRow('DWX', 'BPL', 'TRAIN')).toBeUndefined();

    // Stops that are not stopping stations of the schedule, in order → VALIDATION_FAILED not_on_schedule.
    const wrong = await trip('TRAIN', [{ place: 'BPL' }, { place: 'DWX' }], {
      train_number: '12345',
      travel_date: DATE,
    });
    await expect(publishDistance(wrong)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      extra: { errors: [{ path: 'stops', code: 'not_on_schedule' }] },
    });

    // An ops override of a pair takes precedence over the schedule, also for trains (§7.1); the stop shows ROUTING.
    await owner.query(
      `INSERT INTO app.rte_segment_distance
         (from_place_id, to_place_id, mode, distance_m, source, fetched_at, override_reason)
       VALUES ($1, $2, 'TRAIN', 180000, 'OPS_OVERRIDE', $3, 'ROUTE_CORRECTION')`,
      [place('DWX').id, place('BPL').id, clock.now()],
    );
    const overridden = await trip('TRAIN', [{ place: 'DWX' }, { place: 'BPL' }, { place: 'STA' }], {
      train_number: '12345',
      travel_date: DATE,
    });
    await publishDistance(overridden);
    expect((await stopsOf(overridden)).map((s) => [s.cum_distance_m, s.distance_source])).toEqual([
      [0, 'ROUTING'],
      [180_000, 'ROUTING'],
      [683_000, 'ROUTING'],
    ]);
  });

  it('T-NET-03: a bus trip uses routing, writes the segment cache, and a second trip on the same pairs calls no provider; an override is never replaced', async () => {
    const stops = [
      { place: 'Sarwate Bus Stand' },
      { place: 'ISBT Bhopal (Inter State Bus Terminal)' },
      { place: 'Satna Bus Stand' },
    ];
    const before = routing.calls.length;
    const first = await trip('BUS', stops);
    await publishDistance(first);
    expect(routing.calls.length - before).toBe(2);
    const leg1 = road('Sarwate Bus Stand', 'ISBT Bhopal (Inter State Bus Terminal)');
    const leg2 = road('ISBT Bhopal (Inter State Bus Terminal)', 'Satna Bus Stand');
    expect((await stopsOf(first)).map((s) => [s.cum_distance_m, s.distance_source])).toEqual([
      [0, 'ROUTING'],
      [leg1, 'ROUTING'],
      [leg1 + leg2, 'ROUTING'],
    ]);
    expect(
      await segmentRow('Sarwate Bus Stand', 'ISBT Bhopal (Inter State Bus Terminal)', 'BUS'),
    ).toEqual({ distance_m: leg1, source: 'ROUTING', override_reason: null });

    const second = await trip('BUS', stops);
    await publishDistance(second);
    expect(routing.calls.length - before).toBe(2); // served from rte_segment_distance
    expect((await stopsOf(second)).map((s) => s.cum_distance_m)).toEqual([0, leg1, leg1 + leg2]);

    // An OPS_OVERRIDE row: used instead of the provider, and the cache upsert never replaces it.
    await owner.query(
      `INSERT INTO app.rte_segment_distance
         (from_place_id, to_place_id, mode, distance_m, source, fetched_at, override_reason)
       VALUES ($1, $2, 'BUS', 201000, 'OPS_OVERRIDE', $3, 'ROUTE_CORRECTION')`,
      [place('Gangwal Bus Stand').id, place('Nadra Bus Stand').id, clock.now()],
    );
    await db.tx(() =>
      db.execute(
        upsertRoutedSegment,
        place('Gangwal Bus Stand').id,
        place('Nadra Bus Stand').id,
        'BUS',
        1,
        clock.now(),
      ),
    );
    expect(await segmentRow('Gangwal Bus Stand', 'Nadra Bus Stand', 'BUS')).toEqual({
      distance_m: 201_000,
      source: 'OPS_OVERRIDE',
      override_reason: 'ROUTE_CORRECTION',
    });
    const calls = routing.calls.length;
    const overridden = await trip('BUS', [
      { place: 'Gangwal Bus Stand' },
      { place: 'Nadra Bus Stand' },
    ]);
    await publishDistance(overridden);
    expect(routing.calls.length).toBe(calls);
    expect((await stopsOf(overridden)).map((s) => [s.cum_distance_m, s.distance_source])).toEqual([
      [0, 'ROUTING'],
      [201_000, 'ROUTING'],
    ]);
  });

  it('T-NET-04: a segment without a route falls back to the city pair from that stop on, raises the flag and emits one distance_fallback', async () => {
    // Nadra Bus Stand → Satna Bus Stand has no route in the fake's fixture.
    const id = await trip('BUS', [
      { place: 'Sarwate Bus Stand' },
      { place: 'Nadra Bus Stand' },
      { place: 'Satna Bus Stand' },
    ]);
    const { applied } = await publishDistance(id);
    expect(applied).toEqual({ distanceReview: true, fallbackSegments: [{ fromSeq: 1, toSeq: 2 }] });
    const leg1 = road('Sarwate Bus Stand', 'Nadra Bus Stand');
    expect((await stopsOf(id)).map((s) => [s.cum_distance_m, s.distance_source])).toEqual([
      [0, 'ROUTING'],
      [leg1, 'ROUTING'],
      [leg1 + 465_000, 'CITY_PAIR_FALLBACK'], // Bhopal – Satna city pair
    ]);
    expect(await tripRow(id)).toEqual({ status: 'DRAFT', distance_review: true });
    expect(await eventsOf('network.trip.distance_fallback', id)).toEqual([
      { tripId: id, fallbackSegments: [{ fromSeq: 1, toSeq: 2 }] },
    ]);
    expect(metricsNamed(workerMetrics, 'network.distance.fallback_total')).toContainEqual(
      expect.objectContaining({ mode: 'BUS' }),
    );
    // A recompute that falls back again does not emit a second event (the flag is already up, §7.3).
    await publishDistance(id);
    expect(await eventsOf('network.trip.distance_fallback', id)).toHaveLength(1);

    // Train with the provider unavailable (fixture 99999): every pair falls back.
    const unavailable = await trip('TRAIN', [{ place: 'INDB' }, { place: 'BPL' }], {
      train_number: '99999',
      travel_date: DATE,
    });
    await publishDistance(unavailable);
    expect((await stopsOf(unavailable)).map((s) => [s.cum_distance_m, s.distance_source])).toEqual([
      [0, 'CITY_PAIR_FALLBACK'],
      [195_000, 'CITY_PAIR_FALLBACK'],
    ]);
    expect(await eventsOf('network.trip.distance_fallback', unavailable)).toEqual([
      { tripId: unavailable, fallbackSegments: [{ fromSeq: 0, toSeq: 1 }] },
    ]);

    // Two stops in one city (OP-17): geodesic distance × 1.3, flagged.
    routing.setUnavailable(true);
    try {
      const sameCity = await trip('CAR', [
        { place: 'Rajwada (palace front)' },
        { place: 'Indore Junction main entrance' },
      ]);
      await publishDistance(sameCity);
      const [, stop] = await stopsOf(sameCity);
      const expected =
        greatCircleM(place('Rajwada (palace front)'), place('Indore Junction main entrance')) * 1.3;
      expect(stop?.distance_source).toBe('CITY_PAIR_FALLBACK');
      expect(Math.abs((stop?.cum_distance_m ?? 0) - expected)).toBeLessThan(expected * 0.01);
      expect((await tripRow(sameCity))?.distance_review).toBe(true);
    } finally {
      routing.setUnavailable(false);
    }
  });

  it('T-NET-05: neither a route nor a city pair → ROUTE_NOT_SUPPORTED, the trip unchanged; cache rows written before the rolled-back transaction stay', async () => {
    // Dewas has no city-pair row; Nadra Bus Stand → Dewas Junction has no route.
    routing.addNoRoute(place('Nadra Bus Stand'), place('DWX'));
    const id = await trip('BUS', [
      { place: 'Bhopal Junction main entrance (platform 1 side)' },
      { place: 'Nadra Bus Stand' },
      { place: 'DWX' },
    ]);
    const outcome = await distance.resolve(id);
    expect(outcome).toMatchObject({ kind: 'NOT_SUPPORTED', segments: [{ fromSeq: 1, toSeq: 2 }] });
    await expect(
      db.tx(async () => {
        await db.lockSet([{ table: 'rte_trip', keys: [id] }]);
        await distance.apply(id, outcome);
      }),
    ).rejects.toSatisfy((e) => e instanceof DomainError && e.code === 'ROUTE_NOT_SUPPORTED');
    expect(await tripRow(id)).toEqual({ status: 'DRAFT', distance_review: false });
    expect((await stopsOf(id)).every((s) => s.cum_distance_m === null)).toBe(true);
    // The first segment was routed and cached in its own transaction before the publish transaction.
    expect(
      await segmentRow('Bhopal Junction main entrance (platform 1 side)', 'Nadra Bus Stand', 'BUS'),
    ).toMatchObject({ source: 'ROUTING' });

    // Stops changed between resolve and apply → STATE_CONFLICT (publish again).
    const other = await trip('BUS', [{ place: 'Sarwate Bus Stand' }, { place: 'Nadra Bus Stand' }]);
    const stale = await distance.resolve(other);
    await owner.query('UPDATE app.rte_trip_stop SET place_id = $1 WHERE trip_id = $2 AND seq = 1', [
      place('ISBT Bhopal (Inter State Bus Terminal)').id,
      other,
    ]);
    await expect(
      db.tx(async () => {
        await db.lockSet([{ table: 'rte_trip', keys: [other] }]);
        await distance.apply(other, stale);
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });

  it('T-NET-11: a hanging provider → publish distance completes by fallback within the timeout; no provider call inside a transaction', async () => {
    routing.setHanging(true);
    train.setHanging(true);
    try {
      const bus = await trip('BUS', [
        { place: 'Gangwal Bus Stand' },
        { place: 'ISBT Bhopal (Inter State Bus Terminal)' },
        { place: 'Bhopal Junction main entrance (platform 1 side)' },
      ]);
      const calls = routing.calls.length;
      const started = performance.now();
      const { applied } = await publishDistance(bus);
      expect(performance.now() - started).toBeLessThan(3_000);
      // One timeout, then the provider is not asked again for this trip.
      expect(routing.calls.length - calls).toBe(1);
      expect(applied.distanceReview).toBe(true);
      expect((await stopsOf(bus)).map((s) => s.distance_source)).toEqual([
        'CITY_PAIR_FALLBACK',
        'CITY_PAIR_FALLBACK',
        'CITY_PAIR_FALLBACK',
      ]);

      const rail = await trip('TRAIN', [{ place: 'INDB' }, { place: 'BPL' }], {
        train_number: '12345',
        travel_date: DATE,
      });
      await publishDistance(rail);
      expect((await stopsOf(rail)).map((s) => s.cum_distance_m)).toEqual([0, 195_000]);
      expect(metricsNamed(workerMetrics, 'network.provider.calls')).toContainEqual(
        expect.objectContaining({
          provider: 'train-data',
          op: 'getSchedule',
          outcome: 'unavailable',
        }),
      );

      // The guard: resolve (provider calls) inside a transaction is a programming error.
      await expect(db.tx(() => distance.resolve(rail))).rejects.toThrow(
        ProviderCallInTransactionError,
      );
    } finally {
      routing.setHanging(false);
      train.setHanging(false);
    }
  });

  it('T-NET-07: network.train-status updates estimates, reports a delay once above the threshold, polls one call per (train, date) and only trips in the window', async () => {
    expect(
      worker.app
        .get(ScheduledJobRegistry)
        .all()
        .map((j) => [j.name, j.cron]),
    ).toContainEqual([TRAIN_STATUS_JOB, '*/10 * * * *']);
    const job = worker.app.get(TrainStatus);
    // 06:40 IST: both trips start within the 3-hour lead; nothing has departed yet.
    clock.set('2026-12-21T01:10:00Z');
    const published = (first: string, last: string) => ({
      status: 'PUBLISHED',
      train_number: '12345',
      travel_date: DATE,
      first_departure_at: first,
      last_arrival_at: last,
      published_at: '2026-12-20T00:00:00Z',
    });
    // Two trips on train 12345 today (one provider call), one on another date (outside the window), one DRAFT.
    const a = await trip(
      'TRAIN',
      [
        { place: 'DWX', arr: '2026-12-21T01:10:00Z', dep: '2026-12-21T01:12:00Z' },
        { place: 'BPL', arr: '2026-12-21T03:55:00Z', dep: '2026-12-21T04:05:00Z' },
        { place: 'STA', arr: '2026-12-21T11:30:00Z' },
      ],
      published('2026-12-21T01:12:00Z', '2026-12-21T11:30:00Z'),
    );
    const b = await trip(
      'TRAIN',
      [
        { place: 'BPL', arr: '2026-12-21T03:55:00Z', dep: '2026-12-21T04:05:00Z' },
        { place: 'STA', arr: '2026-12-21T11:30:00Z' },
      ],
      published('2026-12-21T04:05:00Z', '2026-12-21T11:30:00Z'),
    );
    const later = await trip(
      'TRAIN',
      [
        { place: 'DWX', arr: '2026-12-25T01:10:00Z', dep: '2026-12-25T01:12:00Z' },
        { place: 'BPL', arr: '2026-12-25T03:55:00Z' },
      ],
      { ...published('2026-12-25T01:12:00Z', '2026-12-25T03:55:00Z'), travel_date: '2026-12-25' },
    );
    const draft = await trip('TRAIN', [{ place: 'DWX' }, { place: 'BPL' }], {
      train_number: '12345',
      travel_date: DATE,
    });
    const statusCalls = () => train.calls.filter((c) => c.op === 'getRunningStatus');
    const before = statusCalls().length;

    // On time: estimates = schedule, no event.
    expect(await job.poll()).toMatchObject({ groups: 1, unavailable: 0, delaysReported: 0 });
    expect(statusCalls().slice(before)).toEqual([
      { op: 'getRunningStatus', trainNumber: '12345', date: DATE },
    ]);
    expect((await stopsOf(a))[1]?.est_arrival?.toISOString()).toBe('2026-12-21T03:55:00.000Z');
    expect(await eventsOf('network.trip.delay_reported', a)).toEqual([]);

    // 20 minutes late: estimates shift, one event per trip, with a running-status delay row.
    train.setDelay('12345', DATE, 20);
    expect(await job.poll()).toMatchObject({ groups: 1, delaysReported: 2 });
    const stopsA = await stopsOf(a);
    expect(stopsA[0]?.est_departure?.toISOString()).toBe('2026-12-21T01:32:00.000Z');
    expect(stopsA[1]?.est_arrival?.toISOString()).toBe('2026-12-21T04:15:00.000Z');
    expect(stopsA[2]?.est_arrival?.toISOString()).toBe('2026-12-21T11:50:00.000Z');
    const reported = {
      fromSeq: 0,
      delayMinutes: 20,
      reason: 'OUTSIDE_CONTROL',
      source: 'RUNNING_STATUS',
    };
    expect(await eventsOf('network.trip.delay_reported', a)).toEqual([{ tripId: a, ...reported }]);
    expect(await eventsOf('network.trip.delay_reported', b)).toEqual([{ tripId: b, ...reported }]);
    expect(
      (
        await owner.query(
          `SELECT from_seq, delay_minutes, reason, source, actor_type FROM app.rte_trip_delay
            WHERE trip_id = $1`,
          [a],
        )
      ).rows,
    ).toEqual([
      {
        from_seq: 0,
        delay_minutes: 20,
        reason: 'OUTSIDE_CONTROL',
        source: 'RUNNING_STATUS',
        actor_type: 'SYSTEM',
      },
    ]);
    // Scheduled times never change (arch §8.2).
    const sched = await owner.query<{ sched_arrival: Date }>(
      'SELECT sched_arrival FROM app.rte_trip_stop WHERE trip_id = $1 AND seq = 1',
      [a],
    );
    expect(sched.rows[0]?.sched_arrival.toISOString()).toBe('2026-12-21T03:55:00.000Z');

    // The same value again, then +10 (below the 15-minute threshold): no new event.
    await job.poll();
    train.setDelay('12345', DATE, 30);
    expect(await job.poll()).toMatchObject({ delaysReported: 0 });
    expect((await stopsOf(a))[1]?.est_arrival?.toISOString()).toBe('2026-12-21T04:25:00.000Z');
    expect(await eventsOf('network.trip.delay_reported', a)).toHaveLength(1);
    // +20 since the last report: a new event.
    train.setDelay('12345', DATE, 40);
    await job.poll();
    expect((await eventsOf('network.trip.delay_reported', a)).at(-1)).toMatchObject({
      delayMinutes: 40,
    });

    // Provider down: nothing changes, the next run retries.
    train.setUnavailable(true);
    try {
      expect(await job.poll()).toMatchObject({ groups: 1, unavailable: 1, tripsUpdated: 0 });
    } finally {
      train.setUnavailable(false);
    }
    // Trips outside the window and drafts are never polled or touched.
    expect(statusCalls().every((c) => c.date === DATE && c.trainNumber === '12345')).toBe(true);
    expect((await stopsOf(later)).every((s) => s.est_arrival === null)).toBe(true);
    expect((await stopsOf(draft)).every((s) => s.est_arrival === null)).toBe(true);
    expect(metricsNamed(workerMetrics, 'network.train_status.lag_seconds').length).toBeGreaterThan(
      0,
    );

    // After the last arrival + CFG-TRIP-OVERDUE-GRACE (2 h) the trips leave the window.
    clock.set('2026-12-21T13:31:00Z');
    expect(await job.poll()).toMatchObject({ groups: 0 });
  });
});

// Requests and offers through HTTP against a migrated database with the alpha config and price tables (Plan P4-03;
// marketplace spec §5, §13, §14; BOOK-001, BOOK-002 reject/decline, BOOK-008, PRICE-003; OP-2, OP-4, OP-5, OP-13,
// OP-16, OP-23): T-BKG-01 … T-BKG-11, and T-BKG-12 (P4-10). The routes run in the HTTP app (api_rw) with a fake `money` dues contract; the
// users who call a route sign in with a WhatsApp code (fake adapter). Trips, parcels and users are inserted as rows
// (owner) on a test clock, each test in its own new cities. Prices come from the parcel's match list, as the screen
// sends them (`expectedPricePaise`).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENTS } from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import { MoneyDues, MoneyLedger } from '../../src/modules/money/contracts/index.js';
import { DuesReads } from '../../src/modules/money/dues/application/dues-reads.js';
import { seedSenderDues } from '../support/money';
import { Db } from '../../src/platform/db/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Switches } from '../../src/platform/switches/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The `money` dues test double (marketplace spec §18.3): `throttled` travelers may not take cash parcels. With `real`
 * set it answers through the real reads (P5-07, T-DUE-02).
 */
class FakeMoneyDues {
  readonly owing = new Set<string>();
  readonly throttled = new Set<string>();
  real: DuesReads | null = null;
  readonly hasUnpaidSenderDues = (userId: string): Promise<boolean> =>
    this.real?.hasUnpaidSenderDues(userId) ?? Promise.resolve(this.owing.has(userId));
  readonly cashThrottled = (ids: readonly string[]): Promise<ReadonlySet<string>> =>
    this.real?.cashThrottled(ids) ??
    Promise.resolve(new Set(ids.filter((id) => this.throttled.has(id))));
}

interface StopSpec {
  city: string;
  /** Offsets from now (ms). */
  arr?: number;
  dep?: number;
  estArr?: number;
  estDep?: number;
  halt?: number | null;
  cum: number;
  place?: Record<string, unknown>;
}

interface TripSpec {
  traveler?: string;
  mode?: 'TRAIN' | 'BUS' | 'CAR';
  stops: StopSpec[];
  slots?: Partial<Record<'S' | 'M' | 'L', number>>;
  used?: Partial<Record<'S' | 'M' | 'L', number>>;
  weightCapG?: number;
  weightUsedG?: number;
  cash?: boolean;
  publishedAt?: number;
  status?: string;
  noCapacity?: boolean;
}

type Body = Record<string, unknown>;

describe('requests and offers (P4-03)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let category: string;
  const clock = new TestClock('2026-12-29T00:00:00Z');
  const dues = new FakeMoneyDues();
  const messaging = new FakeMessagingAdapter();
  const tokens = new Map<string, string>();
  const metrics: string[] = [];
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- rows ------------------------------------------------------------------------------------------------
  let nameSeq = 0;
  let phoneSeq = 0;
  /** Signs a new user in with an OTP (the session the routes need); returns the user id. */
  const signIn = async (): Promise<string> => {
    clock.advance(31_000); // OTP resend cool-down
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
        consent: { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current },
      })
      .expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const claims = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as {
      sub: string;
    };
    tokens.set(claims.sub, token);
    return claims.sub;
  };
  /**
   * A user with a profile (first name, initial) and a KYC record, VERIFIED by default; ACTIVE unless given. A signed-in
   * user can call the routes (sign in before creating time-relative rows: each sign-in moves the clock 31 s).
   */
  const user = async (
    options: { status?: string; kyc?: string; firstName?: string; signedIn?: boolean } = {},
  ): Promise<string> => {
    const id =
      options.signedIn === true
        ? await signIn()
        : await rows.user(owner, { status: options.status ?? 'ACTIVE' });
    await owner.query(
      `INSERT INTO app.usr_profile (user_id, updated_at, display_first_name, last_name_initial)
       VALUES ($1, $2, $3, 'V')
       ON CONFLICT (user_id) DO UPDATE SET display_first_name = $3, last_name_initial = 'V'`,
      [id, clock.now(), options.firstName ?? `Asha${String(++nameSeq)}`],
    );
    await owner.query(`DELETE FROM app.kyc_record WHERE user_id = $1`, [id]);
    await insertRow(owner, 'kyc_record', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: id,
      status: options.kyc ?? 'VERIFIED',
      verified_at: (options.kyc ?? 'VERIFIED') === 'VERIFIED' ? clock.now() : null,
    });
    return id;
  };
  /** Two new cities: every test matches in its own corridor. */
  const corridor = async (): Promise<[string, string]> => [
    await rows.city(owner),
    await rows.city(owner),
  ];
  const trip = async (
    spec: TripSpec,
  ): Promise<{ id: string; stops: string[]; traveler: string }> => {
    const traveler = spec.traveler ?? (await user());
    const mode = spec.mode ?? 'BUS';
    const first = spec.stops[0];
    const last = spec.stops.at(-1);
    if (first === undefined || last === undefined) throw new Error('trip needs stops');
    const firstDeparture = at(first.dep ?? first.arr ?? DAY);
    const id = await rows.trip(owner, traveler, {
      mode,
      status: spec.status ?? 'PUBLISHED',
      train_number: mode === 'TRAIN' ? '12345' : null,
      travel_date: firstDeparture.toISOString().slice(0, 10),
      first_departure_at: firstDeparture,
      last_arrival_at: at(last.arr ?? last.dep ?? DAY + 4 * HOUR),
      cash_enabled: spec.cash ?? false,
      published_at: at(spec.publishedAt ?? -HOUR),
    });
    const stops: string[] = [];
    for (const [seq, s] of spec.stops.entries()) {
      const place = await rows.place(owner, s.city, {
        type: mode === 'CAR' ? 'MEETING_POINT' : 'BUS_STAND',
        name: `Stand ${String(seq)} ${randomUUID().slice(0, 4)}`,
        is_public: true,
        ...s.place,
      });
      stops.push(
        await rows.stop(owner, id, place, {
          seq,
          sched_arrival: s.arr === undefined ? null : at(s.arr),
          sched_departure: s.dep === undefined ? null : at(s.dep),
          est_arrival: s.estArr === undefined ? null : at(s.estArr),
          est_departure: s.estDep === undefined ? null : at(s.estDep),
          halt_minutes: s.halt === undefined ? 10 : s.halt,
          cum_distance_m: s.cum,
          distance_source: seq === 0 ? 'SCHEDULE' : 'ROUTING',
        }),
      );
    }
    if (spec.noCapacity !== true) {
      await insertRow(owner, 'rte_trip_weight', {
        trip_id: id,
        weight_cap_g: spec.weightCapG ?? 15_000,
        weight_used_g: spec.weightUsedG ?? 0,
      });
      for (const size of ['S', 'M', 'L'] as const) {
        await insertRow(owner, 'rte_trip_capacity', {
          trip_id: id,
          size_class: size,
          slots_total: spec.slots?.[size] ?? (size === 'L' ? 0 : 2),
          slots_used: spec.used?.[size] ?? 0,
        });
      }
    }
    return { id, stops, traveler };
  };
  /** A BUS trip from `a` (departs +1 day) to `b` (arrives 4 h later, 190 km). */
  const simpleTrip = (a: string, b: string, over: Partial<TripSpec> = {}) =>
    trip({
      stops: [
        { city: a, dep: DAY, cum: 0 },
        { city: b, arr: DAY + 4 * HOUR, cum: 190_000 },
      ],
      ...over,
    });
  /** An OPEN parcel from `origin` to `destination`, window +12 h … +3 days, S, 1 kg, ₹1,000, ONLINE. */
  const parcel = (
    sender: string,
    origin: string,
    destination: string,
    over: Record<string, unknown> = {},
  ): Promise<string> =>
    rows.shipment(owner, sender, {
      ...publishedShipment(origin, destination, category),
      size_class: 'S',
      weight_g: 1000,
      declared_value_paise: 100_000,
      window_start: at(12 * HOUR),
      window_end: at(3 * DAY),
      published_at: at(-HOUR),
      expires_at: at(3 * DAY),
      ...over,
    });
  const cashOptIn = (travelerId: string) =>
    insertRow(owner, 'trv_traveler_profile', {
      user_id: travelerId,
      updated_at: clock.now(),
      cash_opt_in: true,
      cash_opt_in_at: clock.now(),
    });

  let codeSeq = 0;
  /**
   * A booking of `travelerId` on a parcel and DRAFT trip of their own corridor (for exposure, completed deliveries,
   * reliability marks and ratings), or on the given leg.
   */
  const booking = async (
    travelerId: string,
    over: Record<string, unknown> = {},
    leg?: {
      shipmentId: string;
      tripId: string;
      pickupStopId: string;
      deliveryStopId: string;
      senderId: string;
    },
  ): Promise<{ id: string; senderId: string }> => {
    let l = leg;
    if (l === undefined) {
      const [a, b] = await corridor();
      const senderId = await rows.user(owner);
      const shipmentId = await parcel(senderId, a, b, { status: 'LOCKED' });
      const tripId = await rows.trip(owner, travelerId);
      const pickupStopId = await rows.stop(owner, tripId, await rows.place(owner, a), { seq: 0 });
      const deliveryStopId = await rows.stop(owner, tripId, await rows.place(owner, b), { seq: 1 });
      l = { shipmentId, tripId, pickupStopId, deliveryStopId, senderId };
    }
    const quoteId = await insertRow(owner, 'prc_quote', {
      id: randomUUID(),
      created_at: clock.now(),
      shipment_id: l.shipmentId,
      trip_id: l.tripId,
      pickup_stop_id: l.pickupStopId,
      delivery_stop_id: l.deliveryStopId,
      distance_m: 190_000,
      distance_source: 'ROUTING',
      band_code: 'D100_250',
      price_paise: 14_900,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      payment_method: 'ONLINE',
      config_version: 'test',
      valid_until: at(HOUR),
    });
    const id = await insertRow(owner, 'bkg_booking', {
      id: randomUUID(),
      updated_at: clock.now(),
      short_code: `GP-${String(++codeSeq).padStart(5, '0')}`,
      shipment_id: l.shipmentId,
      trip_id: l.tripId,
      sender_id: l.senderId,
      traveler_id: travelerId,
      initiator: 'SENDER',
      pickup_stop_id: l.pickupStopId,
      delivery_stop_id: l.deliveryStopId,
      quote_id: quoteId,
      price_paise: 14_900,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      declared_value_paise: 100_000,
      config_snapshot: JSON.stringify({}),
      payment_method: 'ONLINE',
      status: 'REJECTED',
      ...over,
    });
    return { id, senderId: l.senderId };
  };
  // --- HTTP and switches -------------------------------------------------------------------------------------
  const get = (userId: string, path: string) =>
    request(server)
      .get(`/api/v1${path}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`);
  const matches = async (userId: string, shipmentId: string, qs = '') => {
    const res = await get(userId, `/shipments/${shipmentId}/matches${qs}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Body & { items: { resultKey: string; pricePaise: number }[] };
  };
  const setSwitch = async (key: string, state: 'ON' | 'PAUSED', scopeId?: string) => {
    if (scopeId === undefined) {
      await owner.query(
        `UPDATE app.plt_switch SET state = $2 WHERE key = $1 AND scope_id IS NULL`,
        [key, state],
      );
    } else {
      await owner.query(
        `INSERT INTO app.plt_switch (id, key, scope_id, state, changed_at) VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), key, scopeId, state, clock.now()],
      );
    }
    await app.get(Switches).reload();
  };
  const cityPair = async (a: string, b: string): Promise<string> =>
    insertRow(owner, 'rte_city_pair_distance', {
      id: randomUUID(),
      updated_at: clock.now(),
      city_a_id: a < b ? a : b,
      city_b_id: a < b ? b : a,
      distance_m: 190_000,
      updated_by: 'test',
    });

  // --- requests and offers ---------------------------------------------------------------------------------
  type Trip = { id: string; stops: string[]; traveler: string };
  type Res = { status: number; body: unknown };
  const post = (userId: string, path: string, body: Body = {}, key: string = randomUUID()) =>
    request(server)
      .post(`/api/v1${path}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`)
      .set('Idempotency-Key', key)
      .send(body);
  const first = (t: Trip): string => t.stops[0] ?? '';
  const last = (t: Trip): string => t.stops.at(-1) ?? '';
  /** The leg's price as the sender's match list shows it (the screen sends it as `expectedPricePaise`). */
  const priceOf = async (sender: string, shipmentId: string, t: Trip): Promise<number> => {
    const key = `${t.id}.${first(t)}.${last(t)}`;
    const item = (await matches(sender, shipmentId, `?resultKey=${key}`)).items[0];
    if (item === undefined) throw new Error(`no match ${key}`);
    return item.pricePaise;
  };
  const requestBody = async (
    sender: string,
    shipmentId: string,
    t: Trip,
    over: Body = {},
  ): Promise<Body> => ({
    shipmentId,
    tripId: t.id,
    pickupStopId: first(t),
    deliveryStopId: last(t),
    expectedPricePaise: 'expectedPricePaise' in over ? 0 : await priceOf(sender, shipmentId, t),
    ...over,
  });
  const requestLeg = async (sender: string, shipmentId: string, t: Trip, over: Body = {}) =>
    post(sender, '/bookings', await requestBody(sender, shipmentId, t, over));
  const offer = (t: Trip, shipmentId: string, userId = t.traveler) =>
    post(userId, `/trips/${t.id}/offers`, {
      shipmentId,
      pickupStopId: first(t),
      deliveryStopId: last(t),
    });
  const ok = (res: Res, status = 201): Body & { id: string; status: string } => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body as Body & { id: string; status: string };
  };
  const fails = (res: Res, status: number, body: Body): void => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(res.body).toMatchObject(body);
  };
  const bookingRow = async (id: string) =>
    (
      await owner.query<Record<string, unknown>>(
        `SELECT status, cancel_reason, short_halt_ack, quote_id::text, price_paise, commission_paise, gst_paise,
                earning_paise, request_expires_at, declared_value_paise, config_snapshot, payment_method, initiator
           FROM app.bkg_booking WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const bookingsOf = async (shipmentId: string) =>
    (
      await owner.query<{ id: string; status: string }>(
        `SELECT id::text, status FROM app.bkg_booking WHERE shipment_id = $1`,
        [shipmentId],
      )
    ).rows;
  const eventsOf = async (name: string, bookingId: string) =>
    (
      await owner.query<{ payload: Body }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2`,
        [name, bookingId],
      )
    ).rows.map((r) => r.payload);
  const signedTraveler = () => user({ signedIn: true });

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    category = (
      await owner.query<{ id: string }>(
        `SELECT id::text FROM app.shp_category WHERE code = 'BOOKS_STATIONERY'`,
      )
    ).rows[0]?.id as string;
    // `shipments.sync-price-config` projects the applied pricing config into the price tables (shipments OP-10).
    const worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
    });
    await worker.drain(['shipments']);
    await worker.close();
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: metrics,
      overrides: [{ provide: MoneyDues, useValue: dues }],
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  // --- BOOK-001 requests -----------------------------------------------------------------------------------

  it('T-BKG-01: three live requests → the 4th is MAX_REQUESTS_REACHED with max; an offer does not count (BOOK-001 AC 1)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const offerer = await signedTraveler();
    const p = await parcel(sender, a, b);
    const offered = await simpleTrip(a, b, { traveler: offerer });
    const trips = [];
    for (let i = 0; i < 4; i++) trips.push(await simpleTrip(a, b));
    expect(ok(await offer(offered, p)).status).toBe('OFFERED');
    for (const t of trips.slice(0, 3)) {
      expect(ok(await requestLeg(sender, p, t)).status).toBe('REQUESTED');
    }
    const fourth = trips[3];
    if (fourth === undefined) throw new Error('no trip');
    fails(await requestLeg(sender, p, fourth), 409, { code: 'MAX_REQUESTS_REACHED', max: 3 });
    expect((await bookingsOf(p)).length).toBe(4);
    // The match list counts the same way ("Requests used 3 of 3", "Offers (1)").
    expect(await matches(sender, p)).toMatchObject({
      requestsUsed: 3,
      requestsMax: 3,
      offersCount: 1,
    });
  });

  it('T-BKG-02: the same Idempotency-Key twice → one booking and the same response; the same key with another body → IDEMPOTENCY_KEY_REUSED (BR-16)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const t1 = await simpleTrip(a, b);
    const t2 = await simpleTrip(a, b);
    const key = randomUUID();
    const body = await requestBody(sender, p, t1);
    const one = ok(await post(sender, '/bookings', body, key));
    const two = ok(await post(sender, '/bookings', body, key));
    expect(two).toEqual(one);
    expect(await bookingsOf(p)).toEqual([{ id: one.id, status: 'REQUESTED' }]);
    fails(await post(sender, '/bookings', await requestBody(sender, p, t2), key), 409, {
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    expect((await bookingsOf(p)).length).toBe(1);
  });

  it('T-BKG-03: a short-halt leg without the acknowledgement → SHORT_HALT_NOT_ACKNOWLEDGED (400, shortHaltAck), nothing stored; with it → REQUESTED with short_halt_ack (PD-24)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const t = await trip({
      mode: 'TRAIN',
      stops: [
        { city: a, arr: DAY - 2 * MINUTE, dep: DAY, halt: 2, cum: 0 },
        { city: b, arr: DAY + 4 * HOUR, cum: 190_000 },
      ],
    });
    const res = await requestLeg(sender, p, t);
    fails(res, 400, {
      code: 'SHORT_HALT_NOT_ACKNOWLEDGED',
      errors: [{ path: 'shortHaltAck', code: 'required' }],
    });
    expect(await bookingsOf(p)).toEqual([]);
    expect(
      (await owner.query('SELECT 1 FROM app.prc_quote WHERE shipment_id = $1', [p])).rowCount,
    ).toBe(0);
    fails(await requestLeg(sender, p, t, { shortHaltAck: false }), 400, {
      code: 'SHORT_HALT_NOT_ACKNOWLEDGED',
    });
    const booked = ok(await requestLeg(sender, p, t, { shortHaltAck: true }));
    expect(booked).toMatchObject({
      status: 'REQUESTED',
      shortHaltAck: true,
      trip: { shortHalt: true },
    });
    expect(await bookingRow(booked.id)).toMatchObject({ short_halt_ack: true });
  });

  it('T-DUE-02 (request): unpaid sender dues of any amount, written off too, → DUES_BLOCKED through the real read; reversal decided → not blocked', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const t = await simpleTrip(a, b);
    const body = await requestBody(sender, p, t);
    const { duesItemId } = await seedSenderDues(app.get(Db), app.get(MoneyLedger), {
      senderId: sender,
      feePaise: 1,
    });
    dues.real = app.get(DuesReads);
    try {
      fails(await post(sender, '/bookings', body), 403, { code: 'DUES_BLOCKED' });
      await owner.query(`UPDATE app.ldg_dues_item SET written_off_at = $2 WHERE id = $1`, [
        duesItemId,
        clock.now(),
      ]);
      fails(await post(sender, '/bookings', body), 403, { code: 'DUES_BLOCKED' });
      await owner.query(`UPDATE app.ldg_dues_item SET reversal_decided_at = $2 WHERE id = $1`, [
        duesItemId,
        clock.now(),
      ]);
      expect(ok(await post(sender, '/bookings', body)).status).toBe('REQUESTED');
    } finally {
      dues.real = null;
    }
  });

  it('T-BKG-04: dues (fake true) + RESTRICTED + KYC pending → DUES_BLOCKED; same SUSPENDED → DUES_BLOCKED (OP-4); no dues: RESTRICTED → ACCOUNT_RESTRICTED with reasons, SUSPENDED → ACCOUNT_SUSPENDED, KYC → KYC_REQUIRED', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const t = await simpleTrip(a, b);
    const body = await requestBody(sender, p, t);
    const send = () => post(sender, '/bookings', body);
    await owner.query(
      `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
       VALUES ($1, $2, $3, 'RELIABILITY', $2, 'SYSTEM')`,
      [randomUUID(), clock.now(), sender],
    );
    await owner.query(
      `UPDATE app.idn_user SET status = 'RESTRICTED', status_reason = 'RELIABILITY' WHERE id = $1`,
      [sender],
    );
    await owner.query(
      `UPDATE app.kyc_record SET status = 'PENDING', verified_at = NULL WHERE user_id = $1`,
      [sender],
    );
    dues.owing.add(sender);
    try {
      fails(await send(), 403, { code: 'DUES_BLOCKED' });
      await owner.query(
        `UPDATE app.idn_user SET status = 'SUSPENDED', status_reason = 'RISK' WHERE id = $1`,
        [sender],
      );
      clock.advance(31_000); // the route guard's session cache sees SUSPENDED now; the route serves it (OP-4)
      fails(await send(), 403, { code: 'DUES_BLOCKED' });
    } finally {
      dues.owing.delete(sender);
    }
    fails(await send(), 403, { code: 'ACCOUNT_SUSPENDED' });
    await owner.query(
      `UPDATE app.idn_user SET status = 'RESTRICTED', status_reason = 'RELIABILITY' WHERE id = $1`,
      [sender],
    );
    clock.advance(31_000);
    fails(await send(), 403, { code: 'ACCOUNT_RESTRICTED', restrictionReasons: ['RELIABILITY'] });
    await owner.query(
      `UPDATE app.idn_user SET status = 'ACTIVE', status_reason = NULL WHERE id = $1`,
      [sender],
    );
    await owner.query(
      `UPDATE app.idn_restriction SET lifted_at = $2, lifted_by_actor_type = 'SYSTEM' WHERE user_id = $1`,
      [sender, clock.now()],
    );
    clock.advance(31_000);
    fails(await send(), 403, { code: 'KYC_REQUIRED', kycStatus: 'PENDING' });
    expect(await bookingsOf(p)).toEqual([]);
  });

  it('T-BKG-05: a second request on the same leg → STATE_CONFLICT with bookingId; own trip → NO_LONGER_MATCHES; a trip filled meanwhile → NO_LONGER_MATCHES; a changed price → NO_LONGER_MATCHES PRICE_CHANGED (OP-13)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const t = await simpleTrip(a, b);
    const body = await requestBody(sender, p, t);
    const booked = ok(await post(sender, '/bookings', body));
    fails(await post(sender, '/bookings', body), 409, {
      code: 'STATE_CONFLICT',
      currentStatus: 'REQUESTED',
      bookingId: booked.id,
    });
    const own = await simpleTrip(a, b, { traveler: sender });
    fails(await requestLeg(sender, p, own, { expectedPricePaise: 14_900 }), 409, {
      code: 'NO_LONGER_MATCHES',
      reason: 'RULE',
    });
    const filled = await simpleTrip(a, b);
    const filledBody = await requestBody(sender, p, filled);
    await owner.query(
      `UPDATE app.rte_trip_capacity SET slots_used = slots_total WHERE trip_id = $1 AND size_class = 'S'`,
      [filled.id],
    );
    fails(await post(sender, '/bookings', filledBody), 409, {
      code: 'NO_LONGER_MATCHES',
      reason: 'RULE',
    });
    const priced = await simpleTrip(a, b);
    const price = await priceOf(sender, p, priced);
    fails(await requestLeg(sender, p, priced, { expectedPricePaise: price + 100 }), 409, {
      code: 'NO_LONGER_MATCHES',
      reason: 'PRICE_CHANGED',
    });
    // Stops not on the trip, or in the wrong order, are a bad request.
    fails(
      await requestLeg(sender, p, priced, {
        pickupStopId: last(priced),
        deliveryStopId: first(priced),
      }),
      400,
      { code: 'VALIDATION_FAILED' },
    );
    // Another user's parcel is not found.
    const stranger = await user({ signedIn: true });
    fails(await post(stranger, '/bookings', body), 404, { code: 'NOT_FOUND' });
    expect(await bookingsOf(p)).toEqual([{ id: booked.id, status: 'REQUESTED' }]);
  });

  it('T-BKG-06: the booking copies the quote (quote_id, amounts), the declared value, the config snapshot and request_expires_at = min(now + TTL, departure − cutoff); event booking.requested; OP-16 online too soon → JOURNEY_TOO_SOON', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const later = await simpleTrip(a, b);
    const soon = await trip({
      stops: [
        { city: a, dep: 7 * HOUR, cum: 0 },
        { city: b, arr: 15 * HOUR, cum: 190_000 },
      ],
    });
    const tooSoon = await trip({
      cash: true,
      stops: [
        { city: a, dep: 2 * HOUR + 5 * MINUTE, cum: 0 },
        { city: b, arr: 13 * HOUR, cum: 190_000 },
      ],
    });
    const laterBooking = ok(await requestLeg(sender, p, later));
    const soonBooking = ok(await requestLeg(sender, p, soon));
    const row = await bookingRow(laterBooking.id);
    const quote = (
      await owner.query<Record<string, unknown>>(
        `SELECT id::text, price_paise, commission_paise, gst_paise, earning_paise, config_version
           FROM app.prc_quote WHERE id = $1`,
        [row?.['quote_id']],
      )
    ).rows[0];
    expect(quote).toBeDefined();
    expect(row).toMatchObject({
      status: 'REQUESTED',
      initiator: 'SENDER',
      payment_method: 'ONLINE',
      price_paise: quote?.['price_paise'],
      commission_paise: quote?.['commission_paise'],
      gst_paise: quote?.['gst_paise'],
      earning_paise: quote?.['earning_paise'],
      declared_value_paise: 100_000,
      config_snapshot: {
        commissionBp: 1500,
        gstBp: 1800,
        quoteConfigVersion: quote?.['config_version'],
        payWindowMinutes: 15,
        bookingCutoffHours: 2,
      },
    });
    expect((row?.['request_expires_at'] as Date).toISOString()).toBe(at(6 * HOUR).toISOString());
    expect(((await bookingRow(soonBooking.id))?.['request_expires_at'] as Date).toISOString()).toBe(
      at(5 * HOUR).toISOString(),
    );
    expect(laterBooking).toMatchObject({
      viewerRole: 'SENDER',
      pricePaise: quote?.['price_paise'],
      allowedActions: ['WITHDRAW'],
      timeline: [{ status: 'REQUESTED', cause: 'REQUESTED' }],
      parcel: { id: p, categoryName: expect.any(String) as unknown, declaredValuePaise: 100_000 },
    });
    expect(laterBooking).not.toHaveProperty('earningPaise');
    expect(laterBooking['shortCode']).toMatch(/^GP-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(await eventsOf('marketplace.booking.requested', laterBooking.id)).toEqual([
      {
        bookingId: laterBooking.id,
        shipmentId: p,
        tripId: later.id,
        senderId: sender,
        travelerId: later.traveler,
        initiator: 'SENDER',
        status: 'REQUESTED',
      },
    ]);
    // OP-16: an online parcel and a departure inside cutoff + pay window (the match list hides it).
    await cashOptIn(tooSoon.traveler);
    fails(await requestLeg(sender, p, tooSoon, { expectedPricePaise: 14_900 }), 409, {
      code: 'JOURNEY_TOO_SOON',
    });
  });

  // --- BOOK-008 offers -------------------------------------------------------------------------------------

  it('T-BKG-07: CFG-MAX-OPEN-OFFERS-PER-PARCEL offers → the next is OFFER_LIMIT_REACHED with max (BOOK-008 AC 1)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const travelers = [];
    for (let i = 0; i < 6; i++) travelers.push(await signedTraveler());
    const p = await parcel(sender, a, b);
    const trips = [];
    for (const traveler of travelers) trips.push(await simpleTrip(a, b, { traveler }));
    for (const t of trips.slice(0, 5)) expect(ok(await offer(t, p)).status).toBe('OFFERED');
    const sixth = trips[5];
    if (sixth === undefined) throw new Error('no trip');
    fails(await offer(sixth, p), 409, { code: 'OFFER_LIMIT_REACHED', max: 5 });
    // Offers do not use up requests (BOOK-001).
    expect(ok(await requestLeg(sender, p, sixth)).status).toBe('REQUESTED');
  });

  it('T-BKG-08: an offer over the custody cap → CUSTODY_CAP_REACHED; a cash parcel by a traveler not opted in → NO_LONGER_MATCHES; OFFERED with its quote and the CFG-OFFER-TTL expiry, event booking.offered; not own trip → NOT_FOUND', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const full = await signedTraveler();
    const plain = await signedTraveler();
    const p = await parcel(sender, a, b);
    const cash = await parcel(sender, a, b, { payment_method: 'CASH_PICKUP' });
    // ₹4,500 already in custody (AAP): ₹1,000 more is above the ₹5,000 tier of a new traveler.
    await booking(full, {
      status: 'ACCEPTED_AWAITING_PAYMENT',
      payment_due_at: at(HOUR),
      declared_value_paise: 450_000,
    });
    const fullTrip = await simpleTrip(a, b, { traveler: full });
    fails(await offer(fullTrip, p), 409, { code: 'CUSTODY_CAP_REACHED' });
    const t = await trip({
      traveler: plain,
      stops: [
        { city: a, dep: 7 * HOUR, cum: 0 },
        { city: b, arr: 15 * HOUR, cum: 190_000 },
      ],
    });
    fails(await offer(t, cash), 409, { code: 'NO_LONGER_MATCHES', reason: 'RULE' });
    fails(await offer(t, p, full), 404, { code: 'NOT_FOUND' });
    const offered = ok(await offer(t, p));
    expect(offered).toMatchObject({
      status: 'OFFERED',
      initiator: 'TRAVELER',
      viewerRole: 'TRAVELER',
      shortHaltAck: false,
      allowedActions: ['WITHDRAW'],
    });
    expect(offered).not.toHaveProperty('pricePaise');
    const row = await bookingRow(offered.id);
    expect(offered['earningPaise']).toBe(row?.['earning_paise']);
    // min(now + 6 h, departure (+7 h) − 2 h) = +5 h.
    expect((row?.['request_expires_at'] as Date).toISOString()).toBe(at(5 * HOUR).toISOString());
    expect(
      (await owner.query('SELECT 1 FROM app.prc_quote WHERE id = $1', [row?.['quote_id']]))
        .rowCount,
    ).toBe(1);
    expect(await eventsOf('marketplace.booking.offered', offered.id)).toMatchObject([
      { bookingId: offered.id, initiator: 'TRAVELER', status: 'OFFERED', travelerId: plain },
    ]);
  });

  // --- withdraw, reject, decline ---------------------------------------------------------------------------

  it('T-BKG-09: the traveler withdraws an offer → CANCELLED_BY_TRAVELER OFFER_WITHDRAWN, no reliability mark; the sender withdraws a request → CANCELLED_BY_SENDER; withdraw of AAP → CANCEL_NOT_ALLOWED', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const traveler = await signedTraveler();
    const p = await parcel(sender, a, b);
    const t = await simpleTrip(a, b, { traveler });
    const other = await simpleTrip(a, b);
    const offered = ok(await offer(t, p));
    const requested = ok(await requestLeg(sender, p, other));
    // Only the initiator withdraws.
    fails(await post(sender, `/bookings/${offered.id}/withdraw`), 403, { code: 'FORBIDDEN' });
    const withdrawn = ok(await post(traveler, `/bookings/${offered.id}/withdraw`), 200);
    expect(withdrawn).toMatchObject({
      status: 'CANCELLED_BY_TRAVELER',
      cancelReason: 'OFFER_WITHDRAWN',
      allowedActions: [],
      timeline: [
        { status: 'OFFERED', cause: 'OFFERED' },
        { status: 'CANCELLED_BY_TRAVELER', cause: 'CANCELLED:OFFER_WITHDRAWN' },
      ],
    });
    expect(
      (
        await owner.query('SELECT 1 FROM app.rep_reliability_mark WHERE traveler_id = $1', [
          traveler,
        ])
      ).rowCount,
    ).toBe(0);
    expect(await eventsOf('marketplace.booking.cancelled', offered.id)).toMatchObject([
      { status: 'CANCELLED_BY_TRAVELER', fromStatus: 'OFFERED', cancelReason: 'OFFER_WITHDRAWN' },
    ]);
    expect(ok(await post(sender, `/bookings/${requested.id}/withdraw`), 200)).toMatchObject({
      status: 'CANCELLED_BY_SENDER',
      cancelReason: 'SENDER_WITHDREW',
    });
    // A second withdraw → CANCEL_NOT_ALLOWED with the status.
    fails(await post(sender, `/bookings/${requested.id}/withdraw`), 409, {
      code: 'CANCEL_NOT_ALLOWED',
      currentStatus: 'CANCELLED_BY_SENDER',
    });
    const locked = await parcel(sender, a, b, { status: 'LOCKED' });
    const aap = await booking(
      other.traveler,
      { status: 'ACCEPTED_AWAITING_PAYMENT', payment_due_at: at(HOUR) },
      {
        shipmentId: locked,
        tripId: other.id,
        pickupStopId: first(other),
        deliveryStopId: last(other),
        senderId: sender,
      },
    );
    fails(await post(sender, `/bookings/${aap.id}/withdraw`), 409, {
      code: 'CANCEL_NOT_ALLOWED',
      currentStatus: 'ACCEPTED_AWAITING_PAYMENT',
    });
    // Not a party → NOT_FOUND.
    const stranger = await user({ signedIn: true });
    fails(await post(stranger, `/bookings/${aap.id}/withdraw`), 404, { code: 'NOT_FOUND' });
  });

  it('T-BKG-10: the traveler rejects a request and the sender declines an offer → REJECTED, event booking.rejected; the initiator rejecting → FORBIDDEN; past expiry → REQUEST_EXPIRED (BOOK-002)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const traveler = await signedTraveler();
    const offerer = await signedTraveler();
    const p = await parcel(sender, a, b);
    const t = await simpleTrip(a, b, { traveler });
    const o = await simpleTrip(a, b, { traveler: offerer });
    const requested = ok(await requestLeg(sender, p, t));
    const offered = ok(await offer(o, p));
    fails(await post(sender, `/bookings/${requested.id}/reject`), 403, { code: 'FORBIDDEN' });
    fails(await post(offerer, `/bookings/${offered.id}/reject`), 403, { code: 'FORBIDDEN' });
    const rejected = ok(await post(traveler, `/bookings/${requested.id}/reject`), 200);
    expect(rejected).toMatchObject({
      status: 'REJECTED',
      viewerRole: 'TRAVELER',
      allowedActions: [],
      timeline: [
        { status: 'REQUESTED', cause: 'REQUESTED' },
        { status: 'REJECTED', cause: 'REJECTED' },
      ],
    });
    expect(await eventsOf('marketplace.booking.rejected', requested.id)).toEqual([
      {
        bookingId: requested.id,
        shipmentId: p,
        tripId: t.id,
        senderId: sender,
        travelerId: traveler,
        initiator: 'SENDER',
        status: 'REJECTED',
      },
    ]);
    fails(await post(traveler, `/bookings/${requested.id}/reject`), 409, {
      code: 'STATE_CONFLICT',
      currentStatus: 'REJECTED',
    });
    // An offer past its expiry: before the sweeper runs, a decline is REQUEST_EXPIRED.
    const fresh = await simpleTrip(a, b, {
      traveler: offerer,
      stops: [
        { city: a, dep: DAY + 6 * HOUR, cum: 0 },
        { city: b, arr: DAY + 10 * HOUR, cum: 190_000 },
      ],
    });
    const late = ok(await offer(fresh, p));
    expect(ok(await post(sender, `/bookings/${offered.id}/reject`), 200)).toMatchObject({
      status: 'REJECTED',
      timeline: [{ cause: 'OFFERED' }, { cause: 'DECLINED' }],
    });
    // The sweeper has not run: move the expiry into the past (a 6 h clock jump would expire the sessions).
    await owner.query(`UPDATE app.bkg_booking SET request_expires_at = $2 WHERE id = $1`, [
      late.id,
      at(-MINUTE),
    ]);
    fails(await post(sender, `/bookings/${late.id}/reject`), 409, { code: 'REQUEST_EXPIRED' });
    expect((await bookingRow(late.id))?.['status']).toBe('OFFERED');
  });

  // --- switches --------------------------------------------------------------------------------------------

  it('T-BKG-11: NEW-BOOKINGS, the trip mode, the parcel PAY method or the CITY-PAIR paused → SERVICE_PAUSED with switchKey on request and offer; existing REQUESTED bookings are unaffected (BR-44)', async () => {
    const [a, b] = await corridor();
    const pair = await cityPair(a, b);
    const sender = await user({ signedIn: true });
    const traveler = await signedTraveler();
    const p = await parcel(sender, a, b);
    const existingTrip = await simpleTrip(a, b);
    const t = await simpleTrip(a, b, { traveler });
    const existing = ok(await requestLeg(sender, p, existingTrip));
    const body = await requestBody(sender, p, t);
    const both = async (switchKey: string) => {
      fails(await post(sender, '/bookings', body), 409, { code: 'SERVICE_PAUSED', switchKey });
      fails(await offer(t, p), 409, { code: 'SERVICE_PAUSED', switchKey });
    };
    for (const key of ['SWITCH-NEW-BOOKINGS', 'SWITCH-MODE-BUS', 'SWITCH-PAY-ONLINE']) {
      await setSwitch(key, 'PAUSED');
      try {
        await both(key);
      } finally {
        await setSwitch(key, 'ON');
      }
    }
    await setSwitch('SWITCH-CITY-PAIR', 'PAUSED', pair);
    try {
      await both('SWITCH-CITY-PAIR');
      // Existing bookings continue: the request is still REQUESTED and its parties may still answer it.
      expect((await bookingRow(existing.id))?.['status']).toBe('REQUESTED');
      expect(ok(await post(sender, `/bookings/${existing.id}/withdraw`), 200).status).toBe(
        'CANCELLED_BY_SENDER',
      );
    } finally {
      await owner.query(`DELETE FROM app.plt_switch WHERE scope_id = $1`, [pair]);
      await app.get(Switches).reload();
    }
    expect(ok(await post(sender, '/bookings', body)).status).toBe('REQUESTED');
  });

  it('T-BKG-12: a RESTRICTED traveler’s offer → ACCOUNT_RESTRICTED with the open reasons; SUSPENDED → ACCOUNT_SUSPENDED; nothing stored (P4-10)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const traveler = await signedTraveler();
    const p = await parcel(sender, a, b);
    const t = await simpleTrip(a, b, { traveler });
    await owner.query(
      `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
       VALUES ($1, $2, $3, 'RELIABILITY', $2, 'SYSTEM'), ($4, $2, $3, 'DUES', $2, 'SYSTEM')`,
      [randomUUID(), clock.now(), traveler, randomUUID()],
    );
    await owner.query(
      `UPDATE app.idn_user SET status = 'RESTRICTED', status_reason = 'RELIABILITY' WHERE id = $1`,
      [traveler],
    );
    clock.advance(31_000); // the route guard's session cache sees the new status
    const restricted = await offer(t, p);
    fails(restricted, 403, { code: 'ACCOUNT_RESTRICTED' });
    expect(
      [...(restricted.body as { restrictionReasons: string[] }).restrictionReasons].sort(),
    ).toEqual(['DUES', 'RELIABILITY']);
    await owner.query(
      `UPDATE app.idn_user SET status = 'SUSPENDED', status_reason = 'RISK' WHERE id = $1`,
      [traveler],
    );
    clock.advance(31_000);
    fails(await offer(t, p), 403, { code: 'ACCOUNT_SUSPENDED' });
    expect(await bookingsOf(p)).toEqual([]);
  });

  // --- reads (P4-09) -----------------------------------------------------------------------------------------

  it('P4-09 booking reads (§13.1, §13.2; no spec test id): GET /bookings/{id} gives each party its view (viewerRole, price or earning, counterpart public identity, timeline, allowedActions); a stranger → NOT_FOUND; GET /bookings filters by role, statuses, parcel and trip with a cursor; no phone or full name in either body', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true, firstName: 'Meera' });
    const traveler = await signedTraveler();
    const stranger = await signedTraveler();
    const p1 = await parcel(sender, a, b);
    const p2 = await parcel(sender, a, b);
    const t = await simpleTrip(a, b, { traveler });
    const requested = ok(await requestLeg(sender, p1, t));
    clock.advance(1000);
    const offered = ok(await offer(t, p2));

    const senderView = (await get(sender, `/bookings/${requested.id}`).expect(200)).body as Body;
    expect(senderView).toMatchObject({
      id: requested.id,
      status: 'REQUESTED',
      viewerRole: 'SENDER',
      initiator: 'SENDER',
      opsAttention: null,
      allowedActions: ['WITHDRAW'],
      parcel: { id: p1 },
      trip: { id: t.id, pickupStop: { stopId: first(t) }, deliveryStop: { stopId: last(t) } },
      timeline: [{ status: 'REQUESTED' }],
    });
    expect(senderView['pricePaise']).toEqual(expect.any(Number));
    expect(senderView).not.toHaveProperty('earningPaise');
    const travelerView = (await get(traveler, `/bookings/${requested.id}`).expect(200))
      .body as Body;
    expect(travelerView).toMatchObject({
      viewerRole: 'TRAVELER',
      allowedActions: ['ACCEPT', 'REJECT'],
      counterpart: { firstName: 'Meera', lastNameInitial: 'V', kycVerified: true },
    });
    expect(travelerView['earningPaise']).toEqual(expect.any(Number));
    expect(travelerView).not.toHaveProperty('pricePaise');
    await get(stranger, `/bookings/${requested.id}`).expect(404);
    await get(sender, '/bookings/not-a-uuid').expect(404);
    const text = JSON.stringify(senderView) + JSON.stringify(travelerView);
    expect(text).not.toMatch(/\+91\d{10}/);
    expect(text).not.toMatch(/pnr|seat|coach|recipient/i);

    const ids = async (userId: string, qs = '') => {
      const res = await get(userId, `/bookings${qs}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const list = res.body as {
        items: { id: string; viewerRole: string }[];
        nextCursor: string | null;
      };
      return { ids: list.items.map((i) => i.id), nextCursor: list.nextCursor };
    };
    expect((await ids(sender)).ids).toEqual([offered.id, requested.id]); // newest first
    expect((await ids(sender, '?role=TRAVELER')).ids).toEqual([]);
    expect((await ids(traveler, '?role=TRAVELER')).ids).toEqual([offered.id, requested.id]);
    expect((await ids(sender, `?shipmentId=${p2}&status=OFFERED`)).ids).toEqual([offered.id]);
    expect((await ids(sender, '?status=REQUESTED,OFFERED')).ids).toHaveLength(2);
    expect((await ids(sender, '?status=CONFIRMED')).ids).toEqual([]);
    expect((await ids(traveler, `?tripId=${t.id}`)).ids).toHaveLength(2);
    expect((await ids(stranger)).ids).toEqual([]);
    const page1 = await ids(sender, '?limit=1');
    expect(page1.ids).toEqual([offered.id]);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await ids(sender, `?limit=1&cursor=${page1.nextCursor ?? ''}`);
    expect(page2).toEqual({ ids: [requested.id], nextCursor: null });
    fails(await get(sender, '/bookings?status=NOPE'), 400, { code: 'VALIDATION_FAILED' });
    fails(await get(sender, '/bookings?cursor=bad'), 400, { code: 'VALIDATION_FAILED' });
  });
});

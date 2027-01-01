// The accept transaction through HTTP against a migrated database with the alpha config and price tables (Plan P4-04;
// marketplace spec §6, §18.3, §20; BOOK-002, BOOK-008 4, PRICE-003; arch §7.3, §7.7; OP-4, OP-10, OP-11, OP-24):
// T-ACC-01 … T-ACC-11; and the cancel while awaiting payment (P4-08, spec §7; BOOK-005, BOOK-006, PD-17, OP-14):
// T-BKG-13 (sender), T-REL-01 (traveler, reliability mark). The route runs in the HTTP app (api_rw) with a fake `money` dues contract and a spy on the
// real `custody` contract (P6-02) under a spy. Bookings are created through the request and offer routes (P4-03) by signed-in users; trips,
// parcels and users are inserted as rows (owner) on a test clock, each test in its own new cities. The fixtures are
// those of bookings.test.ts.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, type MockInstance, vi } from 'vitest';
import { LEGAL_DOCUMENTS } from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import {
  CustodyDeliveries,
  type DeliveryRequest,
} from '../../src/modules/custody/contracts/index.js';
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

describe('accept (P4-04)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let category: string;
  const clock = new TestClock('2026-12-29T00:00:00Z');
  const dues = new FakeMoneyDues();
  /** Spy on the real custody contract (custody spec §4.1; P6-02), set once the app is up. */
  let createDelivery: MockInstance<(booking: DeliveryRequest) => Promise<{ deliveryId: string }>>;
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
    createDelivery = vi.spyOn(app.get(CustodyDeliveries, { strict: false }), 'createDelivery');
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  // --- accept helpers ----------------------------------------------------------------------------------------
  const accept = (userId: string, bookingId: string, body: Body = {}) =>
    post(userId, `/bookings/${bookingId}/accept`, body);
  /** A signed-in traveler with a Travel Partner profile (the row the accept locks, rank 2); cash opt-in on request. */
  const partner = async (cash = false): Promise<string> => {
    const id = await signedTraveler();
    await insertRow(owner, 'trv_traveler_profile', {
      user_id: id,
      updated_at: clock.now(),
      cash_opt_in: cash,
      cash_opt_in_at: cash ? clock.now() : null,
    });
    return id;
  };
  const acceptedRow = async (id: string) =>
    (
      await owner.query<Record<string, unknown>>(
        `SELECT status, cancel_reason, accepted_at, payment_due_at, confirmed_at, delivery_id::text, short_halt_ack,
                quote_id::text, price_paise, commission_paise, gst_paise, earning_paise
           FROM app.bkg_booking WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const shipmentStatus = async (id: string) =>
    (
      await owner.query<{ status: string }>(`SELECT status FROM app.shp_shipment WHERE id = $1`, [
        id,
      ])
    ).rows[0]?.status;
  const slotsUsed = async (tripId: string, size = 'S') =>
    (
      await owner.query<{ slots_used: number }>(
        `SELECT slots_used FROM app.rte_trip_capacity WHERE trip_id = $1 AND size_class = $2`,
        [tripId, size],
      )
    ).rows[0]?.slots_used;
  /** A sender's REQUESTED booking on `t` (ok or fail). */
  const requested = async (sender: string, shipmentId: string, t: Trip, over: Body = {}) =>
    ok(await requestLeg(sender, shipmentId, t, over));
  const setStatus = async (userId: string, status: string, reason: string | null = 'RISK') => {
    await owner.query(`UPDATE app.idn_user SET status = $2, status_reason = $3 WHERE id = $1`, [
      userId,
      status,
      status === 'ACTIVE' ? null : reason,
    ]);
    clock.advance(31_000); // the route guard's session cache sees the new status
  };
  /** Pauses (or resumes) a switch row directly, without reloading the kernel cache (still warm with ON). */
  const rawSwitch = async (key: string, state: 'ON' | 'PAUSED', scopeId?: string) => {
    if (scopeId === undefined) {
      await owner.query(
        `UPDATE app.plt_switch SET state = $2 WHERE key = $1 AND scope_id IS NULL`,
        [key, state],
      );
    } else {
      const updated = await owner.query(
        `UPDATE app.plt_switch SET state = $3 WHERE key = $1 AND scope_id = $2`,
        [key, scopeId, state],
      );
      if (updated.rowCount === 0) {
        await owner.query(
          `INSERT INTO app.plt_switch (id, key, scope_id, state, changed_at) VALUES ($1, $2, $3, $4, $5)`,
          [randomUUID(), key, scopeId, state, clock.now()],
        );
      }
    }
  };

  // --- BOOK-002 AC 1: one winner ---------------------------------------------------------------------------

  it('T-ACC-01: two requests and an offer for one parcel accepted in parallel → exactly one AAP, the others CANCELLED_BY_SYSTEM ANOTHER_ACCEPTED, the losers ALREADY_BOOKED; parcel LOCKED (P4 exit)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const t1 = await simpleTrip(a, b, { traveler: await partner() });
    const t2 = await simpleTrip(a, b, { traveler: await partner() });
    const t3 = await simpleTrip(a, b, { traveler: await partner() });
    const r1 = await requested(sender, p, t1);
    const r2 = await requested(sender, p, t2);
    const o3 = ok(await offer(t3, p));
    const results = await Promise.all([
      accept(t1.traveler, r1.id),
      accept(t2.traveler, r2.id),
      accept(sender, o3.id),
    ]);
    const winners = results.filter((r) => r.status === 200);
    const losers = results.filter((r) => r.status !== 200);
    expect(winners.length, JSON.stringify(results.map((r) => r.body as unknown))).toBe(1);
    for (const loser of losers) fails(loser, 409, { code: 'ALREADY_BOOKED' });
    const winner = winners[0]?.body as { id: string; status: string };
    expect(winner.status).toBe('ACCEPTED_AWAITING_PAYMENT');
    const all = await bookingsOf(p);
    expect(all.filter((x) => x.status === 'ACCEPTED_AWAITING_PAYMENT').map((x) => x.id)).toEqual([
      winner.id,
    ]);
    for (const other of all.filter((x) => x.id !== winner.id)) {
      expect(await acceptedRow(other.id)).toMatchObject({
        status: 'CANCELLED_BY_SYSTEM',
        cancel_reason: 'ANOTHER_ACCEPTED',
      });
      expect(await eventsOf('marketplace.booking.cancelled', other.id)).toMatchObject([
        { cancelReason: 'ANOTHER_ACCEPTED', fromStatus: expect.any(String) as string },
      ]);
    }
    expect(await shipmentStatus(p)).toBe('LOCKED');
    // Capacity was reserved once, on the winner's trip only.
    let used = 0;
    for (const t of [t1, t2, t3]) used += (await slotsUsed(t.id)) ?? 0;
    expect(used).toBe(1);
  });

  // --- BOOK-002 AC 2, AC 3: time guard ---------------------------------------------------------------------

  it('T-ACC-02: online with departure < pay window + cutoff (earlier estimate) → JOURNEY_TOO_SOON, nothing changed; cash between cutoff and cutoff + pay window → CONFIRMED (BR-26, PD-01)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b, { window_start: at(HOUR) });
    const t = await trip({
      traveler: await partner(),
      stops: [
        { city: a, dep: 3 * HOUR, cum: 0 },
        { city: b, arr: 7 * HOUR, cum: 190_000 },
      ],
    });
    const r = await requested(sender, p, t);
    // The latest estimate moves departure 50 minutes earlier: 2 h 10 min < 2 h cutoff + 15 min pay window.
    await owner.query(`UPDATE app.rte_trip_stop SET est_departure = $2 WHERE id = $1`, [
      first(t),
      at(2 * HOUR + 10 * MINUTE),
    ]);
    fails(await accept(t.traveler, r.id), 409, { code: 'JOURNEY_TOO_SOON' });
    expect(await acceptedRow(r.id)).toMatchObject({ status: 'REQUESTED', accepted_at: null });
    expect(await shipmentStatus(p)).toBe('OPEN');
    expect(await slotsUsed(t.id)).toBe(0);

    const [c, d] = await corridor();
    const cashSender = await user({ signedIn: true });
    const cp = await parcel(cashSender, c, d, {
      window_start: at(HOUR),
      payment_method: 'CASH_PICKUP',
    });
    const ct = await trip({
      traveler: await partner(true),
      cash: true,
      stops: [
        { city: c, dep: 2 * HOUR + 10 * MINUTE, cum: 0 },
        { city: d, arr: 6 * HOUR, cum: 190_000 },
      ],
    });
    const cr = await requested(cashSender, cp, ct);
    expect(ok(await accept(ct.traveler, cr.id), 200).status).toBe('CONFIRMED');
  });

  // --- BOOK-002 AC 4: capacity -----------------------------------------------------------------------------

  it('T-ACC-03: one S slot, two parcels requested on it, both accepted concurrently → one wins, the other CAPACITY_UNAVAILABLE (BR-07)', async () => {
    const [a, b] = await corridor();
    const t = await simpleTrip(a, b, { traveler: await partner(), slots: { S: 1 } });
    const s1 = await user({ signedIn: true });
    const s2 = await user({ signedIn: true });
    const p1 = await parcel(s1, a, b);
    const p2 = await parcel(s2, a, b);
    const r1 = await requested(s1, p1, t);
    const r2 = await requested(s2, p2, t);
    const results = await Promise.all([accept(t.traveler, r1.id), accept(t.traveler, r2.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409);
    if (loser === undefined) throw new Error('no loser');
    fails(loser, 409, { code: 'CAPACITY_UNAVAILABLE' });
    expect(await slotsUsed(t.id)).toBe(1);
    const statuses = [(await acceptedRow(r1.id))?.status, (await acceptedRow(r2.id))?.status];
    expect(statuses.sort()).toEqual(['ACCEPTED_AWAITING_PAYMENT', 'REQUESTED']);
  });

  // --- BOOK-002 AC 5: custody cap --------------------------------------------------------------------------

  it('T-ACC-04: a new traveler whose AAP bookings use the cap accepts another → CUSTODY_CAP_REACHED; two concurrent accepts by one traveler never exceed the cap (PD-25)', async () => {
    const [a, b] = await corridor();
    const traveler = await partner();
    const t = await simpleTrip(a, b, { traveler });
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const r = await requested(sender, p, t);
    // After the request, an AAP booking takes ₹4,500 of the ₹5,000 tier; this parcel declares ₹1,000.
    await booking(traveler, {
      status: 'ACCEPTED_AWAITING_PAYMENT',
      payment_due_at: at(HOUR),
      declared_value_paise: 450_000,
    });
    fails(await accept(traveler, r.id), 409, { code: 'CUSTODY_CAP_REACHED' });
    expect(await acceptedRow(r.id)).toMatchObject({ status: 'REQUESTED' });

    const [c, d] = await corridor();
    const busy = await partner();
    const bt = await simpleTrip(c, d, { traveler: busy });
    const s1 = await user({ signedIn: true });
    const s2 = await user({ signedIn: true });
    const p1 = await parcel(s1, c, d, { declared_value_paise: 300_000 });
    const p2 = await parcel(s2, c, d, { declared_value_paise: 300_000 });
    const r1 = await requested(s1, p1, bt);
    const r2 = await requested(s2, p2, bt);
    const results = await Promise.all([accept(busy, r1.id), accept(busy, r2.id)]);
    expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
    const loser = results.find((x) => x.status === 409);
    if (loser === undefined) throw new Error('no loser');
    fails(loser, 409, { code: 'CUSTODY_CAP_REACHED' });
    const exposure = (
      await owner.query<{ exposure_paise: string }>(
        `SELECT exposure_paise::text FROM app.bkg_v_traveler_exposure WHERE traveler_id = $1`,
        [busy],
      )
    ).rows[0]?.exposure_paise;
    expect(Number(exposure)).toBe(300_000);
  });

  // --- BOOK-002 re-checks; BOOK-008 AC 2 ---------------------------------------------------------------------

  it('T-DUE-02 (accept): the sender’s unpaid dues (written off too) → the traveler’s accept is DUES_BLOCKED through the real read; reversal decided → accepted', async () => {
    const [a, b] = await corridor();
    const traveler = await partner();
    const t = await simpleTrip(a, b, { traveler });
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const r = await requested(sender, p, t);
    const { duesItemId } = await seedSenderDues(app.get(Db), app.get(MoneyLedger), {
      senderId: sender,
      feePaise: 500,
    });
    await owner.query(`UPDATE app.ldg_dues_item SET written_off_at = $2 WHERE id = $1`, [
      duesItemId,
      clock.now(),
    ]);
    dues.real = app.get(DuesReads);
    try {
      fails(await accept(traveler, r.id), 403, { code: 'DUES_BLOCKED' });
      expect(await acceptedRow(r.id)).toMatchObject({ status: 'REQUESTED' });
      await owner.query(`UPDATE app.ldg_dues_item SET reversal_decided_at = $2 WHERE id = $1`, [
        duesItemId,
        clock.now(),
      ]);
      ok(await accept(traveler, r.id), 200);
    } finally {
      dues.real = null;
    }
  });

  it('T-ACC-05: sender KYC REVERIFY_REQUIRED → the traveler’s accept is KYC_REQUIRED party OTHER; sender dues → DUES_BLOCKED first; RESTRICTED actor → ACCOUNT_RESTRICTED; traveler SUSPENDED after the request → ACCOUNT_SUSPENDED (OP-4, OP-24)', async () => {
    const [a, b] = await corridor();
    const traveler = await partner();
    const t = await simpleTrip(a, b, { traveler });
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const r = await requested(sender, p, t);
    const send = () => accept(traveler, r.id);

    await owner.query(`UPDATE app.kyc_record SET status = 'REVERIFY_REQUIRED' WHERE user_id = $1`, [
      sender,
    ]);
    fails(await send(), 403, {
      code: 'KYC_REQUIRED',
      kycStatus: 'REVERIFY_REQUIRED',
      party: 'OTHER',
    });
    // Dues come before every account and KYC check, for a traveler actor too (OP-24).
    await owner.query(
      `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
       VALUES ($1, $2, $3, 'RELIABILITY', $2, 'SYSTEM')`,
      [randomUUID(), clock.now(), traveler],
    );
    await setStatus(traveler, 'RESTRICTED', 'RELIABILITY');
    dues.owing.add(sender);
    try {
      fails(await send(), 403, { code: 'DUES_BLOCKED' });
    } finally {
      dues.owing.delete(sender);
    }
    fails(await send(), 403, { code: 'ACCOUNT_RESTRICTED', restrictionReasons: ['RELIABILITY'] });
    await setStatus(traveler, 'SUSPENDED');
    fails(await send(), 403, { code: 'ACCOUNT_SUSPENDED' });
    // The traveler's own KYC is checked before the sender's (party SELF).
    await setStatus(traveler, 'ACTIVE');
    await owner.query(`UPDATE app.kyc_record SET status = 'PENDING' WHERE user_id = $1`, [
      traveler,
    ]);
    fails(await send(), 403, { code: 'KYC_REQUIRED', kycStatus: 'PENDING', party: 'SELF' });
    expect(await acceptedRow(r.id)).toMatchObject({ status: 'REQUESTED' });
    expect(await shipmentStatus(p)).toBe('OPEN');
  });

  it('T-ACC-06: the sender accepts an offer after the traveler was suspended → ACCOUNT_SUSPENDED, nothing changes (BOOK-008 AC 2)', async () => {
    const [a, b] = await corridor();
    const traveler = await partner();
    const t = await simpleTrip(a, b, { traveler });
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const o = ok(await offer(t, p));
    await setStatus(traveler, 'SUSPENDED');
    fails(await accept(sender, o.id), 403, { code: 'ACCOUNT_SUSPENDED' });
    expect(await acceptedRow(o.id)).toMatchObject({ status: 'OFFERED', accepted_at: null });
    expect(await shipmentStatus(p)).toBe('OPEN');
    expect(await slotsUsed(t.id)).toBe(0);
    expect(await eventsOf('marketplace.booking.accepted', o.id)).toEqual([]);
  });

  it('T-ACC-07: a live request and an offer; the sender accepts the offer → the request is CANCELLED_BY_SYSTEM ANOTHER_ACCEPTED (BOOK-008 AC 3)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const t1 = await simpleTrip(a, b, { traveler: await partner() });
    const t2 = await simpleTrip(a, b, { traveler: await partner() });
    const r = await requested(sender, p, t1);
    const o = ok(await offer(t2, p));
    const res = ok(await accept(sender, o.id), 200);
    expect(res).toMatchObject({ status: 'ACCEPTED_AWAITING_PAYMENT', viewerRole: 'SENDER' });
    expect(await acceptedRow(r.id)).toMatchObject({
      status: 'CANCELLED_BY_SYSTEM',
      cancel_reason: 'ANOTHER_ACCEPTED',
    });
    expect(await eventsOf('marketplace.booking.cancelled', r.id)).toEqual([
      {
        bookingId: r.id,
        shipmentId: p,
        tripId: t1.id,
        senderId: sender,
        travelerId: t1.traveler,
        initiator: 'SENDER',
        status: 'CANCELLED_BY_SYSTEM',
        fromStatus: 'REQUESTED',
        cancelReason: 'ANOTHER_ACCEPTED',
      },
    ]);
    // The cancelled request can no longer be accepted: the parcel is booked.
    fails(await accept(t1.traveler, r.id), 409, { code: 'ALREADY_BOOKED' });
  });

  it('T-ACC-08: a delay moves arrival out of the window → NO_LONGER_MATCHES; past request_expires_at before the sweep → REQUEST_EXPIRED; an offer with a short-halt leg accepted without the ack → SHORT_HALT_NOT_ACKNOWLEDGED (PD-24)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const t = await simpleTrip(a, b, { traveler: await partner() });
    const r = await requested(sender, p, t);
    await owner.query(`UPDATE app.rte_trip_stop SET est_arrival = $2 WHERE id = $1`, [
      last(t),
      at(4 * DAY),
    ]);
    fails(await accept(t.traveler, r.id), 409, { code: 'NO_LONGER_MATCHES', reason: 'RULE' });
    await owner.query(`UPDATE app.rte_trip_stop SET est_arrival = NULL WHERE id = $1`, [last(t)]);
    await owner.query(`UPDATE app.bkg_booking SET request_expires_at = $2 WHERE id = $1`, [
      r.id,
      at(-MINUTE),
    ]);
    fails(await accept(t.traveler, r.id), 409, { code: 'REQUEST_EXPIRED' });
    expect(await acceptedRow(r.id)).toMatchObject({ status: 'REQUESTED' });

    const [c, d] = await corridor();
    const s2 = await user({ signedIn: true });
    const p2 = await parcel(s2, c, d);
    const train = await trip({
      traveler: await partner(),
      mode: 'TRAIN',
      stops: [
        { city: c, arr: DAY - 2 * MINUTE, dep: DAY, halt: 2, cum: 0 },
        { city: d, arr: DAY + 4 * HOUR, cum: 190_000 },
      ],
    });
    const o = ok(await offer(train, p2));
    fails(await accept(s2, o.id), 400, {
      code: 'SHORT_HALT_NOT_ACKNOWLEDGED',
      errors: [{ path: 'shortHaltAck', code: 'required' }],
    });
    fails(await accept(s2, o.id, { shortHaltAck: false }), 400, {
      code: 'SHORT_HALT_NOT_ACKNOWLEDGED',
    });
    expect(ok(await accept(s2, o.id, { shortHaltAck: true }), 200)).toMatchObject({
      status: 'ACCEPTED_AWAITING_PAYMENT',
      shortHaltAck: true,
    });
    expect(await acceptedRow(o.id)).toMatchObject({ short_halt_ack: true });
  });

  it('T-ACC-09: the price table changes between request and accept → the accept keeps the booking’s amounts and quote_id (PRICE-003, PD-15)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const t = await simpleTrip(a, b, { traveler: await partner() });
    const r = await requested(sender, p, t);
    const before = await acceptedRow(r.id);
    await owner.query(`UPDATE app.prc_price_table SET price_paise = price_paise + 5000`);
    try {
      const res = ok(await accept(t.traveler, r.id), 200);
      expect(res).toMatchObject({ earningPaise: before?.['earning_paise'] });
    } finally {
      await owner.query(`UPDATE app.prc_price_table SET price_paise = price_paise - 5000`);
    }
    const after = await acceptedRow(r.id);
    for (const key of [
      'quote_id',
      'price_paise',
      'commission_paise',
      'gst_paise',
      'earning_paise',
    ]) {
      expect(after?.[key], key).toEqual(before?.[key]);
    }
  });

  it('T-ACC-10, T-DLV-01 (cash accept): cash accept → CONFIRMED with confirmed_at, custody.createDelivery once with the stops, delivery_id set (one delivery PENDING_PICKUP, two stages, four codes, token hash and ciphertext); online → AAP with payment_due_at = now + CFG-PAY-WINDOW (BR-08 exception)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b, { payment_method: 'COD' });
    const t = await simpleTrip(a, b, { traveler: await partner(true), cash: true });
    const r = await requested(sender, p, t);
    createDelivery.mockClear();
    const res = ok(await accept(t.traveler, r.id), 200);
    expect(res).toMatchObject({ status: 'CONFIRMED', viewerRole: 'TRAVELER' });
    const row = await acceptedRow(r.id);
    expect(row).toMatchObject({ status: 'CONFIRMED', payment_due_at: null });
    const deliveries = (
      await owner.query<{ id: string; status: string; hash: number; enc: number }>(
        `SELECT id::text, status, octet_length(recipient_token_hash) AS hash, octet_length(recipient_token_enc) AS enc
           FROM app.cur_delivery WHERE booking_id = $1`,
        [r.id],
      )
    ).rows;
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ status: 'PENDING_PICKUP', hash: 32 });
    expect(deliveries[0]?.enc).toBeGreaterThan(43);
    expect(row?.['delivery_id']).toBe(deliveries[0]?.id);
    const codes = await owner.query<{ stage: string; n: number }>(
      `SELECT s.stage, count(c.id)::int AS n FROM app.cur_handover_stage s
         JOIN app.cur_handover_code c ON c.handover_stage_id = s.id
        WHERE s.delivery_id = $1 GROUP BY s.stage ORDER BY s.stage`,
      [deliveries[0]?.id],
    );
    expect(codes.rows).toEqual([
      { stage: 'DELIVERY', n: 2 },
      { stage: 'PICKUP', n: 2 },
    ]);
    expect(row?.['confirmed_at']).toEqual(clock.now());
    expect(row?.['accepted_at']).toEqual(clock.now());
    expect(createDelivery).toHaveBeenCalledTimes(1);
    expect(createDelivery).toHaveBeenCalledWith({
      bookingId: r.id,
      shipmentId: p,
      tripId: t.id,
      senderId: sender,
      travelerId: t.traveler,
      pickupStopId: t.stops[0],
      deliveryStopId: t.stops.at(-1),
      paymentMethod: 'COD',
    });
    const facts = {
      bookingId: r.id,
      shipmentId: p,
      tripId: t.id,
      senderId: sender,
      travelerId: t.traveler,
      initiator: 'SENDER',
      status: 'CONFIRMED',
      paymentMethod: 'COD',
    };
    expect(await eventsOf('marketplace.booking.accepted', r.id)).toEqual([facts]);
    expect(await eventsOf('marketplace.booking.confirmed', r.id)).toEqual([facts]);
    expect(await shipmentStatus(p)).toBe('LOCKED');
    expect(await slotsUsed(t.id)).toBe(1);

    const [c, d] = await corridor();
    const s2 = await user({ signedIn: true });
    const p2 = await parcel(s2, c, d);
    const t2 = await simpleTrip(c, d, { traveler: await partner() });
    const r2 = await requested(s2, p2, t2);
    createDelivery.mockClear();
    const online = ok(await accept(t2.traveler, r2.id), 200);
    const due = new Date(clock.now().getTime() + 15 * MINUTE);
    expect(online).toMatchObject({
      status: 'ACCEPTED_AWAITING_PAYMENT',
      paymentDueAt: due.toISOString(),
      confirmedAt: null,
      allowedActions: ['CANCEL'],
    });
    expect(await acceptedRow(r2.id)).toMatchObject({ payment_due_at: due, confirmed_at: null });
    expect(createDelivery).not.toHaveBeenCalled();
    expect(await eventsOf('marketplace.booking.accepted', r2.id)).toEqual([
      {
        bookingId: r2.id,
        shipmentId: p2,
        tripId: t2.id,
        senderId: s2,
        travelerId: t2.traveler,
        initiator: 'SENDER',
        status: 'ACCEPTED_AWAITING_PAYMENT',
        paymentMethod: 'ONLINE',
        paymentDueAt: due.toISOString(),
      },
    ]);
    expect(await eventsOf('marketplace.booking.confirmed', r2.id)).toEqual([]);
    expect(metrics.some((m) => m.includes('marketplace.accept_total'))).toBe(true);
  });

  it('T-ACC-11: NEW-BOOKINGS, MODE, CITY-PAIR and the booking’s PAY switch each paused after the request (cache still warm) → SERVICE_PAUSED by the direct re-read; CONFIRMED bookings untouched (arch §7.7)', async () => {
    const [a, b] = await corridor();
    const pairId = await cityPair(a, b);
    const sender = await user({ signedIn: true });
    const traveler = await partner(true);
    // A CONFIRMED cash booking before any pause.
    const confirmedParcel = await parcel(sender, a, b, { payment_method: 'CASH_PICKUP' });
    const t0 = await simpleTrip(a, b, { traveler, cash: true });
    const c0 = await requested(sender, confirmedParcel, t0);
    expect(ok(await accept(traveler, c0.id), 200).status).toBe('CONFIRMED');

    const cases: [string, string | undefined][] = [
      ['SWITCH-NEW-BOOKINGS', undefined],
      ['SWITCH-MODE-BUS', undefined],
      ['SWITCH-CITY-PAIR', pairId],
      ['SWITCH-PAY-ONLINE', undefined],
    ];
    for (const [key, scopeId] of cases) {
      const p = await parcel(sender, a, b);
      const t = await simpleTrip(a, b, { traveler: await partner() });
      const r = await requested(sender, p, t);
      await rawSwitch(key, 'PAUSED', scopeId);
      try {
        fails(await accept(t.traveler, r.id), 409, {
          code: 'SERVICE_PAUSED',
          switches: [key],
          switchKey: key,
        });
      } finally {
        await rawSwitch(key, 'ON', scopeId);
      }
      expect(await acceptedRow(r.id), key).toMatchObject({ status: 'REQUESTED' });
      expect(await shipmentStatus(p), key).toBe('OPEN');
    }
    expect(await acceptedRow(c0.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(await shipmentStatus(confirmedParcel)).toBe('LOCKED');
    await app.get(Switches).reload();
  });

  // --- P4-08: cancel while awaiting payment (spec §7; BOOK-005, BOOK-006, PD-17, OP-14) ------------------------
  const cancel = (userId: string, bookingId: string, body: Body = {}, key?: string) =>
    post(userId, `/bookings/${bookingId}/cancel`, body, key);
  const weightUsed = async (tripId: string) =>
    (
      await owner.query<{ weight_used_g: number }>(
        `SELECT weight_used_g FROM app.rte_trip_weight WHERE trip_id = $1`,
        [tripId],
      )
    ).rows[0]?.weight_used_g;
  const marksOf = async (bookingId: string) =>
    (
      await owner.query<{ id: string; traveler_id: string; type: string; voided_at: Date | null }>(
        `SELECT id::text, traveler_id::text, type, voided_at FROM app.rep_reliability_mark WHERE booking_id = $1`,
        [bookingId],
      )
    ).rows;
  const markEvents = async (markId: string) =>
    (
      await owner.query<{ payload: Body }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = 'marketplace.reliability.mark_recorded'
            AND aggregate_id = $1`,
        [markId],
      )
    ).rows.map((r) => r.payload);
  /** An online request on a new corridor accepted by the traveler → ACCEPTED_AWAITING_PAYMENT. */
  const awaitingPayment = async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const t = await simpleTrip(a, b, { traveler: await partner() });
    const r = await requested(sender, p, t);
    expect(ok(await accept(t.traveler, r.id), 200).status).toBe('ACCEPTED_AWAITING_PAYMENT');
    expect(await slotsUsed(t.id)).toBe(1);
    expect(await weightUsed(t.id)).toBeGreaterThan(0);
    return { sender, p, t, r };
  };

  it('T-BKG-13: the sender cancels an AAP booking → CANCELLED_BY_SENDER SENDER_WITHDREW, no mark, capacity released, parcel OPEN and matchable again; replay, a second cancel, a stranger and a pending booking are refused (BOOK-005 AAP row, OP-14, MATCH-004)', async () => {
    const { sender, p, t, r } = await awaitingPayment();
    const stranger = await user({ signedIn: true });
    fails(await cancel(stranger, r.id), 404, { code: 'NOT_FOUND' });
    const key = randomUUID();
    const res = ok(await cancel(sender, r.id, { reason: 'Plans changed' }, key), 200);
    expect(res).toMatchObject({
      status: 'CANCELLED_BY_SENDER',
      viewerRole: 'SENDER',
      allowedActions: [],
    });
    expect(await acceptedRow(r.id)).toMatchObject({
      status: 'CANCELLED_BY_SENDER',
      cancel_reason: 'SENDER_WITHDREW',
    });
    expect(await marksOf(r.id)).toEqual([]);
    expect(await slotsUsed(t.id)).toBe(0);
    expect(await weightUsed(t.id)).toBe(0);
    expect(await shipmentStatus(p)).toBe('OPEN');
    expect(await eventsOf('marketplace.booking.cancelled', r.id)).toEqual([
      {
        bookingId: r.id,
        shipmentId: p,
        tripId: t.id,
        senderId: sender,
        travelerId: t.traveler,
        initiator: 'SENDER',
        status: 'CANCELLED_BY_SENDER',
        fromStatus: 'ACCEPTED_AWAITING_PAYMENT',
        cancelReason: 'SENDER_WITHDREW',
      },
    ]);
    // The same key replays the stored answer; a new key meets the ended booking.
    const replay = await cancel(sender, r.id, { reason: 'Plans changed' }, key);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(res);
    fails(await cancel(sender, r.id), 409, {
      code: 'CANCEL_NOT_ALLOWED',
      currentStatus: 'CANCELLED_BY_SENDER',
    });
    expect(await eventsOf('marketplace.booking.cancelled', r.id)).toHaveLength(1);
    // MATCH-004: the parcel shows the trip again and can be requested on it.
    const again = await requested(sender, p, t);
    expect(again.status).toBe('REQUESTED');
    fails(await cancel(sender, again.id), 409, {
      code: 'CANCEL_NOT_ALLOWED',
      currentStatus: 'REQUESTED',
    });
  });

  it('T-REL-01: the traveler withdraws an AAP booking → CANCELLED_BY_TRAVELER TRAVELER_CANCELLED, one WITHDREW_AWAITING_PAYMENT mark with mark_recorded, capacity released, parcel OPEN (a restricted traveler too); CONFIRMED cancel → CANCEL_NOT_ALLOWED (BOOK-006, PD-17, until P7-02)', async () => {
    const { sender, p, t, r } = await awaitingPayment();
    await setStatus(t.traveler, 'RESTRICTED', 'RISK'); // no account check (§7)
    const res = ok(await cancel(t.traveler, r.id), 200);
    expect(res).toMatchObject({ status: 'CANCELLED_BY_TRAVELER', viewerRole: 'TRAVELER' });
    expect(await acceptedRow(r.id)).toMatchObject({
      status: 'CANCELLED_BY_TRAVELER',
      cancel_reason: 'TRAVELER_CANCELLED',
    });
    const marks = await marksOf(r.id);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({
      traveler_id: t.traveler,
      type: 'WITHDREW_AWAITING_PAYMENT',
      voided_at: null,
    });
    const markId = marks[0]?.id as string;
    expect(await markEvents(markId)).toEqual([{ markId, travelerId: t.traveler }]);
    expect(await slotsUsed(t.id)).toBe(0);
    expect(await weightUsed(t.id)).toBe(0);
    expect(await shipmentStatus(p)).toBe('OPEN');
    expect(await eventsOf('marketplace.booking.cancelled', r.id)).toEqual([
      {
        bookingId: r.id,
        shipmentId: p,
        tripId: t.id,
        senderId: sender,
        travelerId: t.traveler,
        initiator: 'SENDER',
        status: 'CANCELLED_BY_TRAVELER',
        fromStatus: 'ACCEPTED_AWAITING_PAYMENT',
        cancelReason: 'TRAVELER_CANCELLED',
      },
    ]);
    // A second cancel changes nothing: still one mark.
    fails(await cancel(t.traveler, r.id), 409, {
      code: 'CANCEL_NOT_ALLOWED',
      currentStatus: 'CANCELLED_BY_TRAVELER',
    });
    expect(await marksOf(r.id)).toHaveLength(1);

    // CONFIRMED (cash): either party → CANCEL_NOT_ALLOWED until P7-02 (OP-15); nothing changes.
    const [c, d] = await corridor();
    const s2 = await user({ signedIn: true });
    const p2 = await parcel(s2, c, d, { payment_method: 'COD' });
    const t2 = await simpleTrip(c, d, { traveler: await partner(true), cash: true });
    const r2 = await requested(s2, p2, t2);
    expect(ok(await accept(t2.traveler, r2.id), 200).status).toBe('CONFIRMED');
    for (const who of [t2.traveler, s2]) {
      fails(await cancel(who, r2.id), 409, {
        code: 'CANCEL_NOT_ALLOWED',
        currentStatus: 'CONFIRMED',
      });
    }
    expect(await acceptedRow(r2.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(await marksOf(r2.id)).toEqual([]);
    expect(await shipmentStatus(p2)).toBe('LOCKED');
    expect(await slotsUsed(t2.id)).toBe(1);
  });
});

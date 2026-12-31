// Matching through HTTP against a migrated database with the alpha config and price tables (Plan P4-02; marketplace
// spec §4, §13.1; MATCH-001 … MATCH-003, MATCH-006, NFR-PERF-02; OP-1, OP-6 … OP-10, OP-12, OP-16 … OP-19): T-MTC-01 …
// T-MTC-15. The match routes run in the HTTP app (api_rw) with a fake `money` dues contract (the cash throttle stub,
// OP-10); the users who call a route sign in with a WhatsApp code (fake adapter). Trips, parcels, users and bookings are inserted
// as rows (owner) on a test clock, each test in its own new cities so results never mix.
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
import { Db } from '../../src/platform/db/index.js';
import { seedSenderDues, seedTravelerDues } from '../support/money';
import { ShipmentPricing } from '../../src/modules/shipments/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { Switches } from '../../src/platform/switches/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { metricsNamed, startMessagingApp } from '../support/messaging-app';
import { insertRow, publishedShipment, randomBytes, rows } from '../support/rows';
import { startTestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The `money` dues test double (marketplace spec §18.3): `throttled` travelers may not take cash parcels. With `real`
 * set it answers through the real reads (P5-07, T-DUE-03).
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
interface MatchItem {
  resultKey: string;
  tripId: string;
  mode: string;
  pricePaise: number;
  shortHalt: boolean;
  etaAt: string;
  traveler: Body;
  pickupStop: Body;
  deliveryStop: Body;
  liveBooking: { id: string; status: string } | null;
}
interface OpenParcel extends Body {
  resultKey: string;
  shipmentId: string;
  earningPaise: number;
}

describe('matching (P4-02)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let category: string;
  let pricing: ShipmentPricing;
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
  const mark = async (travelerId: string, over: Record<string, unknown> = {}) => {
    const b = await booking(travelerId);
    await insertRow(owner, 'rep_reliability_mark', {
      id: randomUUID(),
      created_at: clock.now(),
      updated_at: clock.now(),
      traveler_id: travelerId,
      booking_id: b.id,
      type: 'TRAVELER_CANCELLED',
      ...over,
    });
  };
  const rating = async (rateeId: string, score: number) => {
    const b = await booking(rateeId, { status: 'COMPLETED' });
    await insertRow(owner, 'rep_rating', {
      id: randomUUID(),
      updated_at: clock.now(),
      booking_id: b.id,
      rater_id: b.senderId,
      ratee_id: rateeId,
      score,
      visible_at: clock.now(),
    });
  };

  // --- HTTP and switches -------------------------------------------------------------------------------------
  const get = (userId: string, path: string) =>
    request(server)
      .get(`/api/v1${path}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`);
  const matches = async (userId: string, shipmentId: string, qs = '') => {
    const res = await get(userId, `/shipments/${shipmentId}/matches${qs}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Body & { items: MatchItem[]; pausedModes: string[] };
  };
  const openParcels = async (userId: string, tripId: string, qs = '') => {
    const res = await get(userId, `/trips/${tripId}/open-parcels${qs}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Body & { items: OpenParcel[] };
  };
  const tripsOf = (body: { items: MatchItem[] }) => body.items.map((i) => i.tripId);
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
  const setConfig = async (key: string, value: unknown): Promise<void> => {
    await owner.query(`UPDATE app.plt_config_value SET value = $2::jsonb WHERE key = $1`, [
      key,
      JSON.stringify(value),
    ]);
    await app.get(Config).reload();
  };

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
    pricing = app.get(ShipmentPricing);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  // --- MATCH-001 rules ---------------------------------------------------------------------------------------

  it('T-MTC-01: city level — two stops in the origin city give two results; B before A gives none; a car stop on a non-public place gives none', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const two = await trip({
      stops: [
        { city: a, dep: DAY, cum: 0 },
        { city: a, arr: DAY + 30 * MINUTE, dep: DAY + 40 * MINUTE, cum: 20_000 },
        { city: b, arr: DAY + 4 * HOUR, cum: 190_000 },
      ],
    });
    await trip({
      stops: [
        { city: b, dep: DAY, cum: 0 },
        { city: a, arr: DAY + 4 * HOUR, cum: 190_000 },
      ],
    });
    await trip({
      mode: 'CAR',
      stops: [
        { city: a, dep: DAY, cum: 0, place: { is_public: false } },
        { city: b, arr: DAY + 4 * HOUR, cum: 190_000 },
      ],
    });
    const publicCar = await trip({
      mode: 'CAR',
      stops: [
        { city: a, dep: DAY, cum: 0 },
        { city: b, arr: DAY + 4 * HOUR, cum: 190_000 },
      ],
    });
    const body = await matches(sender, p);
    expect(body.items.map((i) => i.resultKey).sort()).toEqual(
      [
        `${two.id}.${two.stops[0] ?? ''}.${two.stops[2] ?? ''}`,
        `${two.id}.${two.stops[1] ?? ''}.${two.stops[2] ?? ''}`,
        `${publicCar.id}.${publicCar.stops[0] ?? ''}.${publicCar.stops[1] ?? ''}`,
      ].sort(),
    );
  });

  it('T-MTC-02: window and cutoff — arrival outside the window hidden; an estimate moving it inside shown; departure (earlier estimate) inside the cutoff hidden; OP-16 online needs cutoff + pay window', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b, { window_start: at(DAY), window_end: at(2 * DAY) });
    // Arrives after the window.
    await trip({
      stops: [
        { city: a, dep: 2 * DAY, cum: 0 },
        { city: b, arr: 2 * DAY + 4 * HOUR, cum: 190_000 },
      ],
    });
    // Scheduled after the window, the latest estimate brings it inside.
    const estimated = await trip({
      stops: [
        { city: a, dep: 30 * HOUR, cum: 0 },
        { city: b, arr: 2 * DAY + HOUR, estArr: 47 * HOUR, cum: 190_000 },
      ],
    });
    // Scheduled 3 h ahead, estimated 1 h ahead: the earlier one is inside the 2 h cutoff.
    await trip({
      stops: [
        { city: a, dep: 3 * HOUR, estDep: HOUR, cum: 0 },
        { city: b, arr: DAY + 2 * HOUR, cum: 190_000 },
      ],
    });
    // Departs in 2 h 10 min: past the cutoff, but within cutoff + 15 min pay window (OP-16): cash only.
    const soon = await trip({
      cash: true,
      stops: [
        { city: a, dep: 2 * HOUR + 10 * MINUTE, cum: 0 },
        { city: b, arr: DAY + 2 * HOUR, cum: 190_000 },
      ],
    });
    await cashOptIn(soon.traveler);
    expect(tripsOf(await matches(sender, p))).toEqual([estimated.id]);
    const cashParcel = await parcel(sender, a, b, {
      window_start: at(DAY),
      window_end: at(2 * DAY),
      payment_method: 'CASH_PICKUP',
    });
    expect(tripsOf(await matches(sender, cashParcel)).sort()).toEqual([soon.id]);
  });

  it('T-MTC-03: capacity and mode — no free S slot hidden; weight above remaining hidden; an L parcel on a TRAIN trip hidden', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b, { weight_g: 3000 });
    const ok = await simpleTrip(a, b);
    await simpleTrip(a, b, { slots: { S: 1 }, used: { S: 1 } });
    await simpleTrip(a, b, { weightCapG: 15_000, weightUsedG: 13_000 });
    await simpleTrip(a, b, { noCapacity: true });
    expect(tripsOf(await matches(sender, p))).toEqual([ok.id]);

    const large = await parcel(sender, a, b, { size_class: 'L', weight_g: 3000 });
    await simpleTrip(a, b, { mode: 'TRAIN', slots: { L: 2 } });
    const car = await simpleTrip(a, b, { mode: 'CAR', slots: { L: 1 } });
    expect(tripsOf(await matches(sender, large))).toEqual([car.id]);
    // Above the mode weight cap (BUS 15 kg) even with room on the trip.
    const heavy = await parcel(sender, a, b, { weight_g: 16_000 });
    await simpleTrip(a, b, { weightCapG: 40_000 });
    expect(tripsOf(await matches(sender, heavy))).toEqual([]);
  });

  it('T-MTC-04: traveler RESTRICTED, KYC REVERIFY_REQUIRED or the sender themself hidden; recipient phone = traveler phone shown (BR-02)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const traveler = await user();
    const travelerPhone = (
      await owner.query<{ phone_hmac: Buffer }>(
        'SELECT phone_hmac FROM app.idn_user WHERE id = $1',
        [traveler],
      )
    ).rows[0]?.phone_hmac;
    const p = await parcel(sender, a, b, { recipient_phone_hmac: travelerPhone });
    const ok = await simpleTrip(a, b, { traveler });
    await simpleTrip(a, b, { traveler: await user({ status: 'RESTRICTED' }) });
    await simpleTrip(a, b, { traveler: await user({ status: 'SUSPENDED' }) });
    await simpleTrip(a, b, { traveler: await user({ kyc: 'REVERIFY_REQUIRED' }) });
    await simpleTrip(a, b, { traveler: sender });
    expect(tripsOf(await matches(sender, p))).toEqual([ok.id]);
  });

  it('T-MTC-05: cash parcel — traveler not opted in, trip cash off or traveler throttled (stub fake) hidden; an online parcel unaffected', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const cash = await parcel(sender, a, b, { payment_method: 'COD' });
    const online = await parcel(sender, a, b);
    const ok = await simpleTrip(a, b, { cash: true });
    await cashOptIn(ok.traveler);
    const notOpted = await simpleTrip(a, b, { cash: true });
    const cashOff = await simpleTrip(a, b, { cash: false });
    await cashOptIn(cashOff.traveler);
    const throttled = await simpleTrip(a, b, { cash: true });
    await cashOptIn(throttled.traveler);
    dues.throttled.add(throttled.traveler);
    try {
      expect(tripsOf(await matches(sender, cash))).toEqual([ok.id]);
      expect(tripsOf(await matches(sender, online)).sort()).toEqual(
        [ok.id, notOpted.id, cashOff.id, throttled.id].sort(),
      );
    } finally {
      dues.throttled.delete(throttled.traveler);
    }
  });

  it('T-DUE-03: traveler dues ≥ CFG-DUES-THROTTLE → cash legs hidden through the real read (T-MTC-05 with P5-07); below the throttle or sender dues never throttle', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const cash = await parcel(sender, a, b, { payment_method: 'COD' });
    const online = await parcel(sender, a, b);
    const trip = async () => {
      const t = await simpleTrip(a, b, { cash: true });
      await cashOptIn(t.traveler);
      return t;
    };
    const [clear, below, throttled, senderDues] = [
      await trip(),
      await trip(),
      await trip(),
      await trip(),
    ];
    const db = app.get(Db);
    const ledger = app.get(MoneyLedger);
    const throttle = await app.get(Config).get('CFG-DUES-THROTTLE');
    await seedTravelerDues(db, ledger, { travelerId: below.traveler, amountPaise: throttle - 1 });
    await seedTravelerDues(db, ledger, {
      travelerId: throttled.traveler,
      amountPaise: throttle - 100,
    });
    await seedTravelerDues(db, ledger, { travelerId: throttled.traveler, amountPaise: 100 });
    await seedSenderDues(db, ledger, { senderId: senderDues.traveler, feePaise: throttle * 2 });
    dues.real = app.get(DuesReads);
    try {
      expect(tripsOf(await matches(sender, cash)).sort()).toEqual(
        [clear.id, below.id, senderDues.id].sort(),
      );
      expect(tripsOf(await matches(sender, online)).sort()).toEqual(
        [clear.id, below.id, throttled.id, senderDues.id].sort(),
      );
      expect(await dues.cashThrottled([clear.traveler, throttled.traveler])).toEqual(
        new Set([throttled.traveler]),
      );
    } finally {
      dues.real = null;
    }
  });

  it('T-MTC-06: custody cap — headroom below the declared value hidden; the tier rises with completed deliveries (OP-1 alpha tiers)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const traveler = await user();
    // ₹4,500 in custody (AAP counts, OP-25); tier 0–4 deliveries: ₹5,000.
    await booking(traveler, {
      status: 'ACCEPTED_AWAITING_PAYMENT',
      accepted_at: clock.now(),
      payment_due_at: at(15 * MINUTE),
      declared_value_paise: 450_000,
    });
    const t = await simpleTrip(a, b, { traveler });
    const thousand = await parcel(sender, a, b, { declared_value_paise: 100_000 });
    const fiveHundred = await parcel(sender, a, b, { declared_value_paise: 50_000 });
    expect(tripsOf(await matches(sender, thousand))).toEqual([]);
    expect(tripsOf(await matches(sender, fiveHundred))).toEqual([t.id]);
    for (let i = 0; i < 5; i++) await booking(traveler, { status: 'COMPLETED' });
    // 5 completed: ₹10,000.
    const body = await matches(sender, thousand);
    expect(tripsOf(body)).toEqual([t.id]);
    expect(body.items[0]?.traveler['completedCount']).toBe(5);
  });

  it('T-MTC-07: a leg whose traveler earning is below CFG-MIN-TRAVELER-EARNING is hidden (PRICE-002)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const near = await trip({
      stops: [
        { city: a, dep: DAY, cum: 0 },
        { city: b, arr: DAY + 2 * HOUR, cum: 90_000 },
      ],
    });
    const far = await trip({
      stops: [
        { city: a, dep: DAY, cum: 0 },
        { city: b, arr: DAY + 4 * HOUR, cum: 400_000 },
      ],
    });
    const [nearPrice, farPrice] = await pricing.priceForMatch([
      { sizeClass: 'S', distanceM: 90_000, paymentMethod: 'ONLINE' },
      { sizeClass: 'S', distanceM: 400_000, paymentMethod: 'ONLINE' },
    ]);
    if (nearPrice?.available !== true || farPrice?.available !== true) throw new Error('unpriced');
    expect(tripsOf(await matches(sender, p)).sort()).toEqual([near.id, far.id].sort());
    await setConfig('CFG-MIN-TRAVELER-EARNING', nearPrice.earningPaise + 1);
    try {
      expect(tripsOf(await matches(sender, p))).toEqual([far.id]);
    } finally {
      await setConfig('CFG-MIN-TRAVELER-EARNING', 5000);
    }
  });

  it('T-MTC-08: switches — NEW-BOOKINGS, CITY-PAIR or the parcel PAY method paused → SERVICE_PAUSED with switchKey; MODE-BUS paused → bus legs omitted with pausedModes; the same set in the traveler view (OP-17)', async () => {
    const [a, b] = await corridor();
    const pair = await cityPair(a, b);
    const sender = await user({ signedIn: true });
    const busTraveler = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const cod = await parcel(sender, a, b, { payment_method: 'COD' });
    const bus = await simpleTrip(a, b, { cash: true, traveler: busTraveler });
    await cashOptIn(bus.traveler);
    const car = await simpleTrip(a, b, { mode: 'CAR' });
    expect(tripsOf(await matches(sender, p)).sort()).toEqual([bus.id, car.id].sort());

    const paused = async (path: string, switchKey: string) => {
      const res = await get(path.startsWith('/trips') ? bus.traveler : sender, path);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body).toMatchObject({ code: 'SERVICE_PAUSED', switchKey });
    };
    for (const key of ['SWITCH-NEW-BOOKINGS', 'SWITCH-PAY-ONLINE']) {
      await setSwitch(key, 'PAUSED');
      try {
        await paused(`/shipments/${p}/matches`, key);
      } finally {
        await setSwitch(key, 'ON');
      }
    }
    await setSwitch('SWITCH-CITY-PAIR', 'PAUSED', pair);
    try {
      await paused(`/shipments/${p}/matches`, 'SWITCH-CITY-PAIR');
      // Traveler view: parcels of the paused pair are omitted.
      expect((await openParcels(bus.traveler, bus.id)).items).toEqual([]);
    } finally {
      await owner.query(`DELETE FROM app.plt_switch WHERE scope_id = $1`, [pair]);
      await app.get(Switches).reload();
    }
    await setSwitch('SWITCH-MODE-BUS', 'PAUSED');
    try {
      const body = await matches(sender, p);
      expect(tripsOf(body)).toEqual([car.id]);
      expect(body.pausedModes).toEqual(['BUS']);
      await paused(`/trips/${bus.id}/open-parcels`, 'SWITCH-MODE-BUS');
    } finally {
      await setSwitch('SWITCH-MODE-BUS', 'ON');
    }
    await setSwitch('SWITCH-NEW-BOOKINGS', 'PAUSED');
    try {
      await paused(`/trips/${bus.id}/open-parcels`, 'SWITCH-NEW-BOOKINGS');
    } finally {
      await setSwitch('SWITCH-NEW-BOOKINGS', 'ON');
    }
    // A paused payment method hides only those parcels from the traveler.
    expect((await openParcels(bus.traveler, bus.id)).items.map((i) => i.shipmentId).sort()).toEqual(
      [p, cod].sort(),
    );
    await setSwitch('SWITCH-PAY-COD', 'PAUSED');
    try {
      await paused(`/shipments/${cod}/matches`, 'SWITCH-PAY-COD');
      expect((await openParcels(bus.traveler, bus.id)).items.map((i) => i.shipmentId)).toEqual([p]);
    } finally {
      await setSwitch('SWITCH-PAY-COD', 'ON');
    }
    expect((await matches(sender, p)).pausedModes).toEqual([]);
  });

  it('T-MTC-09: a stop with a 2-minute halt gives shortHalt = true (PD-24); 10 minutes does not', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const short = await trip({
      stops: [
        { city: a, dep: DAY, cum: 0, halt: 2 },
        { city: b, arr: DAY + 4 * HOUR, cum: 190_000 },
      ],
    });
    const normal = await simpleTrip(a, b);
    const items = (await matches(sender, p)).items;
    expect(items.find((i) => i.tripId === short.id)?.shortHalt).toBe(true);
    expect(items.find((i) => i.tripId === normal.id)?.shortHalt).toBe(false);
    expect(items.find((i) => i.tripId === short.id)?.pickupStop['haltMinutes']).toBe(2);
  });

  it('T-MTC-10: two trips with different route distances between the same cities have different prices, each equal to priceForMatch of its leg (PD-37)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const near = await trip({
      stops: [
        { city: a, dep: DAY, cum: 0 },
        { city: b, arr: DAY + 2 * HOUR, cum: 90_000 },
      ],
    });
    const far = await trip({
      stops: [
        { city: a, dep: DAY, cum: 10_000 },
        { city: b, arr: DAY + 4 * HOUR, cum: 200_000 },
      ],
    });
    const items = (await matches(sender, p)).items;
    const [nearPrice, farPrice] = await pricing.priceForMatch([
      { sizeClass: 'S', distanceM: 90_000, paymentMethod: 'ONLINE' },
      { sizeClass: 'S', distanceM: 190_000, paymentMethod: 'ONLINE' },
    ]);
    if (nearPrice?.available !== true || farPrice?.available !== true) throw new Error('unpriced');
    expect(items.find((i) => i.tripId === near.id)?.pricePaise).toBe(nearPrice.pricePaise);
    expect(items.find((i) => i.tripId === far.id)?.pricePaise).toBe(farPrice.pricePaise);
    expect(nearPrice.pricePaise).not.toBe(farPrice.pricePaise);
  });

  it('T-MTC-11: a result shows first name + initial, KYC badge, rating, reliability, completed count, stops with halts, price and ETA; the response never carries a PNR, seat, phone or full name', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const traveler = await user({ firstName: 'Meera' });
    await rating(traveler, 4);
    await rating(traveler, 5);
    const p = await parcel(sender, a, b);
    const t = await trip({
      traveler,
      stops: [
        { city: a, dep: DAY, cum: 0, halt: 7 },
        { city: b, arr: DAY + 4 * HOUR, estArr: DAY + 4 * HOUR + 20 * MINUTE, cum: 190_000 },
      ],
    });
    await owner.query(
      `UPDATE app.rte_trip SET seat_enc = $2, coach_enc = $2, seat_position_enc = $2 WHERE id = $1`,
      [t.id, randomBytes()],
    );
    const body = await matches(sender, p);
    const [item] = body.items;
    expect(item).toMatchObject({
      tripId: t.id,
      mode: 'BUS',
      traveler: {
        firstName: 'Meera',
        lastNameInitial: 'V',
        kycVerified: true,
        ratingAvg: 4.5,
        ratingCount: 2,
        reliabilityMarks: 0,
        completedCount: 2,
      },
      pickupStop: {
        stopId: t.stops[0],
        cityId: a,
        haltMinutes: 7,
        schedDeparture: at(DAY).toISOString(),
      },
      deliveryStop: {
        stopId: t.stops[1],
        cityId: b,
        schedArrival: at(DAY + 4 * HOUR).toISOString(),
        estArrival: at(DAY + 4 * HOUR + 20 * MINUTE).toISOString(),
      },
      etaAt: at(DAY + 4 * HOUR + 20 * MINUTE).toISOString(),
      shortHalt: false,
      liveBooking: null,
    });
    expect(typeof item?.pickupStop['placeName']).toBe('string');
    expect(item?.pricePaise).toBeGreaterThan(0);
    const keys = JSON.stringify(body).match(/"[a-zA-Z]+":/g) ?? [];
    for (const forbidden of [
      /pnr/i,
      /seat/i,
      /coach/i,
      /phone/i,
      /lastName"/,
      /legal/i,
      /recipient/i,
    ]) {
      expect(keys.filter((k) => forbidden.test(k))).toEqual([]);
    }
  });

  it('T-MTC-12: NFR-PERF-02 — 500 published trips on one city pair; p95 of 50 searches reported (gate ≤ 1.5 s on staging-class hardware)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const [placeA, placeB] = [await rows.place(owner, a), await rows.place(owner, b)];
    const travelers = Array.from({ length: 500 }, () => randomUUID());
    const trips = Array.from({ length: 500 }, () => randomUUID());
    const now = clock.now();
    await owner.query(
      `INSERT INTO app.idn_user (id, updated_at, status, phone_hmac)
       SELECT u, $2, 'ACTIVE', gen_random_bytes(32) FROM unnest($1::uuid[]) u`,
      [travelers, now],
    );
    await owner.query(
      `INSERT INTO app.usr_profile (user_id, updated_at, display_first_name, last_name_initial)
       SELECT u, $2, 'Ravi', 'K' FROM unnest($1::uuid[]) u`,
      [travelers, now],
    );
    await owner.query(
      `INSERT INTO app.kyc_record (id, updated_at, user_id, status, verified_at)
       SELECT gen_random_uuid(), $2, u, 'VERIFIED', $2 FROM unnest($1::uuid[]) u`,
      [travelers, now],
    );
    await owner.query(
      `INSERT INTO app.rte_trip (id, updated_at, traveler_id, mode, status, travel_date, first_departure_at,
                                 last_arrival_at, published_at)
       SELECT t.id, $3, t.traveler, 'BUS', 'PUBLISHED', ($3::timestamptz + interval '1 day')::date,
              $3::timestamptz + interval '1 day' + (t.i || ' minutes')::interval,
              $3::timestamptz + interval '1 day 4 hours' + (t.i || ' minutes')::interval, $3
         FROM unnest($1::uuid[], $2::uuid[]) WITH ORDINALITY AS t(id, traveler, i)`,
      [trips, travelers, now],
    );
    await owner.query(
      `INSERT INTO app.rte_trip_stop (id, updated_at, trip_id, seq, place_id, sched_departure, sched_arrival,
                                      halt_minutes, cum_distance_m, distance_source)
       SELECT gen_random_uuid(), $2::timestamptz, t.id, 0, $3::uuid, r.first_departure_at, NULL, 10, 0, 'SCHEDULE'
         FROM unnest($1::uuid[]) AS t(id) JOIN app.rte_trip r ON r.id = t.id
       UNION ALL
       SELECT gen_random_uuid(), $2::timestamptz, t.id, 1, $4::uuid, NULL, r.last_arrival_at, 10, 190000, 'ROUTING'
         FROM unnest($1::uuid[]) AS t(id) JOIN app.rte_trip r ON r.id = t.id`,
      [trips, now, placeA, placeB],
    );
    await owner.query(
      `INSERT INTO app.rte_trip_weight (trip_id, weight_cap_g) SELECT t, 15000 FROM unnest($1::uuid[]) t`,
      [trips],
    );
    await owner.query(
      `INSERT INTO app.rte_trip_capacity (trip_id, size_class, slots_total)
       SELECT t, c, 2 FROM unnest($1::uuid[]) t CROSS JOIN unnest(ARRAY['S', 'M', 'L']) c`,
      [trips],
    );
    await owner.query('ANALYZE');

    const first = await matches(sender, p);
    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).not.toBeNull();
    const times: number[] = [];
    for (let i = 0; i < 50; i++) {
      const started = performance.now();
      await matches(sender, p, i % 2 === 0 ? '' : '?sort=price');
      times.push(performance.now() - started);
    }
    times.sort((x, y) => x - y);
    const p95 = times[Math.ceil(0.95 * times.length) - 1] ?? Number.NaN;
    process.stdout.write(
      `T-MTC-12 match list, 500 trips: p50 ${times[24]?.toFixed(0) ?? '?'} ms, p95 ${p95.toFixed(0)} ms\n`,
    );
    // Reported on CI hardware (spec §20: the failing gate is on staging-class hardware); the target itself is
    // asserted because local runs are far below it (about 40 ms).
    expect(p95).toBeLessThan(1_500);
    const latency = metricsNamed(metrics, 'marketplace.match.latency_ms').at(-1);
    expect(latency).toMatchObject({ view: 'shipment' });
    expect(metricsNamed(metrics, 'marketplace.match.results').at(-1)).toMatchObject({
      view: 'shipment',
      'marketplace.match.results': 500,
    });
  }, 120_000);

  // --- MATCH-002, MATCH-003, the list ------------------------------------------------------------------------

  it('T-MTC-13: default order arrival → fewer marks → rating → published; sort=rating and sort=price re-order; ties are stable', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    const at4 = (cum = 190_000) => [
      { city: a, dep: DAY, cum: 0 },
      { city: b, arr: DAY + 4 * HOUR, cum },
    ];
    const tA = await trip({ stops: at4() });
    await rating(tA.traveler, 5);
    const tB = await trip({ stops: at4() });
    await rating(tB.traveler, 3);
    const tC = await trip({ stops: at4(), publishedAt: -3 * HOUR });
    const tD = await trip({ stops: at4(), publishedAt: -2 * HOUR });
    const tE = await trip({ stops: at4() });
    await rating(tE.traveler, 5);
    await mark(tE.traveler);
    // Voided and old marks do not count (OP-19).
    await mark(tA.traveler, { voided_at: clock.now(), void_reason: 'ops correction' });
    await mark(tB.traveler, { created_at: at(-91 * DAY) });
    const tLate = await trip({
      stops: [
        { city: a, dep: DAY, cum: 0 },
        { city: b, arr: DAY + 5 * HOUR, cum: 90_000 },
      ],
    });
    await rating(tLate.traveler, 4);

    const order = async (qs: string) => tripsOf(await matches(sender, p, qs));
    expect(await order('')).toEqual([tA.id, tB.id, tC.id, tD.id, tE.id, tLate.id]);
    expect(await order('?sort=arrival')).toEqual([tA.id, tB.id, tC.id, tD.id, tE.id, tLate.id]);
    expect(await order('?sort=rating')).toEqual([tA.id, tE.id, tLate.id, tB.id, tC.id, tD.id]);
    expect(await order('?sort=price')).toEqual([tLate.id, tA.id, tB.id, tC.id, tD.id, tE.id]);
    const items = (await matches(sender, p)).items;
    expect(items.find((i) => i.tripId === tE.id)?.traveler['reliabilityMarks']).toBe(1);
    expect(items.find((i) => i.tripId === tA.id)?.traveler['reliabilityMarks']).toBe(0);
    // Two trips identical in every ranking fact keep one order (the result key).
    const x = await trip({ stops: at4(), publishedAt: -5 * HOUR });
    const y = await trip({ stops: at4(), publishedAt: -5 * HOUR });
    const twice = [await order(''), await order('')];
    expect(twice[0]).toEqual(twice[1]);
    const keyOrder = [x.id, y.id].sort((m, n) => (m < n ? -1 : 1));
    expect((twice[0] ?? []).filter((id) => id === x.id || id === y.id)).toEqual(keyOrder);
  });

  it('T-MTC-14: no legs → 200 with an empty list (MATCH-003)', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    expect(await matches(sender, p)).toEqual({
      shipmentStatus: 'OPEN',
      items: [],
      pausedModes: [],
      requestsUsed: 0,
      requestsMax: 3,
      offersCount: 0,
      nextCursor: null,
    });
  });

  it('T-MTC-11 (list): another user’s parcel → NOT_FOUND; not OPEN → empty with the status; counts of requests and offers and the live booking per leg; ?resultKey= returns one leg (OP-18); pages of 20 with a cursor', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    await get(await user({ signedIn: true }), `/shipments/${p}/matches`).expect(404);
    await get(sender, `/shipments/${randomUUID()}/matches`).expect(404);
    await get(sender, `/shipments/not-a-uuid/matches`).expect(404);
    const draft = await rows.shipment(owner, sender, { status: 'DRAFT' });
    expect(await matches(sender, draft)).toMatchObject({ shipmentStatus: 'DRAFT', items: [] });

    // 3 pickup stops × 7 delivery stops = 21 legs on one trip.
    const big = await trip({
      stops: [
        ...[0, 1, 2].map((i) => ({ city: a, dep: DAY + i * 10 * MINUTE, cum: i * 1000 })),
        ...[0, 1, 2, 3, 4, 5, 6].map((i) => ({
          city: b,
          arr: DAY + 4 * HOUR + i * 10 * MINUTE,
          dep: DAY + 4 * HOUR + i * 10 * MINUTE + 5 * MINUTE,
          cum: 190_000 + i * 1000,
        })),
      ],
    });
    const other = await simpleTrip(a, b);
    const leg = {
      shipmentId: p,
      tripId: other.id,
      pickupStopId: other.stops[0] ?? '',
      deliveryStopId: other.stops[1] ?? '',
      senderId: sender,
    };
    const requested = await booking(
      other.traveler,
      { status: 'REQUESTED', request_expires_at: at(HOUR) },
      leg,
    );
    await booking(
      big.traveler,
      {
        status: 'OFFERED',
        initiator: 'TRAVELER',
        request_expires_at: at(HOUR),
      },
      {
        ...leg,
        tripId: big.id,
        pickupStopId: big.stops[0] ?? '',
        deliveryStopId: big.stops[3] ?? '',
      },
    );
    const first = await matches(sender, p);
    expect(first).toMatchObject({ requestsUsed: 1, requestsMax: 3, offersCount: 1 });
    expect(first.items).toHaveLength(20);
    const second = await matches(sender, p, `?cursor=${String(first.nextCursor)}`);
    expect(second.items).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items];
    expect(new Set(all.map((i) => i.resultKey)).size).toBe(22);
    const key = `${other.id}.${other.stops[0] ?? ''}.${other.stops[1] ?? ''}`;
    expect(all.find((i) => i.resultKey === key)?.liveBooking).toEqual({
      id: requested.id,
      status: 'REQUESTED',
    });
    const one = await matches(sender, p, `?resultKey=${key}`);
    expect(one.items.map((i) => i.resultKey)).toEqual([key]);
    expect(
      (
        await matches(
          sender,
          p,
          `?resultKey=${other.id}.${other.stops[1] ?? ''}.${other.stops[0] ?? ''}`,
        )
      ).items,
    ).toEqual([]);
    // A cursor of another sort, a malformed cursor or result key → VALIDATION_FAILED.
    await get(
      sender,
      `/shipments/${p}/matches?sort=price&cursor=${String(first.nextCursor)}`,
    ).expect(400);
    await get(sender, `/shipments/${p}/matches?cursor=nonsense`).expect(400);
    await get(sender, `/shipments/${p}/matches?resultKey=abc`).expect(400);
    await get(sender, `/shipments/${p}/matches?sort=distance`).expect(400);
  });

  // --- MATCH-006 ---------------------------------------------------------------------------------------------

  it('T-MTC-15: traveler view — OPEN parcels matching a stop pair with the listed fields, earningPaise and the declared-value band; never sender full name, phone or recipient data; not own trip → NOT_FOUND; trip not PUBLISHED → empty', async () => {
    const [a, b] = await corridor();
    const traveler = await user({ signedIn: true });
    const sender = await user({ firstName: 'Kiran', signedIn: true });
    const sender2 = await user();
    const t = await trip({
      traveler,
      stops: [
        { city: a, dep: DAY, cum: 0, halt: 3 },
        { city: b, arr: DAY + 4 * HOUR, cum: 190_000 },
      ],
    });
    await rating(sender, 4);
    const p1 = await parcel(sender, a, b, {
      declared_value_paise: 200_000,
      fragile: true,
      description: 'Three books',
      published_at: at(-2 * HOUR),
    });
    const p2 = await parcel(sender2, a, b, {
      declared_value_paise: 90_000,
      published_at: at(-HOUR),
    });
    await parcel(sender, a, b, { status: 'DRAFT', published_at: null });
    await parcel(sender, b, a);
    await parcel(traveler, a, b); // own parcel
    await parcel(sender, a, b, { payment_method: 'CASH_PICKUP' }); // traveler not opted in
    await parcel(await user({ status: 'RESTRICTED' }), a, b);
    await parcel(await user({ kyc: 'PENDING' }), a, b);
    await parcel(sender, a, b, { declared_value_paise: 500_000, size_class: 'L' }); // BUS carries no L
    const requested = await booking(
      traveler,
      { status: 'REQUESTED', request_expires_at: at(HOUR) },
      {
        shipmentId: p2,
        tripId: t.id,
        pickupStopId: t.stops[0] ?? '',
        deliveryStopId: t.stops[1] ?? '',
        senderId: sender2,
      },
    );

    const body = await openParcels(traveler, t.id);
    expect(body.tripStatus).toBe('PUBLISHED');
    expect(body.items.map((i) => i.shipmentId)).toEqual([p1, p2]);
    const [earning] = await pricing.priceForMatch([
      { sizeClass: 'S', distanceM: 190_000, paymentMethod: 'ONLINE' },
    ]);
    if (earning?.available !== true) throw new Error('unpriced');
    expect(body.items[0]).toEqual({
      resultKey: `${p1}.${t.stops[0] ?? ''}.${t.stops[1] ?? ''}`,
      shipmentId: p1,
      sizeClass: 'S',
      weightG: 1000,
      categoryName: expect.any(String) as unknown,
      description: 'Three books',
      fragile: true,
      originCityId: a,
      destinationCityId: b,
      pickupStop: expect.objectContaining({ stopId: t.stops[0], haltMinutes: 3 }) as unknown,
      deliveryStop: expect.objectContaining({ stopId: t.stops[1] }) as unknown,
      windowStart: at(12 * HOUR).toISOString(),
      windowEnd: at(3 * DAY).toISOString(),
      declaredValueBand: 'UP_TO_2500',
      paymentMethod: 'ONLINE',
      shortHalt: true,
      sender: {
        firstName: 'Kiran',
        lastNameInitial: 'V',
        kycVerified: true,
        ratingAvg: 4,
        ratingCount: 1,
        reliabilityMarks: 0,
      },
      earningPaise: earning.earningPaise,
      etaAt: at(DAY + 4 * HOUR).toISOString(),
      liveBooking: null,
    });
    expect(body.items[1]).toMatchObject({
      declaredValueBand: 'UP_TO_1000',
      liveBooking: { id: requested.id, status: 'REQUESTED' },
    });
    const keys = JSON.stringify(body).match(/"[a-zA-Z]+":/g) ?? [];
    for (const forbidden of [/phone/i, /recipient/i, /lastName"/, /declaredValuePaise/, /pnr/i]) {
      expect(keys.filter((k) => forbidden.test(k))).toEqual([]);
    }
    // ?resultKey= (OP-18).
    const one = await openParcels(
      traveler,
      t.id,
      `?resultKey=${p2}.${t.stops[0] ?? ''}.${t.stops[1] ?? ''}`,
    );
    expect(one.items.map((i) => i.shipmentId)).toEqual([p2]);
    // Opting in to cash shows the cash parcel (the trip offers cash).
    await owner.query(`UPDATE app.rte_trip SET cash_enabled = true WHERE id = $1`, [t.id]);
    await cashOptIn(traveler);
    expect((await openParcels(traveler, t.id)).items).toHaveLength(3);

    await get(sender, `/trips/${t.id}/open-parcels`).expect(404);
    await get(traveler, `/trips/${randomUUID()}/open-parcels`).expect(404);
    const draft = await rows.trip(owner, traveler);
    expect(await openParcels(traveler, draft)).toEqual({
      tripStatus: 'DRAFT',
      items: [],
      nextCursor: null,
    });
  });

  it('T-MTC-11 (rate limit): both lists share the bucket match:user (MATCH_RATE_LIMIT, 60 per minute) → RATE_LIMITED', async () => {
    const [a, b] = await corridor();
    const sender = await user({ signedIn: true });
    const p = await parcel(sender, a, b);
    for (let i = 0; i < 60; i++) await matches(sender, p);
    const res = await get(sender, `/shipments/${p}/matches`);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ code: 'RATE_LIMITED' });
    clock.advance(MINUTE);
    await matches(sender, p);
  });
});

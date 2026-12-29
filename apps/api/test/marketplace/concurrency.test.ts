// The concurrency suite and the P4 exit race (Plan P4-10; marketplace spec §6, §7, §9, §12, §20; BOOK-002, BR-07,
// PD-25; arch §7.2, §7.3): T-CON-01 (accept vs the sender's parcel withdraw, the initiator's withdraw and
// `access.restrict`), T-CON-02 (request accept and offer accept on one parcel), the P4 exit criterion ("two testers race
// to accept one parcel — exactly one wins") over HTTP, and a 200-iteration race loop over every P4 flow that meets an
// accept: parcel withdraw and cancel, request and offer withdraw, restriction, trip cancel and material edit (P4-11),
// AAP cancel (P4-08) freeing capacity or custody headroom, request vs offer, two accepts for one slot and two accepts
// over one traveler's custody cap. Each race has exactly the outcomes the spec allows, the rows agree with the winner,
// and no transaction deadlocks: the HTTP app's `Db` runs with `maxRetries: 0`, so a deadlock (40P01) that the kernel
// would silently retry fails the test instead. The HTTP part signs users in (WhatsApp code, fake adapter); the loop
// calls the same use cases directly on rows inserted by the owner, which keeps 200 iterations fast enough for CI.
// The cascade that follows a restriction runs on the test worker. Fixtures follow accept.test.ts. The file ends with the
// integration part of T-BKG-14 (the booking state machine) over every booking the suite wrote.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import {
  type Actor,
  BOOKING_AGGREGATE,
  type BookingStatus,
  isBookingTransition,
  LEGAL_DOCUMENTS,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { AccessAccounts } from '../../src/modules/access/contracts/index.js';
import { BookingAcceptance } from '../../src/modules/marketplace/booking/application/accept.js';
import { BookingRecords } from '../../src/modules/marketplace/booking/application/booking-records.js';
import { BookingCancellation } from '../../src/modules/marketplace/booking/application/cancel.js';
import { TripParcelChanges } from '../../src/modules/marketplace/booking/application/changes.js';
import { BookingRequests } from '../../src/modules/marketplace/booking/application/requests.js';
import { BookingResponses } from '../../src/modules/marketplace/booking/application/responses.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Db } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
/** Iterations of the race loop (spec §20 T-CON-01: "no deadlock in 200 iterations"). */
const ITERATIONS = 200;

type Body = Record<string, unknown>;
type Res = { status: number; body: unknown };
interface Trip {
  id: string;
  pickup: string;
  delivery: string;
  traveler: string;
}
/** A use case's result: OK or the DomainError code. Anything else (deadlock, lock timeout, bug) is thrown. */
type Outcome = string;

describe('concurrency suite and the P4 exit race (P4-10)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let worker: TestWorker;
  let server: Parameters<typeof request>[0];
  let category: string;
  let pricePaise: number;
  const clock = new TestClock('2026-12-29T00:00:00Z');
  const messaging = new FakeMessagingAdapter();
  const tokens = new Map<string, string>();
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- rows ------------------------------------------------------------------------------------------------
  let phoneSeq = 0;
  /** Signs a new user in with an OTP (the session the routes need); returns the user id. */
  const signIn = async (): Promise<string> => {
    clock.advance(31_000); // OTP resend cool-down
    const phone = `+9195${String(++phoneSeq).padStart(8, '0')}`;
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
    const { sub } = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { sub: string };
    tokens.set(sub, token);
    return sub;
  };
  let nameSeq = 0;
  /**
   * An ACTIVE user with a profile and a VERIFIED KYC record; a Travel Partner profile (the row the accept locks) when
   * `traveler`; signed in (HTTP) when `signedIn`, else a plain row (the loop calls the use cases directly).
   */
  const party = async (traveler: boolean, signedIn = false): Promise<string> => {
    const id = signedIn ? await signIn() : await rows.user(owner, { status: 'ACTIVE' });
    await owner.query(
      `INSERT INTO app.usr_profile (user_id, updated_at, display_first_name, last_name_initial)
       VALUES ($1, $2, $3, 'V')
       ON CONFLICT (user_id) DO UPDATE SET display_first_name = $3, last_name_initial = 'V'`,
      [id, clock.now(), `Ravi${String(++nameSeq)}`],
    );
    await owner.query(`DELETE FROM app.kyc_record WHERE user_id = $1`, [id]);
    await insertRow(owner, 'kyc_record', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: id,
      status: 'VERIFIED',
      verified_at: clock.now(),
    });
    if (traveler) {
      await insertRow(owner, 'trv_traveler_profile', {
        user_id: id,
        updated_at: clock.now(),
        cash_opt_in: false,
      });
    }
    return id;
  };
  /** Two new cities and a public bus stand in each. */
  const corridor = async () => {
    const a = await rows.city(owner);
    const b = await rows.city(owner);
    const stand = (city: string) =>
      rows.place(owner, city, {
        type: 'BUS_STAND',
        name: `Stand ${randomUUID().slice(0, 8)}`,
        is_public: true,
      });
    return { a, b, pa: await stand(a), pb: await stand(b) };
  };
  type Corridor = Awaited<ReturnType<typeof corridor>>;
  /** A PUBLISHED BUS trip of `traveler`: departs +1 day from A, arrives 4 h later at B (190 km); S slots as given. */
  const trip = async (c: Corridor, traveler: string, slotsS = 2): Promise<Trip> => {
    const id = await rows.trip(owner, traveler, {
      mode: 'BUS',
      status: 'PUBLISHED',
      travel_date: at(DAY).toISOString().slice(0, 10),
      first_departure_at: at(DAY),
      last_arrival_at: at(DAY + 4 * HOUR),
      cash_enabled: false,
      published_at: at(-HOUR),
    });
    const stop = (place: string, seq: number, when: Record<string, unknown>, cum: number) =>
      rows.stop(owner, id, place, {
        seq,
        sched_arrival: null,
        sched_departure: null,
        est_arrival: null,
        est_departure: null,
        halt_minutes: 10,
        cum_distance_m: cum,
        distance_source: seq === 0 ? 'SCHEDULE' : 'ROUTING',
        ...when,
      });
    const pickup = await stop(
      c.pa,
      0,
      { sched_arrival: at(DAY - 10 * MINUTE), sched_departure: at(DAY) },
      0,
    );
    const delivery = await stop(
      c.pb,
      1,
      { sched_arrival: at(DAY + 4 * HOUR), sched_departure: at(DAY + 4 * HOUR + 10 * MINUTE) },
      190_000,
    );
    await insertRow(owner, 'rte_trip_weight', {
      trip_id: id,
      weight_cap_g: 15_000,
      weight_used_g: 0,
    });
    for (const size of ['S', 'M', 'L'] as const) {
      await insertRow(owner, 'rte_trip_capacity', {
        trip_id: id,
        size_class: size,
        slots_total: size === 'S' ? slotsS : size === 'M' ? 2 : 0,
        slots_used: 0,
      });
    }
    return { id, pickup, delivery, traveler };
  };
  /** An OPEN parcel A → B, window +12 h … +3 days, S, 1 kg, ONLINE, declared ₹1,000 unless given. */
  const parcel = (c: Corridor, sender: string, declaredPaise = 100_000): Promise<string> =>
    rows.shipment(owner, sender, {
      ...publishedShipment(c.a, c.b, category),
      size_class: 'S',
      weight_g: 1000,
      declared_value_paise: declaredPaise,
      window_start: at(12 * HOUR),
      window_end: at(3 * DAY),
      published_at: at(-HOUR),
      expires_at: at(3 * DAY),
    });
  const one = async <T>(sql: string, params: unknown[]): Promise<T> =>
    (await owner.query(sql, params)).rows[0] as T;
  const bookingRow = (id: string) =>
    one<{ status: string; cancel_reason: string | null }>(
      `SELECT status, cancel_reason FROM app.bkg_booking WHERE id = $1`,
      [id],
    );
  const shipmentStatus = async (id: string) =>
    (await one<{ status: string }>(`SELECT status FROM app.shp_shipment WHERE id = $1`, [id]))
      .status;
  const tripStatus = async (id: string) =>
    (await one<{ status: string }>(`SELECT status FROM app.rte_trip WHERE id = $1`, [id])).status;
  const slotsUsed = async (tripId: string) =>
    (
      await one<{ slots_used: number }>(
        `SELECT slots_used FROM app.rte_trip_capacity WHERE trip_id = $1 AND size_class = 'S'`,
        [tripId],
      )
    ).slots_used;
  const exposure = async (travelerId: string) =>
    Number(
      (
        await one<{ exposure_paise: string } | undefined>(
          `SELECT exposure_paise::text FROM app.bkg_v_traveler_exposure WHERE traveler_id = $1`,
          [travelerId],
        )
      )?.exposure_paise ?? 0,
    );

  // --- HTTP ------------------------------------------------------------------------------------------------
  const post = (userId: string, path: string, body: Body = {}) =>
    request(server)
      .post(`/api/v1${path}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const ok = (res: Res, status = 201): Body & { id: string; status: string } => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body as Body & { id: string; status: string };
  };
  const codeOf = (res: Res): string =>
    res.status === 200 || res.status === 201 ? 'OK' : String((res.body as Body)['code']);
  const httpRequest = async (sender: string, p: string, t: Trip) =>
    ok(
      await post(sender, '/bookings', {
        shipmentId: p,
        tripId: t.id,
        pickupStopId: t.pickup,
        deliveryStopId: t.delivery,
        expectedPricePaise: pricePaise,
      }),
    );
  const httpOffer = async (t: Trip, p: string) =>
    ok(
      await post(t.traveler, `/trips/${t.id}/offers`, {
        shipmentId: p,
        pickupStopId: t.pickup,
        deliveryStopId: t.delivery,
      }),
    );
  const httpAccept = (userId: string, bookingId: string) =>
    post(userId, `/bookings/${bookingId}/accept`);

  // --- use cases (the loop) --------------------------------------------------------------------------------
  let acceptance: BookingAcceptance;
  let requests: BookingRequests;
  let responses: BookingResponses;
  let cancellation: BookingCancellation;
  let changes: TripParcelChanges;
  let accounts: AccessAccounts;
  let db: Db;
  /** Runs a use case; a DomainError becomes its code, any other error fails the test. */
  const settle = async (work: () => Promise<unknown>): Promise<Outcome> => {
    try {
      await work();
      return 'OK';
    } catch (error) {
      if (error instanceof DomainError) return error.code;
      throw error;
    }
  };
  /**
   * Both commands at once; their outcomes in order. The second starts after a random 0–20 ms, so that the accept
   * (the first, with the longer preamble: switches, users, profile) wins some races and loses others.
   */
  const race = (a: () => Promise<unknown>, b: () => Promise<unknown>) =>
    Promise.all([settle(a), sleep(Math.random() * 20).then(() => settle(b))]);
  const req = async (sender: string, p: string, t: Trip): Promise<string> =>
    (
      await requests.request(sender, {
        shipmentId: p,
        tripId: t.id,
        pickupStopId: t.pickup,
        deliveryStopId: t.delivery,
        expectedPricePaise: pricePaise,
      })
    ).id;
  const off = async (t: Trip, p: string): Promise<string> =>
    (
      await requests.offer(t.traveler, t.id, {
        shipmentId: p,
        pickupStopId: t.pickup,
        deliveryStopId: t.delivery,
      })
    ).id;
  const acc = (userId: string, bookingId: string) => () => acceptance.accept(userId, bookingId, {});
  const restrict = (userId: string) => () =>
    db.tx(() => accounts.restrict(userId, 'RELIABILITY', SYSTEM));

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    category = (
      await owner.query<{ id: string }>(
        `SELECT id::text FROM app.shp_category WHERE code = 'BOOKS_STATIONERY'`,
      )
    ).rows[0]?.id as string;
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
    });
    await worker.drain(['shipments']); // price-config projection (shipments OP-10)
    // No deadlock retries in the HTTP app: a 40P01 surfaces as an error instead of being retried (arch §7.2).
    db = new Db({ url: database.urls.api, poolMax: 8, maxRetries: 0 });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
      overrides: [{ provide: Db, useValue: db }],
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    acceptance = app.get(BookingAcceptance);
    requests = app.get(BookingRequests);
    responses = app.get(BookingResponses);
    cancellation = app.get(BookingCancellation);
    changes = app.get(TripParcelChanges);
    accounts = app.get(AccessAccounts);
    // The leg price of every trip here (190 km, S, ONLINE) as the sender's match list shows it.
    const c = await corridor();
    const sender = await party(false, true);
    const p = await parcel(c, sender);
    const t = await trip(c, await party(true));
    const res = await request(server)
      .get(`/api/v1/shipments/${p}/matches?resultKey=${t.id}.${t.pickup}.${t.delivery}`)
      .set('Authorization', `Bearer ${tokens.get(sender) ?? 'none'}`)
      .expect(200);
    pricePaise = (res.body as { items: { pricePaise: number }[] }).items[0]?.pricePaise as number;
    expect(pricePaise).toBeGreaterThan(0);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await db.onModuleDestroy(); // a no-op when Nest already closed the overriding pool
    await worker.close();
    await owner.end();
    await database.stop();
  });

  // --- the P4 exit criterion over HTTP ---------------------------------------------------------------------

  it('P4 exit (T-ACC-01, T-CON-02): two signed-in travelers race POST /bookings/{id}/accept on one parcel, five rounds → each round exactly one 200 (ACCEPTED_AWAITING_PAYMENT), the other 409 ALREADY_BOOKED; parcel LOCKED, one slot reserved', async () => {
    for (let round = 0; round < 5; round++) {
      const c = await corridor();
      const sender = await party(false, true);
      const t1 = await trip(c, await party(true, true));
      const t2 = await trip(c, await party(true, true));
      const p = await parcel(c, sender);
      const r1 = await httpRequest(sender, p, t1);
      const r2 = await httpRequest(sender, p, t2);
      const results = await Promise.all([
        httpAccept(t1.traveler, r1.id),
        httpAccept(t2.traveler, r2.id),
      ]);
      const summary = JSON.stringify(results.map((r) => [r.status, r.body as unknown]));
      expect(results.map((r) => r.status).sort(), summary).toEqual([200, 409]);
      const winner = results.find((r) => r.status === 200)?.body as { id: string; status: string };
      const loser = results.find((r) => r.status === 409);
      expect(winner.status).toBe('ACCEPTED_AWAITING_PAYMENT');
      expect(loser?.body).toMatchObject({ code: 'ALREADY_BOOKED' });
      const loserId = winner.id === r1.id ? r2.id : r1.id;
      expect(await bookingRow(loserId)).toEqual({
        status: 'CANCELLED_BY_SYSTEM',
        cancel_reason: 'ANOTHER_ACCEPTED',
      });
      expect(await shipmentStatus(p)).toBe('LOCKED');
      expect((await slotsUsed(t1.id)) + (await slotsUsed(t2.id))).toBe(1);
    }
  });

  it('T-CON-02 (HTTP): the traveler accepts the request and the sender accepts an offer for the same parcel in parallel, three rounds → one 200, the other 409 ALREADY_BOOKED; exactly one live booking', async () => {
    for (let round = 0; round < 3; round++) {
      const c = await corridor();
      const sender = await party(false, true);
      const t1 = await trip(c, await party(true, true));
      const t2 = await trip(c, await party(true, true));
      const p = await parcel(c, sender);
      const r1 = await httpRequest(sender, p, t1);
      const o2 = await httpOffer(t2, p);
      const results = await Promise.all([
        httpAccept(t1.traveler, r1.id),
        httpAccept(sender, o2.id),
      ]);
      expect(
        results.map(codeOf).sort(),
        JSON.stringify(results.map((r) => r.body as unknown)),
      ).toEqual(['ALREADY_BOOKED', 'OK']);
      const statuses = [(await bookingRow(r1.id)).status, (await bookingRow(o2.id)).status];
      expect(statuses.sort()).toEqual(['ACCEPTED_AWAITING_PAYMENT', 'CANCELLED_BY_SYSTEM']);
      expect(await shipmentStatus(p)).toBe('LOCKED');
    }
  });

  it('T-CON-01 (HTTP): accept vs the sender’s parcel withdraw → accepted then withdraw 409 STATE_CONFLICT, or withdrawn then accept 409 STATE_CONFLICT; accept vs the sender withdrawing the request → one wins; accept vs access.restrict of the traveler → accepted (the cascade then cancels the AAP) or 403 ACCOUNT_RESTRICTED', async () => {
    // Parcel withdraw.
    {
      const c = await corridor();
      const sender = await party(false, true);
      const t = await trip(c, await party(true, true));
      const p = await parcel(c, sender);
      const r = await httpRequest(sender, p, t);
      const results = await Promise.all([
        httpAccept(t.traveler, r.id),
        post(sender, `/shipments/${p}/withdraw`),
      ]);
      const codes = results.map(codeOf);
      expect([
        ['OK', 'STATE_CONFLICT'],
        ['STATE_CONFLICT', 'OK'],
      ]).toContainEqual(codes);
      for (const res of results) expect([200, 201, 409]).toContain(res.status);
      expect(await shipmentStatus(p)).toBe(codes[0] === 'OK' ? 'LOCKED' : 'DRAFT');
    }
    // The initiator (sender) withdraws the request.
    {
      const c = await corridor();
      const sender = await party(false, true);
      const t = await trip(c, await party(true, true));
      const p = await parcel(c, sender);
      const r = await httpRequest(sender, p, t);
      const results = await Promise.all([
        httpAccept(t.traveler, r.id),
        post(sender, `/bookings/${r.id}/withdraw`),
      ]);
      const codes = results.map(codeOf);
      expect([
        ['OK', 'CANCEL_NOT_ALLOWED'],
        ['STATE_CONFLICT', 'OK'],
      ]).toContainEqual(codes);
      expect((await bookingRow(r.id)).status).toBe(
        codes[0] === 'OK' ? 'ACCEPTED_AWAITING_PAYMENT' : 'CANCELLED_BY_SENDER',
      );
    }
    // access.restrict of the traveler while the traveler accepts.
    {
      const c = await corridor();
      const sender = await party(false, true);
      const t = await trip(c, await party(true, true));
      const p = await parcel(c, sender);
      const r = await httpRequest(sender, p, t);
      const [res, restricted] = await Promise.all([
        httpAccept(t.traveler, r.id),
        settle(restrict(t.traveler)),
      ]);
      expect(restricted).toBe('OK');
      expect(['OK', 'ACCOUNT_RESTRICTED']).toContain(codeOf(res));
      if (codeOf(res) === 'ACCOUNT_RESTRICTED') {
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({ restrictionReasons: ['RELIABILITY'] });
      } else {
        expect((await bookingRow(r.id)).status).toBe('ACCEPTED_AWAITING_PAYMENT');
      }
      await worker.drain(['marketplace']);
      expect(await bookingRow(r.id)).toEqual({
        status: 'CANCELLED_BY_SYSTEM',
        cancel_reason: 'ACCOUNT_RESTRICTED',
      });
      expect(await slotsUsed(t.id)).toBe(0);
      expect(await tripStatus(t.id)).toBe('WITHDRAWN');
    }
  });

  // --- the race loop ---------------------------------------------------------------------------------------

  it(`T-CON-01, T-CON-02 and the P4-10 races, ${String(ITERATIONS)} iterations: accept vs parcel withdraw / parcel cancel / request or offer withdraw / access.restrict / trip cancel / material trip edit / AAP cancel (capacity, custody cap incl. AAP); request vs offer accept; two accepts for one slot; two accepts over one traveler’s cap → only the allowed outcomes, rows agree, no deadlock`, async () => {
    const started = performance.now();
    const c = await corridor();
    const tally = new Map<string, number>();
    const note = (scenario: string, outcomes: Outcome[]) => {
      const key = `${scenario}: ${outcomes.join(' / ')}`;
      tally.set(key, (tally.get(key) ?? 0) + 1);
    };
    /** AAP bookings accepted by a traveler restricted in the same race: the cascade must cancel each. */
    const acceptedThenRestricted: { bookingId: string; tripId: string }[] = [];
    const scenarios: ((i: number) => Promise<void>)[] = [
      // 0. T-CON-01: accept vs the sender's parcel withdraw (P4-11 §9.3).
      async () => {
        const sender = await party(false);
        const t = await trip(c, await party(true));
        const p = await parcel(c, sender);
        const r = await req(sender, p, t);
        const out = await race(acc(t.traveler, r), () => changes.withdrawParcel(sender, p));
        note('accept vs parcel withdraw', out);
        expect([
          ['OK', 'STATE_CONFLICT'],
          ['STATE_CONFLICT', 'OK'],
        ]).toContainEqual(out);
        if (out[0] === 'OK') {
          expect((await bookingRow(r)).status).toBe('ACCEPTED_AWAITING_PAYMENT');
          expect(await shipmentStatus(p)).toBe('LOCKED');
          expect(await slotsUsed(t.id)).toBe(1);
        } else {
          expect(await bookingRow(r)).toEqual({
            status: 'CANCELLED_BY_SYSTEM',
            cancel_reason: 'PARCEL_WITHDRAWN',
          });
          expect(await shipmentStatus(p)).toBe('DRAFT');
          expect(await slotsUsed(t.id)).toBe(0);
        }
      },
      // 1. T-CON-01: accept vs the initiator's withdraw (the sender's request, or the traveler's offer).
      async (i) => {
        const sender = await party(false);
        const t = await trip(c, await party(true));
        const p = await parcel(c, sender);
        const viaOffer = Math.floor(i / 10) % 2 === 1;
        const id = viaOffer ? await off(t, p) : await req(sender, p, t);
        const [initiator, receiver] = viaOffer ? [t.traveler, sender] : [sender, t.traveler];
        const out = await race(acc(receiver, id), () => responses.withdraw(initiator, id));
        note(`accept vs ${viaOffer ? 'offer' : 'request'} withdraw`, out);
        expect([
          ['OK', 'CANCEL_NOT_ALLOWED'],
          ['STATE_CONFLICT', 'OK'],
        ]).toContainEqual(out);
        const withdrawn = viaOffer ? 'CANCELLED_BY_TRAVELER' : 'CANCELLED_BY_SENDER';
        expect((await bookingRow(id)).status).toBe(
          out[0] === 'OK' ? 'ACCEPTED_AWAITING_PAYMENT' : withdrawn,
        );
        expect(await shipmentStatus(p)).toBe(out[0] === 'OK' ? 'LOCKED' : 'OPEN');
      },
      // 2. T-CON-01: accept vs access.restrict of the traveler (the cascade runs after the loop).
      async () => {
        const sender = await party(false);
        const t = await trip(c, await party(true));
        const p = await parcel(c, sender);
        const r = await req(sender, p, t);
        const out = await race(acc(t.traveler, r), restrict(t.traveler));
        note('accept vs restrict', out);
        expect([
          ['OK', 'OK'],
          ['ACCOUNT_RESTRICTED', 'OK'],
        ]).toContainEqual(out);
        if (out[0] === 'OK') {
          expect((await bookingRow(r)).status).toBe('ACCEPTED_AWAITING_PAYMENT');
          acceptedThenRestricted.push({ bookingId: r, tripId: t.id });
        } else {
          expect((await bookingRow(r)).status).toBe('REQUESTED'); // the cascade cancels it
        }
      },
      // 3. T-CON-02: request accept (traveler) vs offer accept (sender) on one parcel.
      async () => {
        const sender = await party(false);
        const t1 = await trip(c, await party(true));
        const t2 = await trip(c, await party(true));
        const p = await parcel(c, sender);
        const r1 = await req(sender, p, t1);
        const o2 = await off(t2, p);
        const out = await race(acc(t1.traveler, r1), acc(sender, o2));
        note('request accept vs offer accept', out);
        expect([...out].sort()).toEqual(['ALREADY_BOOKED', 'OK']);
        const [winner, loser] = out[0] === 'OK' ? [r1, o2] : [o2, r1];
        expect((await bookingRow(winner)).status).toBe('ACCEPTED_AWAITING_PAYMENT');
        expect(await bookingRow(loser)).toEqual({
          status: 'CANCELLED_BY_SYSTEM',
          cancel_reason: 'ANOTHER_ACCEPTED',
        });
        expect(await shipmentStatus(p)).toBe('LOCKED');
        expect((await slotsUsed(t1.id)) + (await slotsUsed(t2.id))).toBe(1);
      },
      // 4. P4-08 AAP cancel vs accept on the trip's only S slot: the accept wins the freed slot or CAPACITY_UNAVAILABLE.
      async () => {
        const t = await trip(c, await party(true), 1);
        const s1 = await party(false);
        const s2 = await party(false);
        const p1 = await parcel(c, s1);
        const p2 = await parcel(c, s2);
        const r1 = await req(s1, p1, t);
        const r2 = await req(s2, p2, t);
        await acc(t.traveler, r1)();
        const out = await race(() => cancellation.cancel(s1, r1), acc(t.traveler, r2));
        note('AAP cancel vs accept (capacity)', out);
        expect(out[0]).toBe('OK');
        expect(['OK', 'CAPACITY_UNAVAILABLE']).toContain(out[1]);
        expect((await bookingRow(r1)).status).toBe('CANCELLED_BY_SENDER');
        expect(await slotsUsed(t.id)).toBe(out[1] === 'OK' ? 1 : 0);
        expect(await shipmentStatus(p1)).toBe('OPEN');
      },
      // 5. P4-08 AAP cancel vs accept over the custody cap (AAP counts, PD-25): ₹4,500 AAP + ₹1,000 > ₹5,000 tier.
      async () => {
        const traveler = await party(true);
        const t = await trip(c, traveler);
        const s1 = await party(false);
        const s2 = await party(false);
        const p1 = await parcel(c, s1, 450_000);
        const p2 = await parcel(c, s2, 100_000);
        const r1 = await req(s1, p1, t);
        const r2 = await req(s2, p2, t);
        await acc(traveler, r1)();
        const out = await race(() => cancellation.cancel(s1, r1), acc(traveler, r2));
        note('AAP cancel vs accept (custody cap)', out);
        expect(out[0]).toBe('OK');
        expect(['OK', 'CUSTODY_CAP_REACHED']).toContain(out[1]);
        expect(await exposure(traveler)).toBe(out[1] === 'OK' ? 100_000 : 0);
      },
      // 6. P4-11 trip cancel vs accept: accepted then CANCEL_NOT_ALLOWED (OP-15), or cancelled then STATE_CONFLICT.
      async () => {
        const sender = await party(false);
        const t = await trip(c, await party(true));
        const p = await parcel(c, sender);
        const r = await req(sender, p, t);
        const out = await race(acc(t.traveler, r), () =>
          changes.cancelTrip(t.traveler, t.id, 'PLANS_CHANGED', undefined),
        );
        note('accept vs trip cancel', out);
        expect([
          ['OK', 'CANCEL_NOT_ALLOWED'],
          ['STATE_CONFLICT', 'OK'],
        ]).toContainEqual(out);
        if (out[0] === 'OK') {
          expect(await tripStatus(t.id)).toBe('PUBLISHED');
          expect(await slotsUsed(t.id)).toBe(1);
        } else {
          expect(await tripStatus(t.id)).toBe('CANCELLED');
          expect(await bookingRow(r)).toEqual({
            status: 'CANCELLED_BY_SYSTEM',
            cancel_reason: 'TRIP_CANCELLED',
          });
          expect(await shipmentStatus(p)).toBe('OPEN');
        }
      },
      // 7. P4-11 parcel cancel vs accept: accepted then CANCEL_NOT_ALLOWED, or cancelled then STATE_CONFLICT.
      async () => {
        const sender = await party(false);
        const t = await trip(c, await party(true));
        const p = await parcel(c, sender);
        const r = await req(sender, p, t);
        const out = await race(acc(t.traveler, r), () => changes.cancelParcel(sender, p));
        note('accept vs parcel cancel', out);
        expect([
          ['OK', 'CANCEL_NOT_ALLOWED'],
          ['STATE_CONFLICT', 'OK'],
        ]).toContainEqual(out);
        expect(await shipmentStatus(p)).toBe(out[0] === 'OK' ? 'LOCKED' : 'CANCELLED');
        if (out[0] !== 'OK') {
          expect(await bookingRow(r)).toEqual({
            status: 'CANCELLED_BY_SYSTEM',
            cancel_reason: 'PARCEL_CANCELLED',
          });
        }
      },
      // 8. P4-11 material trip edit (bus seat, a ticket field) vs accept: accepted then TRIP_LOCKED, or edited
      // (REQUESTED → TRIP_CHANGED) then STATE_CONFLICT.
      async (i) => {
        const sender = await party(false);
        const t = await trip(c, await party(true));
        const p = await parcel(c, sender);
        const r = await req(sender, p, t);
        const out = await race(acc(t.traveler, r), () =>
          changes.editTrip(t.traveler, t.id, { coach: 'B2', seat: `S${String(i)}` }),
        );
        note('accept vs material trip edit', out);
        expect([
          ['OK', 'TRIP_LOCKED'],
          ['STATE_CONFLICT', 'OK'],
        ]).toContainEqual(out);
        if (out[0] === 'OK') {
          expect(await tripStatus(t.id)).toBe('PUBLISHED');
        } else {
          expect(await bookingRow(r)).toEqual({
            status: 'CANCELLED_BY_SYSTEM',
            cancel_reason: 'TRIP_CHANGED',
          });
        }
      },
      // 9. Capacity race (one S slot, two parcels) or one traveler's two accepts over the custody cap.
      async (i) => {
        const capRace = Math.floor(i / 10) % 2 === 1;
        const traveler = await party(true);
        const t = await trip(c, traveler, capRace ? 2 : 1);
        const s1 = await party(false);
        const s2 = await party(false);
        const value = capRace ? 300_000 : 100_000;
        const p1 = await parcel(c, s1, value);
        const p2 = await parcel(c, s2, value);
        const r1 = await req(s1, p1, t);
        const r2 = await req(s2, p2, t);
        const out = await race(acc(traveler, r1), acc(traveler, r2));
        const loss = capRace ? 'CUSTODY_CAP_REACHED' : 'CAPACITY_UNAVAILABLE';
        note(capRace ? 'two accepts over the custody cap' : 'two accepts for one slot', out);
        expect([...out].sort()).toEqual([loss, 'OK']);
        expect(await slotsUsed(t.id)).toBe(1);
        expect(await exposure(traveler)).toBe(value);
      },
    ];
    for (let i = 0; i < ITERATIONS; i++) {
      await (scenarios[i % scenarios.length] as (i: number) => Promise<void>)(i);
    }
    // The cascade after each restriction cancels the AAP bookings that won their race (spec §12, AUTH-005 AC 6).
    await worker.drain(['marketplace']);
    for (const { bookingId, tripId } of acceptedThenRestricted) {
      expect(await bookingRow(bookingId)).toEqual({
        status: 'CANCELLED_BY_SYSTEM',
        cancel_reason: 'ACCOUNT_RESTRICTED',
      });
      expect(await slotsUsed(tripId)).toBe(0);
    }
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    const lines = [...tally.entries()].sort().map(([k, n]) => `  ${k} × ${String(n)}`);
    process.stdout.write(
      `T-CON race loop: ${String(ITERATIONS)} iterations in ${seconds} s\n${lines.join('\n')}\n`,
    );
  }, 300_000);
  // --- the state machine over everything above ---------------------------------------------------------------

  it('T-BKG-14 (Int): after the suite every booking has one bkg_state_event per status change and one booking outbox row per state event (online flows); every pair is in BOOKING_TRANSITIONS; a pair outside it is refused and a stale row is STATE_CONFLICT', async () => {
    const events = (
      await owner.query<{
        id: string;
        from_status: BookingStatus | null;
        to_status: BookingStatus;
      }>(
        `SELECT aggregate_id::text AS id, from_status, to_status FROM app.bkg_state_event
          WHERE aggregate_type = $1`,
        [BOOKING_AGGREGATE],
      )
    ).rows;
    const outbox = (
      await owner.query<{ id: string }>(
        `SELECT aggregate_id::text AS id FROM app.plt_outbox
          WHERE aggregate_type = $1 AND event_name LIKE 'marketplace.booking.%'`,
        [BOOKING_AGGREGATE],
      )
    ).rows;
    const count = (list: { id: string }[]) => {
      const n = new Map<string, number>();
      for (const { id } of list) n.set(id, (n.get(id) ?? 0) + 1);
      return n;
    };
    expect(events.length).toBeGreaterThan(ITERATIONS);
    expect(count(outbox)).toEqual(count(events));
    const pairs = new Set<string>();
    for (const e of events) {
      if (e.from_status === null) expect(['REQUESTED', 'OFFERED']).toContain(e.to_status);
      else
        expect(
          isBookingTransition(e.from_status, e.to_status),
          `${e.from_status} → ${e.to_status}`,
        ).toBe(true);
      pairs.add(`${e.from_status ?? 'NONE'} → ${e.to_status}`);
    }
    for (const pair of [
      'REQUESTED → ACCEPTED_AWAITING_PAYMENT',
      'OFFERED → ACCEPTED_AWAITING_PAYMENT',
      'REQUESTED → CANCELLED_BY_SYSTEM',
      'OFFERED → CANCELLED_BY_SYSTEM',
      'REQUESTED → CANCELLED_BY_SENDER',
      'OFFERED → CANCELLED_BY_TRAVELER',
      'ACCEPTED_AWAITING_PAYMENT → CANCELLED_BY_SENDER',
      'ACCEPTED_AWAITING_PAYMENT → CANCELLED_BY_SYSTEM',
    ]) {
      expect(pairs).toContain(pair);
    }
    // A pair outside the table is a programming error; a row changed meanwhile → STATE_CONFLICT. Nothing is written.
    const c = await corridor();
    const sender = await party(false);
    const t = await trip(c, await party(true));
    const r = await req(sender, await parcel(c, sender), t);
    const records = app.get(BookingRecords);
    const row = await records.row(r);
    const before = (
      await owner.query('SELECT 1 FROM app.bkg_state_event WHERE aggregate_id = $1', [r])
    ).rowCount;
    await expect(
      db.tx(() => records.transition(row, 'CANCELLED_BY_TRAVELER', 'TEST', SYSTEM)),
    ).rejects.toThrow('not in BOOKING_TRANSITIONS');
    await owner.query(`UPDATE app.bkg_booking SET status = 'REJECTED' WHERE id = $1`, [r]);
    await expect(
      db.tx(() => records.transition(row, 'EXPIRED', 'TEST', SYSTEM)),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT', extra: { currentStatus: 'REJECTED' } });
    expect(
      (await owner.query('SELECT 1 FROM app.bkg_state_event WHERE aggregate_id = $1', [r]))
        .rowCount,
    ).toBe(before);
  });
});

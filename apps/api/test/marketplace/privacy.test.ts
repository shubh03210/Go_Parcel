// The marketplace privacy scan T-PRV-01 (marketplace spec §13.2, §17, §20; BR-27; Database Schema §2; Architecture
// §7.5): every marketplace route is called over HTTP by each party it serves, and every response body, every outbox
// event payload written meanwhile and every comms notification's params are scanned for distinctive sentinel values
// (phones, full names, PNR, coach, seat, recipient name and phone, emergency contact) and for forbidden key names.
// The sensitive values are written with the real crypto (sign-in phones, the trip PATCH for coach/seat/PNR, the
// kernel `Crypto` with each column's context for KYC legal names, recipients and emergency contacts), so the readers
// could decrypt them if they tried. The route list comes from the OpenAPI document (tag `marketplace`) and the test
// fails if one of them was not exercised, so a new route cannot escape the scan. Allowed (§13.2): first name, last
// name initial, KYC badge; the trip owner's own trip body carries the owner's coach and seat (never the PNR).
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENTS, SHORT_CODE_ALPHABET } from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import { codeAad } from '../../src/modules/custody/application/handover-codes.js';
import { CustodyDeliveries, CustodyRecipient } from '../../src/modules/custody/contracts/index.js';
import { kycContext } from '../../src/modules/access/application/kyc.js';
import { profileContext } from '../../src/modules/access/application/profile.js';
import { shipmentContext } from '../../src/modules/shipments/shipments/application/shipment-records.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { sha256Hex } from '../../src/platform/files/index.js';
import { Sweep } from '../../src/platform/sweep/index.js';
import {
  OverdueSweeper,
  RevealSweeper,
} from '../../src/modules/custody/application/reveal-alerts.js';
import { buildOpenApiDocument } from '../../src/platform/http/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { InMemoryObjectStorage, jpegBytes } from '../support/in-memory-storage';
import { startMessagingApp } from '../support/messaging-app';
import { fakePaymentAdapter, startPaymentsFake, type PaymentsFake } from '../support/payments';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Sentinels. Coach and seat use letters outside the short-code alphabet (no I, L, O, U), so a booking code can never
// contain them by chance.
const PNR = '8642097531';
const COACH = 'U9L';
const SEAT = 'LU-77';
const RECIPIENT_NAME = 'Rudrani Moonstone';
const RECIPIENT_PHONE = '+919988776655';
const EMERGENCY_NAME = 'Vikramaditya Ironbark';
const EMERGENCY_PHONE = '+919877665544';
interface Person {
  first: string;
  surname: string;
  phone: string;
}
const SENDER: Person = { first: 'Ishaani', surname: 'Brightwater', phone: '+919361728405' };
const TRAVELER: Person = { first: 'Zorawar', surname: 'Quillfeather', phone: '+918372619504' };
const OFFERER: Person = { first: 'Tanvika', surname: 'Stormvale', phone: '+917283610459' };
const PEOPLE = [SENDER, TRAVELER, OFFERER];

/** Values that must never appear in a marketplace response, event payload or notification param. */
const national = (e164: string): string => e164.slice(3);
const SENTINELS: readonly string[] = [
  PNR,
  COACH,
  SEAT,
  RECIPIENT_NAME,
  national(RECIPIENT_PHONE),
  'Moonstone',
  EMERGENCY_NAME,
  'Ironbark',
  national(EMERGENCY_PHONE),
  ...PEOPLE.flatMap((p) => [`${p.first} ${p.surname}`, p.surname, national(p.phone)]),
];
/** Key names that must never appear (camelCase or snake_case); `lastNameInitial` is the allowed initial. */
const FORBIDDEN_KEY =
  /phone|pnr|seat|coach|recipient|full_?name|legal_?name|last_?name(?!_?initial)|emergency|email|^dob$|^pan$/i;
/** The trip owner's own trip body (`PATCH /trips/{id}`, network spec §4.8): own coach and seat, `pnrSet` only. */
const OWN_TRIP_KEYS = new Set(['coach', 'seat', 'seatPosition', 'pnrSet']);
const OWN_TRIP_VALUES = new Set([COACH, SEAT]);

type Body = Record<string, unknown>;

/** Every leak in `value`: a sentinel inside any string, or a forbidden key at any depth. */
function leaks(value: unknown, own = false): string[] {
  const found: string[] = [];
  const walk = (v: unknown, path: string): void => {
    if (typeof v === 'string') {
      for (const s of SENTINELS) {
        if (v.includes(s) && !(own && OWN_TRIP_VALUES.has(s) && v === s)) {
          found.push(`${path}: value contains "${s}"`);
        }
      }
    } else if (typeof v === 'number') {
      walk(String(v), path);
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => {
        walk(x, `${path}[${String(i)}]`);
      });
    } else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (FORBIDDEN_KEY.test(k) && !(own && OWN_TRIP_KEYS.has(k))) {
          found.push(`${path}.${k}: forbidden key`);
        }
        walk(x, `${path}.${k}`);
      }
    }
  };
  walk(value, '$');
  return found;
}

describe('marketplace privacy scan (T-PRV-01)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let crypto: Crypto;
  let category: string;
  let payments: PaymentsFake;
  const clock = new TestClock('2026-12-29T00:00:00Z');
  /** P6-06: evidence photos go to the in-memory store. */
  const storage = new InMemoryObjectStorage(clock);
  const messaging = new FakeMessagingAdapter();
  const tokens = new Map<string, string>();
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- users -----------------------------------------------------------------------------------------------
  /**
   * Signs `person` in with an OTP (the phone is stored by the real access path), then gives them a profile (first
   * name, initial, encrypted emergency contact), a VERIFIED KYC record with the encrypted full legal name and, for a
   * traveler, a Travel Partner profile. Returns the user id.
   */
  const signUp = async (person: Person, traveler: boolean): Promise<string> => {
    clock.advance(31_000); // OTP resend cool-down
    const otp = await request(server)
      .post('/api/v1/auth/otp')
      .send({ phone: person.phone, purpose: 'LOGIN', language: 'en' })
      .expect(200);
    const code = messaging.last()?.code;
    if (code === undefined) throw new Error('no code sent');
    const res = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({
        challengeId: (otp.body as { challengeId: string }).challengeId,
        code,
        phone: person.phone,
        consent: { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current },
      })
      .expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const id = (
      JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        sub: string;
      }
    ).sub;
    tokens.set(id, token);
    const enc = (value: string, context: string) =>
      crypto.encrypt(Buffer.from(value, 'utf8'), context);
    await owner.query(
      `INSERT INTO app.usr_profile (user_id, updated_at, display_first_name, last_name_initial,
                                    emergency_contact_name_enc, emergency_contact_phone_enc)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id) DO UPDATE SET display_first_name = $3, last_name_initial = $4,
         emergency_contact_name_enc = $5, emergency_contact_phone_enc = $6`,
      [
        id,
        clock.now(),
        person.first,
        person.surname.slice(0, 1),
        await enc(EMERGENCY_NAME, profileContext('emergency_contact_name_enc', id)),
        await enc(EMERGENCY_PHONE, profileContext('emergency_contact_phone_enc', id)),
      ],
    );
    await owner.query(`DELETE FROM app.kyc_record WHERE user_id = $1`, [id]);
    const kycId = randomUUID();
    await insertRow(owner, 'kyc_record', {
      id: kycId,
      updated_at: clock.now(),
      user_id: id,
      status: 'VERIFIED',
      verified_at: clock.now(),
      legal_name_enc: await enc(
        `${person.first} ${person.surname}`,
        kycContext('legal_name_enc', kycId),
      ),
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

  // --- trips and parcels (rows, as in bookings.test.ts) ----------------------------------------------------
  interface Trip {
    id: string;
    stops: string[];
    traveler: string;
  }
  /** A trip from `a` (departs +1 day) to `b` (arrives 4 h later, 190 km) with capacity S 2, M 2. */
  const trip = async (
    traveler: string,
    a: string,
    b: string,
    mode: 'TRAIN' | 'BUS',
    status: 'PUBLISHED' | 'DRAFT' = 'PUBLISHED',
  ): Promise<Trip> => {
    const id = await rows.trip(owner, traveler, {
      mode,
      status,
      train_number: mode === 'TRAIN' ? '12345' : null,
      travel_date: at(DAY).toISOString().slice(0, 10),
      first_departure_at: at(DAY),
      last_arrival_at: at(DAY + 4 * HOUR),
      cash_enabled: false,
      published_at: status === 'PUBLISHED' ? at(-HOUR) : null,
    });
    const stops: string[] = [];
    for (const [seq, s] of [
      { city: a, arr: DAY - 10 * MINUTE, dep: DAY, cum: 0 },
      { city: b, arr: DAY + 4 * HOUR, dep: DAY + 4 * HOUR + 10 * MINUTE, cum: 190_000 },
    ].entries()) {
      const place = await rows.place(owner, s.city, {
        type: 'BUS_STAND',
        name: `Stand ${String(seq)} ${randomUUID().slice(0, 4)}`,
        is_public: true,
      });
      stops.push(
        await rows.stop(owner, id, place, {
          seq,
          sched_arrival: at(s.arr),
          sched_departure: at(s.dep),
          halt_minutes: 10,
          cum_distance_m: s.cum,
          distance_source: seq === 0 ? 'SCHEDULE' : 'ROUTING',
        }),
      );
    }
    await insertRow(owner, 'rte_trip_weight', {
      trip_id: id,
      weight_cap_g: 15_000,
      weight_used_g: 0,
    });
    for (const size of ['S', 'M', 'L'] as const) {
      await insertRow(owner, 'rte_trip_capacity', {
        trip_id: id,
        size_class: size,
        slots_total: size === 'L' ? 0 : 2,
        slots_used: 0,
      });
    }
    return { id, stops, traveler };
  };
  /** An OPEN parcel of `sender` from `a` to `b` whose recipient is the sentinel, encrypted as shipments does. */
  const parcel = async (sender: string, a: string, b: string): Promise<string> => {
    const id = randomUUID();
    await rows.shipment(owner, sender, {
      ...publishedShipment(a, b, category),
      id,
      size_class: 'S',
      weight_g: 1000,
      declared_value_paise: 100_000,
      window_start: at(12 * HOUR),
      window_end: at(3 * DAY),
      published_at: at(-HOUR),
      expires_at: at(3 * DAY),
      recipient_name_enc: await crypto.encrypt(
        Buffer.from(RECIPIENT_NAME, 'utf8'),
        shipmentContext('recipient_name_enc', id),
      ),
      recipient_phone_enc: await crypto.encrypt(
        Buffer.from(RECIPIENT_PHONE, 'utf8'),
        shipmentContext('recipient_phone_enc', id),
      ),
      recipient_phone_hmac: crypto.blindIndex('PHONE', RECIPIENT_PHONE),
    });
    return id;
  };

  /**
   * P6-03 handover routes: a CONFIRMED booking inserted as a row on `t` for a new parcel of `sender`, with its delivery
   * created through the custody contract (as the cash accept does) and the plain codes of its stage rounds.
   */
  const confirmedDelivery = async (
    t: Trip,
    sender: string,
    a: string,
    b: string,
    method: 'CASH_PICKUP' | 'ONLINE',
  ): Promise<{ bookingId: string; deliveryId: string }> => {
    const shipmentId = await parcel(sender, a, b);
    await owner.query(`UPDATE app.shp_shipment SET status = 'LOCKED' WHERE id = $1`, [shipmentId]);
    const money = {
      price_paise: 14_900,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
    };
    const leg = {
      shipment_id: shipmentId,
      trip_id: t.id,
      pickup_stop_id: t.stops[0],
      delivery_stop_id: t.stops[1],
    };
    const quoteId = await insertRow(owner, 'prc_quote', {
      id: randomUUID(),
      created_at: clock.now(),
      ...leg,
      distance_m: 190_000,
      distance_source: 'ROUTING',
      band_code: 'B2',
      ...money,
      payment_method: method,
      config_version: 'test',
      valid_until: at(HOUR),
    });
    const bookingId = await insertRow(owner, 'bkg_booking', {
      id: randomUUID(),
      updated_at: clock.now(),
      short_code: `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`,
      ...leg,
      sender_id: sender,
      traveler_id: t.traveler,
      initiator: 'SENDER',
      quote_id: quoteId,
      ...money,
      declared_value_paise: 100_000,
      config_snapshot: JSON.stringify({}),
      payment_method: method,
      status: 'CONFIRMED',
      accepted_at: clock.now(),
      confirmed_at: clock.now(),
    });
    const { deliveryId } = await app.get(Db).tx(() =>
      app.get(CustodyDeliveries, { strict: false }).createDelivery({
        bookingId,
        shipmentId,
        tripId: t.id,
        senderId: sender,
        travelerId: t.traveler,
        pickupStopId: t.stops[0] ?? '',
        deliveryStopId: t.stops[1] ?? '',
        paymentMethod: method,
      }),
    );
    await owner.query(`UPDATE app.bkg_booking SET delivery_id = $2 WHERE id = $1`, [
      bookingId,
      deliveryId,
    ]);
    return { bookingId, deliveryId };
  };
  /** The plain COUNTERPARTY code of a delivery's latest round of `stage` (test only). */
  const counterpartyCode = async (deliveryId: string, stage: string): Promise<string> => {
    const found = await owner.query<{ id: string; code_enc: Buffer }>(
      `SELECT c.id::text, c.code_enc FROM app.cur_handover_code c
         JOIN app.cur_handover_stage s ON s.id = c.handover_stage_id
        WHERE s.delivery_id = $1 AND s.stage = $2 AND c.side = 'COUNTERPARTY'
        ORDER BY s.round DESC LIMIT 1`,
      [deliveryId, stage],
    );
    const row = found.rows[0];
    if (row === undefined) throw new Error(`no ${stage} code`);
    return (await crypto.decrypt(row.code_enc, codeAad(row.id))).toString('utf8');
  };

  // --- HTTP: every call is recorded by its OpenAPI path and its body scanned ------------------------------
  const exercised = new Set<string>();
  const scanned: { route: string; as: string; status: number; leaks: string[] }[] = [];
  const call = async (
    method: 'get' | 'post' | 'patch',
    template: string,
    params: Record<string, string>,
    userId: string,
    options: {
      body?: Body;
      query?: string;
      ownTrip?: boolean;
      expect?: number;
      /** A custody route (P6-05): scanned too, but not one of the marketplace routes counted below. */
      custody?: boolean;
    } = {},
  ): Promise<Body> => {
    const path = template.replace(/\{(\w+)\}/g, (_, k: string) => params[k] ?? `{${k}}`);
    let req = request(server)
      [method](`/api/v1${path}${options.query ?? ''}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`);
    if (method !== 'get') req = req.set('Idempotency-Key', randomUUID()).send(options.body ?? {});
    const res = await req;
    const created = template === '/bookings' || template.endsWith('/offers');
    const want = options.expect ?? (method === 'post' && created ? 201 : 200);
    expect(res.status, `${method.toUpperCase()} ${path}: ${JSON.stringify(res.body)}`).toBe(want);
    const route = `${method.toUpperCase()} /api/v1${template}`;
    if (options.custody !== true) exercised.add(route);
    const who = PEOPLE.find((p) => ids.get(p) === userId)?.first ?? userId;
    scanned.push({
      route,
      as: who,
      status: res.status,
      leaks: leaks(res.body, options.ownTrip === true),
    });
    return res.body as Body;
  };
  const ids = new Map<Person, string>();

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
    payments = await startPaymentsFake();
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
      payments: fakePaymentAdapter(payments.baseUrl),
      storage,
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    crypto = app.get(Crypto);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await payments.stop();
    await owner.end();
    await database.stop();
  });

  it('T-PRV-01: response scan of every marketplace route and event payload: no PNR, seat, phone, full name, recipient data (BR-27, schema §2, arch §7.5)', async () => {
    const [a, b] = [await rows.city(owner), await rows.city(owner)];
    const sender = await signUp(SENDER, false);
    const traveler = await signUp(TRAVELER, true);
    const offerer = await signUp(OFFERER, true);
    ids.set(SENDER, sender).set(TRAVELER, traveler).set(OFFERER, offerer);

    // The traveler's train trip: coach, seat and PNR set through the trip PATCH (DRAFT autosave, the real
    // encryption path; the owner sees own coach and seat, never the PNR), then published.
    const train = await trip(traveler, a, b, 'TRAIN', 'DRAFT');
    const draftBody = await call('patch', '/trips/{id}', { id: train.id }, traveler, {
      body: { coach: COACH, seat: SEAT, pnr: PNR },
      ownTrip: true,
    });
    expect(draftBody).toMatchObject({ coach: COACH, seat: SEAT, pnrSet: true });
    // Control: the scanner flags the same body when it is not the owner's own trip.
    expect(leaks(draftBody)).toEqual(
      expect.arrayContaining([
        `$.coach: value contains "${COACH}"`,
        `$.seat: value contains "${SEAT}"`,
        '$.coach: forbidden key',
        '$.pnrSet: forbidden key',
      ]) as unknown,
    );
    await owner.query(
      `UPDATE app.rte_trip SET status = 'PUBLISHED', published_at = $2 WHERE id = $1`,
      [train.id, at(-HOUR)],
    );
    const bus = await trip(offerer, a, b, 'BUS');
    const p1 = await parcel(sender, a, b);
    const p2 = await parcel(sender, a, b);
    const p3 = await parcel(sender, a, b);
    const p4 = await parcel(sender, a, b);

    // Match lists, both directions.
    const list = await call('get', '/shipments/{id}/matches', { id: p1 }, sender);
    const items = (list as { items: { resultKey: string; pricePaise: number }[] }).items;
    expect(items.length).toBe(2);
    await call('get', '/trips/{id}/open-parcels', { id: train.id }, traveler);
    await call('get', '/trips/{id}/open-parcels', { id: bus.id }, offerer);
    const priceOf = (t: Trip): number => {
      const key = `${t.id}.${t.stops[0] ?? ''}.${t.stops[1] ?? ''}`;
      const item = items.find((i) => i.resultKey === key);
      if (item === undefined) throw new Error(`no match ${key}`);
      return item.pricePaise;
    };
    const requestTrain = (shipmentId: string) =>
      call('post', '/bookings', {}, sender, {
        body: {
          shipmentId,
          tripId: train.id,
          pickupStopId: train.stops[0],
          deliveryStopId: train.stops[1],
          expectedPricePaise: priceOf(train),
        },
      });
    const offerBus = (shipmentId: string) =>
      call('post', '/trips/{id}/offers', { id: bus.id }, offerer, {
        body: { shipmentId, pickupStopId: bus.stops[0], deliveryStopId: bus.stops[1] },
      });
    const reads = async (bookingId: string) => {
      for (const u of [sender, traveler, offerer]) {
        const booking = await owner.query<{ sender_id: string; traveler_id: string }>(
          `SELECT sender_id::text, traveler_id::text FROM app.bkg_booking WHERE id = $1`,
          [bookingId],
        );
        const row = booking.rows[0];
        const party = row?.sender_id === u || row?.traveler_id === u;
        await call('get', '/bookings/{id}', { id: bookingId }, u, {
          expect: party ? 200 : 404,
        });
      }
    };
    const lists = async () => {
      await call('get', '/bookings', {}, sender, { query: '?role=SENDER' });
      await call('get', '/bookings', {}, traveler, { query: '?role=TRAVELER' });
      await call('get', '/bookings', {}, offerer);
    };

    // Request, offer, reject, withdraw, accept, cancel.
    const b1 = (await requestTrain(p1)) as { id: string };
    const b2 = (await offerBus(p1)) as { id: string };
    await reads(b1.id);
    await reads(b2.id);
    await lists();
    await call('post', '/bookings/{id}/reject', { id: b2.id }, sender);
    const b3 = (await requestTrain(p2)) as { id: string };
    await call('post', '/bookings/{id}/withdraw', { id: b3.id }, sender);
    const accepted = await call('post', '/bookings/{id}/accept', { id: b1.id }, traveler);
    expect(accepted['status']).toBe('ACCEPTED_AWAITING_PAYMENT');
    // The online checkout (P5-04): a new attempt, then the same attempt resumed.
    await call('post', '/bookings/{id}/payments', { id: b1.id }, sender, { expect: 201 });
    await call('post', '/bookings/{id}/payments', { id: b1.id }, sender);
    await reads(b1.id);
    await call('post', '/bookings/{id}/cancel', { id: b1.id }, traveler, {
      body: { reason: 'OTHER' },
    });
    await reads(b1.id);

    // P4-11 trip and parcel changes: an edit of the published train trip (own body), a trip cancel and a parcel
    // withdraw that each cancel a pending booking, and a parcel cancel.
    await call('patch', '/trips/{id}', { id: train.id }, traveler, {
      body: { capacity: { S: 2, M: 1, weightCapG: 12_000 } },
      ownTrip: true,
    });
    const b4 = (await requestTrain(p3)) as { id: string };
    const b5 = (await offerBus(p4)) as { id: string };
    await call('post', '/trips/{id}/cancel', { id: train.id }, traveler, {
      body: { reason: 'OTHER', note: 'Plans changed' },
    });
    await call('post', '/shipments/{id}/withdraw', { id: p4 }, sender);
    await call('post', '/shipments/{id}/cancel', { id: p4 }, sender);
    await reads(b4.id);
    await reads(b5.id);
    await lists();

    // P6-03 handovers on the bus trip (the offerer is its traveler): cash received, pickup and delivery; a second
    // delivery picked up and reported lost; a third picked up and returned on a seeded RETURN stage.
    const h1 = await confirmedDelivery(bus, sender, a, b, 'CASH_PICKUP');
    await call('post', '/deliveries/{id}/cash-received', { id: h1.deliveryId }, offerer, {
      body: { stage: 'PICKUP' },
    });
    const pickup = async (deliveryId: string) =>
      call('post', '/deliveries/{id}/pickup', { id: deliveryId }, offerer, {
        body: { code: await counterpartyCode(deliveryId, 'PICKUP') },
      });
    await pickup(h1.deliveryId);
    await call('post', '/deliveries/{id}/deliver', { id: h1.deliveryId }, offerer, {
      body: { code: await counterpartyCode(h1.deliveryId, 'DELIVERY') },
    });
    await reads(h1.bookingId);
    // P6-09a: the party delivery view (first names only; no seat key before the reveal, never a code).
    await call('get', '/deliveries/{id}', { id: h1.deliveryId }, sender);
    await call('get', '/deliveries/{id}', { id: h1.deliveryId }, offerer, { ownTrip: true });
    const h2 = await confirmedDelivery(bus, sender, a, b, 'ONLINE');
    await pickup(h2.deliveryId);
    await call('post', '/deliveries/{id}/exception-report', { id: h2.deliveryId }, offerer, {
      body: { type: 'LOSS_REPORTED', description: `Lost near ${RECIPIENT_NAME}'s stop` },
    });
    const h3 = await confirmedDelivery(bus, sender, a, b, 'ONLINE');
    await pickup(h3.deliveryId);
    const returnStage = randomUUID();
    await owner.query(
      `INSERT INTO app.cur_handover_stage
         (id, created_at, updated_at, delivery_id, stage, round, seat_reveal_at, window_starts_at, sync_due_at)
       VALUES ($1, $2, $2, $3, 'RETURN', 1, $2, $2, $4)`,
      [returnStage, clock.now(), h3.deliveryId, at(HOUR)],
    );
    for (const side of ['COUNTERPARTY', 'TRAVELER']) {
      const codeId = randomUUID();
      const code = side === 'COUNTERPARTY' ? '246810' : '135791';
      await insertRow(owner, 'cur_handover_code', {
        id: codeId,
        created_at: clock.now(),
        updated_at: clock.now(),
        handover_stage_id: returnStage,
        side,
        code_enc: await crypto.encrypt(Buffer.from(code, 'utf8'), codeAad(codeId)),
        code_hmac: crypto.blindIndex('HANDOVER_CODE', `${returnStage}:${code}`),
      });
    }
    await owner.query(`UPDATE app.cur_delivery SET status = 'RETURN_IN_TRANSIT' WHERE id = $1`, [
      h3.deliveryId,
    ]);
    await call('post', '/deliveries/{id}/return-handover', { id: h3.deliveryId }, offerer, {
      body: { code: '246810' },
    });
    // P6-04 pending-sync reports inside the stage's sync window (202 PENDING_SYNC): the sender's cancel of a CONFIRMED
    // booking and traveler-no-show, the traveler's sender-no-show; recipient-missed on a fourth, in transit.
    const openWindow = (deliveryId: string, stage: string) =>
      owner.query(
        `UPDATE app.cur_handover_stage SET window_starts_at = $3, sync_due_at = $4
          WHERE delivery_id = $1 AND stage = $2`,
        [deliveryId, stage, at(-5 * 60_000), at(HOUR)],
      );
    const h4 = await confirmedDelivery(bus, sender, a, b, 'ONLINE');
    await openWindow(h4.deliveryId, 'PICKUP');
    await call('post', '/bookings/{id}/cancel', { id: h4.bookingId }, sender, { expect: 202 });
    await call('post', '/deliveries/{id}/traveler-no-show', { id: h4.deliveryId }, sender, {
      expect: 202,
    });
    await call('post', '/deliveries/{id}/sender-no-show', { id: h4.deliveryId }, offerer, {
      expect: 202,
    });
    await reads(h4.bookingId);
    const h5 = await confirmedDelivery(bus, sender, a, b, 'ONLINE');
    await pickup(h5.deliveryId);
    await openWindow(h5.deliveryId, 'DELIVERY');
    await call('post', '/deliveries/{id}/recipient-missed', { id: h5.deliveryId }, offerer, {
      expect: 202,
    });
    // P6-05 approach taps (custody route) on the bus trip: "30 min away" and "Arrived" at the delivery stop.
    for (const kind of ['THIRTY_MIN', 'ARRIVED']) {
      await call('post', '/deliveries/{id}/approach', { id: h5.deliveryId }, offerer, {
        body: { stage: 'DELIVERY', kind },
        custody: true,
      });
    }
    // P6-09: the traveler's day-of-travel list of the bus trip (every delivery above; first names only, no seat, no code).
    await call('get', '/trips/{id}/handovers', { id: bus.id }, offerer, { ownTrip: true });
    await call('get', '/trips/{id}/handovers', { id: bus.id }, sender, { expect: 404 });
    // P6-06 evidence (custody routes): the pickup photo of h5 after its verified pickup, then the list.
    const photo = jpegBytes(3000);
    const grant = await call('post', '/deliveries/{id}/evidence', { id: h5.deliveryId }, offerer, {
      body: {
        stage: 'PICKUP',
        sha256: sha256Hex(photo),
        sizeBytes: photo.length,
        contentType: 'image/jpeg',
        capturedAt: clock.now().toISOString(),
      },
      expect: 201,
      custody: true,
    });
    expect(storage.put(grant.uploadUrl as string, photo, 'image/jpeg')).toBe(200);
    await call(
      'post',
      '/deliveries/{id}/evidence/{eid}/complete',
      { id: h5.deliveryId, eid: grant.evidenceId as string },
      offerer,
      { custody: true },
    );
    await call('get', '/deliveries/{id}/evidence', { id: h5.deliveryId }, sender, {
      custody: true,
    });
    // P6-07 recipient routes (marketplace): the page view with a recipient session (before the seat reveal) and the
    // recipient's delivery with the traveler's code. The recipient has no bearer token; the session is the cookie.
    const h6 = await confirmedDelivery(bus, sender, a, b, 'ONLINE');
    const link = await app
      .get(CustodyRecipient, { strict: false })
      .getRecipientLink(h6.deliveryId, 'test');
    const token = link?.token ?? '';
    const recipientCall = async (
      method: 'get' | 'post',
      template: string,
      cookie: string,
      body?: Body,
    ): Promise<request.Response> => {
      const path = template.replace('{token}', token);
      let req = request(server)[method](`/api/v1${path}`).set('Cookie', cookie);
      if (method === 'post') req = req.set('Idempotency-Key', randomUUID()).send(body ?? {});
      const res = await req;
      if (template.startsWith('/recipient/{token}/otp')) return res;
      const route = `${method.toUpperCase()} /api/v1${template}`;
      exercised.add(route);
      scanned.push({ route, as: 'recipient', status: res.status, leaks: leaks(res.body) });
      return res;
    };
    clock.advance(31_000);
    expect((await recipientCall('post', '/recipient/{token}/otp', '')).status).toBe(202);
    const otp = messaging.sends.filter((m) => m.to === RECIPIENT_PHONE).at(-1)?.code ?? '';
    const verified = await recipientCall('post', '/recipient/{token}/otp', '', { code: otp });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    const cookie =
      ([] as string[]).concat(verified.headers['set-cookie'] ?? [])[0]?.split(';')[0] ?? '';
    const view = await recipientCall('get', '/recipient/{token}', cookie);
    expect(view.body).toMatchObject({ state: 'READY' });
    await pickup(h6.deliveryId);
    await owner.query(`UPDATE app.cur_delivery SET expected_arrival_at = $2 WHERE id = $1`, [
      h6.deliveryId,
      at(-HOUR),
    ]);
    const travelerCode = await (async () => {
      const found = await owner.query<{ id: string; code_enc: Buffer }>(
        `SELECT c.id::text, c.code_enc FROM app.cur_handover_code c
           JOIN app.cur_handover_stage s ON s.id = c.handover_stage_id
          WHERE s.delivery_id = $1 AND s.stage = 'DELIVERY' AND c.side = 'TRAVELER'
          ORDER BY s.round DESC LIMIT 1`,
        [h6.deliveryId],
      );
      const row = found.rows[0];
      if (row === undefined) throw new Error('no DELIVERY traveler code');
      return (await crypto.decrypt(row.code_enc, codeAad(row.id))).toString('utf8');
    })();
    const delivered = await recipientCall('post', '/recipient/{token}/deliver', cookie, {
      code: travelerCode,
    });
    expect(delivered.status, JSON.stringify(delivered.body)).toBe(200);
    const statuses = await owner.query<{ id: string; status: string }>(
      `SELECT id::text, status FROM app.bkg_booking WHERE shipment_id = ANY($1::uuid[])`,
      [[p1, p2, p3, p4]],
    );
    expect(Object.fromEntries(statuses.rows.map((r) => [r.id, r.status]))).toEqual({
      [b1.id]: 'CANCELLED_BY_TRAVELER',
      [b2.id]: 'REJECTED',
      [b3.id]: 'CANCELLED_BY_SENDER',
      [b4.id]: 'CANCELLED_BY_SYSTEM',
      [b5.id]: 'CANCELLED_BY_SYSTEM',
    });

    // Every marketplace route of the OpenAPI document was exercised with a success response.
    const doc = buildOpenApiDocument(app);
    const routes = Object.entries(doc.paths).flatMap(([path, item]) =>
      Object.entries(item as Record<string, { tags?: string[] }>)
        .filter(([, op]) => op.tags?.includes('marketplace') === true)
        .map(([method]) => `${method.toUpperCase()} ${path}`),
    );
    expect(routes.length).toBeGreaterThanOrEqual(14);
    const succeeded = new Set(scanned.filter((s) => s.status < 300).map((s) => s.route));
    expect(routes.filter((r) => !succeeded.has(r))).toEqual([]);
    expect([...exercised].filter((r) => !routes.includes(r))).toEqual([]);

    // Every response body is clean.
    expect(scanned.filter((s) => s.leaks.length > 0)).toEqual([]);

    // The worker runs the marketplace handlers (reliability check …) and comms (booking messages) on everything the
    // routes emitted; every outbox payload (sign-ups included) and every notification's params are
    // clean.
    const worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
    });
    try {
      // P6-05: every stage due for its reveal and every in-transit delivery overdue, so the reveal and overdue events
      // and their messages are scanned too.
      await owner.query(`UPDATE app.cur_handover_stage SET seat_reveal_at = $1`, [at(-MINUTE)]);
      await owner.query(
        `UPDATE app.cur_delivery SET expected_arrival_at = $1 WHERE status = 'IN_TRANSIT'`,
        [at(-DAY)],
      );
      const sweep = worker.app.get(Sweep);
      await sweep.run(worker.app.get(RevealSweeper, { strict: false }));
      await sweep.run(worker.app.get(OverdueSweeper, { strict: false }));
      await worker.drain(['marketplace', 'comms']);
    } finally {
      await worker.close();
    }
    const events = (
      await owner.query<{ event_name: string; payload: unknown }>(
        `SELECT event_name, payload FROM app.plt_outbox`,
      )
    ).rows;
    const names = new Set(events.map((e) => e.event_name));
    for (const name of [
      'marketplace.booking.requested',
      'marketplace.booking.offered',
      'marketplace.booking.rejected',
      'marketplace.booking.accepted',
      'marketplace.booking.cancelled',
      'marketplace.reliability.mark_recorded',
      'marketplace.cash.confirmed',
      'marketplace.booking.picked_up',
      'marketplace.booking.delivered',
      'custody.delivery.exception_opened',
      'custody.delivery.approach_reported',
      'custody.delivery.seat_revealed',
      'custody.delivery.overdue',
      'custody.evidence.stored',
    ]) {
      expect(names, name).toContain(name);
    }
    const eventLeaks = events.flatMap((e) => leaks(e.payload).map((l) => `${e.event_name} ${l}`));
    expect(eventLeaks).toEqual([]);
    const notifications = (
      await owner.query<{ template_code: string; params: unknown; deep_link_path: string | null }>(
        `SELECT template_code, params, deep_link_path FROM app.ntf_notification
          WHERE template_code LIKE 'BOOKING\\_%' OR template_code LIKE 'MATCH\\_%'
             OR template_code IN ('SEAT_REVEALED', 'TRAVELER_APPROACHING', 'TRAVELER_ARRIVED', 'CASH_CONFIRMED',
                                  'PICKED_UP', 'DELIVERED', 'DELIVERY_OVERDUE')`,
      )
    ).rows;
    expect(notifications.length).toBeGreaterThan(0);
    const notificationLeaks = notifications.flatMap((n) =>
      leaks({ params: n.params, link: n.deep_link_path }).map((l) => `${n.template_code} ${l}`),
    );
    expect(notificationLeaks).toEqual([]);
  }, 180_000);
});

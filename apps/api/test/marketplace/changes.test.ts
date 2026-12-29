// Trip and parcel changes through HTTP (Plan P4-11; marketplace spec §9, §20; TRIP-003, TRIP-004, SHIP-004, SHIP-006;
// OP-15, OP-27): T-CHG-01 … T-CHG-03 and the HTTP end-to-end part of network T-TRP-28. The routes keep their network
// and shipments paths but run in marketplace (HTTP app, api_rw). Trips are created and published through the trip
// routes (seed corridor, fake routing); parcels and bookings are inserted as rows (owner) on a test clock.
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { LEGAL_DOCUMENTS, SHORT_CODE_ALPHABET } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { TestClock } from '../../src/platform/clock/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';
import { insertRow, publishedShipment, rows } from '../support/rows';

const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const DATE = '2026-12-21';
const HOUR = 3_600_000;
const at = (hhmm: string): string => `${DATE}T${hhmm}:00.000Z`;
const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

interface Party {
  token: string;
  userId: string;
}

interface Trip {
  id: string;
  traveler: Party;
  pickup: string;
  delivery: string;
}

interface Parcel {
  id: string;
  sender: Party;
}

type Body = Record<string, unknown>;

describe('trip and parcel changes (P4-11)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let category: string;
  let cityA: string;
  let cityB: string;
  const clock = new TestClock('2026-12-20T00:00:00Z');
  const messaging = new FakeMessagingAdapter();
  const places = new Map<string, string>();
  const place = (key: string): string => {
    const id = places.get(key);
    if (id === undefined) throw new Error(`no seed place ${key}`);
    return id;
  };

  // --- HTTP ------------------------------------------------------------------------------------------------
  const send = (method: 'post' | 'patch', p: Party, path: string, body: Body = {}) =>
    request(server)
      [method](`/api/v1${path}`)
      .set('Authorization', `Bearer ${p.token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const post = (p: Party, path: string, body?: Body) => send('post', p, path, body);
  const patch = (p: Party, path: string, body: Body) => send('patch', p, path, body);

  let phoneSeq = 0;
  /** A signed-in user with a VERIFIED KYC record; a Travel Partner profile when `traveler`. */
  const party = async (traveler: boolean): Promise<Party> => {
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
    const token = (res.body as { accessToken: string }).accessToken;
    const userId = (
      JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        sub: string;
      }
    ).sub;
    await owner.query(`DELETE FROM app.kyc_record WHERE user_id = $1`, [userId]);
    await insertRow(owner, 'kyc_record', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: userId,
      status: 'VERIFIED',
      verified_at: clock.now(),
    });
    if (traveler) {
      await owner.query(
        `INSERT INTO app.trv_traveler_profile (user_id, updated_at, rules_accepted_at, cash_opt_in)
         VALUES ($1, $2, $2, false)`,
        [userId, clock.now()],
      );
    }
    return { token, userId };
  };

  const carStops = (arrival = '03:00') => [
    { placeId: place('Indore Junction main entrance'), schedArrival: at(arrival), haltMinutes: 10 },
    {
      placeId: place('Bhopal Junction main entrance (platform 1 side)'),
      schedArrival: at('08:00'),
      haltMinutes: 10,
    },
  ];

  /** A published car trip of a new traveler (verified vehicle with insurance). */
  const publishedTrip = async (): Promise<Trip> => {
    const traveler = await party(true);
    const vehicleId = await rows.vehicle(owner, traveler.userId, {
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
      expires_on: '2027-06-30',
    });
    const created = await post(traveler, '/trips', { mode: 'CAR' }).expect(201);
    const id = (created.body as { id: string }).id;
    await patch(traveler, `/trips/${id}`, {
      vehicleId,
      stops: carStops(),
      capacity: { S: 2, M: 1, weightCapG: 10_000 },
    }).expect(200);
    const published = await post(traveler, `/trips/${id}/publish`);
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    const stops = (
      await owner.query<{ id: string }>(
        `SELECT id::text FROM app.rte_trip_stop WHERE trip_id = $1 ORDER BY seq`,
        [id],
      )
    ).rows;
    return { id, traveler, pickup: stops[0]?.id ?? '', delivery: stops[1]?.id ?? '' };
  };

  /** A parcel row of a signed-in sender (OPEN unless overridden). */
  const parcel = async (over: Body = {}): Promise<Parcel> => {
    const sender = await party(false);
    const id = await rows.shipment(owner, sender.userId, {
      ...publishedShipment(cityA, cityB, category),
      expires_at: new Date(clock.now().getTime() + 3 * 24 * HOUR),
      ...over,
    });
    return { id, sender };
  };

  const booking = async (p: Parcel, t: Trip, over: Body = {}): Promise<string> => {
    const quoteId = await insertRow(owner, 'prc_quote', {
      id: randomUUID(),
      created_at: clock.now(),
      shipment_id: p.id,
      trip_id: t.id,
      pickup_stop_id: t.pickup,
      delivery_stop_id: t.delivery,
      distance_m: 190_000,
      distance_source: 'ROUTING',
      band_code: 'B2',
      price_paise: 14_900,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      payment_method: 'ONLINE',
      config_version: 'PRICE_TABLE@1;CFG-DISTANCE-BANDS@1',
      valid_until: new Date(clock.now().getTime() + HOUR),
    });
    return insertRow(owner, 'bkg_booking', {
      id: randomUUID(),
      updated_at: clock.now(),
      short_code: shortCode(),
      shipment_id: p.id,
      trip_id: t.id,
      sender_id: p.sender.userId,
      traveler_id: t.traveler.userId,
      initiator: 'SENDER',
      pickup_stop_id: t.pickup,
      delivery_stop_id: t.delivery,
      quote_id: quoteId,
      price_paise: 14_900,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      declared_value_paise: 100_000,
      config_snapshot: JSON.stringify({ commissionBp: 1500, gstBp: 1800 }),
      payment_method: 'ONLINE',
      status: 'REQUESTED',
      request_expires_at: new Date(clock.now().getTime() + 6 * HOUR),
      ...over,
    });
  };
  const offered = { status: 'OFFERED', initiator: 'TRAVELER' };
  const aap = () => ({
    status: 'ACCEPTED_AWAITING_PAYMENT',
    request_expires_at: null,
    accepted_at: clock.now(),
    payment_due_at: new Date(clock.now().getTime() + HOUR),
  });
  const confirmed = { status: 'CONFIRMED', request_expires_at: null, confirmed_at: new Date(0) };

  // --- reads -----------------------------------------------------------------------------------------------
  const bookingRow = async (id: string) =>
    (
      await owner.query<{ status: string; cancel_reason: string | null }>(
        `SELECT status, cancel_reason FROM app.bkg_booking WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const statusOf = async (table: 'shp_shipment' | 'rte_trip', id: string): Promise<string> =>
    (await owner.query<{ status: string }>(`SELECT status FROM app.${table} WHERE id = $1`, [id]))
      .rows[0]?.status ?? 'MISSING';
  const cancelledEvents = async (bookingId: string): Promise<Record<string, unknown>[]> =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = 'marketplace.booking.cancelled' AND aggregate_id = $1`,
        [bookingId],
      )
    ).rows.map((r) => r.payload);
  const lastCause = async (bookingId: string): Promise<string | undefined> =>
    (
      await owner.query<{ cause: string }>(
        `SELECT cause FROM app.bkg_state_event WHERE aggregate_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [bookingId],
      )
    ).rows[0]?.cause;
  /** The booking was cancelled by the system for `reason`, with one event and a state event. */
  const expectSystemCancelled = async (id: string, from: string, reason: string) => {
    expect(await bookingRow(id)).toEqual({ status: 'CANCELLED_BY_SYSTEM', cancel_reason: reason });
    expect(await lastCause(id)).toBe(`CANCELLED:${reason}`);
    expect(await cancelledEvents(id)).toEqual([
      expect.objectContaining({
        bookingId: id,
        status: 'CANCELLED_BY_SYSTEM',
        fromStatus: from,
        cancelReason: reason,
      }),
    ]);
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
      metricLines: [],
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    [cityA, cityB] = [await rows.city(owner), await rows.city(owner)];
    category = await rows.category(owner);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  it('T-CHG-01: material edit → REQUESTED/OFFERED CANCELLED_BY_SYSTEM TRIP_CHANGED; adding capacity → untouched; with an AAP booking → TRIP_LOCKED (network)', async () => {
    const t = await publishedTrip();
    const requested = await booking(await parcel(), t);
    const offer = await booking(await parcel(), t, offered);
    const done = await booking(await parcel(), t, { status: 'REJECTED', request_expires_at: null });

    // Adding capacity is not material: the pending bookings stay.
    const more = await patch(t.traveler, `/trips/${t.id}`, {
      capacity: { S: 3, M: 1, weightCapG: 10_000 },
    });
    expect(more.status, JSON.stringify(more.body)).toBe(200);
    expect((await bookingRow(requested))?.status).toBe('REQUESTED');
    expect((await bookingRow(offer))?.status).toBe('OFFERED');

    // Another user's trip → NOT_FOUND, nothing changes.
    const stranger = await party(true);
    await patch(stranger, `/trips/${t.id}`, { stops: carStops('02:00') }).expect(404);
    expect((await bookingRow(requested))?.status).toBe('REQUESTED');

    // Changing the stop times is material.
    const edited = await patch(t.traveler, `/trips/${t.id}`, { stops: carStops('02:00') });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect((edited.body as { status: string }).status).toBe('PUBLISHED');
    await expectSystemCancelled(requested, 'REQUESTED', 'TRIP_CHANGED');
    await expectSystemCancelled(offer, 'OFFERED', 'TRIP_CHANGED');
    expect((await bookingRow(done))?.status).toBe('REJECTED');
    // The kept places kept their stop rows: the bookings still point at the trip's stops.
    const stopIds = (
      await owner.query<{ id: string }>(
        `SELECT id::text FROM app.rte_trip_stop WHERE trip_id = $1 ORDER BY seq`,
        [t.id],
      )
    ).rows.map((r) => r.id);
    expect(stopIds).toEqual([t.pickup, t.delivery]);
    // Dropping a stop that quotes and bookings reference → VALIDATION_FAILED stop_in_use (no delete), nothing changes.
    const [first] = carStops('02:00');
    const dropped = await patch(t.traveler, `/trips/${t.id}`, {
      stops: [
        first,
        {
          placeId: place('Rani Kamlapati station main entrance'),
          schedArrival: at('08:00'),
          haltMinutes: 10,
        },
      ],
    }).expect(400);
    expect(dropped.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ path: 'stops', code: 'stop_in_use' }],
    });

    // With an AAP booking: a stops change → TRIP_LOCKED and the pending booking stays; a capacity increase works.
    const locked = await publishedTrip();
    const pending = await booking(await parcel(), locked);
    await booking(await parcel({ status: 'LOCKED' }), locked, aap());
    const refused = await patch(locked.traveler, `/trips/${locked.id}`, {
      stops: carStops('02:00'),
    }).expect(409);
    expect((refused.body as { code: string }).code).toBe('TRIP_LOCKED');
    expect((await bookingRow(pending))?.status).toBe('REQUESTED');
    expect(await cancelledEvents(pending)).toHaveLength(0);
    await patch(locked.traveler, `/trips/${locked.id}`, {
      capacity: { S: 3, M: 1, weightCapG: 10_000 },
    }).expect(200);
  });

  it('T-TRP-28 (HTTP): PATCH /trips/{id} with a CONFIRMED booking — stops change → TRIP_LOCKED; capacity increase OK; decrease → TRIP_LOCKED', async () => {
    const t = await publishedTrip();
    await booking(await parcel({ status: 'LOCKED' }), t, confirmed);
    const codeOf = async (body: Body): Promise<string> => {
      const res = await patch(t.traveler, `/trips/${t.id}`, body);
      return res.status === 200 ? 'ok' : (res.body as { code: string }).code;
    };
    expect(await codeOf({ stops: carStops('02:00') })).toBe('TRIP_LOCKED');
    expect(await codeOf({ capacity: { S: 3, M: 1, weightCapG: 12_000 } })).toBe('ok');
    expect(await codeOf({ capacity: { S: 1, M: 1, weightCapG: 12_000 } })).toBe('TRIP_LOCKED');
  });

  it('T-CHG-02: trip cancel → REQUESTED/OFFERED TRIP_CANCELLED, trip CANCELLED; with an AAP or CONFIRMED booking → CANCEL_NOT_ALLOWED (until P7-02, OP-15)', async () => {
    const t = await publishedTrip();
    const requested = await booking(await parcel(), t);
    const offer = await booking(await parcel(), t, offered);
    const res = await post(t.traveler, `/trips/${t.id}/cancel`, { reason: 'PLANS_CHANGED' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: 'CANCELLED' });
    expect(await statusOf('rte_trip', t.id)).toBe('CANCELLED');
    await expectSystemCancelled(requested, 'REQUESTED', 'TRIP_CANCELLED');
    await expectSystemCancelled(offer, 'OFFERED', 'TRIP_CANCELLED');

    for (const live of [aap(), confirmed]) {
      const busy = await publishedTrip();
      const pending = await booking(await parcel(), busy);
      await booking(await parcel({ status: 'LOCKED' }), busy, live);
      const refused = await post(busy.traveler, `/trips/${busy.id}/cancel`, {
        reason: 'PLANS_CHANGED',
      }).expect(409);
      expect(refused.body).toMatchObject({ code: 'CANCEL_NOT_ALLOWED' });
      expect(await statusOf('rte_trip', busy.id)).toBe('PUBLISHED');
      expect((await bookingRow(pending))?.status).toBe('REQUESTED');
      expect(await cancelledEvents(pending)).toHaveLength(0);
    }

    // OTHER without a note → VALIDATION_FAILED; the pending bookings are kept (one transaction).
    const other = await publishedTrip();
    const kept = await booking(await parcel(), other);
    await post(other.traveler, `/trips/${other.id}/cancel`, { reason: 'OTHER' }).expect(400);
    expect((await bookingRow(kept))?.status).toBe('REQUESTED');
    expect(await statusOf('rte_trip', other.id)).toBe('PUBLISHED');
  });

  it('T-CHG-03: withdraw OPEN parcel → its REQUESTED/OFFERED PARCEL_WITHDRAWN, parcel DRAFT; cancel → PARCEL_CANCELLED, CANCELLED; LOCKED parcel → STATE_CONFLICT / CANCEL_NOT_ALLOWED', async () => {
    const [t1, t2] = [await publishedTrip(), await publishedTrip()];

    const withdrawn = await parcel();
    const requested = await booking(withdrawn, t1);
    const offer = await booking(withdrawn, t2, offered);
    const res = await post(withdrawn.sender, `/shipments/${withdrawn.id}/withdraw`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: 'DRAFT' });
    expect(await statusOf('shp_shipment', withdrawn.id)).toBe('DRAFT');
    await expectSystemCancelled(requested, 'REQUESTED', 'PARCEL_WITHDRAWN');
    await expectSystemCancelled(offer, 'OFFERED', 'PARCEL_WITHDRAWN');

    const cancelled = await parcel();
    const pending = await booking(cancelled, t1);
    const stranger = await party(false);
    await post(stranger, `/shipments/${cancelled.id}/cancel`).expect(404);
    expect((await bookingRow(pending))?.status).toBe('REQUESTED');
    expect(
      (await post(cancelled.sender, `/shipments/${cancelled.id}/cancel`).expect(200)).body,
    ).toEqual({ status: 'CANCELLED' });
    expect(await statusOf('shp_shipment', cancelled.id)).toBe('CANCELLED');
    await expectSystemCancelled(pending, 'REQUESTED', 'PARCEL_CANCELLED');

    // A LOCKED parcel (live booking): withdraw → STATE_CONFLICT, cancel → CANCEL_NOT_ALLOWED; nothing changes.
    const locked = await parcel({ status: 'LOCKED' });
    const live = await booking(locked, t2, aap());
    const w = await post(locked.sender, `/shipments/${locked.id}/withdraw`).expect(409);
    expect(w.body).toMatchObject({ code: 'STATE_CONFLICT' });
    const c = await post(locked.sender, `/shipments/${locked.id}/cancel`).expect(409);
    expect(c.body).toMatchObject({ code: 'CANCEL_NOT_ALLOWED' });
    expect(await statusOf('shp_shipment', locked.id)).toBe('LOCKED');
    expect((await bookingRow(live))?.status).toBe('ACCEPTED_AWAITING_PAYMENT');
  });
});

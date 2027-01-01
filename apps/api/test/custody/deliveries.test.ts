// Delivery creation, stage times, trip completion, backfill, recipient link and counterparty regenerate (Plan P6-02;
// custody spec §4, §5.3, §21): T-DLV-02 … T-DLV-05, T-HND-08 (T-DLV-01 is in marketplace accept.test.ts and
// payments.test.ts, through the real cash accept and capture). Deliveries are created through the custody contract on
// the worker's modules (worker_rw) for bookings inserted as rows (owner); handlers run through the test worker's
// `drain`; the regenerate route runs in the HTTP app (api_rw) for a sender signed in with a WhatsApp OTP.
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENTS, SHORT_CODE_ALPHABET } from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import { CommsRecipientLinks } from '../../src/modules/comms/contracts/index.js';
import { codeAad } from '../../src/modules/custody/application/handover-codes.js';
import { CustodyDeliveries } from '../../src/modules/custody/contracts/index.js';
import { DeliveryBackfill } from '../../src/modules/marketplace/booking/application/backfill.js';
import { TripProgressSweeper } from '../../src/modules/marketplace/booking/application/sweepers.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
import { Sweep } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

interface StopSpec {
  arr?: number;
  dep?: number;
  estArr?: number;
  estDep?: number;
}

interface Trip {
  id: string;
  travelerId: string;
  stops: string[];
}

interface Booking {
  id: string;
  shipmentId: string;
  senderId: string;
  trip: Trip;
  pickupStopId: string;
  deliveryStopId: string;
}

describe('custody deliveries (P6-02)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let custody: CustodyDeliveries;
  let db: Db;
  let category: string;
  const clock = new TestClock('2027-01-01T00:00:00Z');
  const messaging = new FakeMessagingAdapter();
  const workerMessaging = new FakeMessagingAdapter();
  const tokens = new Map<string, string>();
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- rows ------------------------------------------------------------------------------------------------
  const trip = async (
    mode: 'TRAIN' | 'BUS' | 'CAR',
    stops: StopSpec[],
    over: Record<string, unknown> = {},
  ): Promise<Trip> => {
    const travelerId = await rows.user(owner);
    const first = stops[0] ?? {};
    const last = stops.at(-1) ?? {};
    const departs = at(first.dep ?? DAY);
    const id = await rows.trip(owner, travelerId, {
      mode,
      status: 'PUBLISHED',
      train_number: mode === 'TRAIN' ? '12345' : null,
      travel_date: departs.toISOString().slice(0, 10),
      first_departure_at: departs,
      last_arrival_at: at(last.arr ?? DAY + 4 * HOUR),
      published_at: at(-HOUR),
      ...over,
    });
    const ids: string[] = [];
    for (const [seq, s] of stops.entries()) {
      const city = await rows.city(owner);
      const place = await rows.place(owner, city, {
        type: mode === 'CAR' ? 'MEETING_POINT' : 'BUS_STAND',
        name: `Stop ${String(seq)} ${randomUUID().slice(0, 4)}`,
      });
      ids.push(
        await rows.stop(owner, id, place, {
          seq,
          sched_arrival: s.arr === undefined ? null : at(s.arr),
          sched_departure: s.dep === undefined ? null : at(s.dep),
          est_arrival: s.estArr === undefined ? null : at(s.estArr),
          est_departure: s.estDep === undefined ? null : at(s.estDep),
          halt_minutes: 10,
          cum_distance_m: seq * 100_000,
          distance_source: seq === 0 ? 'SCHEDULE' : 'ROUTING',
        }),
      );
    }
    return { id, travelerId, stops: ids };
  };
  /** A BUS trip A (+1 day) → B (+1 day 4 h). */
  const busTrip = () => trip('BUS', [{ dep: DAY }, { arr: DAY + 4 * HOUR }]);

  const booking = async (
    t: Trip,
    over: Record<string, unknown> = {},
    options: {
      senderId?: string;
      shipment?: Record<string, unknown>;
      legs?: [number, number];
    } = {},
  ): Promise<Booking> => {
    const senderId = options.senderId ?? (await rows.user(owner));
    const [from, to] = options.legs ?? [0, t.stops.length - 1];
    const pickupStopId = t.stops[from] ?? '';
    const deliveryStopId = t.stops[to] ?? '';
    // Recipient data encrypted as shipments stores it, so comms can send a recipient link for any of these parcels.
    const shipmentId = (options.shipment?.['id'] as string | undefined) ?? randomUUID();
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
      ...options.shipment,
    });
    const quoteId = await insertRow(owner, 'prc_quote', {
      id: randomUUID(),
      created_at: clock.now(),
      shipment_id: shipmentId,
      trip_id: t.id,
      pickup_stop_id: pickupStopId,
      delivery_stop_id: deliveryStopId,
      distance_m: 190_000,
      distance_source: 'ROUTING',
      band_code: 'B2',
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
      short_code: shortCode(),
      shipment_id: shipmentId,
      trip_id: t.id,
      sender_id: senderId,
      traveler_id: t.travelerId,
      initiator: 'SENDER',
      pickup_stop_id: pickupStopId,
      delivery_stop_id: deliveryStopId,
      quote_id: quoteId,
      price_paise: 14_900,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      declared_value_paise: 100_000,
      config_snapshot: JSON.stringify({}),
      payment_method: 'ONLINE',
      status: 'CONFIRMED',
      accepted_at: clock.now(),
      confirmed_at: clock.now(),
      ...over,
    });
    return { id, shipmentId, senderId, trip: t, pickupStopId, deliveryStopId };
  };
  /** The delivery of a booking through the contract, in a worker transaction. */
  const createDelivery = async (b: Booking): Promise<string> =>
    (
      await db.tx(() =>
        custody.createDelivery({
          bookingId: b.id,
          shipmentId: b.shipmentId,
          tripId: b.trip.id,
          senderId: b.senderId,
          travelerId: b.trip.travelerId,
          pickupStopId: b.pickupStopId,
          deliveryStopId: b.deliveryStopId,
          paymentMethod: 'ONLINE',
        }),
      )
    ).deliveryId;

  // --- reads -----------------------------------------------------------------------------------------------
  interface StageTimesRow {
    stage: string;
    window_starts_at: Date;
    seat_reveal_at: Date;
    sync_due_at: Date;
  }
  const stageRows = async (deliveryId: string) =>
    (
      await owner.query<
        StageTimesRow & { id: string; regenerated_count: number; attempts: number }
      >(
        `SELECT id::text, stage, window_starts_at, seat_reveal_at, sync_due_at, regenerated_count, attempts
           FROM app.cur_handover_stage WHERE delivery_id = $1 ORDER BY stage`,
        [deliveryId],
      )
    ).rows;
  const stageOf = async (deliveryId: string, stage: string) => {
    const row = (await stageRows(deliveryId)).find((s) => s.stage === stage);
    if (row === undefined) throw new Error(`no ${stage} stage`);
    return row;
  };
  const expectedArrival = async (deliveryId: string): Promise<Date | undefined> =>
    (
      await owner.query<{ expected_arrival_at: Date }>(
        `SELECT expected_arrival_at FROM app.cur_delivery WHERE id = $1`,
        [deliveryId],
      )
    ).rows[0]?.expected_arrival_at;
  /** The plain codes of a stage round, decrypted with the worker's keys (test only). */
  const codesOf = async (stageId: string): Promise<Record<string, string>> => {
    const crypto = worker.app.get(Crypto);
    const result = await owner.query<{ id: string; side: string; code_enc: Buffer }>(
      `SELECT id::text, side, code_enc FROM app.cur_handover_code WHERE handover_stage_id = $1`,
      [stageId],
    );
    const out: Record<string, string> = {};
    for (const r of result.rows) {
      out[r.side] = (await crypto.decrypt(r.code_enc, codeAad(r.id))).toString('utf8');
    }
    return out;
  };

  // --- HTTP ------------------------------------------------------------------------------------------------
  let phoneSeq = 0;
  const signIn = async (): Promise<string> => {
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
    return sub;
  };
  const regenerate = (
    userId: string,
    deliveryId: string,
    stage: string,
    body: Record<string, unknown> = {},
  ) =>
    request(server)
      .post(`/api/v1/deliveries/${deliveryId}/codes/${stage}/regenerate`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    category = await rows.category(owner);
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: workerMessaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
    });
    custody = worker.app.get(CustodyDeliveries, { strict: false });
    db = worker.app.get(Db);
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await worker.close();
    await owner.end();
    await database.stop();
  });

  it('T-DLV-02: train/bus/car window_starts_at, seat_reveal_at (car = confirmation), sync_due_at (later of scheduled/estimated departure + 30 min), expected_arrival_at; network.trip.delay_reported moves sync_due_at and expected_arrival_at, never the window or the reveal', async () => {
    // Train A → B → C; the parcel rides B → C. B is late by 20 min on the estimate.
    const train = await trip('TRAIN', [
      { dep: DAY },
      {
        arr: DAY + 2 * HOUR,
        dep: DAY + 2 * HOUR + 10 * MINUTE,
        estDep: DAY + 2 * HOUR + 30 * MINUTE,
      },
      { arr: DAY + 6 * HOUR, estArr: DAY + 6 * HOUR + 15 * MINUTE },
    ]);
    const tb = await booking(train, {}, { legs: [1, 2] });
    const td = await createDelivery(tb);
    const tPickup = await stageOf(td, 'PICKUP');
    expect(tPickup.window_starts_at).toEqual(at(DAY + 2 * HOUR));
    expect(tPickup.seat_reveal_at).toEqual(at(DAY)); // 2 h before (CFG-SEAT-REVEAL-LEAD)
    expect(tPickup.sync_due_at).toEqual(at(DAY + 2 * HOUR + 60 * MINUTE)); // estimate 30 min later + 30
    const tDelivery = await stageOf(td, 'DELIVERY');
    expect(tDelivery.window_starts_at).toEqual(at(DAY + 6 * HOUR));
    expect(tDelivery.sync_due_at).toEqual(at(DAY + 6 * HOUR + 45 * MINUTE)); // last stop: arrival (est) + 30
    expect(await expectedArrival(td)).toEqual(at(DAY + 6 * HOUR + 15 * MINUTE));

    // Bus: the first stop's window is its departure.
    const bus = await busTrip();
    const bd = await createDelivery(await booking(bus));
    const bPickup = await stageOf(bd, 'PICKUP');
    expect(bPickup.window_starts_at).toEqual(at(DAY));
    expect(bPickup.seat_reveal_at).toEqual(at(DAY - 2 * HOUR));
    expect(bPickup.sync_due_at).toEqual(at(DAY + 30 * MINUTE));
    expect(await expectedArrival(bd)).toEqual(at(DAY + 4 * HOUR));

    // Car: the meeting point is revealed at confirmation (HAND-001, OP-27).
    const car = await trip('CAR', [{ dep: DAY }, { arr: DAY + 3 * HOUR }]);
    const cd = await createDelivery(await booking(car));
    for (const s of await stageRows(cd)) expect(s.seat_reveal_at).toEqual(clock.now());

    // A reported delay: network has moved the estimates; custody recomputes from the trip facts.
    await owner.query(
      `UPDATE app.rte_trip_stop SET est_departure = $2, est_arrival = $3 WHERE id = $1`,
      [train.stops[1], at(DAY + 3 * HOUR), at(DAY + 2 * HOUR + 50 * MINUTE)],
    );
    await owner.query(`UPDATE app.rte_trip_stop SET est_arrival = $2 WHERE id = $1`, [
      train.stops[2],
      at(DAY + 7 * HOUR),
    ]);
    const delay = () =>
      db.tx(() =>
        worker.app.get(Outbox).emit({
          name: 'network.trip.delay_reported',
          aggregateType: 'trip',
          aggregateId: train.id,
          payload: {
            tripId: train.id,
            fromSeq: 1,
            delayMinutes: 50,
            reason: 'OUTSIDE_CONTROL',
            source: 'RUNNING_STATUS',
          },
        }),
      );
    await delay();
    await worker.drain(['custody']);
    const moved = await stageOf(td, 'PICKUP');
    expect(moved.sync_due_at).toEqual(at(DAY + 3 * HOUR + 30 * MINUTE));
    expect(moved.window_starts_at).toEqual(tPickup.window_starts_at);
    expect(moved.seat_reveal_at).toEqual(tPickup.seat_reveal_at);
    expect((await stageOf(td, 'DELIVERY')).sync_due_at).toEqual(at(DAY + 7 * HOUR + 30 * MINUTE));
    expect(await expectedArrival(td)).toEqual(at(DAY + 7 * HOUR));
    // A verified stage keeps its deadline; a second delay event with no new estimate changes nothing.
    await owner.query(
      `UPDATE app.cur_handover_stage SET verified_at = $2, verified_by_side = 'COUNTERPARTY' WHERE id = $1`,
      [moved.id, clock.now()],
    );
    await owner.query(`UPDATE app.rte_trip_stop SET est_departure = $2 WHERE id = $1`, [
      train.stops[1],
      at(DAY + 4 * HOUR),
    ]);
    await delay();
    await worker.drain(['custody']);
    expect((await stageOf(td, 'PICKUP')).sync_due_at).toEqual(moved.sync_due_at);
  });

  it('T-DLV-03: tripDeliveriesTerminal — all DELIVERED/CANCELLED → true; any PENDING_PICKUP, IN_TRANSIT, EXCEPTION, RETURN_IN_TRANSIT or a booking without delivery → false; sweep-trip-progress completes only then', async () => {
    const t = await busTrip();
    const b1 = await booking(t);
    const b2 = await booking(t);
    const d1 = await createDelivery(b1);
    const d2 = await createDelivery(b2);
    const setStatus = (id: string, status: string, extra = '') =>
      owner.query(`UPDATE app.cur_delivery SET status = $2 ${extra} WHERE id = $1`, [id, status]);
    const ids = [b1.id, b2.id];
    expect(await custody.tripDeliveriesTerminal(t.id, [])).toBe(true);
    expect(await custody.tripDeliveriesTerminal(t.id, ids)).toBe(false); // PENDING_PICKUP
    for (const status of ['IN_TRANSIT', 'RETURN_IN_TRANSIT']) {
      await setStatus(d1, status);
      expect(await custody.tripDeliveriesTerminal(t.id, ids), status).toBe(false);
    }
    await setStatus(d1, 'EXCEPTION', `, exception_cause = 'LOSS_REPORTED'`);
    expect(await custody.tripDeliveriesTerminal(t.id, ids)).toBe(false);
    await setStatus(d1, 'DELIVERED', `, terminal_at = '${clock.now().toISOString()}'`);
    await setStatus(d2, 'CANCELLED', `, terminal_at = '${clock.now().toISOString()}'`);
    expect(await custody.tripDeliveriesTerminal(t.id, ids)).toBe(true);
    // A live booking without a delivery (AAP) keeps the trip going.
    expect(await custody.tripDeliveriesTerminal(t.id, [...ids, randomUUID()])).toBe(false);

    // sweep-trip-progress: IN_PROGRESS and past the last arrival.
    const running = await trip('BUS', [{ dep: -6 * HOUR }, { arr: -HOUR }], {
      status: 'IN_PROGRESS',
    });
    const rb = await booking(running, { status: 'IN_FULFILMENT' });
    const rd = await createDelivery(rb);
    const sweeper = worker.app.get(TripProgressSweeper);
    const tripStatus = async () =>
      (
        await owner.query<{ status: string }>(`SELECT status FROM app.rte_trip WHERE id = $1`, [
          running.id,
        ])
      ).rows[0]?.status;
    await worker.app.get(Sweep).run(sweeper);
    expect(await tripStatus()).toBe('IN_PROGRESS');
    await setStatus(rd, 'DELIVERED', `, terminal_at = '${clock.now().toISOString()}'`);
    clock.advance(3 * MINUTE); // past the previous run's lease
    await worker.app.get(Sweep).run(sweeper);
    expect(await tripStatus()).toBe('COMPLETED');
  });

  it('T-DLV-04: CONFIRMED bookings with NULL delivery_id get deliveries once (backfill); departed ones are listed, not created', async () => {
    const future = await booking(await busTrip());
    const departedTrip = await trip('BUS', [{ dep: -HOUR }, { arr: 3 * HOUR }], {
      status: 'IN_PROGRESS',
    });
    const departed = await booking(departedTrip);
    const backfill = worker.app.get(DeliveryBackfill, { strict: false });
    const first = await backfill.run();
    const deliveryOf = async (bookingId: string) =>
      (
        await owner.query<{ delivery_id: string | null; n: number }>(
          `SELECT b.delivery_id::text,
                  (SELECT count(*)::int FROM app.cur_delivery d WHERE d.booking_id = b.id) AS n
             FROM app.bkg_booking b WHERE b.id = $1`,
          [bookingId],
        )
      ).rows[0];
    const created = first.created.find((c) => c.bookingId === future.id);
    expect(created).toBeDefined();
    expect(await deliveryOf(future.id)).toEqual({ delivery_id: created?.deliveryId, n: 1 });
    expect(first.departed.map((d) => d.bookingId)).toContain(departed.id);
    expect(await deliveryOf(departed.id)).toEqual({ delivery_id: null, n: 0 });
    // Again: nothing new for the backfilled booking; the departed one is listed again.
    const second = await backfill.run();
    expect(second.created.map((c) => c.bookingId)).not.toContain(future.id);
    expect(second.departed.map((d) => d.bookingId)).toContain(departed.id);
    expect(await deliveryOf(future.id)).toEqual({ delivery_id: created?.deliveryId, n: 1 });
    // The script then queues the recipient link through comms (OP-24).
    const links = worker.app.get(CommsRecipientLinks, { strict: false });
    expect(await links.sendRecipientLink(created?.deliveryId ?? '')).toEqual(expect.any(String));
    expect(await links.sendRecipientLink(randomUUID())).toBeNull();
  });

  it('T-DLV-05: booking.confirmed → one RECIPIENT_LINK row with recipient:<deliveryId>; the send reads the token (logged RECIPIENT_LINK_READ) and puts r/<token> in the URL button; no code in the message', async () => {
    const crypto = worker.app.get(Crypto);
    const shipmentId = randomUUID();
    const phone = '+919712345678';
    const enc = async (column: string, value: string) =>
      crypto.encrypt(Buffer.from(value, 'utf8'), `shp_shipment.${column}:${shipmentId}`);
    const b = await booking(
      await busTrip(),
      {},
      {
        shipment: {
          id: shipmentId,
          recipient_name_enc: await enc('recipient_name_enc', 'Ravi'),
          recipient_phone_enc: await enc('recipient_phone_enc', phone),
        },
      },
    );
    const deliveryId = await createDelivery(b);
    await db.tx(() =>
      worker.app.get(Outbox).emit({
        name: 'marketplace.booking.confirmed',
        aggregateType: 'booking',
        aggregateId: b.id,
        payload: {
          bookingId: b.id,
          shipmentId: b.shipmentId,
          tripId: b.trip.id,
          senderId: b.senderId,
          travelerId: b.trip.travelerId,
          initiator: 'SENDER',
          status: 'CONFIRMED',
          paymentMethod: 'ONLINE',
        },
      }),
    );
    const sentBefore = workerMessaging.templates.length;
    await worker.drain(['comms']);
    const recipientRows = (
      await owner.query<{
        id: string;
        recipient_key: string;
        deep_link_path: string;
        status: string;
        channel: string;
      }>(
        `SELECT id::text, recipient_key, deep_link_path, status, channel FROM app.ntf_notification
          WHERE recipient_type = 'RECIPIENT' AND delivery_id = $1`,
        [deliveryId],
      )
    ).rows;
    expect(recipientRows).toEqual([
      {
        id: expect.any(String) as unknown,
        recipient_key: `recipient:${deliveryId}`,
        deep_link_path: `recipient:${deliveryId}`,
        status: 'SENT',
        channel: 'WHATSAPP',
      },
    ]);
    const sent = workerMessaging.templates.slice(sentBefore).filter((t) => t.to === phone);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.message.template).toBe('goparcel_recipient_link_v1');
    expect(sent[0]?.message.urlButtonParam).toMatch(/^r\/[A-Za-z0-9_-]{43}$/);
    // The token is the one whose hash custody stores.
    const token = sent[0]?.message.urlButtonParam?.slice(2) ?? '';
    const [{ n } = { n: 0 }] = (
      await owner.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.cur_delivery WHERE id = $1 AND recipient_token_hash = sha256($2::bytea)`,
        [deliveryId, Buffer.from(token, 'utf8')],
      )
    ).rows;
    expect(n).toBe(1);
    // No code of any stage in the body parameters or the button.
    const codes = await Promise.all((await stageRows(deliveryId)).map((s) => codesOf(s.id)));
    const text = JSON.stringify(sent[0]?.message);
    for (const c of codes.flatMap((x) => Object.values(x))) expect(text).not.toContain(c);
    expect(
      (
        await owner.query(
          `SELECT kind, viewer_actor_type, purpose FROM app.cur_sensitive_access WHERE delivery_id = $1`,
          [deliveryId],
        )
      ).rows,
    ).toEqual([
      {
        kind: 'RECIPIENT_LINK_READ',
        viewer_actor_type: 'SYSTEM',
        purpose: `notification:${recipientRows[0]?.id ?? ''}`,
      },
    ]);
    // A redelivered event adds no row.
    await owner.query(
      `DELETE FROM app.plt_processed_event WHERE handler = 'comms.notify-recipient-link'`,
    );
    await owner.query(
      `UPDATE app.plt_outbox SET relayed_at = NULL WHERE event_name = 'marketplace.booking.confirmed' AND aggregate_id = $1`,
      [b.id],
    );
    await worker.drain(['comms']);
    expect(
      (
        await owner.query(
          `SELECT 1 FROM app.ntf_notification WHERE recipient_type = 'RECIPIENT' AND delivery_id = $1`,
          [deliveryId],
        )
      ).rowCount,
    ).toBe(1);
  });

  it('T-HND-08: before lockout → REGENERATE_NOT_ALLOWED (no OTP sent); after lockout + OTP → both codes new, attempts 0, unlocked, regenerated_count + 1, audit; at CFG-CODE-REGEN-MAX → REGEN_LIMIT_REACHED; wrong OTP → OTP_INVALID', async () => {
    const sender = await signIn();
    const b = await booking(await busTrip(), {}, { senderId: sender });
    const deliveryId = await createDelivery(b);
    const pickup = await stageOf(deliveryId, 'PICKUP');
    const sendsBefore = messaging.sends.length;

    // Not locked out: refused before any OTP.
    const early = await regenerate(sender, deliveryId, 'PICKUP');
    expect(early.status, JSON.stringify(early.body)).toBe(409);
    expect(early.body).toMatchObject({ code: 'REGENERATE_NOT_ALLOWED' });
    expect(messaging.sends.length).toBe(sendsBefore);
    // Not the sender, or the recipient's stage → NOT_FOUND.
    const other = await signIn();
    expect((await regenerate(other, deliveryId, 'PICKUP')).status).toBe(404);
    expect((await regenerate(sender, deliveryId, 'DELIVERY')).status).toBe(404);
    expect((await regenerate(sender, randomUUID(), 'PICKUP')).status).toBe(404);

    // Lock code entry out (P6-03 counts the attempts; here the row is set as a lockout leaves it).
    await owner.query(
      `UPDATE app.cur_handover_stage SET attempts = 5, locked_at = $2 WHERE id = $1`,
      [pickup.id, clock.now()],
    );
    const before = await codesOf(pickup.id);
    clock.advance(31_000);
    const asked = await regenerate(sender, deliveryId, 'PICKUP');
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    expect(asked.body).toMatchObject({ otpSent: true, otpId: expect.any(String) as unknown });
    const otpId = (asked.body as { otpId: string }).otpId;
    const code = messaging.last()?.code ?? '';

    // A wrong OTP: OTP_INVALID, nothing replaced.
    const wrong = await regenerate(sender, deliveryId, 'PICKUP', {
      otpId,
      otpCode: code === '000000' ? '111111' : '000000',
    });
    expect(wrong.status, JSON.stringify(wrong.body)).toBe(401);
    expect(wrong.body).toMatchObject({ code: 'OTP_INVALID' });
    expect(await codesOf(pickup.id)).toEqual(before);

    const done = await regenerate(sender, deliveryId, 'PICKUP', { otpId, otpCode: code });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toEqual({ regeneratedCount: 1, regenerationsLeft: 2 });
    const after = await codesOf(pickup.id);
    expect(after['COUNTERPARTY']).not.toBe(before['COUNTERPARTY']);
    expect(after['TRAVELER']).not.toBe(before['TRAVELER']);
    expect(after['COUNTERPARTY']).not.toBe(after['TRAVELER']);
    const stage = (
      await owner.query<{ attempts: number; locked_at: Date | null; regenerated_count: number }>(
        `SELECT attempts, locked_at, regenerated_count FROM app.cur_handover_stage WHERE id = $1`,
        [pickup.id],
      )
    ).rows[0];
    expect(stage).toEqual({ attempts: 0, locked_at: null, regenerated_count: 1 });
    expect(
      (
        await owner.query(
          `SELECT actor_type, actor_id::text FROM app.plt_audit_log
            WHERE action = 'HANDOVER_CODES_REGENERATE' AND entity_id = $1`,
          [pickup.id],
        )
      ).rows,
    ).toEqual([{ actor_type: 'USER', actor_id: sender }]);
    expect(
      (
        await owner.query(
          `SELECT payload FROM app.plt_outbox WHERE event_name = 'custody.handover.codes_regenerated' AND aggregate_id = $1`,
          [deliveryId],
        )
      ).rows.map((r: { payload: unknown }) => r.payload),
    ).toEqual([{ deliveryId, stage: 'PICKUP', round: 1, by: 'COUNTERPARTY' }]);
    expect(
      (
        await owner.query(
          `SELECT from_status, to_status, cause FROM app.cur_state_event WHERE aggregate_id = $1`,
          [pickup.id],
        )
      ).rows,
    ).toEqual([{ from_status: 'LOCKED', to_status: 'WAITING', cause: 'CODES_REGENERATED' }]);
    // The used OTP cannot be replayed with a new key.
    const replay = await regenerate(sender, deliveryId, 'PICKUP', { otpId, otpCode: code });
    expect(replay.status).toBe(409);

    // At the cap (CFG-CODE-REGEN-MAX = 3): REGEN_LIMIT_REACHED, no OTP.
    await owner.query(
      `UPDATE app.cur_handover_stage SET attempts = 5, locked_at = $2, regenerated_count = 3 WHERE id = $1`,
      [pickup.id, clock.now()],
    );
    const sends = messaging.sends.length;
    clock.advance(31_000);
    const capped = await regenerate(sender, deliveryId, 'PICKUP');
    expect(capped.status, JSON.stringify(capped.body)).toBe(409);
    expect(capped.body).toMatchObject({ code: 'REGEN_LIMIT_REACHED' });
    expect(messaging.sends.length).toBe(sends);
  });
});

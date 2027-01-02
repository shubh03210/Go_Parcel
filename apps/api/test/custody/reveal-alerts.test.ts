// Seat reveal, approach taps, sync and overdue alerts, packing gap and the custody review items (Plan P6-05; custody
// spec §8, §17, §21 T-CSW-01 … 06, OP-11, OP-17; arch §8.9, §8.10 step 4; HAND-001, HAND-002, HAND-004, HAND-013).
// Bookings are inserted as rows (owner); deliveries are created through the custody contract on the worker's modules;
// the approach route runs over HTTP in the app (api_rw) for parties signed in with a WhatsApp OTP; the sweepers run
// through the kernel sweep on the worker (twice and concurrently: one marker, one event); comms and backoffice handlers
// run through `worker.drain`. Due times are moved around the test clock with owner updates.
import 'reflect-metadata';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENTS, REVIEW_ITEM_SLA, SHORT_CODE_ALPHABET } from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import { ReviewItems } from '../../src/modules/backoffice/review-items/application/review-items.js';
import {
  OverdueSweeper,
  PackingGap,
  RevealSweeper,
  SyncSweeper,
} from '../../src/modules/custody/application/reveal-alerts.js';
import { codeAad } from '../../src/modules/custody/application/handover-codes.js';
import { CustodyDeliveries, CustodyHandover } from '../../src/modules/custody/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
import { Sweep, type SweeperSpec } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PRICE = 14_900;
const COMMISSION = 2235;
const GST = 402;
const EARNING = 12_263;

type Method = 'ONLINE' | 'CASH_PICKUP' | 'COD';

const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

interface Setup {
  bookingId: string;
  shipmentId: string;
  tripId: string;
  senderId: string;
  travelerId: string;
  deliveryId: string;
  method: Method;
}

describe('seat reveal, approach taps, sync/overdue alerts, packing gap, review items (P6-05)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let category: string;
  const clock = new TestClock('2027-01-01T00:00:00Z');
  const messaging = new FakeMessagingAdapter();
  const workerMessaging = new FakeMessagingAdapter();
  const tokens = new Map<string, string>();
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- parties ---------------------------------------------------------------------------------------------
  let phoneSeq = 0;
  const signIn = async (kyc = 'VERIFIED'): Promise<string> => {
    clock.advance(31_000);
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
    const sub = (
      JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        sub: string;
      }
    ).sub;
    tokens.set(sub, token);
    await owner.query(`DELETE FROM app.kyc_record WHERE user_id = $1`, [sub]);
    await insertRow(owner, 'kyc_record', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: sub,
      status: kyc,
      verified_at: kyc === 'VERIFIED' ? clock.now() : null,
    });
    return sub;
  };

  // --- rows ------------------------------------------------------------------------------------------------
  /** A CONFIRMED booking on a BUS trip A (+1 day) → B (+1 day 4 h) with its delivery (PICKUP, DELIVERY round 1). */
  const setup = async (
    method: Method = 'ONLINE',
    parties: { senderId?: string; travelerId?: string; shiftDays?: number; mode?: string } = {},
  ): Promise<Setup> => {
    const travelerId = parties.travelerId ?? (await signIn());
    const senderId = parties.senderId ?? (await signIn());
    const shift = (parties.shiftDays ?? 0) * DAY;
    const departs = at(DAY + shift);
    const tripId = await rows.trip(owner, travelerId, {
      mode: parties.mode ?? 'BUS',
      train_number: parties.mode === 'TRAIN' ? '12951' : null,
      status: 'PUBLISHED',
      travel_date: departs.toISOString().slice(0, 10),
      first_departure_at: departs,
      last_arrival_at: at(DAY + 4 * HOUR + shift),
      published_at: at(-HOUR),
      cash_enabled: method !== 'ONLINE',
    });
    const stops: string[] = [];
    for (const [seq, offset] of [DAY + shift, DAY + 4 * HOUR + shift].entries()) {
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
      commission_paise: COMMISSION,
      gst_paise: GST,
      earning_paise: EARNING,
      payment_method: method,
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
      commission_paise: COMMISSION,
      gst_paise: GST,
      earning_paise: EARNING,
      declared_value_paise: 100_000,
      config_snapshot: JSON.stringify({}),
      payment_method: method,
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
        paymentMethod: method,
      }),
    );
    await owner.query(`UPDATE app.bkg_booking SET delivery_id = $2 WHERE id = $1`, [
      bookingId,
      deliveryId,
    ]);
    return { bookingId, shipmentId, tripId, senderId, travelerId, deliveryId, method };
  };

  // --- reads -----------------------------------------------------------------------------------------------
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<T> => {
    const { rows: found } = await owner.query<T>(sql, params);
    if (found[0] === undefined) throw new Error(`no row: ${sql}`);
    return found[0];
  };
  const events = async (name: string, aggregateId: string): Promise<Record<string, unknown>[]> =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY id`,
        [name, aggregateId],
      )
    ).rows.map((r) => r.payload);
  const stageRow = (deliveryId: string, name: string) =>
    one<{
      id: string;
      seat_revealed_at: Date | null;
      sync_alerted_at: Date | null;
      approach_30_at: Date | null;
      arrived_at: Date | null;
    }>(
      `SELECT id::text, seat_revealed_at, sync_alerted_at, approach_30_at, arrived_at FROM app.cur_handover_stage
        WHERE delivery_id = $1 AND stage = $2 ORDER BY round DESC LIMIT 1`,
      [deliveryId, name],
    );
  const setStage = (deliveryId: string, name: string, set: string, value: unknown) =>
    owner.query(
      `UPDATE app.cur_handover_stage SET ${set} = $3 WHERE delivery_id = $1 AND stage = $2`,
      [deliveryId, name, value],
    );
  /** Marks the parcel picked up without the handover flow (status only; the alert sweeps read nothing else). */
  const inTransit = (s: Setup) =>
    owner.query(`UPDATE app.cur_delivery SET status = 'IN_TRANSIT' WHERE id = $1`, [s.deliveryId]);
  /** Notifications of a delivery: `template:channel:recipient` (user id or `recipient`) with the deep link. */
  const notes = async (template: string, deliveryId: string): Promise<string[]> =>
    (
      await owner.query<{ channel: string; who: string; deep_link_path: string }>(
        `SELECT channel, COALESCE(user_id::text, 'recipient') AS who, deep_link_path FROM app.ntf_notification
          WHERE template_code = $1 AND (params->>'deliveryId' = $2 OR delivery_id = $2::uuid)
          ORDER BY channel, who`,
        [template, deliveryId],
      )
    ).rows.map((r) => `${r.channel}:${r.who}:${r.deep_link_path}`);
  const approach = (userId: string, deliveryId: string, body: Record<string, unknown>) =>
    request(server)
      .post(`/api/v1/deliveries/${deliveryId}/approach`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  /** The sweeper run twice in a row and twice at once (leases), plus two direct works at once (markers). */
  const sweepHard = async (spec: SweeperSpec, id?: string): Promise<void> => {
    const sweep = worker.app.get(Sweep);
    await sweep.run(spec);
    await sweep.run(spec);
    await Promise.all([sweep.run(spec), sweep.run(spec)]);
    if (id !== undefined) await Promise.all([spec.work(id), spec.work(id)]);
  };
  const sweeper = <T>(cls: new (...args: never[]) => T): T =>
    worker.app.get(cls, { strict: false });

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

  it('T-CSW-01: sweep-reveal sets seat_revealed_at once and emits once (run twice and concurrently); a DELIVERY round waits for the pickup; the seat only through trips.revealSeat after the reveal (logged SEAT_REVEAL), never in the event or a message; SEAT_REVEALED to the sender (pickup screen) and the recipient (r/:token)', async () => {
    const s = await setup();
    const crypto = worker.app.get(Crypto);
    await owner.query(`UPDATE app.rte_trip SET seat_enc = $2, coach_enc = $3 WHERE id = $1`, [
      s.tripId,
      await crypto.encrypt(Buffer.from('23', 'utf8'), `rte_trip.seat_enc:${s.tripId}`),
      await crypto.encrypt(Buffer.from('B2', 'utf8'), `rte_trip.coach_enc:${s.tripId}`),
    ]);
    const handover = worker.app.get(CustodyHandover, { strict: false });
    const viewer = { type: 'USER' as const, id: s.senderId };
    const seatLogs = async (): Promise<number> =>
      (
        await owner.query(
          `SELECT 1 FROM app.rte_sensitive_access WHERE trip_id = $1 AND kind = 'SEAT_REVEAL' AND booking_id = $2`,
          [s.tripId, s.bookingId],
        )
      ).rowCount ?? 0;

    // Before the reveal: no seat, nothing decrypted, nothing logged; the sweep does nothing.
    expect(await handover.seatFor(s.deliveryId, 'PICKUP', viewer)).toBeNull();
    await sweepHard(sweeper(RevealSweeper));
    expect((await stageRow(s.deliveryId, 'PICKUP')).seat_revealed_at).toBeNull();
    expect(await seatLogs()).toBe(0);

    // Both rounds due; only PICKUP is live (PENDING_PICKUP).
    await setStage(s.deliveryId, 'PICKUP', 'seat_reveal_at', at(-MINUTE));
    await setStage(s.deliveryId, 'DELIVERY', 'seat_reveal_at', at(-MINUTE));
    const pickupId = (await stageRow(s.deliveryId, 'PICKUP')).id;
    await sweepHard(sweeper(RevealSweeper), pickupId);
    expect((await stageRow(s.deliveryId, 'PICKUP')).seat_revealed_at).toEqual(clock.now());
    expect((await stageRow(s.deliveryId, 'DELIVERY')).seat_revealed_at).toBeNull();
    const revealed = await events('custody.delivery.seat_revealed', s.deliveryId);
    expect(revealed).toEqual([
      { deliveryId: s.deliveryId, bookingId: s.bookingId, stage: 'PICKUP' },
    ]);

    // After the reveal: the seat through network, one SEAT_REVEAL row per read.
    expect(await handover.seatFor(s.deliveryId, 'PICKUP', viewer)).toEqual({
      coach: 'B2',
      seat: '23',
      seatPosition: null,
    });
    expect(await seatLogs()).toBe(1);

    // The DELIVERY round is revealed at the first sweep after the pickup.
    await inTransit(s);
    await sweepHard(sweeper(RevealSweeper));
    expect((await stageRow(s.deliveryId, 'DELIVERY')).seat_revealed_at).not.toBeNull();
    expect((await events('custody.delivery.seat_revealed', s.deliveryId)).length).toBe(2);

    await worker.drain(['comms']);
    await worker.drain(['comms']); // a replay adds nothing
    expect(await notes('SEAT_REVEALED', s.deliveryId)).toEqual(
      [
        `IN_APP:${s.senderId}:/deliveries/${s.deliveryId}/pickup`,
        `WHATSAPP:recipient:recipient:${s.deliveryId}`,
      ].sort(),
    );
    const { rows: bodies } = await owner.query<{ params: unknown }>(
      `SELECT params FROM app.ntf_notification WHERE template_code = 'SEAT_REVEALED' AND delivery_id = $1
        OR params->>'deliveryId' = $1::text`,
      [s.deliveryId],
    );
    expect(JSON.stringify(bodies)).not.toMatch(/\b23\b|B2|seat"/i);
  });

  it('T-CSW-02: bus/car taps set approach_30_at / arrived_at once (a repeat is a no-op 200 with the first time) and notify the counterparty (sender for PICKUP, recipient for DELIVERY); train → STATE_CONFLICT TRAIN; not the traveler → NOT_FOUND; a stage that is not live → STATE_CONFLICT', async () => {
    const s = await setup();
    const first = await approach(s.travelerId, s.deliveryId, {
      stage: 'PICKUP',
      kind: 'THIRTY_MIN',
    });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toEqual({
      deliveryId: s.deliveryId,
      stage: 'PICKUP',
      kind: 'THIRTY_MIN',
      reportedAt: clock.now().toISOString(),
    });
    clock.advance(5 * MINUTE);
    const repeat = await approach(s.travelerId, s.deliveryId, {
      stage: 'PICKUP',
      kind: 'THIRTY_MIN',
    });
    expect(repeat.status).toBe(200);
    expect(repeat.body).toEqual(first.body);
    const arrived = await approach(s.travelerId, s.deliveryId, {
      stage: 'PICKUP',
      kind: 'ARRIVED',
    });
    expect(arrived.status).toBe(200);
    const row = await stageRow(s.deliveryId, 'PICKUP');
    expect(row.approach_30_at?.toISOString()).toBe(
      (first.body as { reportedAt: string }).reportedAt,
    );
    expect(row.arrived_at).toEqual(clock.now());
    expect(await events('custody.delivery.approach_reported', s.deliveryId)).toEqual([
      { deliveryId: s.deliveryId, bookingId: s.bookingId, stage: 'PICKUP', kind: 'THIRTY_MIN' },
      { deliveryId: s.deliveryId, bookingId: s.bookingId, stage: 'PICKUP', kind: 'ARRIVED' },
    ]);

    // The sender may not tap; the DELIVERY stage is not live before the pickup.
    expect(
      (await approach(s.senderId, s.deliveryId, { stage: 'PICKUP', kind: 'ARRIVED' })).status,
    ).toBe(404);
    const early = await approach(s.travelerId, s.deliveryId, {
      stage: 'DELIVERY',
      kind: 'ARRIVED',
    });
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'PENDING_PICKUP' });

    // DELIVERY stage of a car trip: the recipient is told.
    const car = await setup('ONLINE', { mode: 'CAR' });
    await inTransit(car);
    expect(
      (await approach(car.travelerId, car.deliveryId, { stage: 'DELIVERY', kind: 'ARRIVED' }))
        .status,
    ).toBe(200);

    // Train → STATE_CONFLICT TRAIN (the running status is used instead).
    const train = await setup('ONLINE', { mode: 'TRAIN' });
    const refused = await approach(train.travelerId, train.deliveryId, {
      stage: 'PICKUP',
      kind: 'THIRTY_MIN',
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'TRAIN' });
    expect(await events('custody.delivery.approach_reported', train.deliveryId)).toEqual([]);

    await worker.drain(['comms']);
    expect(await notes('TRAVELER_APPROACHING', s.deliveryId)).toEqual([
      `IN_APP:${s.senderId}:/deliveries/${s.deliveryId}/pickup`,
    ]);
    expect(await notes('TRAVELER_ARRIVED', s.deliveryId)).toEqual([
      `IN_APP:${s.senderId}:/deliveries/${s.deliveryId}/pickup`,
    ]);
    expect(await notes('TRAVELER_ARRIVED', car.deliveryId)).toEqual([
      `WHATSAPP:recipient:recipient:${car.deliveryId}`,
    ]);
  });

  it('T-CSW-03: an unverified round past sync_due_at without a report → sync_overdue(DEADLINE_PASSED) once (run twice and concurrently); with a pending report → none; a verified round → none', async () => {
    const s = await setup();
    const reported = await setup();
    const verified = await setup();
    for (const x of [s, reported, verified])
      await setStage(x.deliveryId, 'PICKUP', 'sync_due_at', at(-MINUTE));
    await setStage(reported.deliveryId, 'PICKUP', 'report_pending_at', at(-10 * MINUTE));
    await owner.query(
      `UPDATE app.cur_handover_stage SET verified_at = $2, verified_by_side = 'TRAVELER'
        WHERE delivery_id = $1 AND stage = 'PICKUP'`,
      [verified.deliveryId, at(-10 * MINUTE)],
    );

    await sweepHard(sweeper(SyncSweeper), (await stageRow(s.deliveryId, 'PICKUP')).id);
    expect(await events('custody.delivery.sync_overdue', s.deliveryId)).toEqual([
      {
        deliveryId: s.deliveryId,
        bookingId: s.bookingId,
        stage: 'PICKUP',
        cause: 'DEADLINE_PASSED',
      },
    ]);
    expect((await stageRow(s.deliveryId, 'PICKUP')).sync_alerted_at).toEqual(clock.now());
    expect(await events('custody.delivery.sync_overdue', reported.deliveryId)).toEqual([]);
    expect((await stageRow(reported.deliveryId, 'PICKUP')).sync_alerted_at).toBeNull();
    expect(await events('custody.delivery.sync_overdue', verified.deliveryId)).toEqual([]);

    // The report is resolved without a verification: the next sweep alerts, once.
    await setStage(reported.deliveryId, 'PICKUP', 'report_pending_at', null);
    await sweepHard(sweeper(SyncSweeper));
    expect((await events('custody.delivery.sync_overdue', reported.deliveryId)).length).toBe(1);
  });

  it('T-CSW-04: an IN_TRANSIT delivery past expected + grace → overdue once (run twice and concurrently), DELIVERY_OVERDUE to sender and traveler, no status change; inside the grace → none', async () => {
    const late = await setup();
    const inGrace = await setup();
    for (const x of [late, inGrace]) await inTransit(x);
    await owner.query(`UPDATE app.cur_delivery SET expected_arrival_at = $2 WHERE id = $1`, [
      late.deliveryId,
      at(-2 * HOUR - MINUTE),
    ]);
    await owner.query(`UPDATE app.cur_delivery SET expected_arrival_at = $2 WHERE id = $1`, [
      inGrace.deliveryId,
      at(-HOUR),
    ]);
    await sweepHard(sweeper(OverdueSweeper), late.deliveryId);
    const row = await one<{
      status: string;
      overdue_alerted_at: Date | null;
      expected_arrival_at: Date;
    }>(
      `SELECT status, overdue_alerted_at, expected_arrival_at FROM app.cur_delivery WHERE id = $1`,
      [late.deliveryId],
    );
    expect(row.status).toBe('IN_TRANSIT');
    expect(row.overdue_alerted_at).toEqual(clock.now());
    expect(await events('custody.delivery.overdue', late.deliveryId)).toEqual([
      {
        deliveryId: late.deliveryId,
        bookingId: late.bookingId,
        expectedArrivalAt: row.expected_arrival_at.toISOString(),
      },
    ]);
    expect(await events('custody.delivery.overdue', inGrace.deliveryId)).toEqual([]);

    await worker.drain(['comms']);
    expect(await notes('DELIVERY_OVERDUE', late.deliveryId)).toEqual(
      [
        `IN_APP:${late.senderId}:/deliveries/${late.deliveryId}`,
        `IN_APP:${late.travelerId}:/deliveries/${late.deliveryId}`,
      ].sort(),
    );
  });

  it('T-CSW-05: the sealed photo stored 16 min after the first contents photo → packing_gap once (gapSeconds 960); 10 min → none; no contents photo → none', async () => {
    const gap = worker.app.get(PackingGap, { strict: false });
    const db = worker.app.get(Db);
    const photo = (deliveryId: string, stage: string, uploadedAt: Date) =>
      insertRow(owner, 'cur_evidence', {
        id: randomUUID(),
        updated_at: clock.now(),
        delivery_id: deliveryId,
        stage,
        uploaded_by_actor_type: 'USER',
        object_key: `evidence/${deliveryId}/${randomUUID()}.jpg`,
        sha256: randomBytes(32),
        size_bytes: 1000,
        uploaded_at: uploadedAt,
        status: 'STORED',
      });
    const wide = await setup();
    await photo(wide.deliveryId, 'PACK_CONTENTS', at(-16 * MINUTE));
    await photo(wide.deliveryId, 'PACK_CONTENTS', at(-5 * MINUTE));
    const sealed = await photo(wide.deliveryId, 'PACK_SEALED', clock.now());
    const results = await Promise.all([
      db.tx(() => gap.check(wide.deliveryId, sealed)),
      db.tx(() => gap.check(wide.deliveryId, sealed)),
    ]);
    expect(results.sort()).toEqual([960, null]);
    expect(await db.tx(() => gap.check(wide.deliveryId, sealed))).toBeNull();
    expect(await events('custody.delivery.packing_gap', wide.deliveryId)).toEqual([
      { deliveryId: wide.deliveryId, bookingId: wide.bookingId, gapSeconds: 960 },
    ]);

    const narrow = await setup();
    await photo(narrow.deliveryId, 'PACK_CONTENTS', at(-10 * MINUTE));
    const sealedNarrow = await photo(narrow.deliveryId, 'PACK_SEALED', clock.now());
    expect(await db.tx(() => gap.check(narrow.deliveryId, sealedNarrow))).toBeNull();

    const alone = await setup();
    const sealedAlone = await photo(alone.deliveryId, 'PACK_SEALED', clock.now());
    expect(await db.tx(() => gap.check(alone.deliveryId, sealedAlone))).toBeNull();
    for (const x of [narrow, alone]) {
      expect(await events('custody.delivery.packing_gap', x.deliveryId)).toEqual([]);
    }
  });

  it('T-CSW-06: each of EARLY_DELIVERY, DELIVERY_OVERDUE, PHOTO_MISSING, HANDOVER_SYNC_OVERDUE, PACKING_GAP: one event → one item with delivery_id, booking_id and its SLA; redelivery of the same event → none; a second event while open → none', async () => {
    const db = worker.app.get(Db);
    const outbox = worker.app.get(Outbox);
    const items = worker.app.get(ReviewItems, { strict: false });
    const emit = (name: string, payload: Record<string, unknown>, aggregateId: string) =>
      db.tx(() =>
        outbox.emit({
          name: name as 'custody.delivery.packing_gap',
          aggregateType: 'delivery',
          aggregateId,
          payload: payload as never,
        }),
      );
    const sla = await owner.query<{ value: number }>(
      `SELECT (value #>> '{}')::int AS value FROM app.plt_config_value WHERE key = 'CFG-DISPUTE-SLA-DAYS'`,
    );
    const disputeDays = sla.rows[0]?.value ?? 5;
    const cases: {
      type: keyof typeof REVIEW_ITEM_SLA;
      event: string;
      payload: (x: Setup) => Record<string, unknown>;
      slaMs: number;
    }[] = [
      {
        type: 'EARLY_DELIVERY',
        event: 'custody.delivery.early_delivered',
        payload: (x) => ({
          deliveryId: x.deliveryId,
          bookingId: x.bookingId,
          expectedArrivalAt: at(DAY).toISOString(),
          verifiedAt: clock.now().toISOString(),
        }),
        slaMs: disputeDays * DAY,
      },
      {
        type: 'DELIVERY_OVERDUE',
        event: 'custody.delivery.overdue',
        payload: (x) => ({
          deliveryId: x.deliveryId,
          bookingId: x.bookingId,
          expectedArrivalAt: at(-3 * HOUR).toISOString(),
        }),
        slaMs: REVIEW_ITEM_SLA.DELIVERY_OVERDUE.maxMs,
      },
      {
        type: 'PHOTO_MISSING',
        event: 'custody.delivery.photo_missing',
        payload: (x) => ({ deliveryId: x.deliveryId, bookingId: x.bookingId, stage: 'PICKUP' }),
        slaMs: REVIEW_ITEM_SLA.PHOTO_MISSING.maxMs,
      },
      {
        type: 'HANDOVER_SYNC_OVERDUE',
        event: 'custody.delivery.sync_overdue',
        payload: (x) => ({
          deliveryId: x.deliveryId,
          bookingId: x.bookingId,
          stage: 'PICKUP',
          cause: 'DEADLINE_PASSED',
        }),
        slaMs: REVIEW_ITEM_SLA.HANDOVER_SYNC_OVERDUE.maxMs,
      },
      {
        type: 'PACKING_GAP',
        event: 'custody.delivery.packing_gap',
        payload: (x) => ({ deliveryId: x.deliveryId, bookingId: x.bookingId, gapSeconds: 960 }),
        slaMs: REVIEW_ITEM_SLA.PACKING_GAP.maxMs,
      },
    ];
    for (const c of cases) {
      const x = await setup();
      await emit(c.event, c.payload(x), x.deliveryId);
      await worker.drain(['backoffice']);
      const found = async () =>
        (
          await owner.query<{
            id: string;
            booking_id: string;
            trip_id: string | null;
            status: string;
            source_event_id: string;
            created_at: Date;
            sla_due_at: Date;
          }>(
            `SELECT id::text, booking_id::text, trip_id::text, status, source_event_id::text, created_at, sla_due_at
               FROM app.ops_review_item WHERE type = $1 AND delivery_id = $2`,
            [c.type, x.deliveryId],
          )
        ).rows;
      const [item, ...more] = await found();
      expect(more, c.type).toEqual([]);
      expect(item, c.type).toMatchObject({ booking_id: x.bookingId, status: 'OPEN' });
      expect(item?.trip_id, c.type).toBe(c.type === 'DELIVERY_OVERDUE' ? x.tripId : null);
      expect((item?.sla_due_at.getTime() ?? 0) - (item?.created_at.getTime() ?? 0), c.type).toBe(
        c.slaMs,
      );

      // Redelivery of the same event: the kernel (processed event) and the item (source_event_id) add nothing.
      await owner.query(`UPDATE app.plt_outbox SET relayed_at = NULL WHERE id = $1`, [
        item?.source_event_id,
      ]);
      await worker.drain(['backoffice']);
      expect(
        await items.open({
          type: c.type,
          tripId: null,
          userId: null,
          deliveryId: x.deliveryId,
          bookingId: x.bookingId,
          sourceEventId: item?.source_event_id ?? '',
          firstDepartureAt: null,
          cause: c.event,
        }),
        c.type,
      ).toBeNull();
      // A second event while the item is open opens nothing.
      clock.advance(MINUTE);
      await emit(c.event, c.payload(x), x.deliveryId);
      await worker.drain(['backoffice']);
      expect((await found()).length, c.type).toBe(1);
    }
  });

  it('T-CSW-07: CASH_CONFIRMED (sender → pickup screen; COD → recipient), PICKED_UP and DELIVERED (sender, traveler → /deliveries/:id; recipient → r/:token) once per event; no outbound message carries a code of the delivery (BR-42)', async () => {
    const db = worker.app.get(Db);
    const outbox = worker.app.get(Outbox);
    const emit = (name: string, payload: Record<string, unknown>, aggregateId: string) =>
      db.tx(() =>
        outbox.emit({
          name: name as 'marketplace.cash.confirmed',
          aggregateType: 'bkg_booking',
          aggregateId,
          payload: payload as never,
        }),
      );
    const cash = await setup('CASH_PICKUP');
    const cod = await setup('COD');
    const facts = (x: Setup, status: string) => ({
      bookingId: x.bookingId,
      shipmentId: x.shipmentId,
      tripId: x.tripId,
      senderId: x.senderId,
      travelerId: x.travelerId,
      initiator: 'SENDER',
      status,
    });
    const sentBefore = workerMessaging.templates.length;
    await emit(
      'marketplace.cash.confirmed',
      {
        bookingId: cash.bookingId,
        deliveryId: cash.deliveryId,
        stage: 'PICKUP',
        amountPaise: PRICE,
        senderId: cash.senderId,
        travelerId: cash.travelerId,
      },
      cash.bookingId,
    );
    await emit(
      'marketplace.cash.confirmed',
      {
        bookingId: cod.bookingId,
        deliveryId: cod.deliveryId,
        stage: 'DELIVERY',
        amountPaise: PRICE,
        senderId: cod.senderId,
        travelerId: cod.travelerId,
      },
      cod.bookingId,
    );
    for (const x of [cash, cod]) {
      await emit('marketplace.booking.picked_up', facts(x, 'IN_FULFILMENT'), x.bookingId);
      await emit('marketplace.booking.delivered', facts(x, 'IN_FULFILMENT'), x.bookingId);
    }
    await worker.drain(['comms']);
    await worker.drain(['comms']);

    expect(await notes('CASH_CONFIRMED', cash.deliveryId)).toEqual([
      `IN_APP:${cash.senderId}:/deliveries/${cash.deliveryId}/pickup`,
    ]);
    expect(await notes('CASH_CONFIRMED', cod.deliveryId)).toEqual([
      `WHATSAPP:recipient:recipient:${cod.deliveryId}`,
    ]);
    for (const template of ['PICKED_UP', 'DELIVERED']) {
      for (const x of [cash, cod]) {
        expect(await notes(template, x.deliveryId), template).toEqual(
          [
            `IN_APP:${x.senderId}:/deliveries/${x.deliveryId}`,
            `IN_APP:${x.travelerId}:/deliveries/${x.deliveryId}`,
            `WHATSAPP:recipient:recipient:${x.deliveryId}`,
          ].sort(),
        );
      }
    }

    // The recipient rows were sent with the r/<token> button; no template variable or button carries a code.
    const sent = workerMessaging.templates.slice(sentBefore);
    expect(sent.filter((t) => t.message.urlButtonParam?.startsWith('r/') === true).length).toBe(5);
    const crypto = worker.app.get(Crypto);
    const codes: string[] = [];
    for (const x of [cash, cod]) {
      const found = await owner.query<{ id: string; code_enc: Buffer }>(
        `SELECT c.id::text, c.code_enc FROM app.cur_handover_code c
           JOIN app.cur_handover_stage s ON s.id = c.handover_stage_id WHERE s.delivery_id = $1`,
        [x.deliveryId],
      );
      for (const r of found.rows) {
        codes.push((await crypto.decrypt(r.code_enc, codeAad(r.id))).toString('utf8'));
      }
    }
    expect(codes.length).toBe(8);
    const outbound = JSON.stringify(sent);
    for (const code of codes) expect(outbound).not.toContain(code);
  });
  it('T-NTF-CUS-01: each custody §17 template is created for its event, routed to the right person with its App Flow §10 deep link (recipient rows → r/:token), no code in any parameter or outbound message; en templates seeded for each channel', async () => {
    const db = worker.app.get(Db);
    const outbox = worker.app.get(Outbox);
    const emit = (name: string, payload: Record<string, unknown>, aggregateId: string) =>
      db.tx(() =>
        outbox.emit({
          name: name as 'custody.delivery.seat_revealed',
          aggregateType: 'test',
          aggregateId,
          payload: payload as never,
        }),
      );
    const s = await setup('CASH_PICKUP');
    const d = s.deliveryId;
    const facts = (status: string) => ({
      bookingId: s.bookingId,
      shipmentId: s.shipmentId,
      tripId: s.tripId,
      senderId: s.senderId,
      travelerId: s.travelerId,
      initiator: 'SENDER',
      status,
    });
    const sentBefore = workerMessaging.templates.length;
    await emit(
      'marketplace.booking.confirmed',
      { ...facts('CONFIRMED'), paymentMethod: 'CASH_PICKUP' },
      s.bookingId,
    );
    for (const stage of ['PICKUP', 'DELIVERY', 'RETURN']) {
      await emit(
        'custody.delivery.seat_revealed',
        { deliveryId: d, bookingId: s.bookingId, stage },
        d,
      );
    }
    for (const [stage, kind] of [
      ['PICKUP', 'THIRTY_MIN'],
      ['PICKUP', 'ARRIVED'],
      ['DELIVERY', 'THIRTY_MIN'],
      ['DELIVERY', 'ARRIVED'],
    ] as const) {
      await emit(
        'custody.delivery.approach_reported',
        { deliveryId: d, bookingId: s.bookingId, stage, kind },
        d,
      );
    }
    await emit(
      'marketplace.cash.confirmed',
      {
        bookingId: s.bookingId,
        deliveryId: d,
        stage: 'PICKUP',
        amountPaise: PRICE,
        senderId: s.senderId,
        travelerId: s.travelerId,
      },
      s.bookingId,
    );
    await emit('marketplace.booking.picked_up', facts('IN_FULFILMENT'), s.bookingId);
    const report = {
      pendingReportId: randomUUID(),
      bookingId: s.bookingId,
      type: 'SENDER_CANCEL',
      applyAt: at(HOUR).toISOString(),
      senderId: s.senderId,
      travelerId: s.travelerId,
    };
    await emit('marketplace.pending_report.held', report, s.bookingId);
    await emit('marketplace.pending_report.superseded', report, s.bookingId);
    await emit(
      'custody.delivery.overdue',
      { deliveryId: d, bookingId: s.bookingId, expectedArrivalAt: at(-3 * HOUR).toISOString() },
      d,
    );
    await emit('marketplace.booking.delivered', facts('IN_FULFILMENT'), s.bookingId);
    await worker.drain(['comms']);
    await worker.drain(['comms']); // nothing twice

    const codes = [
      'RECIPIENT_LINK',
      'SEAT_REVEALED',
      'TRAVELER_APPROACHING',
      'TRAVELER_ARRIVED',
      'CASH_CONFIRMED',
      'PICKED_UP',
      'DELIVERED',
      'REPORT_HELD',
      'REPORT_SUPERSEDED',
      'DELIVERY_OVERDUE',
    ];
    const found = await owner.query<{ t: string; params: Record<string, unknown> }>(
      `SELECT template_code || ':' || channel || ':' || COALESCE(user_id::text, 'recipient') || ':' ||
              deep_link_path AS t, params
         FROM app.ntf_notification
        WHERE template_code = ANY($1::text[])
          AND (user_id = ANY($2::uuid[]) OR deep_link_path = 'recipient:' || $3)`,
      [codes, [s.senderId, s.travelerId], d],
    );
    const sender = `IN_APP:${s.senderId}`;
    const traveler = `IN_APP:${s.travelerId}`;
    const recipient = `WHATSAPP:recipient:recipient:${d}`;
    const page = `/deliveries/${d}`;
    const booking = `/bookings/${s.bookingId}`;
    expect(found.rows.map((r) => r.t).sort()).toEqual(
      [
        `RECIPIENT_LINK:${recipient}`,
        `SEAT_REVEALED:${sender}:${page}/pickup`,
        `SEAT_REVEALED:${recipient}`,
        `SEAT_REVEALED:${sender}:${page}/return`,
        `TRAVELER_APPROACHING:${sender}:${page}/pickup`,
        `TRAVELER_ARRIVED:${sender}:${page}/pickup`,
        `TRAVELER_APPROACHING:${recipient}`,
        `TRAVELER_ARRIVED:${recipient}`,
        `CASH_CONFIRMED:${sender}:${page}/pickup`,
        `PICKED_UP:${sender}:${page}`,
        `PICKED_UP:${traveler}:${page}`,
        `PICKED_UP:${recipient}`,
        `REPORT_HELD:${sender}:${booking}`,
        `REPORT_HELD:${traveler}:${booking}`,
        `REPORT_SUPERSEDED:${sender}:${booking}`,
        `REPORT_SUPERSEDED:${traveler}:${booking}`,
        `DELIVERY_OVERDUE:${sender}:${page}`,
        `DELIVERY_OVERDUE:${traveler}:${page}`,
        `DELIVERED:${sender}:${page}`,
        `DELIVERED:${traveler}:${page}`,
        `DELIVERED:${recipient}`,
      ].sort(),
    );

    // Parameters name ids (and the stage) only; no code of the delivery in any parameter or outbound message.
    const crypto = worker.app.get(Crypto);
    const mine = await owner.query<{ id: string; code_enc: Buffer }>(
      `SELECT c.id::text, c.code_enc FROM app.cur_handover_code c
         JOIN app.cur_handover_stage st ON st.id = c.handover_stage_id WHERE st.delivery_id = $1`,
      [d],
    );
    const deliveryCodes: string[] = [];
    for (const r of mine.rows) {
      deliveryCodes.push((await crypto.decrypt(r.code_enc, codeAad(r.id))).toString('utf8'));
    }
    expect(deliveryCodes).toHaveLength(4);
    const text = JSON.stringify([
      found.rows.map((r) => r.params),
      workerMessaging.templates.slice(sentBefore),
    ]);
    for (const code of deliveryCodes)
      expect(text).not.toMatch(new RegExp(`(?<!\\d)${code}(?!\\d)`));
    for (const r of found.rows) {
      for (const key of Object.keys(r.params)) {
        expect(['deliveryId', 'bookingId', 'stage', 'pendingReportId']).toContain(key);
      }
    }

    // Every template can be rendered: English WhatsApp rows for all, in-app rows for the account-holder ones.
    const seeded = await owner.query<{ k: string }>(
      `SELECT DISTINCT code || ':' || channel AS k FROM app.ntf_template
        WHERE language = 'en' AND code = ANY($1::text[])`,
      [codes],
    );
    const have = new Set(seeded.rows.map((r) => r.k));
    for (const code of codes) expect(have.has(`${code}:WHATSAPP`), code).toBe(true);
    for (const code of codes.filter((c) => c !== 'RECIPIENT_LINK')) {
      expect(have.has(`${code}:IN_APP`), code).toBe(true);
    }
  });
});

// Marketplace sweepers (Plan P4-05; marketplace spec §10, §20; BOOK-004, SHIP-005, TRIP-006, BR-11; network OP-9;
// OP-7, OP-23, OP-25): T-SWM-01 … T-SWM-04. The sweepers run in the worker's modules (worker_rw) through the kernel
// `sweep` on a test clock; parcels, trips and bookings are inserted as rows (owner), each test with its own parties.
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import { SHORT_CODE_ALPHABET } from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import {
  RequestExpirySweeper,
  ShipmentExpirySweeper,
  TripProgressSweeper,
} from '../../src/modules/marketplace/booking/application/sweepers.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Db } from '../../src/platform/db/index.js';
import { Sweep, type SweeperSpec } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

interface Trip {
  id: string;
  travelerId: string;
  pickup: string;
  delivery: string;
}

describe('marketplace sweepers (P4-05)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let secondDb: Db;
  let requests: RequestExpirySweeper;
  let parcels: ShipmentExpirySweeper;
  let trips: TripProgressSweeper;
  let cityA: string;
  let cityB: string;
  let category: string;
  const clock = new TestClock('2026-12-29T00:00:00Z');
  const logs = captureLogs();
  const metrics: string[] = [];
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);
  const sweep = (spec: SweeperSpec, instance: Sweep = worker.app.get(Sweep)) => instance.run(spec);
  /** Past every lease of the previous run (2 min), so the next run claims again. */
  const pastLease = (): void => {
    clock.advance(3 * MINUTE);
  };

  // --- rows ------------------------------------------------------------------------------------------------
  const parcel = async (
    over: Record<string, unknown> = {},
  ): Promise<{ id: string; senderId: string }> => {
    const senderId = await rows.user(owner);
    const id = await rows.shipment(owner, senderId, {
      ...publishedShipment(cityA, cityB, category),
      expires_at: at(DAY),
      ...over,
    });
    return { id, senderId };
  };
  /** A trip with two stops (A → B), departing and arriving at the given offsets; its own traveler. */
  const trip = async (status: string, departs: number, arrives: number): Promise<Trip> => {
    const travelerId = await rows.user(owner);
    const first = at(departs);
    const id = await rows.trip(owner, travelerId, {
      status,
      travel_date: first.toISOString().slice(0, 10),
      first_departure_at: first,
      last_arrival_at: at(arrives),
      published_at: status === 'PENDING_VERIFICATION' ? null : at(-DAY),
    });
    const pickup = await rows.stop(owner, id, await rows.place(owner, cityA), { seq: 0 });
    const delivery = await rows.stop(owner, id, await rows.place(owner, cityB), { seq: 1 });
    return { id, travelerId, pickup, delivery };
  };
  const booking = async (
    p: { id: string; senderId: string },
    t: Trip,
    over: Record<string, unknown> = {},
  ): Promise<string> => {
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
      valid_until: at(HOUR),
    });
    return insertRow(owner, 'bkg_booking', {
      id: randomUUID(),
      updated_at: clock.now(),
      short_code: shortCode(),
      shipment_id: p.id,
      trip_id: t.id,
      sender_id: p.senderId,
      traveler_id: t.travelerId,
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
      request_expires_at: at(HOUR),
      ...over,
    });
  };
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
  const events = async (name: string, aggregateId: string): Promise<Record<string, unknown>[]> =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2`,
        [name, aggregateId],
      )
    ).rows.map((r) => r.payload);
  const bookingStateEvents = async (id: string): Promise<{ to_status: string; cause: string }[]> =>
    (
      await owner.query<{ to_status: string; cause: string }>(
        `SELECT to_status, cause FROM app.bkg_state_event WHERE aggregate_id = $1 ORDER BY created_at, id`,
        [id],
      )
    ).rows;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs,
      metricLines: metrics,
    });
    secondDb = new Db({ url: database.urls.worker, poolMax: 4 });
    requests = worker.app.get(RequestExpirySweeper);
    parcels = worker.app.get(ShipmentExpirySweeper);
    trips = worker.app.get(TripProgressSweeper);
    [cityA, cityB] = [await rows.city(owner), await rows.city(owner)];
    category = await rows.category(owner);
  }, 240_000);

  afterAll(async () => {
    await secondDb.onModuleDestroy();
    await worker.close();
    await owner.end();
    await database.stop();
  });

  it('T-SWM-01: a request or offer past request_expires_at → EXPIRED by sweep-requests with marketplace.booking.expired; not due → untouched; two workers → each processed once (lease)', async () => {
    const t = await trip('PUBLISHED', 2 * DAY, 2 * DAY + 4 * HOUR);
    const requested = await booking(await parcel(), t, { request_expires_at: at(10 * MINUTE) });
    const offered = await booking(await parcel(), t, {
      status: 'OFFERED',
      initiator: 'TRAVELER',
      request_expires_at: at(10 * MINUTE),
    });
    const notDue = await booking(await parcel(), t, { request_expires_at: at(2 * HOUR) });

    clock.advance(11 * MINUTE);
    await sweep(requests);
    for (const id of [requested, offered]) {
      expect(await bookingRow(id)).toMatchObject({ status: 'EXPIRED', cancel_reason: null });
      expect((await bookingStateEvents(id)).at(-1)).toEqual({
        to_status: 'EXPIRED',
        cause: 'EXPIRED',
      });
      const [payload, ...more] = await events('marketplace.booking.expired', id);
      expect(more).toHaveLength(0);
      expect(payload).toMatchObject({ bookingId: id, tripId: t.id, status: 'EXPIRED' });
    }
    expect((await bookingRow(notDue))?.status).toBe('REQUESTED');
    expect(await events('marketplace.booking.expired', notDue)).toHaveLength(0);

    // A due booking answered before the sweeper's transaction: the re-check leaves it alone.
    const answered = await booking(await parcel(), t, {
      status: 'REJECTED',
      request_expires_at: null,
    });
    await requests.work(answered);
    expect((await bookingRow(answered))?.status).toBe('REJECTED');

    // Two workers in parallel on newly due bookings: each expires exactly once.
    const parallel: string[] = [];
    for (let i = 0; i < 4; i++) {
      parallel.push(await booking(await parcel(), t, { request_expires_at: at(MINUTE) }));
    }
    clock.advance(2 * MINUTE);
    const [a, b] = await Promise.all([
      sweep(requests, new Sweep(worker.app.get(Db), clock, 'host-a:1')),
      sweep(requests, new Sweep(secondDb, clock, 'host-b:2')),
    ]);
    expect(a.failed + b.failed).toBe(0);
    for (const id of parallel) {
      expect((await bookingRow(id))?.status).toBe('EXPIRED');
      expect(await events('marketplace.booking.expired', id)).toHaveLength(1);
    }
    const leases = await owner.query(
      `SELECT 1 FROM app.plt_sweep_lease WHERE sweeper = 'marketplace.sweep-requests' AND entity_id = ANY($1::uuid[])`,
      [parallel],
    );
    expect(leases.rows).toHaveLength(parallel.length);
  });

  it('T-SWM-02: an OPEN parcel past its window → EXPIRED, its REQUESTED/OFFERED → CANCELLED_BY_SYSTEM PARCEL_EXPIRED, marketplace.shipment.expired emitted; a LOCKED parcel is untouched', async () => {
    const p = await parcel({ expires_at: at(30 * MINUTE) });
    const [t1, t2] = [
      await trip('PUBLISHED', 2 * DAY, 2 * DAY + 4 * HOUR),
      await trip('PUBLISHED', 2 * DAY, 2 * DAY + 4 * HOUR),
    ];
    const requested = await booking(p, t1, { request_expires_at: at(2 * HOUR) });
    const offered = await booking(p, t2, {
      status: 'OFFERED',
      initiator: 'TRAVELER',
      request_expires_at: at(2 * HOUR),
    });
    const notDue = await parcel({ expires_at: at(2 * HOUR) });
    const locked = await parcel({ status: 'LOCKED', expires_at: at(30 * MINUTE) });
    const t3 = await trip('PUBLISHED', 2 * DAY, 2 * DAY + 4 * HOUR);
    const live = await booking(locked, t3, confirmed);

    clock.advance(31 * MINUTE);
    await sweep(parcels);
    expect(await statusOf('shp_shipment', p.id)).toBe('EXPIRED');
    for (const [id, from] of [
      [requested, 'REQUESTED'],
      [offered, 'OFFERED'],
    ] as const) {
      expect(await bookingRow(id)).toEqual({
        status: 'CANCELLED_BY_SYSTEM',
        cancel_reason: 'PARCEL_EXPIRED',
      });
      expect(await events('marketplace.booking.cancelled', id)).toEqual([
        expect.objectContaining({
          bookingId: id,
          status: 'CANCELLED_BY_SYSTEM',
          fromStatus: from,
          cancelReason: 'PARCEL_EXPIRED',
        }),
      ]);
    }
    expect(await events('marketplace.shipment.expired', p.id)).toEqual([
      { shipmentId: p.id, senderId: p.senderId },
    ]);
    expect(await statusOf('shp_shipment', notDue.id)).toBe('OPEN');
    expect(await events('marketplace.shipment.expired', notDue.id)).toHaveLength(0);

    // LOCKED: not listed as due, and the re-check leaves it alone if worked anyway.
    expect(await parcels.listDue(clock.now(), 1000)).not.toContain(locked.id);
    await parcels.work(locked.id);
    expect(await statusOf('shp_shipment', locked.id)).toBe('LOCKED');
    expect((await bookingRow(live))?.status).toBe('CONFIRMED');
    expect(await events('marketplace.shipment.expired', locked.id)).toHaveLength(0);

    // A second run (past the lease): nothing more.
    pastLease();
    await sweep(parcels);
    expect(await events('marketplace.shipment.expired', p.id)).toHaveLength(1);
  });

  it('T-SWM-03: a due trip with a CONFIRMED booking → IN_PROGRESS; with none → EXPIRED; WITHDRAWN with none → EXPIRED; PENDING_VERIFICATION at departure → EXPIRED', async () => {
    const withBooking = await trip('PUBLISHED', 10 * MINUTE, 5 * HOUR);
    await booking(await parcel({ status: 'LOCKED' }), withBooking, confirmed);
    const withAap = await trip('WITHDRAWN', 10 * MINUTE, 5 * HOUR);
    await booking(await parcel({ status: 'LOCKED' }), withAap, {
      status: 'ACCEPTED_AWAITING_PAYMENT',
      request_expires_at: null,
      accepted_at: clock.now(),
      payment_due_at: at(HOUR),
    });
    const empty = await trip('PUBLISHED', 10 * MINUTE, 5 * HOUR);
    // A request still pending at departure is not live: the trip expires.
    await booking(await parcel(), empty, { request_expires_at: at(DAY) });
    const withdrawn = await trip('WITHDRAWN', 10 * MINUTE, 5 * HOUR);
    const pending = await trip('PENDING_VERIFICATION', 10 * MINUTE, 5 * HOUR);
    const later = await trip('PUBLISHED', 2 * HOUR, 6 * HOUR);
    const laterPending = await trip('PENDING_VERIFICATION', 2 * HOUR, 6 * HOUR);

    clock.advance(11 * MINUTE);
    await sweep(trips);
    expect(await statusOf('rte_trip', withBooking.id)).toBe('IN_PROGRESS');
    expect(await statusOf('rte_trip', withAap.id)).toBe('IN_PROGRESS'); // OP-25: AAP is live
    expect(await statusOf('rte_trip', empty.id)).toBe('EXPIRED');
    expect(await statusOf('rte_trip', withdrawn.id)).toBe('EXPIRED');
    expect(await statusOf('rte_trip', pending.id)).toBe('EXPIRED'); // network OP-9
    expect(await statusOf('rte_trip', later.id)).toBe('PUBLISHED');
    expect(await statusOf('rte_trip', laterPending.id)).toBe('PENDING_VERIFICATION');

    // A cancelled trip worked anyway is left alone (re-check).
    const cancelled = await trip('PUBLISHED', 10 * MINUTE, 5 * HOUR);
    await owner.query(
      `UPDATE app.rte_trip SET status = 'CANCELLED', cancelled_at = $2, cancel_reason = 'PLANS_CHANGED' WHERE id = $1`,
      [cancelled.id, clock.now()],
    );
    await trips.work(cancelled.id);
    expect(await statusOf('rte_trip', cancelled.id)).toBe('CANCELLED');
  });

  it('T-SWM-04: IN_PROGRESS past last arrival with a CONFIRMED booking → stays IN_PROGRESS (stub "not delivered"); with none → COMPLETED; before last arrival → untouched', async () => {
    const withBooking = await trip('IN_PROGRESS', -4 * HOUR, 10 * MINUTE);
    await booking(await parcel({ status: 'LOCKED' }), withBooking, confirmed);
    const empty = await trip('IN_PROGRESS', -4 * HOUR, 10 * MINUTE);
    const enRoute = await trip('IN_PROGRESS', -4 * HOUR, 3 * HOUR);

    clock.advance(11 * MINUTE);
    const due = await trips.listDue(clock.now(), 1000);
    expect(due).toEqual(expect.arrayContaining([withBooking.id, empty.id]));
    expect(due).not.toContain(enRoute.id);
    await sweep(trips);
    expect(await statusOf('rte_trip', withBooking.id)).toBe('IN_PROGRESS');
    expect(await statusOf('rte_trip', empty.id)).toBe('COMPLETED');
    expect(await statusOf('rte_trip', enRoute.id)).toBe('IN_PROGRESS');

    // Re-checked every run: still listed, still IN_PROGRESS (never completed by the timer, BR-11).
    pastLease();
    expect(await trips.listDue(clock.now(), 1000)).toContain(withBooking.id);
    await sweep(trips);
    expect(await statusOf('rte_trip', withBooking.id)).toBe('IN_PROGRESS');
    expect(await trips.listDue(clock.now(), 1000)).not.toContain(empty.id);
  });
});

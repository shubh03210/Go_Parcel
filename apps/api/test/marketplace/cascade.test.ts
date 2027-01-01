// Restriction cascade and resume publish (Plan P4-07; marketplace spec §12, §20; AUTH-005, KYC-003, PD-26, TRIP-006;
// OP-29, OP-30): T-CAS-01 … T-CAS-05. The cascade handlers, the comms consumer and the match alerts run in the
// worker's modules (worker_rw) on a test clock. Restrictions, suspensions and re-verifications go through the access
// contracts, so the access events are the real ones; trips, parcels and bookings are inserted as rows (owner).
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import {
  type Actor,
  type EventName,
  type EventPayload,
  SHORT_CODE_ALPHABET,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { AccessAccounts, AccessKyc } from '../../src/modules/access/contracts/index.js';
import { RestrictionCascade } from '../../src/modules/marketplace/booking/application/cascade.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Db } from '../../src/platform/db/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };

const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

interface Trip {
  id: string;
  travelerId: string;
  pickup: string;
  delivery: string;
}
interface Parcel {
  id: string;
  senderId: string;
}
type ItemPayload = EventPayload<'marketplace.cascade.item_due'>;

describe('restriction cascade and resume publish (P4-07)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let db: Db;
  let outbox: Outbox;
  let accounts: AccessAccounts;
  let kyc: AccessKyc;
  let cascade: RestrictionCascade;
  let category: string;
  const clock = new TestClock('2026-12-29T00:00:00Z');
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- rows ------------------------------------------------------------------------------------------------
  /** An ACTIVE user with a profile (in-app notifications) and a VERIFIED KYC record. */
  const user = async (): Promise<string> => {
    const id = await rows.user(owner);
    await owner.query(
      `INSERT INTO app.usr_profile (user_id, updated_at, display_first_name, last_name_initial)
       VALUES ($1, $2, 'Asha', 'V')`,
      [id, clock.now()],
    );
    await insertRow(owner, 'kyc_record', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: id,
      status: 'VERIFIED',
      verified_at: clock.now(),
    });
    return id;
  };
  const corridor = async (): Promise<[string, string]> => [
    await rows.city(owner),
    await rows.city(owner),
  ];
  /** A PUBLISHED BUS trip a → b departing at `departs` (4 h long), 2 S slots, 15 kg; its traveler unless given. */
  const trip = async (
    [a, b]: [string, string],
    traveler?: string,
    departs = 2 * DAY,
    used = { slots: 0, weightG: 0 },
  ): Promise<Trip> => {
    const travelerId = traveler ?? (await user());
    const first = at(departs);
    const id = await rows.trip(owner, travelerId, {
      mode: 'BUS',
      status: 'PUBLISHED',
      travel_date: first.toISOString().slice(0, 10),
      first_departure_at: first,
      last_arrival_at: at(departs + 4 * HOUR),
      cash_enabled: false,
      published_at: at(-HOUR),
    });
    const stops: string[] = [];
    for (const [seq, city] of [a, b].entries()) {
      const place = await rows.place(owner, city, {
        type: 'BUS_STAND',
        name: `Stand ${String(seq)} ${randomUUID().slice(0, 4)}`,
        is_public: true,
      });
      stops.push(
        await rows.stop(owner, id, place, {
          seq,
          sched_arrival: seq === 0 ? null : at(departs + 4 * HOUR),
          sched_departure: seq === 0 ? first : null,
          halt_minutes: 10,
          cum_distance_m: seq === 0 ? 0 : 190_000,
          distance_source: seq === 0 ? 'SCHEDULE' : 'ROUTING',
        }),
      );
    }
    await insertRow(owner, 'rte_trip_weight', {
      trip_id: id,
      weight_cap_g: 15_000,
      weight_used_g: used.weightG,
    });
    for (const size of ['S', 'M', 'L'] as const) {
      await insertRow(owner, 'rte_trip_capacity', {
        trip_id: id,
        size_class: size,
        slots_total: size === 'L' ? 0 : 2,
        slots_used: size === 'S' ? used.slots : 0,
      });
    }
    return { id, travelerId, pickup: stops[0] as string, delivery: stops[1] as string };
  };
  /** A parcel a → b (OPEN unless `status`), S, 1 kg, window +12 h … +4 days; its sender unless given. */
  const parcel = async (
    [a, b]: [string, string],
    sender?: string,
    status = 'OPEN',
  ): Promise<Parcel> => {
    const senderId = sender ?? (await user());
    const id = await rows.shipment(owner, senderId, {
      ...publishedShipment(a, b, category),
      status,
      size_class: 'S',
      weight_g: 1000,
      window_start: at(12 * HOUR),
      window_end: at(4 * DAY),
      published_at: at(-HOUR),
      expires_at: at(4 * DAY),
    });
    return { id, senderId };
  };
  const booking = async (
    p: Parcel,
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
  const offered = { status: 'OFFERED', initiator: 'TRAVELER' };
  const awaitingPayment = {
    status: 'ACCEPTED_AWAITING_PAYMENT',
    request_expires_at: null,
    accepted_at: clock.now(),
    payment_due_at: new Date(clock.now().getTime() + 30 * MINUTE),
  };
  const confirmed = {
    status: 'CONFIRMED',
    request_expires_at: null,
    accepted_at: clock.now(),
    confirmed_at: clock.now(),
  };

  // --- actions -----------------------------------------------------------------------------------------------
  const run = () => worker.drain(['marketplace', 'comms']);
  const restrict = (userId: string, reason: 'DUES' | 'RELIABILITY' = 'DUES') =>
    db.tx(() => accounts.restrict(userId, reason, SYSTEM));
  const lift = (userId: string, reason: 'DUES' | 'RELIABILITY' = 'DUES') =>
    db.tx(() => accounts.liftRestriction(userId, reason, SYSTEM));
  const suspend = (userId: string) => db.tx(() => accounts.suspend(userId, 'RISK', SYSTEM));
  const reverify = (userId: string) =>
    db.tx(() => kyc.requireReverify(userId, 'OPS_REQUEST', SYSTEM));
  const emit = <N extends EventName>(name: N, payload: EventPayload<N>): Promise<string> =>
    db.tx(() => outbox.emit({ name, aggregateType: 'test', aggregateId: randomUUID(), payload }));

  // --- reads -------------------------------------------------------------------------------------------------
  const bookingRow = async (id: string) =>
    (
      await owner.query<{
        status: string;
        cancel_reason: string | null;
        ops_attention: string | null;
      }>(`SELECT status, cancel_reason, ops_attention FROM app.bkg_booking WHERE id = $1`, [id])
    ).rows[0];
  const statusOf = async (table: 'shp_shipment' | 'rte_trip', id: string): Promise<string> =>
    (await owner.query<{ status: string }>(`SELECT status FROM app.${table} WHERE id = $1`, [id]))
      .rows[0]?.status ?? 'MISSING';
  const causes = async (
    table: 'shp_state_event' | 'rte_state_event' | 'bkg_state_event',
    id: string,
  ): Promise<string[]> =>
    (
      await owner.query<{ cause: string }>(
        `SELECT cause FROM app.${table} WHERE aggregate_id = $1 ORDER BY created_at, id`,
        [id],
      )
    ).rows.map((r) => r.cause);
  const events = async (name: string, aggregateId: string): Promise<Record<string, unknown>[]> =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY created_at, id`,
        [name, aggregateId],
      )
    ).rows.map((r) => r.payload);
  const itemsOf = async (userId: string): Promise<ItemPayload[]> =>
    (
      await owner.query<{ payload: ItemPayload }>(
        `SELECT payload FROM app.plt_outbox
          WHERE event_name = 'marketplace.cascade.item_due' AND payload->>'userId' = $1
          ORDER BY created_at, id`,
        [userId],
      )
    ).rows.map((r) => r.payload);
  const capacityOf = async (tripId: string) =>
    (
      await owner.query<{ slots_used: number; weight_used_g: number }>(
        `SELECT c.slots_used, w.weight_used_g FROM app.rte_trip_capacity c
           JOIN app.rte_trip_weight w ON w.trip_id = c.trip_id
          WHERE c.trip_id = $1 AND c.size_class = 'S'`,
        [tripId],
      )
    ).rows[0];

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
    db = worker.app.get(Db);
    outbox = worker.app.get(Outbox);
    accounts = worker.app.get(AccessAccounts);
    kyc = worker.app.get(AccessKyc);
    cascade = worker.app.get(RestrictionCascade);
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await owner.end();
    await database.stop();
  });

  /** The user's PUBLISHED trip with a REQUESTED booking, and OPEN parcel with an OFFERED booking. */
  const scenario = async (userId: string) => {
    const pair = await corridor();
    const t = await trip(pair, userId);
    const requested = await booking(await parcel(pair), t);
    const p = await parcel(pair, userId);
    const offer = await booking(p, await trip(pair), offered);
    return { t, requested, p, offer };
  };

  it('T-CAS-01: each of access.user.restricted, .suspended and access.kyc.reverify_required → PUBLISHED trips WITHDRAWN with their REQUESTED/OFFERED cancelled ACCOUNT_RESTRICTED; OPEN parcels → DRAFT with theirs cancelled; runs once per event', async () => {
    const triggers: [string, (u: string) => Promise<unknown>][] = [
      ['DUES', (u) => restrict(u)],
      ['SUSPENDED', suspend],
      ['KYC_REVERIFY', reverify],
    ];
    for (const [trigger, act] of triggers) {
      const u = await user();
      const s = await scenario(u);
      await act(u);
      await run();
      expect(await statusOf('rte_trip', s.t.id), trigger).toBe('WITHDRAWN');
      expect((await causes('rte_state_event', s.t.id)).at(-1)).toBe(`WITHDRAWN:${trigger}`);
      expect(await statusOf('shp_shipment', s.p.id), trigger).toBe('DRAFT');
      expect((await causes('shp_state_event', s.p.id)).at(-1)).toBe(`UNPUBLISHED:${trigger}`);
      for (const id of [s.requested, s.offer]) {
        expect(await bookingRow(id), trigger).toMatchObject({
          status: 'CANCELLED_BY_SYSTEM',
          cancel_reason: 'ACCOUNT_RESTRICTED',
        });
        expect((await causes('bkg_state_event', id)).at(-1)).toBe('CANCELLED:ACCOUNT_RESTRICTED');
        const [cancelled, ...more] = await events('marketplace.booking.cancelled', id);
        expect(more).toEqual([]);
        expect(cancelled).toMatchObject({
          cancelReason: 'ACCOUNT_RESTRICTED',
          status: 'CANCELLED_BY_SYSTEM',
        });
      }
      // One item per aggregate, in the OP-30 order (trips before parcels), once.
      expect((await itemsOf(u)).map((i) => [i.kind, i.aggregateId, i.trigger])).toEqual([
        ['TRIP', s.t.id, trigger],
        ['SHIPMENT', s.p.id, trigger],
      ]);
    }
  });

  it('T-CAS-02: traveler with an AAP booking restricted → CANCELLED_BY_SYSTEM ACCOUNT_RESTRICTED, capacity released, parcel OPEN; a restricted sender’s parcel goes on to DRAFT (OP-30)', async () => {
    const pair = await corridor();
    const traveler = await user();
    const t = await trip(pair, traveler, 2 * DAY, { slots: 1, weightG: 1000 });
    const p = await parcel(pair, undefined, 'LOCKED');
    const aap = await booking(p, t, awaitingPayment);
    await restrict(traveler);
    await run();
    expect(await bookingRow(aap)).toMatchObject({
      status: 'CANCELLED_BY_SYSTEM',
      cancel_reason: 'ACCOUNT_RESTRICTED',
    });
    expect(await events('marketplace.booking.cancelled', aap)).toEqual([
      expect.objectContaining({
        fromStatus: 'ACCEPTED_AWAITING_PAYMENT',
        cancelReason: 'ACCOUNT_RESTRICTED',
      }),
    ]);
    expect(await capacityOf(t.id)).toEqual({ slots_used: 0, weight_used_g: 0 });
    expect(await statusOf('shp_shipment', p.id)).toBe('OPEN');
    expect((await causes('shp_state_event', p.id)).at(-1)).toBe('UNLOCKED:ACCOUNT_RESTRICTED');
    expect(await statusOf('rte_trip', t.id)).toBe('WITHDRAWN');
    expect((await itemsOf(traveler)).map((i) => i.kind)).toEqual(['AAP_BOOKING', 'TRIP']);

    // The sender restricted instead: the unlocked parcel is the sender's, so it is unpublished too.
    const sender = await user();
    const t2 = await trip(pair, undefined, 2 * DAY, { slots: 1, weightG: 1000 });
    const p2 = await parcel(pair, sender, 'LOCKED');
    const aap2 = await booking(p2, t2, awaitingPayment);
    await restrict(sender);
    await run();
    expect((await bookingRow(aap2))?.status).toBe('CANCELLED_BY_SYSTEM');
    expect(await capacityOf(t2.id)).toEqual({ slots_used: 0, weight_used_g: 0 });
    expect(await statusOf('shp_shipment', p2.id)).toBe('DRAFT');
    expect((await causes('shp_state_event', p2.id)).slice(-2)).toEqual([
      'UNLOCKED:ACCOUNT_RESTRICTED',
      'UNPUBLISHED:DUES',
    ]);
    expect(await statusOf('rte_trip', t2.id)).toBe('PUBLISHED'); // the traveler is not restricted
  });

  it('T-HND-07 (custody OP-4 b): a DUES restriction leaves the traveler’s CONFIRMED booking unflagged (no custody resolution), while its PUBLISHED trip is still withdrawn', async () => {
    const pair = await corridor();
    const traveler = await user();
    const t = await trip(pair, traveler, 2 * DAY, { slots: 1, weightG: 1000 });
    const other = await trip(pair, traveler, 4 * DAY);
    const p = await parcel(pair, undefined, 'LOCKED');
    const id = await booking(p, t, confirmed);
    await restrict(traveler, 'DUES');
    await run();
    expect(await bookingRow(id)).toEqual({
      status: 'CONFIRMED',
      cancel_reason: null,
      ops_attention: null,
    });
    expect(await events('marketplace.booking.custody_resolution_required', id)).toEqual([]);
    expect(await statusOf('rte_trip', other.id)).toBe('WITHDRAWN');
    expect((await itemsOf(traveler)).map((i) => i.kind)).not.toContain('LIVE_BOOKING');
  });

  it('T-CAS-03: suspended traveler with a CONFIRMED booking → booking stays CONFIRMED, ops_attention = CUSTODY_RESOLUTION, custody_resolution_required emitted once, sender notification row created', async () => {
    const pair = await corridor();
    const traveler = await user();
    const t = await trip(pair, traveler, 2 * DAY, { slots: 1, weightG: 1000 });
    const p = await parcel(pair, undefined, 'LOCKED');
    const id = await booking(p, t, confirmed);
    await suspend(traveler);
    await run();
    expect(await bookingRow(id)).toEqual({
      status: 'CONFIRMED',
      cancel_reason: null,
      ops_attention: 'CUSTODY_RESOLUTION',
    });
    expect((await causes('bkg_state_event', id)).at(-1)).toBe('OPS_ATTENTION:CUSTODY_RESOLUTION');
    const flagged = await owner.query<{ from_status: string; to_status: string }>(
      `SELECT from_status, to_status FROM app.bkg_state_event WHERE aggregate_id = $1 AND cause LIKE 'OPS_ATTENTION%'`,
      [id],
    );
    expect(flagged.rows).toEqual([{ from_status: 'CONFIRMED', to_status: 'CONFIRMED' }]);
    expect(await events('marketplace.booking.custody_resolution_required', id)).toEqual([
      {
        bookingId: id,
        shipmentId: p.id,
        tripId: t.id,
        senderId: p.senderId,
        travelerId: traveler,
        initiator: 'SENDER',
        status: 'CONFIRMED',
        userId: traveler,
        trigger: 'SUSPENDED',
      },
    ]);
    expect(await capacityOf(t.id)).toEqual({ slots_used: 1, weight_used_g: 1000 }); // nothing released
    expect(await statusOf('shp_shipment', p.id)).toBe('LOCKED');
    const ntf = await owner.query<{
      user_id: string;
      template_code: string;
      deep_link_path: string;
    }>(
      `SELECT user_id::text, template_code, deep_link_path FROM app.ntf_notification
        WHERE template_code = 'BOOKING_OPS_ATTENTION' AND params->>'bookingId' = $1`,
      [id],
    );
    expect(ntf.rows).toEqual([
      {
        user_id: p.senderId,
        template_code: 'BOOKING_OPS_ATTENTION',
        deep_link_path: `/bookings/${id}`,
      },
    ]);

    // Another cascade on the same booking (the sender sent to re-verification): no second flag or event.
    await reverify(p.senderId);
    await run();
    expect(await events('marketplace.booking.custody_resolution_required', id)).toHaveLength(1);
    expect((await bookingRow(id))?.status).toBe('CONFIRMED');
  });

  it('T-CAS-04: second open reason (no access event) → nothing; redelivery of the trigger and of each item → no double effect; an item whose booking changed state meanwhile follows its new state', async () => {
    const u = await user();
    const s = await scenario(u);
    await restrict(u, 'DUES');
    await run();
    expect(await itemsOf(u)).toHaveLength(2);

    // A second open reason: access emits nothing, so nothing runs — a parcel published meanwhile stays OPEN.
    const pair = await corridor();
    const later = await parcel(pair, u);
    await restrict(u, 'RELIABILITY');
    await run();
    expect(await itemsOf(u)).toHaveLength(2);
    expect(await statusOf('shp_shipment', later.id)).toBe('OPEN');

    // Redelivery of the trigger: plt_processed_event skips it.
    await owner.query(
      `UPDATE app.plt_outbox SET relayed_at = NULL
        WHERE event_name = 'access.user.restricted' AND payload->>'userId' = $1`,
      [u],
    );
    await run();
    expect(await itemsOf(u)).toHaveLength(2);

    // Redelivery of each item (the handler body again, past the dedupe): its state check makes it a no-op.
    for (const item of await itemsOf(u)) await db.tx(() => cascade.onItemDue(item));
    expect(await causes('rte_state_event', s.t.id)).toEqual(['WITHDRAWN:DUES']);
    expect(await causes('shp_state_event', s.p.id)).toEqual(['UNPUBLISHED:DUES']);
    for (const id of [s.requested, s.offer]) {
      expect(await events('marketplace.booking.cancelled', id)).toHaveLength(1);
    }

    // An AAP item whose booking was paid (CONFIRMED) meanwhile is flagged instead; one cancelled meanwhile: nothing.
    const t = await trip(pair, u, 3 * DAY, { slots: 1, weightG: 1000 });
    const paid = await booking(await parcel(pair, undefined, 'LOCKED'), t, confirmed);
    const gone = await booking(await parcel(pair), t, {
      status: 'CANCELLED_BY_SENDER',
      cancel_reason: 'SENDER_WITHDREW',
      request_expires_at: null,
    });
    for (const aggregateId of [paid, gone]) {
      await db.tx(() =>
        cascade.onItemDue({ userId: u, trigger: 'DUES', kind: 'AAP_BOOKING', aggregateId }),
      );
    }
    expect(await bookingRow(paid)).toMatchObject({
      status: 'CONFIRMED',
      ops_attention: 'CUSTODY_RESOLUTION',
    });
    expect(await capacityOf(t.id)).toEqual({ slots_used: 1, weight_used_g: 1000 });
    expect(await bookingRow(gone)).toMatchObject({ status: 'CANCELLED_BY_SENDER' });
    expect(await causes('bkg_state_event', gone)).toEqual([]);
  });

  it('T-CAS-05: reinstated ACTIVE + KYC VERIFIED before departure → trip PUBLISHED once (and senders alerted); after departure → stays WITHDRAWN; reinstated to RESTRICTED → no restore; access.kyc.verified while ACTIVE → restore; parcels stay DRAFT; a DUES auto-lift behaves like a reinstatement', async () => {
    const pair = await corridor();
    const u = await user();
    const later = await trip(pair, u, 2 * DAY);
    const soon = await trip(pair, u, HOUR);
    const own = await parcel(pair, u);
    await restrict(u, 'DUES');
    await run();
    for (const t of [later, soon]) expect(await statusOf('rte_trip', t.id)).toBe('WITHDRAWN');
    expect(await statusOf('shp_shipment', own.id)).toBe('DRAFT');

    // A parcel published while the trip was withdrawn: its sender is alerted once the trip is back.
    const waiting = await parcel(pair);
    clock.advance(2 * HOUR); // `soon` has departed
    await lift(u, 'DUES'); // DUES auto-lift (P5-07a) → access.user.reinstated { status: ACTIVE }
    await run();
    expect(await statusOf('rte_trip', later.id)).toBe('PUBLISHED');
    expect(await causes('rte_state_event', later.id)).toEqual(['WITHDRAWN:DUES', 'RESTORED']);
    expect(await statusOf('rte_trip', soon.id)).toBe('WITHDRAWN');
    expect(await statusOf('shp_shipment', own.id)).toBe('DRAFT');
    expect(await events('network.trip.published', later.id)).toHaveLength(1);
    const alerts = await owner.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM app.plt_outbox WHERE event_name = 'marketplace.match_alert.created'
          AND payload->>'userId' = $1`,
      [waiting.senderId],
    );
    expect(alerts.rows.map((r) => r.payload)).toEqual([
      expect.objectContaining({ shipmentId: waiting.id, tripId: later.id, direction: 'TO_SENDER' }),
    ]);
    // Another reinstatement event: the trip is no longer WITHDRAWN, so it is restored once only.
    await emit('access.user.reinstated', { userId: u, status: 'ACTIVE' });
    await run();
    expect(await causes('rte_state_event', later.id)).toEqual(['WITHDRAWN:DUES', 'RESTORED']);

    // Suspension ended while a restriction is still open → reinstated { status: RESTRICTED } → no restore.
    const v = await user();
    const vt = await trip(await corridor(), v);
    await restrict(v, 'RELIABILITY');
    await run();
    expect(await statusOf('rte_trip', vt.id)).toBe('WITHDRAWN');
    await emit('access.user.reinstated', { userId: v, status: 'RESTRICTED' });
    await emit('access.kyc.verified', {
      userId: v,
      kycRecordId: randomUUID(),
      reverification: true,
    });
    await run();
    expect(await statusOf('rte_trip', vt.id)).toBe('WITHDRAWN');

    // Re-verification asked, then passed while ACTIVE → restored.
    const w = await user();
    const wt = await trip(await corridor(), w);
    await reverify(w);
    await run();
    expect(await statusOf('rte_trip', wt.id)).toBe('WITHDRAWN');
    await owner.query(`UPDATE app.kyc_record SET status = 'VERIFIED' WHERE user_id = $1`, [w]);
    await emit('access.kyc.verified', {
      userId: w,
      kycRecordId: randomUUID(),
      reverification: true,
    });
    await run();
    expect(await statusOf('rte_trip', wt.id)).toBe('PUBLISHED');
    expect((await causes('rte_state_event', wt.id)).at(-1)).toBe('RESTORED');
  });
});

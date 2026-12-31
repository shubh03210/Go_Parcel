// Match alerts and the marketplace notifications (Plan P4-06; marketplace spec §11, §16, §20; MATCH-005, NOTIF-001;
// OP-31, OP-32): T-ALR-01 … T-ALR-03 and T-NTF-MKT-01. The alert handlers and the comms consumer run in the worker's
// modules (worker_rw) on a test clock; events are emitted on the outbox and `drain()` runs the marketplace and comms
// handlers. Trips, parcels and users are inserted as rows (owner), each test in its own new cities.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  type EventName,
  type EventPayload,
  LEGAL_DOCUMENTS,
  NOTIFICATION_TEMPLATES,
  type NotificationTemplateSpec,
  forbiddenParamFields,
} from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { MatchAlerts } from '../../src/modules/marketplace/matching/application/alerts.js';
import { MatchFinder } from '../../src/modules/marketplace/matching/application/matching.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { Db } from '../../src/platform/db/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
import { Switches } from '../../src/platform/switches/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface AlertEvent {
  alertId: string;
  userId: string;
  shipmentId: string;
  tripId: string;
  direction: string;
}

interface NtfRow {
  user_id: string;
  template_code: string;
  channel: string;
  params: Record<string, unknown>;
  deep_link_path: string;
}

describe('match alerts and marketplace notifications (P4-06)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let db: Db;
  let outbox: Outbox;
  let finder: MatchFinder;
  let alerts: MatchAlerts;
  let category: string;
  const clock = new TestClock('2026-12-29T00:00:00Z'); // 05:30 IST
  const metrics: string[] = [];
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- rows ------------------------------------------------------------------------------------------------
  /** An ACTIVE user with a profile and a VERIFIED KYC record; WhatsApp opt-in as given (USER-002). */
  const user = async (whatsappOptIn = false): Promise<string> => {
    const id = await rows.user(owner);
    await owner.query(
      `INSERT INTO app.usr_profile (user_id, updated_at, display_first_name, last_name_initial, whatsapp_opt_in,
                                    whatsapp_opt_in_at, whatsapp_opt_in_version)
       VALUES ($1, $2, 'Asha', 'V', $3, $4, $5)`,
      [
        id,
        clock.now(),
        whatsappOptIn,
        whatsappOptIn ? clock.now() : null,
        whatsappOptIn ? LEGAL_DOCUMENTS.WHATSAPP.current : null,
      ],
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
  /** A PUBLISHED BUS trip from `a` (departs +2 days) to `b` (4 h later), 2 S slots, its own traveler. */
  const trip = async (
    a: string,
    b: string,
    traveler?: string,
  ): Promise<{ id: string; travelerId: string }> => {
    const travelerId = traveler ?? (await user());
    const departs = at(2 * DAY);
    const id = await rows.trip(owner, travelerId, {
      mode: 'BUS',
      status: 'PUBLISHED',
      travel_date: departs.toISOString().slice(0, 10),
      first_departure_at: departs,
      last_arrival_at: at(2 * DAY + 4 * HOUR),
      cash_enabled: false,
      published_at: at(-HOUR),
    });
    for (const [seq, city] of [a, b].entries()) {
      const place = await rows.place(owner, city, {
        type: 'BUS_STAND',
        name: `Stand ${String(seq)} ${randomUUID().slice(0, 4)}`,
        is_public: true,
      });
      await rows.stop(owner, id, place, {
        seq,
        sched_arrival: seq === 0 ? null : at(2 * DAY + 4 * HOUR),
        sched_departure: seq === 0 ? departs : null,
        halt_minutes: 10,
        cum_distance_m: seq === 0 ? 0 : 190_000,
        distance_source: seq === 0 ? 'SCHEDULE' : 'ROUTING',
      });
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
    return { id, travelerId };
  };
  /** An OPEN parcel from `a` to `b`, window +12 h … +4 days, S, 1 kg, ₹1,000, ONLINE; its own sender unless given. */
  const parcel = async (
    a: string,
    b: string,
    sender?: string,
  ): Promise<{ id: string; senderId: string }> => {
    const senderId = sender ?? (await user());
    const id = await rows.shipment(owner, senderId, {
      ...publishedShipment(a, b, category),
      size_class: 'S',
      weight_g: 1000,
      declared_value_paise: 100_000,
      window_start: at(12 * HOUR),
      window_end: at(4 * DAY),
      published_at: at(-HOUR),
      expires_at: at(4 * DAY),
    });
    return { id, senderId };
  };

  // --- events ------------------------------------------------------------------------------------------------
  const emit = <N extends EventName>(name: N, payload: EventPayload<N>): Promise<string> =>
    db.tx(() => outbox.emit({ name, aggregateType: 'test', aggregateId: randomUUID(), payload }));
  const run = () => worker.drain(['marketplace', 'comms']);
  const tripPublished = (t: { id: string; travelerId: string }) =>
    emit('network.trip.published', {
      tripId: t.id,
      travelerId: t.travelerId,
      mode: 'BUS',
      firstDepartureAt: at(2 * DAY).toISOString(),
    });
  const shipmentPublished = (shipmentId: string, a: string, b: string) =>
    emit('shipments.shipment.published', {
      shipmentId,
      originCityId: a,
      destinationCityId: b,
      sizeClass: 'S',
    });
  const alertEvents = async (userId: string): Promise<AlertEvent[]> =>
    (
      await owner.query<{ payload: AlertEvent }>(
        `SELECT payload FROM app.plt_outbox
          WHERE event_name = 'marketplace.match_alert.created' AND payload->>'userId' = $1
          ORDER BY created_at, id`,
        [userId],
      )
    ).rows.map((r) => r.payload);
  const alertRows = async (userId: string) =>
    (
      await owner.query<{
        shipment_id: string;
        trip_id: string;
        direction: string;
        sent_on: string;
      }>(
        `SELECT shipment_id::text, trip_id::text, direction, sent_on::text FROM app.mtc_alert_log
          WHERE user_id = $1 ORDER BY created_at, id`,
        [userId],
      )
    ).rows;
  const notifications = async (userIds: readonly string[]): Promise<NtfRow[]> =>
    (
      await owner.query<NtfRow>(
        `SELECT user_id::text, template_code, channel, params, deep_link_path FROM app.ntf_notification
          WHERE user_id = ANY($1::uuid[]) ORDER BY template_code, user_id, channel`,
        [userIds],
      )
    ).rows;
  const setConfig = async (key: string, value: unknown): Promise<void> => {
    await owner.query(`UPDATE app.plt_config_value SET value = $2::jsonb WHERE key = $1`, [
      key,
      JSON.stringify(value),
    ]);
    await worker.app.get(Config).reload();
  };
  const setSwitch = async (key: string, state: 'ON' | 'PAUSED') => {
    await owner.query(`UPDATE app.plt_switch SET state = $2 WHERE key = $1 AND scope_id IS NULL`, [
      key,
      state,
    ]);
    await worker.app.get(Switches).reload();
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
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: metrics,
    });
    // `shipments.sync-price-config` projects the applied pricing config into the price tables (shipments OP-10).
    await worker.drain(['shipments']);
    db = worker.app.get(Db);
    outbox = worker.app.get(Outbox);
    finder = worker.app.get(MatchFinder);
    alerts = worker.app.get(MatchAlerts);
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await owner.end();
    await database.stop();
  });

  it('T-ALR-01: trip published → the sender of the matching OPEN parcel gets exactly one match_alert.created and its notification; capacity increase → no second alert; a restored trip alerts only new pairs', async () => {
    const [indore, bhopal] = await corridor();
    const p = await parcel(indore, bhopal);
    const t = await trip(indore, bhopal);
    await tripPublished(t);
    await run();
    const [alert, ...more] = await alertEvents(p.senderId);
    expect(more).toEqual([]);
    expect(alert).toMatchObject({
      userId: p.senderId,
      shipmentId: p.id,
      tripId: t.id,
      direction: 'TO_SENDER',
    });
    expect(Object.keys(alert ?? {}).sort()).toEqual(
      ['alertId', 'direction', 'shipmentId', 'tripId', 'userId'].sort(),
    );
    expect(await alertRows(p.senderId)).toEqual([
      { shipment_id: p.id, trip_id: t.id, direction: 'TO_SENDER', sent_on: '2026-12-29' },
    ]);
    // The traveler is not alerted about their own trip.
    expect(await alertEvents(t.travelerId)).toEqual([]);
    // comms (§16): the in-app row opens the parcel's matches.
    expect(await notifications([p.senderId])).toEqual([
      {
        user_id: p.senderId,
        template_code: 'MATCH_TRIP_FOR_PARCEL',
        channel: 'IN_APP',
        params: { shipmentId: p.id, tripId: t.id },
        deep_link_path: `/parcels/${p.id}/matches`,
      },
    ]);

    await emit('network.trip.capacity_increased', { tripId: t.id });
    await run();
    expect(await alertEvents(p.senderId)).toHaveLength(1);

    // Restored (published again): the old pair is not alerted again; a parcel published meanwhile is.
    const newer = await parcel(indore, bhopal);
    await tripPublished(t);
    await run();
    expect(await alertEvents(p.senderId)).toHaveLength(1);
    expect(await alertEvents(newer.senderId)).toHaveLength(1);
    expect(metrics.some((l) => l.includes('marketplace.alert_total'))).toBe(true);
  });

  it('T-ALR-02: sender at CFG-MATCH-ALERT-MAX-PER-DAY today → no row, no event, the parcel still lists the trip; next IST day → alerted', async () => {
    await setConfig('CFG-MATCH-ALERT-MAX-PER-DAY', 1);
    try {
      const [a, b] = await corridor();
      const sender = await user();
      const first = await parcel(a, b, sender);
      const second = await parcel(a, b, sender);
      const t = await trip(a, b);
      await tripPublished(t);
      await run();
      const today = await alertRows(sender);
      expect(today).toHaveLength(1);
      expect(await alertEvents(sender)).toHaveLength(1);
      const capped = today[0]?.shipment_id === first.id ? second : first;
      // MATCH-005 AC 2: the match stays visible in the app.
      const list = await finder.forShipment(sender, capped.id, {});
      expect(list.items.map((i) => i.tripId)).toEqual([t.id]);

      // Still today (IST): a later event does not pass the cap.
      await emit('network.trip.capacity_increased', { tripId: t.id });
      await run();
      expect(await alertRows(sender)).toHaveLength(1);

      // 18:30 UTC = midnight IST: the next IST day.
      clock.set(new Date('2026-12-29T18:31:00Z'));
      await emit('network.trip.capacity_increased', { tripId: t.id });
      await run();
      const after = await alertRows(sender);
      expect(after).toHaveLength(2);
      expect(after[1]).toEqual({
        shipment_id: capped.id,
        trip_id: t.id,
        direction: 'TO_SENDER',
        sent_on: '2026-12-30',
      });
      expect(await alertEvents(sender)).toHaveLength(2);
    } finally {
      await setConfig('CFG-MATCH-ALERT-MAX-PER-DAY', 5);
    }
  });

  it('T-ALR-03: parcel published → each matching trip’s traveler alerted once; paused mode → no alert; parallel handlers for one user never exceed the cap', async () => {
    const [a, b] = await corridor();
    const t1 = await trip(a, b);
    const t2 = await trip(a, b);
    const p = await parcel(a, b);
    await shipmentPublished(p.id, a, b);
    await run();
    for (const t of [t1, t2]) {
      const events = await alertEvents(t.travelerId);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ shipmentId: p.id, tripId: t.id, direction: 'TO_TRAVELER' });
      expect(await notifications([t.travelerId])).toEqual([
        {
          user_id: t.travelerId,
          template_code: 'MATCH_PARCEL_FOR_TRIP',
          channel: 'IN_APP',
          params: { shipmentId: p.id, tripId: t.id },
          deep_link_path: `/trips/${t.id}/open-parcels`,
        },
      ]);
    }
    expect(await alertEvents(p.senderId)).toEqual([]);
    // Replay of the same fact: nothing new.
    await shipmentPublished(p.id, a, b);
    await run();
    expect(await alertEvents(t1.travelerId)).toHaveLength(1);

    // §4.3: a paused mode hides its legs, so their alerts.
    await setSwitch('SWITCH-MODE-BUS', 'PAUSED');
    try {
      const paused = await parcel(a, b);
      await shipmentPublished(paused.id, a, b);
      await run();
      expect((await alertEvents(t1.travelerId)).filter((e) => e.shipmentId === paused.id)).toEqual(
        [],
      );
      // SWITCH-NEW-BOOKINGS hides every leg from the trip's side too.
      await setSwitch('SWITCH-MODE-BUS', 'ON');
      await setSwitch('SWITCH-NEW-BOOKINGS', 'PAUSED');
      const t3 = await trip(a, b);
      await tripPublished(t3);
      await run();
      expect(await alertRows(paused.senderId)).toEqual([]);
    } finally {
      await setSwitch('SWITCH-MODE-BUS', 'ON');
      await setSwitch('SWITCH-NEW-BOOKINGS', 'ON');
    }

    // Concurrency: one traveler, parcels published at once, handlers in parallel → at most the cap.
    await setConfig('CFG-MATCH-ALERT-MAX-PER-DAY', 2);
    try {
      const [c, d] = await corridor();
      const solo = await trip(c, d);
      const parcels = [];
      for (let i = 0; i < 5; i++) parcels.push(await parcel(c, d));
      await Promise.all(
        parcels.map((x) =>
          db.tx(() =>
            alerts.onShipmentPublished(
              { shipmentId: x.id, originCityId: c, destinationCityId: d, sizeClass: 'S' },
              { eventId: randomUUID(), aggregateType: 'test', aggregateId: x.id, requestId: null },
            ),
          ),
        ),
      );
      expect(await alertRows(solo.travelerId)).toHaveLength(2);
      expect(await alertEvents(solo.travelerId)).toHaveLength(2);
    } finally {
      await setConfig('CFG-MATCH-ALERT-MAX-PER-DAY', 5);
    }
  });

  it('T-NTF-MKT-01: each §16 event creates the in-app row (and the WhatsApp row when opted in) for the right recipient with the App Flow §10 deep link; params are ids only; an online accept also asks the sender to pay (PAYMENT_DUE, money spec §18, P5-10)', async () => {
    const sender = await user(true);
    const traveler = await user(false);
    const facts = (initiator: 'SENDER' | 'TRAVELER', status: string) => ({
      bookingId: randomUUID(),
      shipmentId: randomUUID(),
      tripId: randomUUID(),
      senderId: sender,
      travelerId: traveler,
      initiator,
      status,
    });
    const expected: { code: string; bookingId: string; to: string[] }[] = [];
    const booking = async <N extends EventName>(
      name: N,
      code: string,
      payload: EventPayload<N> & { bookingId: string },
      to: string[],
    ) => {
      await emit(name, payload);
      expected.push({ code, bookingId: payload.bookingId, to });
    };
    await booking(
      'marketplace.booking.requested',
      'BOOKING_REQUESTED',
      { ...facts('SENDER', 'REQUESTED') } as EventPayload<'marketplace.booking.requested'>,
      [traveler],
    );
    await booking(
      'marketplace.booking.offered',
      'BOOKING_OFFERED',
      { ...facts('TRAVELER', 'OFFERED') } as EventPayload<'marketplace.booking.offered'>,
      [sender],
    );
    await booking(
      'marketplace.booking.accepted',
      'BOOKING_ACCEPTED',
      {
        ...facts('TRAVELER', 'CONFIRMED'),
        paymentMethod: 'CASH_PICKUP',
      } as EventPayload<'marketplace.booking.accepted'>,
      [traveler],
    );
    await booking(
      'marketplace.booking.rejected',
      'BOOKING_REJECTED',
      { ...facts('SENDER', 'REJECTED') } as EventPayload<'marketplace.booking.rejected'>,
      [sender],
    );
    await booking(
      'marketplace.booking.expired',
      'BOOKING_EXPIRED',
      { ...facts('TRAVELER', 'EXPIRED') } as EventPayload<'marketplace.booking.expired'>,
      [traveler],
    );
    await booking(
      'marketplace.booking.confirmed',
      'BOOKING_CONFIRMED',
      {
        ...facts('SENDER', 'CONFIRMED'),
        paymentMethod: 'CASH_PICKUP',
      } as EventPayload<'marketplace.booking.confirmed'>,
      [sender, traveler],
    );
    const cancelled = (
      status: string,
      cancelReason: string,
      initiator: 'SENDER' | 'TRAVELER',
      to: string[],
    ) =>
      booking(
        'marketplace.booking.cancelled',
        'BOOKING_CANCELLED',
        {
          ...facts(initiator, status),
          fromStatus: 'REQUESTED',
          cancelReason,
        } as EventPayload<'marketplace.booking.cancelled'>,
        to,
      );
    await cancelled('CANCELLED_BY_SENDER', 'SENDER_WITHDREW', 'SENDER', [traveler]);
    await cancelled('CANCELLED_BY_TRAVELER', 'OFFER_WITHDRAWN', 'TRAVELER', [sender]);
    await cancelled('CANCELLED_BY_SYSTEM', 'TRIP_CANCELLED', 'SENDER', [sender, traveler]);
    await cancelled('CANCELLED_BY_SYSTEM', 'ANOTHER_ACCEPTED', 'SENDER', [sender]);
    await cancelled('CANCELLED_BY_SYSTEM', 'ANOTHER_ACCEPTED', 'TRAVELER', [traveler]);
    // P4-07: the cascade's ops-attention message goes to the party that was not restricted (§12.2, §16).
    await booking(
      'marketplace.booking.custody_resolution_required',
      'BOOKING_OPS_ATTENTION',
      {
        ...facts('SENDER', 'CONFIRMED'),
        userId: traveler,
        trigger: 'SUSPENDED',
      } as EventPayload<'marketplace.booking.custody_resolution_required'>,
      [sender],
    );
    await booking(
      'marketplace.booking.custody_resolution_required',
      'BOOKING_OPS_ATTENTION',
      {
        ...facts('SENDER', 'IN_FULFILMENT'),
        userId: sender,
        trigger: 'DUES',
      } as EventPayload<'marketplace.booking.custody_resolution_required'>,
      [traveler],
    );
    const expiredParcel = randomUUID();
    await emit('marketplace.shipment.expired', { shipmentId: expiredParcel, senderId: sender });
    // P5-10: an online accept by the traveler → BOOKING_ACCEPTED and PAYMENT_DUE to the sender (opens the pay screen).
    const online = facts('SENDER', 'ACCEPTED_AWAITING_PAYMENT');
    await emit('marketplace.booking.accepted', {
      ...online,
      paymentMethod: 'ONLINE',
    } as EventPayload<'marketplace.booking.accepted'>);
    await run();

    const all = await notifications([sender, traveler]);
    for (const e of expected) {
      const rowsOf = all.filter((r) => r.params['bookingId'] === e.bookingId);
      const channels = (id: string) => (id === sender ? ['IN_APP', 'WHATSAPP'] : ['IN_APP']);
      expect(
        rowsOf.map((r) => `${r.user_id}:${r.channel}`).sort(),
        `${e.code} → ${e.to.join(',')}`,
      ).toEqual(e.to.flatMap((id) => channels(id).map((ch) => `${id}:${ch}`)).sort());
      for (const r of rowsOf) {
        expect(r.template_code).toBe(e.code);
        expect(r.params).toEqual({ bookingId: e.bookingId });
        expect(r.deep_link_path).toBe(`/bookings/${e.bookingId}`);
      }
    }
    const onlineRows = all.filter((r) => r.params['bookingId'] === online.bookingId);
    expect(
      onlineRows
        .map((r) => `${r.template_code}:${r.user_id}:${r.channel}:${r.deep_link_path}`)
        .sort(),
    ).toEqual(
      [
        `BOOKING_ACCEPTED:${sender}:IN_APP:/bookings/${online.bookingId}`,
        `BOOKING_ACCEPTED:${sender}:WHATSAPP:/bookings/${online.bookingId}`,
        `PAYMENT_DUE:${sender}:IN_APP:/bookings/${online.bookingId}/pay`,
        `PAYMENT_DUE:${sender}:WHATSAPP:/bookings/${online.bookingId}/pay`,
      ].sort(),
    );
    const expiredRows = all.filter((r) => r.template_code === 'PARCEL_EXPIRED');
    expect(expiredRows.map((r) => `${r.user_id}:${r.channel}`).sort()).toEqual(
      [`${sender}:IN_APP`, `${sender}:WHATSAPP`].sort(),
    );
    for (const r of expiredRows) {
      expect(r.params).toEqual({ shipmentId: expiredParcel });
      expect(r.deep_link_path).toBe(`/parcels/${expiredParcel}`);
    }
    // No forbidden payload words in any marketplace template's params (comms T-NTF-06 over the catalogue).
    for (const code of [...new Set(all.map((r) => r.template_code))]) {
      const spec = NOTIFICATION_TEMPLATES[
        code as keyof typeof NOTIFICATION_TEMPLATES
      ] as NotificationTemplateSpec;
      expect(forbiddenParamFields(spec), code).toEqual([]);
    }
  });
});

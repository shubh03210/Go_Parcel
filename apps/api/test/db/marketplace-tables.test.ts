// Marketplace tables (Plan P4-01; schema §8.2, §1.3, §11; docs/approved/modules/marketplace.md §2): T-DB-MKT-01 —
// CHECK lists equal the contracts, each §2.1 CHECK and index rejects a bad row by direct SQL, the partial unique
// indexes (one live booking per shipment, one pending request/offer per leg), the foreign keys (incl.
// `ops_review_item.booking_id`; `delivery_id` → `cur_delivery` since P6-01), the §2.2 views and the grants (no DELETE). The registry
// (T-DB-05), the grant rule for every table (T-DB-03) and append-only `bkg_state_event` / `mtc_alert_log` (T-DB-04)
// are also checked in database.test.ts.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  ACTOR_TYPES,
  ALERT_DIRECTIONS,
  BOOKING_CANCEL_REASONS,
  BOOKING_INITIATORS,
  BOOKING_OPS_ATTENTION,
  BOOKING_RETURN_PLANS,
  BOOKING_RETURN_PLAN_STATUSES,
  BOOKING_STATUSES,
  PAYMENT_METHODS,
  PENDING_REPORT_STAGES,
  PENDING_REPORT_STATUSES,
  PENDING_REPORT_TYPES,
  RELIABILITY_MARK_TYPES,
  SHORT_CODE_ALPHABET,
  SHORT_CODE_PATTERN,
} from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { CHECK, NOW, UNIQUE, insertRow, publishedShipment, rows, sqlState } from '../support/rows';

const FOREIGN_KEY = '23503';
const LATER = new Date(NOW.getTime() + 6 * 3_600_000);

const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

interface Leg {
  shipmentId: string;
  tripId: string;
  pickupStopId: string;
  deliveryStopId: string;
  quoteId: string;
  senderId: string;
  travelerId: string;
}

describe('marketplace tables (P4-01)', () => {
  let db: MigratedDatabase;
  let owner: pg.Client;
  let worker: pg.Client;
  let cityA: string;
  let cityB: string;
  let category: string;

  beforeAll(async () => {
    db = await startMigratedDatabase();
    [owner, worker] = await Promise.all([db.connect('owner'), db.connect('worker')]);
    [cityA, cityB] = [await rows.city(worker), await rows.city(worker)];
    category = await rows.category(worker);
  }, 240_000);

  afterAll(async () => {
    await Promise.all([owner, worker].map((c) => c.end()));
    await db.stop();
  });

  /** An OPEN parcel, a trip with two stops (A, B) and a quote for the leg. Reuses the parties when given. */
  async function leg(parties: { senderId?: string; travelerId?: string } = {}): Promise<Leg> {
    const senderId = parties.senderId ?? (await rows.user(worker));
    const travelerId = parties.travelerId ?? (await rows.user(worker));
    const shipmentId = await rows.shipment(
      worker,
      senderId,
      publishedShipment(cityA, cityB, category),
    );
    const tripId = await rows.trip(worker, travelerId);
    const [placeA, placeB] = [await rows.place(worker, cityA), await rows.place(worker, cityB)];
    const pickupStopId = await rows.stop(worker, tripId, placeA, { seq: 0 });
    const deliveryStopId = await rows.stop(worker, tripId, placeB, { seq: 1 });
    const quoteId = await insertRow(worker, 'prc_quote', {
      id: randomUUID(),
      created_at: NOW,
      shipment_id: shipmentId,
      trip_id: tripId,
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
      config_version: 'PRICE_TABLE@1;CFG-DISTANCE-BANDS@1',
      valid_until: LATER,
    });
    return { shipmentId, tripId, pickupStopId, deliveryStopId, quoteId, senderId, travelerId };
  }

  const booking = (l: Leg, over: Record<string, unknown> = {}) =>
    insertRow(worker, 'bkg_booking', {
      id: randomUUID(),
      updated_at: NOW,
      short_code: shortCode(),
      shipment_id: l.shipmentId,
      trip_id: l.tripId,
      sender_id: l.senderId,
      traveler_id: l.travelerId,
      initiator: 'SENDER',
      pickup_stop_id: l.pickupStopId,
      delivery_stop_id: l.deliveryStopId,
      quote_id: l.quoteId,
      price_paise: 14_900,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      declared_value_paise: 100_000,
      config_snapshot: JSON.stringify({ commissionBp: 1500, gstBp: 1800 }),
      payment_method: 'ONLINE',
      status: 'REQUESTED',
      request_expires_at: LATER,
      ...over,
    });

  /** Columns a booking needs in a live state. */
  const aap = { status: 'ACCEPTED_AWAITING_PAYMENT', accepted_at: NOW, payment_due_at: LATER };
  const cancelled = (status: string, reason: string) => ({ status, cancel_reason: reason });

  describe('T-DB-MKT-01 CHECK value lists equal the contracts lists', () => {
    const cases: [string, string, readonly string[]][] = [
      ['bkg_booking', 'bkg_booking_initiator_chk', BOOKING_INITIATORS],
      ['bkg_booking', 'bkg_booking_payment_method_chk', PAYMENT_METHODS],
      ['bkg_booking', 'bkg_booking_status_chk', BOOKING_STATUSES],
      ['bkg_booking', 'bkg_booking_cancel_reason_chk', BOOKING_CANCEL_REASONS],
      ['bkg_booking', 'bkg_booking_return_plan_chk', BOOKING_RETURN_PLANS],
      ['bkg_booking', 'bkg_booking_return_plan_status_chk', BOOKING_RETURN_PLAN_STATUSES],
      ['bkg_booking', 'bkg_booking_ops_attention_chk', BOOKING_OPS_ATTENTION],
      ['bkg_pending_report', 'bkg_pending_report_type_chk', PENDING_REPORT_TYPES],
      ['bkg_pending_report', 'bkg_pending_report_status_chk', PENDING_REPORT_STATUSES],
      ['bkg_pending_report', 'bkg_pending_report_stage_chk', PENDING_REPORT_STAGES],
      ['bkg_pending_report', 'bkg_pending_report_reporter_chk', ACTOR_TYPES],
      ['bkg_state_event', 'bkg_state_event_actor_type_chk', ACTOR_TYPES],
      ['mtc_alert_log', 'mtc_alert_log_direction_chk', ALERT_DIRECTIONS],
      ['rep_reliability_mark', 'rep_reliability_mark_type_chk', RELIABILITY_MARK_TYPES],
    ];

    it.each(cases)('%s %s', async (table, name, list) => {
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
          WHERE c.conrelid = $1::regclass AND c.conname = $2`,
        [`app.${table}`, name],
      );
      expect(defs).toHaveLength(1);
      const values = [...(defs[0]?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1]);
      expect(values.sort()).toEqual([...list].sort());
    });

    it('the short-code CHECK is SHORT_CODE_PATTERN, over SHORT_CODE_ALPHABET', async () => {
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'bkg_booking_short_code_chk'`,
      );
      expect(defs[0]?.def).toContain(`'${SHORT_CODE_PATTERN.source}'`);
      for (const ch of SHORT_CODE_ALPHABET)
        expect(SHORT_CODE_PATTERN.test(`GP-${ch.repeat(5)}`)).toBe(true);
      for (const ch of 'ILOU') expect(SHORT_CODE_PATTERN.test(`GP-${ch.repeat(5)}`)).toBe(false);
    });
  });

  describe('T-DB-MKT-01 bkg_booking: each CHECK and index rejects a bad row', () => {
    it('defaults: a new booking is not acknowledged, not extended, without disputes, attention or delivery', async () => {
      const id = await booking(await leg());
      const { rows: found } = await owner.query<Record<string, unknown>>(
        `SELECT short_halt_ack, payment_due_extended, open_dispute_count, ops_attention, delivery_id, version,
                declared_value_paise FROM app.bkg_booking WHERE id = $1`,
        [id],
      );
      expect(found[0]).toEqual({
        short_halt_ack: false,
        payment_due_extended: false,
        open_dispute_count: 0,
        ops_attention: null,
        delivery_id: null,
        version: 0,
        declared_value_paise: 100_000,
      });
    });

    it('value lists: initiator, payment method, status, cancel reason, return plan and its status, ops attention', async () => {
      const l = await leg();
      expect(await sqlState(booking(l, { initiator: 'STAFF' }))).toBe(CHECK);
      expect(await sqlState(booking(l, { payment_method: 'UPI' }))).toBe(CHECK);
      expect(await sqlState(booking(l, { status: 'PENDING' }))).toBe(CHECK);
      expect(await sqlState(booking(l, cancelled('CANCELLED_BY_SENDER', 'CHANGED_MIND')))).toBe(
        CHECK,
      );
      expect(await sqlState(booking(l, { return_plan: 'COURIER' }))).toBe(CHECK);
      expect(await sqlState(booking(l, { return_plan_status: 'OPEN' }))).toBe(CHECK);
      expect(await sqlState(booking(l, { ...aap, ops_attention: 'FRAUD' }))).toBe(CHECK);
      await booking(l, {
        ...cancelled('CANCELLED_BY_SENDER', 'SENDER_WITHDREW'),
        return_plan: 'COLLECT_AT_DESTINATION',
        return_plan_status: 'PROPOSED',
      });
      await booking(l, { ...aap, ops_attention: 'CUSTODY_RESOLUTION' });
    });

    it('short code: GP- and five Crockford base32 characters, unique', async () => {
      const l = await leg();
      for (const bad of ['GP-7K3Q', 'GP-7K3Q9A', 'gp-7K3Q9', 'GP-7K3QI', 'GP-OOOOO', 'XX-7K3Q9']) {
        expect(await sqlState(booking(l, { short_code: bad })), bad).toBe(CHECK);
      }
      const code = shortCode();
      await booking(l, { short_code: code });
      expect(await sqlState(booking(await leg(), { short_code: code }))).toBe(UNIQUE);
    });

    it('sender and traveler differ; pickup and delivery stops differ; P = C + G + E', async () => {
      const l = await leg();
      expect(await sqlState(booking(l, { traveler_id: l.senderId }))).toBe(CHECK);
      expect(await sqlState(booking(l, { delivery_stop_id: l.pickupStopId }))).toBe(CHECK);
      expect(await sqlState(booking(l, { earning_paise: 12_264 }))).toBe(CHECK);
    });

    it('REQUESTED and OFFERED need request_expires_at; AAP needs payment_due_at', async () => {
      const l = await leg();
      expect(await sqlState(booking(l, { request_expires_at: null }))).toBe(CHECK);
      expect(
        await sqlState(
          booking(l, { status: 'OFFERED', initiator: 'TRAVELER', request_expires_at: null }),
        ),
      ).toBe(CHECK);
      expect(await sqlState(booking(l, { ...aap, payment_due_at: null }))).toBe(CHECK);
      // Other states keep the deadline columns as history, or never had them.
      await booking(l, { status: 'EXPIRED' });
      await booking(await leg(), {
        status: 'CONFIRMED',
        request_expires_at: null,
        confirmed_at: NOW,
      });
    });

    it('a cancel reason only on a cancelled booking, and every cancelled booking has one', async () => {
      const l = await leg();
      expect(await sqlState(booking(l, { cancel_reason: 'SENDER_WITHDREW' }))).toBe(CHECK);
      expect(
        await sqlState(booking(l, { status: 'REJECTED', cancel_reason: 'SENDER_WITHDREW' })),
      ).toBe(CHECK);
      for (const status of [
        'CANCELLED_BY_SENDER',
        'CANCELLED_BY_TRAVELER',
        'CANCELLED_BY_SYSTEM',
        'CANCELLED_AT_PICKUP',
      ]) {
        expect(await sqlState(booking(l, { status })), status).toBe(CHECK);
      }
      await booking(l, cancelled('CANCELLED_BY_SYSTEM', 'ANOTHER_ACCEPTED'));
      await booking(l, cancelled('CANCELLED_AT_PICKUP', 'MISMATCH'));
    });

    it('open_dispute_count ≥ 0; declared value within ₹1 … ₹5,000 (OP-5)', async () => {
      const l = await leg();
      expect(await sqlState(booking(l, { open_dispute_count: -1 }))).toBe(CHECK);
      expect(await sqlState(booking(l, { declared_value_paise: 99 }))).toBe(CHECK);
      expect(await sqlState(booking(l, { declared_value_paise: 500_001 }))).toBe(CHECK);
      expect(await sqlState(booking(l, { declared_value_paise: null }))).toBe('23502');
      await booking(l, { status: 'EXPIRED', declared_value_paise: 100 });
      await booking(l, { status: 'EXPIRED', declared_value_paise: 500_000 });
    });

    it('BOOK-007: two live bookings for one shipment → unique violation, whatever the leg', async () => {
      const l = await leg();
      await booking(l, aap);
      for (const live of [
        aap,
        { status: 'CONFIRMED', confirmed_at: NOW },
        { status: 'IN_FULFILMENT', confirmed_at: NOW },
      ]) {
        expect(await sqlState(booking(l, live)), live.status).toBe(UNIQUE);
      }
      // Another trip for the same parcel is still the same shipment.
      const other = await leg({ travelerId: l.travelerId });
      expect(await sqlState(booking({ ...other, shipmentId: l.shipmentId }, aap))).toBe(UNIQUE);
      // Pending and finished bookings do not count.
      await booking(l, { initiator: 'TRAVELER', status: 'OFFERED' });
      await booking(l, cancelled('CANCELLED_BY_SYSTEM', 'ANOTHER_ACCEPTED'));
    });

    it('a live booking ends → another may become live (the index covers live states only)', async () => {
      const l = await leg();
      const first = await booking(l, aap);
      await worker.query(
        `UPDATE app.bkg_booking SET status = 'CANCELLED_BY_TRAVELER', cancel_reason = 'TRAVELER_CANCELLED'
          WHERE id = $1`,
        [first],
      );
      await booking(l, aap);
    });

    it('two pending requests/offers for one leg → unique violation; other legs, finished ones do not count', async () => {
      const l = await leg();
      await booking(l);
      expect(await sqlState(booking(l))).toBe(UNIQUE);
      expect(await sqlState(booking(l, { initiator: 'TRAVELER', status: 'OFFERED' }))).toBe(UNIQUE);
      await booking(l, { status: 'REJECTED' });
      await booking(l, { status: 'EXPIRED' });
      await booking(l, cancelled('CANCELLED_BY_SENDER', 'SENDER_WITHDREW'));
      // The same parcel on another trip of the same traveler is another leg.
      const other = await leg({ travelerId: l.travelerId, senderId: l.senderId });
      await booking({ ...other, shipmentId: l.shipmentId });
    });

    it('partial indexes: the request expiry and payment-due sweeps and the two partial unique indexes', async () => {
      const { rows: defs } = await owner.query<{ name: string; def: string }>(
        `SELECT indexname AS name, indexdef AS def FROM pg_indexes
          WHERE schemaname = 'app' AND tablename = 'bkg_booking' AND indexdef LIKE '% WHERE %' ORDER BY 1`,
      );
      expect(defs.map((d) => d.name)).toEqual([
        'bkg_booking_live_shipment_key',
        'bkg_booking_payment_due_idx',
        'bkg_booking_pending_leg_key',
        'bkg_booking_request_expiry_due_idx',
      ]);
      expect(defs[0]?.def).toMatch(/CREATE UNIQUE INDEX .* \(shipment_id\) WHERE/);
      expect(defs[1]?.def).toMatch(
        /\(payment_due_at\) WHERE \(status = 'ACCEPTED_AWAITING_PAYMENT'::text\)/,
      );
      expect(defs[2]?.def).toMatch(
        /CREATE UNIQUE INDEX .* \(shipment_id, trip_id, pickup_stop_id, delivery_stop_id\) WHERE/,
      );
      expect(defs[3]?.def).toMatch(
        /\(request_expires_at\) WHERE \(status = ANY \(ARRAY\['REQUESTED'::text, 'OFFERED'::text\]\)\)/,
      );
    });

    it('plain indexes: (traveler_id, status), (sender_id, status), (trip_id, status), (shipment_id, status) and each FK', async () => {
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'app' AND tablename = 'bkg_booking'`,
      );
      const columns = defs.map((d) => /\(([^)]*)\)/.exec(d.def)?.[1]);
      for (const cols of [
        'traveler_id, status',
        'sender_id, status',
        'trip_id, status',
        'shipment_id, status',
        'pickup_stop_id',
        'delivery_stop_id',
        'quote_id',
        'delivery_id',
        'short_code',
        'return_point_id',
        'return_trip_id',
        'return_pickup_stop_id',
        'return_delivery_stop_id',
        'return_quote_id',
        'confirmed_attempt_id',
      ]) {
        expect(columns, cols).toContain(cols);
      }
    });
  });

  describe('T-DB-MKT-01 foreign keys', () => {
    it('bkg_booking references shipment, trip, parties, stops, quote, the return columns and (P6-01, T-DB-CUS-01) its delivery', async () => {
      const { rows: fks } = await owner.query<{ column: string; target: string }>(
        `SELECT a.attname AS column, (SELECT relname FROM pg_class WHERE oid = c.confrelid) AS target
           FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
          WHERE c.conrelid = 'app.bkg_booking'::regclass AND c.contype = 'f' ORDER BY 1`,
      );
      expect(Object.fromEntries(fks.map((f) => [f.column, f.target]))).toEqual({
        confirmed_attempt_id: 'pay_payment_attempt',
        delivery_id: 'cur_delivery',
        delivery_stop_id: 'rte_trip_stop',
        pickup_stop_id: 'rte_trip_stop',
        quote_id: 'prc_quote',
        return_delivery_stop_id: 'rte_trip_stop',
        return_pickup_stop_id: 'rte_trip_stop',
        return_point_id: 'rte_place',
        return_quote_id: 'prc_quote',
        return_trip_id: 'rte_trip',
        sender_id: 'idn_user',
        shipment_id: 'shp_shipment',
        traveler_id: 'idn_user',
        trip_id: 'rte_trip',
      });
      const l = await leg();
      expect(await sqlState(booking(l, { shipment_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(await sqlState(booking(l, { quote_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(await sqlState(booking(l, { return_trip_id: randomUUID() }))).toBe(FOREIGN_KEY);
      // P6-01 (T-DB-CUS-01): delivery_id → cur_delivery, and it is unique.
      expect(
        await sqlState(
          booking(l, { status: 'CONFIRMED', confirmed_at: NOW, delivery_id: randomUUID() }),
        ),
      ).toBe(FOREIGN_KEY);
      const deliveryId = await insertRow(worker, 'cur_delivery', {
        id: randomUUID(),
        updated_at: NOW,
        booking_id: randomUUID(),
        shipment_id: l.shipmentId,
        trip_id: l.tripId,
        sender_id: l.senderId,
        traveler_id: l.travelerId,
        status: 'PENDING_PICKUP',
        pickup_stop_id: l.pickupStopId,
        delivery_stop_id: l.deliveryStopId,
        expected_arrival_at: LATER,
        recipient_token_hash: randomBytes(32),
        recipient_token_enc: randomBytes(32),
      });
      await booking(l, { status: 'CONFIRMED', confirmed_at: NOW, delivery_id: deliveryId });
      expect(
        await sqlState(booking(await leg(), { status: 'CONFIRMED', delivery_id: deliveryId })),
      ).toBe(UNIQUE);
    });

    it('ops_review_item.booking_id → bkg_booking, indexed', async () => {
      const review = (bookingId: string) =>
        insertRow(worker, 'ops_review_item', {
          id: randomUUID(),
          updated_at: NOW,
          type: 'ROUTE_DISTANCE_FALLBACK',
          trip_id: l.tripId,
          booking_id: bookingId,
          source_event_id: randomUUID(),
          sla_due_at: NOW,
        });
      const l = await leg();
      expect(await sqlState(review(randomUUID()))).toBe(FOREIGN_KEY);
      await review(await booking(l));
      const { rows: idx } = await owner.query(
        `SELECT 1 FROM pg_indexes WHERE schemaname = 'app' AND tablename = 'ops_review_item'
            AND indexdef LIKE '%(booking_id)'`,
      );
      expect(idx).toHaveLength(1);
    });
  });

  describe('T-DB-MKT-01 bkg_pending_report, bkg_state_event, mtc_alert_log', () => {
    const report = (bookingId: string, over: Record<string, unknown> = {}) =>
      insertRow(worker, 'bkg_pending_report', {
        id: randomUUID(),
        updated_at: NOW,
        booking_id: bookingId,
        stage: 'PICKUP',
        type: 'TRAVELER_NO_SHOW',
        reporter_actor_type: 'USER',
        reporter_actor_id: randomUUID(),
        reported_at: NOW,
        apply_at: LATER,
        ...over,
      });

    it('bkg_pending_report: type, status (default PENDING), stage, reporter type, booking FK; apply due index', async () => {
      const b = await booking(await leg(), { status: 'CONFIRMED', confirmed_at: NOW });
      expect(await sqlState(report(b, { type: 'LATE' }))).toBe(CHECK);
      expect(await sqlState(report(b, { status: 'DONE' }))).toBe(CHECK);
      expect(await sqlState(report(b, { stage: 'TRANSIT' }))).toBe(CHECK);
      expect(await sqlState(report(b, { reporter_actor_type: 'ROBOT' }))).toBe(CHECK);
      expect(await sqlState(report(randomUUID()))).toBe(FOREIGN_KEY);
      const id = await report(b);
      const { rows: r } = await owner.query(
        'SELECT status FROM app.bkg_pending_report WHERE id = $1',
        [id],
      );
      expect(r[0]).toEqual({ status: 'PENDING' });
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT indexdef AS def FROM pg_indexes WHERE indexname = 'bkg_pending_report_apply_due_idx'`,
      );
      expect(defs[0]?.def).toMatch(/\(apply_at\) WHERE \(status = 'PENDING'::text\)/);
    });

    it('bkg_state_event: actor type; OP-22 an ops-attention event keeps the status (from = to)', async () => {
      const event = (over: Record<string, unknown>) =>
        insertRow(worker, 'bkg_state_event', {
          id: randomUUID(),
          created_at: NOW,
          aggregate_type: 'booking',
          aggregate_id: randomUUID(),
          from_status: 'CONFIRMED',
          to_status: 'CONFIRMED',
          cause: 'OPS_ATTENTION:CUSTODY_RESOLUTION',
          actor_type: 'SYSTEM',
          request_id: 'req-test',
          ...over,
        });
      expect(await sqlState(event({ actor_type: 'ROBOT' }))).toBe(CHECK);
      await event({});
      await event({
        from_status: null,
        to_status: 'REQUESTED',
        cause: 'REQUESTED',
        actor_type: 'USER',
      });
    });

    it('mtc_alert_log: direction; once per (shipment, trip, direction) ever; FKs; (user_id, sent_on) index', async () => {
      const l = await leg();
      const alert = (over: Record<string, unknown> = {}) =>
        insertRow(worker, 'mtc_alert_log', {
          id: randomUUID(),
          created_at: NOW,
          user_id: l.senderId,
          shipment_id: l.shipmentId,
          trip_id: l.tripId,
          direction: 'TO_SENDER',
          sent_on: '2026-12-13',
          ...over,
        });
      expect(await sqlState(alert({ direction: 'TO_RECIPIENT' }))).toBe(CHECK);
      expect(await sqlState(alert({ user_id: randomUUID() }))).toBe(FOREIGN_KEY);
      await alert();
      expect(await sqlState(alert({ sent_on: '2026-12-14' }))).toBe(UNIQUE);
      await alert({ user_id: l.travelerId, direction: 'TO_TRAVELER' });
      const { rows: idx } = await owner.query<{ def: string }>(
        `SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'app' AND tablename = 'mtc_alert_log'`,
      );
      expect(idx.map((i) => i.def).join('\n')).toMatch(/\(user_id, sent_on\)/);
    });
  });

  describe('T-DB-MKT-01 rep_rating and rep_reliability_mark', () => {
    it('rep_rating: score 1–5, rater ≠ ratee, one per booking and rater, tags default empty; visible index', async () => {
      const l = await leg();
      const b = await booking(l, { status: 'COMPLETED', confirmed_at: NOW, completed_at: NOW });
      const rating = (over: Record<string, unknown> = {}) =>
        insertRow(worker, 'rep_rating', {
          id: randomUUID(),
          updated_at: NOW,
          booking_id: b,
          rater_id: l.senderId,
          ratee_id: l.travelerId,
          score: 5,
          ...over,
        });
      expect(await sqlState(rating({ score: 0 }))).toBe(CHECK);
      expect(await sqlState(rating({ score: 6 }))).toBe(CHECK);
      expect(await sqlState(rating({ ratee_id: l.senderId }))).toBe(CHECK);
      const id = await rating();
      expect(await sqlState(rating({ score: 4 }))).toBe(UNIQUE);
      await rating({ rater_id: l.travelerId, ratee_id: l.senderId, tags: ['ON_TIME'] });
      const { rows: r } = await owner.query(
        'SELECT tags, visible_at FROM app.rep_rating WHERE id = $1',
        [id],
      );
      expect(r[0]).toEqual({ tags: [], visible_at: null });
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT indexdef AS def FROM pg_indexes WHERE indexname = 'rep_rating_visible_ratee_idx'`,
      );
      expect(defs[0]?.def).toMatch(/\(ratee_id\) WHERE \(visible_at IS NOT NULL\)/);
    });

    it('rep_reliability_mark: type, one per booking and type (OP-20), a void has its reason; window index', async () => {
      const l = await leg();
      const b = await booking(l, cancelled('CANCELLED_BY_TRAVELER', 'TRAVELER_CANCELLED'));
      const mark = (over: Record<string, unknown> = {}) =>
        insertRow(worker, 'rep_reliability_mark', {
          id: randomUUID(),
          updated_at: NOW,
          traveler_id: l.travelerId,
          booking_id: b,
          type: 'WITHDREW_AWAITING_PAYMENT',
          ...over,
        });
      expect(await sqlState(mark({ type: 'LATE' }))).toBe(CHECK);
      expect(await sqlState(mark({ voided_at: NOW }))).toBe(CHECK);
      expect(await sqlState(mark({ void_reason: 'appeal upheld' }))).toBe(CHECK);
      const id = await mark();
      expect(await sqlState(mark())).toBe(UNIQUE);
      await mark({ type: 'TRAVELER_NO_SHOW' });
      await worker.query(
        `UPDATE app.rep_reliability_mark SET voided_at = $2, void_reason = 'SUPPORT_REVIEW' WHERE id = $1`,
        [id, NOW],
      );
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT indexdef AS def FROM pg_indexes WHERE indexname = 'rep_reliability_mark_window_idx'`,
      );
      expect(defs[0]?.def).toMatch(/\(traveler_id, created_at\) WHERE \(voided_at IS NULL\)/);
    });
  });

  describe('T-DB-MKT-01 read views (schema §11; marketplace spec §2.2)', () => {
    it('bkg_v_traveler_exposure: declared value and count of AAP, CONFIRMED and IN_FULFILMENT; COMPLETED counted; one row per traveler', async () => {
      const travelerId = await rows.user(worker);
      const value = async (declared: number, over: Record<string, unknown>) =>
        booking(await leg({ travelerId }), { declared_value_paise: declared, ...over });
      await value(100_000, aap);
      await value(50_000, { status: 'CONFIRMED', confirmed_at: NOW });
      await value(20_000, { status: 'IN_FULFILMENT', confirmed_at: NOW });
      // Not exposure: pending, finished or cancelled bookings.
      await value(400_000, {});
      await value(400_000, { initiator: 'TRAVELER', status: 'OFFERED' });
      await value(400_000, cancelled('CANCELLED_BY_SYSTEM', 'ACCOUNT_RESTRICTED'));
      await value(400_000, { status: 'COMPLETED', confirmed_at: NOW, completed_at: NOW });
      await value(400_000, { status: 'COMPLETED', confirmed_at: NOW, completed_at: NOW });
      await value(400_000, { status: 'CLOSED_RETURNED', closed_at: NOW });

      const { rows: r } = await worker.query(
        'SELECT * FROM app.bkg_v_traveler_exposure WHERE traveler_id = $1',
        [travelerId],
      );
      expect(r).toEqual([
        { traveler_id: travelerId, exposure_paise: '170000', live_count: 3, completed_count: 2 },
      ]);
      // A traveler with no booking has no row (absent = 0).
      const { rows: none } = await worker.query(
        'SELECT 1 FROM app.bkg_v_traveler_exposure WHERE traveler_id = $1',
        [await rows.user(worker)],
      );
      expect(none).toEqual([]);
    });

    it('bkg_v_traveler_exposure has exactly the specified columns; exposure is a bigint', async () => {
      const { rows: cols } = await owner.query<{ name: string; type: string }>(
        `SELECT column_name AS name, data_type AS type FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name = 'bkg_v_traveler_exposure' ORDER BY ordinal_position`,
      );
      expect(cols).toEqual([
        { name: 'traveler_id', type: 'uuid' },
        { name: 'exposure_paise', type: 'bigint' },
        { name: 'live_count', type: 'integer' },
        { name: 'completed_count', type: 'integer' },
      ]);
    });

    it('rep_v_reputation: count and sum of visible ratings per ratee (OP-19); hidden ratings and unrated users absent', async () => {
      const ratee = await rows.user(worker);
      const rate = async (score: number, visible: boolean) => {
        const l = await leg({ travelerId: ratee });
        const b = await booking(l, { status: 'COMPLETED', confirmed_at: NOW, completed_at: NOW });
        await insertRow(worker, 'rep_rating', {
          id: randomUUID(),
          updated_at: NOW,
          booking_id: b,
          rater_id: l.senderId,
          ratee_id: ratee,
          score,
          visible_at: visible ? NOW : null,
        });
      };
      await rate(5, true);
      await rate(3, true);
      await rate(1, false);
      const { rows: r } = await worker.query(
        'SELECT * FROM app.rep_v_reputation WHERE user_id = $1',
        [ratee],
      );
      expect(r).toEqual([{ user_id: ratee, rating_count: 2, rating_sum: 8 }]);
      const { rows: none } = await worker.query(
        'SELECT 1 FROM app.rep_v_reputation WHERE user_id = $1',
        [await rows.user(worker)],
      );
      expect(none).toEqual([]);
      const { fields } = await worker.query('SELECT * FROM app.rep_v_reputation LIMIT 0');
      expect(fields.map((f) => f.name)).toEqual(['user_id', 'rating_count', 'rating_sum']);
    });
  });

  describe('T-DB-MKT-01 grants (marketplace spec §2.3)', () => {
    it('no DELETE on any marketplace table; append tables are SELECT, INSERT; views are readable', async () => {
      const privileges = async (table: string, role: string) =>
        (
          await owner.query<{ privs: string[] }>(
            `SELECT array(SELECT p FROM unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
                           WHERE has_table_privilege($2, $1::regclass, p)) AS privs`,
            [`app.${table}`, role],
          )
        ).rows[0]?.privs;
      for (const role of ['api_rw', 'worker_rw']) {
        for (const table of [
          'bkg_booking',
          'bkg_pending_report',
          'rep_rating',
          'rep_reliability_mark',
        ]) {
          expect(await privileges(table, role), `${table} ${role}`).toEqual([
            'SELECT',
            'INSERT',
            'UPDATE',
          ]);
        }
        for (const table of ['bkg_state_event', 'mtc_alert_log']) {
          expect(await privileges(table, role), `${table} ${role}`).toEqual(['SELECT', 'INSERT']);
        }
        for (const view of ['bkg_v_traveler_exposure', 'rep_v_reputation']) {
          expect(await privileges(view, role), `${view} ${role}`).toEqual(['SELECT']);
        }
      }
    });
  });
});

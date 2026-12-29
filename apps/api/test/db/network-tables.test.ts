// Network tables (Plan P3-01; schema §7.1, §11; docs/approved/modules/network.md §2): CHECK lists equal the
// contracts, T-DB-NET-02 (each added CHECK and unique index rejects a bad row), the overlap exclusion, both read
// views and the structural part of T-DB-NET-01. Grants (T-DB-03) and the registry (T-DB-05) are in
// database.test.ts.
import { randomUUID } from 'node:crypto';
import {
  ACTOR_TYPES,
  PLACE_TYPES,
  SEGMENT_DISTANCE_SOURCES,
  SIZE_CLASSES,
  STOP_DISTANCE_SOURCES,
  TICKET_OCR_STATUSES,
  TICKET_VERIFICATION_STATUSES,
  TRAVEL_MODES,
  TRIP_CANCEL_REASONS,
  TRIP_DELAY_REASONS,
  TRIP_DELAY_SOURCES,
  TRIP_SENSITIVE_ACCESS_KINDS,
  TRIP_STATUSES,
  VEHICLE_DOCUMENT_KINDS,
  VEHICLE_DOCUMENT_STATUSES,
  VEHICLE_STATUSES,
} from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import {
  CHECK,
  EXCLUSION,
  NOW,
  UNIQUE,
  insertRow,
  randomBytes,
  rows,
  scheduledTrip,
  sqlState,
} from '../support/rows';

describe('network tables (P3-01)', () => {
  let db: MigratedDatabase;
  let owner: pg.Client;
  let api: pg.Client;

  beforeAll(async () => {
    db = await startMigratedDatabase();
    [owner, api] = await Promise.all([db.connect('owner'), db.connect('api')]);
  }, 240_000);

  afterAll(async () => {
    await Promise.all([owner, api].map((c) => c.end()));
    await db.stop();
  });

  describe('CHECK value lists equal the contracts lists', () => {
    const cases: [string, string, readonly string[]][] = [
      ['rte_place', 'rte_place_type_chk', PLACE_TYPES],
      ['rte_segment_distance', 'rte_segment_distance_mode_chk', TRAVEL_MODES],
      ['rte_segment_distance', 'rte_segment_distance_source_chk', SEGMENT_DISTANCE_SOURCES],
      ['rte_trip', 'rte_trip_mode_chk', TRAVEL_MODES],
      ['rte_trip', 'rte_trip_status_chk', TRIP_STATUSES],
      ['rte_trip', 'rte_trip_cancel_reason_chk', TRIP_CANCEL_REASONS],
      ['rte_trip_stop', 'rte_trip_stop_distance_source_chk', STOP_DISTANCE_SOURCES],
      ['rte_trip_capacity', 'rte_trip_capacity_size_class_chk', SIZE_CLASSES],
      [
        'rte_ticket_proof',
        'rte_ticket_proof_verification_status_chk',
        TICKET_VERIFICATION_STATUSES,
      ],
      ['rte_ticket_proof', 'rte_ticket_proof_ocr_status_chk', TICKET_OCR_STATUSES],
      ['rte_sensitive_access', 'rte_sensitive_access_kind_chk', TRIP_SENSITIVE_ACCESS_KINDS],
      ['rte_sensitive_access', 'rte_sensitive_access_viewer_chk', ACTOR_TYPES],
      ['rte_trip_delay', 'rte_trip_delay_reason_chk', TRIP_DELAY_REASONS],
      ['rte_trip_delay', 'rte_trip_delay_source_chk', TRIP_DELAY_SOURCES],
      ['rte_trip_delay', 'rte_trip_delay_actor_type_chk', ACTOR_TYPES],
      ['rte_state_event', 'rte_state_event_actor_type_chk', ACTOR_TYPES],
      ['trv_vehicle', 'trv_vehicle_status_chk', VEHICLE_STATUSES],
      ['trv_vehicle_document', 'trv_vehicle_document_kind_chk', VEHICLE_DOCUMENT_KINDS],
      ['trv_vehicle_document', 'trv_vehicle_document_status_chk', VEHICLE_DOCUMENT_STATUSES],
      ['trv_state_event', 'trv_state_event_actor_type_chk', ACTOR_TYPES],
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
  });

  describe('T-DB-NET-02 each added CHECK and unique index rejects a bad row', () => {
    it('rte_city: one row per name and state', async () => {
      await rows.city(api, { name: 'Kota', state: 'Rajasthan' });
      expect(await sqlState(rows.city(api, { name: 'Kota', state: 'Rajasthan' }))).toBe(UNIQUE);
    });

    it('rte_place: known type; a station has a code; one place per type and code', async () => {
      const city = await rows.city(api);
      expect(await sqlState(rows.place(api, city, { type: 'AIRPORT' }))).toBe(CHECK);
      expect(await sqlState(rows.place(api, city, { type: 'STATION' }))).toBe(CHECK);
      await rows.place(api, city, { type: 'STATION', code: 'KOTA' });
      expect(await sqlState(rows.place(api, city, { type: 'STATION', code: 'KOTA' }))).toBe(UNIQUE);
      // Codes are unique per type, and places without a code never clash.
      await rows.place(api, city, { type: 'BUS_STAND', code: 'KOTA' });
      await rows.place(api, city, { type: 'MEETING_POINT' });
      await rows.place(api, city, { type: 'MEETING_POINT' });
    });

    it('rte_city_pair_distance: one ordered row per pair with a positive distance', async () => {
      const [a, b] = [await rows.city(api), await rows.city(api)].sort();
      const pair = (x: string | undefined, y: string | undefined, distance = 100_000) =>
        insertRow(api, 'rte_city_pair_distance', {
          id: randomUUID(),
          updated_at: NOW,
          city_a_id: x,
          city_b_id: y,
          distance_m: distance,
          updated_by: 'seed',
        });
      expect(await sqlState(pair(b, a))).toBe(CHECK);
      expect(await sqlState(pair(a, a))).toBe(CHECK);
      expect(await sqlState(pair(a, b, 0))).toBe(CHECK);
      await pair(a, b);
      expect(await sqlState(pair(a, b))).toBe(UNIQUE);
    });

    it('rte_segment_distance: mode, source, distance ≥ 0, override reason only for overrides, two places', async () => {
      const city = await rows.city(api);
      const [p1, p2] = [await rows.place(api, city), await rows.place(api, city)];
      const segment = (over: Record<string, unknown>) =>
        insertRow(api, 'rte_segment_distance', {
          from_place_id: p1,
          to_place_id: p2,
          mode: 'BUS',
          distance_m: 12_000,
          source: 'ROUTING',
          fetched_at: NOW,
          ...over,
        });
      expect(await sqlState(segment({ mode: 'AIR' }))).toBe(CHECK);
      expect(await sqlState(segment({ source: 'GUESS' }))).toBe(CHECK);
      expect(await sqlState(segment({ distance_m: -1 }))).toBe(CHECK);
      expect(await sqlState(segment({ source: 'OPS_OVERRIDE' }))).toBe(CHECK);
      expect(await sqlState(segment({ override_reason: 'DATA_FIX' }))).toBe(CHECK);
      expect(await sqlState(segment({ to_place_id: p1 }))).toBe(CHECK);
      await segment({ source: 'OPS_OVERRIDE', override_reason: 'DATA_FIX' });
      expect(await sqlState(segment({}))).toBe(UNIQUE);
      await segment({ mode: 'CAR' });
    });

    it('rte_trip: mode and status; train-only and car-only fields; cancel reason', async () => {
      const t = await rows.user(api);
      const owner2 = await rows.user(api);
      const car = await rows.vehicle(api, owner2);
      expect(await sqlState(rows.trip(api, t, { mode: 'BIKE' }))).toBe(CHECK);
      expect(await sqlState(rows.trip(api, t, { status: 'LIVE' }))).toBe(CHECK);
      expect(await sqlState(rows.trip(api, t, { mode: 'BUS', train_number: '12345' }))).toBe(CHECK);
      expect(await sqlState(rows.trip(api, t, { mode: 'BUS', pnr_enc: randomBytes() }))).toBe(
        CHECK,
      );
      expect(await sqlState(rows.trip(api, t, { mode: 'TRAIN', vehicle_id: car }))).toBe(CHECK);
      await rows.trip(api, t, { mode: 'CAR', vehicle_id: car });
      await rows.trip(api, t, { mode: 'TRAIN', train_number: '1234', pnr_enc: randomBytes() });
    });

    it('rte_trip (network spec OP-5): date and scheduled times NULL only in DRAFT, arrival after departure', async () => {
      const t = await rows.user(api);
      const slot = scheduledTrip('2026-12-20T04:00:00Z', '2026-12-20T10:00:00Z');
      expect(await sqlState(rows.trip(api, t, { status: 'PENDING_VERIFICATION' }))).toBe(CHECK);
      expect(
        await sqlState(rows.trip(api, t, { status: 'PUBLISHED', ...slot, travel_date: null })),
      ).toBe(CHECK);
      expect(
        await sqlState(
          rows.trip(api, t, {
            status: 'PUBLISHED',
            ...slot,
            last_arrival_at: slot['first_departure_at'],
          }),
        ),
      ).toBe(CHECK);
      await rows.trip(api, t, { status: 'PUBLISHED', ...slot });
      await rows.trip(api, t, { travel_date: null });
    });

    it('rte_trip (network spec OP-26): a submitted train trip has a five-digit train number', async () => {
      const t = await rows.user(api);
      const day = (d: number) =>
        scheduledTrip(`2026-12-${String(d)}T04:00:00Z`, `2026-12-${String(d)}T10:00:00Z`);
      const train = (number: string | null, d: number) =>
        rows.trip(api, t, {
          mode: 'TRAIN',
          status: 'PENDING_VERIFICATION',
          train_number: number,
          ...day(d),
        });
      expect(await sqlState(train('1234', 21))).toBe(CHECK);
      expect(await sqlState(train('12345A', 21))).toBe(CHECK);
      expect(await sqlState(train(null, 21))).toBe(CHECK);
      await train('12951', 21);
      // A draft may hold a half-typed number (autosave validates per field, network spec §4.1).
      await rows.trip(api, t, { mode: 'TRAIN', train_number: '12' });
    });

    it('rte_trip (network spec §4.6, OP-7 b): CANCELLED exactly when cancelled_at and a known reason are set; a cancelled draft keeps its NULL schedule', async () => {
      const t = await rows.user(api);
      expect(await sqlState(rows.trip(api, t, { status: 'CANCELLED' }))).toBe(CHECK);
      expect(await sqlState(rows.trip(api, t, { status: 'CANCELLED', cancelled_at: NOW }))).toBe(
        CHECK,
      );
      expect(
        await sqlState(
          rows.trip(api, t, { status: 'CANCELLED', cancelled_at: NOW, cancel_reason: 'BORED' }),
        ),
      ).toBe(CHECK);
      expect(await sqlState(rows.trip(api, t, { cancelled_at: NOW, cancel_reason: 'OTHER' }))).toBe(
        CHECK,
      );
      await rows.trip(api, t, {
        status: 'CANCELLED',
        cancelled_at: NOW,
        cancel_reason: 'PLANS_CHANGED',
      });
      // P3-04 cancel note: 1–200 characters, only with a cancel reason.
      const cancelled = { status: 'CANCELLED', cancelled_at: NOW, cancel_reason: 'OTHER' };
      expect(await sqlState(rows.trip(api, t, { ...cancelled, cancel_note: '' }))).toBe(CHECK);
      expect(
        await sqlState(rows.trip(api, t, { ...cancelled, cancel_note: 'x'.repeat(201) })),
      ).toBe(CHECK);
      expect(await sqlState(rows.trip(api, t, { cancel_note: 'no reason' }))).toBe(CHECK);
      await rows.trip(api, t, { ...cancelled, cancel_note: 'Family emergency' });
    });

    it('T-TRP-21 (DB part): submitted trips of one traveler never overlap; drafts, cancelled trips and other travelers do not block', async () => {
      const t = await rows.user(api);
      const other = await rows.user(api);
      const slot = scheduledTrip('2026-12-22T04:00:00Z', '2026-12-22T10:00:00Z');
      const overlapping = scheduledTrip('2026-12-22T09:00:00Z', '2026-12-22T12:00:00Z');
      await rows.trip(api, t, { status: 'PUBLISHED', ...slot });
      expect(
        await sqlState(rows.trip(api, t, { status: 'PENDING_VERIFICATION', ...overlapping })),
      ).toBe(EXCLUSION);
      expect(await sqlState(rows.trip(api, t, { status: 'IN_PROGRESS', ...overlapping }))).toBe(
        EXCLUSION,
      );
      await rows.trip(api, t, { ...overlapping });
      await rows.trip(api, t, {
        status: 'CANCELLED',
        cancelled_at: NOW,
        cancel_reason: 'OTHER',
        ...overlapping,
      });
      await rows.trip(api, t, { status: 'COMPLETED', ...overlapping });
      await rows.trip(api, other, { status: 'PUBLISHED', ...overlapping });
      // Back-to-back trips touch but do not overlap (half-open range).
      await rows.trip(api, t, {
        status: 'PUBLISHED',
        ...scheduledTrip('2026-12-22T10:00:00Z', '2026-12-22T11:00:00Z'),
      });
    });

    it('rte_trip_stop: order, halt, times, distance and source together, no duplicate place, one seq', async () => {
      const t = await rows.trip(api, await rows.user(api));
      const city = await rows.city(api);
      const [p1, p2, p3] = [
        await rows.place(api, city),
        await rows.place(api, city),
        await rows.place(api, city),
      ];
      const at = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
      expect(await sqlState(rows.stop(api, t, p1, { seq: -1 }))).toBe(CHECK);
      expect(await sqlState(rows.stop(api, t, p1, { halt_minutes: -5 }))).toBe(CHECK);
      expect(
        await sqlState(rows.stop(api, t, p1, { sched_arrival: at(2), sched_departure: at(1) })),
      ).toBe(CHECK);
      expect(await sqlState(rows.stop(api, t, p1, { cum_distance_m: 0 }))).toBe(CHECK);
      expect(await sqlState(rows.stop(api, t, p1, { distance_source: 'SCHEDULE' }))).toBe(CHECK);
      expect(
        await sqlState(rows.stop(api, t, p1, { cum_distance_m: 0, distance_source: 'GUESS' })),
      ).toBe(CHECK);
      await rows.stop(api, t, p1, {
        seq: 0,
        sched_arrival: at(1),
        sched_departure: at(1),
        halt_minutes: 0,
        cum_distance_m: 0,
        distance_source: 'CITY_PAIR_FALLBACK',
      });
      expect(await sqlState(rows.stop(api, t, p1, { seq: 1 }))).toBe(UNIQUE);
      expect(await sqlState(rows.stop(api, t, p2, { seq: 0 }))).toBe(UNIQUE);
      await rows.stop(api, t, p2, { seq: 1 });
      await rows.stop(api, t, p3, { seq: 2 });
    });

    it('T-TRP-29 (DB part): capacity and weight never go below zero or above the total', async () => {
      const t = await rows.trip(api, await rows.user(api));
      const capacity = (size: string, total: number, used: number) =>
        insertRow(api, 'rte_trip_capacity', {
          trip_id: t,
          size_class: size,
          slots_total: total,
          slots_used: used,
        });
      expect(await sqlState(capacity('XL', 2, 0))).toBe(CHECK);
      expect(await sqlState(capacity('S', 1, 2))).toBe(CHECK);
      expect(await sqlState(capacity('S', 1, -1))).toBe(CHECK);
      await capacity('S', 2, 2);
      expect(await sqlState(capacity('S', 3, 0))).toBe(UNIQUE);
      expect(
        await sqlState(
          api.query(
            `UPDATE app.rte_trip_capacity SET slots_total = 1 WHERE trip_id = $1 AND size_class = 'S'`,
            [t],
          ),
        ),
      ).toBe(CHECK);
      const weight = (cap: number, used: number) =>
        insertRow(api, 'rte_trip_weight', { trip_id: t, weight_cap_g: cap, weight_used_g: used });
      expect(await sqlState(weight(1000, 1001))).toBe(CHECK);
      expect(await sqlState(weight(1000, -1))).toBe(CHECK);
      await weight(15_000, 0);
    });

    it('rte_ticket_proof (OP-15): verification and OCR statuses; a rejection carries its reason', async () => {
      const t = await rows.trip(api, await rows.user(api), { mode: 'TRAIN' });
      const proof = (over: Record<string, unknown>) =>
        insertRow(api, 'rte_ticket_proof', {
          id: randomUUID(),
          updated_at: NOW,
          trip_id: t,
          object_key: `tickets/${t}/${randomUUID()}`,
          ...over,
        });
      expect(await sqlState(proof({ verification_status: 'APPROVED' }))).toBe(CHECK);
      expect(await sqlState(proof({ ocr_status: 'RUNNING' }))).toBe(CHECK);
      expect(await sqlState(proof({ verification_status: 'REJECTED' }))).toBe(CHECK);
      expect(await sqlState(proof({ verification_status: 'NEEDS_REUPLOAD' }))).toBe(CHECK);
      await proof({ verification_status: 'REJECTED', reject_reason: 'NAME_MISMATCH' });
      const id = await proof({});
      const { rows: r } = await api.query(
        'SELECT ocr_status, verification_status FROM app.rte_ticket_proof WHERE id = $1',
        [id],
      );
      expect(r[0]).toEqual({ ocr_status: 'NOT_STARTED', verification_status: 'PENDING' });
    });

    it('rte_sensitive_access: kind and viewer type', async () => {
      const t = await rows.trip(api, await rows.user(api));
      const access = (kind: string, viewer: string) =>
        insertRow(api, 'rte_sensitive_access', {
          id: randomUUID(),
          created_at: NOW,
          trip_id: t,
          kind,
          viewer_actor_type: viewer,
          purpose: 'ticket_review',
        });
      expect(await sqlState(access('PLATE_REVEAL', 'STAFF'))).toBe(CHECK);
      expect(await sqlState(access('PNR_VIEW', 'ROBOT'))).toBe(CHECK);
      await access('PNR_VIEW', 'STAFF');
    });

    it('rte_trip_delay (network spec OP-6): reason, source, 1…1440 minutes, running status is the system', async () => {
      const t = await rows.trip(api, await rows.user(api));
      const delay = (over: Record<string, unknown>) =>
        insertRow(api, 'rte_trip_delay', {
          id: randomUUID(),
          created_at: NOW,
          trip_id: t,
          from_seq: 1,
          delay_minutes: 45,
          reason: 'OUTSIDE_CONTROL',
          source: 'TRAVELER',
          actor_type: 'USER',
          actor_id: randomUUID(),
          ...over,
        });
      expect(await sqlState(delay({ reason: 'WEATHER' }))).toBe(CHECK);
      expect(await sqlState(delay({ source: 'OPS' }))).toBe(CHECK);
      expect(await sqlState(delay({ delay_minutes: 0 }))).toBe(CHECK);
      expect(await sqlState(delay({ delay_minutes: 1441 }))).toBe(CHECK);
      expect(await sqlState(delay({ from_seq: -1 }))).toBe(CHECK);
      expect(
        await sqlState(delay({ source: 'RUNNING_STATUS', actor_type: 'SYSTEM', reason: 'OWN' })),
      ).toBe(CHECK);
      expect(await sqlState(delay({ source: 'RUNNING_STATUS' }))).toBe(CHECK);
      await delay({ reason: 'OWN' });
      await delay({ source: 'RUNNING_STATUS', actor_type: 'SYSTEM', actor_id: null });
    });

    it('trv_traveler_profile: cash opt-in has its time', async () => {
      const profile = (optIn: boolean, at: Date | null) =>
        rows.user(api).then((u) =>
          insertRow(api, 'trv_traveler_profile', {
            user_id: u,
            updated_at: NOW,
            cash_opt_in: optIn,
            cash_opt_in_at: at,
          }),
        );
      expect(await sqlState(profile(true, null))).toBe(CHECK);
      await profile(true, NOW);
      await profile(false, null);
    });

    it('trv_vehicle: one vehicle per registration; status; VERIFIED has its time', async () => {
      const u = await rows.user(api);
      const reg = randomBytes();
      await rows.vehicle(api, u, { registration_hmac: reg });
      expect(await sqlState(rows.vehicle(api, u, { registration_hmac: reg }))).toBe(UNIQUE);
      expect(await sqlState(rows.vehicle(api, u, { status: 'ACTIVE' }))).toBe(CHECK);
      expect(await sqlState(rows.vehicle(api, u, { status: 'VERIFIED' }))).toBe(CHECK);
      await rows.vehicle(api, u, { status: 'VERIFIED', verified_at: NOW });
    });

    it('trv_vehicle_document (OP-14): kind and status; insurance has an expiry once uploaded', async () => {
      const v = await rows.vehicle(api, await rows.user(api));
      const doc = (over: Record<string, unknown>) =>
        insertRow(api, 'trv_vehicle_document', {
          id: randomUUID(),
          updated_at: NOW,
          vehicle_id: v,
          kind: 'DRIVING_LICENCE',
          object_key: `vehicle-documents/${v}/${randomUUID()}`,
          ...over,
        });
      expect(await sqlState(doc({ kind: 'PERMIT' }))).toBe(CHECK);
      expect(await sqlState(doc({ status: 'EXPIRED' }))).toBe(CHECK);
      expect(await sqlState(doc({ kind: 'INSURANCE', status: 'PENDING' }))).toBe(CHECK);
      await doc({ kind: 'INSURANCE' });
      await doc({ kind: 'INSURANCE', status: 'PENDING', expires_on: '2027-06-10' });
      const id = await doc({});
      const { rows: r } = await api.query(
        'SELECT status FROM app.trv_vehicle_document WHERE id = $1',
        [id],
      );
      expect(r[0]).toEqual({ status: 'UPLOADING' });
    });

    it('state events record a known actor type', async () => {
      for (const table of ['rte_state_event', 'trv_state_event']) {
        expect(
          await sqlState(
            insertRow(api, table, {
              id: randomUUID(),
              created_at: NOW,
              aggregate_type: table === 'rte_state_event' ? 'trip' : 'vehicle',
              aggregate_id: randomUUID(),
              to_status: 'DRAFT',
              cause: 'CREATED',
              actor_type: 'ROBOT',
              request_id: 'req-test',
            }),
          ),
          table,
        ).toBe(CHECK);
      }
    });
  });

  describe('read views (schema §11; network spec §2.5)', () => {
    async function publishedTripWithStops(
      mode: string,
      places: { type: string; isPublic?: boolean; active?: boolean; distance?: number | null }[],
      status = 'PUBLISHED',
      day = 24,
    ): Promise<{ tripId: string; stopIds: string[]; travelerId: string }> {
      const travelerId = await rows.user(api);
      const city = await rows.city(api);
      const tripId = await rows.trip(api, travelerId, {
        mode,
        status,
        train_number: mode === 'TRAIN' ? '12951' : null,
        ...scheduledTrip(`2026-12-${String(day)}T04:00:00Z`, `2026-12-${String(day)}T10:00:00Z`),
        ...(status === 'CANCELLED' ? { cancelled_at: NOW, cancel_reason: 'OTHER' } : {}),
      });
      const stopIds: string[] = [];
      for (const [seq, p] of places.entries()) {
        const placeId = await rows.place(api, city, {
          type: p.type,
          code: p.type === 'STATION' ? `S${randomUUID().slice(0, 6)}` : null,
          is_public: p.isPublic ?? true,
          active: p.active ?? true,
        });
        const distance = p.distance === undefined ? seq * 10_000 : p.distance;
        stopIds.push(
          await rows.stop(api, tripId, placeId, {
            seq,
            halt_minutes: seq === 1 ? 1 : 10,
            cum_distance_m: distance,
            distance_source: distance === null ? null : 'ROUTING',
          }),
        );
      }
      return { tripId, stopIds, travelerId };
    }

    const matchable = async (tripId: string): Promise<string[]> =>
      (
        await api.query<{ stop_id: string }>(
          'SELECT stop_id FROM app.rte_v_matchable_stop WHERE trip_id = $1 ORDER BY seq',
          [tripId],
        )
      ).rows.map((r) => r.stop_id);

    it('T-TRP-18 (DB part): stops of PUBLISHED trips only; DRAFT, PENDING_VERIFICATION, WITHDRAWN and CANCELLED trips are absent', async () => {
      const bus = [{ type: 'BUS_STAND' }, { type: 'BUS_STAND' }];
      const published = await publishedTripWithStops('BUS', bus, 'PUBLISHED', 24);
      expect(await matchable(published.tripId)).toEqual(published.stopIds);
      for (const [i, status] of [
        'DRAFT',
        'PENDING_VERIFICATION',
        'WITHDRAWN',
        'CANCELLED',
      ].entries()) {
        const other = await publishedTripWithStops('BUS', bus, status, 25 + i);
        expect(await matchable(other.tripId), status).toEqual([]);
      }
    });

    it('T-TRP-03 (DB part): a car trip is matchable only at public, active meeting points', async () => {
      const car = await publishedTripWithStops('CAR', [
        { type: 'MEETING_POINT' },
        { type: 'BUS_STAND' },
        { type: 'MEETING_POINT', isPublic: false },
        { type: 'MEETING_POINT', active: false },
        { type: 'MEETING_POINT' },
      ]);
      expect(await matchable(car.tripId)).toEqual([car.stopIds[0], car.stopIds[4]]);
      // Other modes keep every stop, whatever the place type.
      const train = await publishedTripWithStops(
        'TRAIN',
        [{ type: 'STATION' }, { type: 'STATION' }],
        'PUBLISHED',
        30,
      );
      expect(await matchable(train.tripId)).toHaveLength(2);
    });

    it('T-TRP-19 (DB part): every stop with a distance is present whatever its halt; stops without a distance are not', async () => {
      const bus = await publishedTripWithStops('BUS', [
        { type: 'BUS_STAND' },
        { type: 'BUS_STAND' },
        { type: 'BUS_STAND', distance: null },
      ]);
      const { rows: r } = await api.query(
        'SELECT seq, halt_minutes FROM app.rte_v_matchable_stop WHERE trip_id = $1 ORDER BY seq',
        [bus.tripId],
      );
      expect(r).toEqual([
        { seq: 0, halt_minutes: 10 },
        { seq: 1, halt_minutes: 1 },
      ]);
    });

    it('rte_v_matchable_stop has exactly the specified columns (no capacity, no personal data; P4-02 appends published_at and place_name, marketplace OP-7)', async () => {
      const { fields } = await api.query('SELECT * FROM app.rte_v_matchable_stop LIMIT 0');
      expect(fields.map((f) => f.name)).toEqual([
        'trip_id',
        'traveler_id',
        'mode',
        'stop_id',
        'seq',
        'place_id',
        'place_type',
        'city_id',
        'sched_arrival',
        'sched_departure',
        'est_arrival',
        'est_departure',
        'halt_minutes',
        'cum_distance_m',
        'distance_source',
        'cash_enabled',
        'first_departure_at',
        'published_at',
        'place_name',
      ]);
    });

    it('trv_v_cash_eligibility: one row per trip; cash allowed only with opt-in and the trip switch', async () => {
      const opted = await rows.user(api);
      await insertRow(api, 'trv_traveler_profile', {
        user_id: opted,
        updated_at: NOW,
        cash_opt_in: true,
        cash_opt_in_at: NOW,
      });
      const notOpted = await rows.user(api);
      await insertRow(api, 'trv_traveler_profile', { user_id: notOpted, updated_at: NOW });
      const noProfile = await rows.user(api);
      const trips = {
        both: await rows.trip(api, opted, { cash_enabled: true }),
        optInOnly: await rows.trip(api, opted, { cash_enabled: false }),
        tripOnly: await rows.trip(api, notOpted, { cash_enabled: true }),
        noProfile: await rows.trip(api, noProfile, { cash_enabled: true }),
      };
      const { rows: r } = await api.query<{ trip_id: string; cash_allowed: boolean }>(
        'SELECT * FROM app.trv_v_cash_eligibility WHERE trip_id = ANY($1::uuid[])',
        [Object.values(trips)],
      );
      expect(r).toHaveLength(4);
      const allowed = Object.fromEntries(r.map((x) => [x.trip_id, x.cash_allowed]));
      expect(allowed).toEqual({
        [trips.both]: true,
        [trips.optInOnly]: false,
        [trips.tripOnly]: false,
        [trips.noProfile]: false,
      });
      const { fields } = await api.query('SELECT * FROM app.trv_v_cash_eligibility LIMIT 0');
      expect(fields.map((f) => f.name)).toEqual([
        'trip_id',
        'traveler_id',
        'cash_opt_in',
        'cash_enabled',
        'cash_allowed',
      ]);
    });
  });

  describe('T-DB-NET-01 (structure): sensitive trip and vehicle data is stored only as ciphertext or a blind index', () => {
    it('PNR, coach, seat, OCR result, registration, document number and name columns are bytea; no plain-text copy exists', async () => {
      const { rows: cols } = await owner.query<{ table: string; column: string; type: string }>(
        `SELECT table_name AS table, column_name AS column, data_type AS type FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name ~ '^(rte|trv)_' AND table_name NOT LIKE '%\\_v\\_%'`,
      );
      const types = new Map(cols.map((c) => [`${c.table}.${c.column}`, c.type]));
      for (const column of [
        'rte_trip.pnr_enc',
        'rte_trip.coach_enc',
        'rte_trip.seat_enc',
        'rte_trip.seat_position_enc',
        'rte_ticket_proof.ocr_result_enc',
        'trv_vehicle.registration_enc',
        'trv_vehicle.registration_hmac',
        'trv_vehicle_document.number_enc',
        'trv_vehicle_document.name_on_doc_enc',
      ]) {
        expect(types.get(column), column).toBe('bytea');
      }
      for (const { table, column, type } of cols) {
        if (/_(enc|hmac)$/.test(column)) expect(`${table}.${column}:${type}`).toMatch(/:bytea$/);
        expect(`${table}.${column}`).not.toMatch(
          /\.(pnr|coach|seat|seat_position|registration|ocr_result|number|name_on_doc)$/,
        );
      }
    });

    it('the read views expose no encrypted column', async () => {
      const { rows: cols } = await owner.query<{ column: string }>(
        `SELECT column_name AS column FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name IN ('rte_v_matchable_stop', 'trv_v_cash_eligibility')`,
      );
      expect(cols.length).toBeGreaterThan(0);
      for (const { column } of cols) expect(column).not.toMatch(/_(enc|hmac)$|pnr|seat|coach/);
    });
  });
});

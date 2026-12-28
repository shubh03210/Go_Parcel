// Trip rules without I/O (Plan P3-04; network spec §3.1, §4.1, §4.2, §4.4, §4.5): the edit table with a live
// booking (T-TRP-28, unit half), the state machine table (T-TRP-32, unit half), stop normalisation and ordering,
// completeness, capacity and the OCR clear-match rule. The integration halves are in trips.test.ts.
import { TRIP_STATUSES, type TripStatus } from '@goparcel/contracts';
import { describe, expect, it } from 'vitest';
import {
  canTransition,
  capacityChange,
  capacityErrors,
  completenessErrors,
  decodeCursor,
  editDecision,
  type EditChanges,
  encodeCursor,
  isClearMatch,
  istDate,
  planStops,
  stopListErrors,
  TRIP_TRANSITIONS,
  type TripFactsForPublish,
} from '../../src/modules/network/trips/domain/trip-rules.js';

const NONE: EditChanges = { stops: false, ticketFields: false, capacity: 'NONE', other: false };

describe('trip rules (P3-04)', () => {
  it('T-TRP-28 (unit): with a live booking only capacity increases pass; stops, ticket fields, other fields and decreases → TRIP_LOCKED', () => {
    const live = (changes: Partial<EditChanges>) =>
      editDecision('PUBLISHED', 'BUS', true, { ...NONE, ...changes });
    expect(live({ capacity: 'INCREASE' })).toEqual({ kind: 'ALLOWED', reverify: false });
    expect(live({ stops: true })).toEqual({ kind: 'REFUSED', code: 'TRIP_LOCKED' });
    expect(live({ capacity: 'DECREASE' })).toEqual({ kind: 'REFUSED', code: 'TRIP_LOCKED' });
    expect(live({ ticketFields: true })).toEqual({ kind: 'REFUSED', code: 'TRIP_LOCKED' });
    expect(live({ other: true })).toEqual({ kind: 'REFUSED', code: 'TRIP_LOCKED' });
    // Without a live booking everything is allowed; ticket fields re-verify a train or bus trip (OP-8).
    expect(editDecision('PUBLISHED', 'TRAIN', false, { ...NONE, ticketFields: true })).toEqual({
      kind: 'ALLOWED',
      reverify: true,
    });
    expect(editDecision('PUBLISHED', 'CAR', false, { ...NONE, ticketFields: true })).toEqual({
      kind: 'ALLOWED',
      reverify: false,
    });
    // PENDING_VERIFICATION: ticket fields need a new upload first.
    expect(
      editDecision('PENDING_VERIFICATION', 'TRAIN', false, { ...NONE, ticketFields: true }),
    ).toEqual({
      kind: 'REFUSED',
      code: 'STATE_CONFLICT',
    });
    expect(editDecision('DRAFT', 'TRAIN', true, { ...NONE, stops: true }).kind).toBe('ALLOWED');
    for (const status of [
      'WITHDRAWN',
      'IN_PROGRESS',
      'COMPLETED',
      'CANCELLED',
      'EXPIRED',
    ] as const) {
      expect(editDecision(status, 'BUS', false, NONE)).toEqual({
        kind: 'REFUSED',
        code: 'STATE_CONFLICT',
      });
    }
  });

  it('capacity change: increase only when nothing goes down', () => {
    const plan = (S: number, M: number, w: number) => ({ slots: { S, M, L: 0 }, weightCapG: w });
    expect(capacityChange(plan(1, 1, 5000), plan(2, 1, 5000))).toBe('INCREASE');
    expect(capacityChange(plan(1, 1, 5000), plan(2, 0, 9000))).toBe('DECREASE');
    expect(capacityChange(plan(1, 1, 5000), plan(1, 1, 5000))).toBe('NONE');
    expect(capacityChange(null, plan(1, 0, 1))).toBe('INCREASE');
  });

  it('T-TRP-32 (unit): the state machine table of §3.1, incl. OP-8 and OP-9', () => {
    const allowed: Record<keyof typeof TRIP_TRANSITIONS, TripStatus[]> = {
      submit: ['DRAFT'],
      verify: ['PENDING_VERIFICATION'],
      reject: ['PENDING_VERIFICATION'],
      ticketFieldsChanged: ['PUBLISHED'],
      cancel: ['DRAFT', 'PENDING_VERIFICATION', 'PUBLISHED'],
      withdraw: ['PUBLISHED'],
      restore: ['WITHDRAWN'],
      start: ['PUBLISHED', 'WITHDRAWN'],
      expire: ['PENDING_VERIFICATION', 'PUBLISHED', 'WITHDRAWN'],
      complete: ['IN_PROGRESS'],
    };
    for (const [command, from] of Object.entries(allowed) as [
      keyof typeof allowed,
      TripStatus[],
    ][]) {
      for (const status of TRIP_STATUSES) {
        expect(canTransition(command, status), `${command} from ${status}`).toBe(
          from.includes(status),
        );
      }
    }
    expect(TRIP_TRANSITIONS.ticketFieldsChanged.to).toBe('PENDING_VERIFICATION');
    expect(TRIP_TRANSITIONS.expire.to).toBe('EXPIRED');
  });

  it('T-TRP-06 (unit): bus/car departure = arrival + halt; a train keeps the schedule and fills the ends', () => {
    const [bus] = planStops('BUS', [
      {
        placeId: 'a',
        schedArrival: '2026-12-21T02:00:00Z',
        schedDeparture: '2026-12-21T09:00:00Z',
        haltMinutes: 7,
      },
    ]);
    expect(bus?.schedDeparture?.toISOString()).toBe('2026-12-21T02:07:00.000Z');
    const [origin, destination] = planStops('TRAIN', [
      { placeId: 'a', schedArrival: null, schedDeparture: '2026-12-21T00:30:00Z' },
      { placeId: 'b', schedArrival: '2026-12-21T03:55:00Z', schedDeparture: null },
    ]);
    expect(origin).toMatchObject({ haltMinutes: 0 });
    expect(origin?.schedArrival?.toISOString()).toBe('2026-12-21T00:30:00.000Z');
    expect(destination?.schedDeparture?.toISOString()).toBe('2026-12-21T03:55:00.000Z');
  });

  it('T-TRP-04 (unit): unknown, duplicate and non-increasing stops are field errors with paths', () => {
    const stops = planStops('BUS', [
      { placeId: 'a', schedArrival: '2026-12-21T02:00:00Z' },
      { placeId: 'x', schedArrival: '2026-12-21T03:00:00Z' },
      { placeId: 'a', schedArrival: '2026-12-21T01:00:00Z' },
    ]);
    expect(stopListErrors(stops, new Set(['a', 'b']))).toEqual([
      { path: 'stops[1].placeId', code: 'unknown_place' },
      { path: 'stops[2].placeId', code: 'duplicate' },
      { path: 'stops[2].schedArrival', code: 'not_increasing' },
    ]);
  });

  it('T-TRP-10 (unit): class not allowed, above the mode cap, below reserved', () => {
    expect(
      capacityErrors({ slots: { S: 1, M: 0, L: 1 }, weightCapG: 16_000 }, ['S', 'M'], 15_000, null),
    ).toEqual([
      { path: 'capacity.L', code: 'class_not_allowed' },
      { path: 'capacity.weightCapG', code: 'above_mode_cap' },
    ]);
    expect(
      capacityErrors({ slots: { S: 1, M: 0, L: 0 }, weightCapG: 100 }, ['S', 'M'], 15_000, {
        slots: { S: 2, M: 0, L: 0 },
        weightUsedG: 200,
      }),
    ).toEqual([
      { path: 'capacity.S', code: 'below_reserved' },
      { path: 'capacity.weightCapG', code: 'below_reserved' },
    ]);
  });

  it('completeness (§4.2, OP-21): every failing path at once', () => {
    const trip: TripFactsForPublish = {
      mode: 'TRAIN',
      trainNumber: null,
      travelDate: null,
      coach: 'GEN',
      seat: null,
      seatPosition: null,
      pnrSet: false,
      vehicleVerified: false,
      stops: [
        { placeId: 'a', cityId: 'c1', schedArrival: null, schedDeparture: null, haltMinutes: null },
      ],
      capacity: { slots: { S: 0, M: 0, L: 0 }, weightCapG: 0 },
    };
    const limits = {
      allowedClasses: ['S', 'M'] as const,
      modeWeightCapG: 15_000,
      shortHaltMinutes: 5,
    };
    expect(completenessErrors(trip, limits)).toEqual([
      { path: 'stops', code: 'too_few' },
      { path: 'stops[0].schedArrival', code: 'required' },
      { path: 'stops[0].schedDeparture', code: 'required' },
      { path: 'capacity', code: 'no_slots' },
      { path: 'capacity.weightCapG', code: 'required' },
      { path: 'trainNumber', code: 'required' },
      { path: 'travelDate', code: 'required' },
      { path: 'pnr', code: 'required' },
      { path: 'seatPosition', code: 'required' },
    ]);
    const car: TripFactsForPublish = {
      ...trip,
      mode: 'CAR',
      coach: null,
      stops: [
        {
          placeId: 'a',
          cityId: 'c1',
          schedArrival: new Date(1),
          schedDeparture: new Date(2),
          haltMinutes: 4,
        },
        {
          placeId: 'b',
          cityId: 'c1',
          schedArrival: new Date(9),
          schedDeparture: new Date(9),
          haltMinutes: 5,
        },
      ],
      capacity: { slots: { S: 1, M: 0, L: 0 }, weightCapG: 1 },
    };
    expect(completenessErrors(car, limits)).toEqual([
      { path: 'stops', code: 'same_origin_destination' },
      { path: 'stops[0].haltMinutes', code: 'below_minimum' },
      { path: 'vehicleId', code: 'vehicle_not_verified' },
    ]);
  });

  it('IST dates and cursors', () => {
    expect(istDate(new Date('2026-12-20T18:29:00Z'))).toBe('2026-12-20');
    expect(istDate(new Date('2026-12-20T18:30:00Z'))).toBe('2026-12-21');
    const id = '0193b0a0-0000-7000-8000-00000000000a';
    const at = new Date('2026-12-20T10:00:00Z');
    expect(decodeCursor(encodeCursor(at, id))).toEqual({ createdAt: at, id });
    expect(decodeCursor('not-a-cursor')).toBeNull();
  });

  it('T-TRP-20 (unit): the OCR clear match needs confidence, date, number, both ends and a name MATCH or NOT_PRESENT', () => {
    const ocr = {
      confidence: 0.95,
      date: '2026-12-21',
      number: '12345',
      origin: 'indb',
      destination: 'Bhopal Junction',
    };
    const trip = {
      mode: 'TRAIN' as const,
      travelDate: '2026-12-21',
      trainNumber: '12345',
      origin: { code: 'INDB', name: 'Indore Junction' },
      destination: { code: 'BPL', name: 'Bhopal Junction' },
    };
    expect(isClearMatch(ocr, trip, 'MATCH', 0.9)).toBe(true);
    expect(isClearMatch(ocr, trip, 'NOT_PRESENT', 0.9)).toBe(true);
    expect(isClearMatch(ocr, trip, 'MISMATCH', 0.9)).toBe(false);
    expect(isClearMatch(ocr, trip, 'NO_KYC_NAME', 0.9)).toBe(false);
    expect(isClearMatch({ ...ocr, confidence: 0.89 }, trip, 'MATCH', 0.9)).toBe(false);
    expect(isClearMatch({ ...ocr, date: '2026-12-22' }, trip, 'MATCH', 0.9)).toBe(false);
    expect(isClearMatch({ ...ocr, number: '54321' }, trip, 'MATCH', 0.9)).toBe(false);
    expect(isClearMatch({ ...ocr, number: '54321' }, { ...trip, mode: 'BUS' }, 'MATCH', 0.9)).toBe(
      true,
    );
  });
});

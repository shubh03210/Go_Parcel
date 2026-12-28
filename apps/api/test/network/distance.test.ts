// Route distance and running-status rules, pure (Plan P3-03; network spec §7.1, §7.4, §12.1; test T-NET-06 and the
// unit part of T-NET-07). The property test draws random trips from a seeded generator, so a failure replays.
import { describe, expect, it } from 'vitest';
import {
  bookingDistance,
  cumulate,
  fallbackSegments,
  type Segment,
  type SegmentKind,
  trainSegments,
  withSegmentOverride,
} from '../../src/modules/network/routes/domain/distance.js';
import type { TrainSchedule } from '../../src/modules/network/routes/domain/ports.js';
import {
  delayToReport,
  runningStatusEffect,
} from '../../src/modules/network/routes/domain/running-status.js';

/** Deterministic pseudo-random numbers (mulberry32). */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS: readonly SegmentKind[] = ['SCHEDULE', 'ROUTING', 'OVERRIDE', 'FALLBACK'];

/** A random trip: 1 … 12 consecutive segments with gaps in the seq numbers (stops may have been removed). */
function randomSegments(next: () => number): Segment[] {
  const count = 1 + Math.floor(next() * 12);
  let seq = Math.floor(next() * 3);
  return Array.from({ length: count }, () => {
    const fromSeq = seq;
    seq += 1 + Math.floor(next() * 2);
    return {
      fromSeq,
      toSeq: seq,
      distanceM: Math.floor(next() * 400_000),
      kind: KINDS[Math.floor(next() * KINDS.length)] ?? 'ROUTING',
    };
  });
}

const schedule = (stops: [string, number][]): TrainSchedule => ({
  kind: 'SCHEDULE',
  trainNumber: '12345',
  date: '2026-12-21',
  stops: stops.map(([stationCode, km], i) => ({
    stationCode,
    arrival: i === 0 ? null : '2026-12-21T07:00',
    departure: i === stops.length - 1 ? null : '2026-12-21T07:05',
    haltMinutes: 5,
    dayOffset: 0,
    cumulativeDistanceM: km * 1000,
  })),
});

describe('route distance rules (P3-03)', () => {
  it('T-NET-06: cumulative distances start at 0, never decrease, and booking distances are ≥ 0 and additive', () => {
    const next = rng(20261214);
    for (let run = 0; run < 500; run++) {
      const segments = randomSegments(next);
      const stops = cumulate(segments);
      expect(stops).toHaveLength(segments.length + 1);
      expect(stops[0]?.cumDistanceM).toBe(0);
      for (let i = 1; i < stops.length; i++) {
        expect(stops[i]?.cumDistanceM).toBeGreaterThanOrEqual(stops[i - 1]?.cumDistanceM ?? 0);
      }
      // Pickup a, intermediate b, delivery c (a < b < c): d(a, c) = d(a, b) + d(b, c), each ≥ 0.
      const pick = () => stops[Math.floor(next() * stops.length)]?.seq ?? 0;
      const [a, b, c] = [pick(), pick(), pick()].sort((x, y) => x - y);
      if (a !== undefined && b !== undefined && c !== undefined && a < b && b < c) {
        const ab = bookingDistance(stops, a, b) ?? -1;
        const bc = bookingDistance(stops, b, c) ?? -1;
        expect(ab).toBeGreaterThanOrEqual(0);
        expect(bc).toBeGreaterThanOrEqual(0);
        expect(bookingDistance(stops, a, c)).toBe(ab + bc);
      }
      // A delivery that is not after the pickup has no distance.
      expect(bookingDistance(stops, stops[0]?.seq ?? 0, stops[0]?.seq ?? 0)).toBeNull();
      // Once a segment falls back, every later stop shows CITY_PAIR_FALLBACK (§7.1 "from the first fallback on").
      const firstFallback = segments.findIndex((s) => s.kind === 'FALLBACK');
      if (firstFallback >= 0) {
        expect(stops.slice(firstFallback + 1).every((s) => s.source === 'CITY_PAIR_FALLBACK')).toBe(
          true,
        );
        expect(fallbackSegments(segments).length).toBeGreaterThan(0);
      } else {
        expect(stops.every((s) => s.source !== 'CITY_PAIR_FALLBACK')).toBe(true);
      }
    }
  });

  it('T-NET-06: an override recomputes only the stops after the overridden segment', () => {
    const next = rng(7);
    for (let run = 0; run < 300; run++) {
      const segments = randomSegments(next);
      const target = segments[Math.floor(next() * segments.length)];
      if (target === undefined) continue;
      const distanceM = Math.floor(next() * 400_000);
      const before = cumulate(segments);
      const after = cumulate(
        withSegmentOverride(segments, target.fromSeq, target.toSeq, distanceM),
      );
      const delta = distanceM - target.distanceM;
      for (const [i, stop] of after.entries()) {
        const old = before[i];
        expect(stop.seq).toBe(old?.seq);
        if (stop.seq <= target.fromSeq) expect(stop.cumDistanceM).toBe(old?.cumDistanceM);
        else expect(stop.cumDistanceM).toBe((old?.cumDistanceM ?? 0) + delta);
      }
      // The overridden segment shows ROUTING (OP-18) unless an earlier segment still falls back.
      const overridden = after.find((s) => s.seq === target.toSeq);
      const earlierFallback = segments.some((s) => s.toSeq < target.toSeq && s.kind === 'FALLBACK');
      expect(overridden?.source).toBe(earlierFallback ? 'CITY_PAIR_FALLBACK' : 'ROUTING');
    }
    expect(() => withSegmentOverride([], 0, 1, 5)).toThrow('no such segment');
  });

  it('T-NET-06: property (P3-11) — for any in-order subset of a schedule, the trip distances are the schedule distances from the first chosen stop', () => {
    const next = rng(20261228);
    for (let run = 0; run < 300; run++) {
      // A random schedule of 2 … 15 stations with non-decreasing cumulative km.
      const length = 2 + Math.floor(next() * 14);
      let km = 0;
      const s = schedule(
        Array.from({ length }, (_, i): [string, number] => {
          if (i > 0) km += Math.floor(next() * 300);
          return [`S${String(i)}`, km];
        }),
      );
      // An in-order subset of at least two stations, with seq numbers that may skip.
      const chosen = s.stops
        .map((stop, i) => ({ i, code: stop.stationCode }))
        .filter(() => next() < 0.5);
      if (chosen.length < 2) continue;
      let seq = 0;
      const refs = chosen.map((c) => ({ seq: (seq += 1 + Math.floor(next() * 2)), code: c.code }));
      const stops = cumulate(trainSegments(s, refs) ?? []);
      const base = s.stops[chosen[0]?.i ?? 0]?.cumulativeDistanceM ?? 0;
      expect(stops.map((x) => [x.seq, x.cumDistanceM, x.source])).toEqual(
        chosen.map((c, k) => [
          refs[k]?.seq,
          (s.stops[c.i]?.cumulativeDistanceM ?? 0) - base,
          'SCHEDULE',
        ]),
      );
      // Reversing two chosen stations is never on the schedule.
      const swapped = [refs[1], refs[0], ...refs.slice(2)].map((r, k) => ({
        seq: k,
        code: r?.code ?? null,
      }));
      expect(trainSegments(s, swapped)).toBeNull();
    }
  });

  it('train segments: the stops must be stopping stations of the schedule, in order (§7.1)', () => {
    const s = schedule([
      ['INDB', 0],
      ['DWX', 38],
      ['BPL', 215],
      ['STA', 718],
    ]);
    const segments = trainSegments(s, [
      { seq: 0, code: 'DWX' },
      { seq: 1, code: 'BPL' },
      { seq: 2, code: 'STA' },
    ]);
    expect(segments).toEqual([
      { fromSeq: 0, toSeq: 1, distanceM: 177_000, kind: 'SCHEDULE' },
      { fromSeq: 1, toSeq: 2, distanceM: 503_000, kind: 'SCHEDULE' },
    ]);
    expect(cumulate(segments ?? []).map((x) => [x.cumDistanceM, x.source])).toEqual([
      [0, 'SCHEDULE'],
      [177_000, 'SCHEDULE'],
      [680_000, 'SCHEDULE'],
    ]);
    // Out of order, a station the train passes without stopping, or a place without a code.
    expect(
      trainSegments(s, [
        { seq: 0, code: 'BPL' },
        { seq: 1, code: 'DWX' },
      ]),
    ).toBeNull();
    expect(
      trainSegments(s, [
        { seq: 0, code: 'INDB' },
        { seq: 1, code: 'SEH' },
      ]),
    ).toBeNull();
    expect(
      trainSegments(s, [
        { seq: 0, code: null },
        { seq: 1, code: 'BPL' },
      ]),
    ).toBeNull();
  });

  it('cumulate refuses gaps and bad distances', () => {
    expect(cumulate([])).toEqual([]);
    expect(() =>
      cumulate([
        { fromSeq: 0, toSeq: 1, distanceM: 1, kind: 'ROUTING' },
        { fromSeq: 2, toSeq: 3, distanceM: 1, kind: 'ROUTING' },
      ]),
    ).toThrow('not consecutive');
    expect(() => cumulate([{ fromSeq: 0, toSeq: 1, distanceM: -1, kind: 'ROUTING' }])).toThrow();
  });
});

describe('running status rules (P3-03, T-NET-07 unit part)', () => {
  const t = (iso: string): Date => new Date(iso);
  const stops = [
    {
      seq: 0,
      code: 'DWX',
      schedArrival: t('2026-12-21T01:10:00Z'),
      schedDeparture: t('2026-12-21T01:12:00Z'),
      estArrival: null,
      estDeparture: null,
    },
    {
      seq: 1,
      code: 'BPL',
      schedArrival: t('2026-12-21T03:55:00Z'),
      schedDeparture: t('2026-12-21T04:05:00Z'),
      estArrival: null,
      estDeparture: null,
    },
    {
      seq: 2,
      code: 'X',
      schedArrival: null,
      schedDeparture: null,
      estArrival: null,
      estDeparture: null,
    },
  ];

  it('matches stops by station code, keeps stored estimates the provider leaves null, and finds the delay ahead', () => {
    const effect = runningStatusEffect(stops, {
      kind: 'RUNNING_STATUS',
      asOf: t('2026-12-21T02:00:00Z'),
      stops: [
        {
          stationCode: 'DWX',
          estArrival: t('2026-12-21T01:20:00Z'),
          estDeparture: t('2026-12-21T01:22:00Z'),
          actualDeparted: true,
        },
        {
          stationCode: 'BPL',
          estArrival: t('2026-12-21T04:20:00Z'),
          estDeparture: null,
          actualDeparted: false,
        },
      ],
    });
    expect(effect.updates).toEqual([
      { seq: 0, estArrival: t('2026-12-21T01:20:00Z'), estDeparture: t('2026-12-21T01:22:00Z') },
      { seq: 1, estArrival: t('2026-12-21T04:20:00Z'), estDeparture: null },
    ]);
    // DWX departed (10 min late); the delay ahead is BPL's 25 minutes, from seq 1.
    expect(effect.delayMinutes).toBe(25);
    expect(effect.fromSeq).toBe(1);
  });

  it('reports a delay once it moved by the threshold since the last report', () => {
    expect(delayToReport(14, 0, 15)).toBeNull();
    expect(delayToReport(15, 0, 15)).toBe(15);
    expect(delayToReport(20, 15, 15)).toBeNull();
    expect(delayToReport(30, 15, 15)).toBe(30);
    expect(delayToReport(0, 30, 15)).toBeNull(); // back on time: nothing to report (1 … 1440)
    expect(delayToReport(5000, 0, 15)).toBe(1440);
    expect(delayToReport(null, 0, 15)).toBeNull();
  });
});

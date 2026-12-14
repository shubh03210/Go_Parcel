// Route distance rules (network spec §7.1, §7.4; PD-37; architecture §8.2). Pure functions: the application layer
// gathers the segment distances (schedule, routing cache or provider, override, city-pair fallback) and these turn
// them into each stop's cumulative distance and source.
import type { StopDistanceSource } from '@goparcel/contracts';
import type { TrainSchedule } from './ports.js';

/** Where one segment's distance came from. `OVERRIDE` is an ops override row (§7.4); `FALLBACK` the city-pair table. */
export type SegmentKind = 'SCHEDULE' | 'ROUTING' | 'OVERRIDE' | 'FALLBACK';

/** The distance between two consecutive stops (`fromSeq` → `toSeq`). */
export interface Segment {
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly distanceM: number;
  readonly kind: SegmentKind;
}

export interface StopDistance {
  readonly seq: number;
  readonly cumDistanceM: number;
  readonly source: StopDistanceSource;
}

/** A trip stop as the distance rules see it: its sequence number and, for trains, its place's station code. */
export interface StopRef {
  readonly seq: number;
  readonly code: string | null;
}

/**
 * The source a stop shows once `segments` (every segment up to it) are known: any fallback part →
 * `CITY_PAIR_FALLBACK` (§7.1: from the first fallback segment onward); else any routing or override part →
 * `ROUTING` (an override shows ROUTING, OP-18); else `SCHEDULE`.
 */
function sourceOf(segments: readonly Segment[]): StopDistanceSource {
  if (segments.some((s) => s.kind === 'FALLBACK')) return 'CITY_PAIR_FALLBACK';
  if (segments.some((s) => s.kind === 'ROUTING' || s.kind === 'OVERRIDE')) return 'ROUTING';
  return 'SCHEDULE';
}

/**
 * Cumulative distance of every stop from the consecutive segments, in order (§7.1): the origin is 0; stop `i` is the
 * sum of the first `i` segments. The origin's source is its first segment's (its distance is 0 either way).
 */
export function cumulate(segments: readonly Segment[]): StopDistance[] {
  const first = segments[0];
  if (first === undefined) return [];
  segments.forEach((s, i) => {
    const previous = segments[i - 1];
    if (previous !== undefined && previous.toSeq !== s.fromSeq) {
      throw new Error('segments are not consecutive');
    }
    if (!Number.isInteger(s.distanceM) || s.distanceM < 0) throw new Error('bad segment distance');
  });
  const stops: StopDistance[] = [
    { seq: first.fromSeq, cumDistanceM: 0, source: sourceOf([first]) },
  ];
  let total = 0;
  segments.forEach((s, i) => {
    total += s.distanceM;
    stops.push({ seq: s.toSeq, cumDistanceM: total, source: sourceOf(segments.slice(0, i + 1)) });
  });
  return stops;
}

/**
 * Train segments from the schedule (§7.1): the trip's stops must be a subsequence, in order, of the schedule's
 * stopping stations (by station code); each segment is the difference of the schedule's cumulative distances.
 * Returns null when they are not ("not_on_schedule").
 */
export function trainSegments(
  schedule: TrainSchedule,
  stops: readonly StopRef[],
): Segment[] | null {
  const indexOf = new Map<string, number>();
  schedule.stops.forEach((s, i) => {
    if (!indexOf.has(s.stationCode)) indexOf.set(s.stationCode, i);
  });
  const positions: number[] = [];
  for (const stop of stops) {
    const index = stop.code === null ? undefined : indexOf.get(stop.code);
    const previous = positions.at(-1);
    if (index === undefined || (previous !== undefined && index <= previous)) return null;
    positions.push(index);
  }
  const segments: Segment[] = [];
  for (let i = 1; i < stops.length; i++) {
    const from = schedule.stops[positions[i - 1] ?? -1];
    const to = schedule.stops[positions[i] ?? -1];
    const fromStop = stops[i - 1];
    const toStop = stops[i];
    if (!from || !to || !fromStop || !toStop) return null;
    const distanceM = to.cumulativeDistanceM - from.cumulativeDistanceM;
    if (!Number.isInteger(distanceM) || distanceM < 0) return null;
    segments.push({ fromSeq: fromStop.seq, toSeq: toStop.seq, distanceM, kind: 'SCHEDULE' });
  }
  return segments;
}

/** The segments that fell back to the city-pair table (event payload, §7.3). */
export const fallbackSegments = (
  segments: readonly Segment[],
): { fromSeq: number; toSeq: number }[] =>
  segments.filter((s) => s.kind === 'FALLBACK').map(({ fromSeq, toSeq }) => ({ fromSeq, toSeq }));

/**
 * The distance a booking pays for (arch §8.2): `cum_distance_m[delivery] − cum_distance_m[pickup]`; null when either
 * stop is unknown or the delivery is not after the pickup.
 */
export function bookingDistance(
  stops: readonly StopDistance[],
  pickupSeq: number,
  deliverySeq: number,
): number | null {
  const pickup = stops.find((s) => s.seq === pickupSeq);
  const delivery = stops.find((s) => s.seq === deliverySeq);
  if (pickup === undefined || delivery === undefined || deliverySeq <= pickupSeq) return null;
  return delivery.cumDistanceM - pickup.cumDistanceM;
}

/**
 * An ops override of one segment (§7.4, used by `routes.overrideSegment`, P3-10a): that segment gets the staff
 * distance (kind OVERRIDE); recomputing changes the cumulative distance only of the stops after it.
 */
export function withSegmentOverride(
  segments: readonly Segment[],
  fromSeq: number,
  toSeq: number,
  distanceM: number,
): Segment[] {
  if (!segments.some((s) => s.fromSeq === fromSeq && s.toSeq === toSeq)) {
    throw new Error('no such segment');
  }
  return segments.map((s) =>
    s.fromSeq === fromSeq && s.toSeq === toSeq ? { ...s, distanceM, kind: 'OVERRIDE' } : s,
  );
}

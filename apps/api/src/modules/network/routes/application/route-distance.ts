// Route distance (network spec §7.1–§7.3; PD-37; architecture §8.2), in two steps around the publish (or edit)
// transaction (§4.3 steps 2 and 3.9):
// - `resolve(tripId)` runs BEFORE the transaction: provider calls, the segment cache (its writes commit on their own,
//   so a rolled-back publish keeps them, §7.2) and the city-pair fallback. It returns an outcome and changes no trip.
// - `apply(tripId, outcome)` runs INSIDE the caller's transaction, with the trip locked FOR UPDATE (rank 6): it writes
//   every stop's distance and source, raises `distance_review` and emits `network.trip.distance_fallback` once, or
//   refuses with `ROUTE_NOT_SUPPORTED` / `VALIDATION_FAILED` (`not_on_schedule`).
import { SAME_CITY_FALLBACK_FACTOR, type TravelMode } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db, NoTransactionError } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import {
  cumulate,
  fallbackSegments,
  type Segment,
  type StopDistance,
  trainSegments,
} from '../domain/distance.js';
import {
  cityPairDistance,
  placeDistance,
  placesForStops,
  raiseDistanceReview,
  type SegmentRow,
  segmentsFrom,
  setStopDistance,
  type StopPlaceRow,
  stopPlaces,
  tripForDistance,
  type TripForDistanceRow,
  upsertRoutedSegment,
} from '../infrastructure/routes.sql.js';
import { NetworkProviders } from './providers.js';

/** The stop list an outcome was computed for (`<seq>:<placeId>`), re-checked under the lock. */
type StopList = readonly string[];

export type DistanceOutcome =
  /** Every segment has a distance; `segments` says where each came from. */
  | {
      readonly kind: 'RESOLVED';
      readonly stopList: StopList;
      readonly segments: readonly Segment[];
      readonly stops: readonly StopDistance[];
    }
  /** At least one segment has neither a provider distance nor a city-pair distance (§7.1 "none"). */
  | {
      readonly kind: 'NOT_SUPPORTED';
      readonly stopList: StopList;
      readonly segments: readonly { fromSeq: number; toSeq: number }[];
    }
  /** Train: the stops are not, in order, stopping stations of the schedule (§7.1). */
  | { readonly kind: 'NOT_ON_SCHEDULE'; readonly stopList: StopList }
  /** Fewer than two stops, or a train trip without its number or date: publish completeness refuses it first. */
  | { readonly kind: 'INCOMPLETE'; readonly stopList: StopList };

export interface AppliedDistance {
  /** The trip's `distance_review` after the write. */
  readonly distanceReview: boolean;
  readonly fallbackSegments: readonly { fromSeq: number; toSeq: number }[];
}

const pairKey = (from: string, to: string): string => `${from}>${to}`;

@Injectable()
export class RouteDistance {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly metrics: Metrics,
    private readonly outbox: Outbox,
    private readonly providers: NetworkProviders,
  ) {}

  /** Before the business transaction (§7.1). Throws NOT_FOUND for an unknown trip. */
  async resolve(tripId: string): Promise<DistanceOutcome> {
    const [trip] = await this.db.query(tripForDistance, tripId);
    if (trip === undefined) throw new DomainError('NOT_FOUND');
    return this.resolveStops(trip, await this.db.query(stopPlaces, tripId));
  }

  /**
   * The same computation for a stop list that is not stored yet (an edit of a submitted trip, §4.4): the stops get
   * `seq` 0, 1, 2 … in the given order, as the edit writes them. Unknown places → `INCOMPLETE` (the edit refuses
   * them first).
   */
  async resolveFor(input: {
    readonly mode: TravelMode;
    readonly trainNumber: string | null;
    readonly travelDate: string | null;
    readonly placeIds: readonly string[];
  }): Promise<DistanceOutcome> {
    const found = new Map(
      (await this.db.query(placesForStops, [...input.placeIds])).map((p) => [p.place_id, p]),
    );
    const stops: StopPlaceRow[] = [];
    for (const [seq, placeId] of input.placeIds.entries()) {
      const place = found.get(placeId);
      if (place === undefined) {
        return {
          kind: 'INCOMPLETE',
          stopList: input.placeIds.map((id, i) => `${String(i)}:${id}`),
        };
      }
      stops.push({ ...place, seq });
    }
    return this.resolveStops(
      { mode: input.mode, train_number: input.trainNumber, travel_date: input.travelDate },
      stops,
    );
  }

  private async resolveStops(
    trip: Pick<TripForDistanceRow, 'mode' | 'train_number' | 'travel_date'>,
    stops: readonly StopPlaceRow[],
  ): Promise<DistanceOutcome> {
    const stopList = stops.map((s) => `${String(s.seq)}:${s.place_id}`);
    if (stops.length < 2) return { kind: 'INCOMPLETE', stopList };

    let segments: (Segment | { fromSeq: number; toSeq: number; kind: 'FALLBACK_NEEDED' })[];
    if (trip.mode === 'TRAIN') {
      if (trip.train_number === null || trip.travel_date === null) {
        return { kind: 'INCOMPLETE', stopList };
      }
      const schedule = await this.providers.getSchedule(trip.train_number, trip.travel_date);
      if (schedule.kind === 'SCHEDULE') {
        const fromSchedule = trainSegments(schedule, stops);
        if (fromSchedule === null) return { kind: 'NOT_ON_SCHEDULE', stopList };
        // An ops override takes precedence over the schedule for its pair, also for trains (§7.1, §7.4).
        const overrides = await this.cachedSegments(stops, 'TRAIN');
        segments = fromSchedule.map((s, i) => {
          const row = overrides.get(
            pairKey(stops[i]?.place_id ?? '', stops[i + 1]?.place_id ?? ''),
          );
          return row?.source === 'OPS_OVERRIDE'
            ? { ...s, distanceM: row.distance_m, kind: 'OVERRIDE' as const }
            : s;
        });
      } else {
        // Provider unavailable or train not found: every consecutive pair falls back (§7.1).
        segments = this.pairs(stops).map(([from, to]) => ({
          fromSeq: from.seq,
          toSeq: to.seq,
          kind: 'FALLBACK_NEEDED' as const,
        }));
      }
    } else {
      segments = await this.roadSegments(stops, trip.mode);
    }

    const resolved: Segment[] = [];
    const unsupported: { fromSeq: number; toSeq: number }[] = [];
    for (const [i, segment] of segments.entries()) {
      if (segment.kind !== 'FALLBACK_NEEDED') {
        resolved.push(segment);
        continue;
      }
      const from = stops[i];
      const to = stops[i + 1];
      const distanceM = from && to ? await this.fallbackDistance(from, to) : null;
      if (distanceM === null) unsupported.push({ fromSeq: segment.fromSeq, toSeq: segment.toSeq });
      else
        resolved.push({
          fromSeq: segment.fromSeq,
          toSeq: segment.toSeq,
          distanceM,
          kind: 'FALLBACK',
        });
    }
    if (unsupported.length > 0) return { kind: 'NOT_SUPPORTED', stopList, segments: unsupported };
    if (resolved.some((s) => s.kind === 'FALLBACK')) {
      this.metrics.emit('network.distance.fallback_total', 1, 'Count', { mode: trip.mode });
    }
    return { kind: 'RESOLVED', stopList, segments: resolved, stops: cumulate(resolved) };
  }

  /**
   * Inside the caller's transaction, with the trip locked FOR UPDATE (§4.3 step 3.9). The stop list must still be
   * the one the outcome was computed for, else `STATE_CONFLICT` (the stops changed meanwhile; publish again).
   */
  async apply(tripId: string, outcome: DistanceOutcome): Promise<AppliedDistance> {
    if (!this.db.inTransaction()) throw new NoTransactionError('routeDistance.apply');
    const [trip] = await this.db.query(tripForDistance, tripId);
    if (trip === undefined) throw new DomainError('NOT_FOUND');
    const current = (await this.db.query(stopPlaces, tripId)).map(
      (s) => `${String(s.seq)}:${s.place_id}`,
    );
    if (current.join(',') !== outcome.stopList.join(',')) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: trip.status });
    }
    switch (outcome.kind) {
      case 'INCOMPLETE':
        throw new DomainError('VALIDATION_FAILED', {
          errors: [{ path: 'stops', code: 'incomplete' }],
        });
      case 'NOT_ON_SCHEDULE':
        throw new DomainError('VALIDATION_FAILED', {
          errors: [{ path: 'stops', code: 'not_on_schedule' }],
        });
      case 'NOT_SUPPORTED':
        throw new DomainError('ROUTE_NOT_SUPPORTED');
      case 'RESOLVED':
        break;
    }
    const now = this.clock.now();
    for (const stop of outcome.stops) {
      await this.db.execute(setStopDistance, tripId, stop.seq, stop.cumDistanceM, stop.source, now);
    }
    const fallback = fallbackSegments(outcome.segments);
    let distanceReview = trip.distance_review;
    if (fallback.length > 0) {
      distanceReview = true;
      // The flag is cleared only by an ops decision (§7.4), so the event fires when it is first raised (§7.3).
      const raised = await this.db.query(raiseDistanceReview, tripId, now);
      if (raised.length > 0) {
        await this.outbox.emit({
          name: 'network.trip.distance_fallback',
          aggregateType: 'rte_trip',
          aggregateId: tripId,
          payload: { tripId, fallbackSegments: fallback },
        });
      }
    }
    return { distanceReview, fallbackSegments: fallback };
  }

  private pairs(stops: readonly StopPlaceRow[]): [StopPlaceRow, StopPlaceRow][] {
    return stops.slice(1).map((to, i) => [stops[i] as StopPlaceRow, to]);
  }

  private async cachedSegments(
    stops: readonly StopPlaceRow[],
    mode: TravelMode,
  ): Promise<Map<string, SegmentRow>> {
    const rows = await this.db.query(
      segmentsFrom,
      stops.map((s) => s.place_id),
      mode,
    );
    return new Map(rows.map((r) => [pairKey(r.from_place_id, r.to_place_id), r]));
  }

  /**
   * Bus and car (§7.1): the segment cache first (an override or an earlier routing result); on a miss the routing
   * provider, whose result is cached at once in its own transaction. Once the provider is unavailable it is not asked
   * again for this trip (one timeout at most); unavailable or no route → that pair falls back.
   */
  private async roadSegments(
    stops: readonly StopPlaceRow[],
    mode: 'BUS' | 'CAR',
  ): Promise<(Segment | { fromSeq: number; toSeq: number; kind: 'FALLBACK_NEEDED' })[]> {
    const cached = await this.cachedSegments(stops, mode);
    let providerDown = false;
    const segments: (Segment | { fromSeq: number; toSeq: number; kind: 'FALLBACK_NEEDED' })[] = [];
    for (const [from, to] of this.pairs(stops)) {
      const row = cached.get(pairKey(from.place_id, to.place_id));
      if (row !== undefined) {
        segments.push({
          fromSeq: from.seq,
          toSeq: to.seq,
          distanceM: row.distance_m,
          kind: row.source === 'OPS_OVERRIDE' ? 'OVERRIDE' : 'ROUTING',
        });
        continue;
      }
      const result = providerDown
        ? null
        : await this.providers.distance(
            { lat: from.lat, lon: from.lon },
            { lat: to.lat, lon: to.lon },
            mode,
          );
      if (result?.kind === 'DISTANCE') {
        const distanceM = Math.round(result.distanceM);
        await this.db.tx(() =>
          this.db.execute(
            upsertRoutedSegment,
            from.place_id,
            to.place_id,
            mode,
            distanceM,
            this.clock.now(),
          ),
        );
        segments.push({ fromSeq: from.seq, toSeq: to.seq, distanceM, kind: 'ROUTING' });
        continue;
      }
      if (result?.kind === 'UNAVAILABLE') providerDown = true;
      segments.push({ fromSeq: from.seq, toSeq: to.seq, kind: 'FALLBACK_NEEDED' });
    }
    return segments;
  }

  /**
   * City-pair fallback (§7.1): the ops-maintained distance of the two stops' cities; two stops in one city use the
   * geodesic distance × SAME_CITY_FALLBACK_FACTOR (OP-17). Null when the pair has no row ("not supported").
   */
  private async fallbackDistance(from: StopPlaceRow, to: StopPlaceRow): Promise<number | null> {
    if (from.city_id === to.city_id) {
      const [row] = await this.db.query(placeDistance, from.place_id, to.place_id);
      return row === undefined ? null : Math.round(row.distance_m * SAME_CITY_FALLBACK_FACTOR);
    }
    const [row] = await this.db.query(cityPairDistance, from.city_id, to.city_id);
    return row?.distance_m ?? null;
  }
}

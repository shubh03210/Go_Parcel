// Ops route-distance decisions and the queue facts (network spec §7.4, §14; backoffice spec §6, OP-7; P3-10a). Called
// by backoffice's `/admin/routes` queue after its `ROUTE_DISTANCE_DECIDE` role check, which also writes the audit row.
// Commands run on the caller's transaction (`db.tx` joins) and lock the trip FOR UPDATE (rank 6), after the caller's
// review item (rank 0). Existing quotes and bookings keep their distances (PRICE-003).
import type { Actor, StopDistanceSource, TravelMode, TripStatus } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import {
  type CachedSegment,
  cumulate,
  fallbackSegments,
  placePairKey,
  type Segment,
  storedSegments,
  withSegmentOverride,
} from '../domain/distance.js';
import {
  clearDistanceReview,
  type ReviewStopRow,
  reviewStops,
  type ReviewTripRow,
  reviewTrips,
  segmentsFrom,
  setStopDistance,
  upsertOverrideSegment,
} from '../infrastructure/routes.sql.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** §7.4: no decision on a trip that ended. */
const ENDED: readonly TripStatus[] = ['CANCELLED', 'COMPLETED', 'EXPIRED'];

export interface ReviewSegment {
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly fromPlaceId: string;
  readonly toPlaceId: string;
  /** The distance in use for the segment (the city-pair distance for a fallback segment), metres. */
  readonly distanceM: number;
}

/** The facts of one trip for the route-distance queue (`routes.listReview`, §14). */
export interface RouteReviewFacts {
  readonly tripId: string;
  readonly mode: TravelMode;
  readonly tripStatus: TripStatus;
  readonly distanceReview: boolean;
  readonly originCityId: string | null;
  readonly destinationCityId: string | null;
  readonly stopCount: number;
  readonly firstDepartureAt: Date | null;
  /** The segments still on the city-pair fallback. */
  readonly fallbackSegments: readonly ReviewSegment[];
  readonly stops: readonly {
    readonly seq: number;
    readonly placeId: string;
    readonly cityId: string;
    readonly cumDistanceM: number | null;
    readonly distanceSource: StopDistanceSource | null;
  }[];
}

export interface OverrideOutcome {
  readonly distanceReviewBefore: boolean;
  readonly distanceReviewAfter: boolean;
  readonly before: { readonly distanceM: number; readonly kind: Segment['kind'] };
  readonly remainingFallbackSegments: readonly { fromSeq: number; toSeq: number }[];
}

@Injectable()
export class RouteReview {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** `routes.listReview(tripIds)` (§14): facts per known trip, in the order asked; unknown ids are left out. */
  async listReview(tripIds: readonly string[]): Promise<RouteReviewFacts[]> {
    const ids = [...new Set(tripIds.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))];
    if (ids.length === 0) return [];
    const trips = new Map((await this.db.query(reviewTrips, ids)).map((t) => [t.id, t]));
    const stopsByTrip = new Map<string, ReviewStopRow[]>();
    for (const stop of await this.db.query(reviewStops, ids)) {
      const list = stopsByTrip.get(stop.trip_id) ?? [];
      list.push(stop);
      stopsByTrip.set(stop.trip_id, list);
    }
    const facts: RouteReviewFacts[] = [];
    for (const id of ids) {
      const trip = trips.get(id);
      if (trip === undefined) continue;
      const stops = stopsByTrip.get(id) ?? [];
      const segments = await this.segmentsOf(trip, stops);
      facts.push(this.factsOf(trip, stops, segments));
    }
    return facts;
  }

  /** `routes.acceptFallback(tripId, staff)` (§7.4): `distance_review = false`; distances unchanged. */
  async acceptFallback(
    tripId: string,
    staff: Actor,
  ): Promise<{ distanceReviewBefore: boolean; distanceReviewAfter: false }> {
    if (staff.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    return this.db.tx(async () => {
      const trip = await this.lockTrip(tripId);
      await this.db.query(clearDistanceReview, trip.id, this.clock.now());
      return { distanceReviewBefore: trip.distance_review, distanceReviewAfter: false };
    });
  }

  /**
   * `routes.overrideSegment(tripId, fromSeq, toSeq, distanceM, reason, staff)` (§7.4): upserts the OPS_OVERRIDE
   * segment row (with the reason; it also serves future trips), recomputes this trip's stops from the segment on
   * (earlier stops keep their distances; a stop whose segments are all non-fallback shows `ROUTING`, OP-18) and clears
   * `distance_review` when no fallback segment is left. `VALIDATION_FAILED` (`toSeq`) for a pair that is not a
   * segment of the trip; `STATE_CONFLICT` for an ended trip or one without distances.
   */
  async overrideSegment(
    tripId: string,
    fromSeq: number,
    toSeq: number,
    distanceM: number,
    reason: string,
    staff: Actor,
  ): Promise<OverrideOutcome> {
    if (staff.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    return this.db.tx(async () => {
      const trip = await this.lockTrip(tripId);
      const stops = await this.db.query(reviewStops, [trip.id]);
      const segments = await this.segmentsOf(trip, stops);
      if (segments === null)
        throw new DomainError('STATE_CONFLICT', { currentStatus: trip.status });
      const segment = segments.find((s) => s.fromSeq === fromSeq && s.toSeq === toSeq);
      if (segment === undefined) {
        throw new DomainError('VALIDATION_FAILED', {
          errors: [{ path: 'toSeq', code: 'not_a_segment' }],
        });
      }
      const from = stops.find((s) => s.seq === fromSeq);
      const to = stops.find((s) => s.seq === toSeq);
      if (from === undefined || to === undefined) throw new Error('segment without stops');
      const now = this.clock.now();
      await this.db.execute(
        upsertOverrideSegment,
        from.place_id,
        to.place_id,
        trip.mode,
        distanceM,
        now,
        reason,
      );
      const next = withSegmentOverride(segments, fromSeq, toSeq, distanceM);
      const recomputed = cumulate(next);
      for (const stop of recomputed) {
        const stored = stops.find((s) => s.seq === stop.seq);
        if (
          stored?.cum_distance_m === stop.cumDistanceM &&
          stored.distance_source === stop.source
        ) {
          continue;
        }
        await this.db.execute(
          setStopDistance,
          trip.id,
          stop.seq,
          stop.cumDistanceM,
          stop.source,
          now,
        );
      }
      const remaining = fallbackSegments(next);
      let after = trip.distance_review;
      if (remaining.length === 0) {
        await this.db.query(clearDistanceReview, trip.id, now);
        after = false;
      }
      return {
        distanceReviewBefore: trip.distance_review,
        distanceReviewAfter: after,
        before: { distanceM: segment.distanceM, kind: segment.kind },
        remainingFallbackSegments: remaining,
      };
    });
  }

  private async lockTrip(tripId: string): Promise<ReviewTripRow> {
    if (!UUID.test(tripId)) throw new DomainError('NOT_FOUND');
    await this.db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
    const [trip] = await this.db.query(reviewTrips, [tripId]);
    if (trip === undefined) throw new DomainError('NOT_FOUND');
    if (ENDED.includes(trip.status)) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: trip.status });
    }
    return trip;
  }

  private async segmentsOf(
    trip: ReviewTripRow,
    stops: readonly ReviewStopRow[],
  ): Promise<Segment[] | null> {
    const rows = await this.db.query(
      segmentsFrom,
      stops.map((s) => s.place_id),
      trip.mode,
    );
    const cached = new Map<string, CachedSegment>(
      rows.map((r) => [
        placePairKey(r.from_place_id, r.to_place_id),
        { distanceM: r.distance_m, source: r.source },
      ]),
    );
    return storedSegments(
      stops.map((s) => ({
        seq: s.seq,
        placeId: s.place_id,
        cumDistanceM: s.cum_distance_m,
        source: s.distance_source,
      })),
      cached,
      trip.mode,
    );
  }

  private factsOf(
    trip: ReviewTripRow,
    stops: readonly ReviewStopRow[],
    segments: readonly Segment[] | null,
  ): RouteReviewFacts {
    const place = (seq: number): string => stops.find((s) => s.seq === seq)?.place_id ?? '';
    return {
      tripId: trip.id,
      mode: trip.mode,
      tripStatus: trip.status,
      distanceReview: trip.distance_review,
      originCityId: stops[0]?.city_id ?? null,
      destinationCityId: stops.at(-1)?.city_id ?? null,
      stopCount: stops.length,
      firstDepartureAt: trip.first_departure_at,
      fallbackSegments: (segments ?? [])
        .filter((s) => s.kind === 'FALLBACK')
        .map((s) => ({
          fromSeq: s.fromSeq,
          toSeq: s.toSeq,
          fromPlaceId: place(s.fromSeq),
          toPlaceId: place(s.toSeq),
          distanceM: s.distanceM,
        })),
      stops: stops.map((s) => ({
        seq: s.seq,
        placeId: s.place_id,
        cityId: s.city_id,
        cumDistanceM: s.cum_distance_m,
        distanceSource: s.distance_source,
      })),
    };
  }
}

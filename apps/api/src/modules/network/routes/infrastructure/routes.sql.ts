// Route distance, schedule prefill and train-status statements (network spec §4.1, §7, §12.1). Time is always a
// parameter from the injected clock (platform spec §3.2).
import type { StopDistanceSource, TravelMode, TripStatus } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface TripForDistanceRow {
  id: string;
  mode: TravelMode;
  status: TripStatus;
  train_number: string | null;
  travel_date: string | null;
  distance_review: boolean;
}

export const tripForDistance = defineSql<[string], TripForDistanceRow>(`
  SELECT id::text, mode, status, train_number, travel_date::text AS travel_date, distance_review
    FROM app.rte_trip WHERE id = $1::uuid`);

export interface StopPlaceRow {
  seq: number;
  place_id: string;
  code: string | null;
  city_id: string;
  lat: number;
  lon: number;
}

/** A trip's stops in order with their place's station code, city and coordinates. */
export const stopPlaces = defineSql<[string], StopPlaceRow>(`
  SELECT s.seq, s.place_id::text, p.code, p.city_id::text,
         ST_Y(p.location::geometry) AS lat, ST_X(p.location::geometry) AS lon
    FROM app.rte_trip_stop s JOIN app.rte_place p ON p.id = s.place_id
   WHERE s.trip_id = $1::uuid
   ORDER BY s.seq`);

/** Places of a stop list that is not stored yet (`RouteDistance.resolveFor`); `seq` is filled in by the caller. */
export const placesForStops = defineSql<[string[]], Omit<StopPlaceRow, 'seq'>>(`
  SELECT p.id::text AS place_id, p.code, p.city_id::text,
         ST_Y(p.location::geometry) AS lat, ST_X(p.location::geometry) AS lon
    FROM app.rte_place p
   WHERE p.id = ANY($1::uuid[])`);

export interface SegmentRow {
  from_place_id: string;
  to_place_id: string;
  distance_m: number;
  source: 'SCHEDULE' | 'ROUTING' | 'OPS_OVERRIDE';
}

/** Cached or overridden segments of one mode leaving any of the given places (§7.1). */
export const segmentsFrom = defineSql<[string[], TravelMode], SegmentRow>(`
  SELECT from_place_id::text, to_place_id::text, distance_m, source
    FROM app.rte_segment_distance
   WHERE from_place_id = ANY($1::uuid[]) AND mode = $2`);

/**
 * Caches a routing result in its own short transaction (§7.2), outside the business transaction. An ops override is
 * never replaced (§7.1).
 */
export const upsertRoutedSegment = defineSql<[string, string, TravelMode, number, Date]>(`
  INSERT INTO app.rte_segment_distance
    (from_place_id, to_place_id, mode, distance_m, source, fetched_at, override_reason)
  VALUES ($1::uuid, $2::uuid, $3, $4, 'ROUTING', $5::timestamptz, NULL)
  ON CONFLICT (from_place_id, to_place_id, mode) DO UPDATE
     SET distance_m = EXCLUDED.distance_m, source = 'ROUTING', fetched_at = EXCLUDED.fetched_at
   WHERE app.rte_segment_distance.source <> 'OPS_OVERRIDE'`);

/** The ops-maintained distance of an unordered city pair (stored once, `city_a_id < city_b_id`). */
export const cityPairDistance = defineSql<[string, string], { distance_m: number }>(`
  SELECT distance_m FROM app.rte_city_pair_distance
   WHERE city_a_id = LEAST($1::uuid, $2::uuid) AND city_b_id = GREATEST($1::uuid, $2::uuid)`);

/** Geodesic distance between two places in metres (PostGIS on the spheroid; same-city fallback, OP-17). */
export const placeDistance = defineSql<[string, string], { distance_m: number }>(`
  SELECT ST_Distance(a.location, b.location) AS distance_m
    FROM app.rte_place a, app.rte_place b
   WHERE a.id = $1::uuid AND b.id = $2::uuid`);

export const setStopDistance = defineSql<[string, number, number, StopDistanceSource, Date]>(`
  UPDATE app.rte_trip_stop
     SET cum_distance_m = $3, distance_source = $4, updated_at = $5::timestamptz, version = version + 1
   WHERE trip_id = $1::uuid AND seq = $2`);

/** Raises the fallback flag; returns a row only when it was not raised yet (§7.3: the event fires once). */
export const raiseDistanceReview = defineSql<[string, Date], { id: string }>(`
  UPDATE app.rte_trip
     SET distance_review = true, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND NOT distance_review
  RETURNING id::text`);

/** Active stations by station code (schedule prefill, §4.1; OP-16). */
export const stationsByCode = defineSql<[string[]], { id: string; code: string }>(`
  SELECT id::text, code FROM app.rte_place
   WHERE type = 'STATION' AND active AND code = ANY($1::text[])`);

export interface TrainTripRow {
  id: string;
  train_number: string;
  travel_date: string;
}

/**
 * `network.train-status` window (§12.1, OP-10, OP-19): train trips PUBLISHED, WITHDRAWN or IN_PROGRESS with
 * `first_departure_at ≤ now + TRAIN_STATUS_LEAD` ($1) and `last_arrival_at ≥ now − CFG-TRIP-OVERDUE-GRACE` ($2).
 */
export const trainTripsInWindow = defineSql<[Date, Date], TrainTripRow>(`
  SELECT id::text, train_number, travel_date::text AS travel_date
    FROM app.rte_trip
   WHERE mode = 'TRAIN' AND status IN ('PUBLISHED', 'WITHDRAWN', 'IN_PROGRESS')
     AND last_arrival_at >= $2::timestamptz AND first_departure_at <= $1::timestamptz
     AND train_number IS NOT NULL AND travel_date IS NOT NULL
   ORDER BY train_number, travel_date, id`);

/** Re-read under the trip lock (rank 6): still a train trip in a polled status. */
export const lockedTrainTrip = defineSql<[string], { status: TripStatus; mode: TravelMode }>(`
  SELECT status, mode FROM app.rte_trip WHERE id = $1::uuid`);

export interface StatusStopRow {
  seq: number;
  code: string | null;
  sched_arrival: Date | null;
  sched_departure: Date | null;
  est_arrival: Date | null;
  est_departure: Date | null;
}

export const statusStops = defineSql<[string], StatusStopRow>(`
  SELECT s.seq, p.code, s.sched_arrival, s.sched_departure, s.est_arrival, s.est_departure
    FROM app.rte_trip_stop s JOIN app.rte_place p ON p.id = s.place_id
   WHERE s.trip_id = $1::uuid
   ORDER BY s.seq`);

export const setStopEstimate = defineSql<[string, number, Date | null, Date | null, Date]>(`
  UPDATE app.rte_trip_stop
     SET est_arrival = $3::timestamptz, est_departure = $4::timestamptz, updated_at = $5::timestamptz,
         version = version + 1
   WHERE trip_id = $1::uuid AND seq = $2`);

/** The delay last reported by running status for a trip (0 when none): the §12.1 threshold baseline. */
export const lastRunningStatusDelay = defineSql<[string], { delay_minutes: number }>(`
  SELECT delay_minutes FROM app.rte_trip_delay
   WHERE trip_id = $1::uuid AND source = 'RUNNING_STATUS'
   ORDER BY created_at DESC, id DESC
   LIMIT 1`);

/** A running-status delay report (OP-6): always OUTSIDE_CONTROL, by the system (table CHECK). */
export const insertRunningStatusDelay = defineSql<[string, Date, string, number, number, string]>(`
  INSERT INTO app.rte_trip_delay
    (id, created_at, trip_id, from_seq, delay_minutes, reason, source, actor_type, actor_id)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5, 'OUTSIDE_CONTROL', 'RUNNING_STATUS', 'SYSTEM', $6::uuid)`);

// --- Ops route-distance decisions (§7.4; backoffice spec §6, P3-10a) ----------------------------------------

export interface ReviewTripRow {
  id: string;
  mode: TravelMode;
  status: TripStatus;
  distance_review: boolean;
  first_departure_at: Date | null;
}

export const reviewTrips = defineSql<[string[]], ReviewTripRow>(`
  SELECT id::text, mode, status, distance_review, first_departure_at
    FROM app.rte_trip WHERE id = ANY($1::uuid[])`);

export interface ReviewStopRow {
  trip_id: string;
  seq: number;
  place_id: string;
  city_id: string;
  cum_distance_m: number | null;
  distance_source: StopDistanceSource | null;
}

/** The stops of the given trips in order, with their city and stored distance. */
export const reviewStops = defineSql<[string[]], ReviewStopRow>(`
  SELECT s.trip_id::text, s.seq, s.place_id::text, p.city_id::text, s.cum_distance_m, s.distance_source
    FROM app.rte_trip_stop s JOIN app.rte_place p ON p.id = s.place_id
   WHERE s.trip_id = ANY($1::uuid[])
   ORDER BY s.trip_id, s.seq`);

/**
 * An ops override of one segment (§7.4): replaces any cached distance for the pair and mode; also serves future
 * trips. Written in the decision's transaction (it is the decision). $1 from, $2 to, $3 mode, $4 metres, $5 now,
 * $6 reason code.
 */
export const upsertOverrideSegment = defineSql<[string, string, TravelMode, number, Date, string]>(`
  INSERT INTO app.rte_segment_distance
    (from_place_id, to_place_id, mode, distance_m, source, fetched_at, override_reason)
  VALUES ($1::uuid, $2::uuid, $3, $4, 'OPS_OVERRIDE', $5::timestamptz, $6)
  ON CONFLICT (from_place_id, to_place_id, mode) DO UPDATE
     SET distance_m = EXCLUDED.distance_m, source = 'OPS_OVERRIDE', fetched_at = EXCLUDED.fetched_at,
         override_reason = EXCLUDED.override_reason`);

/** Clears the fallback flag (§7.4); returns a row only when it was raised. $1 trip, $2 now. */
export const clearDistanceReview = defineSql<[string, Date], { id: string }>(`
  UPDATE app.rte_trip
     SET distance_review = false, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND distance_review
  RETURNING id::text`);

export interface CityRow {
  id: string;
  name: string;
  name_hi: string | null;
  state: string;
}

/** Active cities of the master list (`GET /cities`, ROUTE-001); `$1` true = pilot cities only. */
export const activeCities = defineSql<[boolean], CityRow>(`
  SELECT id::text, name, name_hi, state
    FROM app.rte_city
   WHERE active AND (NOT $1::boolean OR is_pilot)
   ORDER BY name, state`);

export interface PlaceRow {
  id: string;
  type: string;
  name: string;
  name_hi: string | null;
  code: string | null;
  city_id: string;
  lat: number;
  lon: number;
}

/**
 * Active places of the master list (`GET /places`, ROUTE-001, ROUTE-002), optionally of one city and one type; a
 * meeting point only when it is public.
 */
export const activePlaces = defineSql<[string | null, string | null], PlaceRow>(`
  SELECT p.id::text, p.type, p.name, p.name_hi, p.code, p.city_id::text,
         ST_Y(p.location::geometry) AS lat, ST_X(p.location::geometry) AS lon
    FROM app.rte_place p
   WHERE p.active
     AND ($1::uuid IS NULL OR p.city_id = $1::uuid)
     AND ($2::text IS NULL OR p.type = $2::text)
     AND (p.type <> 'MEETING_POINT' OR p.is_public)
   ORDER BY p.name, p.id`);

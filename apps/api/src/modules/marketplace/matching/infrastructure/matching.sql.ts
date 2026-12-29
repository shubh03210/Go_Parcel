// Matching statements (marketplace spec §4.1, §4.4; arch §8.3). Each candidate query is one statement over the read
// views other modules publish (arch §6.2 rule 2: `rte_v_matchable_stop`, `trv_v_cash_eligibility`,
// `shp_v_open_shipment`, `idn_v_user_status`, `kyc_v_kyc_status`) and marketplace's own `bkg_v_traveler_exposure`.
// It applies MATCH-001 rules 1–4, 6 (mode and size class, weight cap), 7 and the cash opt-in of rule 8; free capacity
// (rule 5), the cash throttle (rule 8), the custody cap (rule 9), the price (rule 10) and the switches (rule 11) are
// applied by the use case on these rows. Times are parameters from the injected clock (platform spec §3.2).
import type { PaymentMethod, SizeClass, TravelMode } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

/** The columns of one end of a leg (a matchable stop of the trip), prefixed `a_` (pickup) or `b_` (delivery). */
const STOP_FIELDS = [
  'stop_id',
  'place_id',
  'place_name',
  'city_id',
  'sched_arrival',
  'sched_departure',
  'est_arrival',
  'est_departure',
  'halt_minutes',
  'cum_distance_m',
] as const;

const UUID_FIELDS = new Set<string>(['stop_id', 'place_id', 'city_id']);

const stop = (alias: 'a' | 'b'): string =>
  STOP_FIELDS.map(
    (f) => `${alias}.${f}${UUID_FIELDS.has(f) ? '::text' : ''} AS ${alias}_${f}`,
  ).join(', ');

export interface StopColumns {
  stop_id: string;
  place_id: string;
  place_name: string;
  city_id: string;
  sched_arrival: Date | null;
  sched_departure: Date | null;
  est_arrival: Date | null;
  est_departure: Date | null;
  halt_minutes: number | null;
  cum_distance_m: number;
}

type Prefixed<P extends string> = { [K in keyof StopColumns as `${P}_${K}`]: StopColumns[K] };

export type LegRow = Prefixed<'a'> &
  Prefixed<'b'> & {
    trip_id: string;
    traveler_id: string;
    mode: TravelMode;
    trip_published_at: Date | null;
    cash_allowed: boolean;
    /** bigint as text. */
    exposure_paise: string;
    completed_count: number;
  };

/** One end of a leg row as an object. */
export function stopOf(row: LegRow, alias: 'a' | 'b'): StopColumns {
  const r = row as unknown as Record<string, unknown>;
  return Object.fromEntries(
    STOP_FIELDS.map((f) => [f, r[`${alias}_${f}`]]),
  ) as unknown as StopColumns;
}

export type OpenParcelLegRow = LegRow & {
  shipment_id: string;
  sender_id: string;
  size_class: SizeClass;
  weight_g: number;
  category_name: string;
  description: string;
  fragile: boolean;
  origin_city_id: string;
  destination_city_id: string;
  declared_value_paise: number;
  window_start: Date;
  window_end: Date;
  payment_method: PaymentMethod;
  shipment_published_at: Date | null;
};

/** Rule 3 (arrival at B: latest estimate, else schedule) and rule 4 (departure from A: earlier of the two). */
const ARRIVAL_B = 'COALESCE(b.est_arrival, b.sched_arrival)';
const DEPARTURE_A = 'LEAST(a.sched_departure, COALESCE(a.est_departure, a.sched_departure))';

/**
 * Parcel view (§4.4): legs of PUBLISHED trips from the parcel's origin city to its destination city.
 * $1 origin city, $2 destination city, $3 sender, $4 modes allowed (rule 6 and the mode switches), $5 window start,
 * $6 window end, $7 earliest departure from A (cutoff; + pay window for online parcels, OP-16), $8 cash parcel,
 * $9 only this trip (or NULL).
 */
export const legsForShipment = defineSql<
  [string, string, string, TravelMode[], Date, Date, Date, boolean, string | null],
  LegRow
>(`
  SELECT a.trip_id::text, a.traveler_id::text, a.mode, a.published_at AS trip_published_at, ce.cash_allowed,
         COALESCE(x.exposure_paise, 0)::text AS exposure_paise, COALESCE(x.completed_count, 0) AS completed_count,
         ${stop('a')},
         ${stop('b')}
    FROM app.rte_v_matchable_stop a
    JOIN app.rte_v_matchable_stop b ON b.trip_id = a.trip_id AND b.seq > a.seq
    JOIN app.idn_v_user_status us ON us.user_id = a.traveler_id AND us.status = 'ACTIVE'
    JOIN app.kyc_v_kyc_status ks ON ks.user_id = a.traveler_id AND ks.kyc_status = 'VERIFIED'
    JOIN app.trv_v_cash_eligibility ce ON ce.trip_id = a.trip_id
    LEFT JOIN app.bkg_v_traveler_exposure x ON x.traveler_id = a.traveler_id
   WHERE a.city_id = $1::uuid AND b.city_id = $2::uuid
     AND a.traveler_id <> $3::uuid
     AND a.mode = ANY($4::text[])
     AND ${ARRIVAL_B} BETWEEN $5::timestamptz AND $6::timestamptz
     AND ${DEPARTURE_A} >= $7::timestamptz
     AND (NOT $8::boolean OR ce.cash_allowed)
     AND ($9::uuid IS NULL OR a.trip_id = $9::uuid)`);

/**
 * Traveler view (§4.4, MATCH-006): OPEN parcels whose origin city has a stop A and destination city a later stop B
 * of this PUBLISHED trip, from senders who are ACTIVE and KYC VERIFIED (so an offer can be accepted, BOOK-008).
 * $1 trip, $2 size classes the trip's mode allows (rule 6), $3 the mode's weight cap, $4 earliest departure for
 * online parcels (cutoff + pay window, OP-16), $5 earliest departure for cash parcels (cutoff), $6 only this
 * shipment (or NULL).
 */
export const legsForTrip = defineSql<
  [string, SizeClass[], number, Date, Date, string | null],
  OpenParcelLegRow
>(`
  SELECT a.trip_id::text, a.traveler_id::text, a.mode, a.published_at AS trip_published_at, ce.cash_allowed,
         COALESCE(x.exposure_paise, 0)::text AS exposure_paise, COALESCE(x.completed_count, 0) AS completed_count,
         ${stop('a')},
         ${stop('b')},
         p.shipment_id::text, p.sender_id::text, p.size_class, p.weight_g, p.category_name, p.description, p.fragile,
         p.origin_city_id::text, p.destination_city_id::text, p.declared_value_paise, p.window_start, p.window_end,
         p.payment_method, p.published_at AS shipment_published_at
    FROM app.rte_v_matchable_stop a
    JOIN app.rte_v_matchable_stop b ON b.trip_id = a.trip_id AND b.seq > a.seq
    JOIN app.shp_v_open_shipment p ON p.origin_city_id = a.city_id AND p.destination_city_id = b.city_id
    JOIN app.idn_v_user_status tu ON tu.user_id = a.traveler_id AND tu.status = 'ACTIVE'
    JOIN app.kyc_v_kyc_status tk ON tk.user_id = a.traveler_id AND tk.kyc_status = 'VERIFIED'
    JOIN app.idn_v_user_status su ON su.user_id = p.sender_id AND su.status = 'ACTIVE'
    JOIN app.kyc_v_kyc_status sk ON sk.user_id = p.sender_id AND sk.kyc_status = 'VERIFIED'
    JOIN app.trv_v_cash_eligibility ce ON ce.trip_id = a.trip_id
    LEFT JOIN app.bkg_v_traveler_exposure x ON x.traveler_id = a.traveler_id
   WHERE a.trip_id = $1::uuid
     AND p.sender_id <> a.traveler_id
     AND p.size_class = ANY($2::text[])
     AND p.weight_g <= $3
     AND ${ARRIVAL_B} BETWEEN p.window_start AND p.window_end
     AND ${DEPARTURE_A} >= CASE WHEN p.payment_method = 'ONLINE' THEN $4::timestamptz ELSE $5::timestamptz END
     AND (p.payment_method = 'ONLINE' OR ce.cash_allowed)
     AND ($6::uuid IS NULL OR p.shipment_id = $6::uuid)`);

/**
 * Accept §6.1 step 5 (arch §7.3): the trip's cash eligibility (opt-in and trip switch) and the traveler's live exposure
 * and completed deliveries, read after the caller locked the traveler profile. $1 trip.
 */
export const acceptEligibilityFacts = defineSql<
  [string],
  { cash_allowed: boolean; exposure_paise: string; completed_count: number }
>(`
  SELECT ce.cash_allowed, COALESCE(x.exposure_paise, 0)::text AS exposure_paise,
         COALESCE(x.completed_count, 0) AS completed_count
    FROM app.trv_v_cash_eligibility ce
    LEFT JOIN app.bkg_v_traveler_exposure x ON x.traveler_id = ce.traveler_id
   WHERE ce.trip_id = $1::uuid`);

export interface PendingBookingRow {
  id: string;
  shipment_id: string;
  trip_id: string;
  pickup_stop_id: string;
  delivery_stop_id: string;
  initiator: 'SENDER' | 'TRAVELER';
  status: 'REQUESTED' | 'OFFERED';
}

/** REQUESTED and OFFERED bookings of a parcel (counts "Requests used 2 of 3", "Offers (N)"; the live booking per leg). */
export const pendingBookingsOfShipment = defineSql<[string], PendingBookingRow>(`
  SELECT id::text, shipment_id::text, trip_id::text, pickup_stop_id::text, delivery_stop_id::text, initiator, status
    FROM app.bkg_booking
   WHERE shipment_id = $1::uuid AND status IN ('REQUESTED', 'OFFERED')`);

/** REQUESTED and OFFERED bookings on a trip (the live booking per leg in the traveler view). */
export const pendingBookingsOfTrip = defineSql<[string], PendingBookingRow>(`
  SELECT id::text, shipment_id::text, trip_id::text, pickup_stop_id::text, delivery_stop_id::text, initiator, status
    FROM app.bkg_booking
   WHERE trip_id = $1::uuid AND status IN ('REQUESTED', 'OFFERED')`);

// Trip, stop, capacity, ticket-proof and state-event statements (network spec §2, §3, §4, §5, §9, §11). Time is
// always a parameter from the injected clock (platform spec §3.2). Stop and proof rows are changed only while their
// trip row is locked FOR UPDATE (§2.3, OP-2).
import type {
  SizeClass,
  StopDistanceSource,
  TicketOcrStatus,
  TicketVerificationStatus,
  TravelMode,
  TripCancelReason,
  TripStatus,
} from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface TripRow {
  id: string;
  traveler_id: string;
  mode: TravelMode;
  status: TripStatus;
  train_number: string | null;
  travel_date: string | null;
  vehicle_id: string | null;
  coach_enc: Uint8Array | null;
  seat_enc: Uint8Array | null;
  seat_position_enc: Uint8Array | null;
  pnr_enc: Uint8Array | null;
  cash_enabled: boolean;
  distance_review: boolean;
  first_departure_at: Date | null;
  last_arrival_at: Date | null;
  published_at: Date | null;
  withdrawn_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: TripCancelReason | null;
  created_at: Date;
  updated_at: Date;
}

const TRIP_COLUMNS = `id::text, traveler_id::text, mode, status, train_number, travel_date::text AS travel_date,
  vehicle_id::text, coach_enc, seat_enc, seat_position_enc, pnr_enc, cash_enabled, distance_review,
  first_departure_at, last_arrival_at, published_at, withdrawn_at, cancelled_at, cancel_reason, created_at,
  updated_at`;

export const tripById = defineSql<[string], TripRow>(`
  SELECT ${TRIP_COLUMNS} FROM app.rte_trip WHERE id = $1::uuid`);

/** $1 id, $2 now, $3 traveler, $4 mode, $5 cash_enabled. */
export const insertTrip = defineSql<[string, Date, string, TravelMode, boolean]>(`
  INSERT INTO app.rte_trip (id, created_at, updated_at, traveler_id, mode, status, cash_enabled)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, 'DRAFT', $5)`);

export interface TripListRow {
  id: string;
  mode: TravelMode;
  status: TripStatus;
  origin_place_id: string | null;
  destination_place_id: string | null;
  first_departure_at: Date | null;
  last_arrival_at: Date | null;
  created_at: Date;
}

/** Own trips, newest first, after the cursor ($2 created_at, $3 id; NULL for the first page). $4 limit. */
export const listTrips = defineSql<[string, Date | null, string | null, number], TripListRow>(`
  SELECT t.id::text, t.mode, t.status,
         (SELECT s.place_id::text FROM app.rte_trip_stop s WHERE s.trip_id = t.id ORDER BY s.seq ASC LIMIT 1)
           AS origin_place_id,
         (SELECT s.place_id::text FROM app.rte_trip_stop s WHERE s.trip_id = t.id ORDER BY s.seq DESC LIMIT 1)
           AS destination_place_id,
         t.first_departure_at, t.last_arrival_at, t.created_at
    FROM app.rte_trip t
   WHERE t.traveler_id = $1::uuid
     AND ($2::timestamptz IS NULL OR (t.created_at, t.id) < ($2::timestamptz, $3::uuid))
   ORDER BY t.created_at DESC, t.id DESC
   LIMIT $4`);

// Field writes of an autosave or edit (§4.1, §4.4); one statement per column keeps the patch explicit.
export const setTrainNumber = defineSql<[string, string | null, Date]>(`
  UPDATE app.rte_trip SET train_number = $2, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);
export const setTravelDate = defineSql<[string, string | null, Date]>(`
  UPDATE app.rte_trip SET travel_date = $2::date, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);
export const setVehicle = defineSql<[string, string | null, Date]>(`
  UPDATE app.rte_trip SET vehicle_id = $2::uuid, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);
export const setCoach = defineSql<[string, Buffer | null, Date]>(`
  UPDATE app.rte_trip SET coach_enc = $2::bytea, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);
export const setSeat = defineSql<[string, Buffer | null, Date]>(`
  UPDATE app.rte_trip SET seat_enc = $2::bytea, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);
export const setSeatPosition = defineSql<[string, Buffer | null, Date]>(`
  UPDATE app.rte_trip SET seat_position_enc = $2::bytea, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);
export const setPnr = defineSql<[string, Buffer | null, Date]>(`
  UPDATE app.rte_trip SET pnr_enc = $2::bytea, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);
export const setCashEnabled = defineSql<[string, boolean, Date]>(`
  UPDATE app.rte_trip SET cash_enabled = $2, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);

/**
 * Schedule columns derived from the stops (§4.2): set at publish and when a submitted trip's stops change. An
 * overlap with another submitted trip of the traveler fails here or at the status change with SQLSTATE 23P01.
 */
export const setSchedule = defineSql<[string, string | null, Date | null, Date | null, Date]>(`
  UPDATE app.rte_trip
     SET travel_date = $2::date, first_departure_at = $3::timestamptz, last_arrival_at = $4::timestamptz,
         updated_at = $5::timestamptz, version = version + 1
   WHERE id = $1::uuid`);

/**
 * A status change (§3.1): conditional on the status read under the lock. `published_at` is set when the trip
 * reaches PUBLISHED; `withdrawn_at` when it is withdrawn and cleared when restored. $1 id, $2 from, $3 to, $4 now.
 */
export const transitionTrip = defineSql<[string, TripStatus, TripStatus, Date], { id: string }>(`
  UPDATE app.rte_trip
     SET status = $3, updated_at = $4::timestamptz, version = version + 1,
         published_at = CASE WHEN $3 = 'PUBLISHED' THEN $4::timestamptz ELSE published_at END,
         withdrawn_at = CASE WHEN $3 = 'WITHDRAWN' THEN $4::timestamptz
                             WHEN $3 = 'PUBLISHED' THEN NULL ELSE withdrawn_at END
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/** §4.6. $1 id, $2 from, $3 now, $4 reason, $5 note. */
export const cancelTrip = defineSql<
  [string, TripStatus, Date, TripCancelReason, string | null],
  { id: string }
>(`
  UPDATE app.rte_trip
     SET status = 'CANCELLED', cancelled_at = $3::timestamptz, cancel_reason = $4, cancel_note = $5,
         updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/** One `rte_state_event` row per transition (§3.1). */
export const insertTripStateEvent = defineSql<
  [string, Date, string, TripStatus | null, TripStatus, string, string, string | null, string]
>(`
  INSERT INTO app.rte_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, 'rte_trip', $3::uuid, $4, $5, $6, $7, $8::uuid, $9)`);

/** `SWITCH-TRAVELER-ONBOARDING` applies while the traveler never had a PUBLISHED trip (§4.3 step 3.8). */
export const everPublished = defineSql<[string], { found: number }>(`
  SELECT 1 AS found FROM app.rte_trip WHERE traveler_id = $1::uuid AND published_at IS NOT NULL LIMIT 1`);

export interface StopRow {
  id: string;
  seq: number;
  place_id: string;
  city_id: string;
  place_type: string;
  place_code: string | null;
  place_name: string;
  sched_arrival: Date | null;
  sched_departure: Date | null;
  est_arrival: Date | null;
  est_departure: Date | null;
  halt_minutes: number | null;
  cum_distance_m: number | null;
  distance_source: StopDistanceSource | null;
}

export const stopsOfTrip = defineSql<[string], StopRow>(`
  SELECT s.id::text, s.seq, s.place_id::text, p.city_id::text, p.type AS place_type, p.code AS place_code,
         p.name AS place_name, s.sched_arrival, s.sched_departure, s.est_arrival, s.est_departure,
         s.halt_minutes, s.cum_distance_m, s.distance_source
    FROM app.rte_trip_stop s JOIN app.rte_place p ON p.id = s.place_id
   WHERE s.trip_id = $1::uuid
   ORDER BY s.seq`);

/** Places a stop list may use: active master-list rows (§4.1; ROUTE-001). */
export const activePlaces = defineSql<[string[]], { id: string }>(`
  SELECT id::text FROM app.rte_place WHERE id = ANY($1::uuid[]) AND active`);

/**
 * Stop replacement (§4.1, OP-7), only under the trip's FOR UPDATE lock: the stops whose place left the list are
 * deleted; a place that stays keeps its row (and id, which quotes and bookings reference) and is rewritten in place.
 */
export const deleteStopsById = defineSql<[string, string[]]>(`
  DELETE FROM app.rte_trip_stop WHERE trip_id = $1::uuid AND id = ANY($2::uuid[])`);

/** Moves the kept stops out of the way of the new `(trip_id, seq)` keys before they are rewritten. */
export const parkStops = defineSql<[string]>(`
  UPDATE app.rte_trip_stop SET seq = seq + 10000 WHERE trip_id = $1::uuid`);

/** $1 id, $2 now, $3 seq, $4 arrival, $5 departure, $6 halt: a kept stop rewritten like a new one (no estimates or distance). */
export const rewriteStop = defineSql<
  [string, Date, number, Date | null, Date | null, number | null]
>(`
  UPDATE app.rte_trip_stop
     SET seq = $3, sched_arrival = $4::timestamptz, sched_departure = $5::timestamptz, halt_minutes = $6,
         est_arrival = NULL, est_departure = NULL, cum_distance_m = NULL, distance_source = NULL,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid`);

/** $1 id, $2 now, $3 trip, $4 seq, $5 place, $6 arrival, $7 departure, $8 halt. */
export const insertStop = defineSql<
  [string, Date, string, number, string, Date | null, Date | null, number | null]
>(`
  INSERT INTO app.rte_trip_stop
    (id, created_at, updated_at, trip_id, seq, place_id, sched_arrival, sched_departure, halt_minutes)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5::uuid, $6::timestamptz, $7::timestamptz, $8)`);

/** Delay (§4.7): shift the estimates of stops from `$2` by `$3` minutes from their estimate or schedule. */
export const shiftEstimates = defineSql<[string, number, number, Date]>(`
  UPDATE app.rte_trip_stop
     SET est_arrival = COALESCE(est_arrival, sched_arrival) + make_interval(mins => $3),
         est_departure = COALESCE(est_departure, sched_departure) + make_interval(mins => $3),
         updated_at = $4::timestamptz, version = version + 1
   WHERE trip_id = $1::uuid AND seq >= $2`);

/** $1 id, $2 now, $3 trip, $4 from_seq, $5 minutes, $6 reason, $7 actor_type, $8 actor_id. */
export const insertTravelerDelay = defineSql<
  [string, Date, string, number, number, string, string, string | null]
>(`
  INSERT INTO app.rte_trip_delay
    (id, created_at, trip_id, from_seq, delay_minutes, reason, source, actor_type, actor_id)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5, $6, 'TRAVELER', $7, $8::uuid)`);

export interface CapacityRow {
  size_class: SizeClass;
  slots_total: number;
  slots_used: number;
}

export const capacityOfTrip = defineSql<[string], CapacityRow>(`
  SELECT size_class, slots_total, slots_used FROM app.rte_trip_capacity WHERE trip_id = $1::uuid`);

/** `capacity.list` (§14, OP-8): every trip's capacity rows and weight in one unlocked read. */
export const capacityOfTrips = defineSql<
  [string[]],
  {
    trip_id: string;
    weight_cap_g: number;
    weight_used_g: number;
    slots: { size_class: SizeClass; slots_total: number; slots_used: number }[];
  }
>(`
  SELECT w.trip_id::text, w.weight_cap_g, w.weight_used_g,
         COALESCE((SELECT json_agg(json_build_object('size_class', c.size_class, 'slots_total', c.slots_total,
                                                     'slots_used', c.slots_used))
                     FROM app.rte_trip_capacity c WHERE c.trip_id = w.trip_id), '[]'::json) AS slots
    FROM app.rte_trip_weight w
   WHERE w.trip_id = ANY($1::uuid[])`);

export const weightOfTrip = defineSql<[string], { weight_cap_g: number; weight_used_g: number }>(`
  SELECT weight_cap_g, weight_used_g FROM app.rte_trip_weight WHERE trip_id = $1::uuid`);

export const upsertWeight = defineSql<[string, number]>(`
  INSERT INTO app.rte_trip_weight (trip_id, weight_cap_g) VALUES ($1::uuid, $2)
  ON CONFLICT (trip_id) DO UPDATE
     SET weight_cap_g = EXCLUDED.weight_cap_g, version = app.rte_trip_weight.version + 1`);

export const upsertCapacity = defineSql<[string, SizeClass, number]>(`
  INSERT INTO app.rte_trip_capacity (trip_id, size_class, slots_total) VALUES ($1::uuid, $2, $3)
  ON CONFLICT (trip_id, size_class) DO UPDATE
     SET slots_total = EXCLUDED.slots_total, version = app.rte_trip_capacity.version + 1`);

/** `capacity.reserve` (§5): the weight first, conditional on room (rank 7). */
export const reserveWeight = defineSql<[string, number], { trip_id: string }>(`
  UPDATE app.rte_trip_weight SET weight_used_g = weight_used_g + $2, version = version + 1
   WHERE trip_id = $1::uuid AND weight_used_g + $2 <= weight_cap_g
  RETURNING trip_id::text`);

export const reserveSlot = defineSql<[string, SizeClass], { trip_id: string }>(`
  UPDATE app.rte_trip_capacity SET slots_used = slots_used + 1, version = version + 1
   WHERE trip_id = $1::uuid AND size_class = $2 AND slots_used < slots_total
  RETURNING trip_id::text`);

export const releaseWeight = defineSql<[string, number], { trip_id: string }>(`
  UPDATE app.rte_trip_weight SET weight_used_g = weight_used_g - $2, version = version + 1
   WHERE trip_id = $1::uuid AND weight_used_g >= $2
  RETURNING trip_id::text`);

export const releaseSlot = defineSql<[string, SizeClass], { trip_id: string }>(`
  UPDATE app.rte_trip_capacity SET slots_used = slots_used - 1, version = version + 1
   WHERE trip_id = $1::uuid AND size_class = $2 AND slots_used > 0
  RETURNING trip_id::text`);

export interface ProofRow {
  id: string;
  trip_id: string;
  object_key: string;
  sha256: Uint8Array | null;
  ocr_status: TicketOcrStatus;
  ocr_result_enc: Uint8Array | null;
  verification_status: TicketVerificationStatus;
  reject_reason: string | null;
  created_at: Date;
}

const PROOF_COLUMNS = `id::text, trip_id::text, object_key, sha256, ocr_status, ocr_result_enc, verification_status,
  reject_reason, created_at`;

/** The current ticket proof: the newest row of the trip (§3.2: a new upload creates a new row). */
export const currentProof = defineSql<[string], ProofRow>(`
  SELECT ${PROOF_COLUMNS} FROM app.rte_ticket_proof WHERE trip_id = $1::uuid
   ORDER BY created_at DESC, id DESC LIMIT 1`);

export const proofById = defineSql<[string], ProofRow>(`
  SELECT ${PROOF_COLUMNS} FROM app.rte_ticket_proof WHERE id = $1::uuid`);

/**
 * $1 id, $2 now, $3 trip, $4 object key. Under the trip lock; `created_at` is kept strictly increasing per trip so
 * "current = newest" never ties (two uploads in one clock millisecond).
 */
export const insertProof = defineSql<[string, Date, string, string]>(`
  INSERT INTO app.rte_ticket_proof (id, created_at, updated_at, trip_id, object_key)
  SELECT $1::uuid, at, at, $3::uuid, $4
    FROM (SELECT GREATEST($2::timestamptz,
                          COALESCE(MAX(created_at) + interval '1 millisecond', $2::timestamptz)) AS at
            FROM app.rte_ticket_proof WHERE trip_id = $3::uuid) n`);

export const setProofSha = defineSql<[string, Buffer, Date], { id: string }>(`
  UPDATE app.rte_ticket_proof SET sha256 = $2::bytea, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND sha256 IS NULL AND verification_status = 'PENDING'
  RETURNING id::text`);

/** OCR outcome (§4.5 step 3). $1 id, $2 ocr_status, $3 ocr_result_enc, $4 verification_status, $5 now. */
export const setProofOcr = defineSql<
  [string, TicketOcrStatus, Buffer | null, TicketVerificationStatus, Date],
  { id: string }
>(`
  UPDATE app.rte_ticket_proof
     SET ocr_status = $2, ocr_result_enc = $3::bytea, verification_status = $4, updated_at = $5::timestamptz,
         version = version + 1
   WHERE id = $1::uuid AND ocr_status = 'NOT_STARTED' AND verification_status = 'PENDING'
  RETURNING id::text`);

/** Staff decision (§9). $1 id, $2 status, $3 reason, $4 staff, $5 now. */
export const decideProof = defineSql<
  [string, TicketVerificationStatus, string | null, string, Date],
  { id: string }
>(`
  UPDATE app.rte_ticket_proof
     SET verification_status = $2, reject_reason = $3, reviewed_by_staff_id = $4::uuid,
         reviewed_at = $5::timestamptz, updated_at = $5::timestamptz, version = version + 1
   WHERE id = $1::uuid AND verification_status = 'PENDING'
  RETURNING id::text`);

export interface PendingProofRow {
  id: string;
  trip_id: string;
  traveler_id: string;
  mode: TravelMode;
  trip_status: TripStatus;
  train_number: string | null;
  travel_date: string | null;
  ocr_status: TicketOcrStatus;
  ocr_result_enc: Buffer | null;
  created_at: Date;
}

/** Current PENDING proofs whose OCR ran (or was unavailable) on trips not expired or cancelled (OP-9). */
const PENDING_PROOF = `p.verification_status = 'PENDING' AND p.ocr_status <> 'NOT_STARTED'
     AND t.status IN ('DRAFT', 'PENDING_VERIFICATION', 'PUBLISHED')
     AND NOT EXISTS (SELECT 1 FROM app.rte_ticket_proof n WHERE n.trip_id = p.trip_id
                      AND (n.created_at, n.id) > (p.created_at, p.id))`;

/**
 * The ticket queue (§9): current PENDING proofs whose OCR ran (or was unavailable), oldest first; trips that
 * expired or were cancelled are hidden (OP-9). $2/$3 cursor, $4 limit.
 */
export const pendingProofs = defineSql<[Date | null, string | null, number], PendingProofRow>(`
  SELECT p.id::text, p.trip_id::text, t.traveler_id::text, t.mode, t.status AS trip_status, t.train_number,
         t.travel_date::text AS travel_date, p.ocr_status, p.ocr_result_enc, p.created_at
    FROM app.rte_ticket_proof p JOIN app.rte_trip t ON t.id = p.trip_id
   WHERE ${PENDING_PROOF}
     AND ($1::timestamptz IS NULL OR (p.created_at, p.id) > ($1::timestamptz, $2::uuid))
   ORDER BY p.created_at, p.id
   LIMIT $3`);

/** How many proofs the ticket queue holds (backoffice spec §7 counts). */
export const pendingProofCount = defineSql<[], { pending: number }>(`
  SELECT count(*)::int AS pending
    FROM app.rte_ticket_proof p JOIN app.rte_trip t ON t.id = p.trip_id
   WHERE ${PENDING_PROOF}`);

/** §11.2: one row per sensitive decrypt, in the decrypting transaction. */
export const insertSensitiveAccess = defineSql<
  [string, Date, string, 'SEAT_REVEAL' | 'PNR_VIEW', string, string | null, string | null, string]
>(`
  INSERT INTO app.rte_sensitive_access
    (id, created_at, trip_id, kind, viewer_actor_type, viewer_actor_id, booking_id, purpose)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5, $6::uuid, $7::uuid, $8)`);

/** §11.3: ciphertext nulled for trips that ended before `$1` (P9 retention). */
export const purgeSecrets = defineSql<[Date, Date], { id: string }>(`
  UPDATE app.rte_trip
     SET pnr_enc = NULL, coach_enc = NULL, seat_enc = NULL, seat_position_enc = NULL,
         updated_at = $2::timestamptz, version = version + 1
   WHERE status IN ('COMPLETED', 'CANCELLED', 'EXPIRED')
     AND COALESCE(cancelled_at, last_arrival_at, updated_at) < $1::timestamptz
     AND (pnr_enc IS NOT NULL OR coach_enc IS NOT NULL OR seat_enc IS NOT NULL OR seat_position_enc IS NOT NULL)
  RETURNING id::text`);

/** Sweeper reads (§5, arch §7.6): trips whose first departure has passed. */
export const dueTrips = defineSql<[Date, string[], number], { id: string }>(`
  SELECT id::text FROM app.rte_trip
   WHERE status = ANY($2::text[]) AND first_departure_at <= $1::timestamptz
   ORDER BY first_departure_at, id
   LIMIT $3`);

/** Completion sweeper read (§5; marketplace OP-7): IN_PROGRESS trips whose last arrival has passed (due index). */
/** §5 `trips.listIdsByTraveler` (marketplace OP-7, P4-07): a traveler's trips in the given statuses (index traveler_id, status). */
export const tripIdsByTraveler = defineSql<[string, TripStatus[]], { id: string }>(`
  SELECT id::text FROM app.rte_trip
   WHERE traveler_id = $1::uuid AND status = ANY($2::text[])
   ORDER BY id`);

/** The travel mode of each listed trip (custody spec §13, P6-09a: the delivery monitor rows; one query per page). */
export const tripModesOf = defineSql<[string[]], { id: string; mode: TravelMode }>(`
  SELECT id::text, mode FROM app.rte_trip WHERE id = ANY($1::uuid[])`);

export const dueCompleteTrips = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.rte_trip
   WHERE status = 'IN_PROGRESS' AND last_arrival_at <= $1::timestamptz
   ORDER BY last_arrival_at, id
   LIMIT $2`);

export interface ProfileRow {
  cash_opt_in: boolean;
  rules_accepted_at: Date | null;
}

export const travelerProfile = defineSql<[string], ProfileRow>(`
  SELECT cash_opt_in, rules_accepted_at FROM app.trv_traveler_profile WHERE user_id = $1::uuid`);

export const vehicleOfOwner = defineSql<[string, string], { id: string; status: string }>(`
  SELECT id::text, status FROM app.trv_vehicle WHERE id = $1::uuid AND owner_id = $2::uuid`);

/** The newest VERIFIED insurance of a vehicle (§4.3 step 3.7, OP-13). */
export const insuranceExpiry = defineSql<[string], { expires_on: string | null }>(`
  SELECT expires_on::text AS expires_on FROM app.trv_vehicle_document
   WHERE vehicle_id = $1::uuid AND kind = 'INSURANCE' AND status = 'VERIFIED'
   ORDER BY created_at DESC, id DESC LIMIT 1`);

export interface MatchableStopRow {
  trip_id: string;
  traveler_id: string;
  mode: TravelMode;
  stop_id: string;
  seq: number;
  place_id: string;
  place_type: string;
  city_id: string;
  sched_arrival: Date | null;
  sched_departure: Date | null;
  est_arrival: Date | null;
  est_departure: Date | null;
  halt_minutes: number | null;
  short_halt: boolean;
  cum_distance_m: number;
  distance_source: StopDistanceSource;
  cash_enabled: boolean;
  first_departure_at: Date;
  published_at: Date | null;
  place_name: string;
}

/** §2.5: `short_halt` computed here with the configured threshold ($3). NULL filters mean "any". */
export const matchableStops = defineSql<
  [string[] | null, string[] | null, number],
  MatchableStopRow
>(`
  SELECT trip_id::text, traveler_id::text, mode, stop_id::text, seq, place_id::text, place_type, city_id::text,
         sched_arrival, sched_departure, est_arrival, est_departure, halt_minutes,
         COALESCE(halt_minutes < $3, false) AS short_halt, cum_distance_m, distance_source, cash_enabled,
         first_departure_at, published_at, place_name
    FROM app.rte_v_matchable_stop
   WHERE ($1::uuid[] IS NULL OR city_id = ANY($1::uuid[]))
     AND ($2::uuid[] IS NULL OR trip_id = ANY($2::uuid[]))
   ORDER BY trip_id, seq`);

export const cashEligibility = defineSql<
  [string[]],
  {
    trip_id: string;
    traveler_id: string;
    cash_opt_in: boolean;
    cash_enabled: boolean;
    cash_allowed: boolean;
  }
>(`
  SELECT trip_id::text, traveler_id::text, cash_opt_in, cash_enabled, cash_allowed
    FROM app.trv_v_cash_eligibility WHERE trip_id = ANY($1::uuid[])`);

export const citiesByIds = defineSql<
  [string[]],
  {
    id: string;
    name: string;
    name_hi: string | null;
    state: string;
    is_pilot: boolean;
    active: boolean;
  }
>(`
  SELECT id::text, name, name_hi, state, is_pilot, active FROM app.rte_city WHERE id = ANY($1::uuid[])
   ORDER BY name`);

export const cityPair = defineSql<[string, string], { id: string; distance_m: number }>(`
  SELECT id::text, distance_m FROM app.rte_city_pair_distance
   WHERE city_a_id = LEAST($1::uuid, $2::uuid) AND city_b_id = GREATEST($1::uuid, $2::uuid)`);

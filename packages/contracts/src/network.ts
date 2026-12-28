// Network module value lists (routes, trips, Travel Partners): Database Schema §7.1; docs/approved/modules/
// network.md §2, §3, §4. Each list is exactly a CHECK constraint in the P3-01 migration; the database test
// compares them, so the code and the database cannot drift apart. The trip modes and size classes are
// TRAVEL_MODES and SIZE_CLASSES in config.ts (shared with CFG-MODE-SIZE-CLASSES).

/** `rte_trip.status` (schema §7.1; architecture §7.1; network spec §3.1). */
export const TRIP_STATUSES = [
  'DRAFT',
  'PENDING_VERIFICATION',
  'PUBLISHED',
  'WITHDRAWN',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'EXPIRED',
] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];

/** Trip states that hold the traveler's time slot (schema §7.1 exclusion constraint; `TRIP_OVERLAP`). */
export const TRIP_OVERLAP_STATUSES = [
  'PENDING_VERIFICATION',
  'PUBLISHED',
  'WITHDRAWN',
  'IN_PROGRESS',
] as const satisfies readonly TripStatus[];

/** `rte_trip.cancel_reason` (network spec §4.6, OP-7 b). `OTHER` needs a note (≤ 200 characters). */
export const TRIP_CANCEL_REASONS = [
  'PLANS_CHANGED',
  'TRAVEL_CANCELLED_BY_OPERATOR',
  'PERSONAL_EMERGENCY',
  'OTHER',
] as const;
export type TripCancelReason = (typeof TRIP_CANCEL_REASONS)[number];

/** `rte_trip_delay.reason` (network spec §4.7, OP-6; App Flow §6.3 "Outside my control" / "My reason"). */
export const TRIP_DELAY_REASONS = ['OUTSIDE_CONTROL', 'OWN'] as const;
export type TripDelayReason = (typeof TRIP_DELAY_REASONS)[number];

/** `rte_trip_delay.source` (network spec §4.7, §12.1, OP-6). */
export const TRIP_DELAY_SOURCES = ['TRAVELER', 'RUNNING_STATUS'] as const;
export type TripDelaySource = (typeof TRIP_DELAY_SOURCES)[number];

/** Largest delay a traveler may report, in minutes (network spec §4.7). */
export const DELAY_MAX_MINUTES = 1440;

/** Train number format (network spec §2.1, OP-26: five digits, Indian Railways) [PROPOSED]. */
export const TRAIN_NUMBER_PATTERN = /^[0-9]{5}$/;

/** `rte_trip.cancel_note` (network spec §4.6): at most this many characters; required for reason `OTHER`. */
export const CANCEL_NOTE_MAX = 200;

/** PNR: ten digits (network spec §4.1; TRIP-001). Stored encrypted and never returned by a user API (§4.8). */
export const PNR_PATTERN = /^[0-9]{10}$/;

/** Coach code (network spec §4.1; D-07): up to four capitals or digits (S4, B2, A1), or `GEN`. */
export const COACH_PATTERN = /^(?:[A-Z0-9]{1,4}|GEN)$/;

/** The general (unreserved) coach: a seat position description replaces the seat (D-07). */
export const GENERAL_COACH = 'GEN';

/** Longest seat position description of a GEN coach (network spec §4.1). */
export const SEAT_POSITION_MAX = 60;

/** Longest seat or berth label (network spec §4.1, "seat/berth"; e.g. 32, 32UB, W12). */
export const SEAT_MAX = 8;

/** Most stops on one trip (a long-distance train has fewer than 120 scheduled stops). */
export const TRIP_STOPS_MAX = 120;

/** Most slots of one size class on one trip. */
export const TRIP_SLOTS_MAX = 50;

/**
 * `rte_state_event.cause` of a trip (network spec §2.4, OP-8). `CANCELLED` and `WITHDRAWN` are written with their
 * reason: `CANCELLED:<TRIP_CANCEL_REASONS>`, `WITHDRAWN:<cause>`.
 */
export const TRIP_STATE_CAUSES = [
  'CREATED',
  'SUBMITTED',
  'TICKET_AUTO_VERIFIED',
  'TICKET_APPROVED',
  'NO_TICKET_NEEDED',
  'TICKET_REJECTED',
  'TICKET_REUPLOAD_REQUESTED',
  'TICKET_FIELDS_CHANGED',
  'CANCELLED',
  'WITHDRAWN',
  'RESTORED',
  'STARTED',
  'EXPIRED',
  'COMPLETED',
] as const;
export type TripStateCause = (typeof TRIP_STATE_CAUSES)[number];

/** Staff decision on a ticket proof (network spec §9; TRIP-002). */
export const TICKET_DECISIONS = ['APPROVE', 'REJECT', 'ASK_REUPLOAD'] as const;
export type TicketDecision = (typeof TICKET_DECISIONS)[number];

/** `rte_ticket_proof.reject_reason` (network spec §9): required for REJECT and ASK_REUPLOAD. */
export const TICKET_REJECT_REASONS = [
  'NAME_MISMATCH',
  'DATE_MISMATCH',
  'ROUTE_MISMATCH',
  'UNREADABLE',
  'NOT_A_TICKET',
  'OTHER',
] as const;
export type TicketRejectReason = (typeof TICKET_REJECT_REASONS)[number];

/** Who verified a ticket (`network.trip.verified`, network spec §13.1). */
export const TICKET_VERIFIERS = ['OCR', 'STAFF'] as const;
export type TicketVerifier = (typeof TICKET_VERIFIERS)[number];

/**
 * OCR auto-verification (network spec §4.5): a clear match needs at least this confidence (0 … 1) [PROPOSED;
 * vendor-dependent, §16.2].
 */
export const TICKET_OCR_MIN_CONFIDENCE = 0.9;

/** Train-data, routing and OCR provider calls (network spec §6.1, TRD §3): timeout per call [PROPOSED]. */
export const NETWORK_PROVIDER_TIMEOUT_MS = 4_000;

/** `network.train-status` (network spec §12.1; arch §8.14): polling starts this long before first departure. */
export const TRAIN_STATUS_LEAD = 3 * 60 * 60 * 1000;

/** `network.train-status` schedule [PROPOSED; vendor quota-dependent, network spec §16.2]. */
export const TRAIN_STATUS_POLL_MINUTES = 10;

/**
 * `network.train-status` (network spec §12.1): a new `network.trip.delay_reported` is emitted when the trip's
 * running-status delay moved by at least this much since the last emitted value [PROPOSED].
 */
export const TRAIN_DELAY_EVENT_THRESHOLD_MINUTES = 15;

/**
 * Same-city fallback distance (network spec §7.1, OP-17): two consecutive stops in one city have no city-pair row,
 * so the fallback is the geodesic distance between the two places times this factor [PROPOSED].
 */
export const SAME_CITY_FALLBACK_FACTOR = 1.3;

/** `rte_place.type` (schema §7.1). A STATION always has its station code. */
export const PLACE_TYPES = ['STATION', 'BUS_STAND', 'MEETING_POINT'] as const;
export type PlaceType = (typeof PLACE_TYPES)[number];

/** `rte_trip_stop.distance_source` (schema §7.1; network spec §7.1). An override segment shows `ROUTING` (OP-18). */
export const STOP_DISTANCE_SOURCES = ['SCHEDULE', 'ROUTING', 'CITY_PAIR_FALLBACK'] as const;
export type StopDistanceSource = (typeof STOP_DISTANCE_SOURCES)[number];

/** `rte_segment_distance.source` (schema §7.1; network spec §7.1, §7.4). */
export const SEGMENT_DISTANCE_SOURCES = ['SCHEDULE', 'ROUTING', 'OPS_OVERRIDE'] as const;
export type SegmentDistanceSource = (typeof SEGMENT_DISTANCE_SOURCES)[number];

/** `rte_ticket_proof.verification_status` (schema §7.1; network spec §3.2). */
export const TICKET_VERIFICATION_STATUSES = [
  'PENDING',
  'VERIFIED',
  'REJECTED',
  'NEEDS_REUPLOAD',
] as const;
export type TicketVerificationStatus = (typeof TICKET_VERIFICATION_STATUSES)[number];

/** `rte_ticket_proof.ocr_status` (network spec §3.2, OP-15). */
export const TICKET_OCR_STATUSES = ['NOT_STARTED', 'DONE', 'FAILED', 'UNAVAILABLE'] as const;
export type TicketOcrStatus = (typeof TICKET_OCR_STATUSES)[number];

/** `rte_sensitive_access.kind` (schema §7.1; network spec §11.2). */
export const TRIP_SENSITIVE_ACCESS_KINDS = ['SEAT_REVEAL', 'PNR_VIEW'] as const;
export type TripSensitiveAccessKind = (typeof TRIP_SENSITIVE_ACCESS_KINDS)[number];

/** `trv_vehicle.status` (schema §7.1; network spec §3.3). */
export const VEHICLE_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED'] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

/** `trv_vehicle_document.kind` (schema §7.1; KYC-005). */
export const VEHICLE_DOCUMENT_KINDS = ['DRIVING_LICENCE', 'REGISTRATION', 'INSURANCE'] as const;
export type VehicleDocumentKind = (typeof VEHICLE_DOCUMENT_KINDS)[number];

/** `trv_vehicle_document.status` (network spec §3.3, OP-14). */
export const VEHICLE_DOCUMENT_STATUSES = ['UPLOADING', 'PENDING', 'VERIFIED', 'REJECTED'] as const;
export type VehicleDocumentStatus = (typeof VEHICLE_DOCUMENT_STATUSES)[number];

/**
 * Vehicle registration after normalisation (network spec §8.2): upper case, no spaces or hyphens; the Indian
 * state series (MP09AB1234, DL3CAB1234) or the BH series (22BH1234AB) [PROPOSED].
 */
export const REGISTRATION_PATTERN =
  /^(?:[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$/;

/** Longest `trv_vehicle.make_model` and `colour` (network spec §8.2). */
export const VEHICLE_TEXT_MAX = 60;

/** Longest document number and name on a vehicle document (network spec §8.3); both stored encrypted. */
export const VEHICLE_DOCUMENT_TEXT_MAX = 100;

/** Staff decision on a vehicle document (network spec §8.3, OP-14; backoffice spec §9). */
export const VEHICLE_DOCUMENT_DECISIONS = ['APPROVE', 'REJECT'] as const;
export type VehicleDocumentDecision = (typeof VEHICLE_DOCUMENT_DECISIONS)[number];

/** Reason of a vehicle-document rejection (backoffice spec §9); recorded as `trv_state_event.cause` `REJECTED:<reason>`. */
export const VEHICLE_DOCUMENT_REJECT_REASONS = [
  'UNREADABLE',
  'NAME_MISMATCH',
  'EXPIRED',
  'WRONG_DOCUMENT',
  'OTHER',
] as const;
export type VehicleDocumentRejectReason = (typeof VEHICLE_DOCUMENT_REJECT_REASONS)[number];

/**
 * `trv_state_event.cause` of a vehicle (network spec §2.4). `REJECTED` is written with its reason:
 * `REJECTED:<VEHICLE_DOCUMENT_REJECT_REASONS>`. `INSURANCE_EXPIRED` is not set by a job in the pilot (OP-13).
 */
export const VEHICLE_STATE_CAUSES = [
  'CREATED',
  'DOCUMENTS_SUBMITTED',
  'APPROVED',
  'REJECTED',
  'INSURANCE_EXPIRED',
] as const;
export type VehicleStateCause = (typeof VEHICLE_STATE_CAUSES)[number];

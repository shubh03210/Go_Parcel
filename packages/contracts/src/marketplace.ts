// Marketplace module value lists (bookings, matching, reputation): Database Schema §8.2; architecture §7.1;
// docs/approved/modules/marketplace.md §2. Each list named in a comment as a CHECK is exactly a CHECK constraint of the
// P4-01 migration; the database test compares them. Payment methods are PAYMENT_METHODS in shipments.ts.
import { RESTRICTION_REASONS } from './access.js';
import type { TravelMode } from './config.js';
import type { PaymentMethod } from './shipments.js';
import type { SwitchKey } from './switches.js';

/** `bkg_booking.status` (schema §8.2; architecture §7.1 booking state machine). */
export const BOOKING_STATUSES = [
  'REQUESTED',
  'OFFERED',
  'REJECTED',
  'EXPIRED',
  'ACCEPTED_AWAITING_PAYMENT',
  'PAYMENT_EXPIRED',
  'CONFIRMED',
  'IN_FULFILMENT',
  'COMPLETED',
  'CANCELLED_BY_SENDER',
  'CANCELLED_BY_TRAVELER',
  'CANCELLED_BY_SYSTEM',
  'CANCELLED_AT_PICKUP',
  'CLOSED_RETURNED',
  'CLOSED_LOST',
  'CLOSED_ABANDONED',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** A request or offer waiting for the other party (one per leg: partial unique index; swept by `sweep-requests`). */
export const BOOKING_PENDING_STATUSES = [
  'REQUESTED',
  'OFFERED',
] as const satisfies readonly BookingStatus[];

/**
 * A booking that holds the parcel (one per shipment: partial unique index, BOOK-007) and counts toward the
 * traveler's custody cap (`bkg_v_traveler_exposure`, PD-10, PD-25).
 */
export const BOOKING_LIVE_STATUSES = [
  'ACCEPTED_AWAITING_PAYMENT',
  'CONFIRMED',
  'IN_FULFILMENT',
] as const satisfies readonly BookingStatus[];

/** The states that carry a `cancel_reason` (marketplace spec §2.1; every one of them must). */
export const BOOKING_CANCELLED_STATUSES = [
  'CANCELLED_BY_SENDER',
  'CANCELLED_BY_TRAVELER',
  'CANCELLED_BY_SYSTEM',
  'CANCELLED_AT_PICKUP',
] as const satisfies readonly BookingStatus[];

/** `bkg_booking.initiator` (schema §8.2): who created the booking — a request (sender) or an offer (traveler). */
export const BOOKING_INITIATORS = ['SENDER', 'TRAVELER'] as const;
export type BookingInitiator = (typeof BOOKING_INITIATORS)[number];

/** `bkg_booking.cancel_reason` (schema §8.2; architecture §7.1). */
export const BOOKING_CANCEL_REASONS = [
  'SENDER_WITHDREW',
  'LATE',
  'EARLY',
  'SENDER_NO_SHOW',
  'INSPECTION_REFUSED',
  'TRAVELER_CANCELLED',
  'TRAVELER_NO_SHOW',
  'OFFER_WITHDRAWN',
  'TRIP_CANCELLED',
  'TRIP_CHANGED',
  'DELAY_OUTSIDE_WINDOW',
  'ANOTHER_ACCEPTED',
  'PARCEL_WITHDRAWN',
  'PARCEL_EXPIRED',
  'PARCEL_CANCELLED',
  'ACCOUNT_RESTRICTED',
  'SUPPORT',
  'MISMATCH',
] as const;
export type BookingCancelReason = (typeof BOOKING_CANCEL_REASONS)[number];

/** `bkg_booking.ops_attention` (schema §8.2; AUTH-005): a CONFIRMED or IN_FULFILMENT booking ops must resolve. */
export const BOOKING_OPS_ATTENTION = ['CUSTODY_RESOLUTION'] as const;
export type BookingOpsAttention = (typeof BOOKING_OPS_ATTENTION)[number];

/**
 * What started a restriction cascade (marketplace spec §12; arch §8.1; P4-07): the restriction reason of
 * `access.user.restricted`, `SUSPENDED` (`access.user.suspended`) or `KYC_REVERIFY` (`access.kyc.reverify_required`).
 * It is the cause written on the trip (`WITHDRAWN:<trigger>`) and the parcel (`UNPUBLISHED:<trigger>`).
 */
export const CASCADE_TRIGGERS = [...RESTRICTION_REASONS, 'SUSPENDED', 'KYC_REVERIFY'] as const;
export type CascadeTrigger = (typeof CASCADE_TRIGGERS)[number];

/**
 * The aggregates one cascade fans out to (`marketplace.cascade.item_due`, spec §12.2, OP-29), in the order of OP-30:
 * awaiting-payment bookings, PUBLISHED trips, OPEN parcels, then CONFIRMED / IN_FULFILMENT bookings (flagged).
 */
export const CASCADE_KINDS = ['AAP_BOOKING', 'TRIP', 'SHIPMENT', 'LIVE_BOOKING'] as const;
export type CascadeKind = (typeof CASCADE_KINDS)[number];

/** `bkg_booking.return_plan` (schema §8.2; PD-53). */
export const BOOKING_RETURN_PLANS = ['COLLECT_AT_DESTINATION', 'TRAVELER_RETURN_TRIP'] as const;
export type BookingReturnPlan = (typeof BOOKING_RETURN_PLANS)[number];

/** `bkg_booking.return_plan_status` (schema §8.2; PD-53). */
export const BOOKING_RETURN_PLAN_STATUSES = [
  'PROPOSED',
  'ACTIVE',
  'DECLINED',
  'EXPIRED',
  'DONE',
] as const;
export type BookingReturnPlanStatus = (typeof BOOKING_RETURN_PLAN_STATUSES)[number];

/** `bkg_state_event.aggregate_type` of a booking (marketplace spec §2.1). */
export const BOOKING_AGGREGATE = 'booking';

/**
 * `bkg_state_event.cause` of a booking (marketplace spec §2.5). `CANCELLED` is written with its reason,
 * `CANCELLED:<BOOKING_CANCEL_REASONS>`; `OPS_ATTENTION` with the flag, `OPS_ATTENTION:CUSTODY_RESOLUTION`, and with
 * `from_status = to_status` because setting the flag is not a status change (OP-22).
 */
export const BOOKING_STATE_CAUSES = [
  'REQUESTED',
  'OFFERED',
  'REJECTED',
  'DECLINED',
  'EXPIRED',
  'ACCEPTED',
  'CANCELLED',
  'OPS_ATTENTION',
  // P5-04 (money spec §6.3, §6.4): AAP → CONFIRMED on a capture; AAP → PAYMENT_EXPIRED by the payment-due sweep.
  'PAYMENT_CAPTURED',
  'PAYMENT_DUE_PASSED',
] as const;
export type BookingStateCause = (typeof BOOKING_STATE_CAUSES)[number];

/**
 * Alphabet of the booking short code (marketplace spec §2.1): Crockford base32 — digits and capitals without I, L,
 * O and U. A code is `GP-` and five characters from the kernel CSPRNG; it is not a secret.
 */
export const SHORT_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** `bkg_booking.short_code` format (the CHECK of the P4-01 migration), e.g. `GP-7K3Q9`. */
export const SHORT_CODE_PATTERN = /^GP-[0-9A-HJKMNP-TV-Z]{5}$/;

/** `bkg_pending_report.type` (schema §8.2): a report waiting for the other party's sync (P6-04). */
export const PENDING_REPORT_TYPES = [
  'SENDER_CANCEL',
  'TRAVELER_CANCEL',
  'TRAVELER_NO_SHOW',
  'SENDER_NO_SHOW',
  'RECIPIENT_MISSED',
  'TRIP_CANCEL',
] as const;
export type PendingReportType = (typeof PENDING_REPORT_TYPES)[number];

/** `bkg_pending_report.status` (schema §8.2). */
export const PENDING_REPORT_STATUSES = ['PENDING', 'APPLIED', 'SUPERSEDED'] as const;
export type PendingReportStatus = (typeof PENDING_REPORT_STATUSES)[number];

/** `bkg_pending_report.stage` (marketplace spec §2.1): the custody stage names (schema §8.1; P6-04 confirms). */
export const PENDING_REPORT_STAGES = ['PICKUP', 'DELIVERY', 'RETURN'] as const;
export type PendingReportStage = (typeof PENDING_REPORT_STAGES)[number];

/**
 * `PENDING_REPORT_RECHECK` (custody spec §7.3, §20 [PROPOSED]; P6-04): while applying an unverified report is a stub
 * (until P7-02/P7-03), `marketplace.sweep-pending-reports` keeps its claim on a due, unverified report this long, so the
 * row is re-checked hourly instead of every minute.
 */
export const PENDING_REPORT_RECHECK_MS = 60 * 60 * 1000;

/** `mtc_alert_log.direction` (schema §8.2; MATCH-005): who a match alert went to. */
export const ALERT_DIRECTIONS = ['TO_SENDER', 'TO_TRAVELER'] as const;
export type AlertDirection = (typeof ALERT_DIRECTIONS)[number];

/** `rep_reliability_mark.type` (schema §8.2; RATE-002, BOOK-006, PD-17). */
export const RELIABILITY_MARK_TYPES = [
  'TRAVELER_CANCELLED',
  'TRAVELER_NO_SHOW',
  'TRAVELER_MISSED',
  'WITHDREW_AWAITING_PAYMENT',
] as const;
export type ReliabilityMarkType = (typeof RELIABILITY_MARK_TYPES)[number];

/** `rep_rating.score` bounds (schema §8.2 CHECK 1–5; RATE-001). */
export const RATING_SCORE = { min: 1, max: 5 } as const;

// --- Matching (P4-02; marketplace spec §4, §19) ---------------------------------------------------------------

/** `GET /shipments/{id}/matches?sort=` (MATCH-002, PD-50): default `arrival`. No paid placement. */
export const MATCH_SORTS = ['arrival', 'rating', 'price'] as const;
export type MatchSort = (typeof MATCH_SORTS)[number];

/** Legs considered per list after sorting (marketplace spec §4.4) [PROPOSED]. */
export const MATCH_RESULTS_MAX = 100;

/** Results per page of either match list (marketplace spec §4.4). */
export const MATCH_PAGE_SIZE = 20;

/**
 * A match result's key (marketplace spec §4.4, OP-18): `<tripId>.<pickupStopId>.<deliveryStopId>` in the parcel view,
 * `<shipmentId>.<pickupStopId>.<deliveryStopId>` in the traveler view (lower-case UUIDs).
 */
export const RESULT_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}){2}$/;

/**
 * Declared-value bands shown in the traveler's open-parcel list (MATCH-006, OP-12) [PROPOSED]: a parcel is in the
 * first band whose `maxPaise` is at least its declared value (₹1,000 / ₹2,500 / ₹5,000, the PD-25 maximum). The exact
 * value is shown only on the booking (BOOK-002).
 */
export const DECLARED_VALUE_BANDS = [
  { code: 'UP_TO_1000', maxPaise: 100_000 },
  { code: 'UP_TO_2500', maxPaise: 250_000 },
  { code: 'UP_TO_5000', maxPaise: 500_000 },
] as const;
export type DeclaredValueBand = (typeof DECLARED_VALUE_BANDS)[number]['code'];
export const DECLARED_VALUE_BAND_CODES = DECLARED_VALUE_BANDS.map((b) => b.code) as [
  DeclaredValueBand,
  ...DeclaredValueBand[],
];

/** The band of a declared value (OP-12); values above the last band (never stored, PD-25) fall in the last. */
export function declaredValueBand(declaredValuePaise: number): DeclaredValueBand {
  const band = DECLARED_VALUE_BANDS.find((b) => declaredValuePaise <= b.maxPaise);
  return (band ?? DECLARED_VALUE_BANDS[2]).code;
}

/** The pause switch of each payment method (arch §7.7; marketplace spec §4.3, §19). */
export const PAYMENT_METHOD_SWITCH = {
  ONLINE: 'SWITCH-PAY-ONLINE',
  CASH_PICKUP: 'SWITCH-PAY-CASH-PICKUP',
  COD: 'SWITCH-PAY-COD',
} as const satisfies Record<PaymentMethod, SwitchKey>;

/** The pause switch of each travel mode (arch §7.7). */
export const TRAVEL_MODE_SWITCH = {
  TRAIN: 'SWITCH-MODE-TRAIN',
  BUS: 'SWITCH-MODE-BUS',
  CAR: 'SWITCH-MODE-CAR',
} as const satisfies Record<TravelMode, SwitchKey>;

// --- Requests and offers (P4-03; marketplace spec §3, §5, §13.2, §14) -----------------------------------------

/**
 * Allowed booking transitions (marketplace spec §3; arch §7.1): the only definition. Every status change is a
 * conditional UPDATE from one of these pairs with one state event and one outbox event. The rows are those of
 * spec §3 (P4, and the P5-04 payment rows); the custody and dispute rows of arch §7.1 are added with P6 and P7.
 */
export const BOOKING_TRANSITIONS = {
  REQUESTED: [
    'REJECTED',
    'EXPIRED',
    'CANCELLED_BY_SENDER',
    'CANCELLED_BY_SYSTEM',
    'ACCEPTED_AWAITING_PAYMENT',
    'CONFIRMED',
  ],
  OFFERED: [
    'REJECTED',
    'EXPIRED',
    'CANCELLED_BY_TRAVELER',
    'CANCELLED_BY_SYSTEM',
    'ACCEPTED_AWAITING_PAYMENT',
    'CONFIRMED',
  ],
  ACCEPTED_AWAITING_PAYMENT: [
    'CANCELLED_BY_SENDER',
    'CANCELLED_BY_TRAVELER',
    'CANCELLED_BY_SYSTEM',
    'CONFIRMED',
    'PAYMENT_EXPIRED',
  ],
  /** Pickup verified (custody spec §6.2; P6-03). */
  CONFIRMED: ['IN_FULFILMENT'],
} as const satisfies Partial<Record<BookingStatus, readonly BookingStatus[]>>;

/** True when spec §3 allows `from → to`. */
export function isBookingTransition(from: BookingStatus, to: BookingStatus): boolean {
  const allowed = (BOOKING_TRANSITIONS as Partial<Record<BookingStatus, readonly BookingStatus[]>>)[
    from
  ];
  return allowed?.includes(to) ?? false;
}

/** The buttons a booking offers its viewer (marketplace spec §13.2 `allowedActions`; App Flow §4). */
export const BOOKING_ACTIONS = ['ACCEPT', 'REJECT', 'WITHDRAW', 'CANCEL'] as const;
export type BookingAction = (typeof BOOKING_ACTIONS)[number];

/** Who looks at a booking (§13.2 `viewerRole`): the sender sees `pricePaise`, the traveler `earningPaise`. */
export const BOOKING_VIEWER_ROLES = ['SENDER', 'TRAVELER'] as const;
export type BookingViewerRole = (typeof BOOKING_VIEWER_ROLES)[number];

/**
 * `NO_LONGER_MATCHES` extra `reason` (marketplace spec §14, OP-13): `RULE` — a MATCH-001 rule fails on the locked rows
 * (or the traveler would earn less than the minimum); `PRICE_CHANGED` — the quote differs from `expectedPricePaise`.
 */
export const NO_LONGER_MATCHES_REASONS = ['RULE', 'PRICE_CHANGED'] as const;
export type NoLongerMatchesReason = (typeof NO_LONGER_MATCHES_REASONS)[number];

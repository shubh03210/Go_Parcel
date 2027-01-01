// Error codes (architecture §9.1, §19 step 4; platform spec §3.4). The ONLY place error codes are defined.
// Every error response is problem+json with one of these codes; the web app shows its own translated text
// keyed by `code`, so `title` is a fixed English sentence for logs, support and API clients.
//
// Modules add their domain codes here, in the same pull request as the approved document that names them.

export interface ErrorDefinition {
  /** HTTP status of the response. */
  readonly status: number;
  /** Fixed English sentence; never contains request data. */
  readonly title: string;
}

/** Codes raised by the platform kernel (platform spec §3.4; architecture §9.1). */
export const KERNEL_ERRORS = {
  VALIDATION_FAILED: { status: 400, title: 'The request is not valid' },
  IDEMPOTENCY_KEY_REQUIRED: {
    status: 400,
    title: 'This request needs an Idempotency-Key header with a UUID',
  },
  UNAUTHENTICATED: { status: 401, title: 'Sign-in is required' },
  FORBIDDEN: { status: 403, title: 'You are not allowed to do this' },
  NOT_FOUND: { status: 404, title: 'Not found' },
  IDEMPOTENCY_KEY_REUSED: {
    status: 409,
    title: 'This Idempotency-Key was already used for a different request',
  },
  SERVICE_PAUSED: { status: 409, title: 'This service is paused' },
  APPROVAL_REQUIRED: { status: 202, title: 'A second approver must approve this action' },
  RATE_LIMITED: { status: 429, title: 'Too many requests; try again later' },
  INTERNAL_ERROR: { status: 500, title: 'Something went wrong' },
  SERVICE_UNAVAILABLE: { status: 503, title: 'The service is temporarily unavailable' },
} as const satisfies Record<string, ErrorDefinition>;

/**
 * Codes raised by `access` (access spec §12, OP-3; architecture §9.1). Safe extension members: `OTP_INVALID`
 * carries `attemptsLeft` (a wrong code); `OTP_NOT_SENT` carries `resendAfterSeconds`; `STATE_CONFLICT` may carry
 * `currentStatus`; `KYC_SESSION_NOT_ALLOWED` carries `kycStatus` and `retriesLeft`; `ACCOUNT_RESTRICTED` carries
 * `restrictionReasons`.
 */
export const ACCESS_ERRORS = {
  OTP_INVALID: { status: 401, title: 'The code is not valid' },
  OTP_EXPIRED: { status: 401, title: 'The code has expired' },
  OTP_LOCKED: { status: 401, title: 'Too many wrong codes; ask for a new code' },
  OTP_ALREADY_USED: { status: 409, title: 'This code was already used' },
  OTP_NOT_SENT: { status: 503, title: 'The code could not be sent right now' },
  /** The account-status guard (access spec §11.3): a SUSPENDED account on a route that does not serve it. */
  ACCOUNT_SUSPENDED: { status: 403, title: 'This account is suspended' },
  /** Staff sign-in (access spec §6.1): a wrong or replayed authenticator code. */
  TOTP_INVALID: { status: 401, title: 'The authenticator code is not valid' },
  /** A command on an aggregate in the wrong state (access spec §12; arch §7.1); safe extra `currentStatus`. */
  STATE_CONFLICT: { status: 409, title: 'This action does not fit the current state' },
  /** The KYC provider cannot be reached (access spec §8.2, §12; KYC-001): nothing changed; the user may retry. */
  KYC_UNAVAILABLE: { status: 503, title: 'Identity verification is temporarily unavailable' },
  /**
   * `POST /kyc/sessions` from a KYC status that does not allow a new session (access spec §8.2, §12); safe extra
   * `kycStatus`, `retriesLeft`.
   */
  KYC_SESSION_NOT_ALLOWED: { status: 409, title: 'Identity verification cannot be started now' },
  /** The selfie did not match the KYC face reference (access spec §9.1, §9.3; AUTH-004): nothing changed. */
  SELFIE_MISMATCH: { status: 403, title: 'The selfie did not match' },
  /** Phone change or recovery: the new number belongs to another account (access spec §9.3, OP-10). */
  PHONE_IN_USE: { status: 409, title: 'This number is used by another account' },
  /**
   * `access.requireActive` on a RESTRICTED account (access spec §10, §12; AUTH-005 AC 3); safe extra
   * `restrictionReasons` (every open reason, in banner order).
   */
  ACCOUNT_RESTRICTED: { status: 403, title: 'This account is restricted' },
  /** A staff lift of a `DUES` restriction (access spec §3.2, §10, §12; PD-58): only the system lifts it. */
  RESTRICTION_NOT_LIFTABLE: { status: 409, title: 'This restriction cannot be lifted by staff' },
} as const satisfies Record<string, ErrorDefinition>;

/**
 * Codes raised by `network` (network spec §15, OP-1; architecture §9.1). `KYC_REQUIRED` and `CANCEL_NOT_ALLOWED`
 * are shared with the modules above network (shipments, marketplace), which raise them for their own aggregates.
 * Safe extension members: `KYC_REQUIRED` carries `kycStatus` (and, at marketplace accept, `party`: `SELF` or `OTHER`;
 * marketplace OP-24).
 */
export const NETWORK_ERRORS = {
  /** A route segment with neither a provider distance nor a city-pair distance (network spec §7.1; arch §8.2). */
  ROUTE_NOT_SUPPORTED: { status: 409, title: 'This route is not supported yet' },
  /** Trip publish: a train or bus trip without a completed ticket upload (TRIP-001 AC 1; network spec §4.3). */
  TICKET_REQUIRED: { status: 409, title: 'A ticket upload is required' },
  /** Trip publish: the first departure is sooner than `CFG-TRIP-MIN-LEAD` (TRIP-001; network spec §4.3). */
  TRIP_TOO_SOON: { status: 409, title: 'The departure is too soon' },
  /** Trip edit with a live booking: only capacity increases and delays are allowed (TRIP-003, PD-16). */
  TRIP_LOCKED: { status: 409, title: 'This trip can no longer be changed' },
  /** Trip publish: the traveler has another trip in the same scheduled time (TRIP-001; schema §7.1). */
  TRIP_OVERLAP: { status: 409, title: 'This trip overlaps another of your trips' },
  /** Car trip publish or insurance upload: the insurance has expired for the trip's dates (KYC-005, OP-13). */
  VEHICLE_INSURANCE_EXPIRED: { status: 409, title: 'The vehicle insurance has expired' },
  /** Publish without KYC VERIFIED (TRIP-001, SHIP-003; KYC-001 AC 1); safe extra `kycStatus`. */
  KYC_REQUIRED: { status: 403, title: 'Identity verification is required' },
  /** Cancel from a status that does not allow it (TRIP-004 step 5, SHIP-006). */
  CANCEL_NOT_ALLOWED: { status: 409, title: 'This cannot be cancelled now' },
  /** A trip or vehicle before the Travel Partner setup (profile with the rules accepted; network spec OP-24). */
  TRAVEL_SETUP_REQUIRED: { status: 409, title: 'Travel Partner setup is not complete' },
  /** `capacity.reserve` on a trip without a free slot or weight (BOOK-002; network spec §5). */
  CAPACITY_UNAVAILABLE: { status: 409, title: 'The trip has no free capacity for this parcel' },
} as const satisfies Record<string, ErrorDefinition>;

/**
 * Codes raised by `shipments` (shipments spec §10, OP-7; architecture §9.1). `DUES_BLOCKED` is shared with
 * marketplace (request, accept offer; P4), which raises it for its own commands. Safe extension members:
 * `DECLARED_VALUE_ABOVE_CAP` carries `capPaise` and the field path in `errors`; `QUOTE_UNAVAILABLE` carries `reason`. `KYC_REQUIRED`, `CANCEL_NOT_ALLOWED`
 * (network codes above) and `STATE_CONFLICT` are raised for shipments too.
 */
export const SHIPMENTS_ERRORS = {
  /** A declared value above `CFG-DECLARED-VALUE-CAP` at autosave or publish (SHIP-002 AC 1; OP-3); `capPaise`. */
  DECLARED_VALUE_ABOVE_CAP: { status: 400, title: 'The declared value is above the limit' },
  /** Any unpaid sender dues block publishing, requesting and accepting offers (PAY-010, PD-58; arch §7.3). */
  DUES_BLOCKED: { status: 403, title: 'Unpaid dues must be paid first' },
  /**
   * `pricing.createQuote` cannot price the leg (shipments spec §8.3, OP-7): no band or price, pricing config unset,
   * or the traveler would earn less than `CFG-MIN-TRAVELER-EARNING` (PRICE-002). Safe extra `reason`
   * (QUOTE_UNAVAILABLE_REASONS). Marketplace (P4) maps it for its callers.
   */
  QUOTE_UNAVAILABLE: { status: 409, title: 'This trip cannot carry the parcel at a price' },
} as const satisfies Record<string, ErrorDefinition>;

/**
 * Codes raised by `marketplace` (marketplace spec §14, OP-2; architecture §9.1). All 409 except
 * `SHORT_HALT_NOT_ACKNOWLEDGED` (400, field path `shortHaltAck` in `errors`). Safe extension members:
 * `MAX_REQUESTS_REACHED` and `OFFER_LIMIT_REACHED` carry `max`; `NO_LONGER_MATCHES` carries `reason` (`RULE`,
 * `PRICE_CHANGED`; OP-13). Marketplace also raises `DUES_BLOCKED`, `KYC_REQUIRED`, `CANCEL_NOT_ALLOWED`,
 * `CAPACITY_UNAVAILABLE`, `QUOTE_UNAVAILABLE`, `ACCOUNT_RESTRICTED`, `ACCOUNT_SUSPENDED`, `SERVICE_PAUSED` and
 * `STATE_CONFLICT` (with `bookingId` for a second live booking on the same leg, OP-13). `SERVICE_PAUSED` from marketplace
 * carries `switches` (every paused key) and `switchKey` (the first).
 */
export const MARKETPLACE_ERRORS = {
  /** A request when the parcel already has `CFG-MAX-CONCURRENT-REQUESTS` live requests (BOOK-001 AC 1); `max`. */
  MAX_REQUESTS_REACHED: { status: 409, title: 'This parcel already has the most requests allowed' },
  /** An offer when the parcel already has `CFG-MAX-OPEN-OFFERS-PER-PARCEL` live offers (BOOK-008 AC 1); `max`. */
  OFFER_LIMIT_REACHED: { status: 409, title: 'This parcel already has the most offers allowed' },
  /** A short-halt leg requested (or an offer accepted) without `shortHaltAck: true` (PD-24). */
  SHORT_HALT_NOT_ACKNOWLEDGED: { status: 400, title: 'The short halt must be acknowledged' },
  /** The trip and stops no longer match the parcel, or the price changed (BOOK-001, BOOK-002); `reason`. */
  NO_LONGER_MATCHES: { status: 409, title: 'This trip no longer matches the parcel' },
  /** Accept of a parcel another booking already holds (BOOK-002 AC 1, BR-07). */
  ALREADY_BOOKED: { status: 409, title: 'This parcel was just booked' },
  /** Departure from the pickup stop is too soon for this payment method (BR-26, PD-01; OP-16). */
  JOURNEY_TOO_SOON: { status: 409, title: 'The journey starts too soon to book' },
  /** The traveler's custody cap has no headroom for the parcel's declared value (PD-10, PD-25). */
  CUSTODY_CAP_REACHED: { status: 409, title: 'The traveler cannot carry more declared value now' },
  /** Accept or reject after `request_expires_at` (BOOK-004). */
  REQUEST_EXPIRED: { status: 409, title: 'This request or offer has expired' },
} as const satisfies Record<string, ErrorDefinition>;

/**
 * Codes raised by `money` and by the marketplace checkout that calls it (money spec §16, OP-2; architecture §9.1; P5-04).
 * `PAYMENT_UNAVAILABLE` carries `retryAfterSeconds`. `NO_DUES_OWED` from P5-07 (dues link); `BENEFICIARY_INVALID` from
 * P5-08 (beneficiary verify, safe extra `reason`).
 */
export const MONEY_ERRORS = {
  /** Checkout of a booking whose payment deadline passed, or that is PAYMENT_EXPIRED (PAY-001, BOOK-004). */
  PAYMENT_WINDOW_CLOSED: { status: 409, title: 'The time to pay for this booking has run out' },
  /** The payment provider could not be reached; nothing was charged. Retry; the window does not extend (PAY-001). */
  PAYMENT_UNAVAILABLE: {
    status: 503,
    title: 'Payments are unavailable right now; try again shortly',
  },
  /** `POST /me/dues/payment-link` when nothing is owed (money spec §10.3, §16, OP-2; P5-07). */
  NO_DUES_OWED: { status: 409, title: 'There are no dues to pay' },
  /**
   * `POST /me/beneficiaries/{id}/verify` when the provider rejects the payout account (money spec §12.1, §16, OP-2;
   * P5-08); safe extra `reason` (`BENEFICIARY_INVALID_REASONS`). The beneficiary is FAILED.
   */
  BENEFICIARY_INVALID: { status: 409, title: 'We could not verify this payout account' },
} as const satisfies Record<string, ErrorDefinition>;

/**
 * Codes raised by `custody` (custody spec §15, OP-2; architecture §9.1). P6-02: the counterparty regenerate
 * (`POST /deliveries/{id}/codes/{stage}/regenerate`, HAND-004). P6-03: the handover submissions
 * (`POST /deliveries/{id}/pickup | deliver | return-handover`). Safe extension members: `CODE_INVALID` carries
 * `attemptsLeft`; `CODE_LOCKED` carries `regenerationsLeft`; `CHECKSUM_MISMATCH` carries `reason` (P6-06);
 * `LOST_CLAIM_TOO_EARLY` carries `reportableFrom` (P6-07).
 */
export const CUSTODY_ERRORS = {
  /** A regenerate before code entry for that stage locked out (HAND-004; arch §8.9): no OTP is sent. */
  REGENERATE_NOT_ALLOWED: {
    status: 409,
    title: 'New codes are available only after code entry is locked',
  },
  /** A regenerate when the stage round already had `CFG-CODE-REGEN-MAX` regenerations. */
  REGEN_LIMIT_REACHED: { status: 409, title: 'No more new codes can be issued for this handover' },
  /** A wrong handover code (HAND-004 AC 1): the attempt counts on the stage even after the 4xx rollback. */
  CODE_INVALID: { status: 422, title: 'The code is not valid' },
  /** Code entry of this stage locked out at `CFG-HANDOVER-CODE-MAX-ATTEMPTS`; the counterparty can regenerate. */
  CODE_LOCKED: { status: 423, title: 'Too many wrong codes; ask for new codes' },
  /** Pickup refused by the account check (PD-26): traveler not active with verified KYC, or sender suspended. */
  PICKUP_BLOCKED_ACCOUNT: {
    status: 403,
    title: 'This pickup cannot go ahead because of an account status',
  },
  /** Pickup / delivery of a cash or COD booking before the traveler confirmed the cash (custody spec OP-3). */
  CASH_NOT_CONFIRMED: { status: 409, title: 'The traveler has not yet confirmed the cash' },
  /**
   * An evidence upload that failed verification at `complete` (custody spec §9.2, §15; P6-06): safe extra `reason`
   * (`EVIDENCE_UPLOAD_FAILURES`). The photo stays PENDING and the client retries with a new upload URL.
   */
  CHECKSUM_MISMATCH: { status: 422, title: 'The uploaded photo could not be verified' },
  /**
   * A `NOT_DELIVERED` recipient report before the delivery deadline + `CFG-LOST-CLAIM-GRACE` (custody spec §10.6, OP-9;
   * arch §8.11; DISP-001; P6-07, disputes from P8-03): safe extra `reportableFrom` (ISO time). Nothing is stored.
   */
  LOST_CLAIM_TOO_EARLY: {
    status: 409,
    title: 'A missing parcel can be reported only after the delivery deadline',
  },
} as const satisfies Record<string, ErrorDefinition>;

export const ERROR_CODES = {
  ...KERNEL_ERRORS,
  ...ACCESS_ERRORS,
  ...NETWORK_ERRORS,
  ...SHIPMENTS_ERRORS,
  ...MARKETPLACE_ERRORS,
  ...MONEY_ERRORS,
  ...CUSTODY_ERRORS,
} as const satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERROR_CODES;

export function isErrorCode(value: string): value is ErrorCode {
  return Object.hasOwn(ERROR_CODES, value);
}

/** The `type` member of a problem+json body (RFC 9457). */
export const problemType = (code: ErrorCode): string => `urn:goparcel:problem:${code}`;

/** One validation issue: where and which rule; never the input value (spike report §5). */
export interface ProblemIssue {
  readonly path: string;
  readonly code: string;
}

/** Body of every error response (`Content-Type: application/problem+json`). */
export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: ErrorCode;
  readonly requestId: string | null;
  readonly errors?: readonly ProblemIssue[];
  /** Safe, non-personal extension members listed with the code (e.g. `restrictionReasons`). */
  readonly [extension: string]: unknown;
}

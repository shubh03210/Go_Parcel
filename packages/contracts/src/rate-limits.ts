// Application rate limits (architecture §10.4; platform spec §7.5). Each module specification adds its own
// buckets (OTP, code entry, recipient token) here with its task.

export interface RateLimit {
  /** Burst size (tokens in a full bucket). */
  readonly capacity: number;
  /** Tokens added per second. */
  readonly refillPerSecond: number;
}

/**
 * Generic limit for every authenticated mutation (NFR-SEC-05), bucket `write:<actor_type>:<actor_id>`.
 * 30 burst, 1 per second [PROPOSED, OP-6]: tune before Stage P from real traffic.
 */
export const WRITE_RATE_LIMIT = { capacity: 30, refillPerSecond: 1 } as const satisfies RateLimit;

const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;

/** `count` tokens per `seconds`, refilled evenly. */
const per = (count: number, seconds: number): RateLimit => ({
  capacity: count,
  refillPerSecond: count / seconds,
});

/**
 * OTP send budgets of platform `messaging` (architecture §8.1; platform spec §14.6, OP-11) [PROPOSED; tune
 * before Stage P]. The per-number budget reads `CFG-OTP-RATE-LIMIT`. IP, device and number prefix are taken by
 * `messaging.otpBudget.take()`; the global daily budget inside `sendAuthCode`, by stage.
 */
export const OTP_BUDGETS = {
  /** `otp:ip:<blindIndex(RATE_LIMIT, ip)>`: 60 per hour (mobile carriers put many users behind one IP). */
  ip: per(60, HOUR_SECONDS),
  /** `otp:device:<device hash>`: 10 per hour. */
  device: per(10, HOUR_SECONDS),
  /** `otp:prefix:<blindIndex(RATE_LIMIT, first 5 national digits)>`: 200 per day. */
  prefix: per(200, DAY_SECONDS),
  /** `otp:global`: 3 000 per day in pilot, 300 in alpha. */
  global: { pilot: per(3_000, DAY_SECONDS), alpha: per(300, DAY_SECONDS) },
} as const;

/**
 * `otp-verify:ip:<blindIndex(RATE_LIMIT, ip)>` (access spec §4.6, OP-11): 30 per 10 minutes [PROPOSED] on
 * `POST /auth/otp/verify` and `POST /admin/auth/verify`.
 */
export const OTP_VERIFY_IP_RATE_LIMIT = per(30, 10 * 60);

/**
 * `refresh:ip:<blindIndex(RATE_LIMIT, ip)>` (access spec §4.6): 120 per hour [PROPOSED] on both refresh routes
 * (`POST /auth/refresh`, `POST /admin/auth/refresh`).
 */
export const REFRESH_IP_RATE_LIMIT = per(120, HOUR_SECONDS);

/**
 * `totp:staff:<staff_user_id>` (access spec §4.6): 5 TOTP checks per 15 minutes [PROPOSED] on
 * `POST /admin/auth/verify` and `POST /admin/auth/totp-enrolment`.
 */
export const TOTP_STAFF_RATE_LIMIT = per(5, 15 * 60);

/**
 * `selfie:step:<challengeId>` (access spec §4.6): 3 selfie starts per step token [PROPOSED] on
 * `POST /auth/recovery/selfie` (`START`). The token lives 10 minutes; the bucket refills over a day, so a token
 * never gets more than three.
 */
export const SELFIE_STEP_RATE_LIMIT = per(3, DAY_SECONDS);

/** `kyc:user:<user_id>` (access spec §4.6): 10 KYC sessions per day [PROPOSED] on `POST /kyc/sessions`. */
export const KYC_SESSION_USER_RATE_LIMIT = per(10, DAY_SECONDS);

/**
 * `train-schedule:user:<user_id>` (network spec §10.1): 20 schedule look-ups per minute [PROPOSED] on
 * `GET /trains/{number}/schedule` (each one may call the train-data provider).
 */
export const TRAIN_SCHEDULE_RATE_LIMIT = per(20, 60);

/**
 * `estimate:user:<user_id>` (shipments spec §9): 60 draft estimates per minute [PROPOSED] on
 * `GET /shipments/{id}/estimate` (the form asks again as the sender changes cities or size).
 */
export const ESTIMATE_RATE_LIMIT = per(60, 60);

/**
 * `match:user:<user_id>` (marketplace spec §13.1, §19): 60 match-list reads per minute [PROPOSED] on
 * `GET /shipments/{id}/matches` and `GET /trips/{id}/open-parcels` (one bucket for both lists).
 */
export const MATCH_RATE_LIMIT = per(60, 60);

/**
 * `checkout:booking:<booking_id>` (money spec §6.1, §16; P5-04): 10 checkout starts per booking per hour [PROPOSED] on
 * `POST /bookings/{id}/payments`.
 */
export const CHECKOUT_RATE_LIMIT = per(10, HOUR_SECONDS);

/**
 * `dues-link:user:<user_id>` (money spec §10.3, §15; P5-07): 10 dues payment-link requests per user per hour [PROPOSED]
 * on `POST /me/dues/payment-link`.
 */
export const DUES_LINK_RATE_LIMIT = per(10, HOUR_SECONDS);

/**
 * `beneficiary:user:<user_id>` (money spec §12.1, §23; P5-08): 5 payout-account starts per user per day [PROPOSED] on
 * `POST /me/beneficiaries` (validation can cost money).
 */
export const BENEFICIARY_RATE_LIMIT = per(5, DAY_SECONDS);

/**
 * `handover:delivery:<delivery_id>` (custody spec §14, §20 [PROPOSED]; P6-03): 20 handover submissions per delivery per
 * 10 minutes on `POST /deliveries/{id}/pickup | deliver | return-handover`, on top of the per-stage attempt limit.
 */
export const HANDOVER_SUBMIT_RATE_LIMIT = per(20, 10 * 60);

/**
 * `code-display:user:<user_id>` (custody spec §14, §20 [PROPOSED]; P6-03): 30 code displays per viewer per hour on
 * `GET /deliveries/{id}/codes/{stage}`.
 */
export const CODE_DISPLAY_RATE_LIMIT = per(30, HOUR_SECONDS);

/**
 * `evidence:delivery:<delivery_id>` (custody spec §9.2, §14, §20 [PROPOSED]; P6-06): 20 evidence upload requests per
 * delivery per hour on `POST /deliveries/{id}/evidence`.
 */
export const EVIDENCE_RATE_LIMIT = per(20, HOUR_SECONDS);

/**
 * `recipient-token:ip:<blindIndex(RATE_LIMIT, ip)>` (custody spec §10, §14, §20 [PROPOSED]; arch §9.3 step 6; P6-07):
 * 30 recipient-token resolutions per client IP per minute on every `/recipient/{token}` route, before the token is
 * looked up (token enumeration).
 */
export const RECIPIENT_TOKEN_RATE_LIMIT = per(30, 60);

/**
 * `recipient-report:delivery:<delivery_id>` (custody spec §10.6, §14, §20 [PROPOSED]; P6-07): 5 recipient reports per
 * delivery per day on `POST /recipient/{token}/report`.
 */
export const RECIPIENT_REPORT_RATE_LIMIT = per(5, DAY_SECONDS);

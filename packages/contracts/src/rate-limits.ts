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

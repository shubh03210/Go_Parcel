// Kernel `rate-limit` (architecture §10.4; platform spec §7.5; NFR-SEC-05): token buckets in
// plt_rate_limit_bucket, one upsert per check. Each check runs in its own short transaction before the
// command, so a command that is refused afterwards has still spent its token. Bucket keys are built only from
// ids and `crypto.blindIndex('RATE_LIMIT', …)` values, never from raw personal data (schema §8.6).
import type { RateLimit } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';
import { DomainError } from '../errors/domain-error.js';

// $1 key, $2 capacity, $3 refill per second, $4 cost, $5 now. No row returned → not enough tokens.
const take = defineSql<[string, number, number, number, Date], { tokens: number }>(`
  INSERT INTO app.plt_rate_limit_bucket (bucket_key, tokens, refilled_at)
  VALUES ($1, $2::float8 - $4::float8, $5::timestamptz)
  ON CONFLICT (bucket_key) DO UPDATE
    SET tokens = LEAST($2::float8, plt_rate_limit_bucket.tokens
                 + EXTRACT(EPOCH FROM ($5::timestamptz - plt_rate_limit_bucket.refilled_at))::float8 * $3::float8)
                 - $4::float8,
        refilled_at = $5::timestamptz
    WHERE LEAST($2::float8, plt_rate_limit_bucket.tokens
          + EXTRACT(EPOCH FROM ($5::timestamptz - plt_rate_limit_bucket.refilled_at))::float8 * $3::float8)
          >= $4::float8
  RETURNING tokens`);

const peek = defineSql<[string], { tokens: number; refilled_at: Date }>(`
  SELECT tokens, refilled_at FROM app.plt_rate_limit_bucket WHERE bucket_key = $1`);

@Injectable()
export class RateLimiter {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Takes `cost` tokens or throws `429 RATE_LIMITED` with `retryAfterSeconds`. */
  async take(bucketKey: string, limit: RateLimit, cost = 1): Promise<void> {
    if (this.db.inTransaction()) {
      throw new Error('rateLimit.take runs in its own transaction, before the command');
    }
    if (!(limit.refillPerSecond > 0) || !(cost > 0) || cost > limit.capacity) {
      throw new Error(`invalid rate limit for ${bucketKey.split(':')[0] ?? 'bucket'}`);
    }
    const now = this.clock.now();
    const rows = await this.db.tx(() =>
      this.db.query(take, bucketKey, limit.capacity, limit.refillPerSecond, cost, now),
    );
    if (rows.length > 0) return;

    // Refused: tell the caller when enough tokens will be back (at least 1 s).
    const [bucket] = await this.db.query(peek, bucketKey);
    const elapsed =
      bucket === undefined ? 0 : Math.max(0, now.getTime() - bucket.refilled_at.getTime());
    const available =
      bucket === undefined
        ? limit.capacity
        : Math.min(limit.capacity, bucket.tokens + (elapsed / 1000) * limit.refillPerSecond);
    const retryAfterSeconds = Math.max(1, Math.ceil((cost - available) / limit.refillPerSecond));
    throw new DomainError('RATE_LIMITED', { retryAfterSeconds });
  }
}

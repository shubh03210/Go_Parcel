// OTP verify core (access spec §4.2; AUTH-002; arch §8.1; schema §3.1, §1.3a): the single atomic consume, the
// one read that decides the error, and the after-rollback hook that counts a wrong code even though the request
// fails. What a verified LOGIN leads to (account, session, §4.3) is `Login` (P2-04); recycled numbers are P2-08.
import { OTP_VERIFY_IP_RATE_LIMIT, type OtpPurpose } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { validate as isUuid } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Idempotency } from '../../../platform/idempotency/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import {
  challengeState,
  consumeChallenge,
  countWrongAttempt,
} from '../infrastructure/otp-challenge.sql.js';

const CODE = /^\d{6}$/;

/** Purposes of `POST /auth/otp/verify` (§4.2). */
export const USER_VERIFY_PURPOSES = [
  'LOGIN',
  'RECOVERY',
  'PHONE_CHANGE',
] as const satisfies readonly OtpPurpose[];

export interface ConsumeOtpInput {
  readonly challengeId: string;
  readonly code: string;
  /** Purposes this verify path accepts (§4.2). */
  readonly purposes: readonly OtpPurpose[];
  /** Contract `access.otp.consume`: the challenge must also be this user's, for this context (§4.2). */
  readonly owner?: { readonly userId: string; readonly contextRef: string | null } | undefined;
}

/** A consumed challenge (the `RETURNING` of the consume). */
export interface ConsumedOtp {
  readonly challengeId: string;
  readonly phoneHmac: Buffer;
  readonly purpose: OtpPurpose;
  readonly userId: string | null;
  readonly contextRef: string | null;
}

@Injectable()
export class OtpVerifier {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly rateLimiter: RateLimiter,
    private readonly idempotency: Idempotency,
  ) {}

  /**
   * `otp-verify:ip:<ip_hmac>` (§4.6), taken in its own short transaction before the verify (platform spec §7.5).
   * Used by `POST /auth/otp/verify` (P2-04) and `POST /admin/auth/verify` (P2-05).
   */
  async takeVerifyLimit(ip: string): Promise<void> {
    const ipHmac = this.crypto.blindIndex('RATE_LIMIT', ip).toString('hex');
    await this.rateLimiter.take(`otp-verify:ip:${ipHmac}`, OTP_VERIFY_IP_RATE_LIMIT);
  }

  /**
   * For an idempotency-exempt verify route: runs `work` (which calls `consume`) in one transaction with the
   * kernel savepoint, so a wrong code is counted even though the request fails (§4.2; platform spec §4.2).
   */
  verifyExempt<T>(work: () => Promise<T>): Promise<T> {
    return this.idempotency.runExempt(work);
  }

  /**
   * The atomic consume (§4.2). Must run inside a transaction with after-rollback hooks: an idempotent request
   * (contract callers) or `verifyExempt` (the public verify routes). Errors: `OTP_INVALID` (unknown, other
   * purpose or owner, superseded, or a wrong code with `attemptsLeft`), `OTP_EXPIRED`, `OTP_ALREADY_USED`,
   * `OTP_LOCKED`.
   */
  async consume(input: ConsumeOtpInput): Promise<ConsumedOtp> {
    if (!this.db.inTransaction()) throw new Error('OTP consume runs inside a transaction');
    if (!isUuid(input.challengeId) || !CODE.test(input.code)) {
      throw new DomainError('OTP_INVALID');
    }
    const challengeId = input.challengeId.toLowerCase();
    const now = this.clock.now();
    const [row] = await this.db.query(
      consumeChallenge,
      challengeId,
      [...input.purposes],
      now,
      this.crypto.otpHash(input.code, challengeId),
      input.owner !== undefined,
      input.owner?.userId ?? null,
      input.owner?.contextRef ?? null,
    );
    if (row !== undefined) {
      return {
        challengeId: row.id,
        phoneHmac: Buffer.from(row.phone_hmac),
        purpose: row.purpose as OtpPurpose,
        userId: row.user_id,
        contextRef: row.context_ref,
      };
    }

    // No row: one read decides the error (§4.2).
    const [state] = await this.db.query(challengeState, challengeId);
    const visible =
      state !== undefined &&
      (input.purposes as readonly string[]).includes(state.purpose) &&
      (input.owner === undefined ||
        (state.user_id === input.owner.userId && state.context_ref === input.owner.contextRef));
    if (!visible || state.superseded_at !== null) throw new DomainError('OTP_INVALID');
    if (state.expires_at.getTime() <= now.getTime()) throw new DomainError('OTP_EXPIRED');
    if (state.consumed_at !== null) throw new DomainError('OTP_ALREADY_USED');
    if (state.locked_at !== null || state.attempts >= state.max_attempts) {
      throw new DomainError('OTP_LOCKED');
    }

    // A wrong code: counted after the rollback, so the count survives the 4xx (schema §1.3a).
    Idempotency.afterRollback(async () => {
      await this.db.execute(countWrongAttempt, challengeId, now);
    });
    const attemptsLeft = state.max_attempts - (state.attempts + 1);
    if (attemptsLeft <= 0) throw new DomainError('OTP_LOCKED');
    throw new DomainError('OTP_INVALID', { attemptsLeft });
  }
}

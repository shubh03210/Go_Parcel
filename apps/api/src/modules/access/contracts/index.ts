// Contracts `access` offers to other modules (access spec §14; architecture §6.2). The only files of this
// module another module may import.
import {
  LANGUAGES,
  type Language,
  type OtpPurpose,
  type SessionRevokeReason,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { type IssuedOtp, OtpIssuer } from '../application/otp-issuer.js';
import { OtpVerifier } from '../application/otp-verifier.js';
import { type SessionSubject, Sessions } from '../application/sessions.js';
import { userContact } from '../infrastructure/otp-challenge.sql.js';

export type { IssuedOtp } from '../application/otp-issuer.js';
export type { SessionSubject } from '../application/sessions.js';

/** Purposes other modules request through `access.otp.*` (access spec §4.4): money P5, backoffice P9-06, custody P6. */
export const CONTRACT_OTP_PURPOSES = [
  'BENEFICIARY_CHANGE',
  'DELETION',
  'CODE_REGEN',
] as const satisfies readonly OtpPurpose[];
export type ContractOtpPurpose = (typeof CONTRACT_OTP_PURPOSES)[number];

/** `access.otp.issue` / `access.otp.consume` (access spec §4.4, §14): an OTP to the user's own number. */
@Injectable()
export class AccessOtp {
  constructor(
    private readonly issuer: OtpIssuer,
    private readonly verifier: OtpVerifier,
    private readonly db: Db,
    private readonly crypto: Crypto,
  ) {}

  /**
   * Creates a challenge for `userId` and sends the code to the user's own number by WhatsApp (§4.1, §4.5).
   * Called **outside** a transaction: the code is sent after the challenge commits (platform spec §14.2).
   * Errors: `RATE_LIMITED` (budgets or resend cooldown), `OTP_NOT_SENT`, `NOT_FOUND` (no such user or number).
   */
  async issue(
    userId: string,
    purpose: ContractOtpPurpose,
    contextRef: string | null,
  ): Promise<IssuedOtp> {
    assertContractPurpose(purpose);
    const [user] = await this.db.query(userContact, userId);
    if (user?.phone_enc === null || user?.phone_enc === undefined) {
      throw new DomainError('NOT_FOUND');
    }
    const phone = (
      await this.crypto.decrypt(Buffer.from(user.phone_enc), `idn_user.phone_enc:${userId}`)
    ).toString('utf8');
    const language: Language =
      user.language !== null && (LANGUAGES as readonly string[]).includes(user.language)
        ? (user.language as Language)
        : 'en';
    return this.issuer.issue({ phone, purpose, language, userId, contextRef });
  }

  /**
   * Consumes the challenge on the caller's transaction (`db.tx` joins), inside the caller's idempotent request,
   * whose after-rollback hooks count a wrong code (§4.2). The challenge must be the user's, for this purpose and
   * context. Errors: `OTP_INVALID` (with `attemptsLeft` for a wrong code), `OTP_EXPIRED`, `OTP_ALREADY_USED`,
   * `OTP_LOCKED`.
   */
  async consume(
    challengeId: string,
    code: string,
    purpose: ContractOtpPurpose,
    userId: string,
    contextRef: string | null,
  ): Promise<void> {
    assertContractPurpose(purpose);
    await this.verifier.consume({
      challengeId,
      code,
      purposes: [purpose],
      owner: { userId, contextRef },
    });
  }
}

/**
 * Session revocation for the access commands of later tasks and other modules (access spec §5.3, §14): suspension
 * (`SUSPENDED`, P2-08), phone change (`PHONE_CHANGE`) and recovery (`RECOVERY`, P2-08), staff role removal
 * (`ADMIN`, P2-05).
 */
@Injectable()
export class AccessSessions {
  constructor(private readonly sessions: Sessions) {}

  /**
   * Revokes every open session of the subject with `reason`, on the caller's transaction (`db.tx` joins).
   * Requests on this process are refused at once; on other API processes within 30 s for users (arch §8.1,
   * access spec OP-24), at once for staff. Returns the number of sessions revoked.
   */
  revokeAll(
    subject: SessionSubject,
    reason: Exclude<SessionRevokeReason, 'LOGOUT' | 'LOGOUT_ALL' | 'REUSE'>,
  ): Promise<number> {
    return this.sessions.revokeAll(subject, reason);
  }
}

function assertContractPurpose(purpose: string): void {
  if (!(CONTRACT_OTP_PURPOSES as readonly string[]).includes(purpose)) {
    throw new Error(`access.otp: ${purpose} is not a contract purpose`);
  }
}

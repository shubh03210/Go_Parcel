// Recovery and phone change, and the selfie step (access spec §9.1, §9.3, §11.1; AUTH-004, PD-13, PD-45; OP-9,
// OP-10):
// - `POST /auth/phone-change`: a `RECOVERY` code to the new number for a logged-out caller who names the old
//   number (the challenge carries the old account, or NULL when there is none — the response is the same), or a
//   `PHONE_CHANGE` code for the signed-in caller. The challenge's `context_ref` is the new number's blind index.
// - `POST /auth/recovery/selfie` with the step token of the verify: `START` (a re-match session, at most
//   SELFIE_STEP_RATE_LIMIT per token) and one `SUBMIT`. A match signs in (recycled number) or replaces the number
//   (recovery, phone change: `phone_changed_at`, every session revoked, KYC unchanged); a mismatch changes nothing
//   but the attempt, emits `access.recovery.rematch_failed { NO_MATCH }` and answers `SELFIE_MISMATCH`.
import {
  LANGUAGES,
  type Language,
  normalizePhoneE164,
  type PhoneChangeRequest,
  SELFIE_STEP_PURPOSES,
  SELFIE_STEP_RATE_LIMIT,
  type SelfieStepPurpose,
  type SelfieStubOutcome,
  WRITE_RATE_LIMIT,
} from '@goparcel/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { Clock } from '../../../platform/clock/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db, sqlStateOf } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import { accountById, accountByPhone } from '../infrastructure/account.sql.js';
import { kycAttemptById } from '../infrastructure/kyc.sql.js';
import { userContact } from '../infrastructure/otp-challenge.sql.js';
import {
  otherAccountOnPhone,
  rematchAttemptBySessionRef,
  replacePhone,
  stepAttempts,
  stepChallenge,
  type StepChallengeRow,
} from '../infrastructure/recovery.sql.js';
import { StubKycAdapter } from '../infrastructure/stub-kyc-adapter.js';
import { Kyc } from './kyc.js';
import { KycProvider } from './kyc-provider.js';
import { type LoginResult, Login, requireChangeable } from './login.js';
import { type IssuedOtp, OtpIssuer } from './otp-issuer.js';
import { OtpVerifier } from './otp-verifier.js';
import { newPhoneContextRef, OTP_PURPOSE_OF_STEP, stepContextRef } from './recovery-rules.js';
import { type ClientMeta, Sessions } from './sessions.js';
import { type StepClaims, Tokens } from './tokens.js';

const UNIQUE_VIOLATION = '23505';

/** Where the request came from, as blind indexes (§4.6). */
export interface RequestOrigin {
  readonly ipHmac: Buffer;
  readonly deviceHash: Buffer;
}

/** What a `SUBMIT` led to (the `result` of the response). */
export type SelfieOutcome =
  ({ readonly result: 'SESSION' } & LoginResult) | { readonly result: 'PHONE_CHANGED' };

type SubmitWork = SelfieOutcome | { readonly result: 'MISMATCH' };

interface SelfieClaims extends StepClaims {
  readonly purpose: SelfieStepPurpose;
}

@Injectable()
export class Recovery {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly outbox: Outbox,
    private readonly rateLimiter: RateLimiter,
    private readonly issuer: OtpIssuer,
    private readonly verifier: OtpVerifier,
    private readonly sessions: Sessions,
    private readonly tokens: Tokens,
    private readonly login: Login,
    private readonly kyc: Kyc,
    @Inject(KycProvider) private readonly provider: KycProvider,
  ) {}

  /**
   * `POST /auth/phone-change` (§9.3 step 1). `userId` is the signed-in caller, or null when logged out. Errors:
   * `VALIDATION_FAILED` (`oldPhone` required or not allowed; the same number), `ACCOUNT_SUSPENDED` / `FORBIDDEN`
   * (signed in, not ACTIVE or RESTRICTED), `RATE_LIMITED`, `OTP_NOT_SENT`.
   */
  async requestPhoneChange(
    request: PhoneChangeRequest,
    userId: string | null,
    origin: RequestOrigin,
  ): Promise<IssuedOtp> {
    const newPhone = normalizePhoneE164(request.newPhone);
    const newHmac = this.crypto.blindIndex('PHONE', newPhone);
    const common = {
      phone: newPhone,
      contextRef: newPhoneContextRef(newHmac),
      ipHmac: origin.ipHmac,
      deviceHash: origin.deviceHash,
    };

    if (userId !== null) {
      if (request.oldPhone !== undefined) invalid('oldPhone', 'not_allowed');
      await this.rateLimiter.take(`write:USER:${userId}`, WRITE_RATE_LIMIT);
      const [account] = await this.db.query(accountById, userId);
      if (account === undefined) throw new DomainError('UNAUTHENTICATED');
      requireChangeable(account.status);
      if (
        account.phone_hmac !== null &&
        this.crypto.safeEqual(Buffer.from(account.phone_hmac), newHmac)
      ) {
        invalid('newPhone', 'same_as_current');
      }
      const [contact] = await this.db.query(userContact, userId);
      return this.issuer.issue({
        ...common,
        purpose: 'PHONE_CHANGE',
        language: knownLanguage(contact?.language ?? null, request.language),
        userId,
      });
    }

    // Logged out (OP-10): the old number finds the account; an unknown one gets the same answer and a code, and
    // ends on the support page after the verify.
    if (request.oldPhone === undefined) invalid('oldPhone', 'required');
    const oldPhone = normalizePhoneE164(request.oldPhone);
    if (oldPhone === newPhone) invalid('newPhone', 'same_as_old');
    const [account] = await this.db.query(
      accountByPhone,
      this.crypto.blindIndex('PHONE', oldPhone),
    );
    return this.issuer.issue({
      ...common,
      purpose: 'RECOVERY',
      language: request.language,
      userId: account?.id ?? null,
    });
  }

  /** `START` (§9.1, §9.3 step 3): a re-match session against the face reference. */
  async startSelfie(stepToken: string, ip: string): Promise<{ provider: { url: string } }> {
    const claims = await this.claimsOf(stepToken);
    await this.verifier.takeVerifyLimit(ip);
    await this.rateLimiter.take(`selfie:step:${claims.chal}`, SELFIE_STEP_RATE_LIMIT);
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'idn_user', keys: [claims.sub] }]);
      await this.openStep(claims);
      const started = await this.kyc.startRematch(
        claims.sub,
        claims.purpose,
        stepContextRef(claims.chal),
      );
      return { provider: started.provider };
    });
  }

  /**
   * `SUBMIT` (§9.1, §9.3): the re-match result, once per step token. A mismatch commits the failed attempt and the
   * event before `SELFIE_MISMATCH` is thrown.
   */
  async submitSelfie(
    input: {
      readonly stepToken: string;
      readonly providerSessionRef: string;
      readonly phone?: string | undefined;
    },
    meta: ClientMeta,
  ): Promise<SelfieOutcome> {
    const claims = await this.claimsOf(input.stepToken);
    await this.verifier.takeVerifyLimit(meta.ip);
    const changesPhone = claims.purpose !== 'RECYCLED_REMATCH';
    let newPhone: string | undefined;
    if (changesPhone) {
      if (input.phone === undefined) invalid('phone', 'required');
      newPhone = normalizePhoneE164(input.phone);
    }

    const outcome = await this.db.tx(async (): Promise<SubmitWork> => {
      // §2.4: user(update) → kyc_record(share) → sessions. The user lock also serialises two SUBMITs of one token.
      await this.db.lockSet([
        { table: 'idn_user', keys: [claims.sub] },
        ...(changesPhone
          ? [{ table: 'kyc_record', keys: [claims.sub], mode: 'share' as const }]
          : []),
      ]);
      const challenge = await this.openStep(claims);
      const challengeHmac = Buffer.from(challenge.phone_hmac);
      if (newPhone !== undefined) {
        if (!this.crypto.safeEqual(this.crypto.blindIndex('PHONE', newPhone), challengeHmac)) {
          invalid('phone', 'mismatch');
        }
      }
      const [attempt] = await this.db.query(rematchAttemptBySessionRef, input.providerSessionRef);
      if (
        attempt === undefined ||
        attempt.user_id !== claims.sub ||
        attempt.purpose !== claims.purpose ||
        attempt.context_ref !== stepContextRef(claims.chal)
      ) {
        throw new DomainError('NOT_FOUND');
      }
      const account = await this.login.accountById(claims.sub);
      if (account === undefined) throw new DomainError('UNAUTHENTICATED');
      if (claims.purpose === 'PHONE_CHANGE_REMATCH') requireChangeable(account.status);

      const result = await this.kyc.submitRematch(attempt.id, input.providerSessionRef);
      if (!result.matched) {
        await this.outbox.emit({
          name: 'access.recovery.rematch_failed',
          aggregateType: 'idn_user',
          aggregateId: claims.sub,
          payload: {
            userId: claims.sub,
            kycAttemptId: attempt.id,
            purpose: claims.purpose,
            cause: 'NO_MATCH',
          },
        });
        return { result: 'MISMATCH' };
      }

      if (newPhone === undefined) {
        // Recycled number (§9.1): the account must still be on the number the code was sent to.
        const accountHmac = account.phone_hmac === null ? null : Buffer.from(account.phone_hmac);
        if (accountHmac === null || !this.crypto.safeEqual(accountHmac, challengeHmac)) {
          throw new DomainError('UNAUTHENTICATED');
        }
        return { result: 'SESSION', ...(await this.login.sessionFor(account, meta)) };
      }
      await this.changePhone(claims, newPhone, challengeHmac);
      return { result: 'PHONE_CHANGED' };
    });
    if (outcome.result === 'MISMATCH') throw new DomainError('SELFIE_MISMATCH');
    return outcome;
  }

  /**
   * Stage A only (§8.1, OP-16): the outcome a tester picked on the selfie stub panel for an open re-match attempt of
   * the step token; returns the provider session to SUBMIT. `NOT_FOUND` for an attempt of another step or a
   * finished one.
   */
  async chooseStubSelfie(
    stepToken: string,
    attemptId: string,
    outcome: SelfieStubOutcome,
  ): Promise<{ providerSessionRef: string }> {
    const stub = this.provider;
    if (!(stub instanceof StubKycAdapter)) throw new DomainError('NOT_FOUND');
    const claims = await this.claimsOf(stepToken);
    const [attempt] = await this.db.query(kycAttemptById, attemptId);
    if (
      attempt === undefined ||
      attempt.user_id !== claims.sub ||
      attempt.purpose !== claims.purpose ||
      attempt.context_ref !== stepContextRef(claims.chal) ||
      attempt.provider_session_ref === null ||
      (attempt.status !== 'STARTED' && attempt.status !== 'SUBMITTED')
    ) {
      throw new DomainError('NOT_FOUND');
    }
    stub.chooseRematch(attempt.provider_session_ref, outcome === 'MATCH');
    return { providerSessionRef: attempt.provider_session_ref };
  }

  /**
   * The match of a recovery or phone change (§9.3): the new number must still be free, then `phone_enc`,
   * `phone_hmac`, `phone_last4` and `phone_changed_at` are replaced and every session is revoked (`RECOVERY` /
   * `PHONE_CHANGE`). The KYC record is not touched (PD-45).
   */
  private async changePhone(claims: SelfieClaims, phone: string, phoneHmac: Buffer): Promise<void> {
    const [other] = await this.db.query(otherAccountOnPhone, phoneHmac, claims.sub);
    if (other !== undefined) throw new DomainError('PHONE_IN_USE');
    const now = this.clock.now();
    try {
      await this.db.execute(
        replacePhone,
        claims.sub,
        now,
        await this.crypto.encrypt(Buffer.from(phone, 'utf8'), `idn_user.phone_enc:${claims.sub}`),
        phoneHmac,
        phone.slice(-4),
      );
    } catch (error) {
      // Another account took the number between the check and the update (partial unique index).
      if (sqlStateOf(error) === UNIQUE_VIOLATION) throw new DomainError('PHONE_IN_USE');
      throw error;
    }
    await this.sessions.revokeAll(
      { type: 'USER', id: claims.sub },
      claims.purpose === 'RECOVERY_REMATCH' ? 'RECOVERY' : 'PHONE_CHANGE',
    );
  }

  /** A valid selfie step token, or `UNAUTHENTICATED`. */
  private async claimsOf(stepToken: string): Promise<SelfieClaims> {
    const claims = await this.tokens.verifyStep(stepToken, SELFIE_STEP_PURPOSES);
    if (claims === null) throw new DomainError('UNAUTHENTICATED');
    return claims as SelfieClaims;
  }

  /**
   * The step is still open (§9.1 "one SUBMIT per step token"): its challenge was consumed for this purpose (and, for
   * recovery and phone change, for this account and a new number), and no re-match attempt of the token has a
   * result yet. Otherwise `UNAUTHENTICATED`. Runs under the user lock.
   */
  private async openStep(claims: SelfieClaims): Promise<StepChallengeRow> {
    const [challenge] = await this.db.query(stepChallenge, claims.chal);
    if (
      challenge === undefined ||
      challenge.consumed_at === null ||
      challenge.purpose !== OTP_PURPOSE_OF_STEP[claims.purpose]
    ) {
      throw new DomainError('UNAUTHENTICATED');
    }
    if (
      claims.purpose !== 'RECYCLED_REMATCH' &&
      (challenge.user_id !== claims.sub ||
        challenge.context_ref !== newPhoneContextRef(Buffer.from(challenge.phone_hmac)))
    ) {
      throw new DomainError('UNAUTHENTICATED');
    }
    const attempts = await this.db.query(stepAttempts, stepContextRef(claims.chal));
    if (attempts.some((a) => a.status === 'PASSED' || a.status === 'FAILED')) {
      throw new DomainError('UNAUTHENTICATED');
    }
    return challenge;
  }
}

function invalid(path: string, code: string): never {
  throw new DomainError('VALIDATION_FAILED', { errors: [{ path, code }] });
}

function knownLanguage(stored: string | null, requested: Language): Language {
  return stored !== null && (LANGUAGES as readonly string[]).includes(stored)
    ? (stored as Language)
    : requested;
}

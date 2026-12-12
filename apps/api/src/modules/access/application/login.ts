// `POST /auth/otp/verify` (access spec §4.2, §4.3, §7.3, §9, §11.1; AUTH-002, AUTH-004; schema §3.1): the atomic
// consume, then the result of the verify:
// - LOGIN: the account rows for a new number (with the consent versions sent); a session for an existing account
//   (SUSPENDED included: the status guard limits it, §11.3); for an account inactive longer than
//   CFG-RECYCLED-NUMBER-DAYS (PD-13, PD-42), the selfie step when a KYC face reference exists (§9.1), else the
//   PD-42 reset in the same transaction and a session with `needsProfile` (§9.2).
// - RECOVERY, PHONE_CHANGE (§9.3): the selfie step, or `SUPPORT_NEEDED` when there is no account (OP-10) or no KYC
//   face reference (`access.recovery.rematch_failed { NO_KYC_ON_FILE }`); `PHONE_IN_USE` when the new number
//   belongs to another account.
import {
  type LegalDocumentKind,
  normalizePhoneE164,
  type OtpVerifyRequest,
  type SelfieStepPurpose,
  USER_STATUSES,
  type UserStatus,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import {
  accountById,
  accountByPhone,
  insertConsent,
  insertKycRecord,
  insertProfile,
  insertUser,
  insertUserStateEvent,
  latestConsents,
  type LoginAccountRow,
} from '../infrastructure/account.sql.js';
import {
  deleteSavedRecipients,
  otherAccountOnPhone,
  resetProfilePersonalData,
} from '../infrastructure/recovery.sql.js';
import { reconsentKinds } from './consents.js';
import { type ConsumedOtp, OtpVerifier, USER_VERIFY_PURPOSES } from './otp-verifier.js';
import { newPhoneContextRef } from './recovery-rules.js';
import { type ClientMeta, type OpenSession, Sessions } from './sessions.js';
import { Tokens } from './tokens.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface LoginResult {
  readonly session: OpenSession;
  readonly isNew: boolean;
  readonly needsProfile: boolean;
  readonly reconsent: readonly LegalDocumentKind[];
  readonly status: UserStatus;
}

/** What a verify leads to (§4.3, §9; the `result` of the response). */
export type VerifyOutcome =
  | ({ readonly result: 'SESSION' } & LoginResult)
  | { readonly result: 'SELFIE_REQUIRED'; readonly stepToken: string }
  | { readonly result: 'SUPPORT_NEEDED' };

@Injectable()
export class Login {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly outbox: Outbox,
    private readonly verifier: OtpVerifier,
    private readonly sessions: Sessions,
    private readonly tokens: Tokens,
  ) {}

  /** The whole verify: rate limit, then consume and result in one exempt transaction (§4.2). */
  async verify(request: OtpVerifyRequest, meta: ClientMeta): Promise<VerifyOutcome> {
    await this.verifier.takeVerifyLimit(meta.ip);
    return this.verifier.verifyExempt(async (): Promise<VerifyOutcome> => {
      const consumed = await this.verifier.consume({
        challengeId: request.challengeId,
        code: request.code,
        purposes: USER_VERIFY_PURPOSES,
      });
      // The number must be the one the code was sent to (the challenge keeps only its blind index). A mismatch
      // rolls the consume back; it is not counted as a wrong code.
      const phone = normalizePhoneE164(request.phone);
      if (!this.crypto.safeEqual(this.crypto.blindIndex('PHONE', phone), consumed.phoneHmac)) {
        throw new DomainError('OTP_INVALID');
      }
      if (consumed.purpose === 'LOGIN') {
        return this.login(phone, consumed, request.consent, meta);
      }
      return this.recoveryResult(consumed);
    });
  }

  /** A session for an existing account (§4.3 "Otherwise"; §9.1 after a matching selfie). */
  async sessionFor(account: LoginAccountRow, meta: ClientMeta): Promise<LoginResult> {
    const session = await this.sessions.create({ type: 'USER', id: account.id }, meta);
    return {
      session,
      isNew: false,
      needsProfile: account.display_first_name === null,
      reconsent: await this.reconsent(account.id),
      status: statusOf(account.status),
    };
  }

  /** The live account for a session after the selfie step (§9.1), or undefined. */
  async accountById(userId: string): Promise<LoginAccountRow | undefined> {
    const [account] = await this.db.query(accountById, userId);
    return account;
  }

  /** Kinds to accept again (§7.3, OP-18): the same rule as `GET /me`. */
  async reconsent(userId: string): Promise<LegalDocumentKind[]> {
    return reconsentKinds(await this.db.query(latestConsents, userId));
  }

  private async login(
    phone: string,
    consumed: ConsumedOtp,
    consent: OtpVerifyRequest['consent'],
    meta: ClientMeta,
  ): Promise<VerifyOutcome> {
    const now = this.clock.now();
    const [existing] = await this.db.query(accountByPhone, consumed.phoneHmac);
    if (existing === undefined) {
      return {
        result: 'SESSION',
        ...(await this.signUp(phone, consumed.phoneHmac, consent, meta)),
      };
    }

    const recycledDays = await this.config.get('CFG-RECYCLED-NUMBER-DAYS');
    if (now.getTime() - existing.last_active_at.getTime() > recycledDays * DAY_MS) {
      // A recycled number (PD-13, PD-42): with KYC on file the new holder must match the selfie (§9.1) …
      if (existing.has_face_reference) {
        return this.selfieRequired(existing.id, 'RECYCLED_REMATCH', consumed.challengeId);
      }
      // … without it, the old holder's personal data is cleared before the session (§9.2).
      await this.resetPersonalData(existing.id);
      return {
        result: 'SESSION',
        ...(await this.sessionFor({ ...existing, display_first_name: null }, meta)),
      };
    }
    return { result: 'SESSION', ...(await this.sessionFor(existing, meta)) };
  }

  /**
   * PD-42 reset (§9.2), on the verify transaction: user(update) → profile → saved recipients (§2.4). The profile's
   * personal fields are cleared, the saved recipients deleted, and `access.user.personal_data_reset` emitted, so
   * shipments deletes the never-published drafts (P3, OP-22).
   */
  private async resetPersonalData(userId: string): Promise<void> {
    await this.db.lockSet([
      { table: 'idn_user', keys: [userId] },
      { table: 'usr_profile', keys: [userId] },
      { table: 'usr_saved_recipient', keys: [userId] },
    ]);
    const now = this.clock.now();
    await this.db.execute(resetProfilePersonalData, userId, now);
    await this.db.query(deleteSavedRecipients, userId);
    await this.outbox.emit({
      name: 'access.user.personal_data_reset',
      aggregateType: 'idn_user',
      aggregateId: userId,
      payload: { userId },
    });
  }

  /**
   * A verified `RECOVERY` or `PHONE_CHANGE` code (§9.3 step 2). The challenge's `user_id` is the account (NULL for an
   * unknown old number, OP-10) and its `context_ref` the new number's blind index.
   */
  private async recoveryResult(consumed: ConsumedOtp): Promise<VerifyOutcome> {
    if (consumed.contextRef !== newPhoneContextRef(consumed.phoneHmac)) {
      throw new Error(`${consumed.purpose} challenge ${consumed.challengeId} has a wrong context`);
    }
    const purpose: SelfieStepPurpose =
      consumed.purpose === 'RECOVERY' ? 'RECOVERY_REMATCH' : 'PHONE_CHANGE_REMATCH';
    // No account on the old number (or it was deleted since): the same support page, no case (OP-10).
    if (consumed.userId === null) return { result: 'SUPPORT_NEEDED' };
    const account = await this.accountById(consumed.userId);
    if (account === undefined) return { result: 'SUPPORT_NEEDED' };
    if (purpose === 'PHONE_CHANGE_REMATCH') requireChangeable(account.status);

    // The new number must be free (OP-10); checked again when the number changes (§9.3 "Match").
    const [other] = await this.db.query(otherAccountOnPhone, consumed.phoneHmac, account.id);
    if (other !== undefined) throw new DomainError('PHONE_IN_USE');

    if (!account.has_face_reference) {
      // AUTH-004 step 5: no KYC on file → support (backoffice opens a case from the event, P6).
      await this.outbox.emit({
        name: 'access.recovery.rematch_failed',
        aggregateType: 'idn_user',
        aggregateId: account.id,
        payload: { userId: account.id, purpose, cause: 'NO_KYC_ON_FILE' },
      });
      return { result: 'SUPPORT_NEEDED' };
    }
    return this.selfieRequired(account.id, purpose, consumed.challengeId);
  }

  private async selfieRequired(
    userId: string,
    purpose: SelfieStepPurpose,
    challengeId: string,
  ): Promise<VerifyOutcome> {
    const step = await this.tokens.signStep({ sub: userId, purpose, chal: challengeId });
    return { result: 'SELFIE_REQUIRED', stepToken: step.token };
  }

  /** Account rows for a new number (§2.1), with the consent versions shown on the login page (§7.3). */
  private async signUp(
    phone: string,
    phoneHmac: Buffer,
    consent: OtpVerifyRequest['consent'],
    meta: ClientMeta,
  ): Promise<LoginResult> {
    if (consent === undefined) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'consent', code: 'required' }],
      });
    }
    const now = this.clock.now();
    const userId = uuidv7({ msecs: now.getTime() });
    const [created] = await this.db.query(
      insertUser,
      userId,
      now,
      await this.crypto.encrypt(Buffer.from(phone, 'utf8'), `idn_user.phone_enc:${userId}`),
      phoneHmac,
      phone.slice(-4),
    );
    if (created === undefined) {
      // A concurrent verify for the same number created the account first: sign in to it.
      const [other] = await this.db.query(accountByPhone, phoneHmac);
      if (other === undefined) throw new Error('sign-up conflicted with no visible account');
      return this.sessionFor(other, meta);
    }
    await this.db.execute(insertProfile, userId, now);
    await this.db.execute(insertKycRecord, uuidv7({ msecs: now.getTime() }), userId, now);
    const ipHmac = this.crypto.blindIndex('RATE_LIMIT', meta.ip);
    for (const [kind, version] of [
      ['TERMS', consent.terms],
      ['PRIVACY', consent.privacy],
    ] as const) {
      await this.db.execute(
        insertConsent,
        uuidv7({ msecs: now.getTime() }),
        now,
        userId,
        kind,
        version,
        true,
        ipHmac,
      );
    }
    await this.db.execute(
      insertUserStateEvent,
      uuidv7({ msecs: now.getTime() }),
      now,
      userId,
      null,
      'ACTIVE',
      'SIGN_UP',
      'USER',
      userId,
      RequestContext.requestId() ?? 'none',
    );
    const session = await this.sessions.create({ type: 'USER', id: userId }, meta);
    return {
      session,
      isNew: true,
      needsProfile: true,
      reconsent: await this.reconsent(userId),
      status: 'ACTIVE',
    };
  }
}

/**
 * A signed-in phone change needs ACTIVE or RESTRICTED (§11.1, §11.3): SUSPENDED → `ACCOUNT_SUSPENDED`,
 * PENDING_DELETION → `FORBIDDEN`.
 */
export function requireChangeable(status: string): void {
  if (status === 'ACTIVE' || status === 'RESTRICTED') return;
  if (status === 'SUSPENDED') throw new DomainError('ACCOUNT_SUSPENDED');
  throw new DomainError('FORBIDDEN');
}

function statusOf(value: string): UserStatus {
  if (!(USER_STATUSES as readonly string[]).includes(value)) {
    throw new Error(`idn_user.status ${value} is not a known status`);
  }
  return value as UserStatus;
}

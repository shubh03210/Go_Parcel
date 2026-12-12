// `POST /auth/otp/verify` (access spec §4.2, §4.3, §7.3, §11.1; AUTH-002; schema §3.1): the atomic consume, then
// the result of a LOGIN verify — the account rows for a new number (with the consent versions sent), or a
// session for an existing account (SUSPENDED included: the status guard limits it, §11.3).
//
// Built in Plan P2-08, not here (seams below): the recycled-number branches of §4.3 (SELFIE_REQUIRED with a step
// token, and the PD-42 reset) and the results of RECOVERY and PHONE_CHANGE verifies (§9).
import {
  LEGAL_DOCUMENT_KINDS,
  LEGAL_DOCUMENTS,
  type LegalDocumentKind,
  normalizePhoneE164,
  type OtpVerifyRequest,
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
import { RequestContext } from '../../../platform/request/index.js';
import {
  accountByPhone,
  insertConsent,
  insertKycRecord,
  insertProfile,
  insertUser,
  insertUserStateEvent,
  latestConsents,
  type LoginAccountRow,
} from '../infrastructure/account.sql.js';
import { OtpVerifier, USER_VERIFY_PURPOSES } from './otp-verifier.js';
import { type ClientMeta, type OpenSession, Sessions } from './sessions.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Kinds every account must have accepted, whether or not a row exists (§7.3: TERMS and PRIVACY at sign-up). */
const ALWAYS_REQUIRED: readonly LegalDocumentKind[] = ['TERMS', 'PRIVACY'];

export interface LoginResult {
  readonly session: OpenSession;
  readonly isNew: boolean;
  readonly needsProfile: boolean;
  readonly reconsent: readonly LegalDocumentKind[];
  readonly status: UserStatus;
}

/**
 * Raised for a verify whose result is built in Plan P2-08. It is not a DomainError: the request fails with 500,
 * the whole transaction (the consume included) rolls back, and no session is issued.
 */
export class NotBuiltYetError extends Error {
  constructor(what: string) {
    super(`${what} is built in Plan P2-08`);
    this.name = 'NotBuiltYetError';
  }
}

@Injectable()
export class Login {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly verifier: OtpVerifier,
    private readonly sessions: Sessions,
  ) {}

  /** The whole verify: rate limit, then consume and result in one exempt transaction (§4.2). */
  async verify(request: OtpVerifyRequest, meta: ClientMeta): Promise<LoginResult> {
    await this.verifier.takeVerifyLimit(meta.ip);
    return this.verifier.verifyExempt(async () => {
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
      if (consumed.purpose !== 'LOGIN') {
        // Seam for P2-08: RECOVERY and PHONE_CHANGE results (§9.3). No route issues these challenges yet.
        throw new NotBuiltYetError(`the ${consumed.purpose} verify result`);
      }
      return this.login(phone, consumed.phoneHmac, request.consent, meta);
    });
  }

  private async login(
    phone: string,
    phoneHmac: Buffer,
    consent: OtpVerifyRequest['consent'],
    meta: ClientMeta,
  ): Promise<LoginResult> {
    const now = this.clock.now();
    const [existing] = await this.db.query(accountByPhone, phoneHmac);
    if (existing === undefined) return this.signUp(phone, phoneHmac, consent, meta);

    const recycledDays = await this.config.get('CFG-RECYCLED-NUMBER-DAYS');
    if (now.getTime() - existing.last_active_at.getTime() > recycledDays * DAY_MS) {
      // Seam for P2-08 (§4.3 rows 2–3, §9.1, §9.2): SELFIE_REQUIRED with a step token when a KYC face
      // reference exists, else the PD-42 reset before the session. Until then no session is issued.
      throw new NotBuiltYetError('login after CFG-RECYCLED-NUMBER-DAYS of inactivity');
    }
    return this.existingAccount(existing, meta);
  }

  private async existingAccount(account: LoginAccountRow, meta: ClientMeta): Promise<LoginResult> {
    const session = await this.sessions.create({ type: 'USER', id: account.id }, meta);
    return {
      session,
      isNew: false,
      needsProfile: account.display_first_name === null,
      reconsent: await this.reconsent(account.id),
      status: statusOf(account.status),
    };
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
      return this.existingAccount(other, meta);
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

  /**
   * Kinds to accept again (§7.3, OP-18): TERMS and PRIVACY when the latest accepted version is missing or below
   * `minimumAccepted`; WHATSAPP and KYC_PURPOSE only when the user accepted them and that version is now below
   * the minimum (a user who never opted in has nothing to re-accept).
   */
  async reconsent(userId: string): Promise<LegalDocumentKind[]> {
    const latest = new Map(
      (await this.db.query(latestConsents, userId)).map((row) => [row.kind, row]),
    );
    return LEGAL_DOCUMENT_KINDS.filter((kind) => {
      const row = latest.get(kind);
      const minimum = LEGAL_DOCUMENTS[kind].minimumAccepted;
      if (row === undefined || !row.accepted) return ALWAYS_REQUIRED.includes(kind);
      return row.version < minimum;
    });
  }
}

function statusOf(value: string): UserStatus {
  if (!(USER_STATUSES as readonly string[]).includes(value)) {
    throw new Error(`idn_user.status ${value} is not a known status`);
  }
  return value as UserStatus;
}

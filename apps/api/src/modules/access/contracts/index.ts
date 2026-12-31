// Contracts `access` offers to other modules (access spec §14; architecture §6.2). The only files of this
// module another module may import.
import {
  type Actor,
  type KycRematchPurpose,
  type KycReverifyCause,
  KYC_STATUSES,
  type KycStatus,
  LANGUAGES,
  type LegalNameComparison,
  type KycReviewDecision,
  type Language,
  type OtpPurpose,
  type RestrictionReason,
  type SensitiveAccessKind,
  type SessionRevokeReason,
  type SuspensionReason,
  USER_STATUSES,
  type UserStatus,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { AccountStatus, type RestrictResult } from '../application/account-status.js';
import { Kyc, kycContext, KycReverify, type RematchOutcome } from '../application/kyc.js';
import {
  type KycReviewDetail,
  type KycReviewInput,
  type KycReviewItem,
  type KycReviewOutcome,
  KycReview,
} from '../application/kyc-review.js';
import { compareNames } from '../application/kyc-rules.js';
import { type IssuedOtp, OtpIssuer } from '../application/otp-issuer.js';
import { OtpVerifier } from '../application/otp-verifier.js';
import { type SessionSubject, Sessions } from '../application/sessions.js';
import { markBeneficiaryChanged } from '../infrastructure/account.sql.js';
import { kycStatusOfUser, verifiedLegalName } from '../infrastructure/kyc.sql.js';
import { userContact } from '../infrastructure/otp-challenge.sql.js';
import { rematchAttemptBySessionRef } from '../infrastructure/recovery.sql.js';
import {
  insertSensitiveAccess,
  notificationContact,
  notificationPreferences,
  publicIdentities,
  publicIdentity,
} from '../infrastructure/profile.sql.js';

export type { RestrictResult } from '../application/account-status.js';
export type { IssuedOtp } from '../application/otp-issuer.js';
export type { SessionSubject } from '../application/sessions.js';
/**
 * The account-status route guard (access spec §11.3): every module's user routes use it (`@UseGuards`), so a
 * SUSPENDED account gets `ACCOUNT_SUSPENDED` unless the route says `@ServesAccountStatus('SUSPENDED')`.
 */
export { AccountStatusGuard, ServesAccountStatus } from '../http/account-status.guard.js';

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
   * The `otp-verify` limit (§4.6: `otp-verify:ip:<ip_hmac>`, `OTP_VERIFY_IP_RATE_LIMIT`) for another module's route
   * that consumes a contract OTP (money `POST /me/beneficiaries/{id}/verify`, P5-08), in its own short transaction
   * before the verify. Errors: `RATE_LIMITED`.
   */
  takeVerifyLimit(ip: string): Promise<void> {
    return this.verifier.takeVerifyLimit(ip);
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

/** Per user, what comms needs to choose channels (access spec §9.5; comms spec §9.1). No personal data. */
export interface NotificationPreferences {
  readonly status: UserStatus;
  readonly language: Language;
  readonly whatsappOptIn: boolean;
  readonly marketingOptIn: boolean;
}

/** The number to send a notification to (access spec §9.5; arch §8.13). */
export interface NotificationContact {
  readonly phoneE164: string;
  readonly language: Language;
}

/** What other users see of a user (USER-001 "What others see"; access spec §7.1, §14). */
export interface PublicIdentity {
  readonly firstName: string | null;
  readonly lastNameInitial: string | null;
  /** The "KYC verified" badge: KYC status VERIFIED now (not while re-verification is required). */
  readonly kycVerified: boolean;
}

/**
 * Profile reads for other modules (access spec §9.5, §14): notification preferences and contact (comms, P2-09) and
 * the public identity (marketplace, network). Each runs on the caller's transaction when there is one.
 */
@Injectable()
export class AccessProfiles {
  constructor(
    private readonly db: Db,
    private readonly crypto: Crypto,
    private readonly clock: Clock,
  ) {}

  /**
   * `access.getNotificationPreferences(userIds[])`: `{ status, language, whatsappOptIn, marketingOptIn }` per known
   * user, keyed by user id; unknown ids are absent. Read-only, no decryption.
   */
  async getNotificationPreferences(
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, NotificationPreferences>> {
    const ids = [...new Set(userIds.map((id) => id.toLowerCase()))];
    if (ids.length === 0) return new Map();
    const rows = await this.db.query(notificationPreferences, ids);
    return new Map(
      rows.map((row) => [
        row.user_id,
        {
          status: knownStatus(row.status),
          language: knownLanguage(row.language),
          whatsappOptIn: row.whatsapp_opt_in,
          marketingOptIn: row.marketing_opt_in,
        },
      ]),
    );
  }

  /**
   * `access.getContactForNotification(userId, notificationId)`: the account's number in E.164 and its language, or
   * null for an unknown or DELETED account or a released number. Every decryption is logged in
   * `idn_sensitive_access` (`CONTACT_DECRYPT`, field `phone`, viewer SYSTEM, purpose `notification:<id>`) on the
   * caller's transaction (arch §8.13; schema §5.2a).
   */
  async getContactForNotification(
    userId: string,
    notificationId: string,
  ): Promise<NotificationContact | null> {
    const [row] = await this.db.query(notificationContact, userId);
    if (row === undefined || row.status === 'DELETED' || row.phone_enc === null) return null;
    const now = this.clock.now();
    await this.db.execute(
      insertSensitiveAccess,
      uuidv7({ msecs: now.getTime() }),
      now,
      userId,
      'CONTACT_DECRYPT' satisfies SensitiveAccessKind,
      'phone',
      'SYSTEM',
      null,
      `notification:${notificationId}`,
    );
    const phoneE164 = (
      await this.crypto.decrypt(Buffer.from(row.phone_enc), `idn_user.phone_enc:${userId}`)
    ).toString('utf8');
    return { phoneE164, language: knownLanguage(row.language) };
  }

  /**
   * `access.getPublicIdentities(userIds[])` (access spec §14; marketplace OP-9): the public identity of many users in
   * one read, keyed by user id; unknown and DELETED accounts are absent. A user without a profile or KYC record has
   * null names and no badge. Read-only, no decryption, nothing logged (no personal data beyond USER-001).
   */
  async getPublicIdentities(
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, PublicIdentity>> {
    const ids = [...new Set(userIds.map((id) => id.toLowerCase()))];
    if (ids.length === 0) return new Map();
    const rows = await this.db.query(publicIdentities, ids);
    return new Map(
      rows.map((row) => [
        row.user_id,
        {
          firstName: row.display_first_name,
          lastNameInitial: row.last_name_initial,
          kycVerified: row.kyc_status === 'VERIFIED',
        },
      ]),
    );
  }

  /** `access.getPublicIdentity(userId)`: null for an unknown or DELETED account. */
  async getPublicIdentity(userId: string): Promise<PublicIdentity | null> {
    const [row] = await this.db.query(publicIdentity, userId);
    if (row === undefined) return null;
    return {
      firstName: row.display_first_name,
      lastNameInitial: row.last_name_initial,
      kycVerified: row.kyc_status === 'VERIFIED',
    };
  }
}

/** `access.requireReverify` (access spec §8.5, §14; KYC-003). */
@Injectable()
export class AccessKyc {
  constructor(
    private readonly reverify: KycReverify,
    private readonly db: Db,
    private readonly crypto: Crypto,
  ) {}

  /**
   * `access.getKycStatus` (access spec §14; `kyc_v_kyc_status`): the user's KYC status, `NOT_STARTED` when the user
   * has no KYC record. A plain read on the caller's transaction (the publish guards of network and shipments).
   */
  async getKycStatus(userId: string): Promise<KycStatus> {
    const [row] = await this.db.query(kycStatusOfUser, userId);
    if (row === undefined) return 'NOT_STARTED';
    if (!(KYC_STATUSES as readonly string[]).includes(row.kyc_status)) {
      throw new Error(`kyc_record.status ${row.kyc_status} is not a known status`);
    }
    return row.kyc_status as KycStatus;
  }

  /**
   * `access.compareLegalName(userId, candidate)` (access spec §14, v1.7; network spec OP-11): compares a name read
   * from a document with the user's verified KYC legal name, which never leaves access (only the result does).
   * `NOT_PRESENT` for an empty candidate (the document shows no name); `NO_KYC_NAME` without a VERIFIED record that
   * holds a legal name. Rule: `compareNames` (case, accents, punctuation, initials and word order do not matter).
   */
  async compareLegalName(userId: string, candidate: string): Promise<LegalNameComparison> {
    const [row] = await this.db.query(verifiedLegalName, userId);
    if (row?.legal_name_enc === null || row?.legal_name_enc === undefined) {
      return candidate.trim() === '' ? 'NOT_PRESENT' : 'NO_KYC_NAME';
    }
    const legalName = (
      await this.crypto.decrypt(
        Buffer.from(row.legal_name_enc),
        kycContext('legal_name_enc', row.id),
      )
    ).toString('utf8');
    return compareNames(legalName, candidate);
  }

  /**
   * VERIFIED → REVERIFY_REQUIRED with `reverify_requested_at`, a state event (cause, actor) and
   * `access.kyc.reverify_required { userId, kycRecordId, cause }`, on the caller's transaction (`db.tx` joins).
   * No-op when already REVERIFY_REQUIRED (returns false). Errors: `STATE_CONFLICT` (`currentStatus`) from any other
   * KYC status, `NOT_FOUND` for an unknown or DELETED account. Never for a phone change (PD-45). A staff caller
   * records its own audit row (the staff command arrives with its backoffice endpoint).
   */
  requireReverify(userId: string, cause: KycReverifyCause, actor: Actor): Promise<boolean> {
    return this.reverify.requireReverify(userId, cause, actor);
  }
}

/**
 * Account status commands and the eligibility check (access spec §9.4, §10, §14): `access.restrict`,
 * `access.liftRestriction`, `access.requireActive`, `access.suspend` and the `access.reinstate` proposal. Their staff
 * endpoints are backoffice (P8-04a, P9-07b), which checks the staff command (`USER_RESTRICT`,
 * `USER_LIFT_RESTRICTION`, `USER_SUSPEND`, `USER_REINSTATE`) first.
 */
@Injectable()
export class AccessAccounts {
  constructor(
    private readonly status: AccountStatus,
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /**
   * `access.markBeneficiaryChanged(userId)` (§14; PD-56): sets `beneficiary_changed_at = now` on the caller's
   * transaction, starting the `CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE` cooling period the payout run reads (arch §8.1).
   * Money calls it only when a verified payout account is replaced, never for a first account. Returns the time set.
   * Errors: `NOT_FOUND` (unknown or DELETED account).
   */
  async markBeneficiaryChanged(userId: string): Promise<Date> {
    const now = this.clock.now();
    const [row] = await this.db.query(markBeneficiaryChanged, userId, now);
    if (row === undefined) throw new DomainError('NOT_FOUND');
    return now;
  }

  /**
   * Opens a restriction for `reason` on the caller's transaction (`db.tx` joins); a no-op returning the open row
   * when one is already open (`opened: false`). ACTIVE → RESTRICTED emits `access.user.restricted
   * { userId, reason, restrictionId }` once; a second reason changes only `status_reason` (the oldest open reason);
   * a SUSPENDED, PENDING_DELETION or DELETED account gets the row only. Who may open (§3.2): `DUES` and
   * `RELIABILITY` the system; `RISK` the system or staff; `STAFF` staff; a staff actor needs OPS or SENIOR_ADMIN
   * (`USER_RESTRICT`) and is audited. Errors: `FORBIDDEN`, `NOT_FOUND`.
   */
  restrict(
    userId: string,
    reason: RestrictionReason,
    actor: Actor,
    note?: string,
  ): Promise<RestrictResult> {
    return this.status.restrict(userId, reason, actor, note);
  }

  /**
   * Lifts the open restriction of `reason` on the caller's transaction; false (no-op) when none is open. The last
   * lift of a RESTRICTED account → ACTIVE and `access.user.reinstated { userId, status: 'ACTIVE' }`. Who may lift
   * (§3.2): `DUES` only the system (staff → `RESTRICTION_NOT_LIFTABLE`, PD-58); the others staff with OPS or
   * SENIOR_ADMIN (`USER_LIFT_RESTRICTION`), audited. Errors: `RESTRICTION_NOT_LIFTABLE`, `FORBIDDEN`, `NOT_FOUND`.
   */
  liftRestriction(
    userId: string,
    reason: RestrictionReason,
    actor: Actor,
    note?: string,
  ): Promise<boolean> {
    return this.status.liftRestriction(userId, reason, actor, note);
  }

  /**
   * The eligibility check of publish, request, offer and accept (P3+; AUTH-005 AC 3; arch §8.1), on the caller's
   * transaction: locks the user FOR SHARE (FOR UPDATE with `forUpdate`) and returns only for an ACTIVE account.
   * RESTRICTED → `ACCOUNT_RESTRICTED` with safe extra `restrictionReasons` (every open reason: `DUES`,
   * `RELIABILITY`, then the others by opening time); SUSPENDED → `ACCOUNT_SUSPENDED`; PENDING_DELETION →
   * `FORBIDDEN`; DELETED or unknown → `NOT_FOUND`.
   */
  requireActive(userId: string, options: { forUpdate?: boolean } = {}): Promise<void> {
    return this.status.requireActive(userId, options);
  }

  /**
   * ACTIVE or RESTRICTED → SUSPENDED with the reason (`status_reason`), every session revoked (`SUSPENDED`), a state
   * event, `access.user.suspended { userId, stateEventId }` and the audit row, on the caller's transaction
   * (`db.tx` joins). Returns false (no-op) when already SUSPENDED. Errors: `NOT_FOUND`, `STATE_CONFLICT`
   * (`currentStatus`) from PENDING_DELETION or DELETED, `FORBIDDEN` (a staff actor without OPS or SENIOR_ADMIN; the
   * system may suspend).
   */
  suspend(userId: string, reason: SuspensionReason, actor: Actor): Promise<boolean> {
    return this.status.suspend(userId, reason, actor);
  }

  /**
   * Proposes the two-person `USER_REINSTATE` (✋ senior administrators); a second senior administrator's approval
   * runs `access.reinstate`: SUSPENDED → ACTIVE, or RESTRICTED while restriction rows are open (none is lifted),
   * `access.user.reinstated { userId, status }`. Returns the approval id (`202 APPROVAL_REQUIRED`). Errors:
   * `NOT_FOUND`, `STATE_CONFLICT` (not SUSPENDED), `VALIDATION_FAILED` (reason code), `FORBIDDEN`.
   */
  proposeReinstate(
    userId: string,
    reasonCode: string,
    actor: Actor,
  ): Promise<{ approvalId: string }> {
    return this.status.proposeReinstate(userId, reasonCode, actor);
  }
}

export type {
  KycReviewDetail,
  KycReviewInput,
  KycReviewItem,
  KycReviewOutcome,
} from '../application/kyc-review.js';

/**
 * KYC-002 manual review (access spec §8.7, v1.9; backoffice spec §8, OP-1): `kyc.listInReview`, `kyc.getForReview`
 * and `kyc.decideReview`, called by backoffice's `/admin/kyc` queue after its `KYC_REVIEW_DECIDE` role check, which
 * also writes the audit row. HTTP process only (the review material comes from the KYC provider).
 */
@Injectable()
export class AccessKycReview {
  constructor(private readonly review: KycReview) {}

  /** IN_REVIEW records, oldest first, with counts; no names. Reports `access.kyc.in_review_oldest_seconds`. */
  listInReview(options?: { cursor?: string | undefined; limit?: number | undefined }): Promise<{
    items: KycReviewItem[];
    nextCursor: string | null;
    counts: { inReview: number; overdue: number };
  }> {
    return this.review.listInReview(options);
  }

  /** Decrypts legal name and birth date, writing one STAFF_REVEAL row per field with the purpose. */
  getForReview(kycRecordId: string, staff: Actor, purpose: string): Promise<KycReviewDetail> {
    return this.review.getForReview(kycRecordId, staff, purpose);
  }

  /** On the caller's transaction; `STATE_CONFLICT` unless IN_REVIEW (see `KycReview.decideReview`). */
  decideReview(
    kycRecordId: string,
    decision: KycReviewDecision,
    input: KycReviewInput,
    staff: Actor,
  ): Promise<KycReviewOutcome> {
    return this.review.decideReview(kycRecordId, decision, input, staff);
  }
}

export type { RematchOutcome } from '../application/kyc.js';

/**
 * Face re-match against the stored face reference (access spec §8.6, §14): `access.rematch.start` and
 * `access.rematch.submit`. Used by recycled-number login, recovery and phone change (P2-08) and the beneficiary
 * change (money, P5). HTTP process only (it needs the KYC provider).
 */
@Injectable()
export class AccessRematch {
  constructor(
    private readonly kyc: Kyc,
    private readonly db: Db,
  ) {}

  /**
   * Starts a provider re-match session for `purpose` and records a `kyc_attempt` with `contextRef`; returns the
   * attempt and where the selfie step continues. Errors: `STATE_CONFLICT` (`currentStatus` = KYC status) when the
   * user has no face reference (no verified KYC), `NOT_FOUND`, `KYC_UNAVAILABLE`.
   */
  start(
    userId: string,
    purpose: KycRematchPurpose,
    contextRef: string | null,
  ): Promise<{ readonly attemptId: string; readonly provider: { readonly url: string } }> {
    return this.kyc.startRematch(userId, purpose, contextRef);
  }

  /**
   * The re-match result for the attempt's provider session, once: PASSED or FAILED on the attempt; the caller
   * decides what follows (session, phone change, `SELFIE_MISMATCH`). Errors: `NOT_FOUND` (unknown attempt or another
   * session), `STATE_CONFLICT` (already submitted, or no result yet), `KYC_UNAVAILABLE`.
   */
  submit(attemptId: string, providerRef: string): Promise<RematchOutcome> {
    return this.kyc.submitRematch(attemptId, providerRef);
  }

  /**
   * `access.rematch.submit` by the provider session the client returns (money `POST /me/beneficiaries/{id}/verify`,
   * P5-08): the attempt of that session must belong to `owner` (user, purpose and context), else `NOT_FOUND` before
   * anything is read from the provider; then as `submit`. On the caller's transaction.
   */
  async submitForOwner(
    owner: {
      readonly userId: string;
      readonly purpose: KycRematchPurpose;
      readonly contextRef: string | null;
    },
    providerRef: string,
  ): Promise<RematchOutcome> {
    const [attempt] = await this.db.query(rematchAttemptBySessionRef, providerRef);
    if (
      attempt === undefined ||
      attempt.user_id !== owner.userId ||
      attempt.purpose !== owner.purpose ||
      attempt.context_ref !== owner.contextRef
    ) {
      throw new DomainError('NOT_FOUND');
    }
    return this.kyc.submitRematch(attempt.id, providerRef);
  }
}

function knownStatus(value: string): UserStatus {
  if (!(USER_STATUSES as readonly string[]).includes(value)) {
    throw new Error(`idn_user.status ${value} is not a known status`);
  }
  return value as UserStatus;
}

function knownLanguage(value: string | null): Language {
  return value !== null && (LANGUAGES as readonly string[]).includes(value)
    ? (value as Language)
    : 'en';
}

function assertContractPurpose(purpose: string): void {
  if (!(CONTRACT_OTP_PURPOSES as readonly string[]).includes(purpose)) {
    throw new Error(`access.otp: ${purpose} is not a contract purpose`);
  }
}

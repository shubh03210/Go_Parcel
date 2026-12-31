// KYC (access spec §8, §11.1, §13.1; PRD KYC-001, KYC-003, PRIV-001; architecture §8.12):
// - `POST /kyc/sessions` (§8.2): KYC_PURPOSE consent, record → PENDING, open attempts → ERROR, a new attempt with the
//   provider session; `resume` kept in `context_ref` (OP-12).
// - `GET /kyc/status`.
// - `applyResult` (§8.3): the provider's result → VERIFIED | IN_REVIEW | REJECTED, duplicate signals, the name from
//   the legal name, the face reference, the state event and the access.kyc.* event, in one transaction.
// - The Stage A stub route (OP-16) and the face re-match contract (§8.6).
// Locks (§2.4, arch §7.2 rank 1): user(share) → kyc_record(update) → usr_profile(update).
import {
  type Actor,
  KYC_OUTCOME_REASONS,
  KYC_RESUME_ACTIONS,
  KYC_STATUSES,
  type KycRematchPurpose,
  type KycResumeAction,
  type KycReverifyCause,
  type KycSession,
  type KycSessionRequest,
  type KycStatus,
  type KycStatusResponse,
  type KycStubOutcome,
  type SelfieStubOutcome,
} from '@goparcel/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db, sqlStateOf } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { insertConsent } from '../infrastructure/account.sql.js';
import {
  abandonOpenKycAttempts,
  dedupSignalMatch,
  faceReferenceByUser,
  finishKycAttempt,
  insertDedupSignal,
  insertKycAttempt,
  insertKycStateEvent,
  kycAttemptById,
  type KycAttemptRow,
  kycRecordByUser,
  type KycRecordRow,
  setKycStatus,
  setNameFromKyc,
  upsertFaceTemplate,
  verifiedDedupHolder,
  writeKycOutcome,
} from '../infrastructure/kyc.sql.js';
import { StubKycAdapter } from '../infrastructure/stub-kyc-adapter.js';
import { consentVersionProblem } from './consents.js';
import {
  KycProvider,
  type KycProviderResult,
  KycProviderUnavailableError,
} from './kyc-provider.js';
import {
  canonicalLegalName,
  decideKyc,
  type KycDecision,
  nameFromLegalName,
  storableDocLast4,
  storableFaceScore,
} from './kyc-rules.js';

/** Where the provider sends the user back (App Flow §2.4: `/kyc/status`). */
export const KYC_RETURN_PATH = '/kyc/status';

/** Encryption contexts of the KYC record (platform spec §7.1: `"<table>.<column>:<rowId>"`). */
export const kycContext = (column: 'legal_name_enc' | 'dob_enc', kycRecordId: string): string =>
  `kyc_record.${column}:${kycRecordId}`;

/** `kyc_attempt.context_ref` of a session started with `resume` (OP-12). */
export const resumeContextRef = (action: KycResumeAction, entityId: string): string =>
  `resume:${action}:${entityId.toLowerCase()}`;

/** The resume target kept in a KYC attempt, if any. */
export function resumeOf(
  contextRef: string | null,
): { readonly action: KycResumeAction; readonly entityId: string } | null {
  const match = contextRef === null ? null : /^resume:([A-Z_]+):([0-9a-f-]{36})$/.exec(contextRef);
  if (match === null) return null;
  const action = match[1] as KycResumeAction;
  return KYC_RESUME_ACTIONS.includes(action) ? { action, entityId: match[2] ?? '' } : null;
}

/** A state-event row of the KYC record (schema §1.3), with the request id when there is one. */
export async function recordKycStateEvent(
  db: Db,
  input: {
    readonly now: Date;
    readonly kycRecordId: string;
    readonly from: string | null;
    readonly to: KycStatus;
    readonly cause: string;
    readonly actor: { readonly type: string; readonly id: string | null };
  },
): Promise<void> {
  await db.execute(
    insertKycStateEvent,
    uuidv7({ msecs: input.now.getTime() }),
    input.now,
    input.kycRecordId,
    input.from,
    input.to,
    input.cause,
    input.actor.type,
    input.actor.id,
    RequestContext.requestId() ?? 'none',
  );
}

/**
 * `access.requireReverify` (§8.5; KYC-003): VERIFIED → REVERIFY_REQUIRED. Needs no provider, so the worker has it
 * too (trust and backoffice handlers call it through the contract).
 */
@Injectable()
export class KycReverify {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
  ) {}

  /**
   * On the caller's transaction (`db.tx` joins). No-op when already REVERIFY_REQUIRED; `STATE_CONFLICT`
   * (`currentStatus`) from any status other than VERIFIED; `NOT_FOUND` for an unknown or DELETED account. Never
   * called on a phone change (PD-45). Returns whether the status changed.
   */
  async requireReverify(userId: string, cause: KycReverifyCause, actor: Actor): Promise<boolean> {
    return this.db.tx(async () => {
      await this.db.lockSet([
        { table: 'idn_user', keys: [userId] },
        { table: 'kyc_record', keys: [userId] },
      ]);
      const [record] = await this.db.query(kycRecordByUser, userId);
      if (record === undefined) throw new DomainError('NOT_FOUND');
      if (record.status === 'REVERIFY_REQUIRED') return false;
      if (record.status !== 'VERIFIED') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: record.status });
      }
      const now = this.clock.now();
      await this.db.execute(
        setKycStatus,
        record.id,
        now,
        'VERIFIED',
        'REVERIFY_REQUIRED',
        now,
        true,
      );
      await recordKycStateEvent(this.db, {
        now,
        kycRecordId: record.id,
        from: 'VERIFIED',
        to: 'REVERIFY_REQUIRED',
        cause,
        actor: { type: actor.type, id: actor.type === 'SYSTEM' ? null : actor.id },
      });
      await this.outbox.emit({
        name: 'access.kyc.reverify_required',
        aggregateType: 'kyc_record',
        aggregateId: record.id,
        payload: { userId: record.user_id, kycRecordId: record.id, cause },
      });
      return true;
    });
  }
}

/** A finished re-match (§8.6): the caller decides what a match or a mismatch means for its flow. */
export interface RematchOutcome {
  readonly attemptId: string;
  readonly userId: string;
  readonly purpose: KycRematchPurpose;
  readonly contextRef: string | null;
  readonly matched: boolean;
}

@Injectable()
export class Kyc {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly outbox: Outbox,
    @Inject(KycProvider) private readonly provider: KycProvider,
  ) {}

  /** `POST /kyc/sessions` (§8.2, §7.3). Runs on the request's idempotent transaction. */
  async startSession(userId: string, request: KycSessionRequest, ip: string): Promise<KycSession> {
    const problem = consentVersionProblem('KYC_PURPOSE', request.kycPurposeVersion);
    if (problem !== undefined) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'kycPurposeVersion', code: problem }],
      });
    }
    return this.db.tx(async () => {
      await this.db.lockSet([
        { table: 'idn_user', keys: [userId], mode: 'share' },
        { table: 'kyc_record', keys: [userId] },
      ]);
      const record = await this.recordOf(userId);
      // The guard's view of the status can be 30 s old (OP-24): re-checked under the lock.
      if (record.user_status === 'SUSPENDED') throw new DomainError('ACCOUNT_SUSPENDED');
      if (record.user_status !== 'ACTIVE' && record.user_status !== 'RESTRICTED') {
        throw new DomainError('FORBIDDEN');
      }
      const maxRetries = await this.config.get('CFG-KYC-MAX-RETRIES');
      const allowed =
        record.status === 'NOT_STARTED' ||
        record.status === 'PENDING' ||
        record.status === 'REVERIFY_REQUIRED' ||
        (record.status === 'REJECTED' && record.retries_used < maxRetries);
      if (!allowed) {
        throw new DomainError('KYC_SESSION_NOT_ALLOWED', {
          kycStatus: record.status,
          retriesLeft: Math.max(0, maxRetries - record.retries_used),
        });
      }

      const now = this.clock.now();
      await this.db.execute(
        insertConsent,
        uuidv7({ msecs: now.getTime() }),
        now,
        userId,
        'KYC_PURPOSE',
        request.kycPurposeVersion,
        true,
        this.crypto.blindIndex('RATE_LIMIT', ip),
      );
      await this.db.execute(abandonOpenKycAttempts, record.id, now);
      const attemptId = uuidv7({ msecs: now.getTime() });
      const session = await this.callProvider(() =>
        this.provider.startSession({
          method: request.method,
          purpose: 'KYC',
          userRef: record.id,
          attemptRef: attemptId,
          returnUrl: KYC_RETURN_PATH,
        }),
      );
      await this.db.execute(
        insertKycAttempt,
        attemptId,
        now,
        record.id,
        'KYC',
        request.resume === undefined
          ? null
          : resumeContextRef(request.resume.action, request.resume.entityId),
        session.sessionRef,
      );
      if (record.status !== 'PENDING') {
        await this.db.execute(setKycStatus, record.id, now, record.status, 'PENDING', null, false);
        await recordKycStateEvent(this.db, {
          now,
          kycRecordId: record.id,
          from: record.status,
          to: 'PENDING',
          cause: 'SESSION_STARTED',
          actor: { type: 'USER', id: userId },
        });
      }
      return { attemptId, provider: { url: session.url } };
    });
  }

  /** `GET /kyc/status` (§11.1). */
  async status(userId: string): Promise<KycStatusResponse> {
    const record = await this.recordOf(userId);
    const maxRetries = await this.config.get('CFG-KYC-MAX-RETRIES');
    const reason = record.outcome_reason;
    return {
      status: oneOf(KYC_STATUSES, record.status, 'kyc_record.status'),
      retriesLeft: Math.max(0, maxRetries - record.retries_used),
      outcomeReason:
        record.status === 'REJECTED' && reason !== null
          ? oneOf(KYC_OUTCOME_REASONS, reason, 'kyc_record.outcome_reason')
          : null,
      verifiedAt: record.verified_at?.toISOString() ?? null,
    };
  }

  /**
   * `POST /kyc/sessions/{id}/stub-result` (Stage A only, OP-16): the tester's outcome for the user's own open KYC
   * attempt, applied as the provider's result. `PROVIDER_DOWN` → `503 KYC_UNAVAILABLE`, nothing changes.
   */
  async applyStubResult(
    userId: string,
    attemptId: string,
    outcome: KycStubOutcome,
  ): Promise<{ status: KycStatus }> {
    const stub = this.provider;
    if (!(stub instanceof StubKycAdapter)) throw new DomainError('NOT_FOUND');
    return this.db.tx(async () => {
      const attempt = await this.ownKycAttempt(userId, attemptId);
      const sessionRef = attempt.provider_session_ref;
      if (sessionRef === null) throw new DomainError('NOT_FOUND');
      stub.choose(sessionRef, outcome);
      const result = await this.callProvider(() => this.provider.getResult(sessionRef));
      if (result === null)
        throw new DomainError('STATE_CONFLICT', { currentStatus: attempt.status });
      return { status: await this.applyResult(attempt.id, result) };
    });
  }

  /**
   * Stage A stub (OP-16; P5-10): the outcome a tester picked on the in-page selfie panel of the user's own open
   * payout-account re-match (`BENEFICIARY_REMATCH`, money spec §12.1). Returns the provider session the verify call
   * sends as `rematchProviderRef`. Anything else (another user's attempt, another purpose, a finished attempt, the
   * real adapter) is `NOT_FOUND`.
   */
  async chooseStubRematch(
    userId: string,
    attemptId: string,
    outcome: SelfieStubOutcome,
  ): Promise<{ providerSessionRef: string }> {
    const stub = this.provider;
    if (!(stub instanceof StubKycAdapter)) throw new DomainError('NOT_FOUND');
    const [attempt] = await this.db.query(kycAttemptById, attemptId);
    if (
      attempt?.user_id !== userId.toLowerCase() ||
      attempt.purpose !== 'BENEFICIARY_REMATCH' ||
      attempt.provider_session_ref === null ||
      (attempt.status !== 'STARTED' && attempt.status !== 'SUBMITTED')
    ) {
      throw new DomainError('NOT_FOUND');
    }
    stub.chooseRematch(attempt.provider_session_ref, outcome === 'MATCH');
    return { providerSessionRef: attempt.provider_session_ref };
  }

  /**
   * `kyc.applyResult(attemptId, result)` (§8.3): from the provider callback (with the real adapter) or the stub
   * route, on the caller's transaction. `NOT_FOUND` for an unknown attempt; `STATE_CONFLICT` when the attempt is not
   * an open KYC attempt or the record is not PENDING. Returns the new KYC status.
   */
  async applyResult(attemptId: string, result: KycProviderResult): Promise<KycStatus> {
    return this.db.tx(async () => {
      const [found] = await this.db.query(kycAttemptById, attemptId);
      if (found === undefined) throw new DomainError('NOT_FOUND');
      await this.db.lockSet([
        { table: 'idn_user', keys: [found.user_id], mode: 'share' },
        { table: 'kyc_record', keys: [found.user_id] },
        { table: 'usr_profile', keys: [found.user_id] },
      ]);
      const [attempt] = await this.db.query(kycAttemptById, attemptId);
      const record = await this.recordOf(found.user_id);
      if (
        attempt === undefined ||
        attempt.purpose !== 'KYC' ||
        (attempt.status !== 'STARTED' && attempt.status !== 'SUBMITTED')
      ) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: attempt?.status ?? 'UNKNOWN' });
      }
      if (record.status !== 'PENDING') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: record.status });
      }

      const now = this.clock.now();
      const minAge = await this.config.get('CFG-MIN-AGE');
      const maxRetries = await this.config.get('CFG-KYC-MAX-RETRIES');
      const signals = this.dedupSignals(result);
      let matched: string | null = null;
      for (const signal of signals) {
        const [match] = await this.db.query(dedupSignalMatch, signal.type, signal.hmac, record.id);
        await this.db.execute(
          insertDedupSignal,
          uuidv7({ msecs: now.getTime() }),
          now,
          record.id,
          signal.type,
          signal.hmac,
          match?.kyc_record_id ?? null,
        );
        matched ??= match?.kyc_record_id ?? null;
      }
      const dedupKey = signals[0]?.hmac ?? null;
      if (matched === null && dedupKey !== null) {
        const [holder] = await this.db.query(verifiedDedupHolder, dedupKey, record.id);
        matched = holder?.id ?? null;
      }

      let decision: KycDecision =
        matched !== null
          ? { status: 'IN_REVIEW', cause: 'DUPLICATE_IDENTITY' }
          : decideKyc(result, { minAge, now });
      const write = async (d: KycDecision): Promise<void> => {
        await this.db.execute(
          writeKycOutcome,
          record.id,
          now,
          d.status,
          result.method,
          result.legalName === null
            ? null
            : await this.encrypt(canonicalLegalName(result.legalName), 'legal_name_enc', record.id),
          result.dateOfBirth === null
            ? null
            : await this.encrypt(result.dateOfBirth, 'dob_enc', record.id),
          result.docType,
          storableDocLast4(result.docLast4),
          result.provider,
          result.providerRef,
          storableFaceScore(result.faceScoreBp),
          dedupKey,
          d.status === 'REJECTED' ? d.reason : null,
        );
      };
      if (decision.status === 'VERIFIED') {
        // Two accounts verifying the same identity at once: the partial unique index lets one through; the other
        // becomes a duplicate (§8.3 step 2).
        await this.db.savepoint('kyc_verified');
        try {
          await write(decision);
          await this.db.releaseSavepoint('kyc_verified');
        } catch (error) {
          if (sqlStateOf(error) !== '23505' || dedupKey === null) throw error;
          await this.db.rollbackToSavepoint('kyc_verified');
          await this.db.releaseSavepoint('kyc_verified');
          const [holder] = await this.db.query(verifiedDedupHolder, dedupKey, record.id);
          matched = holder?.id ?? null;
          if (matched === null) throw error;
          decision = { status: 'IN_REVIEW', cause: 'DUPLICATE_IDENTITY' };
          await write(decision);
        }
      } else {
        await write(decision);
      }

      const faceScore = storableFaceScore(result.faceScoreBp);
      await this.db.execute(
        finishKycAttempt,
        attempt.id,
        now,
        decision.status === 'VERIFIED'
          ? 'PASSED'
          : decision.status === 'IN_REVIEW'
            ? 'INCONCLUSIVE'
            : 'FAILED',
        faceScore,
        decision.status === 'VERIFIED'
          ? null
          : decision.status === 'IN_REVIEW'
            ? decision.cause
            : decision.reason,
      );
      await recordKycStateEvent(this.db, {
        now,
        kycRecordId: record.id,
        from: 'PENDING',
        to: decision.status,
        cause:
          decision.status === 'VERIFIED'
            ? 'AUTO_PASS'
            : decision.status === 'IN_REVIEW'
              ? decision.cause
              : decision.reason,
        actor: { type: 'PROVIDER', id: null },
      });

      if (decision.status === 'VERIFIED') {
        await this.onVerified(record, attempt, result, now);
      } else if (decision.status === 'IN_REVIEW') {
        await this.outbox.emit({
          name: 'access.kyc.in_review',
          aggregateType: 'kyc_record',
          aggregateId: record.id,
          payload: {
            userId: record.user_id,
            kycRecordId: record.id,
            cause: decision.cause,
            ...(decision.cause === 'DUPLICATE_IDENTITY' && matched !== null
              ? { matchedKycRecordId: matched }
              : {}),
          },
        });
      } else {
        await this.outbox.emit({
          name: 'access.kyc.rejected',
          aggregateType: 'kyc_record',
          aggregateId: record.id,
          payload: {
            userId: record.user_id,
            kycRecordId: record.id,
            outcomeReason: decision.reason,
            retriesLeft: Math.max(0, maxRetries - (record.retries_used + 1)),
          },
        });
      }
      return decision.status;
    });
  }

  /**
   * `access.rematch.start` (§8.6): a provider re-match session against the user's face reference, recorded as a
   * `kyc_attempt` with the purpose and the caller's `contextRef`. `STATE_CONFLICT` (`currentStatus` = KYC status)
   * when the user has no face reference; `NOT_FOUND` for an unknown account; `KYC_UNAVAILABLE` when the provider is
   * down. On the caller's transaction.
   */
  async startRematch(
    userId: string,
    purpose: KycRematchPurpose,
    contextRef: string | null,
  ): Promise<{ readonly attemptId: string; readonly provider: { readonly url: string } }> {
    return this.db.tx(async () => {
      const [reference] = await this.db.query(faceReferenceByUser, userId);
      if (reference === undefined) throw new DomainError('NOT_FOUND');
      const ref = reference.provider_template_ref ?? reference.image_object_key;
      if (reference.kind === null || ref === null) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: reference.kyc_status });
      }
      const now = this.clock.now();
      const attemptId = uuidv7({ msecs: now.getTime() });
      const session = await this.callProvider(() =>
        this.provider.startRematch({
          faceReference: {
            kind: reference.kind === 'ENCRYPTED_IMAGE' ? 'ENCRYPTED_IMAGE' : 'PROVIDER_TEMPLATE',
            ref,
          },
          attemptRef: attemptId,
        }),
      );
      await this.db.execute(
        insertKycAttempt,
        attemptId,
        now,
        reference.kyc_record_id,
        purpose,
        contextRef,
        session.sessionRef,
      );
      return { attemptId, provider: { url: session.url } };
    });
  }

  /**
   * `access.rematch.submit` (§8.6): the provider's re-match result for an open re-match attempt, once.
   * `providerRef` must be the attempt's provider session. `NOT_FOUND` for an unknown attempt or another session;
   * `STATE_CONFLICT` when it is already finished or the provider has no result yet; `KYC_UNAVAILABLE` when the
   * provider is down. On the caller's transaction.
   */
  async submitRematch(attemptId: string, providerRef: string): Promise<RematchOutcome> {
    return this.db.tx(async () => {
      const [attempt] = await this.db.query(kycAttemptById, attemptId);
      if (
        attempt === undefined ||
        attempt.purpose === 'KYC' ||
        attempt.provider_session_ref === null ||
        !this.crypto.safeEqual(
          Buffer.from(attempt.provider_session_ref, 'utf8'),
          Buffer.from(providerRef, 'utf8'),
        )
      ) {
        throw new DomainError('NOT_FOUND');
      }
      if (attempt.status !== 'STARTED' && attempt.status !== 'SUBMITTED') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: attempt.status });
      }
      const sessionRef = attempt.provider_session_ref;
      const result = await this.callProvider(() => this.provider.getRematchResult(sessionRef));
      if (result === null)
        throw new DomainError('STATE_CONFLICT', { currentStatus: attempt.status });
      const changed = await this.db.execute(
        finishKycAttempt,
        attempt.id,
        this.clock.now(),
        result.matched ? 'PASSED' : 'FAILED',
        storableFaceScore(result.faceScoreBp),
        result.matched ? null : 'NO_MATCH',
      );
      if (changed === 0) throw new DomainError('STATE_CONFLICT', { currentStatus: attempt.status });
      return {
        attemptId: attempt.id,
        userId: attempt.user_id,
        purpose: attempt.purpose as KycRematchPurpose,
        contextRef: attempt.context_ref,
        matched: result.matched,
      };
    });
  }

  /** VERIFIED (§8.3 step 3, §8.4, §8.5): name from the legal name, face reference, `access.kyc.verified`. */
  private async onVerified(
    record: KycRecordRow,
    attempt: KycAttemptRow,
    result: KycProviderResult,
    now: Date,
  ): Promise<void> {
    const name = nameFromLegalName(result.legalName);
    if (name !== null) {
      await this.db.execute(
        setNameFromKyc,
        record.user_id,
        now,
        name.firstName,
        name.lastNameInitial,
      );
    }
    if (result.faceTemplateRef !== null) {
      await this.db.execute(
        upsertFaceTemplate,
        uuidv7({ msecs: now.getTime() }),
        now,
        record.id,
        result.faceTemplateRef,
      );
    }
    const resume = resumeOf(attempt.context_ref);
    await this.outbox.emit({
      name: 'access.kyc.verified',
      aggregateType: 'kyc_record',
      aggregateId: record.id,
      payload: {
        userId: record.user_id,
        kycRecordId: record.id,
        reverification: record.reverify_requested_at !== null,
        ...(resume === null
          ? {}
          : { resumeAction: resume.action, resumeEntityId: resume.entityId }),
      },
    });
  }

  /**
   * Duplicate signals of a result (§8.3 step 2; arch §8.12), strongest first; the first is the record's
   * `dedup_key_hmac`. `PROVIDER_TOKEN` when the provider gives an identity token; `NAME_DOB_FACE` from the legal
   * name and birth date (the face comparison is the reviewer's, KYC-002). `DOC_HMAC` is not produced: no provider
   * returns a document number to the core, and for Aadhaar counsel must allow it first (arch §8.12 [EXTERNAL]).
   */
  private dedupSignals(
    result: KycProviderResult,
  ): { readonly type: 'PROVIDER_TOKEN' | 'NAME_DOB_FACE'; readonly hmac: Buffer }[] {
    const signals: { type: 'PROVIDER_TOKEN' | 'NAME_DOB_FACE'; hmac: Buffer }[] = [];
    if (result.identityToken !== null) {
      signals.push({
        type: 'PROVIDER_TOKEN',
        hmac: this.crypto.blindIndex(
          'DOCUMENT',
          `PROVIDER_TOKEN:${result.provider}:${result.identityToken}`,
        ),
      });
    }
    if (result.legalName !== null && result.dateOfBirth !== null) {
      const name = canonicalLegalName(result.legalName).toLowerCase();
      if (name !== '') {
        signals.push({
          type: 'NAME_DOB_FACE',
          hmac: this.crypto.blindIndex('DOCUMENT', `NAME_DOB:${name}:${result.dateOfBirth}`),
        });
      }
    }
    return signals;
  }

  private async ownKycAttempt(userId: string, attemptId: string): Promise<KycAttemptRow> {
    const [attempt] = await this.db.query(kycAttemptById, attemptId);
    // Another user's attempt is not revealed (NOT_FOUND, arch §9.1).
    if (attempt?.user_id !== userId.toLowerCase() || attempt.purpose !== 'KYC') {
      throw new DomainError('NOT_FOUND');
    }
    if (attempt.status !== 'STARTED' && attempt.status !== 'SUBMITTED') {
      throw new DomainError('STATE_CONFLICT', { currentStatus: attempt.status });
    }
    return attempt;
  }

  private async recordOf(userId: string): Promise<KycRecordRow> {
    const [record] = await this.db.query(kycRecordByUser, userId);
    if (record === undefined) throw new DomainError('UNAUTHENTICATED');
    return record;
  }

  /** Runs a provider call; an unreachable provider → `503 KYC_UNAVAILABLE` (the transaction rolls back). */
  private async callProvider<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof KycProviderUnavailableError) {
        throw new DomainError('KYC_UNAVAILABLE');
      }
      throw error;
    }
  }

  private encrypt(
    value: string,
    column: Parameters<typeof kycContext>[0],
    kycRecordId: string,
  ): Promise<Buffer> {
    return this.crypto.encrypt(Buffer.from(value, 'utf8'), kycContext(column, kycRecordId));
  }
}

function oneOf<T extends string>(values: readonly T[], value: string, column: string): T {
  if (!(values as readonly string[]).includes(value)) {
    throw new Error(`${column} ${value} is not a known value`);
  }
  return value as T;
}

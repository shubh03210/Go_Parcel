// KYC-002 manual review (access spec §8.7; backoffice spec §8, OP-1, OP-9, OP-10; P3-10a). The contracts backoffice's
// `/admin/kyc` queue calls: the IN_REVIEW list (no names), the detail read (legal name and birth date decrypted, each
// reveal logged as `idn_sensitive_access` STAFF_REVEAL in the same transaction) and the decision. The staff command
// `KYC_REVIEW_DECIDE` is checked and audited by backoffice; this file enforces access's state machine.
// Locks (§2.4, arch §7.2 rank 1): user (share) → kyc_record (update) → usr_profile (update).
import {
  type Actor,
  KYC_FINAL_REJECT_REASONS,
  KYC_IN_REVIEW_CAUSES,
  KYC_METHODS,
  KYC_STATUSES,
  type KycInReviewCause,
  type KycMethod,
  type KycResubmissionReason,
  type KycReviewDecision,
  type KycReviewRejectReason,
  type KycStatus,
  type SensitiveAccessKind,
} from '@goparcel/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db, sqlStateOf } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import {
  approveKycReview,
  kycAttemptsOfRecord,
  kycDuplicatesOfRecord,
  kycInReview,
  kycInReviewCounts,
  kycReviewRecord,
  type KycReviewDetailRow,
  type KycReviewRow,
  rejectKycReview,
  setNameFromKyc,
  upsertFaceTemplate,
  verifiedDedupHolder,
} from '../infrastructure/kyc.sql.js';
import { insertSensitiveAccess } from '../infrastructure/profile.sql.js';
import { kycContext, recordKycStateEvent, resumeOf } from './kyc.js';
import { KycProvider, type KycReviewMaterial } from './kyc-provider.js';
import { ageOn, canonicalLegalName, nameFromLegalName } from './kyc-rules.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOUR_MS = 3_600_000;

/** One IN_REVIEW record in the queue (§8.7): ids, codes, numbers and times — no names. */
export interface KycReviewItem {
  readonly kycRecordId: string;
  readonly userId: string;
  readonly cause: KycInReviewCause;
  readonly method: KycMethod | null;
  readonly faceScoreBp: number | null;
  readonly docType: string | null;
  readonly docLast4: string | null;
  readonly duplicateMatches: number;
  readonly inReviewSince: Date;
  /** `inReviewSince + CFG-KYC-REVIEW-SLA`. */
  readonly slaDueAt: Date;
  readonly overdue: boolean;
}

export interface KycReviewDetail extends KycReviewItem {
  readonly status: KycStatus;
  /** Decrypted for the reviewer; each reveal writes one STAFF_REVEAL row. */
  readonly legalName: string | null;
  readonly dob: string | null;
  readonly provider: string | null;
  readonly retriesUsed: number;
  readonly retriesLeft: number;
  readonly attempts: readonly {
    readonly attemptId: string;
    readonly status: string;
    readonly faceScoreBp: number | null;
    readonly failureReason: string | null;
    readonly createdAt: Date;
    readonly completedAt: Date | null;
  }[];
  /** Matched records' masked facts (status, last four, created date); never their names. */
  readonly duplicates: readonly {
    readonly kycRecordId: string;
    readonly signalType: string;
    readonly status: KycStatus;
    readonly docLast4: string | null;
    readonly createdAt: Date;
  }[];
  readonly documentImages: KycReviewMaterial['images'];
}

/** Input of `kyc.decideReview` (§8.7). */
export interface KycReviewInput {
  /** APPROVE: the staff reason code; REJECT / REQUEST_RESUBMISSION: the decision's reason enum. */
  readonly reason: string;
  /** APPROVE of a record without a legal name or birth date: required; refused when the record has them. */
  readonly legalName?: string | undefined;
  readonly dob?: string | undefined;
}

export interface KycReviewOutcome {
  readonly status: KycStatus;
  readonly retriesLeft: number;
  /** What the decision changed, for the caller's audit row (codes and counts only). */
  readonly before: { readonly status: KycStatus; readonly retriesUsed: number };
  readonly after: {
    readonly status: KycStatus;
    readonly retriesUsed: number;
    readonly outcomeReason: string | null;
    readonly identityEnteredByStaff: boolean;
  };
}

function oneOf<T extends string>(values: readonly T[], value: string, column: string): T {
  if (!(values as readonly string[]).includes(value)) {
    throw new Error(`${column} ${value} is not a known value`);
  }
  return value as T;
}

const invalid = (path: string, code: string): DomainError =>
  new DomainError('VALIDATION_FAILED', { errors: [{ path, code }] });

@Injectable()
export class KycReview {
  private readonly logger = new Logger('KycReview');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    @Inject(KycProvider) private readonly provider: KycProvider,
  ) {}

  /**
   * `kyc.listInReview({ cursor })` (§8.7): IN_REVIEW records, oldest first, with the queue counts. The first page
   * also reports the gauge `access.kyc.in_review_oldest_seconds` (backoffice spec §8.2, OP-8).
   */
  async listInReview(
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ): Promise<{
    items: KycReviewItem[];
    nextCursor: string | null;
    counts: { inReview: number; overdue: number };
  }> {
    const limit = options.limit ?? 50;
    const after = options.cursor === undefined ? null : decodeCursor(options.cursor);
    if (options.cursor !== undefined && after === null) throw invalid('cursor', 'invalid');
    const slaMs = (await this.config.get('CFG-KYC-REVIEW-SLA')) * HOUR_MS;
    const now = this.clock.now();
    const rows = await this.db.query(kycInReview, after?.at ?? null, after?.id ?? null, limit + 1);
    const [counts] = await this.db.query(kycInReviewCounts, new Date(now.getTime() - slaMs));
    if (after === null) {
      const oldest = counts?.oldest ?? null;
      this.metrics.emit(
        'access.kyc.in_review_oldest_seconds',
        oldest === null ? 0 : Math.max(0, (now.getTime() - oldest.getTime()) / 1000),
        'Seconds',
      );
    }
    const items = rows.slice(0, limit).map((r) => this.item(r, slaMs, now));
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeCursor(last.inReviewSince, last.kycRecordId)
          : null,
      counts: { inReview: counts?.in_review ?? 0, overdue: counts?.overdue ?? 0 },
    };
  }

  /**
   * `kyc.getForReview(kycRecordId, staff, purpose)` (§8.7): the queue item plus the decrypted legal name and birth
   * date (one STAFF_REVEAL row per field, with the staff actor and purpose, in the same transaction), the attempt
   * history, the duplicate matches (masked) and the provider's review images (none with the stub). `NOT_FOUND` for a
   * record that was never in review.
   */
  async getForReview(kycRecordId: string, staff: Actor, purpose: string): Promise<KycReviewDetail> {
    if (staff.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    const record = await this.record(kycRecordId);
    const material =
      record.provider_ref === null ? null : await this.reviewMaterial(record.provider_ref);
    const slaMs = (await this.config.get('CFG-KYC-REVIEW-SLA')) * HOUR_MS;
    const maxRetries = await this.config.get('CFG-KYC-MAX-RETRIES');
    return this.db.tx(async () => {
      const now = this.clock.now();
      const reveal = async (
        column: 'legal_name_enc' | 'dob_enc',
        field: string,
        value: Buffer | null,
      ): Promise<string | null> => {
        if (value === null) return null;
        await this.db.execute(
          insertSensitiveAccess,
          uuidv7({ msecs: now.getTime() }),
          now,
          record.user_id,
          'STAFF_REVEAL' satisfies SensitiveAccessKind,
          field,
          'STAFF',
          staff.id,
          purpose,
        );
        return (
          await this.crypto.decrypt(Buffer.from(value), kycContext(column, record.id))
        ).toString('utf8');
      };
      const legalName = await reveal('legal_name_enc', 'legal_name', record.legal_name_enc);
      const dob = await reveal('dob_enc', 'dob', record.dob_enc);
      const attempts = await this.db.query(kycAttemptsOfRecord, record.id);
      const duplicates = await this.db.query(kycDuplicatesOfRecord, record.id);
      return {
        ...this.item(record, slaMs, now),
        status: oneOf(KYC_STATUSES, record.status, 'kyc_record.status'),
        legalName,
        dob,
        provider: record.provider,
        retriesUsed: record.retries_used,
        retriesLeft: Math.max(0, maxRetries - record.retries_used),
        attempts: attempts.map((a) => ({
          attemptId: a.id,
          status: a.status,
          faceScoreBp: a.face_score_bp,
          failureReason: a.failure_reason,
          createdAt: a.created_at,
          completedAt: a.completed_at,
        })),
        duplicates: duplicates.map((d) => ({
          kycRecordId: d.kyc_record_id,
          signalType: d.signal_type,
          status: oneOf(KYC_STATUSES, d.status, 'kyc_record.status'),
          docLast4: d.doc_last4,
          createdAt: d.created_at,
        })),
        documentImages: material?.images ?? [],
      };
    });
  }

  /**
   * `kyc.decideReview(kycRecordId, decision, input, staff)` (§8.7; backoffice spec §8.1), on the caller's transaction
   * (`db.tx` joins). The record must be IN_REVIEW, else `STATE_CONFLICT` (`currentStatus`).
   * - APPROVE → VERIFIED: `legalName` and `dob` are required when the record lacks them and refused otherwise; an
   *   under-age birth date is refused (`under_age`: reject with `UNDER_AGE`); another VERIFIED record with the same
   *   identity → `STATE_CONFLICT` with `cause: DUPLICATE_VERIFIED_IDENTITY`. Display name from the legal name, the
   *   provider's face template as the face reference, `access.kyc.verified` (with the resume of the last attempt).
   * - REJECT → REJECTED with the reason; one retry counted, every retry for `DUPLICATE_IDENTITY` and
   *   `SUSPECTED_FRAUD` (OP-10); `access.kyc.rejected`.
   * - REQUEST_RESUBMISSION → REJECTED (`RESUBMISSION_REQUESTED`), no retry counted; `access.kyc.rejected`.
   */
  async decideReview(
    kycRecordId: string,
    decision: KycReviewDecision,
    input: KycReviewInput,
    staff: Actor,
  ): Promise<KycReviewOutcome> {
    if (staff.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    const found = await this.record(kycRecordId);
    const material =
      decision === 'APPROVE' && found.provider_ref !== null
        ? await this.reviewMaterial(found.provider_ref)
        : null;
    const maxRetries = await this.config.get('CFG-KYC-MAX-RETRIES');
    return this.db.tx(async () => {
      await this.db.lockSet([
        { table: 'idn_user', keys: [found.user_id], mode: 'share' },
        { table: 'kyc_record', keys: [found.user_id] },
        { table: 'usr_profile', keys: [found.user_id] },
      ]);
      const record = await this.record(kycRecordId);
      if (record.status !== 'IN_REVIEW') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: record.status });
      }
      const now = this.clock.now();
      const before = {
        status: 'IN_REVIEW' as const,
        retriesUsed: record.retries_used,
      };
      if (decision === 'APPROVE') {
        return this.approve(record, input, material, staff, now, before, maxRetries);
      }
      const final =
        decision === 'REJECT' &&
        (KYC_FINAL_REJECT_REASONS as readonly string[]).includes(input.reason);
      const retriesUsed =
        decision === 'REQUEST_RESUBMISSION'
          ? record.retries_used
          : final
            ? Math.max(record.retries_used + 1, maxRetries)
            : record.retries_used + 1;
      const outcomeReason =
        decision === 'REJECT'
          ? (input.reason as KycReviewRejectReason)
          : ('RESUBMISSION_REQUESTED' as const);
      const [rejected] = await this.db.query(
        rejectKycReview,
        record.id,
        now,
        staff.id,
        outcomeReason,
        retriesUsed,
      );
      if (rejected === undefined) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: record.status });
      }
      await recordKycStateEvent(this.db, {
        now,
        kycRecordId: record.id,
        from: 'IN_REVIEW',
        to: 'REJECTED',
        cause: `${decision}:${input.reason as KycReviewRejectReason | KycResubmissionReason}`,
        actor: { type: 'STAFF', id: staff.id },
      });
      const retriesLeft = Math.max(0, maxRetries - retriesUsed);
      await this.outbox.emit({
        name: 'access.kyc.rejected',
        aggregateType: 'kyc_record',
        aggregateId: record.id,
        payload: {
          userId: record.user_id,
          kycRecordId: record.id,
          outcomeReason,
          retriesLeft,
        },
      });
      return {
        status: 'REJECTED',
        retriesLeft,
        before,
        after: { status: 'REJECTED', retriesUsed, outcomeReason, identityEnteredByStaff: false },
      };
    });
  }

  private async approve(
    record: KycReviewDetailRow,
    input: KycReviewInput,
    material: KycReviewMaterial | null,
    staff: Actor,
    now: Date,
    before: KycReviewOutcome['before'],
    maxRetries: number,
  ): Promise<KycReviewOutcome> {
    const missing = record.legal_name_enc === null || record.dob_enc === null;
    if (missing) {
      if (record.legal_name_enc === null && input.legalName === undefined) {
        throw invalid('legalName', 'required');
      }
      if (record.dob_enc === null && input.dob === undefined) throw invalid('dob', 'required');
    }
    if (record.legal_name_enc !== null && input.legalName !== undefined) {
      throw invalid('legalName', 'not_allowed');
    }
    if (record.dob_enc !== null && input.dob !== undefined) throw invalid('dob', 'not_allowed');

    const legalName =
      input.legalName === undefined
        ? await this.decrypt('legal_name_enc', record.id, record.legal_name_enc)
        : canonicalLegalName(input.legalName);
    const dob = input.dob ?? (await this.decrypt('dob_enc', record.id, record.dob_enc));
    if (legalName === null || legalName === '') throw invalid('legalName', 'required');
    const age = dob === null ? null : ageOn(dob, now);
    if (age === null) throw invalid('dob', 'invalid');
    if (age < (await this.config.get('CFG-MIN-AGE'))) throw invalid('dob', 'under_age');

    // A name and birth date entered by staff give the identity its dedup key when the provider gave none (§8.3).
    const dedupKey =
      record.dedup_key_hmac === null
        ? this.crypto.blindIndex('DOCUMENT', `NAME_DOB:${legalName.toLowerCase()}:${dob}`)
        : null;
    const holderKey = dedupKey ?? record.dedup_key_hmac;
    if (holderKey !== null) {
      const [holder] = await this.db.query(verifiedDedupHolder, Buffer.from(holderKey), record.id);
      if (holder !== undefined) {
        throw new DomainError('STATE_CONFLICT', {
          currentStatus: 'IN_REVIEW',
          cause: 'DUPLICATE_VERIFIED_IDENTITY',
        });
      }
    }
    await this.db.savepoint('kyc_review_approve');
    try {
      const [approved] = await this.db.query(
        approveKycReview,
        record.id,
        now,
        staff.id,
        input.legalName === undefined
          ? null
          : await this.encrypt(legalName, 'legal_name_enc', record.id),
        input.dob === undefined ? null : await this.encrypt(input.dob, 'dob_enc', record.id),
        dedupKey,
      );
      if (approved === undefined) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: record.status });
      }
      await this.db.releaseSavepoint('kyc_review_approve');
    } catch (error) {
      if (sqlStateOf(error) !== '23505') throw error;
      // Another account verified the same identity meanwhile (partial unique index, schema §5.8).
      await this.db.rollbackToSavepoint('kyc_review_approve');
      await this.db.releaseSavepoint('kyc_review_approve');
      throw new DomainError('STATE_CONFLICT', {
        currentStatus: 'IN_REVIEW',
        cause: 'DUPLICATE_VERIFIED_IDENTITY',
      });
    }
    await recordKycStateEvent(this.db, {
      now,
      kycRecordId: record.id,
      from: 'IN_REVIEW',
      to: 'VERIFIED',
      cause: 'APPROVE',
      actor: { type: 'STAFF', id: staff.id },
    });
    const name = nameFromLegalName(legalName);
    if (name !== null) {
      await this.db.execute(
        setNameFromKyc,
        record.user_id,
        now,
        name.firstName,
        name.lastNameInitial,
      );
    }
    if (material?.faceTemplateRef !== null && material?.faceTemplateRef !== undefined) {
      await this.db.execute(
        upsertFaceTemplate,
        uuidv7({ msecs: now.getTime() }),
        now,
        record.id,
        material.faceTemplateRef,
      );
    }
    const attempts = await this.db.query(kycAttemptsOfRecord, record.id);
    const resume = resumeOf(attempts.at(-1)?.context_ref ?? null);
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
    return {
      status: 'VERIFIED',
      retriesLeft: Math.max(0, maxRetries - record.retries_used),
      before,
      after: {
        status: 'VERIFIED',
        retriesUsed: record.retries_used,
        outcomeReason: null,
        identityEnteredByStaff: input.legalName !== undefined,
      },
    };
  }

  private item(row: KycReviewRow, slaMs: number, now: Date): KycReviewItem {
    const slaDueAt = new Date(row.in_review_since.getTime() + slaMs);
    return {
      kycRecordId: row.id,
      userId: row.user_id,
      cause: oneOf(KYC_IN_REVIEW_CAUSES, row.cause, 'kyc_state_event.cause'),
      method: row.method === null ? null : oneOf(KYC_METHODS, row.method, 'kyc_record.method'),
      faceScoreBp: row.face_score_bp,
      docType: row.doc_type,
      docLast4: row.doc_last4,
      duplicateMatches: row.duplicate_matches,
      inReviewSince: row.in_review_since,
      slaDueAt,
      overdue: row.status === 'IN_REVIEW' && now.getTime() > slaDueAt.getTime(),
    };
  }

  private async record(kycRecordId: string): Promise<KycReviewDetailRow> {
    const [row] = UUID.test(kycRecordId) ? await this.db.query(kycReviewRecord, kycRecordId) : [];
    if (row === undefined) throw new DomainError('NOT_FOUND');
    return row;
  }

  /** The provider's review material; an unreachable provider shows no images (the decision does not need them). */
  private async reviewMaterial(providerRef: string): Promise<KycReviewMaterial | null> {
    try {
      return await this.db.detached(() => this.provider.getReviewMaterial(providerRef));
    } catch (error) {
      this.logger.warn(`KYC review material unavailable: ${(error as Error).name}`);
      return null;
    }
  }

  private async decrypt(
    column: 'legal_name_enc' | 'dob_enc',
    kycRecordId: string,
    value: Buffer | null,
  ): Promise<string | null> {
    if (value === null) return null;
    return (
      await this.crypto.decrypt(Buffer.from(value), kycContext(column, kycRecordId))
    ).toString('utf8');
  }

  private encrypt(
    value: string,
    column: 'legal_name_enc' | 'dob_enc',
    kycRecordId: string,
  ): Promise<Buffer> {
    return this.crypto.encrypt(Buffer.from(value, 'utf8'), kycContext(column, kycRecordId));
  }
}

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (iso === undefined || id === undefined || !UUID.test(id)) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : { at, id };
}

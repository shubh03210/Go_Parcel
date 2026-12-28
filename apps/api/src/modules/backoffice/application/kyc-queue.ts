// KYC review queue `/admin/kyc` (backoffice spec §8, §11; KYC-002; access spec §8.7; P3-10a). Reads and decisions go
// through access's `AccessKycReview` contract, which owns the KYC state machine and logs every reveal
// (`idn_sensitive_access` STAFF_REVEAL); this queue writes the audit row of each decision in the same transaction.
import {
  type Actor,
  KYC_REVIEW_PURPOSE,
  type KycReviewDecision,
  type KycReviewDecisionResponse,
  type KycReviewDetailResponse,
  type KycReviewListResponse,
  type KycReviewSummary,
  type ReviewPageQuery,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Audit } from '../../../platform/audit/index.js';
import { Db } from '../../../platform/db/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { AccessKycReview, type KycReviewItem } from '../../access/contracts/index.js';
import { recordDecision } from './queue-support.js';

@Injectable()
export class KycQueue {
  constructor(
    private readonly db: Db,
    private readonly kyc: AccessKycReview,
    private readonly audit: Audit,
    private readonly metrics: Metrics,
  ) {}

  /** `GET /admin/kyc/reviews`: IN_REVIEW records, oldest first, with `slaDueAt`; no names. */
  async list(query: ReviewPageQuery): Promise<KycReviewListResponse> {
    const page = await this.kyc.listInReview({ cursor: query.cursor, limit: query.limit });
    return { items: page.items.map(summary), nextCursor: page.nextCursor, counts: page.counts };
  }

  /** `GET /admin/kyc/reviews/{id}`: legal name and birth date revealed (logged), attempts, duplicates, images. */
  async detail(kycRecordId: string, staff: Actor): Promise<KycReviewDetailResponse> {
    const d = await this.kyc.getForReview(kycRecordId, staff, KYC_REVIEW_PURPOSE);
    return {
      ...summary(d),
      status: d.status,
      legalName: d.legalName,
      dob: d.dob,
      provider: d.provider,
      retriesUsed: d.retriesUsed,
      retriesLeft: d.retriesLeft,
      attempts: d.attempts.map((a) => ({
        attemptId: a.attemptId,
        status: a.status,
        faceScoreBp: a.faceScoreBp,
        failureReason: a.failureReason,
        createdAt: a.createdAt.toISOString(),
        completedAt: a.completedAt?.toISOString() ?? null,
      })),
      duplicates: d.duplicates.map((m) => ({
        kycRecordId: m.kycRecordId,
        signalType: m.signalType,
        status: m.status,
        docLast4: m.docLast4,
        createdAt: m.createdAt.toISOString(),
      })),
      documentImages: d.documentImages.map((i) => ({ label: i.label, url: i.url })),
    };
  }

  /** `POST …/approve | /reject | /request-resubmission` (§8.1): access's decision, then the audit row. */
  async decide(
    kycRecordId: string,
    decision: KycReviewDecision,
    input: {
      reason: string;
      legalName?: string | undefined;
      dob?: string | undefined;
      note?: string | undefined;
    },
    staff: Actor,
  ): Promise<KycReviewDecisionResponse> {
    const outcome = await this.db.tx(async () => {
      const result = await this.kyc.decideReview(
        kycRecordId,
        decision,
        { reason: input.reason, legalName: input.legalName, dob: input.dob },
        staff,
      );
      await this.audit.record({
        action: 'KYC_REVIEW_DECIDE',
        entityType: 'kyc_record',
        entityId: kycRecordId,
        reasonCode: input.reason,
        note: input.note ?? null,
        actor: staff,
        before: result.before,
        after: { decision, ...result.after },
      });
      return result;
    });
    recordDecision(this.metrics, 'KYC', decision);
    return { status: outcome.status, retriesLeft: outcome.retriesLeft };
  }
}

function summary(item: KycReviewItem): KycReviewSummary {
  return {
    kycRecordId: item.kycRecordId,
    userId: item.userId,
    cause: item.cause,
    method: item.method,
    faceScoreBp: item.faceScoreBp,
    docType: item.docType,
    docLast4: item.docLast4,
    duplicateMatches: item.duplicateMatches,
    inReviewSince: item.inReviewSince.toISOString(),
    slaDueAt: item.slaDueAt.toISOString(),
    overdue: item.overdue,
  };
}

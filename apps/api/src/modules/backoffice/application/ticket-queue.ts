// Ticket queue `/admin/tickets` (backoffice spec §7, §11; TRIP-002; network spec §9; P3-10a). Tickets are not review
// items: the queue reads network's PENDING proofs. The detail read decrypts the PNR (network writes one `PNR_VIEW` row
// per read). Decisions call `network.tickets.decide` — approve re-runs the publish checks (a failure returns the typed
// error and changes nothing, OP-15) — and are audited here in the request's transaction.
import {
  type Actor,
  type PendingTicketListResponse,
  type PendingTicketSummary,
  type ReviewPageQuery,
  type TicketDecision,
  type TicketDecisionResponse,
  type TicketRejectReason,
  TICKET_REVIEW_PURPOSE,
  type TicketReviewResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Audit } from '../../../platform/audit/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Db } from '../../../platform/db/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { NetworkTickets, type PendingTicket } from '../../network/contracts/index.js';
import { pageOf, recordDecision } from './queue-support.js';

@Injectable()
export class TicketQueue {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly tickets: NetworkTickets,
    private readonly audit: Audit,
    private readonly metrics: Metrics,
  ) {}

  /** `GET /admin/tickets`: oldest first, with trip facts, mismatch hints and age; no PNR, no names. */
  async list(query: ReviewPageQuery): Promise<PendingTicketListResponse> {
    const page = await this.tickets.listPending(pageOf(query));
    const now = this.clock.now().getTime();
    return {
      items: page.items.map((t) => ({
        ...facts(t),
        ageSeconds: Math.max(0, Math.floor((now - t.submittedAt.getTime()) / 1000)),
      })),
      nextCursor: page.nextCursor,
      counts: { pending: await this.tickets.countPending() },
    };
  }

  /** `GET /admin/tickets/{proofId}`: OCR result, hints, a 5-minute image URL and the PNR (logged `PNR_VIEW`). */
  async detail(proofId: string, staff: Actor): Promise<TicketReviewResponse> {
    const review = await this.tickets.getForReview(proofId, staff, TICKET_REVIEW_PURPOSE);
    return {
      ...facts(review),
      travelerId: review.travelerId,
      ocr:
        review.ocr === null
          ? null
          : {
              confidence: review.ocr.confidence,
              name: review.ocr.name ?? null,
              date: review.ocr.date ?? null,
              number: review.ocr.number ?? null,
              origin: review.ocr.origin ?? null,
              destination: review.ocr.destination ?? null,
            },
      downloadUrl: review.downloadUrl,
      pnr: review.pnr,
    };
  }

  /**
   * `POST …/approve | /reject | /request-reupload` (§7): network's decision, then the audit row (reason code, proof
   * and trip ids, before/after statuses) in the same transaction.
   */
  async decide(
    proofId: string,
    decision: TicketDecision,
    input: { reason: string; note?: string | undefined },
    staff: Actor,
  ): Promise<TicketDecisionResponse> {
    const outcome = await this.db.tx(async () => {
      const result = await this.tickets.decide(
        proofId,
        decision,
        decision === 'APPROVE' ? null : (input.reason as TicketRejectReason),
        staff,
      );
      await this.audit.record({
        action: 'TICKET_REVIEW_DECIDE',
        entityType: 'rte_ticket_proof',
        entityId: proofId,
        reasonCode: input.reason,
        note: input.note ?? null,
        actor: staff,
        before: {
          proofStatus: result.proofStatusBefore,
          tripStatus: result.tripStatusBefore,
          tripId: result.tripId,
        },
        after: {
          decision,
          proofStatus: result.proofStatus,
          tripStatus: result.tripStatus,
          tripId: result.tripId,
        },
      });
      return result;
    });
    recordDecision(this.metrics, 'TICKET', decision);
    return { proofStatus: outcome.proofStatus, tripStatus: outcome.tripStatus };
  }
}

function facts(
  t: Pick<
    PendingTicket,
    | 'proofId'
    | 'tripId'
    | 'mode'
    | 'tripStatus'
    | 'trainNumber'
    | 'travelDate'
    | 'originPlaceId'
    | 'destinationPlaceId'
    | 'ocrStatus'
    | 'hints'
    | 'submittedAt'
  >,
): Omit<PendingTicketSummary, 'ageSeconds'> {
  return {
    proofId: t.proofId,
    tripId: t.tripId,
    mode: t.mode,
    tripStatus: t.tripStatus,
    trainNumber: t.trainNumber,
    travelDate: t.travelDate,
    originPlaceId: t.originPlaceId,
    destinationPlaceId: t.destinationPlaceId,
    ocrStatus: t.ocrStatus,
    hints: t.hints === null ? null : { ...t.hints },
    submittedAt: t.submittedAt.toISOString(),
  };
}

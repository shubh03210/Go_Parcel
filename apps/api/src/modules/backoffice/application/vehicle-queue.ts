// Vehicle-document queue, the "Vehicles" tab of `/admin/kyc` (backoffice spec §9, OP-6; network spec §8.3, OP-14;
// KYC-005; P3-10a). Reads and decisions go through network's `NetworkVehicles` contract, which decrypts, decides and
// writes the audit rows itself (the detail read as `VEHICLE_DOCUMENT_VIEW`, the decision as `VEHICLE_REVIEW_DECIDE`
// with the staff reason code and note), so this queue does not audit a second time.
import {
  type Actor,
  type PendingVehicleDocumentListResponse,
  type ReviewPageQuery,
  type VehicleDocumentDecision,
  type VehicleDocumentDecisionResponse,
  type VehicleDocumentRejectReason,
  VEHICLE_REVIEW_PURPOSE,
  type VehicleDocumentReviewResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Metrics } from '../../../platform/metrics/index.js';
import { NetworkVehicles } from '../../network/contracts/index.js';
import { pageOf, recordDecision } from './queue-support.js';

@Injectable()
export class VehicleQueue {
  constructor(
    private readonly vehicles: NetworkVehicles,
    private readonly metrics: Metrics,
  ) {}

  /** `GET /admin/vehicle-documents`: PENDING documents, oldest first. */
  async list(query: ReviewPageQuery): Promise<PendingVehicleDocumentListResponse> {
    const page = await this.vehicles.listPendingDocuments(pageOf(query));
    return {
      items: page.items.map((d) => ({
        documentId: d.documentId,
        vehicleId: d.vehicleId,
        ownerId: d.ownerId,
        kind: d.kind,
        submittedAt: d.submittedAt.toISOString(),
      })),
      nextCursor: page.nextCursor,
    };
  }

  /** `GET /admin/vehicle-documents/{id}`: decrypted number and name, licence name comparison, image URL. */
  async detail(documentId: string, staff: Actor): Promise<VehicleDocumentReviewResponse> {
    return this.vehicles.getDocumentForReview(documentId, staff, VEHICLE_REVIEW_PURPOSE);
  }

  /** `POST …/approve | /reject`: network's decision (audited by network with the reason code and note). */
  async decide(
    documentId: string,
    decision: VehicleDocumentDecision,
    input: { reason: string; nameMatchConfirmed?: boolean | undefined; note?: string | undefined },
    staff: Actor,
  ): Promise<VehicleDocumentDecisionResponse> {
    const result = await this.vehicles.decideDocument(
      documentId,
      decision,
      decision === 'REJECT'
        ? { reason: input.reason as VehicleDocumentRejectReason, note: input.note }
        : {
            staffReason: input.reason,
            nameMatchConfirmed: input.nameMatchConfirmed,
            note: input.note,
          },
      staff,
    );
    recordDecision(this.metrics, 'VEHICLE_DOCUMENT', decision);
    return result;
  }
}

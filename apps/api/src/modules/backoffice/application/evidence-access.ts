// Staff evidence commands (custody spec §9.4, §9.6, OP-13, OP-36; PRD §3.5 "View evidence photos" ⚠ S, O, SA and
// "Export evidence (signed)" ⚠ O, SA; HAND-007, BR-15; P6-06). The route's `@Staff(command)` guard checked the role
// (refusals are audited by the kernel); here custody's contract writes `cur_evidence_access` and the audit entry is
// written in the same transaction, with the reason code and ids only (never a URL, key or photo).
import type {
  Actor,
  EvidenceAccessReason,
  EvidenceExportResponse,
  EvidenceViewResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Audit } from '../../../platform/audit/index.js';
import { Db } from '../../../platform/db/index.js';
import { CustodyEvidence, CustodyEvidenceExport } from '../../custody/contracts/index.js';

@Injectable()
export class EvidenceAccessCommands {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly evidence: CustodyEvidence,
    private readonly exporter: CustodyEvidenceExport,
  ) {}

  /** `POST /admin/deliveries/{id}/evidence/{eid}/view`: one access row + one `EVIDENCE_VIEW` audit row. */
  async view(
    deliveryId: string,
    evidenceId: string,
    input: { reasonCode: EvidenceAccessReason; note?: string | undefined },
    staff: Actor,
  ): Promise<EvidenceViewResponse> {
    const photo = await this.db.tx(async () => {
      const seen = await this.evidence.viewForStaff(
        deliveryId,
        evidenceId,
        staff,
        input.reasonCode,
        input.note ?? null,
      );
      await this.audit.record({
        action: 'EVIDENCE_VIEW',
        entityType: 'cur_evidence',
        entityId: seen.evidenceId,
        reasonCode: input.reasonCode,
        note: input.note ?? null,
        actor: staff,
        after: { deliveryId: seen.deliveryId, stage: seen.stage, status: seen.status },
      });
      return seen;
    });
    return {
      evidenceId: photo.evidenceId,
      deliveryId: photo.deliveryId,
      stage: photo.stage,
      status: photo.status,
      capturedAt: photo.capturedAt?.toISOString() ?? null,
      uploadedAt: photo.uploadedAt?.toISOString() ?? null,
      integrityFailed: photo.integrityFailed,
      url: photo.url,
      expiresAt: photo.expiresAt.toISOString(),
    };
  }

  /**
   * `POST /admin/deliveries/{id}/evidence-export`: the signed ZIP; the access rows (reason `EXPORT`) and one
   * `EVIDENCE_EXPORT` audit row (reason, export id, file count, manifest and ZIP SHA-256, key id) commit together.
   */
  async export(
    deliveryId: string,
    input: { reasonCode: EvidenceAccessReason; note?: string | undefined },
    staff: Actor,
  ): Promise<EvidenceExportResponse> {
    const result = await this.exporter.exportEvidence(
      deliveryId,
      staff,
      input.reasonCode,
      async (done) => {
        await this.audit.record({
          action: 'EVIDENCE_EXPORT',
          entityType: 'cur_delivery',
          entityId: done.deliveryId,
          reasonCode: input.reasonCode,
          note: input.note ?? null,
          actor: staff,
          after: {
            exportId: done.exportId,
            fileCount: done.fileCount,
            manifestSha256: done.manifestSha256,
            zipSha256: done.zipSha256,
            keyId: done.keyId,
          },
        });
      },
    );
    return {
      exportId: result.exportId,
      downloadUrl: result.downloadUrl,
      expiresAt: result.expiresAt.toISOString(),
      fileCount: result.fileCount,
      manifestSha256: result.manifestSha256,
      keyId: result.keyId,
    };
  }
}

// Vehicles and vehicle documents (network spec §3.3, §8.2, §8.3, §11; KYC-005, OP-3, OP-13, OP-14). The owner adds a
// car (`SWITCH-TRAVELER-ONBOARDING` → SERVICE_PAUSED while paused) and uploads its driving licence, registration
// certificate and insurance through the kernel `files` (purpose `vehicle_document`). Staff review each document
// (no provider in the pilot): the contracts `vehicles.listPendingDocuments`, `getDocumentForReview` and
// `decideDocument` are called by backoffice (queue and staff command `VEHICLE_REVIEW_DECIDE`, P3-10a).
// Locks (rank 2, OP-2): the user FOR SHARE (1), then the profile, then the vehicle FOR UPDATE, then its documents.
import {
  type Actor,
  type FileContentType,
  type LegalNameComparison,
  normalizeRegistration,
  parseObjectKey,
  type VehicleCreateRequest,
  type VehicleDocumentCompleteResponse,
  type VehicleDocumentDecision,
  type VehicleDocumentKind,
  type VehicleDocumentRejectReason,
  type VehicleDocumentStatus,
  type VehicleDocumentUploadRequest,
  type VehicleDocumentUploadResponse,
  type VehicleListResponse,
  type VehicleStatus,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Audit } from '../../../../platform/audit/index.js';
import { Clock } from '../../../../platform/clock/index.js';
import { Crypto } from '../../../../platform/crypto/index.js';
import { Db, sqlStateOf } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Files } from '../../../../platform/files/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { Switches } from '../../../../platform/switches/index.js';
import { AccessAccounts, AccessKyc } from '../../../access/contracts/index.js';
import { isUuid } from '../../trips/application/trip-records.js';
import { decodeCursor, encodeCursor, istDate } from '../../trips/domain/trip-rules.js';
import {
  allDocumentsVerified,
  documentErrors,
  isExpired,
  maskRegistration,
} from '../domain/vehicle-rules.js';
import {
  decideDocument,
  documentById,
  type DocumentRow,
  insertDocument,
  insertVehicle,
  insertVehicleStateEvent,
  newestDocuments,
  pendingDocuments,
  profileOf,
  submitDocument,
  transitionVehicle,
  vehicleById,
  type VehicleRow,
  vehiclesOfOwner,
  verifiedInsurance,
} from '../infrastructure/travelers.sql.js';
import { requireOnboarding } from './travel-settings.js';

const UNIQUE_VIOLATION = '23505';
const REVIEW_DOWNLOAD_TTL_SECONDS = 300;

const UPLOAD_ERRORS = {
  MISSING: 'upload_missing',
  TOO_LARGE: 'too_large',
  WRONG_TYPE: 'wrong_type',
  CHECKSUM_MISMATCH: 'checksum_mismatch',
  METADATA: 'wrong_type', // not raised here (no `refuseMetadata`); the kernel's evidence-photo check (P6-06)
} as const;

type DocumentSecret = 'number_enc' | 'name_on_doc_enc';

/** AAD of the registration (§8.2): `trv_vehicle.registration_enc:<vehicleId>`. */
export const registrationContext = (vehicleId: string): string =>
  `trv_vehicle.registration_enc:${vehicleId}`;

/** AAD of a document column (§8.3): `trv_vehicle_document.<column>:<documentId>`. */
export const documentContext = (column: DocumentSecret, documentId: string): string =>
  `trv_vehicle_document.${column}:${documentId}`;

export interface PendingVehicleDocument {
  readonly documentId: string;
  readonly vehicleId: string;
  readonly ownerId: string;
  readonly kind: VehicleDocumentKind;
  readonly submittedAt: Date;
}

export interface VehicleDocumentReview {
  readonly documentId: string;
  readonly vehicleId: string;
  readonly ownerId: string;
  readonly kind: VehicleDocumentKind;
  readonly status: VehicleDocumentStatus;
  readonly expiresOn: string | null;
  readonly vehicleStatus: VehicleStatus;
  readonly makeModel: string;
  readonly colour: string;
  /** Decrypted for ops in review (§11.1); the read is audited. */
  readonly registration: string;
  readonly number: string | null;
  readonly nameOnDocument: string | null;
  /** Driving licence: the KYC legal-name comparison (access OP-11), never the legal name itself. */
  readonly nameComparison: LegalNameComparison | null;
  readonly downloadUrl: string;
}

export interface DocumentDecisionInput {
  readonly reason?: VehicleDocumentRejectReason | null | undefined;
  /** Licence approval when the comparison is not MATCH: the staff member confirms the name (audited, §8.3). */
  readonly nameMatchConfirmed?: boolean | undefined;
  /** APPROVE: the staff reason code of the backoffice command (`STAFF_REASON_CODE`), recorded in the audit row. */
  readonly staffReason?: string | undefined;
  /** The staff note of the backoffice command, recorded in the audit row. */
  readonly note?: string | undefined;
}

@Injectable()
export class Vehicles {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly files: Files,
    private readonly switches: Switches,
    private readonly audit: Audit,
    private readonly accounts: AccessAccounts,
    private readonly kyc: AccessKyc,
  ) {}

  /**
   * `POST /vehicles` (§8.2): ACTIVE account, onboarding not paused, a profile with the rules accepted (OP-24, else
   * `TRAVEL_SETUP_REQUIRED`); the registration encrypted and blind-indexed; a duplicate → `STATE_CONFLICT` with
   * nothing about the other owner.
   */
  async create(ownerId: string, input: VehicleCreateRequest): Promise<{ vehicleId: string }> {
    const registration = normalizeRegistration(input.registration);
    const vehicleId = uuidv7();
    await this.db.tx(async () => {
      await this.accounts.requireActive(ownerId);
      await requireOnboarding(this.switches);
      await this.db.lockSet([{ table: 'trv_traveler_profile', keys: [ownerId], mode: 'share' }]);
      const [profile] = await this.db.query(profileOf, ownerId);
      if (profile?.rules_accepted_at === null || profile?.rules_accepted_at === undefined) {
        throw new DomainError('TRAVEL_SETUP_REQUIRED');
      }
      const now = this.clock.now();
      const registrationEnc = await this.crypto.encrypt(
        Buffer.from(registration, 'utf8'),
        registrationContext(vehicleId),
      );
      try {
        await this.db.execute(
          insertVehicle,
          vehicleId,
          now,
          ownerId,
          registrationEnc,
          this.crypto.blindIndex('REGISTRATION', registration),
          input.makeModel,
          input.colour,
        );
      } catch (error) {
        if (sqlStateOf(error) === UNIQUE_VIOLATION) throw new DomainError('STATE_CONFLICT');
        throw error;
      }
      await this.stateEvent(vehicleId, null, 'PENDING', 'CREATED', { type: 'USER', id: ownerId });
    });
    return { vehicleId };
  }

  /** `GET /vehicles` (§8.2): own vehicles, masked registration, newest document of each kind, insurance expiry. */
  async list(ownerId: string): Promise<VehicleListResponse> {
    const vehicles = await this.db.query(vehiclesOfOwner, ownerId);
    const ids = vehicles.map((v) => v.id);
    const [documents, insurance] = await Promise.all([
      this.db.query(newestDocuments, ids),
      this.db.query(verifiedInsurance, ids),
    ]);
    const items = [];
    for (const v of vehicles) {
      const registration = await this.registrationOf(v);
      items.push({
        id: v.id,
        registrationMasked: maskRegistration(registration),
        makeModel: v.make_model,
        colour: v.colour,
        status: v.status,
        verifiedAt: v.verified_at?.toISOString() ?? null,
        documents: documents
          .filter((d) => d.vehicle_id === v.id)
          .map((d) => ({
            id: d.id,
            kind: d.kind,
            status: d.status,
            expiresOn: d.expires_on,
            createdAt: d.created_at.toISOString(),
          })),
        insuranceExpiresOn: insurance.find((i) => i.vehicle_id === v.id)?.expires_on ?? null,
      });
    }
    return { items };
  }

  /**
   * `POST /vehicles/{id}/documents` (§8.3 step 1): a document row in UPLOADING and a signed upload URL. INSURANCE
   * needs `expiresOn`; an insurance already expired → `VEHICLE_INSURANCE_EXPIRED`; another expired document →
   * `VALIDATION_FAILED` `expired`. Number and name encrypted per row.
   */
  async requestDocumentUpload(
    ownerId: string,
    vehicleId: string,
    input: VehicleDocumentUploadRequest & { contentType: FileContentType },
  ): Promise<VehicleDocumentUploadResponse> {
    await this.ownVehicle(vehicleId, ownerId);
    const errors = documentErrors(input);
    if (errors.length > 0) throw new DomainError('VALIDATION_FAILED', { errors });
    if (isExpired(input.expiresOn, istDate(this.clock.now()))) {
      if (input.kind === 'INSURANCE') throw new DomainError('VEHICLE_INSURANCE_EXPIRED');
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'expiresOn', code: 'expired' }],
      });
    }
    const objectKey = this.files.objectKeyFor('vehicle_document', vehicleId, input.contentType);
    const parts = parseObjectKey(objectKey);
    if (parts === null) throw new Error(`unparseable vehicle document key ${objectKey}`);
    const documentId = parts.fileId;
    await this.db.tx(async () => {
      await this.db.lockSet([
        { table: 'idn_user', keys: [ownerId], mode: 'share' },
        { table: 'trv_vehicle', keys: [vehicleId] },
      ]);
      await this.ownVehicle(vehicleId, ownerId);
      await this.db.execute(
        insertDocument,
        documentId,
        this.clock.now(),
        vehicleId,
        input.kind,
        objectKey,
        await this.encrypt('number_enc', documentId, input.number),
        await this.encrypt('name_on_doc_enc', documentId, input.nameOnDocument),
        input.expiresOn ?? null,
      );
    });
    const { uploadUrl } = await this.db.detached(() =>
      this.files.createUploadUrl({
        purpose: 'vehicle_document',
        objectKey,
        contentType: input.contentType,
        maxBytes: input.byteSize,
      }),
    );
    return {
      documentId,
      upload: { url: uploadUrl, method: 'PUT', headers: { 'content-type': input.contentType } },
    };
  }

  /**
   * `POST /vehicles/{id}/documents/{docId}/complete` (§8.3 step 2, OP-4): `files.verifyUpload` outside the
   * transaction, then UPLOADING → PENDING and the replica copy. A VERIFIED (or REJECTED) vehicle goes back to PENDING
   * for review (`DOCUMENTS_SUBMITTED`). A repeat for a document already submitted returns its status.
   */
  async completeDocumentUpload(
    ownerId: string,
    vehicleId: string,
    documentId: string,
    sha256: string,
  ): Promise<VehicleDocumentCompleteResponse> {
    await this.ownVehicle(vehicleId, ownerId);
    const document = await this.documentOf(vehicleId, documentId);
    if (document.status !== 'UPLOADING') return { status: document.status };
    const verified = await this.db.detached(() =>
      this.files.verifyUpload(document.object_key, sha256),
    );
    if (!verified.ok) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'upload', code: UPLOAD_ERRORS[verified.reason] }],
      });
    }
    await this.db.tx(async () => {
      await this.db.lockSet([
        { table: 'idn_user', keys: [ownerId], mode: 'share' },
        { table: 'trv_vehicle', keys: [vehicleId] },
        { table: 'trv_vehicle_document', keys: [vehicleId] },
      ]);
      const vehicle = await this.ownVehicle(vehicleId, ownerId);
      const now = this.clock.now();
      const done = await this.db.query(submitDocument, documentId, now);
      if (done.length === 0) {
        const [current] = await this.db.query(documentById, documentId);
        throw new DomainError('STATE_CONFLICT', { currentStatus: current?.status ?? 'UNKNOWN' });
      }
      if (vehicle.status === 'VERIFIED' || vehicle.status === 'REJECTED') {
        await this.transition(vehicleId, vehicle.status, 'PENDING', 'DOCUMENTS_SUBMITTED', {
          type: 'USER',
          id: ownerId,
        });
      }
      await this.files.scheduleReplication(document.object_key, sha256);
    });
    return { status: 'PENDING' };
  }

  /**
   * `vehicles.decideDocument` (§8.3 step 3, OP-14; backoffice command `VEHICLE_REVIEW_DECIDE`). The document must be
   * PENDING. APPROVE of a driving licence needs `access.compareLegalName` = MATCH or `nameMatchConfirmed: true`
   * (else `VALIDATION_FAILED` `name_mismatch` with `nameComparison`); when the newest document of every kind is
   * VERIFIED the vehicle becomes VERIFIED (`APPROVED`). REJECT needs a reason; the vehicle becomes REJECTED
   * (`REJECTED:<reason>`) until a new document is submitted. Audited in the same transaction (with the staff
   * member's name confirmation).
   */
  async decideDocument(
    documentId: string,
    decision: VehicleDocumentDecision,
    input: DocumentDecisionInput,
    staff: Actor,
  ): Promise<{ documentStatus: VehicleDocumentStatus; vehicleStatus: VehicleStatus }> {
    if (staff.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    const reason = input.reason ?? null;
    if (decision === 'REJECT' && reason === null) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'reason', code: 'required' }],
      });
    }
    const [found] = isUuid(documentId) ? await this.db.query(documentById, documentId) : [];
    if (found === undefined) throw new DomainError('NOT_FOUND');
    return this.db.tx(async () => {
      await this.db.lockSet([
        { table: 'trv_vehicle', keys: [found.vehicle_id] },
        { table: 'trv_vehicle_document', keys: [found.vehicle_id] },
      ]);
      const [vehicle] = await this.db.query(vehicleById, found.vehicle_id);
      const [document] = await this.db.query(documentById, documentId);
      if (vehicle === undefined || document === undefined) throw new DomainError('NOT_FOUND');
      if (document.status !== 'PENDING') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: document.status });
      }
      const now = this.clock.now();
      let nameComparison: LegalNameComparison | null = null;
      let vehicleStatus = vehicle.status;
      if (decision === 'APPROVE') {
        if (document.kind === 'DRIVING_LICENCE') {
          const name = await this.decrypt('name_on_doc_enc', document.id, document.name_on_doc_enc);
          nameComparison = await this.kyc.compareLegalName(vehicle.owner_id, name ?? '');
          if (nameComparison !== 'MATCH' && input.nameMatchConfirmed !== true) {
            throw new DomainError('VALIDATION_FAILED', {
              errors: [{ path: 'nameMatchConfirmed', code: 'name_mismatch' }],
              nameComparison,
            });
          }
        }
        await this.db.query(decideDocument, document.id, 'VERIFIED', staff.id, now);
        const newest = await this.db.query(newestDocuments, [vehicle.id]);
        if (vehicle.status !== 'VERIFIED' && allDocumentsVerified(newest)) {
          await this.transition(vehicle.id, vehicle.status, 'VERIFIED', 'APPROVED', staff);
          vehicleStatus = 'VERIFIED';
        }
      } else {
        await this.db.query(decideDocument, document.id, 'REJECTED', staff.id, now);
        if (vehicle.status !== 'REJECTED') {
          await this.transition(
            vehicle.id,
            vehicle.status,
            'REJECTED',
            `REJECTED:${reason ?? 'OTHER'}`,
            staff,
          );
          vehicleStatus = 'REJECTED';
        }
      }
      const documentStatus = decision === 'APPROVE' ? 'VERIFIED' : 'REJECTED';
      await this.audit.record({
        action: 'VEHICLE_REVIEW_DECIDE',
        entityType: 'trv_vehicle_document',
        entityId: document.id,
        reasonCode: decision === 'REJECT' ? reason : (input.staffReason ?? null),
        note: input.note ?? null,
        actor: staff,
        before: { status: document.status, vehicleStatus: vehicle.status },
        after: {
          decision,
          kind: document.kind,
          status: documentStatus,
          vehicleId: vehicle.id,
          vehicleStatus,
          kycComparison: nameComparison,
          matchConfirmedByStaff: nameComparison !== null && nameComparison !== 'MATCH',
        },
      });
      return { documentStatus, vehicleStatus };
    });
  }

  /** `vehicles.listPendingDocuments` (OP-14): the review queue, oldest first. */
  async listPendingDocuments(
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ): Promise<{ items: PendingVehicleDocument[]; nextCursor: string | null }> {
    const limit = options.limit ?? 50;
    const after = options.cursor === undefined ? null : decodeCursor(options.cursor);
    if (options.cursor !== undefined && after === null) {
      throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'cursor', code: 'invalid' }] });
    }
    const rows = await this.db.query(
      pendingDocuments,
      after?.createdAt ?? null,
      after?.id ?? null,
      limit + 1,
    );
    const items = rows.slice(0, limit).map((r) => ({
      documentId: r.id,
      vehicleId: r.vehicle_id,
      ownerId: r.owner_id,
      kind: r.kind,
      submittedAt: r.created_at,
    }));
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeCursor(last.submittedAt, last.documentId)
          : null,
    };
  }

  /**
   * `vehicles.getDocumentForReview` (§8.3, §11.1, §11.2): the document with its number and name decrypted, the
   * vehicle's registration, the licence's KYC name comparison and a short-lived download URL. Staff decrypts are
   * recorded in the kernel audit (there is no `trv_sensitive_access` table) with the purpose as the note.
   */
  async getDocumentForReview(
    documentId: string,
    staff: Actor,
    purpose: string,
  ): Promise<VehicleDocumentReview> {
    if (staff.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    const [document] = isUuid(documentId) ? await this.db.query(documentById, documentId) : [];
    if (document === undefined) throw new DomainError('NOT_FOUND');
    const downloadUrl = await this.db.detached(() =>
      this.files.createDownloadUrl(document.object_key, REVIEW_DOWNLOAD_TTL_SECONDS),
    );
    return this.db.tx(async () => {
      const [vehicle] = await this.db.query(vehicleById, document.vehicle_id);
      if (vehicle === undefined) throw new DomainError('NOT_FOUND');
      const nameOnDocument = await this.decrypt(
        'name_on_doc_enc',
        document.id,
        document.name_on_doc_enc,
      );
      const nameComparison =
        document.kind === 'DRIVING_LICENCE'
          ? await this.kyc.compareLegalName(vehicle.owner_id, nameOnDocument ?? '')
          : null;
      await this.audit.record({
        action: 'VEHICLE_DOCUMENT_VIEW',
        entityType: 'trv_vehicle_document',
        entityId: document.id,
        note: purpose,
        actor: staff,
        after: { kind: document.kind, vehicleId: vehicle.id },
      });
      return {
        documentId: document.id,
        vehicleId: vehicle.id,
        ownerId: vehicle.owner_id,
        kind: document.kind,
        status: document.status,
        expiresOn: document.expires_on,
        vehicleStatus: vehicle.status,
        makeModel: vehicle.make_model,
        colour: vehicle.colour,
        registration: await this.registrationOf(vehicle),
        number: await this.decrypt('number_enc', document.id, document.number_enc),
        nameOnDocument,
        nameComparison,
        downloadUrl,
      };
    });
  }

  // --- helpers ------------------------------------------------------------------------------------------------

  /** The owner's vehicle; `NOT_FOUND` when absent or someone else's (no existence leak, §10.1). */
  private async ownVehicle(vehicleId: string, ownerId: string): Promise<VehicleRow> {
    const [vehicle] = isUuid(vehicleId) ? await this.db.query(vehicleById, vehicleId) : [];
    if (vehicle?.owner_id !== ownerId) throw new DomainError('NOT_FOUND');
    return vehicle;
  }

  private async documentOf(vehicleId: string, documentId: string): Promise<DocumentRow> {
    const [document] = isUuid(documentId) ? await this.db.query(documentById, documentId) : [];
    if (document?.vehicle_id !== vehicleId) throw new DomainError('NOT_FOUND');
    return document;
  }

  private async transition(
    vehicleId: string,
    from: VehicleStatus,
    to: VehicleStatus,
    cause: string,
    actor: Actor,
  ): Promise<void> {
    const updated = await this.db.query(transitionVehicle, vehicleId, from, to, this.clock.now());
    if (updated.length === 0) {
      const [row] = await this.db.query(vehicleById, vehicleId);
      throw new DomainError('STATE_CONFLICT', { currentStatus: row?.status ?? 'UNKNOWN' });
    }
    await this.stateEvent(vehicleId, from, to, cause, actor);
  }

  private async stateEvent(
    vehicleId: string,
    from: VehicleStatus | null,
    to: VehicleStatus,
    cause: string,
    actor: Actor,
  ): Promise<void> {
    await this.db.execute(
      insertVehicleStateEvent,
      uuidv7(),
      this.clock.now(),
      vehicleId,
      from,
      to,
      cause,
      actor.type,
      actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }

  private async registrationOf(vehicle: VehicleRow): Promise<string> {
    return (
      await this.crypto.decrypt(
        Buffer.from(vehicle.registration_enc),
        registrationContext(vehicle.id),
      )
    ).toString('utf8');
  }

  private async encrypt(
    column: DocumentSecret,
    documentId: string,
    value: string | undefined,
  ): Promise<Buffer | null> {
    return value === undefined
      ? null
      : this.crypto.encrypt(Buffer.from(value, 'utf8'), documentContext(column, documentId));
  }

  private async decrypt(
    column: DocumentSecret,
    documentId: string,
    value: Uint8Array | null,
  ): Promise<string | null> {
    return value === null
      ? null
      : (
          await this.crypto.decrypt(Buffer.from(value), documentContext(column, documentId))
        ).toString('utf8');
  }
}

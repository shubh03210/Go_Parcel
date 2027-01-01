// Evidence photos (custody spec §3.3, §9.1–§9.5; arch §8.10 steps 1–6; HAND-003, HAND-004 AC 4, HAND-007, BR-15,
// BR-29, BR-41; OP-12; P6-06).
// - Upload (§9.2): the browser asks for a signed, write-once upload URL with the photo's SHA-256, uploads straight to
//   the private bucket, then calls `complete`: the server downloads the object, checks size, real type, checksum and
//   (P6-06 decision) that no EXIF/XMP metadata rides along, then sets STORED with the server receipt time and schedules
//   the replica in the same transaction. Storage I/O never runs under a row lock; the row changes only under its
//   delivery's lock (rank 8) with conditional updates, so a duplicate or concurrent `complete` stores once.
// - Handover slots (OP-12): the verification opens one PENDING slot per handover round; `custody.sweep-photos` flags a
//   slot still PENDING at `due_at` once (`custody.delivery.photo_missing`); custody is never reversed and a late upload
//   still stores.
// - Reads (§9.4): parties per BR-15 with signed URLs of ≤ 5 min; staff with a reason, each view logged in
//   `cur_evidence_access`. An INTEGRITY_FAILED photo is served from the replica.
// - Integrity (§9.5): the custody source of `files.integrity-sweep`; a mismatch of the primary → INTEGRITY_FAILED.
import {
  type Actor,
  EVIDENCE_PER_STAGE_MAX,
  EVIDENCE_URL_TTL_SECONDS,
  type EvidenceAccessReason,
  type EvidenceStage,
  type EvidenceUploadFailure,
  FILE_EXTENSIONS,
  HANDOVER_EVIDENCE_STAGES,
  type HandoverStage,
  INTEGRITY_FAILED_CAUSE,
  DELIVERY_AGGREGATE,
  EVIDENCE_INTEGRITY_SAMPLE,
  EVIDENCE_RATE_LIMIT,
  SYSTEM_ACTOR_ID,
  TRAVELER_EVIDENCE_STAGES,
  type UploadableEvidenceStage,
} from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import {
  type FileReference,
  type FileReferenceSource,
  Files,
  type IntegrityProblem,
  ObjectExistsError,
} from '../../../platform/files/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import type { SweeperSpec } from '../../../platform/sweep/index.js';
import {
  type DeliveryRow,
  deliveryById,
  latestStageRound,
} from '../infrastructure/delivery.sql.js';
import {
  duePhotoIds,
  evidenceById,
  evidenceByObjectKey,
  evidenceCountOfStage,
  evidenceOfDelivery,
  type EvidenceRow,
  insertEvidenceAccess,
  insertEvidenceSlot,
  integritySample,
  markFlagged,
  markIntegrityFailed,
  markStored,
  openSlotOfStage,
  setUploadRequest,
} from '../infrastructure/evidence.sql.js';
import { Deliveries } from './deliveries.js';
import { PackingGap } from './reveal-alerts.js';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const HANDOVER = new Set<EvidenceStage>(HANDOVER_EVIDENCE_STAGES);
const TRAVELER_SEES = new Set<EvidenceStage>(TRAVELER_EVIDENCE_STAGES);

export interface UploadInput {
  readonly stage: UploadableEvidenceStage;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly contentType: 'image/jpeg' | 'image/webp';
  readonly capturedAt: Date;
}

export interface UploadGrant {
  readonly evidenceId: string;
  readonly uploadUrl: string;
  readonly expiresAt: Date;
}

export interface StoredEvidence {
  readonly evidenceId: string;
  readonly stage: EvidenceStage;
  readonly status: 'STORED';
  readonly uploadedAt: Date;
}

export interface EvidencePhoto {
  readonly evidenceId: string;
  readonly deliveryId: string;
  readonly stage: EvidenceStage;
  readonly status: EvidenceRow['status'];
  readonly capturedAt: Date | null;
  readonly uploadedAt: Date | null;
  readonly integrityFailed: boolean;
  readonly url: string;
  readonly expiresAt: Date;
}

const hasPhoto = (row: EvidenceRow): boolean =>
  (row.status === 'STORED' || row.status === 'INTEGRITY_FAILED') &&
  row.object_key !== null &&
  row.sha256 !== null;

/** Who of the delivery's parties the user is; anyone else sees `NOT_FOUND` (the delivery's existence is not told). */
function partyOf(delivery: DeliveryRow | undefined, userId: string): 'SENDER' | 'TRAVELER' {
  const id = userId.toLowerCase();
  if (delivery?.sender_id.toLowerCase() === id) return 'SENDER';
  if (delivery?.traveler_id.toLowerCase() === id) return 'TRAVELER';
  throw new DomainError('NOT_FOUND');
}

@Injectable()
export class Evidence {
  private readonly logger = new Logger('custody.evidence');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly files: Files,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly rateLimiter: RateLimiter,
    private readonly deliveries: Deliveries,
    private readonly packingGap: PackingGap,
  ) {}

  /**
   * §9.2 step 1 `POST /deliveries/{id}/evidence`: authorisation and stage per §9.1, the open PENDING row of the stage
   * reused (a retry; the handover slot opened at verification), else a new row up to `EVIDENCE_PER_STAGE_MAX`; then a
   * signed upload URL for `evidence/<deliveryId>/<evidenceId>.<ext>`. Account status never blocks (BR-41).
   */
  async requestUpload(
    userId: string,
    deliveryId: string,
    input: UploadInput,
  ): Promise<UploadGrant> {
    if (!isUuid(deliveryId)) throw new DomainError('NOT_FOUND');
    const [unlocked] = await this.db.query(deliveryById, deliveryId);
    partyOf(unlocked, userId);
    await this.rateLimiter.take(
      `evidence:delivery:${deliveryId.toLowerCase()}`,
      EVIDENCE_RATE_LIMIT,
    );
    const [maxKb, retryMinutes] = await Promise.all([
      this.config.get('CFG-PHOTO-MAX-KB'),
      this.config.get('CFG-UPLOAD-RETRY-MINUTES'),
    ]);
    if (input.sizeBytes > maxKb * 1024) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'sizeBytes', code: 'too_big' }],
      });
    }
    const grant = await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'cur_delivery', keys: [deliveryId] }]);
      const [delivery] = await this.db.query(deliveryById, deliveryId);
      const party = partyOf(delivery, userId);
      if (delivery === undefined) throw new DomainError('NOT_FOUND');
      await this.authoriseStage(delivery, party, input.stage);
      const now = this.clock.now();
      let [row] = await this.db.query(openSlotOfStage, delivery.id, input.stage);
      if (row === undefined) {
        const [count] = await this.db.query(evidenceCountOfStage, delivery.id, input.stage);
        if ((count?.n ?? 0) >= EVIDENCE_PER_STAGE_MAX) {
          throw new DomainError('VALIDATION_FAILED', {
            errors: [{ path: 'stage', code: 'too_many_photos' }],
          });
        }
        const id = uuidv7({ msecs: now.getTime() });
        // A handover stage's required photo has its slot from the verification (OP-12); an extra photo of that stage
        // is never flagged as missing, so it has no due time.
        const due = HANDOVER.has(input.stage)
          ? null
          : new Date(now.getTime() + retryMinutes * MINUTE_MS);
        await this.db.execute(
          insertEvidenceSlot,
          id,
          now,
          delivery.id,
          input.stage,
          'USER',
          userId,
          due,
        );
        [row] = await this.db.query(evidenceById, id);
      }
      if (row === undefined) throw new Error('evidence row vanished under its delivery lock');
      const objectKey = `evidence/${delivery.id}/${row.id}.${FILE_EXTENSIONS[input.contentType]}`;
      await this.db.query(
        setUploadRequest,
        row.id,
        now,
        objectKey,
        Buffer.from(input.sha256, 'hex'),
        input.sizeBytes,
        input.capturedAt,
      );
      return {
        evidenceId: row.id,
        objectKey,
        previousKey: row.object_key,
        expiresAt: row.due_at ?? new Date(now.getTime() + retryMinutes * MINUTE_MS),
      };
    });
    // Storage after the commit (no lock held). An earlier attempt of this PENDING row may have left an object that was
    // never completed: it is not evidence yet (unverified), so it is discarded before a fresh write-once URL is issued.
    if (grant.previousKey !== null && grant.previousKey !== grant.objectKey) {
      await this.files.discardUnverified(grant.previousKey);
    }
    const request = {
      purpose: 'evidence' as const,
      objectKey: grant.objectKey,
      contentType: input.contentType,
      maxBytes: maxKb * 1024,
    };
    let uploadUrl: string;
    try {
      ({ uploadUrl } = await this.files.createUploadUrl(request));
    } catch (error) {
      if (!(error instanceof ObjectExistsError)) throw error;
      await this.files.discardUnverified(grant.objectKey);
      ({ uploadUrl } = await this.files.createUploadUrl(request));
    }
    return { evidenceId: grant.evidenceId, uploadUrl, expiresAt: grant.expiresAt };
  }

  /** §9.1: who uploads which stage, and when. */
  private async authoriseStage(
    delivery: DeliveryRow,
    party: 'SENDER' | 'TRAVELER',
    stage: UploadableEvidenceStage,
  ): Promise<void> {
    const notYours = (): never => {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'stage', code: 'not_allowed' }],
      });
    };
    if (stage === 'PACK_CONTENTS' || stage === 'PACK_SEALED') {
      if (party !== 'SENDER') notYours();
      if (delivery.status !== 'PENDING_PICKUP') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: delivery.status });
      }
      return;
    }
    if (party !== 'TRAVELER') notYours();
    if (stage === 'EXCEPTION') {
      if (delivery.status !== 'IN_TRANSIT' && delivery.status !== 'EXCEPTION') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: delivery.status });
      }
      return;
    }
    // A handover photo is taken after the verification (App Flow §6: "photo after verification").
    const [round] = await this.db.query(latestStageRound, delivery.id, stage);
    if (round === undefined) throw new DomainError('STATE_CONFLICT', { currentStatus: 'NONE' });
    if (round.verified_at === null) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: 'NOT_VERIFIED' });
    }
  }

  /**
   * §9.2 step 3 `POST …/evidence/{eid}/complete`: the uploader only. Already stored → the same answer (duplicate or
   * replayed complete; nothing emitted again). Otherwise `files.verifyUpload`; a failure → `422 CHECKSUM_MISMATCH`
   * (`reason`), the row stays PENDING and the object is gone, so the client asks for a new URL.
   */
  async complete(userId: string, deliveryId: string, evidenceId: string): Promise<StoredEvidence> {
    if (!isUuid(deliveryId) || !isUuid(evidenceId)) throw new DomainError('NOT_FOUND');
    const [delivery] = await this.db.query(deliveryById, deliveryId);
    partyOf(delivery, userId);
    const [row] = await this.db.query(evidenceById, evidenceId);
    if (
      row === undefined ||
      row.delivery_id.toLowerCase() !== deliveryId.toLowerCase() ||
      row.uploaded_by_actor_id?.toLowerCase() !== userId.toLowerCase()
    ) {
      throw new DomainError('NOT_FOUND');
    }
    if (row.status !== 'PENDING') return this.storedAnswer(row);
    if (row.object_key === null || row.sha256 === null) this.failed('MISSING');
    const objectKey = row.object_key;
    const sha256 = row.sha256;
    const maxKb = await this.config.get('CFG-PHOTO-MAX-KB');
    const verification = await this.files.verifyUpload(objectKey, sha256.toString('hex'), {
      maxBytes: maxKb * 1024,
      refuseMetadata: true,
    });
    if (!verification.ok) this.failed(verification.reason);

    const stored = await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'cur_delivery', keys: [row.delivery_id] }]);
      const now = this.clock.now();
      const [set] = await this.db.query(markStored, row.id, now, objectKey, sha256);
      if (set === undefined) {
        const [current] = await this.db.query(evidenceById, row.id);
        if (current !== undefined && current.status !== 'PENDING')
          return this.storedAnswer(current);
        // A new upload URL was asked for meanwhile: this object is not the row's any more.
        return this.failed('MISSING');
      }
      await this.files.scheduleReplication(objectKey, sha256.toString('hex'));
      await this.outbox.emit({
        name: 'custody.evidence.stored',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: row.delivery_id,
        payload: { evidenceId: row.id, deliveryId: row.delivery_id, stage: row.stage },
      });
      await this.deliveries.stateEvent('evidence', row.id, 'PENDING', 'STORED', 'UPLOAD_VERIFIED');
      if (row.stage === 'PACK_SEALED') await this.packingGap.check(row.delivery_id, row.id);
      this.metrics.emit('custody.evidence.stored_total', 1, 'Count', { stage: row.stage });
      return {
        evidenceId: row.id,
        stage: row.stage,
        status: 'STORED' as const,
        uploadedAt: set.uploaded_at,
      };
    });
    return stored;
  }

  private storedAnswer(row: EvidenceRow): StoredEvidence {
    if (row.uploaded_at === null)
      throw new Error(`evidence ${row.id} is stored without uploaded_at`);
    return { evidenceId: row.id, stage: row.stage, status: 'STORED', uploadedAt: row.uploaded_at };
  }

  private failed(reason: EvidenceUploadFailure): never {
    this.metrics.emit('custody.evidence.upload_failed_total', 1, 'Count', { reason });
    throw new DomainError('CHECKSUM_MISMATCH', { reason });
  }

  /**
   * §9.1 (OP-12): the handover slot of a verified round, on the verification's transaction (the delivery is locked):
   * one PENDING row for the traveler's photo, due `CFG-UPLOAD-RETRY-MINUTES` after the verification. A stage that
   * already has an open slot gets none.
   */
  async openHandoverSlot(
    delivery: DeliveryRow,
    stage: HandoverStage,
    verifiedAt: Date,
  ): Promise<void> {
    const [open] = await this.db.query(openSlotOfStage, delivery.id, stage);
    if (open !== undefined) return;
    const retryMinutes = await this.config.get('CFG-UPLOAD-RETRY-MINUTES');
    const now = this.clock.now();
    await this.db.execute(
      insertEvidenceSlot,
      uuidv7({ msecs: now.getTime() }),
      now,
      delivery.id,
      stage,
      'USER',
      delivery.traveler_id,
      new Date(verifiedAt.getTime() + retryMinutes * MINUTE_MS),
    );
  }

  /** §9.4 `GET /deliveries/{id}/evidence`: the sender every photo, the traveler their own stages; oldest first. */
  async listForUser(userId: string, deliveryId: string): Promise<EvidencePhoto[]> {
    if (!isUuid(deliveryId)) throw new DomainError('NOT_FOUND');
    const [delivery] = await this.db.query(deliveryById, deliveryId);
    const party = partyOf(delivery, userId);
    const rows = await this.db.query(evidenceOfDelivery, deliveryId);
    const visible = rows.filter(
      (r) => hasPhoto(r) && (party === 'SENDER' || TRAVELER_SEES.has(r.stage)),
    );
    return Promise.all(visible.map((r) => this.photo(r)));
  }

  /**
   * §9.4 recipient row: the latest stored DELIVERY photo with a signed URL (≤ 5 min), for the recipient page (P6-07,
   * behind the recipient session); null when there is none.
   */
  async recipientDeliveryPhoto(
    deliveryId: string,
  ): Promise<{ url: string; expiresAt: Date } | null> {
    if (!isUuid(deliveryId)) return null;
    const rows = await this.db.query(evidenceOfDelivery, deliveryId);
    const latest = rows.filter((r) => r.stage === 'DELIVERY' && hasPhoto(r)).at(-1);
    if (latest === undefined) return null;
    const photo = await this.photo(latest);
    return { url: photo.url, expiresAt: photo.expiresAt };
  }

  /**
   * §9.4 staff view (`CustodyEvidence.viewForStaff`; backoffice route, reason required): one `cur_evidence_access` row
   * on the caller's transaction, then the signed URL. Unknown or other delivery → `NOT_FOUND`; no photo yet →
   * `STATE_CONFLICT`.
   */
  async viewForStaff(
    deliveryId: string,
    evidenceId: string,
    staff: Actor,
    reasonCode: EvidenceAccessReason,
    note: string | null,
  ): Promise<EvidencePhoto> {
    if (staff.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    if (!isUuid(deliveryId) || !isUuid(evidenceId)) throw new DomainError('NOT_FOUND');
    const [row] = await this.db.query(evidenceById, evidenceId);
    if (row === undefined || row.delivery_id.toLowerCase() !== deliveryId.toLowerCase()) {
      throw new DomainError('NOT_FOUND');
    }
    if (!hasPhoto(row)) throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
    const now = this.clock.now();
    await this.db.execute(
      insertEvidenceAccess,
      uuidv7({ msecs: now.getTime() }),
      now,
      row.id,
      staff.id,
      reasonCode,
      note,
    );
    return this.photo(row);
  }

  /** A stored photo with its signed URL: the replica for an INTEGRITY_FAILED row (arch §8.10 step 6). */
  private async photo(row: EvidenceRow): Promise<EvidencePhoto> {
    if (row.object_key === null) throw new Error(`evidence ${row.id} has no object`);
    const copy = row.status === 'INTEGRITY_FAILED' ? 'replica' : 'primary';
    const url = await this.files.createDownloadUrl(row.object_key, EVIDENCE_URL_TTL_SECONDS, copy);
    return {
      evidenceId: row.id,
      deliveryId: row.delivery_id,
      stage: row.stage,
      status: row.status,
      capturedAt: row.captured_at,
      uploadedAt: row.uploaded_at,
      integrityFailed: row.status === 'INTEGRITY_FAILED',
      url,
      expiresAt: new Date(this.clock.now().getTime() + EVIDENCE_URL_TTL_SECONDS * 1000),
    };
  }

  /**
   * §9.5 `custody.markIntegrityFailed`: STORED → INTEGRITY_FAILED with a state event (once), under the delivery lock;
   * the replica becomes the copy of record. Returns whether this call changed the row.
   */
  async markIntegrityFailed(evidenceId: string): Promise<boolean> {
    const [row] = await this.db.query(evidenceById, evidenceId);
    if (row === undefined) return false;
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'cur_delivery', keys: [row.delivery_id] }]);
      const [set] = await this.db.query(markIntegrityFailed, evidenceId, this.clock.now());
      if (set === undefined) return false;
      await this.deliveries.stateEvent(
        'evidence',
        evidenceId,
        'STORED',
        'INTEGRITY_FAILED',
        INTEGRITY_FAILED_CAUSE,
        SYSTEM,
      );
      this.metrics.emit('custody.evidence.integrity_failed_total', 1, 'Count', {});
      this.logger.error(`ALERT custody.evidence.integrity_failed: evidence ${evidenceId}`);
      return true;
    });
  }
}

/**
 * `custody.sweep-photos` (§9.3; 5 min [PROPOSED]): a handover slot (PICKUP, DELIVERY, RETURN) still PENDING at `due_at`
 * gets `flagged_at` once and `custody.delivery.photo_missing { deliveryId, bookingId, stage }` → backoffice opens
 * `PHOTO_MISSING`. Packing and exception photos are never flagged. Custody is never reversed (BR-29).
 */
@Injectable()
export class PhotoSweeper implements SweeperSpec {
  readonly name = 'custody.sweep-photos';
  readonly cron = '*/5 * * * *';

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    return (await this.db.query(duePhotoIds, now, limit)).map((r) => r.id);
  }

  async work(id: string): Promise<void> {
    const [row] = await this.db.query(evidenceById, id);
    if (row === undefined) return;
    await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'cur_delivery', keys: [row.delivery_id] }]);
      const [delivery] = await this.db.query(deliveryById, row.delivery_id);
      if (delivery === undefined) return;
      const [set] = await this.db.query(markFlagged, id, this.clock.now());
      if (set === undefined) return; // stored, flagged by another run, or not yet due
      await this.outbox.emit({
        name: 'custody.delivery.photo_missing',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: delivery.id,
        payload: {
          deliveryId: delivery.id,
          bookingId: delivery.booking_id,
          stage: set.stage as HandoverStage,
        },
      });
      this.metrics.emit('custody.evidence.missing_total', 1, 'Count', { stage: set.stage });
    });
  }
}

/**
 * The custody source of the kernel `files.integrity-sweep` (§9.5): today's rolling `EVIDENCE_INTEGRITY_SAMPLE` share of
 * STORED photos (2 % by a stable hash of the id and the day, so every photo is checked within 50 days), every photo under
 * legal hold or of a delivery in EXCEPTION (the open custody case), and at least 20. A primary that is missing or does
 * not match → `markIntegrityFailed` (the kernel has already alerted). A replica problem is the kernel's alert only.
 */
@Injectable()
export class EvidenceIntegritySource implements FileReferenceSource {
  readonly name = 'custody.evidence';

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly evidence: Evidence,
  ) {}

  async sample(limit: number): Promise<readonly FileReference[]> {
    const buckets = Math.round(100 / EVIDENCE_INTEGRITY_SAMPLE.percent);
    const today = Math.floor(this.clock.now().getTime() / DAY_MS) % buckets;
    const min = Math.max(limit, EVIDENCE_INTEGRITY_SAMPLE.min);
    const rows = await this.db.query(integritySample, today, buckets, min);
    return rows.map((r) => ({ objectKey: r.object_key, sha256: r.sha256.toString('hex') }));
  }

  async onProblem(reference: FileReference, problem: IntegrityProblem): Promise<void> {
    if (problem !== 'PRIMARY_MISMATCH' && problem !== 'PRIMARY_MISSING') return;
    const [row] = await this.db.query(evidenceByObjectKey, reference.objectKey);
    if (row !== undefined) await this.evidence.markIntegrityFailed(row.id);
  }
}

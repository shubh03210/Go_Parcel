// Ticket proofs (network spec §3.2, §4.5, §9, §11; TRIP-001 ticket input, TRIP-002): upload URL and completion
// through the kernel `files` (purpose `ticket`, OP-3), the OCR handler `network.ocr-ticket` (worker, on the own
// event `network.ticket.submitted`, OP-15) and the staff decision and queue reads offered to backoffice (P3-10a).
import {
  type Actor,
  type EventPayload,
  type FileContentType,
  type LegalNameComparison,
  parseObjectKey,
  type TicketCompleteResponse,
  type TicketDecision,
  TICKET_OCR_MIN_CONFIDENCE,
  type TicketOcrStatus,
  type TicketRejectReason,
  type TicketUploadResponse,
  type TicketVerificationStatus,
  type TravelMode,
  type TripStatus,
} from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Crypto } from '../../../../platform/crypto/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Files } from '../../../../platform/files/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { OnEvent, Outbox } from '../../../../platform/outbox/index.js';
import { AccessKyc } from '../../../access/contracts/index.js';
import { NetworkProviders } from '../../routes/application/providers.js';
import type { TicketOcrResult } from '../../routes/domain/ports.js';
import {
  decodeCursor,
  encodeCursor,
  isClearMatch,
  ticketMatchHints,
} from '../domain/trip-rules.js';
import {
  currentProof,
  decideProof,
  insertProof,
  insertSensitiveAccess,
  pendingProofCount,
  pendingProofs,
  proofById,
  type ProofRow,
  setProofOcr,
  setProofSha,
  type StopRow,
  stopsOfTrip,
  tripById,
  type TripRow,
} from '../infrastructure/trips.sql.js';
import { ocrContext, TripRecords } from './trip-records.js';
import { SYSTEM_ACTOR } from './trips.js';

const UPLOAD_ERRORS = {
  MISSING: 'upload_missing',
  TOO_LARGE: 'too_large',
  WRONG_TYPE: 'wrong_type',
  CHECKSUM_MISMATCH: 'checksum_mismatch',
  METADATA: 'wrong_type', // not raised here (no `refuseMetadata`); the kernel's evidence-photo check (P6-06)
} as const;

const REVIEW_DOWNLOAD_TTL_SECONDS = 300;

/** What a staff ticket decision changed (§9), for the caller's response and audit row. */
export interface TicketDecisionOutcome {
  readonly tripId: string;
  readonly proofStatusBefore: TicketVerificationStatus;
  readonly tripStatusBefore: TripStatus;
  readonly proofStatus: TicketVerificationStatus;
  readonly tripStatus: TripStatus;
}

/** Per-field mismatch hints of a ticket (backoffice spec §7): never a name, only comparison results. */
export interface TicketHints {
  /** The KYC legal-name comparison of the name read from the ticket (access OP-11). */
  readonly nameMatch: LegalNameComparison;
  readonly dateMatch: boolean;
  /** Null for a bus ticket. */
  readonly numberMatch: boolean | null;
  readonly routeMatch: boolean;
  readonly confident: boolean;
}

/** One proof in the ticket queue (§9): trip facts and hints; no PNR, no names. */
export interface PendingTicket {
  readonly proofId: string;
  readonly tripId: string;
  readonly mode: TravelMode;
  readonly tripStatus: TripStatus;
  readonly trainNumber: string | null;
  readonly travelDate: string | null;
  readonly originPlaceId: string | null;
  readonly destinationPlaceId: string | null;
  readonly ocrStatus: TicketOcrStatus;
  /** Null when OCR read nothing (FAILED, UNAVAILABLE). */
  readonly hints: TicketHints | null;
  readonly submittedAt: Date;
}

export interface TicketReview {
  readonly proofId: string;
  readonly tripId: string;
  readonly travelerId: string;
  readonly mode: TravelMode;
  readonly tripStatus: TripStatus;
  readonly trainNumber: string | null;
  readonly travelDate: string | null;
  readonly originPlaceId: string | null;
  readonly destinationPlaceId: string | null;
  readonly ocrStatus: TicketOcrStatus;
  readonly ocr: TicketOcrResult | null;
  /** The KYC legal-name comparison (access OP-11), never the name itself; null without an OCR result. */
  readonly nameComparison: LegalNameComparison | null;
  readonly hints: TicketHints | null;
  readonly submittedAt: Date;
  readonly downloadUrl: string;
  /** Decrypted for ops only; the read writes one `PNR_VIEW` row (§11.2). */
  readonly pnr: string | null;
}

const hexOf = (bytes: Uint8Array | null): string | null =>
  bytes === null ? null : Buffer.from(bytes).toString('hex');

@Injectable()
export class TripTickets {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly files: Files,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly records: TripRecords,
    private readonly kyc: AccessKyc,
  ) {}

  /**
   * `POST /trips/{id}/ticket` (§4.5 step 1): a new PENDING proof and a signed upload URL. Train and bus only; the
   * trip is a DRAFT, or PENDING_VERIFICATION whose current proof is not awaiting review (OP-8 re-upload).
   */
  async requestUpload(
    travelerId: string,
    tripId: string,
    input: { contentType: FileContentType; byteSize: number },
  ): Promise<TicketUploadResponse> {
    const before = await this.records.row(tripId, travelerId);
    if (before.mode === 'CAR') {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'mode', code: 'no_ticket_for_mode' }],
      });
    }
    const objectKey = this.files.objectKeyFor('ticket', tripId, input.contentType);
    const parts = parseObjectKey(objectKey);
    if (parts === null) throw new Error(`unparseable ticket key ${objectKey}`);
    const proofId = parts.fileId;
    await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
      const row = await this.records.row(tripId, travelerId);
      const [proof] = await this.db.query(currentProof, tripId);
      const allowed =
        row.status === 'DRAFT' ||
        (row.status === 'PENDING_VERIFICATION' && proof?.verification_status !== 'PENDING');
      if (!allowed) throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
      await this.db.execute(insertProof, proofId, this.clock.now(), tripId, objectKey);
    });
    const { uploadUrl } = await this.db.detached(() =>
      this.files.createUploadUrl({
        purpose: 'ticket',
        objectKey,
        contentType: input.contentType,
        maxBytes: input.byteSize,
      }),
    );
    return {
      proofId,
      upload: { url: uploadUrl, method: 'PUT', headers: { 'content-type': input.contentType } },
    };
  }

  /**
   * `POST /trips/{id}/ticket/{proofId}/complete` (§4.5 step 2, OP-4): `files.verifyUpload` (size, real type,
   * SHA-256) outside the transaction, then the proof's `sha256`, the replica copy and `network.ticket.submitted`.
   */
  async completeUpload(
    travelerId: string,
    tripId: string,
    proofId: string,
    sha256: string,
  ): Promise<TicketCompleteResponse> {
    await this.records.row(tripId, travelerId);
    const proof = await this.proofOfTrip(tripId, proofId);
    if (proof.sha256 !== null) {
      if (hexOf(proof.sha256) === sha256) return { ticketStatus: proof.verification_status };
      throw new DomainError('STATE_CONFLICT', { currentStatus: proof.verification_status });
    }
    if (proof.verification_status !== 'PENDING') {
      throw new DomainError('STATE_CONFLICT', { currentStatus: proof.verification_status });
    }
    const verified = await this.db.detached(() =>
      this.files.verifyUpload(proof.object_key, sha256),
    );
    if (!verified.ok) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'upload', code: UPLOAD_ERRORS[verified.reason] }],
      });
    }
    await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
      const [current] = await this.db.query(currentProof, tripId);
      const done =
        current?.id === proofId
          ? await this.db.query(setProofSha, proofId, Buffer.from(sha256, 'hex'), this.clock.now())
          : [];
      if (done.length === 0) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: proof.verification_status });
      }
      await this.files.scheduleReplication(proof.object_key, sha256);
      await this.outbox.emit({
        name: 'network.ticket.submitted',
        aggregateType: 'rte_trip',
        aggregateId: tripId,
        payload: { tripId, proofId },
      });
    });
    return { ticketStatus: 'PENDING' };
  }

  /**
   * `tickets.decide` (§9; P3-10a). APPROVE re-runs the onward checks for a PENDING_VERIFICATION trip (a failure
   * returns the typed error and changes nothing) and publishes it; REJECT / ASK_REUPLOAD send it back to DRAFT and
   * emit `network.trip.ticket_rejected`. The proof must be the trip's current, uploaded, PENDING proof.
   */
  async decide(
    proofId: string,
    decision: TicketDecision,
    reason: TicketRejectReason | null,
    staff: Actor,
  ): Promise<TicketDecisionOutcome> {
    if (staff.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    if (decision !== 'APPROVE' && reason === null) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'reason', code: 'required' }],
      });
    }
    return this.db.tx(async () => {
      const [proof] = await this.db.query(proofById, proofId);
      if (proof === undefined) throw new DomainError('NOT_FOUND');
      const before = await this.records.row(proof.trip_id);
      if (decision === 'APPROVE' && before.status === 'PENDING_VERIFICATION') {
        await this.records.requirePublishable(
          before.traveler_id,
          before.mode,
          before.first_departure_at,
        );
      }
      await this.db.lockSet([{ table: 'rte_trip', keys: [proof.trip_id] }]);
      const row = await this.records.row(proof.trip_id);
      const [current] = await this.db.query(currentProof, proof.trip_id);
      if (
        row.status !== before.status ||
        current?.id !== proofId ||
        current.verification_status !== 'PENDING' ||
        current.sha256 === null
      ) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
      }
      const now = this.clock.now();
      const outcome = (
        proofStatus: TicketVerificationStatus,
        tripStatus: TripStatus,
      ): TicketDecisionOutcome => ({
        tripId: row.id,
        proofStatusBefore: 'PENDING',
        tripStatusBefore: row.status,
        proofStatus,
        tripStatus,
      });
      if (decision === 'APPROVE') {
        await this.db.query(decideProof, proofId, 'VERIFIED', null, staff.id, now);
        if (row.status === 'PENDING_VERIFICATION') {
          await this.records.publishVerified(row, 'TICKET_APPROVED', staff);
          return outcome('VERIFIED', 'PUBLISHED');
        }
        return outcome('VERIFIED', row.status);
      }
      await this.db.query(
        decideProof,
        proofId,
        decision === 'REJECT' ? 'REJECTED' : 'NEEDS_REUPLOAD',
        reason,
        staff.id,
        now,
      );
      if (row.status === 'PENDING_VERIFICATION') {
        await this.records.transition(
          row.id,
          'PENDING_VERIFICATION',
          'DRAFT',
          decision === 'REJECT' ? 'TICKET_REJECTED' : 'TICKET_REUPLOAD_REQUESTED',
          staff,
        );
      }
      await this.outbox.emit({
        name: 'network.trip.ticket_rejected',
        aggregateType: 'rte_trip',
        aggregateId: row.id,
        payload: {
          tripId: row.id,
          travelerId: row.traveler_id,
          proofId,
          reason: reason ?? 'OTHER',
          reuploadAllowed: decision === 'ASK_REUPLOAD',
        },
      });
      return outcome(
        decision === 'REJECT' ? 'REJECTED' : 'NEEDS_REUPLOAD',
        row.status === 'PENDING_VERIFICATION' ? 'DRAFT' : row.status,
      );
    });
  }

  /**
   * `tickets.listPending` (§9): the queue, oldest first, with trip facts and the mismatch hints (the OCR result is
   * decrypted to compare it, never returned); also reports the oldest proof's age.
   */
  async listPending(
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ): Promise<{ items: PendingTicket[]; nextCursor: string | null }> {
    const limit = options.limit ?? 50;
    const after = options.cursor === undefined ? null : decodeCursor(options.cursor);
    if (options.cursor !== undefined && after === null) {
      throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'cursor', code: 'invalid' }] });
    }
    const rows = await this.db.query(
      pendingProofs,
      after?.createdAt ?? null,
      after?.id ?? null,
      limit + 1,
    );
    const items: PendingTicket[] = [];
    for (const r of rows.slice(0, limit)) {
      const stops = await this.db.query(stopsOfTrip, r.trip_id);
      const ocr = await this.ocrOf(r.id, r.ocr_result_enc);
      items.push({
        proofId: r.id,
        tripId: r.trip_id,
        mode: r.mode,
        tripStatus: r.trip_status,
        trainNumber: r.train_number,
        travelDate: r.travel_date,
        originPlaceId: stops[0]?.place_id ?? null,
        destinationPlaceId: stops.length < 2 ? null : (stops.at(-1)?.place_id ?? null),
        ocrStatus: r.ocr_status,
        hints:
          ocr === null
            ? null
            : await this.hintsOf(ocr, {
                travelerId: r.traveler_id,
                mode: r.mode,
                travelDate: r.travel_date,
                trainNumber: r.train_number,
                stops,
              }),
        submittedAt: r.created_at,
      });
    }
    const oldest = items[0];
    if (after === null && oldest !== undefined) {
      this.metrics.emit(
        'network.ticket.pending_age_seconds',
        Math.max(0, (this.clock.now().getTime() - oldest.submittedAt.getTime()) / 1000),
        'Seconds',
      );
    }
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeCursor(last.submittedAt, last.proofId)
          : null,
    };
  }

  /** `tickets.countPending` (backoffice spec §7 counts): how many proofs the queue holds. */
  async countPending(): Promise<number> {
    const [row] = await this.db.query(pendingProofCount);
    return row?.pending ?? 0;
  }

  /**
   * `tickets.getForReview` (§9, §11.2): OCR result, trip facts, the legal-name comparison result, a short-lived
   * download URL and the PNR — decrypting it writes one `PNR_VIEW` row with the staff actor and purpose.
   */
  async getForReview(proofId: string, staff: Actor, purpose: string): Promise<TicketReview> {
    if (staff.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    const [proof] = await this.db.query(proofById, proofId);
    if (proof === undefined) throw new DomainError('NOT_FOUND');
    const downloadUrl = await this.db.detached(() =>
      this.files.createDownloadUrl(proof.object_key, REVIEW_DOWNLOAD_TTL_SECONDS),
    );
    return this.db.tx(async () => {
      const row = await this.records.row(proof.trip_id);
      const stops = await this.db.query(stopsOfTrip, row.id);
      const ocr = await this.ocrOf(proof.id, proof.ocr_result_enc);
      const hints =
        ocr === null
          ? null
          : await this.hintsOf(ocr, {
              travelerId: row.traveler_id,
              mode: row.mode,
              travelDate: row.travel_date,
              trainNumber: row.train_number,
              stops,
            });
      const nameComparison = hints?.nameMatch ?? null;
      const pnr = await this.records.decrypt('pnr_enc', row.id, row.pnr_enc);
      if (pnr !== null) {
        await this.db.execute(
          insertSensitiveAccess,
          uuidv7(),
          this.clock.now(),
          row.id,
          'PNR_VIEW',
          staff.type,
          staff.id,
          null,
          purpose,
        );
      }
      return {
        proofId: proof.id,
        tripId: row.id,
        travelerId: row.traveler_id,
        mode: row.mode,
        tripStatus: row.status,
        trainNumber: row.train_number,
        travelDate: row.travel_date,
        originPlaceId: stops[0]?.place_id ?? null,
        destinationPlaceId: stops.at(-1)?.place_id ?? null,
        ocrStatus: proof.ocr_status,
        ocr,
        nameComparison,
        hints,
        submittedAt: proof.created_at,
        downloadUrl,
        pnr,
      };
    });
  }

  private async ocrOf(
    proofId: string,
    encrypted: Uint8Array | null,
  ): Promise<TicketOcrResult | null> {
    if (encrypted === null) return null;
    return JSON.parse(
      (await this.crypto.decrypt(Buffer.from(encrypted), ocrContext(proofId))).toString('utf8'),
    ) as TicketOcrResult;
  }

  /** The mismatch hints of a ticket (backoffice spec §7) and the KYC name comparison result. */
  private async hintsOf(
    ocr: TicketOcrResult,
    trip: {
      travelerId: string;
      mode: TravelMode;
      travelDate: string | null;
      trainNumber: string | null;
      stops: readonly StopRow[];
    },
  ): Promise<TicketHints> {
    const first = trip.stops[0];
    const last = trip.stops.at(-1);
    const match = ticketMatchHints(
      ocr,
      {
        mode: trip.mode,
        travelDate: trip.travelDate,
        trainNumber: trip.trainNumber,
        origin: first === undefined ? null : { code: first.place_code, name: first.place_name },
        destination:
          last === undefined || trip.stops.length < 2
            ? null
            : { code: last.place_code, name: last.place_name },
      },
      TICKET_OCR_MIN_CONFIDENCE,
    );
    return {
      nameMatch: await this.kyc.compareLegalName(trip.travelerId, ocr.name ?? ''),
      ...match,
    };
  }

  private async proofOfTrip(tripId: string, proofId: string): Promise<ProofRow> {
    const [proof] = /^[0-9a-f-]{36}$/i.test(proofId) ? await this.db.query(proofById, proofId) : [];
    if (proof?.trip_id !== tripId) throw new DomainError('NOT_FOUND');
    return proof;
  }
}

/**
 * `network.ocr-ticket` (§4.5 step 3, §12.2; worker): the OCR call outside any transaction, then — under the trip lock
 * — the encrypted result, `ocr_status` and the decision. A clear match verifies the proof; a PENDING_VERIFICATION trip
 * then publishes after the onward checks are re-run (a failure leaves the proof PENDING for ops, counted). Anything
 * else stays PENDING in the queue. Replays change nothing (`ocr_status` must still be NOT_STARTED).
 */
@Injectable()
export class TicketOcrHandler {
  private readonly logger = new Logger('NetworkTickets');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly metrics: Metrics,
    private readonly providers: NetworkProviders,
    private readonly records: TripRecords,
    private readonly kyc: AccessKyc,
  ) {}

  @OnEvent('network.ticket.submitted', { handler: 'network.ocr-ticket' })
  async onTicketSubmitted(payload: EventPayload<'network.ticket.submitted'>): Promise<void> {
    const [proof] = await this.db.query(proofById, payload.proofId);
    if (proof?.ocr_status !== 'NOT_STARTED' || proof.verification_status !== 'PENDING') return;
    const [trip] = await this.db.query(tripById, proof.trip_id);
    if (trip === undefined || trip.mode === 'CAR') return;
    const mode = trip.mode;
    const result = await this.db.detached(() =>
      this.providers.extractTicket({ objectKey: proof.object_key }, mode),
    );

    let ocrStatus: TicketOcrStatus = 'UNAVAILABLE';
    let clear = false;
    if (result.kind === 'OCR') {
      const read = [result.name, result.date, result.number, result.origin, result.destination];
      ocrStatus = read.some((v) => v !== undefined && v.trim() !== '') ? 'DONE' : 'FAILED';
      if (ocrStatus === 'DONE') {
        const nameComparison = await this.kyc.compareLegalName(trip.traveler_id, result.name ?? '');
        clear = isClearMatch(
          result,
          {
            mode: trip.mode,
            travelDate: trip.travel_date,
            trainNumber: trip.train_number,
            ...(await this.ends(trip)),
          },
          nameComparison,
          TICKET_OCR_MIN_CONFIDENCE,
        );
      }
    }

    // The onward checks lock the user (rank 1), so they run before the trip lock (rank 6).
    let publishable = false;
    if (clear && trip.status === 'PENDING_VERIFICATION') {
      try {
        await this.records.requirePublishable(trip.traveler_id, trip.mode, trip.first_departure_at);
        publishable = true;
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        this.logger.warn(`ticket ${proof.id} matched but publish checks failed: ${error.code}`);
        this.metrics.emit('network.ticket.recheck_failed_total', 1, 'Count', { code: error.code });
      }
    }

    await this.db.lockSet([{ table: 'rte_trip', keys: [trip.id] }]);
    const [locked] = await this.db.query(tripById, trip.id);
    const [current] = await this.db.query(currentProof, trip.id);
    if (locked === undefined) return;
    const verify =
      clear &&
      current?.id === proof.id &&
      (locked.status === 'DRAFT' || (locked.status === 'PENDING_VERIFICATION' && publishable));
    const encrypted =
      result.kind === 'OCR'
        ? await this.crypto.encrypt(
            Buffer.from(JSON.stringify(result), 'utf8'),
            ocrContext(proof.id),
          )
        : null;
    const stored = await this.db.query(
      setProofOcr,
      proof.id,
      ocrStatus,
      encrypted,
      verify ? 'VERIFIED' : 'PENDING',
      this.clock.now(),
    );
    if (stored.length === 0) return;
    this.metrics.emit('network.ticket.auto_verified_ratio', verify ? 1 : 0, 'None', { mode });
    if (verify && locked.status === 'PENDING_VERIFICATION') {
      await this.records.publishVerified(locked, 'TICKET_AUTO_VERIFIED', SYSTEM_ACTOR);
    }
  }

  private async ends(trip: TripRow): Promise<{
    origin: { code: string | null; name: string } | null;
    destination: { code: string | null; name: string } | null;
  }> {
    const stops = await this.db.query(stopsOfTrip, trip.id);
    const first = stops[0];
    const last = stops.at(-1);
    return {
      origin: first === undefined ? null : { code: first.place_code, name: first.place_name },
      destination:
        last === undefined || stops.length < 2
          ? null
          : { code: last.place_code, name: last.place_name },
    };
  }
}

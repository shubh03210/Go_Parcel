// Handover commands custody offers to marketplace (custody spec §5.4, §6, §19.1; arch §7.2, §8.9; P6-03). Every
// command joins the caller's transaction; the marketplace use case has locked users, shipment, booking and trip
// first, then calls `lockForHandover` (delivery 8 → stage round 9 → its codes 9.1). Codes are compared by blind
// index only; neither code reaches logs, events, errors or metrics.
import {
  type Actor,
  DELIVERY_AGGREGATE,
  type CustodyFlag,
  type DeliveryStatus,
  type ExceptionReportCause,
  type HandoverSide,
  type HandoverStage,
  type HandoverSubmitter,
  STAGE_LIVE_STATUS,
  STAGE_VERIFIED_STATUS,
  type VerifiedBySide,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Idempotency } from '../../../platform/idempotency/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import {
  deliveryById,
  type DeliveryRow,
  latestStageRound,
  stageById,
  type StageRow,
} from '../infrastructure/delivery.sql.js';
import {
  codeOfSide,
  countExceptionEvidence,
  countWrongCode,
  exceptionReportById,
  insertCustodyEvent,
  insertExceptionReport,
  setEarlyDelivery,
  transitionDelivery,
  verifyStage,
} from '../infrastructure/handover.sql.js';
import { Deliveries } from './deliveries.js';
import { Evidence } from './evidence.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** The AAD of an exception report's description (custody spec §2.1, OP-18). */
export const exceptionReportAad = (reportId: string): string =>
  `cur_exception_report.description_enc:${reportId}`;

/** What marketplace sees of a delivery and one stage round, under their locks. */
export interface HandoverLock {
  readonly deliveryId: string;
  readonly bookingId: string;
  readonly stage: HandoverStage;
  readonly status: DeliveryStatus;
  readonly senderId: string;
  readonly travelerId: string;
  readonly expectedArrivalAt: Date;
  /** The latest round of the stage, or null when the stage has none (RETURN before P7-03). */
  readonly round: {
    readonly id: string;
    readonly round: number;
    readonly verifiedAt: Date | null;
    readonly lockedAt: Date | null;
  } | null;
}

export interface VerifyCodeInput {
  readonly deliveryId: string;
  readonly stage: HandoverStage;
  readonly submittedBy: HandoverSubmitter;
  readonly code: string;
  /** Device time of an offline entry (custody spec §5.4, OP-35). */
  readonly claimedAt?: Date;
  readonly actor: Actor;
}

export type VerifyCodeResult =
  | { readonly outcome: 'ALREADY_VERIFIED'; readonly verifiedAt: Date }
  | {
      readonly outcome: 'VERIFIED';
      readonly verifiedAt: Date;
      readonly claimedAt: Date | null;
      readonly flags: readonly CustodyFlag[];
    };

export interface MarkInput {
  readonly deliveryId: string;
  readonly verifiedAt: Date;
  readonly claimedAt: Date | null;
  readonly flags: readonly CustodyFlag[];
  readonly actor: Actor;
}

export interface ExceptionInput {
  readonly deliveryId: string;
  readonly cause: ExceptionReportCause;
  readonly description: string;
  readonly reportedBy: string;
  readonly evidenceIds?: readonly string[];
}

export interface ExceptionReportView {
  readonly id: string;
  readonly deliveryId: string;
  readonly cause: ExceptionReportCause;
  readonly description: string;
  readonly reportedByUserId: string;
  readonly createdAt: Date;
}

/** The side whose code the submitter must enter (custody spec §5.1). */
const expectedSide = (submittedBy: HandoverSubmitter): HandoverSide =>
  submittedBy === 'TRAVELER' ? 'COUNTERPARTY' : 'TRAVELER';

@Injectable()
export class Handovers {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly metrics: Metrics,
    private readonly outbox: Outbox,
    private readonly deliveries: Deliveries,
    private readonly evidence: Evidence,
  ) {}

  /** Delivery (8), then the stage's latest round (9) and its codes (9.1), re-read under the locks. */
  async lockForHandover(deliveryId: string, stage: HandoverStage): Promise<HandoverLock> {
    if (!isUuid(deliveryId)) throw new DomainError('NOT_FOUND');
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'cur_delivery', keys: [deliveryId] }]);
      const [delivery] = await this.db.query(deliveryById, deliveryId);
      if (delivery === undefined) throw new DomainError('NOT_FOUND');
      const [latest] = await this.db.query(latestStageRound, deliveryId, stage);
      let round: StageRow | undefined;
      if (latest !== undefined) {
        await this.db.lockSet([
          { table: 'cur_handover_stage', keys: [latest.id] },
          { table: 'cur_handover_code', keys: [latest.id] },
        ]);
        [round] = await this.db.query(stageById, latest.id);
      }
      return {
        deliveryId: delivery.id,
        bookingId: delivery.booking_id,
        stage,
        status: delivery.status,
        senderId: delivery.sender_id,
        travelerId: delivery.traveler_id,
        expectedArrivalAt: delivery.expected_arrival_at,
        round:
          round === undefined
            ? null
            : {
                id: round.id,
                round: round.round,
                verifiedAt: round.verified_at,
                lockedAt: round.locked_at,
              },
      };
    });
  }

  /**
   * §5.4 on the rows the caller locked with `lockForHandover`. Already verified + the right code → the original
   * success (no attempt); a wrong code there → `STATE_CONFLICT`. Locked → `CODE_LOCKED`. Wrong → `CODE_INVALID` and the
   * attempt is counted after the 4xx rollback (`Idempotency.afterRollback`; lockout + `custody.handover.locked_out`).
   */
  async verifyCode(input: VerifyCodeInput): Promise<VerifyCodeResult> {
    return this.db.tx(async () => {
      const [delivery] = await this.db.query(deliveryById, input.deliveryId);
      if (delivery === undefined) throw new DomainError('NOT_FOUND');
      const [round] = await this.db.query(latestStageRound, delivery.id, input.stage);
      if (round === undefined) throw new DomainError('STATE_CONFLICT', { currentStatus: 'NONE' });
      const side = expectedSide(input.submittedBy);
      const [code] = await this.db.query(codeOfSide, round.id, side);
      if (code === undefined) throw new Error(`stage round ${round.id} has no ${side} code`);
      const now = this.clock.now();
      const matches = this.matches(round.id, code, input.code, now);

      if (round.verified_at !== null) {
        if (!matches) throw new DomainError('STATE_CONFLICT', { currentStatus: 'VERIFIED' });
        return { outcome: 'ALREADY_VERIFIED', verifiedAt: round.verified_at };
      }
      if (delivery.status !== STAGE_LIVE_STATUS[input.stage]) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: delivery.status });
      }
      const regenMax = await this.config.get('CFG-CODE-REGEN-MAX');
      const regenerationsLeft = Math.max(0, regenMax - round.regenerated_count);
      if (round.locked_at !== null) throw new DomainError('CODE_LOCKED', { regenerationsLeft });
      if (!matches) await this.wrongCode(delivery, round, regenerationsLeft);

      const bySide: VerifiedBySide = code.ops_issued ? 'OPS_CODE' : side;
      const claimedAt =
        input.claimedAt === undefined
          ? null
          : new Date(Math.min(input.claimedAt.getTime(), now.getTime()));
      const [verified] = await this.db.query(verifyStage, round.id, now, bySide, claimedAt);
      if (verified === undefined) throw new Error('stage round changed under its lock');
      const flags: CustodyFlag[] = [];
      if (claimedAt !== null) flags.push('OFFLINE');
      if (bySide === 'OPS_CODE') flags.push('OPS_CODE');
      const syncMinutes = await this.config.get('CFG-HANDOVER-SYNC-MINUTES');
      if (claimedAt !== null && now.getTime() - claimedAt.getTime() > syncMinutes * MINUTE_MS) {
        flags.push('LATE_SYNC');
        await this.outbox.emit({
          name: 'custody.delivery.sync_overdue',
          aggregateType: DELIVERY_AGGREGATE,
          aggregateId: delivery.id,
          payload: {
            deliveryId: delivery.id,
            bookingId: delivery.booking_id,
            stage: input.stage,
            cause: 'LATE_VERIFICATION',
          },
        });
      }
      await this.deliveries.stateEvent(
        'handover_stage',
        round.id,
        'WAITING',
        'VERIFIED',
        `VERIFIED:${bySide}`,
        input.actor,
      );
      // §9.1 (OP-12): the traveler's handover photo slot, due CFG-UPLOAD-RETRY-MINUTES after the verification.
      await this.evidence.openHandoverSlot(delivery, input.stage, verified.verified_at);
      this.metrics.emit('custody.handover.verified_total', 1, 'Count', {
        stage: input.stage,
        side: bySide,
        offline: String(claimedAt !== null),
      });
      if (claimedAt !== null) {
        this.metrics.emit(
          'custody.handover.sync_lag_seconds',
          Math.round((now.getTime() - claimedAt.getTime()) / 1000),
          'Seconds',
          { stage: input.stage },
        );
      }
      return { outcome: 'VERIFIED', verifiedAt: verified.verified_at, claimedAt, flags };
    });
  }

  /** PENDING_PICKUP → IN_TRANSIT with the `PICKED_UP` custody event (§3.1). */
  async markPickedUp(input: MarkInput): Promise<void> {
    await this.transition(input, 'PENDING_PICKUP', 'IN_TRANSIT', 'PICKED_UP', null, null);
  }

  /**
   * IN_TRANSIT → DELIVERED (`terminal_at`, `recipient_link_expires_at = terminal_at + CFG-RECIPIENT-LINK-TTL`) with the
   * `DELIVERED` custody event. Early (§6.3 step 6: verified before `expected_arrival_at − CFG-DELIVERY-EARLY-TOLERANCE`)
   * → `early_delivery_flag`, custody-event flag `EARLY_DELIVERY` and `custody.delivery.early_delivered`. Returns
   * whether it was early; the caller then places the money hold.
   */
  async markDelivered(input: MarkInput): Promise<{ early: boolean }> {
    const [delivery] = await this.db.query(deliveryById, input.deliveryId);
    if (delivery === undefined) throw new DomainError('NOT_FOUND');
    const [toleranceMinutes, ttlDays] = await Promise.all([
      this.config.get('CFG-DELIVERY-EARLY-TOLERANCE'),
      this.config.get('CFG-RECIPIENT-LINK-TTL'),
    ]);
    const early =
      input.verifiedAt.getTime() <
      delivery.expected_arrival_at.getTime() - toleranceMinutes * MINUTE_MS;
    const flags: CustodyFlag[] = early ? [...input.flags, 'EARLY_DELIVERY'] : [...input.flags];
    await this.transition(
      { ...input, flags },
      'IN_TRANSIT',
      'DELIVERED',
      'DELIVERED',
      input.verifiedAt,
      new Date(input.verifiedAt.getTime() + ttlDays * DAY_MS),
    );
    if (early) {
      await this.db.execute(setEarlyDelivery, delivery.id, this.clock.now());
      await this.outbox.emit({
        name: 'custody.delivery.early_delivered',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: delivery.id,
        payload: {
          deliveryId: delivery.id,
          bookingId: delivery.booking_id,
          expectedArrivalAt: delivery.expected_arrival_at.toISOString(),
          verifiedAt: input.verifiedAt.toISOString(),
        },
      });
    }
    return { early };
  }

  /** RETURN_IN_TRANSIT → RETURNED (`terminal_at`) with the `RETURNED` custody event (§6.4). */
  async markReturned(input: MarkInput): Promise<void> {
    await this.transition(
      input,
      'RETURN_IN_TRANSIT',
      'RETURNED',
      'RETURNED',
      input.verifiedAt,
      null,
    );
  }

  /**
   * §6.5 (OP-18): IN_TRANSIT → EXCEPTION with `exception_cause`, the encrypted description in `cur_exception_report`,
   * the `EXCEPTION_OPENED` custody event and `custody.delivery.exception_opened { …, reportId }`. The caller holds
   * shipment → booking; the delivery is locked here (8). Evidence ids must be EXCEPTION slots of this delivery.
   */
  async openException(input: ExceptionInput): Promise<{ reportId: string }> {
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'cur_delivery', keys: [input.deliveryId] }]);
      const [delivery] = await this.db.query(deliveryById, input.deliveryId);
      if (delivery === undefined) throw new DomainError('NOT_FOUND');
      if (delivery.status !== 'IN_TRANSIT') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: delivery.status });
      }
      const evidenceIds = [...new Set(input.evidenceIds ?? [])];
      if (evidenceIds.length > 0) {
        const [found] = await this.db.query(countExceptionEvidence, evidenceIds, delivery.id);
        if ((found?.n ?? 0) !== evidenceIds.length) {
          throw new DomainError('VALIDATION_FAILED', {
            errors: [{ path: 'evidenceIds', code: 'unknown' }],
          });
        }
      }
      const now = this.clock.now();
      const actor: Actor = { type: 'USER', id: input.reportedBy };
      const [moved] = await this.db.query(
        transitionDelivery,
        delivery.id,
        'IN_TRANSIT',
        'EXCEPTION',
        now,
        null,
        null,
        input.cause,
      );
      if (moved === undefined) throw new Error('delivery changed under its lock');
      const reportId = uuidv7({ msecs: now.getTime() });
      const enc = await this.crypto.encrypt(
        Buffer.from(input.description, 'utf8'),
        exceptionReportAad(reportId),
      );
      await this.db.execute(
        insertExceptionReport,
        reportId,
        now,
        delivery.id,
        input.cause,
        enc,
        input.reportedBy,
      );
      await this.db.execute(
        insertCustodyEvent,
        uuidv7({ msecs: now.getTime() }),
        now,
        delivery.id,
        'EXCEPTION_OPENED',
        'USER',
        input.reportedBy,
        null,
        null,
        [],
      );
      await this.deliveries.stateEvent(
        'delivery',
        delivery.id,
        'IN_TRANSIT',
        'EXCEPTION',
        `EXCEPTION:${input.cause}`,
        actor,
      );
      await this.outbox.emit({
        name: 'custody.delivery.exception_opened',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: delivery.id,
        payload: {
          deliveryId: delivery.id,
          bookingId: delivery.booking_id,
          cause: input.cause,
          reportId,
        },
      });
      return { reportId };
    });
  }

  /** `CustodyReports.getException` (§19.1): the decrypted report for backoffice's support case (P6-07), or null. */
  async getException(reportId: string): Promise<ExceptionReportView | null> {
    if (!isUuid(reportId)) return null;
    const [row] = await this.db.query(exceptionReportById, reportId);
    if (row === undefined) return null;
    const description = await this.crypto.decrypt(
      Buffer.from(row.description_enc),
      exceptionReportAad(row.id),
    );
    return {
      id: row.id,
      deliveryId: row.delivery_id,
      cause: row.cause,
      description: description.toString('utf8'),
      reportedByUserId: row.reported_by_user_id,
      createdAt: row.created_at,
    };
  }

  /** Constant-time blind-index comparison; an ops-issued code also needs `ops_expires_at > now` (P9-03). */
  private matches(
    stageId: string,
    row: { code_hmac: Uint8Array; ops_issued: boolean; ops_expires_at: Date | null },
    submitted: string,
    now: Date,
  ): boolean {
    const hmac = this.crypto.blindIndex('HANDOVER_CODE', `${stageId}:${submitted}`);
    const equal = this.crypto.safeEqual(hmac, Buffer.from(row.code_hmac));
    if (!equal) return false;
    return !row.ops_issued || (row.ops_expires_at !== null && row.ops_expires_at > now);
  }

  /**
   * §5.4 step 5: registers the after-rollback count (attempt + 1; at the maximum the round locks and
   * `custody.handover.locked_out` is emitted once) and throws `CODE_INVALID` (`attemptsLeft`), or `CODE_LOCKED` when
   * this guess used the last attempt.
   */
  private async wrongCode(
    delivery: DeliveryRow,
    round: StageRow,
    regenerationsLeft: number,
  ): Promise<never> {
    const max = await this.config.get('CFG-HANDOVER-CODE-MAX-ATTEMPTS');
    this.metrics.emit('custody.handover.code_invalid_total', 1, 'Count', { stage: round.stage });
    Idempotency.afterRollback(async () => {
      const at = this.clock.now();
      const [counted] = await this.db.query(countWrongCode, round.id, at, max);
      if (counted?.locked_at === null || counted === undefined) return;
      await this.deliveries.stateEvent(
        'handover_stage',
        round.id,
        'WAITING',
        'LOCKED',
        'CODE_LOCKED_OUT',
      );
      await this.outbox.emit({
        name: 'custody.handover.locked_out',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: delivery.id,
        payload: {
          deliveryId: delivery.id,
          bookingId: delivery.booking_id,
          stage: round.stage,
          round: round.round,
        },
      });
      this.metrics.emit('custody.handover.locked_out_total', 1, 'Count', { stage: round.stage });
    });
    const attemptsLeft = max - (round.attempts + 1);
    if (attemptsLeft <= 0) throw new DomainError('CODE_LOCKED', { regenerationsLeft });
    throw new DomainError('CODE_INVALID', { attemptsLeft });
  }

  private async transition(
    input: MarkInput,
    from: DeliveryStatus,
    to: DeliveryStatus,
    event: 'PICKED_UP' | 'DELIVERED' | 'RETURNED',
    terminalAt: Date | null,
    linkExpiresAt: Date | null,
  ): Promise<void> {
    const now = this.clock.now();
    const [moved] = await this.db.query(
      transitionDelivery,
      input.deliveryId,
      from,
      to,
      now,
      terminalAt,
      linkExpiresAt,
      null,
    );
    if (moved === undefined) {
      const [current] = await this.db.query(deliveryById, input.deliveryId);
      throw new DomainError('STATE_CONFLICT', { currentStatus: current?.status ?? 'NONE' });
    }
    await this.db.execute(
      insertCustodyEvent,
      uuidv7({ msecs: now.getTime() }),
      now,
      input.deliveryId,
      event,
      input.actor.type,
      input.actor.type === 'SYSTEM' ? null : input.actor.id,
      input.verifiedAt,
      input.claimedAt,
      [...input.flags],
    );
    await this.deliveries.stateEvent('delivery', input.deliveryId, from, to, event, input.actor);
  }
}

/** The delivery status a verified stage leads to (the original success body of a repeat, §5.4 step 2). */
export const verifiedStatusOf = (stage: HandoverStage): DeliveryStatus =>
  STAGE_VERIFIED_STATUS[stage];

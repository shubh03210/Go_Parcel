// Counterparty regeneration (custody spec §5.3, OP-22; arch §8.9; HAND-004; P6-02): the sender replaces both codes of a
// PICKUP or RETURN stage round, only after code entry locked out and at most `CFG-CODE-REGEN-MAX` times per round. One
// route, two calls: `{}` sends a `CODE_REGEN` WhatsApp code to the sender's own number (202); `{ otpId, otpCode }`
// consumes it and replaces the codes (200). Lock order: delivery (8) → handover_stage (9) → handover_code (9.1).
import {
  type Actor,
  type CodeRegenerated,
  type CodeRegeneratedBy,
  type CodeRegenerateOtpSent,
  type CodeRegenerateRequest,
  DELIVERY_AGGREGATE,
  HANDOVER_STAGES,
  type HandoverStage,
  STAGE_LIVE_STATUS,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { validate as isUuid } from 'uuid';
import { Audit } from '../../../platform/audit/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Idempotency } from '../../../platform/idempotency/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import { AccessOtp } from '../../access/contracts/index.js';
import {
  deliveryById,
  type DeliveryRow,
  latestStageRound,
  stageById,
  type StageRow,
  unlockRegenerated,
} from '../infrastructure/delivery.sql.js';
import { Deliveries } from './deliveries.js';
import { recipientActor, RecipientOtps } from './recipient-access.js';
import { HandoverCodes } from './handover-codes.js';

/** Stages the sender regenerates (§5.3); DELIVERY is the recipient's (§10.5, `regenerateForRecipient`). */
const SENDER_STAGES: readonly HandoverStage[] = ['PICKUP', 'RETURN'];

/** The OTP context of one stage (access spec §4.4 `contextRef`). */
export const regenContext = (deliveryId: string, stage: HandoverStage): string =>
  `delivery:${deliveryId}:${stage}`;

@Injectable()
export class CodeRegeneration {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
    private readonly outbox: Outbox,
    private readonly audit: Audit,
    private readonly otp: AccessOtp,
    private readonly deliveries: Deliveries,
    private readonly codes: HandoverCodes,
    private readonly recipientOtps: RecipientOtps,
  ) {}

  /** `POST /deliveries/{id}/codes/{stage}/regenerate` on the idempotent request's transaction. */
  async regenerate(
    userId: string,
    deliveryId: string,
    stageParam: string,
    body: CodeRegenerateRequest,
  ): Promise<CodeRegenerateOtpSent | CodeRegenerated> {
    const { delivery, stage, round } = await this.read(userId, deliveryId, stageParam);
    const max = await this.config.get('CFG-CODE-REGEN-MAX');
    if (body.otpId === undefined || body.otpCode === undefined) {
      this.check(delivery, round, max);
      const issued = await this.db.detached(() =>
        this.otp.issue(userId, 'CODE_REGEN', regenContext(delivery.id, stage)),
      );
      Idempotency.respondWith(202);
      return {
        otpSent: true,
        otpId: issued.challengeId,
        resendAfterSeconds: issued.resendAfterSeconds,
      };
    }

    // A wrong code is counted by access after the 4xx rollback (access spec §4.2).
    await this.otp.consume(
      body.otpId,
      body.otpCode,
      'CODE_REGEN',
      userId,
      regenContext(delivery.id, stage),
    );
    return this.replaceLocked(delivery, round, max, { type: 'USER', id: userId }, 'COUNTERPARTY');
  }

  /**
   * `POST /recipient/{token}/codes/regenerate` (§10.5; P6-07) on the idempotent request's transaction: the same rule for
   * the DELIVERY stage (locked out, else `REGENERATE_NOT_ALLOWED`; cap → `REGEN_LIMIT_REACHED`), with the recipient OTP
   * (`cur_recipient_otp` purpose `CODE_REGEN`, to the recipient phone) and actor RECIPIENT.
   */
  async regenerateForRecipient(
    delivery: DeliveryRow,
    body: CodeRegenerateRequest,
    ip: string,
  ): Promise<CodeRegenerateOtpSent | CodeRegenerated> {
    const [round] = await this.db.query(latestStageRound, delivery.id, 'DELIVERY');
    if (round === undefined) throw new DomainError('STATE_CONFLICT', { currentStatus: 'NONE' });
    const max = await this.config.get('CFG-CODE-REGEN-MAX');
    if (body.otpId === undefined || body.otpCode === undefined) {
      this.check(delivery, round, max);
      const sent = await this.db.detached(() =>
        this.recipientOtps.issue(delivery, 'CODE_REGEN', ip),
      );
      Idempotency.respondWith(202);
      return { otpSent: true, otpId: sent.otpId, resendAfterSeconds: sent.resendAfterSeconds };
    }
    // A wrong code is counted after the 4xx rollback (§10.2).
    await this.recipientOtps.consume(delivery.id, 'CODE_REGEN', body.otpId, body.otpCode);
    return this.replaceLocked(delivery, round, max, recipientActor(delivery.id), 'RECIPIENT');
  }

  /** §5.3 step 2: delivery (8) → stage (9) → codes (9.1), re-checked under the locks, then new codes. */
  private async replaceLocked(
    delivery: DeliveryRow,
    round: StageRow,
    max: number,
    actor: Actor,
    by: CodeRegeneratedBy,
  ): Promise<CodeRegenerated> {
    const stage = round.stage;
    await this.db.lockSet([
      { table: 'cur_delivery', keys: [delivery.id] },
      { table: 'cur_handover_stage', keys: [round.id] },
      { table: 'cur_handover_code', keys: [round.id] },
    ]);
    const [lockedDelivery] = await this.db.query(deliveryById, delivery.id);
    const [lockedRound] = await this.db.query(stageById, round.id);
    if (lockedDelivery === undefined || lockedRound === undefined)
      throw new DomainError('NOT_FOUND');
    this.check(lockedDelivery, lockedRound, max);

    const now = this.clock.now();
    const [updated] = await this.db.query(unlockRegenerated, round.id, now, max);
    if (updated === undefined) throw new Error('stage round changed under its lock');
    await this.codes.replace(round.id, now);
    await this.deliveries.stateEvent(
      'handover_stage',
      round.id,
      'LOCKED',
      'WAITING',
      'CODES_REGENERATED',
      actor,
    );
    await this.audit.record({
      action: 'HANDOVER_CODES_REGENERATE',
      entityType: 'cur_handover_stage',
      entityId: round.id,
      actor: { type: actor.type, id: actor.id },
      before: { regeneratedCount: lockedRound.regenerated_count, locked: true },
      after: {
        deliveryId: delivery.id,
        stage,
        round: round.round,
        regeneratedCount: updated.regenerated_count,
        by,
      },
    });
    await this.outbox.emit({
      name: 'custody.handover.codes_regenerated',
      aggregateType: DELIVERY_AGGREGATE,
      aggregateId: delivery.id,
      payload: { deliveryId: delivery.id, stage, round: round.round, by },
    });
    this.metrics.emit('custody.handover.regenerated_total', 1, 'Count', { stage, by });
    return {
      regeneratedCount: updated.regenerated_count,
      regenerationsLeft: Math.max(0, max - updated.regenerated_count),
    };
  }

  /** The delivery (the sender's own), the stage and its latest round, read without locks. */
  private async read(
    userId: string,
    deliveryId: string,
    stageParam: string,
  ): Promise<{ delivery: DeliveryRow; stage: HandoverStage; round: StageRow }> {
    const stage = HANDOVER_STAGES.find((s) => s === stageParam);
    if (!isUuid(deliveryId) || stage === undefined) throw new DomainError('NOT_FOUND');
    const [delivery] = await this.db.query(deliveryById, deliveryId);
    if (
      delivery === undefined ||
      delivery.sender_id.toLowerCase() !== userId.toLowerCase() ||
      !SENDER_STAGES.includes(stage)
    ) {
      throw new DomainError('NOT_FOUND');
    }
    const [round] = await this.db.query(latestStageRound, delivery.id, stage);
    if (round === undefined) throw new DomainError('STATE_CONFLICT', { currentStatus: 'NONE' });
    return { delivery, stage, round };
  }

  /** §5.3 step 1 checks, in order: round open (else STATE_CONFLICT), locked out, under the cap. */
  private check(delivery: DeliveryRow, round: StageRow, max: number): void {
    if (round.verified_at !== null) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: 'VERIFIED' });
    }
    if (delivery.status !== STAGE_LIVE_STATUS[round.stage]) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: 'CLOSED' });
    }
    if (round.locked_at === null) throw new DomainError('REGENERATE_NOT_ALLOWED');
    if (round.regenerated_count >= max) throw new DomainError('REGEN_LIMIT_REACHED');
  }
}

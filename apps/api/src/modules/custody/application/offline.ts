// Offline handover support (custody spec §7, §19.1; arch §8.9 offline steps 4–5; PD-27; P6-04).
// - `stageStatus` / `noteStageReport` / `clearStageReport` (OP-11): marketplace holds a pending-sync report in
//   `bkg_pending_report` (its table) and marks the stage round with `report_pending_at`, so `custody.sweep-sync` (P6-05)
//   alerts only on stages with neither a verification nor a report (PRD HAND-004). They join the caller's transaction;
//   the caller has locked shipment (3) → booking (4) → pending report (5) first; `stageStatus` locks the delivery (8)
//   and the stage's latest round (9).
// - `claim` (§7.2): "Handed over — waiting for network" — an append-only `cur_handover_claim` row and the round's
//   `claimed_at` (the earliest claim). Not custody: no transition, no money. Locks delivery (8) → round (9) only.
import {
  type Actor,
  DELIVERY_AGGREGATE,
  type DeliveryStatus,
  type HandoverClaimParty,
  type HandoverStage,
  STAGE_LIVE_STATUS,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import { deliveryById, latestStageRound, stageById } from '../infrastructure/delivery.sql.js';
import {
  clearReportPending,
  insertClaim,
  setEarliestClaim,
  setReportPending,
} from '../infrastructure/offline.sql.js';

/** A delivery and the latest round of one stage, read under their locks (custody spec §7.1, §7.3). */
export interface StageStatus {
  readonly deliveryId: string;
  readonly bookingId: string;
  readonly stage: HandoverStage;
  readonly deliveryStatus: DeliveryStatus;
  readonly senderId: string;
  readonly travelerId: string;
  /** Null when the stage has no round (RETURN before P7-03). */
  readonly round: {
    readonly id: string;
    readonly round: number;
    readonly windowStartsAt: Date;
    readonly syncDueAt: Date;
    readonly verifiedAt: Date | null;
    readonly lockedAt: Date | null;
    readonly reportPendingAt: Date | null;
  } | null;
}

export interface ClaimInput {
  readonly deliveryId: string;
  readonly stage: HandoverStage;
  readonly party: HandoverClaimParty;
  /** Device time of an offline tap; later than server time is clamped; absent → server time. */
  readonly claimedAt?: Date;
  readonly actor: Actor;
}

export interface ClaimResult {
  readonly claimId: string;
  readonly deliveryId: string;
  readonly stage: HandoverStage;
  readonly party: HandoverClaimParty;
  readonly claimedAt: Date;
}

@Injectable()
export class OfflineHandovers {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
  ) {}

  /** Delivery (8) → the stage's latest round (9), re-read under the locks; unknown delivery → `NOT_FOUND`. */
  async stageStatus(deliveryId: string, stage: HandoverStage): Promise<StageStatus> {
    if (!isUuid(deliveryId)) throw new DomainError('NOT_FOUND');
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'cur_delivery', keys: [deliveryId] }]);
      const [delivery] = await this.db.query(deliveryById, deliveryId);
      if (delivery === undefined) throw new DomainError('NOT_FOUND');
      const [latest] = await this.db.query(latestStageRound, deliveryId, stage);
      let round = latest;
      if (latest !== undefined) {
        await this.db.lockSet([{ table: 'cur_handover_stage', keys: [latest.id] }]);
        [round] = await this.db.query(stageById, latest.id);
      }
      return {
        deliveryId: delivery.id,
        bookingId: delivery.booking_id,
        stage,
        deliveryStatus: delivery.status,
        senderId: delivery.sender_id,
        travelerId: delivery.traveler_id,
        round:
          round === undefined
            ? null
            : {
                id: round.id,
                round: round.round,
                windowStartsAt: round.window_starts_at,
                syncDueAt: round.sync_due_at,
                verifiedAt: round.verified_at,
                lockedAt: round.locked_at,
                reportPendingAt: round.report_pending_at,
              },
      };
    });
  }

  /**
   * OP-11: `report_pending_at` of the stage's latest round (kept at the first report). The caller holds the round
   * through `stageStatus` in the same transaction.
   */
  async noteStageReport(deliveryId: string, stage: HandoverStage, at: Date): Promise<void> {
    await this.db.tx(async () => {
      const [round] = await this.db.query(latestStageRound, deliveryId, stage);
      if (round === undefined) throw new DomainError('STATE_CONFLICT', { currentStatus: 'NONE' });
      await this.db.execute(setReportPending, round.id, at, this.clock.now());
    });
  }

  /** OP-11: clears `report_pending_at`; the caller calls it when the stage's last pending report is resolved. */
  async clearStageReport(deliveryId: string, stage: HandoverStage): Promise<void> {
    await this.db.tx(async () => {
      const [round] = await this.db.query(latestStageRound, deliveryId, stage);
      if (round !== undefined)
        await this.db.execute(clearReportPending, round.id, this.clock.now());
    });
  }

  /**
   * `POST /deliveries/{id}/handover-claim` for a signed-in party: the traveler for any stage, the sender for PICKUP and
   * RETURN (the sender is not at the delivery); anyone else → `NOT_FOUND` (custody spec §14).
   */
  async claimForUser(
    userId: string,
    deliveryId: string,
    body: { stage: HandoverStage; claimedAt?: string | undefined },
  ): Promise<ClaimResult> {
    if (!isUuid(deliveryId)) throw new DomainError('NOT_FOUND');
    const [delivery] = await this.db.query(deliveryById, deliveryId);
    if (delivery === undefined) throw new DomainError('NOT_FOUND');
    const same = (id: string): boolean => id.toLowerCase() === userId.toLowerCase();
    let party: HandoverClaimParty;
    if (same(delivery.traveler_id)) party = 'TRAVELER';
    else if (same(delivery.sender_id) && body.stage !== 'DELIVERY') party = 'SENDER';
    else throw new DomainError('NOT_FOUND');
    return this.claim({
      deliveryId: delivery.id,
      stage: body.stage,
      party,
      ...(body.claimedAt === undefined ? {} : { claimedAt: new Date(body.claimedAt) }),
      actor: { type: 'USER', id: userId },
    });
  }

  /**
   * §7.2: the round must be unverified (WAITING or LOCKED) and the delivery in the stage's live status, else
   * `STATE_CONFLICT` (`currentStatus`: `VERIFIED`, `NONE` or the delivery status). The caller decided the party.
   */
  async claim(input: ClaimInput): Promise<ClaimResult> {
    return this.db.tx(async () => {
      const status = await this.stageStatus(input.deliveryId, input.stage);
      const round = status.round;
      if (round === null) throw new DomainError('STATE_CONFLICT', { currentStatus: 'NONE' });
      if (round.verifiedAt !== null) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: 'VERIFIED' });
      }
      if (status.deliveryStatus !== STAGE_LIVE_STATUS[input.stage]) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: status.deliveryStatus });
      }
      const now = this.clock.now();
      const claimedAt =
        input.claimedAt === undefined
          ? now
          : new Date(Math.min(input.claimedAt.getTime(), now.getTime()));
      const claimId = uuidv7({ msecs: now.getTime() });
      await this.db.execute(insertClaim, claimId, now, round.id, input.party, claimedAt);
      await this.db.query(setEarliestClaim, round.id, claimedAt, now);
      await this.outbox.emit({
        name: 'custody.delivery.handover_claimed',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: status.deliveryId,
        payload: {
          deliveryId: status.deliveryId,
          bookingId: status.bookingId,
          stage: input.stage,
          party: input.party,
        },
      });
      return {
        claimId,
        deliveryId: status.deliveryId,
        stage: input.stage,
        party: input.party,
        claimedAt,
      };
    });
  }
}

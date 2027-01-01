// Code display (custody spec §5.1, §5.2, OP-20, OP-21; HAND-004; arch §9.3 step 4; P6-03): the viewer's own code of a
// stage round, from `seat_reveal_at` until the round is verified. Each display writes `cur_sensitive_access`
// (`CODE_DISPLAY`, purpose `ui`) in the same transaction; the route answers `Cache-Control: no-store`. The recipient's
// display (`GET /recipient/{token}/codes`, §10.4; P6-07) is `forRecipient`: the DELIVERY counterparty code.
import {
  type Actor,
  HANDOVER_STAGES,
  type HandoverCodeDisplay,
  type HandoverStage,
  type HandoverSide,
  STAGE_LIVE_STATUS,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import {
  deliveryById,
  type DeliveryRow,
  insertSensitiveAccess,
  latestStageRound,
} from '../infrastructure/delivery.sql.js';
import { codeOfSide } from '../infrastructure/handover.sql.js';
import { codeAad } from './handover-codes.js';

/** Delivery statuses before a stage's codes are live (§5.2 `NOT_YET`); any other non-live status is `CLOSED`. */
const BEFORE_LIVE = {
  PICKUP: [],
  DELIVERY: ['PENDING_PICKUP'],
  RETURN: ['PENDING_PICKUP', 'IN_TRANSIT', 'EXCEPTION'],
} as const satisfies Record<(typeof HANDOVER_STAGES)[number], readonly string[]>;

@Injectable()
export class CodeDisplay {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
  ) {}

  /**
   * `GET /deliveries/{id}/codes/{stage}` for a signed-in party (§5.2). The sender holds the counterparty code of PICKUP
   * and RETURN, the traveler every traveler code; anyone else (and the sender asking for DELIVERY) → `NOT_FOUND`.
   * No round, before the reveal or before the stage is live → `STATE_CONFLICT NOT_YET`; verified → `VERIFIED`;
   * the delivery left the stage → `CLOSED`.
   */
  async forUser(
    userId: string,
    deliveryId: string,
    stageParam: string,
  ): Promise<HandoverCodeDisplay> {
    const stage = HANDOVER_STAGES.find((s) => s === stageParam);
    if (!isUuid(deliveryId) || stage === undefined) throw new DomainError('NOT_FOUND');
    return this.db.tx(async () => {
      const [delivery] = await this.db.query(deliveryById, deliveryId);
      if (delivery === undefined) throw new DomainError('NOT_FOUND');
      const me = userId.toLowerCase();
      let side: HandoverSide | null = null;
      if (delivery.traveler_id.toLowerCase() === me) side = 'TRAVELER';
      else if (delivery.sender_id.toLowerCase() === me && stage !== 'DELIVERY')
        side = 'COUNTERPARTY';
      if (side === null) throw new DomainError('NOT_FOUND');
      return this.show(delivery, stage, side, { type: 'USER', id: userId });
    });
  }

  /**
   * `GET /recipient/{token}/codes` (§10.4): the recipient (session checked by the route guard) holds the DELIVERY
   * counterparty code; logged `CODE_DISPLAY` with viewer RECIPIENT (id = the delivery id). Same states as `forUser`.
   */
  async forRecipient(deliveryId: string): Promise<HandoverCodeDisplay> {
    return this.db.tx(async () => {
      const [delivery] = await this.db.query(deliveryById, deliveryId);
      if (delivery === undefined) throw new DomainError('NOT_FOUND');
      return this.show(delivery, 'DELIVERY', 'COUNTERPARTY', {
        type: 'RECIPIENT',
        id: delivery.id,
      });
    });
  }

  private async show(
    delivery: DeliveryRow,
    stage: HandoverStage,
    side: HandoverSide,
    viewer: Actor,
  ): Promise<HandoverCodeDisplay> {
    const [round] = await this.db.query(latestStageRound, delivery.id, stage);
    if (round === undefined) throw new DomainError('STATE_CONFLICT', { currentStatus: 'NOT_YET' });
    if (round.verified_at !== null) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: 'VERIFIED' });
    }
    if (delivery.status !== STAGE_LIVE_STATUS[stage]) {
      const notYet = (BEFORE_LIVE[stage] as readonly string[]).includes(delivery.status);
      throw new DomainError('STATE_CONFLICT', { currentStatus: notYet ? 'NOT_YET' : 'CLOSED' });
    }
    const now = this.clock.now();
    if (now < round.seat_reveal_at) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: 'NOT_YET' });
    }
    const [code] = await this.db.query(codeOfSide, round.id, side);
    if (code === undefined) throw new Error(`stage round ${round.id} has no ${side} code`);
    await this.db.execute(
      insertSensitiveAccess,
      uuidv7({ msecs: now.getTime() }),
      now,
      delivery.id,
      'CODE_DISPLAY',
      viewer.type,
      viewer.id,
      'ui',
    );
    const plain = await this.crypto.decrypt(Buffer.from(code.code_enc), codeAad(code.id));
    const max = await this.config.get('CFG-HANDOVER-CODE-MAX-ATTEMPTS');
    return {
      code: plain.toString('utf8'),
      stage,
      attemptsLeft: Math.max(0, max - round.attempts),
      locked: round.locked_at !== null,
    };
  }
}

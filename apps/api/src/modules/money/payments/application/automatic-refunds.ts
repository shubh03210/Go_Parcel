// Automatic refund request (money spec §6.3, §7.1; PAY-002, PD-31; P5-04), behind `MoneyRefunds.createAutomatic`. In
// the caller's transaction, after it locked the attempt (rank 10): insert the AUTOMATIC refund REQUESTED (rank 11,
// `refund:<id>:1`, full attempt amount), post E10 (Dr `customer_funds_held`(booking) / Cr `refunds_in_transit`) and
// emit `money.refund.requested`. Safe to call twice: the partial unique `pay_refund(payment_attempt_id) WHERE kind =
// 'AUTOMATIC'` makes the second call return the existing refund without posting or emitting again.
//
// The payer is stored on the row (`payer_person_id`, P5-05) for the result messages. Submitting the refund
// (`money.submit-refund` on `money.refund.requested`), E11 and the UNKNOWN/FAILED handling are in `refunds.ts`.
import { type AutomaticRefundReason, REFUND_AGGREGATE, SYSTEM_ACTOR_ID } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { Ledger } from '../../ledger/application/ledger.js';
import { e10RefundRequested } from '../../ledger/domain/rules.js';
import {
  attemptById,
  automaticRefundOfAttempt,
  insertAutomaticRefund,
  insertPayStateEvent,
} from '../infrastructure/attempt.sql.js';

export interface AutomaticRefundResult {
  readonly refundId: string;
  /** False when the attempt already had its automatic refund. */
  readonly created: boolean;
}

@Injectable()
export class AutomaticRefunds {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly ledger: Ledger,
  ) {}

  /**
   * `createAutomatic(attemptId, reason)`; `payerId` (the booking's sender, known to the caller) becomes the event's
   * `personId` so comms can tell the payer (PD-31). The attempt must be SUCCEEDED, else `STATE_CONFLICT`.
   */
  createAutomatic(
    attemptId: string,
    reason: AutomaticRefundReason,
    payerId: string,
  ): Promise<AutomaticRefundResult> {
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'pay_payment_attempt', keys: [attemptId] }]);
      const [existing] = await this.db.query(automaticRefundOfAttempt, attemptId);
      if (existing !== undefined) return { refundId: existing.id, created: false };
      const [attempt] = await this.db.query(attemptById, attemptId);
      if (attempt === undefined) throw new DomainError('NOT_FOUND');
      if (attempt.status !== 'SUCCEEDED') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: attempt.status });
      }
      const id = uuidv7();
      const now = this.clock.now();
      const [inserted] = await this.db.query(
        insertAutomaticRefund,
        id,
        now,
        attempt.id,
        attempt.booking_id,
        attempt.amount_paise,
        reason,
        payerId,
      );
      if (inserted === undefined) {
        const [winner] = await this.db.query(automaticRefundOfAttempt, attemptId);
        if (winner === undefined) throw new Error(`automatic refund of ${attemptId} vanished`);
        return { refundId: winner.id, created: false };
      }
      const system = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID } as const;
      await this.db.execute(
        insertPayStateEvent,
        uuidv7(),
        now,
        REFUND_AGGREGATE,
        id,
        null,
        'REQUESTED',
        `AUTOMATIC:${reason}`,
        system.type,
        system.id,
        RequestContext.requestId() ?? 'none',
      );
      await this.ledger.post({
        ...e10RefundRequested({ bookingId: attempt.booking_id, refundPaise: attempt.amount_paise }),
        cause: { type: REFUND_AGGREGATE, id },
        actor: system,
        occurredAt: now,
      });
      await this.outbox.emit({
        name: 'money.refund.requested',
        aggregateType: REFUND_AGGREGATE,
        aggregateId: id,
        payload: {
          refundId: id,
          bookingId: attempt.booking_id,
          personId: payerId,
          kind: 'AUTOMATIC',
          reason,
          amountPaise: attempt.amount_paise,
        },
      });
      this.metrics.emit('money.refund.requested_total', 1, 'Count', { kind: 'AUTOMATIC', reason });
      return { refundId: id, created: true };
    });
  }
}

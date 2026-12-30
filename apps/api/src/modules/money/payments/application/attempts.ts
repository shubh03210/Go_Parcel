// Payment attempt records (money spec §3, §6.2; P5-04): the conditional transitions with their state event, and the
// application of a provider verdict in one transaction (attempt rank 10 → ledger, party balances last). Only the
// transaction that wins SUCCEEDED posts E1 and emits `money.attempt.captured`, so both exist at most once per attempt.
import {
  type ActorType,
  AMOUNT_MISMATCH_FAILURE,
  isPaymentAttemptTransition,
  PAYMENT_ATTEMPT_AGGREGATE,
  type PaymentAttemptStatus,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { Ledger } from '../../ledger/application/ledger.js';
import { e1Capture, e24Unmatched } from '../../ledger/domain/rules.js';
import type { CaptureVerdict } from '../domain/capture-check.js';
import {
  attemptById,
  type AttemptRow,
  insertAmountMismatchItem,
  insertPayStateEvent,
  transitionAttempt,
} from '../infrastructure/attempt.sql.js';

/** Who changed an attempt: the system, or the provider (no id). */
export interface AttemptActor {
  readonly type: ActorType;
  readonly id: string | null;
}

const SYSTEM: AttemptActor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const PROVIDER: AttemptActor = { type: 'PROVIDER', id: null };

const IST_OFFSET_MS = 330 * 60_000;
/** The IST calendar day of an instant, `YYYY-MM-DD` (reconciliation `run_date`). */
const istDate = (at: Date): string =>
  new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

export interface AttemptChange {
  readonly orderId?: string | null;
  readonly paymentId?: string | null;
  readonly capturedAt?: Date | null;
  readonly failureCode?: string | null;
}

/** What applying a verdict did (for tests and metrics). */
export type AttemptApplyResult =
  'CAPTURED' | 'MISMATCH' | 'FAILED' | 'EXPIRED' | 'PENDING' | 'UNCHANGED';

@Injectable()
export class AttemptRecords {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly ledger: Ledger,
  ) {}

  async row(attemptId: string): Promise<AttemptRow | undefined> {
    const [row] = await this.db.query(attemptById, attemptId);
    return row;
  }

  /** Locks the attempt (rank 10) and re-reads it. Inside a transaction. */
  async lockAndRead(attemptId: string): Promise<AttemptRow | undefined> {
    await this.db.lockSet([{ table: 'pay_payment_attempt', keys: [attemptId] }]);
    return this.row(attemptId);
  }

  /**
   * A conditional status change (money spec §3: PAYMENT_ATTEMPT_TRANSITIONS only) with its `pay_state_event`. False
   * when the row is no longer in `row.status` (a concurrent writer won).
   */
  async transition(
    row: AttemptRow,
    to: PaymentAttemptStatus,
    cause: string,
    actor: AttemptActor,
    change: AttemptChange = {},
  ): Promise<boolean> {
    if (!isPaymentAttemptTransition(row.status, to)) {
      throw new Error(`payment attempt transition ${row.status} → ${to} is not allowed`);
    }
    const now = this.clock.now();
    const [updated] = await this.db.query(
      transitionAttempt,
      row.id,
      row.status,
      to,
      now,
      change.orderId ?? null,
      change.paymentId ?? null,
      change.capturedAt ?? null,
      change.failureCode ?? null,
    );
    if (updated === undefined) return false;
    await this.stateEvent(row.id, row.status, to, cause, actor);
    this.metrics.emit('money.attempt.transition_total', 1, 'Count', { from: row.status, to });
    return true;
  }

  /** One `pay_state_event` of an attempt (`from` null for the insert). */
  async stateEvent(
    attemptId: string,
    from: PaymentAttemptStatus | null,
    to: PaymentAttemptStatus,
    cause: string,
    actor: AttemptActor,
  ): Promise<void> {
    await this.db.execute(
      insertPayStateEvent,
      uuidv7(),
      this.clock.now(),
      PAYMENT_ATTEMPT_AGGREGATE,
      attemptId,
      from,
      to,
      cause,
      actor.type,
      actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }

  /**
   * Money spec §6.2: applies a provider verdict (fetched outside any transaction) in one transaction on the locked
   * attempt. `orderId` is the provider's order id when the order was found (CREATED → PENDING stores it).
   */
  apply(
    attemptId: string,
    verdict: CaptureVerdict,
    orderId: string | null,
  ): Promise<AttemptApplyResult> {
    return this.db.tx(async () => {
      const row = await this.lockAndRead(attemptId);
      if (row === undefined) return 'UNCHANGED';
      switch (verdict.kind) {
        case 'CAPTURED':
          return this.applyCapture(row, verdict.payment, orderId);
        case 'MISMATCH':
          return this.applyMismatch(row, verdict.payment, orderId);
        case 'FAILED':
          if (row.status !== 'CREATED' && row.status !== 'PENDING') return 'UNCHANGED';
          return (await this.transition(row, 'FAILED', 'PROVIDER_FAILED', PROVIDER, {
            orderId,
            failureCode: verdict.failureCode,
          }))
            ? 'FAILED'
            : 'UNCHANGED';
        case 'EXPIRED':
          if (row.status !== 'CREATED' && row.status !== 'PENDING') return 'UNCHANGED';
          return (await this.transition(row, 'EXPIRED', 'PROVIDER_EXPIRED', PROVIDER, { orderId }))
            ? 'EXPIRED'
            : 'UNCHANGED';
        case 'PENDING':
          // The order exists at the provider: a CREATED attempt whose order id was never stored becomes PENDING.
          if (row.status !== 'CREATED' || orderId === null) return 'UNCHANGED';
          return (await this.transition(row, 'PENDING', 'ORDER_CREATED', SYSTEM, { orderId }))
            ? 'PENDING'
            : 'UNCHANGED';
      }
    });
  }

  /** §6.2 row 1: → SUCCEEDED (from CREATED, PENDING, FAILED or EXPIRED), E1, `money.attempt.captured`. */
  private async applyCapture(
    row: AttemptRow,
    payment: { id: string; capturedAt: Date },
    orderId: string | null,
  ): Promise<AttemptApplyResult> {
    if (row.status === 'SUCCEEDED') return 'UNCHANGED';
    const won = await this.transition(row, 'SUCCEEDED', 'CAPTURED', PROVIDER, {
      orderId,
      paymentId: payment.id,
      capturedAt: payment.capturedAt,
    });
    if (!won) return 'UNCHANGED';
    const posting = e1Capture({ bookingId: row.booking_id, pricePaise: row.amount_paise });
    await this.ledger.post({
      ...posting,
      cause: { type: PAYMENT_ATTEMPT_AGGREGATE, id: row.id },
      actor: PROVIDER,
      providerRef: payment.id,
      occurredAt: payment.capturedAt,
    });
    await this.outbox.emit({
      name: 'money.attempt.captured',
      aggregateType: PAYMENT_ATTEMPT_AGGREGATE,
      aggregateId: row.id,
      payload: {
        attemptId: row.id,
        bookingId: row.booking_id,
        amountPaise: row.amount_paise,
        capturedAt: payment.capturedAt.toISOString(),
      },
    });
    this.metrics.emit('money.attempt.captured_total', 1, 'Count');
    return 'CAPTURED';
  }

  /**
   * §6.2 row 2: a captured payment whose amount or order differs never confirms. A live attempt → FAILED
   * (`AMOUNT_MISMATCH`, the sender may pay again); one `AMOUNT_MISMATCH` reconciliation item per payment and, with it,
   * E24 for the provider amount (Dr global `provider_escrow` / Cr `suspense`). The item insert is the exactly-once guard
   * of E24, also for an attempt that had already failed or expired.
   */
  private async applyMismatch(
    row: AttemptRow,
    payment: { id: string; amountPaise: number },
    orderId: string | null,
  ): Promise<AttemptApplyResult> {
    if (row.status === 'SUCCEEDED') return 'UNCHANGED';
    if (row.status === 'FAILED' && row.failure_code === AMOUNT_MISMATCH_FAILURE) return 'UNCHANGED';
    if (row.status === 'CREATED' || row.status === 'PENDING') {
      await this.transition(row, 'FAILED', AMOUNT_MISMATCH_FAILURE, PROVIDER, {
        orderId,
        paymentId: payment.id,
        failureCode: AMOUNT_MISMATCH_FAILURE,
      });
    }
    const now = this.clock.now();
    const [item] = await this.db.query(
      insertAmountMismatchItem,
      uuidv7(),
      now,
      istDate(now),
      payment.id,
      row.amount_paise,
      payment.amountPaise,
      row.booking_id,
      row.id,
    );
    if (item === undefined) return 'UNCHANGED';
    await this.ledger.post({
      ...e24Unmatched({ amountPaise: payment.amountPaise, holder: 'ESCROW' }),
      cause: { type: 'pay_reconciliation_item', id: item.id },
      actor: PROVIDER,
      providerRef: payment.id,
      occurredAt: now,
    });
    this.metrics.emit('money.attempt.amount_mismatch_total', 1, 'Count');
    return 'MISMATCH';
  }
}

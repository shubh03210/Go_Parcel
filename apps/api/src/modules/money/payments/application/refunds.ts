// Refunds (money spec §7; PAY-005; architecture §8.6; P5-05): the request (§7.1, behind `MoneyRefunds.request`), the
// submission to the provider after commit (§7.2, handler `money.submit-refund`), the result (§7.3: E11 and
// `money.refund.succeeded`), FAILED and retries with a new reference per attempt (§7.4, OP-22: three attempts in
// total; the last failure opens one `RETRIES_EXHAUSTED` item and emits `money.refund.failed`, OP-6) and the
// resolution of SUBMITTED / UNKNOWN rows by fetching the current reference (§6.5, §7.5).
//
// Every provider call runs outside a transaction (§5.4) and is logged in `pay_provider_call` (each retry ref, T-PAY-07).
// Every change is a conditional transition on the locked refund (rank 11 → ledger), so E11 and the terminal event
// exist at most once per refund, whichever of the webhook, the poll or the sweep gets there first (OP-27).
import {
  type ActorType,
  isRefundTransition,
  REFUND_AGGREGATE,
  type RefundKind,
  type RefundStatus,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { OnEvent, Outbox } from '../../../../platform/outbox/index.js';
import type { EventPayload } from '@goparcel/contracts';
import { RequestContext } from '../../../../platform/request/index.js';
import { Ledger } from '../../ledger/application/ledger.js';
import { e10RefundRequested, e11RefundSucceeded } from '../../ledger/domain/rules.js';
import { attemptById, insertPayStateEvent } from '../infrastructure/attempt.sql.js';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
  type ProviderMovement,
  type ProviderResult,
} from '../infrastructure/provider/port.js';
import {
  heldRefundsOfAttempt,
  insertRefund,
  insertRetriesExhaustedItem,
  refundById,
  type RefundRow,
  retryRefund,
  setProviderRefundId,
  transitionRefund,
} from '../infrastructure/refund.sql.js';
import { ReconciliationItems } from '../../reconciliation/application/items.js';
import { ProviderCalls } from './provider-calls.js';

/** §7.2, §7.5: a reference the provider does not know is resubmitted (same ref) this long after `submitted_at`. */
export const REFUND_RESUBMIT_AFTER_MS = 10 * 60_000;

const IST_OFFSET_MS = 5.5 * 60 * 60_000;
const istDate = (at: Date): string =>
  new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

interface RefundActor {
  readonly type: ActorType;
  readonly id: string | null;
}

const SYSTEM: RefundActor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const PROVIDER: RefundActor = { type: 'PROVIDER', id: null };

/** What one step did to a refund. */
export type RefundStepResult =
  | 'SUCCEEDED'
  | 'FAILED'
  /** Failed on its last attempt: `RETRIES_EXHAUSTED` item and `money.refund.failed`. */
  | 'FAILED_TERMINAL'
  | 'UNKNOWN'
  /** Submitted (first time, a retry or a resubmission) and accepted, result pending. */
  | 'SUBMITTED'
  /** The provider has no object for the reference yet, and it is too early to resubmit. */
  | 'WAITING'
  /** The provider could not be read (TIMEOUT / FAILED fetch). */
  | 'PROVIDER_UNAVAILABLE'
  /** Nothing to do (state already moved on, an earlier reference's failure, or not due). */
  | 'UNCHANGED';

/** `MoneyRefunds.request` input (money spec §7.1). */
export interface RefundRequest {
  readonly attemptId: string;
  readonly bookingId: string;
  readonly kind: Extract<RefundKind, 'CANCELLATION' | 'OUTCOME' | 'MANUAL'>;
  readonly amountPaise: number;
  readonly reason: string;
  readonly actor: { readonly type: ActorType; readonly id: string | null };
  /** The person the money goes back to (the booking's sender); carried in the events for comms. */
  readonly payerId: string;
  /** A MANUAL refund's approval (P9-05). */
  readonly approvalId?: string;
}

@Injectable()
export class Refunds {
  private readonly logger = new Logger('MoneyRefunds');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly ledger: Ledger,
    private readonly calls: ProviderCalls,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly reconItems: ReconciliationItems,
  ) {}

  /**
   * §7.1 in the caller's transaction: attempt (rank 10) → refund insert (11) → ledger. The amount must fit what the
   * attempt captured minus its other refunds that are not terminally FAILED, else `STATE_CONFLICT`.
   */
  request(input: RefundRequest): Promise<{ readonly refundId: string }> {
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'pay_payment_attempt', keys: [input.attemptId] }]);
      const [attempt] = await this.db.query(attemptById, input.attemptId);
      if (attempt?.booking_id !== input.bookingId) throw new DomainError('NOT_FOUND');
      if (attempt.status !== 'SUCCEEDED') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: attempt.status });
      }
      const retries = await this.config.get('CFG-REFUND-RETRIES');
      const [held] = await this.db.query(heldRefundsOfAttempt, attempt.id, retries);
      const available = attempt.amount_paise - Number(held?.total ?? 0);
      if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
        throw new DomainError('VALIDATION_FAILED');
      }
      if (input.amountPaise > available) {
        throw new DomainError('STATE_CONFLICT', { availablePaise: available });
      }
      const id = uuidv7();
      const now = this.clock.now();
      await this.db.execute(
        insertRefund,
        id,
        now,
        attempt.id,
        attempt.booking_id,
        input.kind,
        input.amountPaise,
        input.reason,
        input.actor.type,
        input.actor.id,
        input.approvalId ?? null,
        input.payerId,
      );
      await this.stateEvent(id, null, 'REQUESTED', `${input.kind}:${input.reason}`, input.actor);
      await this.ledger.post({
        ...e10RefundRequested({ bookingId: attempt.booking_id, refundPaise: input.amountPaise }),
        cause: { type: REFUND_AGGREGATE, id },
        actor: input.actor,
        occurredAt: now,
      });
      await this.outbox.emit({
        name: 'money.refund.requested',
        aggregateType: REFUND_AGGREGATE,
        aggregateId: id,
        payload: {
          refundId: id,
          bookingId: attempt.booking_id,
          personId: input.payerId,
          kind: input.kind,
          reason: input.reason,
          amountPaise: input.amountPaise,
        },
      });
      this.metrics.emit('money.refund.requested_total', 1, 'Count', { kind: input.kind });
      return { refundId: id };
    });
  }

  /** §7.2: REQUESTED → SUBMITTED (own transaction), then the provider call. A second call does nothing. */
  submit(refundId: string): Promise<RefundStepResult> {
    return this.outsideTx(async () => {
      const [row] = await this.db.query(refundById, refundId);
      if (row?.status !== 'REQUESTED') return 'UNCHANGED';
      const submittedAt = this.clock.now();
      const won = await this.db.tx(async () => {
        await this.lock(refundId);
        return this.transition(row, 'SUBMITTED', 'SUBMIT', SYSTEM, { submittedAt });
      });
      if (!won) return 'UNCHANGED';
      return this.callProvider({ ...row, status: 'SUBMITTED', submitted_at: submittedAt });
    });
  }

  /**
   * §6.5, §7.4, §7.5: one step for a due refund. FAILED with attempts left → retry with the next reference;
   * SUBMITTED / UNKNOWN → fetch the current reference: found → apply; not found ≥ 10 min after `submitted_at` →
   * resubmit with the same reference; else wait. `only` limits the statuses a caller acts on.
   */
  resolve(refundId: string, only: readonly RefundStatus[]): Promise<RefundStepResult> {
    return this.outsideTx(async () => {
      const [row] = await this.db.query(refundById, refundId);
      if (row === undefined || !only.includes(row.status)) return 'UNCHANGED';
      if (row.status === 'FAILED') {
        const retries = await this.config.get('CFG-REFUND-RETRIES');
        return row.attempt_no < retries ? this.retry(row) : 'UNCHANGED';
      }
      if (row.status !== 'SUBMITTED' && row.status !== 'UNKNOWN') return 'UNCHANGED';
      const fetched = this.observe(
        'fetchRefundByRef',
        await this.provider.fetchRefundByRef(row.ref),
      );
      if (fetched.outcome === 'OK' && fetched.data !== undefined) {
        return this.applyMovement(row.id, row.ref, fetched.data);
      }
      if (fetched.outcome !== 'NOT_FOUND') return 'PROVIDER_UNAVAILABLE';
      const since = row.submitted_at?.getTime() ?? 0;
      if (this.clock.now().getTime() - since < REFUND_RESUBMIT_AFTER_MS) return 'WAITING';
      return this.callProvider(row);
    });
  }

  /**
   * §7.3, §7.4: applies the provider's status of `ref` (any reference of the refund). SUCCEEDED from SUBMITTED,
   * UNKNOWN or FAILED (success reported later on an earlier reference, T-RFD-03) → E11 once; FAILED counts only for
   * the current reference; PENDING keeps the provider id.
   */
  async applyMovement(
    refundId: string,
    ref: string,
    movement: ProviderMovement,
  ): Promise<RefundStepResult> {
    if (movement.status === 'SUCCEEDED') return this.succeed(refundId, movement.id);
    if (movement.status === 'FAILED') return this.fail(refundId, ref, movement.failureCode);
    await this.outsideTx(() =>
      this.db.execute(setProviderRefundId, refundId, ref, movement.id, this.clock.now()),
    );
    return 'UNCHANGED';
  }

  /** FAILED → SUBMITTED with `attempt_no + 1` and `refund:<id>:<attempt_no + 1>`, then the provider call. */
  private async retry(row: RefundRow): Promise<RefundStepResult> {
    const now = this.clock.now();
    const next = await this.db.tx(async () => {
      await this.lock(row.id);
      const [updated] = await this.db.query(retryRefund, row.id, now, row.attempt_no);
      if (updated === undefined) return undefined;
      await this.stateEvent(
        row.id,
        'FAILED',
        'SUBMITTED',
        `RETRY:${String(updated.attempt_no)}`,
        SYSTEM,
      );
      this.metrics.emit('money.refund.retry_total', 1, 'Count', { kind: row.kind });
      return updated;
    });
    if (next === undefined) return 'UNCHANGED';
    return this.callProvider({
      ...row,
      status: 'SUBMITTED',
      ref: next.ref,
      attempt_no: next.attempt_no,
      submitted_at: now,
      provider_refund_id: null,
    });
  }

  /** `refund(ref, payment, amount)` outside any transaction, logged, then its outcome applied (§7.2 table). */
  private async callProvider(row: RefundRow): Promise<RefundStepResult> {
    if (row.provider_payment_id === null) {
      // An attempt or a PAID dues link always has its payment here; nothing to refund against otherwise.
      this.logger.warn({ msg: 'refund has no provider payment to refund yet', refundId: row.id });
      return 'UNCHANGED';
    }
    const raw = await this.provider.refund(row.ref, row.provider_payment_id, row.amount_paise);
    const result = await this.calls.record(
      {
        kind: 'REFUND',
        target: { type: 'REFUND', id: row.id },
        ref: row.ref,
        attemptNo: row.attempt_no,
        providerRef: raw.data?.id ?? null,
      },
      raw,
    );
    if (result.outcome === 'OK' && result.data !== undefined) {
      const applied = await this.applyMovement(row.id, row.ref, result.data);
      return applied === 'UNCHANGED' ? 'SUBMITTED' : applied;
    }
    if (result.outcome === 'FAILED' || result.outcome === 'NOT_FOUND') {
      // The provider answered that nothing moved (a refund call has no "not found" result of its own).
      return this.fail(row.id, row.ref, result.failureCode ?? 'PROVIDER_FAILED');
    }
    // TIMEOUT: the outcome is unknown; fetch by reference once before deciding (vendor criterion 4).
    const fetched = this.observe('fetchRefundByRef', await this.provider.fetchRefundByRef(row.ref));
    if (fetched.outcome === 'OK' && fetched.data !== undefined) {
      const applied = await this.applyMovement(row.id, row.ref, fetched.data);
      return applied === 'UNCHANGED' ? 'SUBMITTED' : applied;
    }
    if (row.status !== 'SUBMITTED') return 'UNKNOWN';
    const moved = await this.db.tx(async () => {
      const current = await this.lockAndRead(row.id);
      if (current?.status !== 'SUBMITTED' || current.ref !== row.ref) return false;
      return this.transition(current, 'UNKNOWN', 'PROVIDER_TIMEOUT', SYSTEM);
    });
    return moved ? 'UNKNOWN' : 'UNCHANGED';
  }

  /** SUCCEEDED + E11 + `money.refund.succeeded`, in one transaction, only for the transaction that wins. */
  private succeed(refundId: string, providerRefundId: string): Promise<RefundStepResult> {
    return this.outsideTx(() =>
      this.db.tx(async () => {
        const row = await this.lockAndRead(refundId);
        if (row === undefined) return 'UNCHANGED';
        if (row.status !== 'SUBMITTED' && row.status !== 'UNKNOWN' && row.status !== 'FAILED') {
          return 'UNCHANGED';
        }
        const won = await this.transition(row, 'SUCCEEDED', 'PROVIDER_SUCCEEDED', PROVIDER, {
          providerRefundId,
        });
        if (!won) return 'UNCHANGED';
        const now = this.clock.now();
        await this.ledger.post({
          ...(row.payment_attempt_id !== null && row.booking_id !== null
            ? e11RefundSucceeded({
                source: 'ONLINE',
                bookingId: row.booking_id,
                refundPaise: row.amount_paise,
              })
            : e11RefundSucceeded({ source: 'DUES_OVERPAYMENT', refundPaise: row.amount_paise })),
          cause: { type: REFUND_AGGREGATE, id: row.id },
          actor: PROVIDER,
          occurredAt: now,
        });
        await this.emitResult('money.refund.succeeded', row);
        this.metrics.emit('money.refund.succeeded_total', 1, 'Count', { kind: row.kind });
        return 'SUCCEEDED';
      }),
    );
  }

  /**
   * SUBMITTED / UNKNOWN → FAILED for the current reference (an earlier reference's failure changes nothing). On the
   * last attempt (`attempt_no ≥ CFG-REFUND-RETRIES`) the same transaction opens one `RETRIES_EXHAUSTED` item and emits
   * `money.refund.failed`; the money stays in `refunds_in_transit` (§7.4).
   */
  private fail(refundId: string, ref: string, code: string | null): Promise<RefundStepResult> {
    return this.outsideTx(async () => {
      let exhausted = undefined as string | undefined;
      const result = await this.db.tx(async (): Promise<RefundStepResult> => {
        const row = await this.lockAndRead(refundId);
        if (row === undefined || row.ref !== ref) return 'UNCHANGED';
        if (row.status !== 'SUBMITTED' && row.status !== 'UNKNOWN') return 'UNCHANGED';
        const failure = (code ?? 'PROVIDER_FAILED').slice(0, 60);
        const won = await this.transition(row, 'FAILED', `PROVIDER_FAILED:${failure}`, PROVIDER, {
          failureReason: failure,
        });
        if (!won) return 'UNCHANGED';
        this.metrics.emit('money.refund.failed_total', 1, 'Count', {
          kind: row.kind,
          attempt: String(row.attempt_no),
        });
        const retries = await this.config.get('CFG-REFUND-RETRIES');
        if (row.attempt_no < retries) return 'FAILED';
        const now = this.clock.now();
        const [item] = await this.db.query(
          insertRetriesExhaustedItem,
          uuidv7(),
          now,
          istDate(now),
          row.ref,
          row.amount_paise,
          row.booking_id,
          row.id,
        );
        exhausted = item?.id;
        await this.emitResult('money.refund.failed', row);
        this.logger.error({
          msg: 'refund failed on its last attempt (reconciliation item for finance)',
          alert: 'P2',
          refundId: row.id,
          attemptNo: row.attempt_no,
        });
        return 'FAILED_TERMINAL';
      });
      // Architecture §8.6: RETRIES_EXHAUSTED holds the booking's payable items (money spec §13.1), in its own
      // transaction after the commit (as for release instructions, where items at rank 12 must not follow the rank-14.3
      // lock); the daily `money.reconcile` places any hold missed here.
      if (exhausted !== undefined) await this.reconItems.ensureHold(exhausted);
      return result;
    });
  }

  private async emitResult(
    name: 'money.refund.succeeded' | 'money.refund.failed',
    row: RefundRow,
  ): Promise<void> {
    await this.outbox.emit({
      name,
      aggregateType: REFUND_AGGREGATE,
      aggregateId: row.id,
      payload: {
        refundId: row.id,
        ...(row.booking_id === null ? {} : { bookingId: row.booking_id }),
        ...(row.payer_person_id === null ? {} : { personId: row.payer_person_id }),
        kind: row.kind,
        amountPaise: row.amount_paise,
      },
    });
  }

  private async lock(refundId: string): Promise<void> {
    await this.db.lockSet([{ table: 'pay_refund', keys: [refundId] }]);
  }

  private async lockAndRead(refundId: string): Promise<RefundRow | undefined> {
    await this.lock(refundId);
    const [row] = await this.db.query(refundById, refundId);
    return row;
  }

  /** A conditional transition (money spec §3: REFUND_TRANSITIONS only) with its `pay_state_event`. */
  private async transition(
    row: RefundRow,
    to: RefundStatus,
    cause: string,
    actor: RefundActor,
    change: { submittedAt?: Date; providerRefundId?: string; failureReason?: string } = {},
  ): Promise<boolean> {
    if (!isRefundTransition(row.status, to)) {
      throw new Error(`refund transition ${row.status} → ${to} is not allowed`);
    }
    const [updated] = await this.db.query(
      transitionRefund,
      row.id,
      row.status,
      to,
      this.clock.now(),
      change.submittedAt ?? null,
      change.providerRefundId ?? null,
      change.failureReason ?? null,
    );
    if (updated === undefined) return false;
    await this.stateEvent(row.id, row.status, to, cause, actor);
    this.metrics.emit('money.refund.transition_total', 1, 'Count', { from: row.status, to });
    return true;
  }

  private async stateEvent(
    refundId: string,
    from: RefundStatus | null,
    to: RefundStatus,
    cause: string,
    actor: RefundActor,
  ): Promise<void> {
    await this.db.execute(
      insertPayStateEvent,
      uuidv7(),
      this.clock.now(),
      REFUND_AGGREGATE,
      refundId,
      from,
      to,
      cause.slice(0, 120),
      actor.type,
      actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }

  /** Provider calls never run inside a transaction (money spec §5.4). */
  private outsideTx<T>(call: () => Promise<T>): Promise<T> {
    return this.db.inTransaction() ? this.db.detached(call) : call();
  }

  private observe<T>(op: string, result: ProviderResult<T>): ProviderResult<T> {
    this.metrics.emit('money.provider.call_total', 1, 'Count', { op, outcome: result.outcome });
    this.metrics.emit('money.provider.latency_ms', result.durationMs, 'Milliseconds', { op });
    return result;
  }
}

/** Handler `money.submit-refund` (money spec §7.2) on `money.refund.requested`, after the request committed. */
@Injectable()
export class SubmitRefundHandler {
  constructor(private readonly refunds: Refunds) {}

  @OnEvent('money.refund.requested', { handler: 'money.submit-refund' })
  async onRequested(payload: EventPayload<'money.refund.requested'>): Promise<void> {
    await this.refunds.submit(payload.refundId);
  }
}

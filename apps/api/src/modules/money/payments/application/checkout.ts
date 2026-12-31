// Checkout (money spec §6.1, §6.4 step 1, §6.5; PAY-001, PAY-002, PD-08, PD-31; P5-04): the money half of
// `POST /bookings/{id}/payments` and of the payment-due sweep, behind the `MoneyCheckout` contract. Money may not read
// bookings (OP-3): marketplace checks the booking and passes the amount and the deadline.
//   prepare      in the caller's transaction (after the booking lock): reuse the live attempt or insert one CREATED;
//   ensureOrder  outside any transaction: create the provider order by `order:<attemptId>` (TIMEOUT → fetch by ref
//                first, so one attempt never has two live orders), then CREATED → PENDING;
//   lockAttempt / lockAttempts, expireOpen   in the caller's transaction (rank 10);
//   refreshForBooking   outside any transaction: provider truth for every unsettled attempt (§6.4 step 1);
//   summaryForBookings  the booking body's `payment` block (OP-15).
import type { BookingPayment, PaymentAttemptStatus } from '@goparcel/contracts';
import { SYSTEM_ACTOR_ID } from '@goparcel/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { orderRefOf } from '../domain/capture-check.js';
import {
  attemptsOfBooking,
  type AttemptRow,
  insertAttempt,
  latestAttemptsOfBookings,
  refundsOfBookings,
} from '../infrastructure/attempt.sql.js';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
  type ProviderOrder,
} from '../infrastructure/provider/port.js';
import { AttemptRecords } from './attempts.js';
import { ProviderCalls } from './provider-calls.js';
import { ProviderTruth } from './provider-truth.js';

/** Nest token of the web origin the hosted checkout returns to (PAYMENT_RETURN_BASE_URL). */
export const PAYMENT_RETURN_BASE_URL = Symbol('PAYMENT_RETURN_BASE_URL');

/** Seconds a client waits before retrying after `PAYMENT_UNAVAILABLE` (money spec §16). */
export const PAYMENT_RETRY_AFTER_SECONDS = 30;

const SYSTEM = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID } as const;

export interface PrepareInput {
  readonly bookingId: string;
  /** The sender (not stored on the attempt; the booking says who pays). */
  readonly payerId: string;
  readonly amountPaise: number;
  /** The booking's `payment_due_at`: the attempt's and the provider order's expiry (arch §8.6). */
  readonly expiresAt: Date;
}

export interface PreparedAttempt {
  readonly attemptId: string;
  /** True when this call inserted the attempt (201), false for the open one (200). */
  readonly created: boolean;
}

export interface CheckoutView {
  readonly attemptId: string;
  readonly status: PaymentAttemptStatus;
  readonly amountPaise: number;
  readonly expiresAt: string;
  readonly checkout: { readonly kind: 'REDIRECT'; readonly url: string };
}

/** An attempt as the marketplace sees it (capture handler, payment-due sweep). */
export interface AttemptFacts {
  readonly attemptId: string;
  readonly bookingId: string;
  readonly status: PaymentAttemptStatus;
  readonly amountPaise: number;
  readonly capturedAt: Date | null;
}

const LIVE = new Set<PaymentAttemptStatus>(['CREATED', 'PENDING']);

const factsOf = (row: AttemptRow): AttemptFacts => ({
  attemptId: row.id,
  bookingId: row.booking_id,
  status: row.status,
  amountPaise: row.amount_paise,
  capturedAt: row.captured_at,
});

@Injectable()
export class Checkout {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @Inject(PAYMENT_RETURN_BASE_URL) private readonly returnBaseUrl: string,
    private readonly attempts: AttemptRecords,
    private readonly calls: ProviderCalls,
    private readonly truth: ProviderTruth,
  ) {}

  /**
   * §6.1 step 4, in the caller's transaction (the booking row is already locked): lock the booking's attempts (rank
   * 10); a CREATED or PENDING attempt with the same expiry is returned; any other live attempt (an older deadline)
   * expires; otherwise a new attempt CREATED with `provider_order_ref = order:<id>`.
   */
  async prepare(input: PrepareInput): Promise<PreparedAttempt> {
    if (this.provider.name === 'none') {
      throw new DomainError('PAYMENT_UNAVAILABLE', {
        retryAfterSeconds: PAYMENT_RETRY_AFTER_SECONDS,
      });
    }
    return this.db.tx(async () => {
      const rows = await this.lockRows(input.bookingId);
      for (const row of rows) {
        if (!LIVE.has(row.status)) continue;
        if (row.expires_at.getTime() === input.expiresAt.getTime()) {
          return { attemptId: row.id, created: false };
        }
        await this.attempts.transition(row, 'EXPIRED', 'SUPERSEDED', SYSTEM);
      }
      const id = uuidv7();
      await this.db.execute(
        insertAttempt,
        id,
        this.clock.now(),
        input.bookingId,
        input.amountPaise,
        this.provider.name,
        input.expiresAt,
      );
      await this.attempts.stateEvent(id, null, 'CREATED', 'CREATED', SYSTEM);
      return { attemptId: id, created: true };
    });
  }

  /**
   * §6.1 steps 5–7, outside any transaction: a CREATED attempt gets its provider order (`createOrder`; on TIMEOUT
   * `fetchOrderByRef` before anything else); still unknown → `PAYMENT_UNAVAILABLE` (503) and the attempt stays CREATED,
   * so the next call retries with the same reference. Then CREATED → PENDING with the order id (conditional; a lost
   * race keeps the winner's state). Returns the checkout descriptor.
   */
  async ensureOrder(attemptId: string): Promise<CheckoutView> {
    if (this.db.inTransaction()) return this.db.detached(() => this.ensureOrder(attemptId));
    let row = await this.attempts.row(attemptId);
    if (row === undefined) throw new DomainError('NOT_FOUND');
    let orderId = row.provider_order_id;
    if (row.status === 'CREATED' || orderId === null) {
      if (row.status !== 'CREATED') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
      }
      const order = await this.createOrFetchOrder(row);
      orderId = order.id;
      const created = row;
      row =
        (await this.db.tx(async () => {
          const locked = await this.attempts.lockAndRead(attemptId);
          if (locked?.status === 'CREATED') {
            await this.attempts.transition(locked, 'PENDING', 'ORDER_CREATED', SYSTEM, {
              orderId: order.id,
            });
          }
          return this.attempts.row(attemptId);
        })) ?? created;
    }
    return {
      attemptId: row.id,
      status: row.status,
      amountPaise: row.amount_paise,
      expiresAt: row.expires_at.toISOString(),
      checkout: this.provider.checkoutDescriptor(
        { id: row.provider_order_id ?? orderId, ref: row.provider_order_ref },
        `${this.returnBaseUrl}/bookings/${row.booking_id}/pay/status`,
      ),
    };
  }

  /** The attempt (rank 10, `FOR UPDATE`), in the caller's transaction; null for an unknown id. */
  async lockAttempt(attemptId: string): Promise<AttemptFacts | null> {
    const row = await this.attempts.lockAndRead(attemptId);
    return row === undefined ? null : factsOf(row);
  }

  /** Every attempt of the booking (rank 10, ascending id), in the caller's transaction. */
  async lockAttempts(bookingId: string): Promise<AttemptFacts[]> {
    return (await this.lockRows(bookingId)).map(factsOf);
  }

  /** The booking's attempts, unlocked. */
  async attemptsOf(bookingId: string): Promise<AttemptFacts[]> {
    return (await this.db.query(attemptsOfBooking, bookingId)).map(factsOf);
  }

  /**
   * §6.4 step 1, outside any transaction: provider truth (§6.2) for each attempt of the booking that is not SUCCEEDED.
   * `reachable` is false when any fetch answered TIMEOUT (the sweep then defers, PD-31).
   */
  async refreshForBooking(bookingId: string): Promise<{ reachable: boolean }> {
    if (this.db.inTransaction()) return this.db.detached(() => this.refreshForBooking(bookingId));
    const rows = await this.db.query(attemptsOfBooking, bookingId);
    let reachable = true;
    for (const row of rows) {
      if (row.status === 'SUCCEEDED') continue;
      const outcome = await this.truth.applyAttemptStatus(row.id);
      if (outcome.kind === 'PROVIDER_UNAVAILABLE') reachable = false;
    }
    return { reachable };
  }

  /** §6.4 step 3, in the caller's transaction: the booking's CREATED/PENDING attempts → EXPIRED. */
  async expireOpen(bookingId: string): Promise<void> {
    for (const row of await this.lockRows(bookingId)) {
      if (LIVE.has(row.status)) {
        await this.attempts.transition(row, 'EXPIRED', 'BOOKING_PAYMENT_EXPIRED', SYSTEM);
      }
    }
  }

  /** The `payment` block of each booking (OP-15): the latest attempt and the refunds. Every id has an entry. */
  async summaryForBookings(bookingIds: readonly string[]): Promise<Map<string, BookingPayment>> {
    const summary = new Map<string, BookingPayment>();
    for (const id of bookingIds) summary.set(id, { latestAttempt: null, refunds: [] });
    if (bookingIds.length === 0) return summary;
    const ids = [...bookingIds];
    const [latest, refunds] = await Promise.all([
      this.db.query(latestAttemptsOfBookings, ids),
      this.db.query(refundsOfBookings, ids),
    ]);
    for (const a of latest) {
      const entry = summary.get(a.booking_id);
      if (entry !== undefined) {
        summary.set(a.booking_id, {
          ...entry,
          latestAttempt: { status: a.status, expiresAt: a.expires_at.toISOString() },
        });
      }
    }
    for (const r of refunds) {
      summary.get(r.booking_id)?.refunds.push({
        kind: r.kind,
        amountPaise: r.amount_paise,
        status: r.status,
      });
    }
    return summary;
  }

  private async lockRows(bookingId: string): Promise<AttemptRow[]> {
    const ids = (await this.db.query(attemptsOfBooking, bookingId)).map((r) => r.id);
    if (ids.length > 0) await this.db.lockSet([{ table: 'pay_payment_attempt', keys: ids }]);
    return this.db.query(attemptsOfBooking, bookingId);
  }

  /** `createOrder`, logged; TIMEOUT → `fetchOrderByRef` (vendor criterion 4); still unknown → 503. */
  private async createOrFetchOrder(row: AttemptRow): Promise<ProviderOrder> {
    const ref = orderRefOf(row.id);
    const created = await this.provider.createOrder(ref, row.amount_paise, row.expires_at);
    await this.calls.record(
      {
        kind: 'ORDER',
        target: { type: 'PAYMENT_ATTEMPT', id: row.id },
        ref,
        providerRef: created.data?.id ?? null,
      },
      created,
    );
    if (created.outcome === 'OK' && created.data !== undefined) return created.data;
    if (created.outcome === 'TIMEOUT') {
      const fetched = await this.provider.fetchOrderByRef(ref);
      if (fetched.outcome === 'OK' && fetched.data !== undefined) return fetched.data;
    }
    throw new DomainError('PAYMENT_UNAVAILABLE', {
      retryAfterSeconds: PAYMENT_RETRY_AFTER_SECONDS,
    });
  }
}

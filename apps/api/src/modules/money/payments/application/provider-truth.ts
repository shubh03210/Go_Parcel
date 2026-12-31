// Provider truth (money spec §5.4; architecture §8.6): a webhook or a poll only names an object. Each `apply…Status`
// fetches the object by its GoParcel reference, outside any transaction, and applies the provider's current status
// with a conditional transition. A fetch answering TIMEOUT changes nothing (the next poll or sweep retries).
//
// P5-03 built the fetch-by-reference half and the dispatcher; the conditional transitions belong to the tasks that
// build each state machine: attempts §6.2 (P5-04, `AttemptRecords.apply`), refunds §7.3 (P5-05,
// `Refunds.applyMovement`), release instructions §9 (P5-06a, `ReleaseInstructions.applyMovement`; a reference of any
// attempt names its instruction, §9.1), dues links §10.4–§10.5 (P5-07, `DuesLinkPayments.applyProviderLink`).
import { Inject, Injectable } from '@nestjs/common';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { type CaptureVerdict, checkCapture } from '../domain/capture-check.js';
import { type AttemptApplyResult, AttemptRecords } from './attempts.js';
import { DuesLinkPayments, type LinkApplyResult } from '../../dues/application/link-payments.js';
import { Refunds, type RefundStepResult } from './refunds.js';
import { ReleaseInstructions, type ReleaseStepResult } from './release-instructions.js';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
  type ProviderResult,
} from '../infrastructure/provider/port.js';
import {
  attemptRef,
  linkRef,
  refundRef,
  releaseInstructionRef,
} from '../infrastructure/provider-event.sql.js';

export type ApplyOutcome =
  /** No GoParcel object has this reference: left to reconciliation (`ORPHAN_CAPTURE`, money spec §13). */
  | { readonly kind: 'UNKNOWN_REF' }
  /** `payout:` references wait for P8. */
  | { readonly kind: 'IGNORED' }
  /** The fetch answered TIMEOUT: nothing changes. */
  | { readonly kind: 'PROVIDER_UNAVAILABLE' }
  /** The provider has no object with this reference (yet). */
  | { readonly kind: 'NOT_AT_PROVIDER' }
  /** The provider's status was read; applying it arrives with the task named in the header. */
  | { readonly kind: 'FETCHED'; readonly verdict?: CaptureVerdict }
  /** Money spec §6.2: the attempt's verdict and what applying it did. */
  | {
      readonly kind: 'APPLIED';
      readonly verdict: CaptureVerdict;
      readonly result: AttemptApplyResult;
    }
  /** Money spec §7.3, §7.4: the refund's provider status and what applying it did. */
  | { readonly kind: 'REFUND_APPLIED'; readonly result: RefundStepResult }
  /** Money spec §9: the release instruction's transfer status and what applying it did. */
  | { readonly kind: 'RELEASE_APPLIED'; readonly result: ReleaseStepResult }
  /** Money spec §10.4, §10.5: the dues link's provider status and what applying it did. */
  | { readonly kind: 'LINK_APPLIED'; readonly result: LinkApplyResult };

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ORDER_REF = new RegExp(`^order:(${UUID})$`, 'i');
const REFUND_REF = new RegExp(`^refund:(${UUID}):\\d{1,4}$`, 'i');
const LINK_REF = new RegExp(`^link:(${UUID})$`, 'i');

@Injectable()
export class ProviderTruth {
  constructor(
    private readonly db: Db,
    private readonly metrics: Metrics,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly attempts: AttemptRecords,
    private readonly refunds: Refunds,
    private readonly releases: ReleaseInstructions,
    private readonly links: DuesLinkPayments,
  ) {}

  /** The dispatcher of `money.apply-provider-event` (money spec §5.5 step 4): by reference prefix. */
  async applyRef(ref: string): Promise<ApplyOutcome> {
    if (ref.startsWith('payout:')) return { kind: 'IGNORED' };
    const order = ORDER_REF.exec(ref)?.[1];
    if (order !== undefined) return this.applyAttemptStatus(order.toLowerCase());
    const refund = REFUND_REF.exec(ref)?.[1];
    if (refund !== undefined)
      return this.applyRefundStatus(refund.toLowerCase(), ref.toLowerCase());
    const link = LINK_REF.exec(ref)?.[1];
    if (link !== undefined) return this.applyLinkStatus(link.toLowerCase());
    if (ref.startsWith('release:')) {
      const named = await this.releases.byRef(ref);
      return named === undefined
        ? { kind: 'UNKNOWN_REF' }
        : this.applyReleaseStatus(named.id, named.ref);
    }
    return { kind: 'UNKNOWN_REF' };
  }

  /**
   * Money spec §6.2: fetch the order by `order:<attemptId>` (outside any transaction), run the amount/order check and
   * apply the verdict (`AttemptRecords.apply`). Called by the webhook handler, `money.poll-pending` and the
   * payment-due sweep (`MoneyCheckout.refreshForBooking`).
   */
  async applyAttemptStatus(attemptId: string): Promise<ApplyOutcome> {
    const [row] = await this.db.query(attemptRef, attemptId);
    if (row === undefined) return { kind: 'UNKNOWN_REF' };
    const fetched = this.observe(
      'fetchOrderByRef',
      await this.outsideTx(() => this.provider.fetchOrderByRef(row.ref)),
    );
    if (fetched.outcome === 'TIMEOUT' || fetched.outcome === 'FAILED')
      return { kind: 'PROVIDER_UNAVAILABLE' };
    if (fetched.outcome === 'NOT_FOUND' || fetched.data === undefined)
      return { kind: 'NOT_AT_PROVIDER' };
    const verdict = checkCapture({ attemptId, amountPaise: row.amount_paise }, fetched.data);
    // The transition commits on its own (never inside the caller's transaction: the fetch above ran outside it).
    const orderId = fetched.data.id;
    const result = await this.outsideTx(() => this.attempts.apply(attemptId, verdict, orderId));
    return { kind: 'APPLIED', verdict, result };
  }

  /**
   * Money spec §7.3, §7.4: fetch the refund by the reference a webhook named (an earlier attempt's reference may
   * still report success, T-RFD-03), else by its current reference `refund:<id>:<n>`, and apply the status.
   */
  async applyRefundStatus(refundId: string, namedRef?: string): Promise<ApplyOutcome> {
    const [row] = await this.db.query(refundRef, refundId);
    if (row === undefined) return { kind: 'UNKNOWN_REF' };
    const ref = namedRef ?? row.ref;
    const fetched = this.observe(
      'fetchRefundByRef',
      await this.outsideTx(() => this.provider.fetchRefundByRef(ref)),
    );
    if (fetched.outcome !== 'OK' || fetched.data === undefined) return this.fetchedOutcome(fetched);
    const movement = fetched.data;
    const result = await this.outsideTx(() => this.refunds.applyMovement(refundId, ref, movement));
    return { kind: 'REFUND_APPLIED', result };
  }

  /**
   * Money spec §9, §9.1: fetch the transfer by the reference a webhook named (an earlier attempt's reference may still
   * report success), else by the instruction's current reference, and apply the status.
   */
  async applyReleaseStatus(instructionId: string, namedRef?: string): Promise<ApplyOutcome> {
    const [row] = await this.db.query(releaseInstructionRef, instructionId);
    if (row === undefined) return { kind: 'UNKNOWN_REF' };
    const ref = namedRef ?? row.ref;
    const fetched = this.observe(
      'fetchTransferByRef',
      await this.outsideTx(() => this.provider.fetchTransferByRef(ref)),
    );
    if (fetched.outcome !== 'OK' || fetched.data === undefined) return this.fetchedOutcome(fetched);
    const movement = fetched.data;
    const result = await this.outsideTx(() =>
      this.releases.applyMovement(instructionId, ref, movement),
    );
    return { kind: 'RELEASE_APPLIED', result };
  }

  /** Money spec §10.4: fetch the link by `link:<linkId>` and apply its status and any captured payment (§10.5). */
  async applyLinkStatus(linkId: string): Promise<ApplyOutcome> {
    const [row] = await this.db.query(linkRef, linkId);
    if (row === undefined) return { kind: 'UNKNOWN_REF' };
    const fetched = this.observe(
      'fetchPaymentLink',
      await this.outsideTx(() => this.provider.fetchPaymentLink(row.ref)),
    );
    if (fetched.outcome !== 'OK' || fetched.data === undefined) return this.fetchedOutcome(fetched);
    const link = fetched.data;
    const result = await this.outsideTx(() => this.links.applyProviderLink(linkId, link));
    return { kind: 'LINK_APPLIED', result };
  }

  private fetchedOutcome(fetched: ProviderResult<unknown>): ApplyOutcome {
    if (fetched.outcome === 'TIMEOUT' || fetched.outcome === 'FAILED')
      return { kind: 'PROVIDER_UNAVAILABLE' };
    if (fetched.outcome === 'NOT_FOUND') return { kind: 'NOT_AT_PROVIDER' };
    return { kind: 'FETCHED' };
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

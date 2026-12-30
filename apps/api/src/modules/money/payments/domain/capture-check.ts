// Amount and order check (architecture §8.6 "Provider is the source of truth"; money spec §6.2): before an attempt
// may become SUCCEEDED, the provider's captured amount and order reference must equal the attempt's. Pure; the
// transition, the AMOUNT_MISMATCH reconciliation item and E24 that act on the verdict are §6.2 (P5-04).
import type { ProviderOrder, ProviderPayment } from '../infrastructure/provider/port.js';

/** The attempt's own reference (money spec §5.1). */
export const orderRefOf = (attemptId: string): string => `order:${attemptId}`;

export type CaptureVerdict =
  /** A captured payment of the right amount on the attempt's own order. */
  | { readonly kind: 'CAPTURED'; readonly payment: ProviderPayment & { capturedAt: Date } }
  /** A captured payment whose amount or order differs: never confirms anything (AMOUNT_MISMATCH, E24). */
  | {
      readonly kind: 'MISMATCH';
      readonly payment: ProviderPayment;
      readonly reason: 'AMOUNT' | 'ORDER';
    }
  /** Every payment failed (or none failed and the order expired). */
  | { readonly kind: 'FAILED'; readonly failureCode: string | null }
  | { readonly kind: 'EXPIRED' }
  /** Nothing decided yet. */
  | { readonly kind: 'PENDING' };

/**
 * The provider's verdict on an attempt (`attemptId`, `amountPaise`) from its order as fetched by reference. A capture
 * wins over everything else (late success, FAILED → SUCCEEDED and EXPIRED → SUCCEEDED, money spec §6.2); among
 * captures, a matching one wins over a mismatching one.
 */
export function checkCapture(
  attempt: { readonly attemptId: string; readonly amountPaise: number },
  order: ProviderOrder,
): CaptureVerdict {
  const ref = orderRefOf(attempt.attemptId);
  const captured = order.payments.filter((p) => p.status === 'CAPTURED');
  for (const payment of captured) {
    const capturedAt = payment.capturedAt;
    if (
      order.ref === ref &&
      payment.ref === ref &&
      payment.amountPaise === attempt.amountPaise &&
      capturedAt !== null
    ) {
      return { kind: 'CAPTURED', payment: { ...payment, capturedAt } };
    }
  }
  const first = captured[0];
  if (first !== undefined) {
    const orderMatches = order.ref === ref && first.ref === ref;
    return { kind: 'MISMATCH', payment: first, reason: orderMatches ? 'AMOUNT' : 'ORDER' };
  }
  if (order.status === 'EXPIRED') return { kind: 'EXPIRED' };
  const failed = order.payments.filter((p) => p.status === 'FAILED');
  if (failed.length > 0 && failed.length === order.payments.length) {
    return { kind: 'FAILED', failureCode: failed[failed.length - 1]?.failureCode ?? null };
  }
  return { kind: 'PENDING' };
}

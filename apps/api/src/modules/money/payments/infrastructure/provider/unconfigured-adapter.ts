// No payment provider configured (PAYMENT_ADAPTER empty outside local and ci, before the vendor adapter exists; money
// OP-1, P5-03 decision for review). Every call answers TIMEOUT, so callers treat the outcome as unknown and nothing
// moves (checkout answers PAYMENT_UNAVAILABLE); every webhook is invalid and the webhook route answers 404.
import type { PaymentProvider, ProviderResult } from './port.js';

const unavailable = <T>(): Promise<ProviderResult<T>> =>
  Promise.resolve({
    outcome: 'TIMEOUT',
    failureCode: 'NOT_CONFIGURED',
    httpStatus: null,
    durationMs: 0,
  });

export class UnconfiguredPaymentProvider implements PaymentProvider {
  readonly name = 'none' as const;
  readonly createOrder: PaymentProvider['createOrder'] = unavailable;
  readonly fetchOrderByRef: PaymentProvider['fetchOrderByRef'] = unavailable;
  readonly fetchPayment: PaymentProvider['fetchPayment'] = unavailable;
  readonly refund: PaymentProvider['refund'] = unavailable;
  readonly fetchRefundByRef: PaymentProvider['fetchRefundByRef'] = unavailable;
  readonly transferHeld: PaymentProvider['transferHeld'] = unavailable;
  readonly fetchTransferByRef: PaymentProvider['fetchTransferByRef'] = unavailable;
  readonly payout: PaymentProvider['payout'] = unavailable;
  readonly fetchPayoutByRef: PaymentProvider['fetchPayoutByRef'] = unavailable;
  readonly createPaymentLink: PaymentProvider['createPaymentLink'] = unavailable;
  readonly cancelPaymentLink: PaymentProvider['cancelPaymentLink'] = unavailable;
  readonly fetchPaymentLink: PaymentProvider['fetchPaymentLink'] = unavailable;
  readonly validateBeneficiary: PaymentProvider['validateBeneficiary'] = unavailable;
  readonly registerPayee: PaymentProvider['registerPayee'] = unavailable;
  readonly capabilities: PaymentProvider['capabilities'] = unavailable;
  readonly fetchSettlementReport: PaymentProvider['fetchSettlementReport'] = unavailable;
  readonly fetchPayoutReport: PaymentProvider['fetchPayoutReport'] = unavailable;

  expectedFeePaise(): number {
    return 0;
  }

  verifyWebhook(): { valid: false } {
    return { valid: false };
  }

  checkoutDescriptor(): never {
    throw new Error('no payment provider is configured (PAYMENT_ADAPTER is empty)');
  }
}

// Payment port `PaymentProvider` (money spec §5.1; architecture §8.5.2, §8.6). Every money operation of the vendor
// goes through it, so changing vendor replaces only one adapter (money OP-1). Adapters are thin native-`fetch`
// clients; vendor field names, webhook parsing, report parsing and the checkout redirect stay inside the adapter.
//
// Every call answers a `ProviderResult` and never throws for a provider problem (money spec §5.1 "Result shape"):
// - network error, timeout (`PAYMENT_PROVIDER_TIMEOUT_MS`), 5xx or 429 → `TIMEOUT`: the outcome is unknown and the
//   caller resolves it by fetching by reference (vendor criterion 4);
// - a provider answer that nothing moved → `FAILED`;
// - a fetch with no such reference → `NOT_FOUND`.
// References are GoParcel's: `order:<attemptId>`, `refund:<refundId>:<n>`, `release:<bookingId>:<kind>[:<n>]`,
// `payout:<id>:<funding>`, `link:<linkId>`, `payee:<beneficiaryId>` (money spec §5.1). No phone, name or email of a
// user is sent (money spec §19).
import type { PaymentAdapter } from '@goparcel/contracts';

/** Nest token of the process's `PaymentProvider`. */
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export type ProviderOutcome = 'OK' | 'FAILED' | 'TIMEOUT' | 'NOT_FOUND';

export interface ProviderResult<T> {
  readonly outcome: ProviderOutcome;
  /** Present when `outcome` is OK. */
  readonly data?: T;
  /** The provider's (or the adapter's) code for a FAILED or TIMEOUT outcome; never personal data. */
  readonly failureCode?: string;
  /** The HTTP status the provider answered; null when no answer came (network error, timeout). */
  readonly httpStatus: number | null;
  readonly durationMs: number;
}

/** A payment at the provider, of an order or a payment link. */
export interface ProviderPayment {
  readonly id: string;
  readonly status: 'PENDING' | 'CAPTURED' | 'FAILED';
  readonly amountPaise: number;
  /** The provider's capture time (PD-31 compares it with `payment_due_at`). */
  readonly capturedAt: Date | null;
  /** The GoParcel reference of the order or link the payment belongs to; null for a payment with none (orphan). */
  readonly ref: string | null;
  readonly failureCode: string | null;
}

export interface ProviderOrder {
  readonly id: string;
  readonly ref: string;
  readonly amountPaise: number;
  readonly status: 'CREATED' | 'PAID' | 'EXPIRED';
  readonly expiresAt: Date;
  readonly payments: readonly ProviderPayment[];
}

/** A refund, transfer from held funds, or payout: one money movement with a GoParcel reference. */
export interface ProviderMovement {
  readonly id: string;
  readonly ref: string;
  readonly amountPaise: number;
  readonly status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  readonly failureCode: string | null;
}

export interface ProviderPaymentLink {
  readonly id: string;
  readonly ref: string;
  readonly amountPaise: number;
  readonly status: 'OPEN' | 'PAID' | 'CANCELLED' | 'EXPIRED';
  readonly expiresAt: Date;
  /** Where the payer opens the link. */
  readonly url: string;
  /** Payments made on the link (a cancelled or expired link may still be paid: overpayment, money spec §10.5). */
  readonly payments: readonly ProviderPayment[];
}

/** Payout account details sent for validation (money spec §12; never logged). */
export type BeneficiaryDetails =
  | { readonly kind: 'UPI'; readonly vpa: string }
  | { readonly kind: 'BANK'; readonly accountNumber: string; readonly ifsc: string };

export type BeneficiaryInvalidReason = 'ACCOUNT_INVALID' | 'ACCOUNT_CLOSED' | 'UNSUPPORTED';

export type BeneficiaryValidation =
  | { readonly valid: true; readonly nameAtBank: string }
  | { readonly valid: false; readonly reason: BeneficiaryInvalidReason };

/** Where a transfer from held funds goes (architecture §8.5.2 M-rows): the platform account or a payee. */
export type TransferDestination =
  { readonly kind: 'PLATFORM' } | { readonly kind: 'PAYEE'; readonly payeeRef: string };

export interface PayeeRegistration {
  readonly payeeRef: string;
}

export interface PaymentCapabilities {
  /** The vendor needs a payee registered before payouts (money OP-25); the fake toggles it. */
  readonly payeeRegistrationRequired: boolean;
}

export interface SettlementRow {
  readonly kind: 'CAPTURE' | 'REFUND' | 'TRANSFER' | 'LINK_PAYMENT';
  readonly ref: string | null;
  readonly providerId: string;
  readonly amountPaise: number;
  readonly feePaise: number;
  readonly settledOn: string;
}

export interface PayoutReportRow {
  readonly ref: string;
  readonly providerId: string;
  readonly amountPaise: number;
  readonly status: 'SUCCEEDED' | 'FAILED';
  readonly settledOn: string;
}

export type WebhookVerification =
  | { readonly valid: false }
  | {
      readonly valid: true;
      readonly eventId: string;
      readonly eventType: string;
      /** The GoParcel references the event names (no personal data; schema `pay_provider_event.refs`). */
      readonly refs: readonly string[];
    };

export interface CheckoutDescriptor {
  readonly kind: 'REDIRECT';
  readonly url: string;
}

export interface PaymentProvider {
  /** The adapter name: `pay_provider_event.provider` and the `{provider}` of the webhook path; `none` = unconfigured. */
  readonly name: PaymentAdapter | 'none';

  createOrder(
    ref: string,
    amountPaise: number,
    expiresAt: Date,
  ): Promise<ProviderResult<ProviderOrder>>;
  fetchOrderByRef(ref: string): Promise<ProviderResult<ProviderOrder>>;
  fetchPayment(id: string): Promise<ProviderResult<ProviderPayment>>;

  refund(
    ref: string,
    paymentId: string,
    amountPaise: number,
  ): Promise<ProviderResult<ProviderMovement>>;
  fetchRefundByRef(ref: string): Promise<ProviderResult<ProviderMovement>>;

  transferHeld(
    ref: string,
    destination: TransferDestination,
    amountPaise: number,
  ): Promise<ProviderResult<ProviderMovement>>;
  fetchTransferByRef(ref: string): Promise<ProviderResult<ProviderMovement>>;

  payout(
    ref: string,
    payeeRef: string,
    amountPaise: number,
  ): Promise<ProviderResult<ProviderMovement>>;
  fetchPayoutByRef(ref: string): Promise<ProviderResult<ProviderMovement>>;

  createPaymentLink(
    ref: string,
    amountPaise: number,
    expiresAt: Date,
  ): Promise<ProviderResult<ProviderPaymentLink>>;
  cancelPaymentLink(ref: string): Promise<ProviderResult<ProviderPaymentLink>>;
  fetchPaymentLink(ref: string): Promise<ProviderResult<ProviderPaymentLink>>;

  validateBeneficiary(details: BeneficiaryDetails): Promise<ProviderResult<BeneficiaryValidation>>;
  /** `person` carries only the GoParcel id (no personal data, money spec §19); ref `payee:<beneficiaryId>`. */
  registerPayee(
    person: { readonly personId: string },
    beneficiary: { readonly beneficiaryId: string; readonly details: BeneficiaryDetails },
  ): Promise<ProviderResult<PayeeRegistration>>;
  /** `capabilities.payeeRegistrationRequired` (money spec §5.1), read from the provider (the fake toggles it). */
  capabilities(): Promise<ProviderResult<PaymentCapabilities>>;

  /** `date` is an IST calendar day, `YYYY-MM-DD`. */
  fetchSettlementReport(date: string): Promise<ProviderResult<readonly SettlementRow[]>>;
  fetchPayoutReport(date: string): Promise<ProviderResult<readonly PayoutReportRow[]>>;
  /**
   * Pure (money spec §13, OP-24): the fee the adapter's fee schedule expects for a settlement row. Reconciliation opens
   * a `FEE_VARIANCE` item when the reported fee differs.
   */
  expectedFeePaise(row: SettlementRow): number;

  /** Pure: checks the signature over the exact raw body and names the event. Never throws. */
  verifyWebhook(
    raw: Buffer,
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ): WebhookVerification;

  /** Pure (money OP-1, OP-16): how the browser reaches the provider's hosted checkout. No third-party script. */
  checkoutDescriptor(
    order: { readonly id: string; readonly ref: string },
    returnUrl: string,
  ): CheckoutDescriptor;
}

// The `fake` payment adapter (money spec §5.3; OP-1, OP-17): talks to the payment fake of apps/fake-providers, which
// behaves like a vendor meeting every architecture §8.5.2 hard criterion. local and ci only (the env check refuses
// `fake` elsewhere). Its wire format (snake_case JSON, lower-case statuses, Basic auth, `X-Fake-Signature`) is the
// fake vendor's and stays in this file, as a real vendor's would stay in its adapter.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { PAYMENT_PROVIDER_TIMEOUT_MS } from '@goparcel/contracts';
import { z } from 'zod';
import { httpCall } from './http-call.js';
import type {
  BeneficiaryDetails,
  BeneficiaryValidation,
  CheckoutDescriptor,
  PayeeRegistration,
  PaymentCapabilities,
  PaymentProvider,
  PayoutReportRow,
  ProviderMovement,
  ProviderOrder,
  ProviderPayment,
  ProviderPaymentLink,
  ProviderResult,
  SettlementRow,
  TransferDestination,
  WebhookVerification,
} from './port.js';

export const FAKE_SIGNATURE_HEADER = 'x-fake-signature';
/** The fake vendor's fee schedule (apps/fake-providers `FEE_BP`): 2 % of captures and link payments, rounded down. */
export const FAKE_FEE_BP = 200;

/** GoParcel references a webhook may name (money spec §5.1); anything else is dropped from `refs`. */
export const GOPARCEL_REF =
  /^(order|refund|release|payout|link|payee):[A-Za-z0-9_-]+(:[A-Za-z0-9_-]+){0,2}$/;

export interface FakePaymentAdapterConfig {
  /** PAYMENT_BASE_URL, e.g. http://127.0.0.1:4010/payments. */
  readonly baseUrl: string;
  readonly apiKeyId: string;
  readonly apiKeySecret: string;
  /** PAYMENT_WEBHOOK_SECRET (API process); without it every webhook is invalid. */
  readonly webhookSecret?: string;
  /** Tests only. */
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

const iso = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const amount = z.int().positive();

const paymentWire = z.object({
  id: z.string().min(1),
  ref: z.string().nullable(),
  amount,
  status: z.enum(['pending', 'captured', 'failed']),
  captured_at: iso.nullable(),
  error_code: z.string().nullable(),
});
const orderWire = z.object({
  id: z.string().min(1),
  ref: z.string(),
  amount,
  status: z.enum(['created', 'paid', 'expired']),
  expires_at: iso,
  payments: z.array(paymentWire),
});
const movementWire = z.object({
  id: z.string().min(1),
  ref: z.string(),
  amount,
  status: z.enum(['pending', 'processed', 'failed']),
  error_code: z.string().nullable(),
});
const linkWire = z.object({
  id: z.string().min(1),
  ref: z.string(),
  amount,
  status: z.enum(['open', 'paid', 'cancelled', 'expired']),
  expires_at: iso,
  short_url: z.string(),
  payments: z.array(paymentWire),
});
const validationWire = z.union([
  z.object({ valid: z.literal(true), name_at_bank: z.string() }),
  z.object({
    valid: z.literal(false),
    reason: z.enum(['ACCOUNT_INVALID', 'ACCOUNT_CLOSED', 'UNSUPPORTED']),
  }),
]);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const settlementWire = z.object({
  rows: z.array(
    z.object({
      type: z.enum(['capture', 'refund', 'transfer', 'link_payment']),
      ref: z.string().nullable(),
      id: z.string(),
      amount,
      fee: z.int().nonnegative(),
      date: day,
    }),
  ),
});
const payoutReportWire = z.object({
  rows: z.array(
    z.object({
      ref: z.string(),
      id: z.string(),
      amount,
      status: z.enum(['processed', 'failed']),
      date: day,
    }),
  ),
});
const webhookWire = z.object({
  id: z.string().min(1).max(200),
  type: z.string().min(1).max(100),
  payload: z.object({ ref: z.string().max(200).nullable().optional() }).loose(),
});

const PAYMENT_STATUS = { pending: 'PENDING', captured: 'CAPTURED', failed: 'FAILED' } as const;
const MOVEMENT_STATUS = { pending: 'PENDING', processed: 'SUCCEEDED', failed: 'FAILED' } as const;

const toPayment = (p: z.infer<typeof paymentWire>): ProviderPayment => ({
  id: p.id,
  status: PAYMENT_STATUS[p.status],
  amountPaise: p.amount,
  capturedAt: p.captured_at,
  ref: p.ref,
  failureCode: p.error_code,
});
const toOrder = (o: z.infer<typeof orderWire>): ProviderOrder => ({
  id: o.id,
  ref: o.ref,
  amountPaise: o.amount,
  status: o.status === 'created' ? 'CREATED' : o.status === 'paid' ? 'PAID' : 'EXPIRED',
  expiresAt: o.expires_at,
  payments: o.payments.map(toPayment),
});
const toMovement = (m: z.infer<typeof movementWire>): ProviderMovement => ({
  id: m.id,
  ref: m.ref,
  amountPaise: m.amount,
  status: MOVEMENT_STATUS[m.status],
  failureCode: m.error_code,
});
/** `short_url` may be a path on the fake; it is resolved against the adapter's base URL (P5-07). */
const toLink = (l: z.infer<typeof linkWire>, base: string): ProviderPaymentLink => ({
  id: l.id,
  ref: l.ref,
  amountPaise: l.amount,
  status: ({ open: 'OPEN', paid: 'PAID', cancelled: 'CANCELLED', expired: 'EXPIRED' } as const)[
    l.status
  ],
  expiresAt: l.expires_at,
  url: new URL(l.short_url, `${base}/`).toString(),
  payments: l.payments.map(toPayment),
});

const failureCodeOf = (body: unknown): string | undefined => {
  const code = (body as { error?: { code?: unknown } } | null | undefined)?.error?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined;
};

export class FakePaymentAdapter implements PaymentProvider {
  readonly name = 'fake' as const;
  private readonly base: string;
  private readonly auth: string;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly config: FakePaymentAdapterConfig) {
    this.base = config.baseUrl.replace(/\/+$/, '');
    this.auth = `Basic ${Buffer.from(`${config.apiKeyId}:${config.apiKeySecret}`).toString('base64')}`;
    this.fetch = config.fetch ?? globalThis.fetch;
    this.timeoutMs = config.timeoutMs ?? PAYMENT_PROVIDER_TIMEOUT_MS;
  }

  createOrder(
    ref: string,
    amountPaise: number,
    expiresAt: Date,
  ): Promise<ProviderResult<ProviderOrder>> {
    return this.call(
      'POST',
      '/orders',
      { ref, amount: amountPaise, expires_at: expiresAt.toISOString() },
      (b) => toOrder(orderWire.parse(b)),
    );
  }

  fetchOrderByRef(ref: string): Promise<ProviderResult<ProviderOrder>> {
    return this.call('GET', `/orders?ref=${encodeURIComponent(ref)}`, undefined, (b) =>
      toOrder(orderWire.parse(b)),
    );
  }

  fetchPayment(id: string): Promise<ProviderResult<ProviderPayment>> {
    return this.call('GET', `/payments/${encodeURIComponent(id)}`, undefined, (b) =>
      toPayment(paymentWire.parse(b)),
    );
  }

  refund(
    ref: string,
    paymentId: string,
    amountPaise: number,
  ): Promise<ProviderResult<ProviderMovement>> {
    return this.movement('POST', '/refunds', { ref, payment_id: paymentId, amount: amountPaise });
  }

  fetchRefundByRef(ref: string): Promise<ProviderResult<ProviderMovement>> {
    return this.movement('GET', `/refunds?ref=${encodeURIComponent(ref)}`);
  }

  transferHeld(
    ref: string,
    destination: TransferDestination,
    amountPaise: number,
  ): Promise<ProviderResult<ProviderMovement>> {
    return this.movement('POST', '/transfers', {
      ref,
      amount: amountPaise,
      destination: destination.kind === 'PLATFORM' ? 'platform' : destination.payeeRef,
    });
  }

  fetchTransferByRef(ref: string): Promise<ProviderResult<ProviderMovement>> {
    return this.movement('GET', `/transfers?ref=${encodeURIComponent(ref)}`);
  }

  payout(
    ref: string,
    payeeRef: string,
    amountPaise: number,
  ): Promise<ProviderResult<ProviderMovement>> {
    return this.movement('POST', '/payouts', { ref, payee_id: payeeRef, amount: amountPaise });
  }

  fetchPayoutByRef(ref: string): Promise<ProviderResult<ProviderMovement>> {
    return this.movement('GET', `/payouts?ref=${encodeURIComponent(ref)}`);
  }

  createPaymentLink(
    ref: string,
    amountPaise: number,
    expiresAt: Date,
  ): Promise<ProviderResult<ProviderPaymentLink>> {
    return this.call(
      'POST',
      '/links',
      { ref, amount: amountPaise, expires_at: expiresAt.toISOString() },
      (b) => toLink(linkWire.parse(b), this.base),
    );
  }

  cancelPaymentLink(ref: string): Promise<ProviderResult<ProviderPaymentLink>> {
    return this.call('POST', `/links/${encodeURIComponent(ref)}/cancel`, {}, (b) =>
      toLink(linkWire.parse(b), this.base),
    );
  }

  fetchPaymentLink(ref: string): Promise<ProviderResult<ProviderPaymentLink>> {
    return this.call('GET', `/links?ref=${encodeURIComponent(ref)}`, undefined, (b) =>
      toLink(linkWire.parse(b), this.base),
    );
  }

  validateBeneficiary(details: BeneficiaryDetails): Promise<ProviderResult<BeneficiaryValidation>> {
    const body =
      details.kind === 'UPI'
        ? { type: 'vpa', vpa: details.vpa }
        : { type: 'bank_account', account_number: details.accountNumber, ifsc: details.ifsc };
    return this.call('POST', '/beneficiaries/validate', body, (b) => {
      const v = validationWire.parse(b);
      return v.valid
        ? { valid: true, nameAtBank: v.name_at_bank }
        : { valid: false, reason: v.reason };
    });
  }

  registerPayee(
    person: { readonly personId: string },
    beneficiary: { readonly beneficiaryId: string; readonly details: BeneficiaryDetails },
  ): Promise<ProviderResult<PayeeRegistration>> {
    const account =
      beneficiary.details.kind === 'UPI'
        ? { type: 'vpa', vpa: beneficiary.details.vpa }
        : {
            type: 'bank_account',
            account_number: beneficiary.details.accountNumber,
            ifsc: beneficiary.details.ifsc,
          };
    return this.call(
      'POST',
      '/payees',
      { ref: `payee:${beneficiary.beneficiaryId}`, contact_ref: person.personId, account },
      (b) => ({ payeeRef: z.object({ id: z.string().min(1) }).parse(b).id }),
    );
  }

  capabilities(): Promise<ProviderResult<PaymentCapabilities>> {
    return this.call('GET', '/capabilities', undefined, (b) => ({
      payeeRegistrationRequired: z.object({ payee_registration_required: z.boolean() }).parse(b)
        .payee_registration_required,
    }));
  }

  fetchSettlementReport(date: string): Promise<ProviderResult<readonly SettlementRow[]>> {
    return this.call(
      'GET',
      `/reports/settlement?date=${encodeURIComponent(date)}`,
      undefined,
      (b) =>
        settlementWire.parse(b).rows.map((r) => ({
          kind: (
            {
              capture: 'CAPTURE',
              refund: 'REFUND',
              transfer: 'TRANSFER',
              link_payment: 'LINK_PAYMENT',
            } as const
          )[r.type],
          ref: r.ref,
          providerId: r.id,
          amountPaise: r.amount,
          feePaise: r.fee,
          settledOn: r.date,
        })),
    );
  }

  fetchPayoutReport(date: string): Promise<ProviderResult<readonly PayoutReportRow[]>> {
    return this.call('GET', `/reports/payouts?date=${encodeURIComponent(date)}`, undefined, (b) =>
      payoutReportWire.parse(b).rows.map((r) => ({
        ref: r.ref,
        providerId: r.id,
        amountPaise: r.amount,
        status: r.status === 'processed' ? ('SUCCEEDED' as const) : ('FAILED' as const),
        settledOn: r.date,
      })),
    );
  }

  verifyWebhook(
    raw: Buffer,
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ): WebhookVerification {
    const secret = this.config.webhookSecret;
    const header = headers[FAKE_SIGNATURE_HEADER];
    if (secret === undefined || typeof header !== 'string') return { valid: false };
    const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
    if (match?.[1] === undefined) return { valid: false };
    const expected = createHmac('sha256', secret).update(raw).digest();
    if (!timingSafeEqual(Buffer.from(match[1], 'hex'), expected)) return { valid: false };
    let event: z.infer<typeof webhookWire>;
    try {
      event = webhookWire.parse(JSON.parse(raw.toString('utf8')));
    } catch {
      return { valid: false };
    }
    const ref = event.payload.ref;
    return {
      valid: true,
      eventId: event.id,
      eventType: event.type,
      refs: typeof ref === 'string' && GOPARCEL_REF.test(ref) ? [ref] : [],
    };
  }

  /** OP-24: the fake's fee schedule; refunds and transfers carry no fee. */
  expectedFeePaise(row: SettlementRow): number {
    return row.kind === 'CAPTURE' || row.kind === 'LINK_PAYMENT'
      ? Math.floor((row.amountPaise * FAKE_FEE_BP) / 10_000)
      : 0;
  }

  checkoutDescriptor(
    order: { readonly id: string; readonly ref: string },
    returnUrl: string,
  ): CheckoutDescriptor {
    return {
      kind: 'REDIRECT',
      url: `${this.base}/checkout/${encodeURIComponent(order.id)}?return_url=${encodeURIComponent(returnUrl)}`,
    };
  }

  private movement(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<ProviderResult<ProviderMovement>> {
    return this.call(method, path, body, (b) => toMovement(movementWire.parse(b)));
  }

  private call<T>(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    parse: (body: unknown) => T,
  ): Promise<ProviderResult<T>> {
    return httpCall({
      fetch: this.fetch,
      url: `${this.base}${path}`,
      method,
      headers: { Authorization: this.auth, Accept: 'application/json' },
      ...(body === undefined ? {} : { body }),
      timeoutMs: this.timeoutMs,
      parse,
      failureCodeOf,
    });
  }
}

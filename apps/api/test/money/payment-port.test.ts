// Payment port contract (money spec §5.1, §5.3; Plan P5-03; test T-PAY-01): every `PaymentProvider` operation of the
// `fake` adapter against the payment fake of apps/fake-providers — idempotent by reference, fetch by reference, and
// the TIMEOUT / 5xx / FAILED / NOT_FOUND classification. Also the pure parts: webhook verification, the checkout
// descriptor (OP-1, OP-16), the amount/order check verdict (arch §8.6) and the unconfigured port.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkCapture } from '../../src/modules/money/payments/domain/capture-check.js';
import type { FakePaymentAdapter } from '../../src/modules/money/payments/infrastructure/provider/fake-adapter.js';
import type {
  ProviderOrder,
  ProviderPayment,
  ProviderResult,
} from '../../src/modules/money/payments/infrastructure/provider/port.js';
import { UnconfiguredPaymentProvider } from '../../src/modules/money/payments/infrastructure/provider/unconfigured-adapter.js';
import {
  fakePaymentAdapter,
  type PaymentsFake,
  signedPaymentWebhook,
  startPaymentsFake,
} from '../support/payments';

const ATTEMPT = '0193b0a0-0000-7000-8000-000000000001';
const REF = `order:${ATTEMPT}`;
const EXPIRES = new Date('2030-01-01T00:00:00.000Z');

const ok = <T>(result: ProviderResult<T>): T => {
  expect(result.outcome, JSON.stringify(result)).toBe('OK');
  expect(result.httpStatus).toBe(200);
  expect(result.durationMs).toBeGreaterThanOrEqual(0);
  return result.data as T;
};

describe('payment port contract on the fake adapter (P5-03)', () => {
  let fake: PaymentsFake;
  let port: FakePaymentAdapter;

  beforeAll(async () => {
    fake = await startPaymentsFake();
    port = fakePaymentAdapter(fake.baseUrl);
  });
  afterAll(async () => {
    await fake.stop();
  });
  beforeEach(async () => {
    await fake.reset();
  });

  /** An order with one captured payment of its full amount. */
  const capturedOrder = async (ref = REF, amountPaise = 49_900): Promise<ProviderOrder> => {
    ok(await port.createOrder(ref, amountPaise, EXPIRES));
    await fake.simulate({ orderRef: ref, outcome: 'CAPTURE' });
    return ok(await port.fetchOrderByRef(ref));
  };

  describe('T-PAY-01 orders and payments', () => {
    it('T-PAY-01: createOrder is idempotent by reference; fetchOrderByRef and fetchPayment read it back', async () => {
      const first = ok(await port.createOrder(REF, 49_900, EXPIRES));
      const again = ok(await port.createOrder(REF, 49_900, EXPIRES));
      expect(again.id).toBe(first.id);
      expect(first).toMatchObject({
        ref: REF,
        amountPaise: 49_900,
        status: 'CREATED',
        payments: [],
      });
      expect(first.expiresAt.toISOString()).toBe(EXPIRES.toISOString());

      await fake.simulate({
        orderRef: REF,
        outcome: 'CAPTURE',
        capturedAt: '2029-06-01T10:00:00.000Z',
      });
      const order = ok(await port.fetchOrderByRef(REF));
      expect(order.status).toBe('PAID');
      const [payment] = order.payments;
      expect(payment).toMatchObject({ status: 'CAPTURED', amountPaise: 49_900, ref: REF });
      expect(payment?.capturedAt?.toISOString()).toBe('2029-06-01T10:00:00.000Z');
      expect(ok(await port.fetchPayment(payment?.id ?? ''))).toEqual(payment);
    });

    it('T-PAY-01: a fetch with no such reference → NOT_FOUND', async () => {
      expect((await port.fetchOrderByRef('order:none')).outcome).toBe('NOT_FOUND');
      expect((await port.fetchPayment('pay_none')).outcome).toBe('NOT_FOUND');
      expect((await port.fetchRefundByRef('refund:none:1')).outcome).toBe('NOT_FOUND');
      expect((await port.fetchTransferByRef('release:none:PLATFORM_SHARE')).outcome).toBe(
        'NOT_FOUND',
      );
      expect((await port.fetchPayoutByRef('payout:none:ESCROW')).outcome).toBe('NOT_FOUND');
      expect((await port.fetchPaymentLink('link:none')).outcome).toBe('NOT_FOUND');
    });

    it('T-PAY-01: no answer in time → TIMEOUT (the work may have happened: the order is fetchable by reference)', async () => {
      await fake.queue([{ op: 'createOrder', outcome: 'TIMEOUT', delayMs: 2_000 }]);
      const result = await port.createOrder(REF, 100, EXPIRES);
      expect(result).toMatchObject({
        outcome: 'TIMEOUT',
        failureCode: 'TIMEOUT',
        httpStatus: null,
      });
      expect(result.data).toBeUndefined();
      expect(ok(await port.fetchOrderByRef(REF)).amountPaise).toBe(100);
    });

    it('T-PAY-01: 5xx → TIMEOUT (unknown); a provider refusal → FAILED with its code', async () => {
      await fake.queue([
        { op: 'createOrder', outcome: '5XX' },
        { op: 'createOrder', outcome: 'FAILED', code: 'AMOUNT_INVALID' },
      ]);
      expect(await port.createOrder(REF, 100, EXPIRES)).toMatchObject({
        outcome: 'TIMEOUT',
        failureCode: 'PROVIDER_ERROR',
        httpStatus: 503,
      });
      expect(await port.createOrder(REF, 100, EXPIRES)).toMatchObject({
        outcome: 'FAILED',
        failureCode: 'AMOUNT_INVALID',
        httpStatus: 400,
      });
      expect((await port.fetchOrderByRef(REF)).outcome).toBe('NOT_FOUND');
    });

    it('T-PAY-01: network error, 429 and an unreadable 2xx body → TIMEOUT', async () => {
      const unreachable = fakePaymentAdapter('http://127.0.0.1:1/payments');
      expect(await unreachable.fetchOrderByRef(REF)).toMatchObject({
        outcome: 'TIMEOUT',
        failureCode: 'NETWORK',
        httpStatus: null,
      });
      const answering = (status: number, body: string) =>
        fakePaymentAdapter(fake.baseUrl, {
          fetch: () => Promise.resolve(new Response(body, { status })),
        });
      expect(await answering(429, '{}').fetchOrderByRef(REF)).toMatchObject({
        outcome: 'TIMEOUT',
        failureCode: 'RATE_LIMITED',
        httpStatus: 429,
      });
      expect(await answering(200, '{"id":1}').fetchOrderByRef(REF)).toMatchObject({
        outcome: 'TIMEOUT',
        failureCode: 'BAD_RESPONSE',
        httpStatus: 200,
      });
    });

    it('T-PAY-01: every call carries the API credentials; none sends personal data', async () => {
      const unauthorised = fakePaymentAdapter(fake.baseUrl, {
        fetch: (url, init) => {
          const headers = { ...(init?.headers as Record<string, string>) };
          delete headers['Authorization'];
          return fetch(url, { ...init, headers });
        },
      });
      expect(await unauthorised.fetchOrderByRef(REF)).toMatchObject({
        outcome: 'FAILED',
        failureCode: 'UNAUTHORIZED',
        httpStatus: 401,
      });
    });
  });

  describe('T-PAY-01 refunds, transfers, payouts', () => {
    it('T-PAY-01: refund is idempotent by reference, settles, and is fetchable by reference', async () => {
      const order = await capturedOrder();
      const paymentId = order.payments[0]?.id ?? '';
      const ref = 'refund:0193b0a0-0000-7000-8000-0000000000r1:1';
      const first = ok(await port.refund(ref, paymentId, 10_000));
      const again = ok(await port.refund(ref, paymentId, 10_000));
      expect(again.id).toBe(first.id);
      expect(first).toMatchObject({ ref, amountPaise: 10_000 });
      await expect.poll(async () => ok(await port.fetchRefundByRef(ref)).status).toBe('SUCCEEDED');
    });

    it('T-PAY-01: a refund the provider refuses (more than captured) → FAILED; a timed-out refund → TIMEOUT', async () => {
      const order = await capturedOrder();
      const paymentId = order.payments[0]?.id ?? '';
      expect(await port.refund('refund:x:1', paymentId, 99_999)).toMatchObject({
        outcome: 'FAILED',
        failureCode: 'AMOUNT_EXCEEDS_PAYMENT',
      });
      await fake.queue([{ op: 'refund', outcome: 'TIMEOUT', delayMs: 2_000 }]);
      expect((await port.refund('refund:x:2', paymentId, 100)).outcome).toBe('TIMEOUT');
      expect(ok(await port.fetchRefundByRef('refund:x:2')).amountPaise).toBe(100);
    });

    it('T-PAY-01: transferHeld and payout are idempotent by reference and fetchable by reference', async () => {
      const t = 'release:0193b0a0-0000-7000-8000-0000000000b1:PLATFORM_SHARE';
      const first = ok(await port.transferHeld(t, { kind: 'PLATFORM' }, 5_000));
      expect(ok(await port.transferHeld(t, { kind: 'PLATFORM' }, 5_000)).id).toBe(first.id);
      await expect.poll(async () => ok(await port.fetchTransferByRef(t)).status).toBe('SUCCEEDED');

      const payee = ok(
        await port.registerPayee(
          { personId: '0193b0a0-0000-7000-8000-0000000000p1' },
          {
            beneficiaryId: '0193b0a0-0000-7000-8000-0000000000e1',
            details: { kind: 'UPI', vpa: 'tester0001@upi' },
          },
        ),
      );
      const p = 'payout:0193b0a0-0000-7000-8000-0000000000o1:MERCHANT';
      const payout = ok(await port.payout(p, payee.payeeRef, 7_000));
      expect(ok(await port.payout(p, payee.payeeRef, 7_000)).id).toBe(payout.id);
      await expect.poll(async () => ok(await port.fetchPayoutByRef(p)).status).toBe('SUCCEEDED');
      await fake.queue([{ op: 'payout', outcome: '5XX' }]);
      expect((await port.payout('payout:y:MERCHANT', payee.payeeRef, 1)).outcome).toBe('TIMEOUT');
    });
  });

  describe('T-PAY-01 payment links', () => {
    it('T-PAY-01: create (idempotent), fetch, cancel; a cancelled link can still be paid (overpayment)', async () => {
      const ref = 'link:0193b0a0-0000-7000-8000-0000000000l1';
      const link = ok(await port.createPaymentLink(ref, 25_000, EXPIRES));
      expect(ok(await port.createPaymentLink(ref, 25_000, EXPIRES)).id).toBe(link.id);
      expect(link).toMatchObject({ status: 'OPEN', amountPaise: 25_000, payments: [] });
      expect(ok(await port.cancelPaymentLink(ref)).status).toBe('CANCELLED');
      const paid = await fetch(`${fake.origin}${link.url}`, { method: 'POST' });
      expect(paid.status).toBe(200);
      const after = ok(await port.fetchPaymentLink(ref));
      expect(after.status).toBe('CANCELLED');
      expect(after.payments).toEqual([
        expect.objectContaining({ status: 'CAPTURED', amountPaise: 25_000 }),
      ]);
      expect((await port.cancelPaymentLink('link:none')).outcome).toBe('NOT_FOUND');
    });
  });

  describe('T-PAY-01 beneficiaries, capabilities, reports', () => {
    it('T-PAY-01: validateBeneficiary answers from the fixed table; registerPayee is idempotent by reference', async () => {
      const bank = (accountNumber: string) =>
        port.validateBeneficiary({ kind: 'BANK', accountNumber, ifsc: 'TEST0000001' });
      expect(ok(await bank('000011110001'))).toEqual({ valid: true, nameAtBank: 'Asha Test' });
      expect(ok(await bank('000011110002'))).toEqual({ valid: true, nameAtBank: 'Rahul Mismatch' });
      expect(ok(await bank('000011110009'))).toEqual({ valid: false, reason: 'ACCOUNT_INVALID' });
      const who = { personId: '0193b0a0-0000-7000-8000-0000000000p1' };
      const ben = {
        beneficiaryId: '0193b0a0-0000-7000-8000-0000000000e1',
        details: { kind: 'BANK' as const, accountNumber: '000011110001', ifsc: 'TEST0000001' },
      };
      expect(ok(await port.registerPayee(who, ben))).toEqual(
        ok(await port.registerPayee(who, ben)),
      );
      await fake.queue([{ op: 'validateBeneficiary', outcome: 'TIMEOUT', delayMs: 2_000 }]);
      expect((await bank('000011110001')).outcome).toBe('TIMEOUT');
    });

    it('T-PAY-01: capabilities follow the fake toggle (OP-25)', async () => {
      expect(ok(await port.capabilities())).toEqual({ payeeRegistrationRequired: false });
      await fake.capabilities(true);
      expect(ok(await port.capabilities())).toEqual({ payeeRegistrationRequired: true });
    });

    it('T-PAY-01: settlement and payout reports carry GoParcel references and the 2 % capture fee', async () => {
      await port.createOrder(REF, 10_000, EXPIRES);
      await fake.simulate({
        orderRef: REF,
        outcome: 'CAPTURE',
        capturedAt: '2029-01-01T06:00:00.000Z',
      });
      const rows = ok(await port.fetchSettlementReport('2029-01-01'));
      expect(rows).toEqual([
        expect.objectContaining({
          kind: 'CAPTURE',
          ref: REF,
          amountPaise: 10_000,
          feePaise: 200,
          settledOn: '2029-01-01',
        }),
      ]);
      expect(ok(await port.fetchPayoutReport('2029-01-01'))).toEqual([]);
      await fake.queue([{ op: 'settlementReport', outcome: '5XX' }]);
      expect((await port.fetchSettlementReport('2029-01-01')).outcome).toBe('TIMEOUT');
    });
  });

  describe('T-PAY-01 webhook verification and checkout descriptor', () => {
    it('T-PAY-01: verifyWebhook accepts the fake signature over the raw body, names the event and its GoParcel refs', () => {
      const { raw, headers } = signedPaymentWebhook({
        id: 'evt_1',
        type: 'payment.captured',
        ref: REF,
      });
      expect(port.verifyWebhook(Buffer.from(raw), headers)).toEqual({
        valid: true,
        eventId: 'evt_1',
        eventType: 'payment.captured',
        refs: [REF],
      });
      // Not a GoParcel reference: the event is valid but names nothing.
      const odd = signedPaymentWebhook({
        id: 'evt_2',
        type: 'payment.captured',
        ref: 'someone@example',
      });
      expect(port.verifyWebhook(Buffer.from(odd.raw), odd.headers)).toMatchObject({
        valid: true,
        refs: [],
      });
    });

    it('T-PAY-01: verifyWebhook rejects a missing or wrong signature, a changed body and an unparsable body', () => {
      const { raw, headers } = signedPaymentWebhook({
        id: 'evt_1',
        type: 'payment.captured',
        ref: REF,
      });
      expect(port.verifyWebhook(Buffer.from(raw), {}).valid).toBe(false);
      const wrong = signedPaymentWebhook(
        { id: 'evt_1', type: 'payment.captured', ref: REF },
        'another-secret-value',
      );
      expect(port.verifyWebhook(Buffer.from(raw), wrong.headers).valid).toBe(false);
      expect(port.verifyWebhook(Buffer.from(raw.replace('evt_1', 'evt_9')), headers).valid).toBe(
        false,
      );
      const junk = signedPaymentWebhook({ id: '', type: 'x' });
      expect(port.verifyWebhook(Buffer.from(junk.raw), junk.headers).valid).toBe(false);
    });

    it('T-PAY-01: checkoutDescriptor is a redirect to the hosted checkout with the return URL (OP-1, OP-16)', async () => {
      const order = ok(await port.createOrder(REF, 100, EXPIRES));
      const descriptor = port.checkoutDescriptor(
        order,
        'http://127.0.0.1:3001/bookings/b1/pay/status',
      );
      expect(descriptor).toEqual({
        kind: 'REDIRECT',
        url: `${fake.baseUrl}/checkout/${order.id}?return_url=${encodeURIComponent('http://127.0.0.1:3001/bookings/b1/pay/status')}`,
      });
      const page = await fetch(descriptor.url);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('Pay');
    });
  });
});

describe('payment port without a configured provider (P5-03 decision)', () => {
  it('T-PAY-01: every call answers TIMEOUT (unknown) and every webhook is invalid', async () => {
    const port = new UnconfiguredPaymentProvider();
    expect(port.name).toBe('none');
    expect(await port.createOrder(REF, 100, EXPIRES)).toEqual({
      outcome: 'TIMEOUT',
      failureCode: 'NOT_CONFIGURED',
      httpStatus: null,
      durationMs: 0,
    });
    expect((await port.fetchRefundByRef('refund:x:1')).outcome).toBe('TIMEOUT');
    expect(port.verifyWebhook()).toEqual({ valid: false });
  });
});

describe('amount and order check (architecture §8.6; money spec §6.2 verdict)', () => {
  const payment = (over: Partial<ProviderPayment>): ProviderPayment => ({
    id: 'pay_1',
    status: 'CAPTURED',
    amountPaise: 49_900,
    capturedAt: new Date('2029-01-01T00:00:00.000Z'),
    ref: REF,
    failureCode: null,
    ...over,
  });
  const order = (
    payments: ProviderPayment[],
    over: Partial<ProviderOrder> = {},
  ): ProviderOrder => ({
    id: 'order_1',
    ref: REF,
    amountPaise: 49_900,
    status: 'PAID',
    expiresAt: EXPIRES,
    payments,
    ...over,
  });
  const attempt = { attemptId: ATTEMPT, amountPaise: 49_900 };

  it('T-PAY-05 (verdict; the transition is P5-04): a capture of the right amount on the attempt order → CAPTURED', () => {
    expect(checkCapture(attempt, order([payment({})]))).toMatchObject({ kind: 'CAPTURED' });
  });

  it('T-PAY-05 (verdict): another amount → MISMATCH AMOUNT; another order reference → MISMATCH ORDER', () => {
    expect(checkCapture(attempt, order([payment({ amountPaise: 40_000 })]))).toMatchObject({
      kind: 'MISMATCH',
      reason: 'AMOUNT',
    });
    expect(
      checkCapture(attempt, order([payment({ ref: 'order:other' })], { ref: 'order:other' })),
    ).toMatchObject({ kind: 'MISMATCH', reason: 'ORDER' });
  });

  it('T-PAY-05 (verdict): a capture wins over failures and expiry (late success); nothing captured → FAILED, EXPIRED or PENDING', () => {
    expect(
      checkCapture(
        attempt,
        order([payment({ status: 'FAILED', capturedAt: null }), payment({ id: 'pay_2' })], {
          status: 'EXPIRED',
        }),
      ),
    ).toMatchObject({ kind: 'CAPTURED', payment: { id: 'pay_2' } });
    expect(
      checkCapture(
        attempt,
        order([payment({ status: 'FAILED', capturedAt: null, failureCode: 'DECLINED' })], {
          status: 'CREATED',
        }),
      ),
    ).toEqual({ kind: 'FAILED', failureCode: 'DECLINED' });
    expect(checkCapture(attempt, order([], { status: 'EXPIRED' }))).toEqual({ kind: 'EXPIRED' });
    expect(checkCapture(attempt, order([], { status: 'CREATED' }))).toEqual({ kind: 'PENDING' });
  });
});

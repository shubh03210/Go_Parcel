// Payment fake (money spec §5.3): the vendor behaviour the API's `fake` adapter relies on. The port contract itself
// is tested from the API (T-PAY-01, apps/api/test/money/payment-port.test.ts).
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFakeProviderServer } from '../src/server.ts';

const SECRET = 'test-payment-webhook-secret';
const AUTH = { authorization: `Basic ${Buffer.from('id:secret').toString('base64')}` };
const server = createFakeProviderServer({ payments: { webhookSecret: SECRET } });
let base = '';
const hooks: { body: string; signature: string | undefined }[] = [];
const receiver: Server = createServer((req: IncomingMessage, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const sig = req.headers['x-fake-signature'];
    hooks.push({
      body: Buffer.concat(chunks).toString('utf8'),
      signature: typeof sig === 'string' ? sig : undefined,
    });
    res.end('ok');
  });
});

const listen = (s: Server): Promise<string> =>
  new Promise((resolve) =>
    s.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((s.address() as AddressInfo).port)}`);
    }),
  );
const close = (s: Server): Promise<void> =>
  new Promise((resolve) =>
    s.close(() => {
      resolve();
    }),
  );

const api = async (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = AUTH,
) => {
  const res = await fetch(`${base}/payments${path}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const control = (path: string, body: unknown) =>
  fetch(`${base}/__payments${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  base = await listen(server);
  const hookUrl = await listen(receiver);
  await control('/config', { webhookUrl: `${hookUrl}/hook` });
});
afterAll(async () => {
  server.closeAllConnections();
  await close(server);
  await close(receiver);
});
beforeEach(async () => {
  hooks.length = 0;
  await control('/reset', {});
});

const expires = '2030-01-01T00:00:00.000Z';

describe('payment fake (money spec §5.3)', () => {
  it('refuses API calls without credentials', async () => {
    expect(
      (await api('POST', '/orders', { ref: 'order:a', amount: 100, expires_at: expires }, {}))
        .status,
    ).toBe(401);
  });

  it('creates orders idempotently by reference and fetches them by reference', async () => {
    const first = await api('POST', '/orders', {
      ref: 'order:a',
      amount: 49_900,
      expires_at: expires,
    });
    const again = await api('POST', '/orders', {
      ref: 'order:a',
      amount: 49_900,
      expires_at: expires,
    });
    expect(first.status).toBe(200);
    expect(again.body['id']).toBe(first.body['id']);
    expect((await api('GET', '/orders?ref=order%3Aa')).body).toMatchObject({
      status: 'created',
      payments: [],
    });
    expect((await api('GET', '/orders?ref=order%3Ab')).status).toBe(404);
  });

  it('checkout Pay captures, sends a signed webhook and redirects to the return URL', async () => {
    const order = await api('POST', '/orders', {
      ref: 'order:a',
      amount: 49_900,
      expires_at: expires,
    });
    const page = await fetch(
      `${base}/payments/checkout/${String(order.body['id'])}?return_url=http%3A%2F%2Fweb%2Fdone`,
    );
    expect(await page.text()).toContain('Pay');
    const paid = await fetch(`${base}/payments/checkout/${String(order.body['id'])}/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'return_url=http%3A%2F%2Fweb%2Fdone',
      redirect: 'manual',
    });
    expect(paid.status).toBe(303);
    expect(paid.headers.get('location')).toBe('http://web/done');
    expect((await api('GET', '/orders?ref=order%3Aa')).body).toMatchObject({
      status: 'paid',
      payments: [{ status: 'captured', amount: 49_900 }],
    });
    expect(hooks).toHaveLength(1);
    const [hook] = hooks;
    expect(hook?.signature).toBe(
      `sha256=${createHmac('sha256', SECRET)
        .update(hook?.body ?? '')
        .digest('hex')}`,
    );
    expect(JSON.parse(hook?.body ?? '{}')).toMatchObject({
      type: 'payment.captured',
      payload: { ref: 'order:a' },
    });
  });

  it('queued answers: TIMEOUT still creates the order (answer lost), 5XX and FAILED do not', async () => {
    await control('/next-responses', [
      { op: 'createOrder', outcome: 'TIMEOUT', delayMs: 10 },
      { op: 'createOrder', outcome: '5XX' },
      { op: 'createOrder', outcome: 'FAILED', code: 'AMOUNT_INVALID' },
    ]);
    expect(
      (await api('POST', '/orders', { ref: 'order:t', amount: 100, expires_at: expires })).status,
    ).toBe(504);
    expect((await api('GET', '/orders?ref=order%3At')).status).toBe(200);
    expect(
      (await api('POST', '/orders', { ref: 'order:u', amount: 100, expires_at: expires })).status,
    ).toBe(503);
    const failed = await api('POST', '/orders', {
      ref: 'order:u',
      amount: 100,
      expires_at: expires,
    });
    expect(failed).toEqual({ status: 400, body: { error: { code: 'AMOUNT_INVALID' } } });
    expect((await api('GET', '/orders?ref=order%3Au')).status).toBe(404);
  });

  it('simulate: late capture with another amount, and an orphan capture with no order', async () => {
    await api('POST', '/orders', { ref: 'order:a', amount: 100, expires_at: expires });
    await control('/simulate', {
      orderRef: 'order:a',
      outcome: 'CAPTURE',
      amountPaise: 90,
      capturedAt: '2029-01-01T00:00:00.000Z',
    });
    expect((await api('GET', '/orders?ref=order%3Aa')).body).toMatchObject({
      payments: [{ amount: 90, captured_at: '2029-01-01T00:00:00.000Z' }],
    });
    await control('/simulate', { orderRef: 'order:orphan', outcome: 'CAPTURE' });
    expect(
      hooks.map((h) => (JSON.parse(h.body) as { payload: { ref: string } }).payload.ref),
    ).toEqual(['order:a', 'order:orphan']);
  });

  it('replays a webhook (duplicate) and validates beneficiaries from the fixed table', async () => {
    await control('/simulate', { orderRef: 'order:x', outcome: 'FAIL' });
    await control('/webhooks/replay', {});
    expect(hooks).toHaveLength(2);
    expect(hooks[0]?.body).toBe(hooks[1]?.body);
    const v = (n: string) =>
      api('POST', '/beneficiaries/validate', {
        type: 'bank_account',
        account_number: n,
        ifsc: 'TEST0000001',
      });
    expect((await v('1234560001')).body).toEqual({ valid: true, name_at_bank: 'Asha Test' });
    expect((await v('1234560002')).body).toEqual({ valid: true, name_at_bank: 'Rahul Mismatch' });
    expect((await v('1234560009')).body).toEqual({ valid: false, reason: 'ACCOUNT_INVALID' });
  });

  it('reports settlement rows with a 2 % capture fee, adjustable by the control route', async () => {
    await api('POST', '/orders', { ref: 'order:a', amount: 10_000, expires_at: expires });
    await control('/simulate', {
      orderRef: 'order:a',
      outcome: 'CAPTURE',
      capturedAt: '2029-01-01T06:00:00.000Z',
    });
    await control('/settlement-rows', {
      add: [{ type: 'capture', ref: null, id: 'pay_extra', amount: 5, fee: 0, date: '2029-01-01' }],
    });
    const report = await api('GET', '/reports/settlement?date=2029-01-01');
    expect(report.body['rows']).toEqual([
      expect.objectContaining({ type: 'capture', ref: 'order:a', amount: 10_000, fee: 200 }),
      expect.objectContaining({ id: 'pay_extra' }),
    ]);
  });
});

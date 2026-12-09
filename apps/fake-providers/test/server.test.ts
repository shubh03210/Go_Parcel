import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFakeProviderServer, type RecordedRequest } from '../src/server.ts';

const server = createFakeProviderServer();
let base = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});
beforeEach(async () => {
  await fetch(`${base}/__requests`, { method: 'DELETE' });
});

const recorded = async (provider?: string): Promise<RecordedRequest[]> => {
  const res = await fetch(`${base}/__requests${provider ? `?provider=${provider}` : ''}`);
  return (await res.json()) as RecordedRequest[];
};

describe('fake-provider stub server', () => {
  it('answers health checks', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it('records a provider call and answers with a canned success', async () => {
    const res = await fetch(`${base}/payments/orders?mode=test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ref: 'order:123', amount: 49900 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'OK', fake: true });

    const [call] = await recorded('payments');
    expect(call).toMatchObject({
      provider: 'payments',
      method: 'POST',
      path: '/orders',
      query: { mode: 'test' },
      body: { ref: 'order:123', amount: 49900 },
    });
  });

  it('filters by provider and clears', async () => {
    await fetch(`${base}/sms/send`, {
      method: 'POST',
      body: 'to=x&text=y',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    await fetch(`${base}/whatsapp/messages`, { method: 'POST' });
    expect(await recorded('sms')).toHaveLength(1);
    expect((await recorded('sms'))[0]?.body).toEqual({ to: 'x', text: 'y' });
    expect(await recorded()).toHaveLength(2);
    await fetch(`${base}/__requests`, { method: 'DELETE' });
    expect(await recorded()).toHaveLength(0);
  });

  it('rejects paths that do not name a provider, and bad JSON', async () => {
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(`${base}/Bad_Name/x`)).status).toBe(404);
    const bad = await fetch(`${base}/kyc/check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    expect(bad.status).toBe(400);
    expect(await recorded('kyc')).toHaveLength(0);
  });
});

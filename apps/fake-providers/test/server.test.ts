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
  await fetch(`${base}/__whatsapp/next-responses`, { method: 'DELETE' });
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

  it('whatsapp: answers a Graph send like the Cloud API and records the bearer token', async () => {
    const res = await fetch(`${base}/whatsapp/v23.0/100000000000001/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer fake-token' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: '919876543210' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { messages: { id: string }[]; contacts: unknown[] };
    expect(body.messages[0]?.id).toMatch(/^wamid\.fake_\d+\./);
    expect(body.contacts).toEqual([{ input: '919876543210', wa_id: '919876543210' }]);
    const [call] = await recorded('whatsapp');
    expect(call).toMatchObject({
      path: '/v23.0/100000000000001/messages',
      authorization: 'Bearer fake-token',
    });
  });

  it('whatsapp: queued responses answer the next sends in order, then the default again', async () => {
    const queued = await fetch(`${base}/__whatsapp/next-responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([
        { status: 400, body: { error: { code: 131026 } } },
        { status: 503, body: { error: { code: 131000 } } },
      ]),
    });
    expect(queued.status).toBe(200);
    const sendOne = () =>
      fetch(`${base}/whatsapp/v23.0/1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"to":"1"}',
      });
    const first = await sendOne();
    expect(first.status).toBe(400);
    expect(await first.json()).toEqual({ error: { code: 131026 } });
    expect((await sendOne()).status).toBe(503);
    expect((await sendOne()).status).toBe(200);
    expect(await recorded('whatsapp')).toHaveLength(3);
    const bad = await fetch(`${base}/__whatsapp/next-responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([{ status: 'x' }]),
    });
    expect(bad.status).toBe(400);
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

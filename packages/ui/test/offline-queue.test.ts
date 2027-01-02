import { createApiClient } from '@goparcel/api-client';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createHandoverSender,
  type HandoverSender,
  HandoverQueue,
  offlineSyncListener,
  type OfflineDb,
  openOfflineDb,
  QUEUE_MAX_AGE_MS,
  type QueueEntry,
  type QueueLocks,
  type ServerAnswer,
  STORES,
  startForegroundSync,
} from '../src/offline/index.js';

const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const T0 = Date.UTC(2027, 0, 1, 9, 0, 0);
const CODE = '483107';
const RECIPIENT_TOKEN = 'r'.repeat(43);

let factory: IDBFactory;
let clock: number;
let uuidSeq: number;

beforeEach(() => {
  factory = new IDBFactory(); // a fresh "device" per test
  clock = T0;
  uuidSeq = 0;
});

const uuid = (): string => `00000000-0000-4000-8000-${String(++uuidSeq).padStart(12, '0')}`;

/** A page (or the service worker) with its own connection to the device's database. */
async function openPage(locks?: QueueLocks): Promise<{ db: OfflineDb; queue: HandoverQueue }> {
  const db = await openOfflineDb(factory);
  const queue = new HandoverQueue({ db, now: () => clock, randomUUID: uuid, channel: null, locks });
  return { db, queue };
}

/** A sender that records every call and answers from a script (default 200). */
function scripted(
  ...answers: (ServerAnswer | 'network')[]
): HandoverSender & { calls: QueueEntry[]; tokens: (string | undefined)[] } {
  const calls: QueueEntry[] = [];
  const tokens: (string | undefined)[] = [];
  const send = (entry: QueueEntry, context: { recipientToken?: string }): Promise<ServerAnswer> => {
    calls.push(entry);
    tokens.push(context.recipientToken);
    const next = answers.shift() ?? { status: 200, body: { ok: true } };
    return next === 'network'
      ? Promise.reject(new TypeError('Failed to fetch'))
      : Promise.resolve(next);
  };
  return Object.assign(send, { calls, tokens });
}

/** Every value stored on the device, as text (to check what is kept at rest). */
async function deviceDump(db: OfflineDb): Promise<string> {
  const all = [
    ...(await db.all(STORES.queue)),
    ...(await db.all(STORES.outcomes)),
    ...(await db.all(STORES.photos)),
  ];
  return JSON.stringify(all);
}

describe('offline handover queue (custody spec §12.1, arch §8.9 offline steps 1–2)', () => {
  it('T-UI-CUS-01 survives reload and a closed tab: entries, order and keys come back from IndexedDB', async () => {
    const first = await openPage();
    await first.queue.enqueue({ kind: 'code', deliveryId: D1, route: 'pickup', code: CODE });
    await first.queue.enqueue({ kind: 'handover-claim', deliveryId: D2, stage: 'DELIVERY' });
    const before = await first.queue.pending();
    first.queue.close();
    first.db.close(); // the tab is closed

    const second = await openPage(); // app open, a new page
    const after = await second.queue.pending();
    expect(after).toEqual(before);
    expect(after.map((e) => [e.kind, e.deliveryId])).toEqual([
      ['code', D1],
      ['handover-claim', D2],
    ]);
    // The page view never carries the code.
    expect(JSON.stringify(after)).not.toContain(CODE);

    const send = scripted();
    const report = await second.queue.flush({ send });
    expect(report).toMatchObject({ accepted: 2, remaining: 0 });
    expect(send.calls.map((c) => c.idempotencyKey)).toEqual(before.map((e) => e.idempotencyKey));
    expect(await second.queue.pending()).toEqual([]);
  });

  it('T-UI-CUS-01 flushes in order: cash tap before the code of the same stage (OP-3), stages by first action', async () => {
    const { queue } = await openPage();
    await queue.enqueue({ kind: 'code', deliveryId: D1, route: 'pickup', code: CODE }); // typed first
    await queue.enqueue({ kind: 'code', deliveryId: D2, route: 'deliver', code: '111222' });
    await queue.enqueue({ kind: 'handover-claim', deliveryId: D1, stage: 'PICKUP' });
    await queue.enqueue({ kind: 'cash-received', deliveryId: D1, stage: 'PICKUP' }); // tapped last
    const send = scripted();
    await queue.flush({ send });
    expect(send.calls.map((c) => `${c.deliveryId === D1 ? 'D1' : 'D2'} ${c.kind}`)).toEqual([
      'D1 cash-received',
      'D1 handover-claim',
      'D1 code',
      'D2 code',
    ]);
  });

  it('T-UI-CUS-01 a cash tap that cannot be sent holds back the code of its stage; other stages still go', async () => {
    const { queue } = await openPage();
    await queue.enqueue({ kind: 'cash-received', deliveryId: D1, stage: 'PICKUP' });
    await queue.enqueue({ kind: 'code', deliveryId: D1, route: 'pickup', code: CODE });
    await queue.enqueue({ kind: 'code', deliveryId: D2, route: 'deliver', code: '111222' });
    const send = scripted({ status: 503, problemCode: 'SERVICE_UNAVAILABLE' });
    const report = await queue.flush({ send });
    expect(send.calls.map((c) => [c.deliveryId, c.kind])).toEqual([
      [D1, 'cash-received'],
      [D2, 'code'],
    ]);
    expect(report).toMatchObject({ accepted: 1, remaining: 2, offline: false });
  });

  it('T-UI-CUS-01 the same Idempotency-Key on every retry (network, 5xx, 429, 401), deleted on the 2xx', async () => {
    const { queue } = await openPage();
    await queue.enqueue({ kind: 'code', deliveryId: D1, route: 'deliver', code: CODE });
    const send = scripted(
      'network',
      { status: 503 },
      { status: 429, problemCode: 'RATE_LIMITED' },
      { status: 401, problemCode: 'UNAUTHENTICATED' },
      { status: 409, problemCode: 'SERVICE_PAUSED' },
      { status: 200, body: { status: 'DELIVERED' } },
    );
    const reports = [];
    for (let i = 0; i < 6; i++) reports.push(await queue.flush({ send }));
    expect(new Set(send.calls.map((c) => c.idempotencyKey)).size).toBe(1);
    expect(send.calls.map((c) => (c.kind === 'code' ? c.claimedAt : undefined))).toEqual(
      Array(6).fill(new Date(T0).toISOString()),
    );
    expect(reports[0]).toMatchObject({ offline: true, remaining: 1 });
    expect(reports[3]).toMatchObject({ signedOut: true, remaining: 1 });
    expect(reports[5]).toMatchObject({ accepted: 1, remaining: 0 });
    expect(await queue.pending()).toEqual([]);
  });

  it('T-UI-CUS-01 a deterministic 4xx ends the entry and is kept for the page without the code', async () => {
    const { db, queue } = await openPage();
    await queue.enqueue({ kind: 'code', deliveryId: D1, route: 'pickup', code: CODE });
    const send = scripted({ status: 422, problemCode: 'CODE_INVALID', attemptsLeft: 3 });
    const report = await queue.flush({ send });
    expect(report).toMatchObject({ rejected: 1, remaining: 0 });
    expect(await queue.pending()).toEqual([]);
    const [outcome] = await queue.outcomes();
    expect(outcome).toMatchObject({
      deliveryId: D1,
      stage: 'PICKUP',
      kind: 'code',
      route: 'pickup',
      result: 'REJECTED',
      status: 422,
      problemCode: 'CODE_INVALID',
      attemptsLeft: 3,
    });
    // The code was the only secret on the device, and only until the server answered.
    expect(await deviceDump(db)).not.toContain(CODE);
    await queue.dismissOutcome(outcome?.seq ?? -1);
    expect(await queue.outcomes()).toEqual([]);
    // A second flush sends nothing again.
    await queue.flush({ send });
    expect(send.calls).toHaveLength(1);
  });

  it('T-UI-CUS-01 deleted after 24 h unsent (outcome EXPIRED, nothing sent); outcomes also go after 24 h', async () => {
    const { db, queue } = await openPage();
    await queue.enqueue({ kind: 'code', deliveryId: D1, route: 'pickup', code: CODE });
    clock = T0 + QUEUE_MAX_AGE_MS - 1;
    expect(await queue.pending()).toHaveLength(1);
    clock = T0 + QUEUE_MAX_AGE_MS;
    const send = scripted();
    const report = await queue.flush({ send });
    expect(send.calls).toEqual([]);
    expect(report).toMatchObject({ expired: 1, remaining: 0 });
    expect(await queue.outcomes()).toMatchObject([
      { result: 'EXPIRED', kind: 'code', deliveryId: D1 },
    ]);
    expect(await deviceDump(db)).not.toContain(CODE);
    clock += QUEUE_MAX_AGE_MS;
    await queue.expire();
    expect(await queue.outcomes()).toEqual([]);
  });

  it('T-UI-CUS-01 never claims success before the server confirms: submit answers QUEUED until a 2xx', async () => {
    const { queue } = await openPage();
    const action = { kind: 'code', deliveryId: D1, route: 'pickup', code: CODE } as const;
    expect(await queue.submit(action, { send: scripted('network') })).toMatchObject({
      state: 'QUEUED',
    });
    expect(await queue.submit(action, { send: scripted({ status: 500 }) })).toMatchObject({
      state: 'QUEUED',
    });
    // The same action again is not a second entry: it keeps its key and its place.
    expect(await queue.pending()).toHaveLength(1);
    const ok = await queue.submit(action, {
      send: scripted({ status: 200, body: { status: 'IN_TRANSIT' } }),
    });
    expect(ok).toMatchObject({ state: 'ACCEPTED', body: { status: 'IN_TRANSIT' } });
    const wrong = await queue.submit(
      { ...action, code: '000000' },
      { send: scripted({ status: 422, problemCode: 'CODE_INVALID', attemptsLeft: 2 }) },
    );
    expect(wrong).toMatchObject({
      state: 'REJECTED',
      outcome: { problemCode: 'CODE_INVALID', attemptsLeft: 2 },
    });
  });

  it('T-UI-CUS-01 recipient entries keep a hash of the link, never the token, and go only from the recipient page', async () => {
    const { db, queue } = await openPage();
    await expect(
      queue.enqueue({ kind: 'code', deliveryId: D1, route: 'recipient-deliver', code: CODE }),
    ).rejects.toThrow();
    await queue.enqueue(
      { kind: 'code', deliveryId: D1, route: 'recipient-deliver', code: CODE },
      RECIPIENT_TOKEN,
    );
    await queue.enqueue(
      { kind: 'handover-claim', deliveryId: D1, stage: 'DELIVERY', recipient: true },
      RECIPIENT_TOKEN,
    );
    expect(await deviceDump(db)).not.toContain(RECIPIENT_TOKEN);
    // The service worker (no token) leaves them alone.
    const worker = scripted();
    expect(await queue.flush({ send: worker })).toMatchObject({ remaining: 2 });
    expect(worker.calls).toEqual([]);
    // Another link's page leaves them alone too.
    expect(await queue.flush({ send: worker, recipientToken: 'x'.repeat(43) })).toMatchObject({
      remaining: 2,
    });
    // The recipient page sends them, claim first, with its token.
    const page = scripted();
    expect(await queue.flush({ send: page, recipientToken: RECIPIENT_TOKEN })).toMatchObject({
      accepted: 2,
    });
    expect(page.calls.map((c) => c.kind)).toEqual(['handover-claim', 'code']);
    expect(page.tokens).toEqual([RECIPIENT_TOKEN, RECIPIENT_TOKEN]);
  });

  it('T-UI-CUS-01 flushes from two pages (or a page and the service worker) never send an entry twice', async () => {
    // One lock shared by both contexts, as navigator.locks is across an origin.
    let tail: Promise<unknown> = Promise.resolve();
    const shared: QueueLocks = {
      request<T>(_name: string, callback: () => Promise<T>): Promise<T> {
        const run = tail.then(callback, callback);
        tail = run.catch(() => undefined);
        return run;
      },
    };
    const a = await openPage(shared);
    const b = await openPage(shared);
    await a.queue.enqueue({ kind: 'cash-received', deliveryId: D1, stage: 'DELIVERY' });
    await a.queue.enqueue({ kind: 'code', deliveryId: D1, route: 'deliver', code: CODE });
    const send = scripted();
    await Promise.all([a.queue.flush({ send }), b.queue.flush({ send })]);
    expect(send.calls.map((c) => c.kind)).toEqual(['cash-received', 'code']);
  });

  it('T-UI-CUS-01 the sender calls the custody routes with the entry key and body (generated client)', async () => {
    const seen: { method: string; path: string; key: string | null; body: unknown }[] = [];
    const api = createApiClient({
      baseUrl: 'https://app.test',
      fetch: async (request) => {
        seen.push({
          method: request.method,
          path: new URL(request.url).pathname,
          key: request.headers.get('Idempotency-Key'),
          body: await request.json(),
        });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    const { queue } = await openPage();
    await queue.enqueue({ kind: 'cash-received', deliveryId: D1, stage: 'PICKUP' });
    await queue.enqueue({ kind: 'handover-claim', deliveryId: D1, stage: 'PICKUP' });
    await queue.enqueue({ kind: 'code', deliveryId: D1, route: 'pickup', code: CODE });
    await queue.enqueue(
      { kind: 'code', deliveryId: D2, route: 'recipient-deliver', code: '654321' },
      RECIPIENT_TOKEN,
    );
    const keys = (await queue.pending()).map((e) => e.idempotencyKey);
    await queue.flush({ send: createHandoverSender(api), recipientToken: RECIPIENT_TOKEN });
    const claimedAt = new Date(T0).toISOString();
    expect(seen).toEqual([
      {
        method: 'POST',
        path: `/api/v1/deliveries/${D1}/cash-received`,
        key: keys[0],
        body: { stage: 'PICKUP' },
      },
      {
        method: 'POST',
        path: `/api/v1/deliveries/${D1}/handover-claim`,
        key: keys[1],
        body: { stage: 'PICKUP', claimedAt },
      },
      {
        method: 'POST',
        path: `/api/v1/deliveries/${D1}/pickup`,
        key: keys[2],
        body: { code: CODE, claimedAt },
      },
      {
        method: 'POST',
        path: `/api/v1/recipient/${RECIPIENT_TOKEN}/deliver`,
        key: keys[3],
        body: { code: '654321', claimedAt },
      },
    ]);
  });
});

describe('when the queue is sent (custody spec §12.1: online, app open, Background Sync)', () => {
  it('T-UI-CUS-01 foreground fallback: flush on app open, on `online`, on becoming visible, with a backoff timer', async () => {
    const listeners = new Map<string, () => void>();
    const target = {
      addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    } as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>;
    const timers: number[] = [];
    let pending = true;
    let flushes = 0;
    const sync = startForegroundSync({
      flush: () => {
        flushes++;
        return Promise.resolve({
          handover: {
            accepted: 0,
            rejected: 0,
            expired: 0,
            remaining: 1,
            offline: true,
            signedOut: false,
          },
          pending,
        });
      },
      target,
      isVisible: () => true,
      isOnline: () => true,
      setTimer: (_run, ms) => timers.push(ms),
      clearTimer: () => undefined,
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(flushes).toBe(1); // app open
    expect(timers).toEqual([5000]); // something waits → retry in 5 s
    listeners.get('online')?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(flushes).toBe(2);
    pending = false;
    listeners.get('visibilitychange')?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(flushes).toBe(3);
    sync.stop();
    expect(listeners.size).toBe(0);
  });

  it('T-UI-CUS-01 a kick while offline does not stop later flushes (P6-09: a code saved offline is sent on `online`)', async () => {
    const listeners = new Map<string, () => void>();
    const target = {
      addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    } as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>;
    let online = true;
    let flushes = 0;
    const sync = startForegroundSync({
      flush: () => {
        flushes++;
        return Promise.resolve({
          handover: {
            accepted: 1,
            rejected: 0,
            expired: 0,
            remaining: 0,
            offline: false,
            signedOut: false,
          },
          pending: false,
        });
      },
      target,
      isVisible: () => true,
      isOnline: () => online,
      setTimer: () => 0,
      clearTimer: () => undefined,
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(flushes).toBe(1); // app open
    online = false;
    sync.kick(); // the page saved a code without network: nothing to send now
    await new Promise((r) => setTimeout(r, 0));
    expect(flushes).toBe(1);
    online = true;
    listeners.get('online')?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(flushes).toBe(2);
    sync.stop();
  });

  it('T-UI-CUS-01 Background Sync: the worker flushes on its tag and asks the browser to retry while entries wait', async () => {
    const waits: Promise<unknown>[] = [];
    const event = (tag: string) => ({ tag, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    const report = (pending: boolean) => ({
      handover: {
        accepted: 0,
        rejected: 0,
        expired: 0,
        remaining: pending ? 1 : 0,
        offline: pending,
        signedOut: false,
      },
      pending,
    });
    offlineSyncListener(() => Promise.resolve(report(false)))(event('something-else'));
    expect(waits).toHaveLength(0);
    offlineSyncListener(() => Promise.resolve(report(true)))(event('gp-offline-queue'));
    await expect(waits[0]).rejects.toThrow();
    offlineSyncListener(() => Promise.resolve(report(false)))(event('gp-offline-queue'));
    await expect(waits[1]).resolves.toBeUndefined();
  });
});

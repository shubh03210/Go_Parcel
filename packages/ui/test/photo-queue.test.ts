import { createHash } from 'node:crypto';
import { CONFIG } from '@goparcel/contracts';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CapturedPhoto } from '../src/camera/index.js';
import {
  type EvidenceApi,
  flushOffline,
  HandoverQueue,
  openOfflineDb,
  type PhotoJob,
  PHOTO_MAX_KB_DEFAULT,
  PhotoQueue,
  type ServerAnswer,
  STORES,
  UPLOAD_RETRY_MINUTES_DEFAULT,
} from '../src/offline/index.js';

const D1 = '11111111-1111-4111-8111-111111111111';
const EVIDENCE_ID = '33333333-3333-4333-8333-333333333333';
const T0 = Date.UTC(2027, 0, 1, 9, 0, 0);
const MAX_BYTES = 800 * 1024;
const RETRY_WINDOW_MS = 10 * 60_000; // CFG-UPLOAD-RETRY-MINUTES 10

let factory: IDBFactory;
let clock: number;
let uuidSeq: number;

beforeEach(() => {
  factory = new IDBFactory();
  clock = T0;
  uuidSeq = 0;
});

const uuid = (): string => `00000000-0000-4000-8000-${String(++uuidSeq).padStart(12, '0')}`;

function photo(size = 1000): CapturedPhoto {
  const bytes = new Uint8Array(size).fill(7);
  bytes.set([0xff, 0xd8, 0xff]);
  return {
    bytes,
    contentType: 'image/jpeg',
    sizeBytes: size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    capturedAt: new Date(T0).toISOString(),
    width: 1600,
    height: 1200,
  };
}

async function openQueue(): Promise<PhotoQueue> {
  const db = await openOfflineDb(factory);
  return new PhotoQueue({
    db,
    maxBytes: MAX_BYTES,
    retryWindowMs: RETRY_WINDOW_MS,
    now: () => clock,
    randomUUID: uuid,
    random: () => 0,
  });
}

type Step = ServerAnswer | 'network';
/** A fake server and storage: each call takes the next scripted answer (default success). */
function fakeApi(
  script: { create?: Step[]; put?: (number | 'network')[]; complete?: Step[] } = {},
) {
  const log: string[] = [];
  const keys: { create: string[]; complete: string[] } = { create: [], complete: [] };
  const uploads: Uint8Array[] = [];
  const take = <T>(list: T[] | undefined, fallback: T): T => list?.shift() ?? fallback;
  const answer = (step: Step): Promise<ServerAnswer> =>
    step === 'network' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(step);
  const api: EvidenceApi = {
    create(job, key) {
      log.push('create');
      keys.create.push(key);
      expect(job.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(job.contentType).toBe('image/jpeg');
      return answer(
        take(script.create, {
          status: 201,
          body: {
            evidenceId: EVIDENCE_ID,
            uploadUrl: `https://storage.test/upload/${String(keys.create.length)}`,
            expiresAt: new Date(clock + 7_200_000).toISOString(),
          },
        }),
      );
    },
    put(url, bytes) {
      log.push(`put ${url.slice(-1)}`);
      uploads.push(new Uint8Array(bytes));
      const step = take(script.put, 200);
      return step === 'network'
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve(step);
    },
    complete(_job, key) {
      log.push('complete');
      keys.complete.push(key);
      return answer(take(script.complete, { status: 200, body: { status: 'STORED' } }));
    },
  };
  return { api, log, keys, uploads };
}

describe('evidence upload queue (custody spec §9.2, §12.1; arch §8.10 steps 1–3)', () => {
  it('T-UI-CUS-01 create → PUT to the write-once URL → complete; the job is deleted once the server stores it', async () => {
    const queue = await openQueue();
    const p = photo();
    await queue.add(p, { deliveryId: D1, stage: 'PICKUP' });
    const fake = fakeApi();
    const report = await queue.run(fake.api);
    expect(report).toMatchObject({ stored: 1, remaining: 0 });
    expect(fake.log).toEqual(['create', 'put 1', 'complete']);
    // The uploaded bytes are the ones the checksum was computed over.
    expect(
      createHash('sha256')
        .update(fake.uploads[0] ?? new Uint8Array())
        .digest('hex'),
    ).toBe(p.sha256);
    expect(await queue.list()).toEqual([]);
  });

  it('T-UI-CUS-01 a lost answer is retried with the same key; a reload continues without uploading again', async () => {
    const queue = await openQueue();
    await queue.add(photo(), { deliveryId: D1, stage: 'DELIVERY' });
    const fake = fakeApi({ create: ['network'], complete: ['network', { status: 503 }] });
    await queue.run(fake.api); // create lost
    clock += 60_000;
    await queue.run(fake.api); // create, PUT, complete lost
    // The tab is closed and opened again.
    const reopened = await openQueue();
    clock += 60_000;
    await reopened.run(fake.api); // complete 503
    clock += 60_000;
    const report = await reopened.run(fake.api);
    expect(report).toMatchObject({ stored: 1, remaining: 0 });
    expect(fake.log).toEqual(['create', 'create', 'put 2', 'complete', 'complete', 'complete']);
    expect(new Set(fake.keys.create).size).toBe(1);
    expect(new Set(fake.keys.complete).size).toBe(1);
  });

  it('T-UI-CUS-01 a missing or damaged upload gets a fresh URL and new keys; a metadata refusal fails at once', async () => {
    const queue = await openQueue();
    await queue.add(photo(), { deliveryId: D1, stage: 'PICKUP' });
    const fake = fakeApi({
      complete: [
        { status: 422, problemCode: 'CHECKSUM_MISMATCH', reason: 'MISSING' },
        { status: 422, problemCode: 'CHECKSUM_MISMATCH', reason: 'METADATA' },
      ],
    });
    await queue.run(fake.api);
    clock += 60_000;
    await queue.run(fake.api);
    expect(fake.log).toEqual(['create', 'put 1', 'complete', 'create', 'put 2', 'complete']);
    expect(new Set(fake.keys.create).size).toBe(2);
    expect(new Set(fake.keys.complete).size).toBe(2);
    expect(await queue.list()).toMatchObject([{ status: 'FAILED', failure: 'METADATA' }]);
  });

  it('T-UI-CUS-01 retries with backoff for CFG-UPLOAD-RETRY-MINUTES, then FAILED; "Try again" starts a new window', async () => {
    const queue = await openQueue();
    const id = await queue.add(photo(), { deliveryId: D1, stage: 'PICKUP' });
    const fake = fakeApi({ create: Array<'network'>(50).fill('network') });
    const first = await queue.run(fake.api);
    expect(first.nextAttemptAt).toBe(T0 + 1_000); // 2 s ceiling, equal jitter with random 0 → 1 s
    expect(await queue.run(fake.api)).toMatchObject({ remaining: 1 }); // not due yet: no call
    expect(fake.log).toEqual(['create']);
    clock = T0 + RETRY_WINDOW_MS;
    expect(await queue.run(fake.api)).toMatchObject({ failed: 1, remaining: 0 });
    expect(await queue.list()).toMatchObject([{ status: 'FAILED', failure: 'TIMEOUT' }]);
    await queue.retry(id);
    const ok = fakeApi();
    expect(await queue.run(ok.api)).toMatchObject({ stored: 1 });
    // Failed photos are kept for 24 h at most.
    const other = await queue.add(photo(), { deliveryId: D1, stage: 'DELIVERY' });
    clock += RETRY_WINDOW_MS;
    await queue.run(fakeApi({ create: ['network'] }).api);
    clock += 24 * 60 * 60_000;
    await queue.run(ok.api);
    expect((await queue.list()).map((j) => j.id)).not.toContain(other);
  });

  it('T-UI-CUS-01 size cap: a photo over CFG-PHOTO-MAX-KB is never queued', async () => {
    const queue = await openQueue();
    await expect(
      queue.add(photo(MAX_BYTES + 1), { deliveryId: D1, stage: 'PICKUP' }),
    ).rejects.toThrow();
    await queue.add(photo(MAX_BYTES), { deliveryId: D1, stage: 'PICKUP' });
    expect(await queue.list()).toHaveLength(1);
  });

  it('T-UI-CUS-01 a handover photo waits while its code is queued, and for the verification (NOT_VERIFIED)', async () => {
    const db = await openOfflineDb(factory);
    const handover = new HandoverQueue({ db, now: () => clock, randomUUID: uuid, channel: null });
    const photos = await openQueue();
    await handover.enqueue({ kind: 'code', deliveryId: D1, route: 'pickup', code: '483107' });
    await photos.add(photo(), { deliveryId: D1, stage: 'PICKUP' });
    const fake = fakeApi({
      create: [{ status: 409, problemCode: 'STATE_CONFLICT', currentStatus: 'NOT_VERIFIED' }],
    });
    // Offline: the code stays queued, so the photo is not even tried.
    const offline = await flushOffline({
      queue: handover,
      photos,
      evidence: fake.api,
      send: () => Promise.reject(new TypeError('offline')),
    });
    expect(offline.pending).toBe(true);
    expect(fake.log).toEqual([]);
    // Back online: the code goes first; the server has not yet recorded the verification → the photo waits.
    const online = await flushOffline({
      queue: handover,
      photos,
      evidence: fake.api,
      send: () => Promise.resolve({ status: 200 }),
    });
    expect(online.handover.accepted).toBe(1);
    expect(fake.log).toEqual(['create']);
    expect(await photos.list()).toMatchObject([{ status: 'PENDING' }]);
    clock += 60_000;
    expect(await photos.run(fake.api)).toMatchObject({ stored: 1 });
    const raw = await db.all<PhotoJob>(STORES.photos);
    expect(raw).toEqual([]);
  });

  it('T-UI-CUS-01 the client defaults are the approved CFG-PHOTO-MAX-KB and CFG-UPLOAD-RETRY-MINUTES', () => {
    expect(PHOTO_MAX_KB_DEFAULT).toBe(CONFIG['CFG-PHOTO-MAX-KB'].proposed);
    expect(UPLOAD_RETRY_MINUTES_DEFAULT).toBe(CONFIG['CFG-UPLOAD-RETRY-MINUTES'].proposed);
  });
});

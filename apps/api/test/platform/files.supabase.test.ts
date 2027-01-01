// T-FILE-01 (Plan P1-15, P1 exit "signed uploads"; platform spec §8, §11): the kernel files flow on real
// Supabase Storage. Uses SUPABASE_URL / SUPABASE_SECRET_KEY from the environment or, locally, from the
// git-ignored .env.supabase-dev; skipped with a visible notice when neither has them (e.g. fork PRs).
// Creates two throwaway private buckets through the setup script and deletes them afterwards.
import 'reflect-metadata';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupStorage } from '../../scripts/storage-setup.mts';
import { SystemClock } from '../../src/platform/clock/index.js';
import { Files, sha256Hex, SupabaseObjectStorage } from '../../src/platform/files/index.js';
import type { Outbox } from '../../src/platform/outbox/index.js';
import { jpegBytes, pngBytes } from '../support/in-memory-storage';

function credentials(): { url: string; key: string } | null {
  let url = process.env['SUPABASE_URL'];
  let key = process.env['SUPABASE_SECRET_KEY'];
  const file = resolve(__dirname, '../../../../.env.supabase-dev');
  if ((url === undefined || key === undefined || url === '' || key === '') && existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const [name, ...rest] = line.split('=');
      if (name === 'SUPABASE_URL') url = rest.join('=');
      if (name === 'SUPABASE_SECRET_KEY') key = rest.join('=');
    }
  }
  return url !== undefined && key !== undefined && url !== '' && key !== '' ? { url, key } : null;
}

const creds = credentials();
if (creds === null) {
  process.stderr.write(
    '[T-FILE-01] SKIPPED: no SUPABASE_URL / SUPABASE_SECRET_KEY (storage integration not run)\n',
  );
}

const ENTITY = '0193b0a0-0000-7000-8000-0000000000e1';
const RUN = Date.now().toString(36);
const BUCKETS = { primary: `test-evidence-${RUN}`, replica: `test-evidence-replica-${RUN}` };

describe.skipIf(creds === null)('T-FILE-01: signed uploads on Supabase Storage (P1-15)', () => {
  // When skipped, vitest still runs this callback to collect the tests: the clients get a placeholder
  // address that is never called (supabase-js rejects an empty URL).
  const { url, key } = creds ?? { url: 'https://skipped.invalid', key: 'skipped' };
  const admin = createClient(url, key, { auth: { persistSession: false } });
  const outbox = { emit: () => Promise.resolve('event-id') } as unknown as Outbox;
  const files = new Files(
    new SupabaseObjectStorage(url, key),
    {
      buckets: {
        evidence: BUCKETS,
        ticket: BUCKETS,
        vehicle_document: BUCKETS,
        evidence_export: BUCKETS,
      },
    },
    outbox,
    new SystemClock(),
  );
  const photo = jpegBytes(150 * 1024);
  const objectKey = files.objectKeyFor('evidence', ENTITY, 'image/jpeg');
  let uploadUrl = '';

  const put = (target: string, body: Uint8Array, contentType: string) =>
    fetch(target, { method: 'PUT', headers: { 'content-type': contentType }, body });

  beforeAll(async () => {
    const created = await setupStorage(url, key, { evidence: BUCKETS });
    expect(created).toEqual({ [BUCKETS.primary]: 'created', [BUCKETS.replica]: 'created' });
    // Idempotent: a second run only updates the rules.
    expect(await setupStorage(url, key, { evidence: BUCKETS })).toEqual({
      [BUCKETS.primary]: 'updated',
      [BUCKETS.replica]: 'updated',
    });
  }, 60_000);

  afterAll(async () => {
    // emptyBucket does not finish before deleteBucket runs, so the objects (all under one entity folder)
    // are removed by name first; any failure is reported instead of leaving buckets behind silently.
    const folder = `evidence/${ENTITY}`;
    for (const bucket of [BUCKETS.primary, BUCKETS.replica]) {
      const listed = await admin.storage.from(bucket).list(folder, { limit: 1000 });
      if (listed.error !== null) throw new Error(`list ${bucket}: ${listed.error.message}`);
      const names = listed.data.map((o) => `${folder}/${o.name}`);
      if (names.length > 0) {
        const removed = await admin.storage.from(bucket).remove(names);
        if (removed.error !== null) throw new Error(`remove ${bucket}: ${removed.error.message}`);
      }
      const deleted = await admin.storage.deleteBucket(bucket);
      if (deleted.error !== null) throw new Error(`delete ${bucket}: ${deleted.error.message}`);
    }
  }, 60_000);

  it('the buckets are private, with the purpose type list and size limit', async () => {
    const { data } = await admin.storage.getBucket(BUCKETS.primary);
    expect(data).toMatchObject({
      public: false,
      allowed_mime_types: ['image/jpeg', 'image/webp'],
      file_size_limit: 10 * 1024 * 1024,
    });
  });

  it('an upload URL works once, with no key', async () => {
    ({ uploadUrl } = await files.createUploadUrl({
      purpose: 'evidence',
      objectKey,
      contentType: 'image/jpeg',
    }));
    expect((await put(uploadUrl, photo, 'image/jpeg')).status).toBe(200);
    const replay = await put(uploadUrl, jpegBytes(64), 'image/jpeg');
    expect(replay.ok).toBe(false);
    expect(await replay.text()).toMatch(/409/);
    await expect(
      files.createUploadUrl({ purpose: 'evidence', objectKey, contentType: 'image/jpeg' }),
    ).rejects.toThrow(/already exists/);
  });

  it('a wrong MIME type is rejected by the bucket', async () => {
    const other = files.objectKeyFor('evidence', ENTITY, 'image/jpeg');
    const { uploadUrl: url2 } = await files.createUploadUrl({
      purpose: 'evidence',
      objectKey: other,
      contentType: 'image/jpeg',
    });
    const res = await put(url2, pngBytes(), 'image/png');
    expect(res.ok).toBe(false);
    expect(await res.text()).toMatch(/415/);
  });

  it('the checksum is verified; a mismatching upload is deleted', async () => {
    expect(await files.verifyUpload(objectKey, sha256Hex(photo))).toEqual({
      ok: true,
      sha256: sha256Hex(photo),
      bytes: photo.length,
    });
    const bad = files.objectKeyFor('evidence', ENTITY, 'image/jpeg');
    const { uploadUrl: url3 } = await files.createUploadUrl({
      purpose: 'evidence',
      objectKey: bad,
      contentType: 'image/jpeg',
    });
    expect((await put(url3, jpegBytes(2048), 'image/jpeg')).status).toBe(200);
    expect(await files.verifyUpload(bad, sha256Hex(photo))).toEqual({
      ok: false,
      reason: 'CHECKSUM_MISMATCH',
    });
    expect(await files.verifyUpload(bad, sha256Hex(photo))).toEqual({
      ok: false,
      reason: 'MISSING',
    });
  }, 30_000);

  it('the replica is byte-identical', async () => {
    await files.replicate(objectKey, sha256Hex(photo));
    await files.replicate(objectKey, sha256Hex(photo)); // redelivery is harmless
    expect(await files.hashes(objectKey)).toEqual({
      primary: sha256Hex(photo),
      replica: sha256Hex(photo),
    });
  }, 30_000);

  it('a download URL returns the bytes, then expires', async () => {
    // 5 s, not 1 s: the link's expiry is in whole seconds and our clock may differ slightly from Supabase's.
    const link = await files.createDownloadUrl(objectKey, 5);
    const first = await fetch(link);
    expect(first.status).toBe(200);
    expect(sha256Hex(new Uint8Array(await first.arrayBuffer()))).toBe(sha256Hex(photo));
    await new Promise((done) => setTimeout(done, 8_000));
    expect((await fetch(link)).ok).toBe(false);
  }, 30_000);
});

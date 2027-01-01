// Kernel files against the in-memory store (Plan P1-15; platform spec §8). Unit: no database; the outbox is a
// stub that validates payloads against the event contract. T-FILE-01 runs the same flow on Supabase.
import 'reflect-metadata';
import { EVENTS, type EventName } from '@goparcel/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock } from '../../src/platform/clock/index.js';
import {
  FileIntegrity,
  type FileReferenceSource,
  Files,
  hasEmbeddedMetadata,
  ObjectExistsError,
  sha256Hex,
  sniffContentType,
} from '../../src/platform/files/index.js';
import type { Outbox } from '../../src/platform/outbox/index.js';
import {
  InMemoryObjectStorage,
  jpegBytes,
  pngBytes,
  TEST_BUCKETS,
} from '../support/in-memory-storage';

const ENTITY = '0193b0a0-0000-7000-8000-0000000000e1';

interface Emitted {
  name: EventName;
  aggregateType: string;
  aggregateId: string;
  payload: unknown;
}

describe('kernel files (P1-15)', () => {
  let clock: TestClock;
  let storage: InMemoryObjectStorage;
  let emitted: Emitted[];
  let files: Files;

  /** Issues an upload URL and PUTs `bytes` to it, as the phone would. */
  const upload = async (bytes: Uint8Array, contentType = 'image/jpeg' as const) => {
    const objectKey = files.objectKeyFor('evidence', ENTITY, contentType);
    const { uploadUrl } = await files.createUploadUrl({
      purpose: 'evidence',
      objectKey,
      contentType,
    });
    return { objectKey, uploadUrl, status: storage.put(uploadUrl, bytes, contentType) };
  };

  beforeEach(() => {
    clock = new TestClock('2026-12-10T06:00:00.000Z');
    storage = new InMemoryObjectStorage(clock);
    emitted = [];
    const outbox = {
      emit: (input: Emitted) => {
        EVENTS[input.name].parse(input.payload);
        emitted.push(input);
        return Promise.resolve('event-id');
      },
    } as unknown as Outbox;
    files = new Files(storage, { buckets: TEST_BUCKETS }, outbox, clock);
  });

  it('generates keys <purpose>/<entity>/<uuidv7>.<ext> and refuses any other key', async () => {
    expect(files.objectKeyFor('evidence', ENTITY, 'image/webp')).toMatch(
      new RegExp(`^evidence/${ENTITY}/[0-9a-f-]{36}\\.webp$`),
    );
    for (const objectKey of [
      'evidence/../etc/passwd',
      `evidence/${ENTITY}/not-a-uuid.jpg`,
      `other/${ENTITY}/0193b0a0-0000-7000-8000-000000000001.jpg`,
      `evidence/${ENTITY}/0193b0a0-0000-7000-8000-000000000001.png`,
    ]) {
      await expect(
        files.createUploadUrl({ purpose: 'evidence', objectKey, contentType: 'image/jpeg' }),
      ).rejects.toThrow(/object key/);
    }
  });

  it('upload URLs fit the key and the purpose limits', async () => {
    const objectKey = files.objectKeyFor('evidence', ENTITY, 'image/jpeg');
    await expect(
      files.createUploadUrl({ purpose: 'evidence', objectKey, contentType: 'image/webp' }),
    ).rejects.toThrow(/content type/);
    await expect(
      files.createUploadUrl({
        purpose: 'evidence',
        objectKey,
        contentType: 'image/jpeg',
        maxBytes: 11 * 1024 * 1024,
      }),
    ).rejects.toThrow(/maxBytes/);
  });

  it('an upload URL works once; a key that holds an object gets no new URL; other types are refused', async () => {
    const photo = jpegBytes();
    const { objectKey, uploadUrl, status } = await upload(photo);
    expect(status).toBe(200);
    expect(storage.put(uploadUrl, jpegBytes(64), 'image/jpeg')).toBe(409);
    await expect(
      files.createUploadUrl({ purpose: 'evidence', objectKey, contentType: 'image/jpeg' }),
    ).rejects.toBeInstanceOf(ObjectExistsError);
    expect((await upload(pngBytes())).status).toBe(200); // a .jpg key, but the bytes are checked later
    const other = files.objectKeyFor('evidence', ENTITY, 'image/jpeg');
    const { uploadUrl: url } = await files.createUploadUrl({
      purpose: 'evidence',
      objectKey: other,
      contentType: 'image/jpeg',
    });
    expect(storage.put(url, pngBytes(), 'image/png')).toBe(415);
  });

  it('verifyUpload returns the checksum and size of a good upload', async () => {
    const photo = jpegBytes(4096);
    const { objectKey } = await upload(photo);
    expect(await files.verifyUpload(objectKey, sha256Hex(photo))).toEqual({
      ok: true,
      sha256: sha256Hex(photo),
      bytes: 4096,
    });
    expect(storage.objects.size).toBe(1);
  });

  it('verifyUpload deletes a mismatching, mistyped or oversized upload and says why', async () => {
    const photo = jpegBytes();
    const wrongSum = await upload(photo);
    expect(await files.verifyUpload(wrongSum.objectKey, sha256Hex(jpegBytes(16)))).toEqual({
      ok: false,
      reason: 'CHECKSUM_MISMATCH',
    });
    const png = pngBytes();
    const wrongType = await upload(png);
    expect(await files.verifyUpload(wrongType.objectKey, sha256Hex(png))).toEqual({
      ok: false,
      reason: 'WRONG_TYPE',
    });
    const big = jpegBytes(5000);
    const tooLarge = await upload(big);
    expect(
      await files.verifyUpload(tooLarge.objectKey, sha256Hex(big), { maxBytes: 4000 }),
    ).toEqual({
      ok: false,
      reason: 'TOO_LARGE',
    });
    expect(storage.objects.size).toBe(0);
    const never = files.objectKeyFor('evidence', ENTITY, 'image/jpeg');
    expect(await files.verifyUpload(never, sha256Hex(photo))).toEqual({
      ok: false,
      reason: 'MISSING',
    });
    await expect(files.verifyUpload(never, 'ABC')).rejects.toThrow(/SHA-256/);
  });

  it('reads the real type from the bytes', () => {
    expect(sniffContentType(jpegBytes())).toBe('image/jpeg');
    const webp = new Uint8Array(16);
    webp.set(new TextEncoder().encode('RIFF'), 0);
    webp.set(new TextEncoder().encode('WEBP'), 8);
    expect(sniffContentType(webp)).toBe('image/webp');
    expect(sniffContentType(pngBytes())).toBeNull();
  });

  it('download URLs last 60 s by default and expire', async () => {
    const photo = jpegBytes();
    const { objectKey } = await upload(photo);
    const url = await files.createDownloadUrl(objectKey);
    expect(storage.get(url)).toEqual({ status: 200, bytes: photo });
    clock.advance(60_000);
    expect(storage.get(url).status).toBe(400);
    await expect(files.createDownloadUrl(objectKey, 0)).rejects.toThrow(/TTL/);
    await expect(files.createDownloadUrl(objectKey, 3_601)).rejects.toThrow(/TTL/);
  });

  it('scheduleReplication emits platform.file.verified with ids and the checksum only', async () => {
    const photo = jpegBytes();
    const { objectKey } = await upload(photo);
    await files.scheduleReplication(objectKey, sha256Hex(photo));
    expect(emitted).toEqual([
      {
        name: 'platform.file.verified',
        aggregateType: 'file.evidence',
        aggregateId: objectKey.split('/')[2]?.split('.')[0],
        payload: { purpose: 'evidence', objectKey, sha256: sha256Hex(photo) },
      },
    ]);
  });

  it('replicate copies byte-identically, tolerates redelivery and refuses a corrupt copy', async () => {
    const photo = jpegBytes();
    const { objectKey } = await upload(photo);
    await files.onFileVerified({ objectKey, sha256: sha256Hex(photo) });
    const replica = await storage.download('evidence-replica', objectKey);
    expect(replica?.bytes).toEqual(photo);
    await files.replicate(objectKey, sha256Hex(photo)); // redelivered event
    expect(await files.hashes(objectKey)).toEqual({
      primary: sha256Hex(photo),
      replica: sha256Hex(photo),
    });

    storage.corrupt('evidence-replica', objectKey);
    await expect(files.replicate(objectKey, sha256Hex(photo))).rejects.toThrow(/checksum/);
    expect(await storage.download('evidence-replica', objectKey)).toBeNull(); // removed; the retry re-copies
    await files.replicate(objectKey, sha256Hex(photo));
    expect((await files.hashes(objectKey)).replica).toBe(sha256Hex(photo));
  });

  it('the integrity sweep re-hashes both copies of each sampled reference', async () => {
    const good = jpegBytes(1000);
    const a = await upload(good);
    await files.replicate(a.objectKey, sha256Hex(good));
    const unreplicated = jpegBytes(1200);
    const b = await upload(unreplicated);
    const source: FileReferenceSource = {
      name: 'test.photos',
      sample: () =>
        Promise.resolve([
          { objectKey: a.objectKey, sha256: sha256Hex(good) },
          { objectKey: b.objectKey, sha256: sha256Hex(unreplicated) },
        ]),
    };
    const integrity = new FileIntegrity(files);
    integrity.register(source);
    expect(() => {
      integrity.register(source);
    }).toThrow(/twice/);
    storage.corrupt('evidence', a.objectKey);
    expect(await integrity.run()).toEqual({
      checked: 2,
      problems: [
        { source: 'test.photos', problem: 'PRIMARY_MISMATCH' },
        { source: 'test.photos', problem: 'REPLICA_MISSING' },
      ],
    });
    expect(await new FileIntegrity(files).run()).toEqual({ checked: 0, problems: [] });
  });

  it('T-EVD-01 (kernel, P6-06): verifyUpload with refuseMetadata deletes a photo carrying EXIF/XMP (reason METADATA); read returns the bytes only when the SHA-256 matches, per copy; discardUnverified removes an unverified object', async () => {
    const withExif = jpegBytes(1024);
    withExif.set([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10], 0); // SOI, then an APP1 (EXIF) segment
    expect(hasEmbeddedMetadata(withExif)).toBe(true);
    expect(hasEmbeddedMetadata(jpegBytes())).toBe(false);
    const webpExif = new Uint8Array(32);
    webpExif.set(new TextEncoder().encode('RIFF'), 0);
    webpExif.set(new TextEncoder().encode('WEBP'), 8);
    webpExif.set(new TextEncoder().encode('EXIF'), 12);
    expect(hasEmbeddedMetadata(webpExif)).toBe(true);

    const tagged = await upload(withExif);
    // Without the option the kernel keeps its P1 behaviour (vehicle and ticket uploads).
    expect((await files.verifyUpload(tagged.objectKey, sha256Hex(withExif))).ok).toBe(true);
    const again = await upload(withExif);
    expect(
      await files.verifyUpload(again.objectKey, sha256Hex(withExif), { refuseMetadata: true }),
    ).toEqual({ ok: false, reason: 'METADATA' });
    expect(await storage.download('evidence', again.objectKey)).toBeNull();

    const photo = jpegBytes(3000);
    const { objectKey } = await upload(photo);
    expect(await files.read(objectKey, sha256Hex(photo))).toEqual(photo);
    expect(await files.read(objectKey, sha256Hex(jpegBytes(16)))).toBeNull(); // wrong recorded hash
    expect(await files.read(objectKey, sha256Hex(photo), 'replica')).toBeNull(); // not replicated yet
    await files.replicate(objectKey, sha256Hex(photo));
    storage.corrupt('evidence', objectKey);
    expect(await files.read(objectKey, sha256Hex(photo))).toBeNull();
    expect(await files.read(objectKey, sha256Hex(photo), 'replica')).toEqual(photo);
    const replicaLink = storage.get(await files.createDownloadUrl(objectKey, 300, 'replica'));
    expect(replicaLink).toEqual({ status: 200, bytes: photo }); // the replica link serves the good copy

    const stale = await upload(jpegBytes(500));
    await files.discardUnverified(stale.objectKey);
    expect(await storage.download('evidence', stale.objectKey)).toBeNull();
  });

  it('T-EVD-07 (kernel, P6-06): evidence_export is server-written — no upload URL; putObject writes once, checks the real type and refuses client purposes', async () => {
    const key = files.objectKeyFor('evidence_export', ENTITY, 'application/zip');
    await expect(
      files.createUploadUrl({
        purpose: 'evidence_export',
        objectKey: key,
        contentType: 'application/zip',
      }),
    ).rejects.toThrow(/server only/);
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    await files.putObject(key, zip);
    expect((await storage.download('evidence-export', key))?.bytes).toEqual(zip);
    await expect(files.putObject(key, zip)).rejects.toBeInstanceOf(ObjectExistsError);
    const other = files.objectKeyFor('evidence_export', ENTITY, 'application/zip');
    await expect(files.putObject(other, jpegBytes())).rejects.toThrow(/not application\/zip/);
    const photoKey = files.objectKeyFor('evidence', ENTITY, 'image/jpeg');
    await expect(files.putObject(photoKey, jpegBytes())).rejects.toThrow(/uploaded by clients/);
  });

  it('T-EVD-05 (kernel, P6-06): the integrity sweep tells the owning source about each problem; a failing onProblem does not stop the sweep', async () => {
    const photo = jpegBytes(900);
    const a = await upload(photo);
    await files.replicate(a.objectKey, sha256Hex(photo));
    storage.corrupt('evidence', a.objectKey);
    const told: string[] = [];
    const integrity = new FileIntegrity(files);
    integrity.register({
      name: 'test.failing',
      sample: () => Promise.resolve([{ objectKey: a.objectKey, sha256: sha256Hex(photo) }]),
      onProblem: () => Promise.reject(new Error('down')),
    });
    integrity.register({
      name: 'test.owner',
      sample: () => Promise.resolve([{ objectKey: a.objectKey, sha256: sha256Hex(photo) }]),
      onProblem: (ref, problem) => {
        told.push(`${ref.objectKey}:${problem}`);
        return Promise.resolve();
      },
    });
    const result = await integrity.run();
    expect(result.problems).toHaveLength(2);
    expect(told).toEqual([`${a.objectKey}:PRIMARY_MISMATCH`]);
  });
});

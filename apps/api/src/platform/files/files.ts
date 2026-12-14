// Kernel `files` (platform spec §8; architecture §9.4). Modules own their file references; the kernel issues
// signed URLs, verifies what was uploaded (size, real type from the bytes, SHA-256) and copies verified objects
// to the replica bucket, the only copy of record (database backups hold no objects; spike report §4c).
import { createHash } from 'node:crypto';
import {
  FILE_EXTENSIONS,
  FILE_PURPOSES,
  type FileContentType,
  type FilePurpose,
  type ObjectKeyParts,
  parseObjectKey,
  SHA256_HEX,
} from '@goparcel/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../clock/clock.js';
import { OnEvent } from '../outbox/on-event.js';
import { Outbox } from '../outbox/outbox.js';
import { ObjectExistsError, ObjectStorage } from './object-storage.js';

export interface BucketPair {
  readonly primary: string;
  readonly replica: string;
}

export interface FilesOptions {
  readonly buckets: Readonly<Record<FilePurpose, BucketPair>>;
}

export const FILES_OPTIONS = Symbol('FILES_OPTIONS');

export interface UploadRequest {
  readonly purpose: FilePurpose;
  readonly objectKey: string;
  readonly contentType: FileContentType;
  /** The module's own limit, at most the purpose's; checked again by verifyUpload. */
  readonly maxBytes?: number;
}

export type VerificationFailure = 'MISSING' | 'TOO_LARGE' | 'WRONG_TYPE' | 'CHECKSUM_MISMATCH';

export type FileVerification =
  | { readonly ok: true; readonly sha256: string; readonly bytes: number }
  | { readonly ok: false; readonly reason: VerificationFailure };

export const DEFAULT_DOWNLOAD_TTL_SECONDS = 60;
const MAX_DOWNLOAD_TTL_SECONDS = 3_600;

export const sha256Hex = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

/** The type the bytes really are (magic numbers), whatever the upload claimed. */
export function sniffContentType(bytes: Uint8Array): FileContentType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  const ascii = (from: number, to: number): string =>
    String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 5 && ascii(0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

@Injectable()
export class Files {
  constructor(
    private readonly storage: ObjectStorage,
    @Inject(FILES_OPTIONS) private readonly options: FilesOptions,
    private readonly outbox: Outbox,
    private readonly clock: Clock,
  ) {}

  /** A new key `<purpose>/<entity id>/<uuidv7>.<ext>`; modules never build keys from user input. */
  objectKeyFor(purpose: FilePurpose, entityId: string, contentType: FileContentType): string {
    const key = `${purpose}/${entityId}/${uuidv7({ msecs: this.clock.now().getTime() })}.${FILE_EXTENSIONS[contentType]}`;
    this.parse(key, purpose);
    return key;
  }

  /** Signed, write-once upload URL in the purpose's private bucket. */
  async createUploadUrl(request: UploadRequest): Promise<{ uploadUrl: string }> {
    const parts = this.parse(request.objectKey, request.purpose);
    const spec = FILE_PURPOSES[request.purpose];
    const allowed: readonly FileContentType[] = spec.contentTypes;
    if (parts.contentType !== request.contentType || !allowed.includes(request.contentType)) {
      throw new Error(`content type ${request.contentType} does not fit ${request.purpose} key`);
    }
    if (
      request.maxBytes !== undefined &&
      !(request.maxBytes > 0 && request.maxBytes <= spec.maxBytes)
    ) {
      throw new Error(`maxBytes for ${request.purpose} must be 1..${String(spec.maxBytes)}`);
    }
    const uploadUrl = await this.storage.createSignedUploadUrl(
      this.bucketsFor(parts).primary,
      request.objectKey,
    );
    return { uploadUrl };
  }

  /**
   * Downloads the uploaded object and checks size, real type and SHA-256. On any failure the object is
   * deleted and the reason returned; the owning module records it.
   */
  async verifyUpload(
    objectKey: string,
    expectedSha256: string,
    options: { maxBytes?: number } = {},
  ): Promise<FileVerification> {
    const parts = this.parse(objectKey);
    if (!SHA256_HEX.test(expectedSha256))
      throw new Error('expected SHA-256 must be 64 lowercase hex');
    const bucket = this.bucketsFor(parts).primary;
    const object = await this.storage.download(bucket, objectKey);
    if (object === null) return { ok: false, reason: 'MISSING' };

    const limit = Math.min(options.maxBytes ?? Infinity, FILE_PURPOSES[parts.purpose].maxBytes);
    const sha256 = sha256Hex(object.bytes);
    let reason: VerificationFailure | null = null;
    if (object.bytes.length > limit) reason = 'TOO_LARGE';
    else if (sniffContentType(object.bytes) !== parts.contentType) reason = 'WRONG_TYPE';
    else if (sha256 !== expectedSha256) reason = 'CHECKSUM_MISMATCH';
    if (reason !== null) {
      await this.storage.remove(bucket, objectKey);
      return { ok: false, reason };
    }
    return { ok: true, sha256, bytes: object.bytes.length };
  }

  /** Signed GET URL; 60 s unless the module needs longer (at most 1 hour). */
  async createDownloadUrl(
    objectKey: string,
    ttlSeconds = DEFAULT_DOWNLOAD_TTL_SECONDS,
  ): Promise<string> {
    const parts = this.parse(objectKey);
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_DOWNLOAD_TTL_SECONDS) {
      throw new Error(`download TTL must be 1..${String(MAX_DOWNLOAD_TTL_SECONDS)} seconds`);
    }
    return this.storage.createSignedDownloadUrl(
      this.bucketsFor(parts).primary,
      objectKey,
      ttlSeconds,
    );
  }

  /**
   * Called by the owning module, in the transaction that records the verified upload: emits
   * `platform.file.verified`, so the worker replicates the object exactly when the record commits.
   */
  async scheduleReplication(objectKey: string, sha256: string): Promise<void> {
    const parts = this.parse(objectKey);
    await this.outbox.emit({
      name: 'platform.file.verified',
      aggregateType: `file.${parts.purpose}`,
      aggregateId: parts.fileId,
      payload: { purpose: parts.purpose, objectKey, sha256 },
    });
  }

  /** Worker: copies the object to the replica bucket and re-verifies its SHA-256 (retried on failure). */
  @OnEvent('platform.file.verified', { handler: 'platform.files-replicate' })
  async onFileVerified(payload: { objectKey: string; sha256: string }): Promise<void> {
    await this.replicate(payload.objectKey, payload.sha256);
  }

  async replicate(objectKey: string, sha256: string): Promise<void> {
    const parts = this.parse(objectKey);
    const { primary, replica } = this.bucketsFor(parts);
    try {
      await this.storage.copy(primary, objectKey, replica);
    } catch (error) {
      // A redelivered event finds the copy made last time; it is re-verified below.
      if (!(error instanceof ObjectExistsError)) throw error;
    }
    const copy = await this.storage.download(replica, objectKey);
    if (copy === null)
      throw new Error(`replica of ${parts.purpose} file ${parts.fileId} is missing`);
    if (sha256Hex(copy.bytes) !== sha256) {
      await this.storage.remove(replica, objectKey);
      throw new Error(`replica of ${parts.purpose} file ${parts.fileId} failed its checksum`);
    }
  }

  /** Both stored copies of an object, for the integrity sweep. */
  async hashes(objectKey: string): Promise<{ primary: string | null; replica: string | null }> {
    const parts = this.parse(objectKey);
    const { primary, replica } = this.bucketsFor(parts);
    const [a, b] = await Promise.all([
      this.storage.download(primary, objectKey),
      this.storage.download(replica, objectKey),
    ]);
    return {
      primary: a === null ? null : sha256Hex(a.bytes),
      replica: b === null ? null : sha256Hex(b.bytes),
    };
  }

  private parse(objectKey: string, purpose?: FilePurpose): ObjectKeyParts {
    const parts = parseObjectKey(objectKey);
    if (parts === null || (purpose !== undefined && purpose !== parts.purpose)) {
      throw new Error(`not a ${purpose ?? 'file'} object key`);
    }
    return parts;
  }

  private bucketsFor(parts: ObjectKeyParts): BucketPair {
    return this.options.buckets[parts.purpose];
  }
}

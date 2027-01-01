// Kernel `files` (platform spec §8; architecture §9.4). Modules own their file references; the kernel issues
// signed URLs, verifies what was uploaded (size, real type from the bytes, SHA-256) and copies verified objects
// to the replica bucket, the only copy of record (database backups hold no objects; spike report §4c).
import { createHash } from 'node:crypto';
import {
  FILE_EXTENSIONS,
  FILE_PURPOSES,
  type FileContentType,
  type FilePurpose,
  type FilePurposeSpec,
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

export type VerificationFailure =
  'MISSING' | 'TOO_LARGE' | 'WRONG_TYPE' | 'CHECKSUM_MISMATCH' | 'METADATA';

/** Which stored copy to read or link: the primary, or the replica (the copy of record after an integrity failure). */
export type FileCopy = 'primary' | 'replica';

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
  if (bytes.length >= 4 && ascii(0, 4) === 'PK\u0003\u0004') return 'application/zip';
  return null;
}

/**
 * True when an image carries embedded metadata that can hold a location or device details: a JPEG APP1 segment (EXIF or
 * XMP) or a WebP `EXIF` / `XMP ` chunk. A canvas re-encode (arch §8.10 step 1) writes none, so an evidence photo with
 * metadata did not come through the in-page camera and could leak where it was taken (custody spec §9.2, P6-06).
 */
export function hasEmbeddedMetadata(bytes: Uint8Array): boolean {
  const type = sniffContentType(bytes);
  if (type === 'image/jpeg') {
    let at = 2;
    while (at + 4 <= bytes.length && bytes[at] === 0xff) {
      const marker = bytes[at + 1] ?? 0;
      if (marker === 0xda || marker === 0xd9) return false; // start of scan / end of image: no more headers
      if (marker === 0xe1) return true; // APP1: EXIF or XMP
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        at += 2;
        continue;
      }
      at += 2 + (((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0));
    }
    return false;
  }
  if (type === 'image/webp') {
    const ascii = (from: number): string => String.fromCharCode(...bytes.subarray(from, from + 4));
    let at = 12;
    while (at + 8 <= bytes.length) {
      const id = ascii(at);
      if (id === 'EXIF' || id === 'XMP ') return true;
      const size =
        (bytes[at + 4] ?? 0) |
        ((bytes[at + 5] ?? 0) << 8) |
        ((bytes[at + 6] ?? 0) << 16) |
        ((bytes[at + 7] ?? 0) << 24);
      at += 8 + size + (size % 2);
    }
    return false;
  }
  return false;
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
    const spec: FilePurposeSpec = FILE_PURPOSES[request.purpose];
    if (spec.serverWritten === true) {
      throw new Error(`${request.purpose} files are written by the server only`);
    }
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
    options: { maxBytes?: number; refuseMetadata?: boolean } = {},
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
    else if (options.refuseMetadata === true && hasEmbeddedMetadata(object.bytes))
      reason = 'METADATA';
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
    copy: FileCopy = 'primary',
  ): Promise<string> {
    const parts = this.parse(objectKey);
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_DOWNLOAD_TTL_SECONDS) {
      throw new Error(`download TTL must be 1..${String(MAX_DOWNLOAD_TTL_SECONDS)} seconds`);
    }
    return this.storage.createSignedDownloadUrl(
      this.bucketsFor(parts)[copy],
      objectKey,
      ttlSeconds,
    );
  }

  /**
   * The bytes of a stored copy, checked against the SHA-256 the owning module recorded (custody spec §9.6 step 1: the
   * export verifies every original while reading it). Null when the copy is missing or does not match.
   */
  async read(
    objectKey: string,
    sha256: string,
    copy: FileCopy = 'primary',
  ): Promise<Uint8Array | null> {
    const parts = this.parse(objectKey);
    const object = await this.storage.download(this.bucketsFor(parts)[copy], objectKey);
    if (object === null || sha256Hex(object.bytes) !== sha256) return null;
    return object.bytes;
  }

  /**
   * Server-side write of a file of a server-written purpose (the evidence export, custody spec §9.6 step 4) to its
   * private primary bucket. Write-once: an existing key throws `ObjectExistsError`. The real type is checked.
   */
  async putObject(objectKey: string, bytes: Uint8Array): Promise<void> {
    const parts = this.parse(objectKey);
    const spec: FilePurposeSpec = FILE_PURPOSES[parts.purpose];
    if (spec.serverWritten !== true)
      throw new Error(`${parts.purpose} files are uploaded by clients`);
    if (bytes.length > spec.maxBytes)
      throw new Error(`${parts.purpose} file is over its size limit`);
    if (sniffContentType(bytes) !== parts.contentType) {
      throw new Error(`${parts.purpose} file is not ${parts.contentType}`);
    }
    await this.storage.upload(this.bucketsFor(parts).primary, objectKey, bytes, parts.contentType);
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

  /**
   * Deletes an upload that was never verified (custody spec §9.2 step 1: a retry of a PENDING photo whose earlier
   * upload was not completed). The owning module calls it only for objects it has not recorded as verified; verified
   * objects are write-once and never removed here.
   */
  async discardUnverified(objectKey: string): Promise<void> {
    const parts = this.parse(objectKey);
    await this.storage.remove(this.bucketsFor(parts).primary, objectKey);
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

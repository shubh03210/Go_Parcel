// In-memory object store for kernel unit tests (platform spec §10). Behaves like Supabase Storage where the
// kernel depends on it: upload URLs are write-once (409), buckets refuse other content types (415) and
// oversized files (413), signed download URLs expire with the test clock.
import type { FilePurpose } from '@goparcel/contracts';
import { type BucketPair } from '../../src/platform/files/index.js';
import type { Clock } from '../../src/platform/clock/index.js';
import {
  ObjectExistsError,
  ObjectStorage,
  type StoredObject,
} from '../../src/platform/files/index.js';

export interface MemoryBucketRules {
  readonly contentTypes: readonly string[];
  readonly maxBytes: number;
}

export const TEST_BUCKETS: Readonly<Record<FilePurpose, BucketPair>> = {
  evidence: { primary: 'evidence', replica: 'evidence-replica' },
  ticket: { primary: 'ticket', replica: 'ticket-replica' },
  vehicle_document: { primary: 'vehicle-document', replica: 'vehicle-document-replica' },
  evidence_export: { primary: 'evidence-export', replica: 'evidence-export-replica' },
};

const EVIDENCE_RULES: MemoryBucketRules = {
  contentTypes: ['image/jpeg', 'image/webp'],
  maxBytes: 10 * 1024 * 1024,
};

const TICKET_RULES: MemoryBucketRules = {
  contentTypes: ['image/jpeg', 'image/webp', 'application/pdf'],
  maxBytes: 10 * 1024 * 1024,
};

const EXPORT_RULES: MemoryBucketRules = {
  contentTypes: ['application/zip'],
  maxBytes: 100 * 1024 * 1024,
};

interface PendingUpload {
  readonly bucket: string;
  readonly key: string;
  used: boolean;
}

export class InMemoryObjectStorage extends ObjectStorage {
  readonly objects = new Map<string, StoredObject>();
  private readonly uploads = new Map<string, PendingUpload>();
  private readonly downloads = new Map<
    string,
    { bucket: string; key: string; expiresAt: number }
  >();
  private next = 0;

  constructor(
    private readonly clock: Clock,
    private readonly rules: Readonly<Record<string, MemoryBucketRules>> = {
      evidence: EVIDENCE_RULES,
      'evidence-replica': EVIDENCE_RULES,
      ticket: TICKET_RULES,
      'ticket-replica': TICKET_RULES,
      'vehicle-document': TICKET_RULES,
      'vehicle-document-replica': TICKET_RULES,
      'evidence-export': EXPORT_RULES,
      'evidence-export-replica': EXPORT_RULES,
    },
  ) {
    super();
  }

  private static id(bucket: string, key: string): string {
    return `${bucket}/${key}`;
  }

  createSignedUploadUrl(bucket: string, key: string): Promise<string> {
    if (this.objects.has(InMemoryObjectStorage.id(bucket, key))) {
      return Promise.reject(new ObjectExistsError(bucket));
    }
    const url = `memory://upload/${String(++this.next)}`;
    this.uploads.set(url, { bucket, key, used: false });
    return Promise.resolve(url);
  }

  createSignedDownloadUrl(bucket: string, key: string, ttlSeconds: number): Promise<string> {
    const url = `memory://download/${String(++this.next)}`;
    this.downloads.set(url, {
      bucket,
      key,
      expiresAt: this.clock.now().getTime() + ttlSeconds * 1000,
    });
    return Promise.resolve(url);
  }

  download(bucket: string, key: string): Promise<StoredObject | null> {
    return Promise.resolve(this.objects.get(InMemoryObjectStorage.id(bucket, key)) ?? null);
  }

  upload(bucket: string, key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    const id = InMemoryObjectStorage.id(bucket, key);
    if (this.objects.has(id)) return Promise.reject(new ObjectExistsError(bucket));
    const rules = this.rules[bucket];
    if (rules !== undefined && !rules.contentTypes.includes(contentType)) {
      return Promise.reject(new Error('upload: content type refused (415)'));
    }
    this.objects.set(id, { bytes: bytes.slice(), contentType });
    return Promise.resolve();
  }

  copy(fromBucket: string, key: string, toBucket: string): Promise<void> {
    const source = this.objects.get(InMemoryObjectStorage.id(fromBucket, key));
    if (source === undefined) return Promise.reject(new Error('copy: source not found'));
    if (this.objects.has(InMemoryObjectStorage.id(toBucket, key))) {
      return Promise.reject(new ObjectExistsError(toBucket));
    }
    this.objects.set(InMemoryObjectStorage.id(toBucket, key), {
      ...source,
      bytes: source.bytes.slice(),
    });
    return Promise.resolve();
  }

  remove(bucket: string, key: string): Promise<void> {
    this.objects.delete(InMemoryObjectStorage.id(bucket, key));
    return Promise.resolve();
  }

  /** What a phone does with an upload URL: a PUT with the file. Returns the HTTP status the store answers. */
  put(url: string, bytes: Uint8Array, contentType: string): number {
    const upload = this.uploads.get(url);
    if (upload === undefined) return 400;
    const id = InMemoryObjectStorage.id(upload.bucket, upload.key);
    if (upload.used || this.objects.has(id)) return 409;
    const rules = this.rules[upload.bucket];
    if (rules !== undefined && !rules.contentTypes.includes(contentType)) return 415;
    if (rules !== undefined && bytes.length > rules.maxBytes) return 413;
    upload.used = true;
    this.objects.set(id, { bytes: bytes.slice(), contentType });
    return 200;
  }

  /** What a browser does with a download URL. */
  get(url: string): { status: number; bytes?: Uint8Array } {
    const link = this.downloads.get(url);
    if (link === undefined || this.clock.now().getTime() >= link.expiresAt) return { status: 400 };
    const object = this.objects.get(InMemoryObjectStorage.id(link.bucket, link.key));
    return object === undefined ? { status: 404 } : { status: 200, bytes: object.bytes };
  }

  /** Test hook: replace an object's bytes (simulates corruption). */
  corrupt(bucket: string, key: string): void {
    const object = this.objects.get(InMemoryObjectStorage.id(bucket, key));
    if (object === undefined) throw new Error('corrupt: no such object');
    const bytes = object.bytes.slice();
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
    this.objects.set(InMemoryObjectStorage.id(bucket, key), { ...object, bytes });
  }
}

/** A tiny but real JPEG-signed payload: SOI marker, random body, EOI marker. */
export function jpegBytes(size = 2048): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) % 256;
  bytes.set([0xff, 0xd8, 0xff, 0xe0], 0);
  bytes.set([0xff, 0xd9], size - 2);
  return bytes;
}

/** PNG signature: an allowed-looking upload that is not JPEG or WebP. */
export function pngBytes(size = 512): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes;
}

/** A minimal PDF-signed payload. */
export function pdfBytes(size = 1024): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 13 + 5) % 256;
  bytes.set([0x25, 0x50, 0x44, 0x46, 0x2d], 0);
  return bytes;
}

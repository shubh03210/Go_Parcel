// Port to the object store (platform spec §8). Supabase Storage implements it in the interim; the S3 replica
// with Object Lock replaces the replica side in P10-00a. Tests use an in-memory store. Buckets are created
// by scripts/storage-setup.mts, not through this port.

export interface StoredObject {
  readonly bytes: Uint8Array;
  /** As recorded by the store from the upload's Content-Type; null when unknown. */
  readonly contentType: string | null;
}

/** The key already holds an object: uploads and copies never overwrite (evidence is write-once). */
export class ObjectExistsError extends Error {
  constructor(bucket: string) {
    super(`object already exists in bucket ${bucket}`);
    this.name = 'ObjectExistsError';
  }
}

export abstract class ObjectStorage {
  /** A URL the client PUTs the file to, once, with no key. Throws ObjectExistsError if the key is taken. */
  abstract createSignedUploadUrl(bucket: string, key: string): Promise<string>;
  /** A GET URL valid for `ttlSeconds`. */
  abstract createSignedDownloadUrl(
    bucket: string,
    key: string,
    ttlSeconds: number,
  ): Promise<string>;
  /** The object, or null when it does not exist. */
  abstract download(bucket: string, key: string): Promise<StoredObject | null>;
  /**
   * Server-side write of a new object (the evidence export, custody spec §9.6). Never overwrites: throws
   * ObjectExistsError if the key is taken.
   */
  abstract upload(
    bucket: string,
    key: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<void>;
  /** Copies an object to the same key in another bucket. Throws ObjectExistsError if the target exists. */
  abstract copy(fromBucket: string, key: string, toBucket: string): Promise<void>;
  /** Deletes the object; succeeds when it is already gone. */
  abstract remove(bucket: string, key: string): Promise<void>;
}

/** Used when SUPABASE_URL / SUPABASE_SECRET_KEY are not set (local and ci only; env.ts refuses it elsewhere). */
export class UnconfiguredStorage extends ObjectStorage {
  private static error(): Error {
    return new Error('object storage is not configured (set SUPABASE_URL and SUPABASE_SECRET_KEY)');
  }

  createSignedUploadUrl(): Promise<string> {
    return Promise.reject(UnconfiguredStorage.error());
  }

  createSignedDownloadUrl(): Promise<string> {
    return Promise.reject(UnconfiguredStorage.error());
  }

  download(): Promise<StoredObject | null> {
    return Promise.reject(UnconfiguredStorage.error());
  }

  upload(): Promise<void> {
    return Promise.reject(UnconfiguredStorage.error());
  }

  copy(): Promise<void> {
    return Promise.reject(UnconfiguredStorage.error());
  }

  remove(): Promise<void> {
    return Promise.reject(UnconfiguredStorage.error());
  }
}

// Supabase Storage adapter (interim object store; spike report §4c). Private buckets only: objects are reached
// through short-lived signed URLs, never public ones. The secret key stays on the server.
import { createClient } from '@supabase/supabase-js';
import { ObjectExistsError, ObjectStorage, type StoredObject } from './object-storage.js';

interface StorageErrorLike {
  readonly message?: string | undefined;
  readonly statusCode?: string | number | undefined;
  readonly status?: number | undefined;
}

const isExists = (error: StorageErrorLike): boolean =>
  String(error.statusCode) === '409' || /already exists/i.test(error.message ?? '');

const isNotFound = (error: StorageErrorLike): boolean =>
  String(error.statusCode) === '404' ||
  error.status === 404 ||
  /not.?found/i.test(error.message ?? '');

/** Error text from the store; it carries no secret (keys travel in headers, not messages). */
const fail = (what: string, error: StorageErrorLike): Error =>
  new Error(`storage ${what} failed: ${error.message ?? 'unknown error'}`);

export class SupabaseObjectStorage extends ObjectStorage {
  private readonly client: ReturnType<typeof createClient>;

  constructor(url: string, secretKey: string) {
    super();
    this.client = createClient(url, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async createSignedUploadUrl(bucket: string, key: string): Promise<string> {
    const { data, error } = await this.client.storage.from(bucket).createSignedUploadUrl(key);
    if (error !== null) {
      if (isExists(error)) throw new ObjectExistsError(bucket);
      throw fail('signed upload URL', error);
    }
    return data.signedUrl;
  }

  async createSignedDownloadUrl(bucket: string, key: string, ttlSeconds: number): Promise<string> {
    const { data, error } = await this.client.storage.from(bucket).createSignedUrl(key, ttlSeconds);
    if (error !== null) throw fail('signed download URL', error);
    return data.signedUrl;
  }

  async download(bucket: string, key: string): Promise<StoredObject | null> {
    const { data, error } = await this.client.storage.from(bucket).download(key);
    if (error !== null) {
      if (
        isNotFound(error) ||
        isNotFound((error as { originalError?: StorageErrorLike }).originalError ?? {})
      )
        return null;
      throw fail('download', error);
    }
    return {
      bytes: new Uint8Array(await data.arrayBuffer()),
      contentType: data.type === '' ? null : data.type,
    };
  }

  async upload(bucket: string, key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    const { error } = await this.client.storage
      .from(bucket)
      .upload(key, bytes, { contentType, upsert: false });
    if (error !== null) {
      if (isExists(error)) throw new ObjectExistsError(bucket);
      throw fail('upload', error);
    }
  }

  async copy(fromBucket: string, key: string, toBucket: string): Promise<void> {
    const { error } = await this.client.storage
      .from(fromBucket)
      .copy(key, key, { destinationBucket: toBucket });
    if (error !== null) {
      if (isExists(error)) throw new ObjectExistsError(toBucket);
      throw fail('copy', error);
    }
  }

  async remove(bucket: string, key: string): Promise<void> {
    const { error } = await this.client.storage.from(bucket).remove([key]);
    if (error !== null && !isNotFound(error)) throw fail('remove', error);
  }
}

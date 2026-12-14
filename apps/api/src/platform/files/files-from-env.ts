import { type ApiEnv, FIXED_BUCKETS, type WorkerEnv } from '@goparcel/contracts';
import type { FilesModuleConfig } from './files.module.js';
import { type ObjectStorage, UnconfiguredStorage } from './object-storage.js';
import { SupabaseObjectStorage } from './supabase-storage.js';

type StorageEnv = Pick<
  ApiEnv | WorkerEnv,
  'SUPABASE_URL' | 'SUPABASE_SECRET_KEY' | 'STORAGE_BUCKET_EVIDENCE' | 'STORAGE_BUCKET_REPLICA'
>;

export function objectStorageFromEnv(env: StorageEnv): ObjectStorage {
  return env.SUPABASE_URL !== undefined && env.SUPABASE_SECRET_KEY !== undefined
    ? new SupabaseObjectStorage(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY)
    : new UnconfiguredStorage();
}

/**
 * Storage and bucket names from the validated environment (env.ts requires them outside local and ci); the purposes
 * added after P1 use fixed names (FIXED_BUCKETS).
 */
export function filesConfigFromEnv(env: StorageEnv): FilesModuleConfig {
  return {
    storage: objectStorageFromEnv(env),
    buckets: {
      evidence: { primary: env.STORAGE_BUCKET_EVIDENCE, replica: env.STORAGE_BUCKET_REPLICA },
      ...FIXED_BUCKETS,
    },
  };
}

// Creates the private storage buckets, or updates their rules (platform spec §8). Run by CD before the apps
// start, and by hand for the dev project. Safe to re-run. Each purpose gets a primary and a replica bucket,
// both private, with the purpose's content-type allow-list and size limit (the store refuses others: 415).
// Usage: SUPABASE_URL=… SUPABASE_SECRET_KEY=… node scripts/storage-setup.mts
// (`pnpm --filter @goparcel/api storage:setup` reads ../../.env). Errors never include the key.
import { fileURLToPath } from 'node:url';
import { FILE_PURPOSES, FIXED_BUCKETS, type FilePurpose } from '@goparcel/contracts';
import { createClient } from '@supabase/supabase-js';

export interface BucketNames {
  readonly primary: string;
  readonly replica: string;
}

export type BucketSetupResult = Record<string, 'created' | 'updated'>;

/** Ensures every bucket of every purpose; returns what was done per bucket. */
export async function setupStorage(
  url: string,
  secretKey: string,
  buckets: Readonly<Partial<Record<FilePurpose, BucketNames>>>,
): Promise<BucketSetupResult> {
  const client = createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const result: BucketSetupResult = {};
  for (const purpose of Object.keys(FILE_PURPOSES) as FilePurpose[]) {
    const spec = FILE_PURPOSES[purpose];
    const options = {
      public: false,
      allowedMimeTypes: [...spec.contentTypes],
      fileSizeLimit: spec.maxBytes,
    };
    const pair = buckets[purpose];
    if (pair === undefined) continue;
    for (const bucket of [pair.primary, pair.replica]) {
      const existing = await client.storage.getBucket(bucket);
      const { error } =
        existing.error === null
          ? await client.storage.updateBucket(bucket, options)
          : await client.storage.createBucket(bucket, options);
      if (error !== null) throw new Error(`bucket ${bucket}: ${error.message}`);
      result[bucket] = existing.error === null ? 'updated' : 'created';
    }
  }
  return result;
}

async function main(): Promise<void> {
  const url = process.env['SUPABASE_URL'];
  const key = process.env['SUPABASE_SECRET_KEY'];
  if (url === undefined || url === '' || key === undefined || key === '') {
    throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY are required');
  }
  const name = (variable: string, fallback: string): string => {
    const value = process.env[variable];
    return value === undefined || value === '' ? fallback : value;
  };
  const result = await setupStorage(url, key, {
    evidence: {
      primary: name('STORAGE_BUCKET_EVIDENCE', 'evidence'),
      replica: name('STORAGE_BUCKET_REPLICA', 'evidence-replica'),
    },
    ...FIXED_BUCKETS,
  });
  for (const [bucket, action] of Object.entries(result)) {
    process.stdout.write(`[storage-setup] ${bucket}: ${action}\n`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `[storage-setup] failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}

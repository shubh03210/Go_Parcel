// P0-07: Supabase Storage (architecture §9.4 photos, §14.1 item 4, interim part).
// - private buckets; the server issues a signed upload URL; the client uploads with no key
// - a signed upload URL is single-object: it cannot overwrite, and a private object has no public read
// - replica copy to a second private bucket, verified by SHA-256 (interim target; S3 + Object Lock in P10-00a)
// - Postgres holds only object metadata (no file bytes), so database backups do not contain the files
// Skipped unless SUPABASE_URL and SUPABASE_SECRET_KEY are in ../.env.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const env = Object.fromEntries(readFileSync('../.env', 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l))
  .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; }));
const enabled = Boolean(env.SUPABASE_URL && env.SUPABASE_SECRET_KEY);

const run = Date.now().toString(36);
const PRIMARY = `spike-primary-${run}`;
const REPLICA = `spike-replica-${run}`;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe.skipIf(!enabled)('Supabase Storage (P0-07)', () => {
  const sb = createClient(env.SUPABASE_URL!, env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const photo = randomBytes(150 * 1024); // stands in for a ≤ CFG-PHOTO-MAX-KB JPEG
  const objectPath = `bookings/0190a0a0-0000-7000-8000-000000000001/pickup-${run}.jpg`;

  beforeAll(async () => {
    for (const id of [PRIMARY, REPLICA]) {
      const { error } = await sb.storage.createBucket(id, { public: false, fileSizeLimit: '1MB', allowedMimeTypes: ['image/jpeg'] });
      expect(error).toBeNull();
    }
  });

  afterAll(async () => {
    for (const id of [PRIMARY, REPLICA]) {
      await sb.storage.emptyBucket(id);
      await sb.storage.deleteBucket(id);
    }
  });

  let uploadUrl = '';

  it('signed upload URL: the client uploads with only the URL token (no key)', async () => {
    const { data, error } = await sb.storage.from(PRIMARY).createSignedUploadUrl(objectPath);
    expect(error).toBeNull();
    uploadUrl = data!.signedUrl;
    // What the browser would do: a plain PUT to the signed URL, no apikey header.
    const res = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: photo });
    expect(res.status).toBe(200);
  });

  it('evidence cannot be overwritten: replaying the URL → 409, no new URL for the path; wrong MIME → 415', async () => {
    const replay = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: randomBytes(10) });
    expect(replay.ok).toBe(false);
    expect(await replay.text()).toMatch(/"statusCode":"409"/);

    const second = await sb.storage.from(PRIMARY).createSignedUploadUrl(objectPath);
    expect(second.data).toBeNull();
    expect(second.error?.message).toMatch(/already exists/);

    const other = await sb.storage.from(PRIMARY).createSignedUploadUrl(`bookings/x/${run}.png`);
    const png = await fetch(other.data!.signedUrl, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: randomBytes(10) });
    expect(await png.text()).toMatch(/"statusCode":"415"/);
  });

  it('private: no public read; a short signed download URL returns the exact bytes', async () => {
    const pub = sb.storage.from(PRIMARY).getPublicUrl(objectPath).data.publicUrl;
    expect((await fetch(pub)).ok).toBe(false);
    const { data, error } = await sb.storage.from(PRIMARY).createSignedUrl(objectPath, 60);
    expect(error).toBeNull();
    const body = new Uint8Array(await (await fetch(data!.signedUrl)).arrayBuffer());
    expect(sha(body)).toBe(sha(photo));
  });

  it('replica copy to a second private bucket is byte-identical', async () => {
    const { error } = await sb.storage.from(PRIMARY).copy(objectPath, objectPath, { destinationBucket: REPLICA });
    expect(error).toBeNull();
    const { data } = await sb.storage.from(REPLICA).download(objectPath);
    expect(sha(new Uint8Array(await data!.arrayBuffer()))).toBe(sha(photo));
  });

  it('Postgres keeps only metadata for the object, never the file bytes', async () => {
    const c = new pg.Client({
      connectionString: env.DATABASE_URL!.replace(/[?&]sslmode=[^&]*/, ''),
      ssl: { ca: readFileSync('certs/supabase-prod-ca-2021.crt', 'utf8'), rejectUnauthorized: true },
    });
    await c.connect();
    try {
      const cols = await c.query<{ column_name: string; data_type: string }>(
        "SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'storage' AND table_name = 'objects'");
      expect(cols.rows.some((r) => r.data_type === 'bytea')).toBe(false);
      const row = await c.query<{ size: string; bytes: number }>(
        "SELECT metadata->>'size' AS size, pg_column_size(o.*) AS bytes FROM storage.objects o WHERE bucket_id = $1 AND name = $2",
        [PRIMARY, objectPath]);
      expect(Number(row.rows[0]!.size)).toBe(photo.length); // the file is 150 KB …
      expect(row.rows[0]!.bytes).toBeLessThan(2048);        // … its database row is under 2 KB
      console.log(`[spike] storage.objects row: ${row.rows[0]!.bytes} bytes for a ${photo.length}-byte file`);
    } finally {
      await c.end();
    }
  });
});

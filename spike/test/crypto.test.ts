// P0-08: kernel `crypto` local adapter — envelope format with key version, rotation, and the local → KMS path.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { blindIndex, blindIndexEquals, FieldCrypto, KekProvider, type KeyWrapper, LocalKeyWrapper } from '../src/crypto.js';
import { API_URL } from './helpers.js';

const k = () => randomBytes(32);

/** Stand-in for the P10-00a AWS KMS adapter: same interface, different provider id and key. */
class FakeKmsWrapper implements KeyWrapper {
  readonly provider = KekProvider.AwsKms;
  readonly version = 1;
  calls = 0;
  private readonly inner = new LocalKeyWrapper(new Map([[1, k()]]));
  async wrap(dek: Buffer) { this.calls++; return this.inner.wrap(dek); }
  async unwrap(w: Buffer, v: number) { this.calls++; return this.inner.unwrap(w, v); }
}

const CTX = 'idn_user.phone_enc:0190a0a0-0000-7000-8000-000000000001';

describe('crypto local adapter (P0-08)', () => {
  it('round-trips, and the envelope header carries provider and KEK version', async () => {
    const fc = new FieldCrypto([new LocalKeyWrapper(new Map([[1, k()]]))]);
    const env = await fc.encrypt('+919876543210', CTX);
    expect(env[0]).toBe(0x01);
    expect(env[1]).toBe(KekProvider.Local);
    expect(env.readUInt16BE(2)).toBe(1);
    expect(await fc.decrypt(env, CTX)).toBe('+919876543210');
  });

  it('rejects tampering and a ciphertext moved to another row or column', async () => {
    const fc = new FieldCrypto([new LocalKeyWrapper(new Map([[1, k()]]))]);
    const env = await fc.encrypt('PNR1234567', CTX);
    const tampered = Buffer.from(env); tampered[tampered.length - 20]! ^= 1;
    await expect(fc.decrypt(tampered, CTX)).rejects.toThrow();
    await expect(fc.decrypt(env, 'idn_user.phone_enc:0190a0a0-0000-7000-8000-000000000002')).rejects.toThrow();
    await expect(fc.decrypt(env, 'usr_profile.email_enc:0190a0a0-0000-7000-8000-000000000001')).rejects.toThrow();
  });

  it('reuses one data key within the TTL (one wrap call, not one per field)', async () => {
    const kms = new FakeKmsWrapper();
    const fc = new FieldCrypto([kms]);
    for (let i = 0; i < 50; i++) await fc.encrypt(`v${i}`, CTX);
    expect(kms.calls).toBe(1);
  });

  it('KEK rotation: v1 data still decrypts under v2; rewrap moves it to v2 without touching the body', async () => {
    const v1 = k();
    const old = new FieldCrypto([new LocalKeyWrapper(new Map([[1, v1]]))]);
    const env1 = await old.encrypt('secret', CTX);
    const rotated = new FieldCrypto([new LocalKeyWrapper(new Map([[1, v1], [2, k()]]))]);
    expect(rotated.isCurrent(env1)).toBe(false);
    expect(await rotated.decrypt(env1, CTX)).toBe('secret');
    const env2 = await rotated.rewrap(env1);
    expect(env2.readUInt16BE(2)).toBe(2);
    const tail = 12 + Buffer.byteLength('secret') + 16; // iv + body + tag
    expect(env2.subarray(env2.length - tail)).toEqual(env1.subarray(env1.length - tail)); // unchanged
    expect(await rotated.decrypt(env2, CTX)).toBe('secret');
  });

  it('local → KMS migration (P10-00a): KMS writes, local still reads, rewrap converts', async () => {
    const local = new LocalKeyWrapper(new Map([[1, k()]]));
    const env = await new FieldCrypto([local]).encrypt('beneficiary details', CTX);
    const kms = new FakeKmsWrapper();
    const migrated = new FieldCrypto([kms, local]); // KMS for new writes, local kept for reads until rewrap ends
    expect(await migrated.decrypt(env, CTX)).toBe('beneficiary details');
    const moved = await migrated.rewrap(env);
    expect(moved[1]).toBe(KekProvider.AwsKms);
    expect(await new FieldCrypto([kms]).decrypt(moved, CTX)).toBe('beneficiary details'); // local key no longer needed
  });

  it('stores as bytea and reads back unchanged through Postgres', async () => {
    const fc = new FieldCrypto([new LocalKeyWrapper(new Map([[1, k()]]))]);
    const env = await fc.encrypt('+919876543210', CTX);
    const c = new pg.Client({ connectionString: API_URL });
    await c.connect();
    try {
      const r = await c.query<{ b: Buffer }>('SELECT $1::bytea AS b', [env]);
      expect(Buffer.compare(r.rows[0]!.b, env)).toBe(0);
      expect(await fc.decrypt(r.rows[0]!.b, CTX)).toBe('+919876543210');
    } finally { await c.end(); }
  });

  it('blind index is deterministic per key and differs across keys', () => {
    const phoneKey = k();
    const a = blindIndex(phoneKey, '+919876543210');
    expect(blindIndexEquals(a, blindIndex(phoneKey, '+919876543210'))).toBe(true);
    expect(blindIndexEquals(a, blindIndex(k(), '+919876543210'))).toBe(false);
    expect(a.length).toBe(32);
  });

  it('loads local KEKs from the env format and refuses bad keys', () => {
    const w = LocalKeyWrapper.fromEnv(`1:${k().toString('base64')},2:${k().toString('base64')}`);
    expect(w.version).toBe(2);
    expect(() => LocalKeyWrapper.fromEnv(`1:${randomBytes(16).toString('base64')}`)).toThrow(/32 bytes/);
  });
});

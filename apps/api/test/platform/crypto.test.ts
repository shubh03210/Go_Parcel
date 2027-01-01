// Kernel crypto (Plan P1-13; platform spec §7.1; spike report §6, tests T-CRY-01 … T-CRY-09).
import { randomBytes } from 'node:crypto';
import {
  LOCAL_TEST_BLIND_INDEX_KEYS,
  LOCAL_TEST_CRYPTO_LOCAL_KEKS,
  LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY,
  LOCAL_TEST_OTP_PEPPER,
} from '@goparcel/contracts';
import { describe, expect, it } from 'vitest';
import { TestClock } from '../../src/platform/clock/index.js';
import {
  Crypto,
  DEK_TTL_MS,
  EnvelopeCrypto,
  KEK_PROVIDER,
  type KeyWrapper,
  LocalKeyWrapper,
  LocalEd25519Signer,
  ReencryptRegistry,
  cryptoKeysFromEnv,
  verifyEd25519,
} from '../../src/platform/crypto/index.js';
import { TEST_CRYPTO_KEYS } from '../support/fake-crypto';

const kek = (): Buffer => randomBytes(32);
const local = (...keys: Buffer[]): LocalKeyWrapper =>
  new LocalKeyWrapper(new Map(keys.map((k, i) => [i + 1, k])));

/** Stand-in for the P10-00a AWS KMS adapter: same interface, another provider id and key; counts calls. */
class FakeKmsWrapper implements KeyWrapper {
  readonly provider = KEK_PROVIDER.AWS_KMS;
  readonly version = 1;
  calls = 0;
  private readonly inner = local(kek());
  wrap(dek: Buffer): Promise<Buffer> {
    this.calls += 1;
    return this.inner.wrap(dek);
  }
  unwrap(wrapped: Buffer, version: number): Promise<Buffer> {
    this.calls += 1;
    return this.inner.unwrap(wrapped, version);
  }
}

const CTX = 'idn_user.phone_enc:0193b0a0-0000-7000-8000-000000000001';
const text = (s: string): Buffer => Buffer.from(s, 'utf8');

describe('kernel crypto (P1-13)', () => {
  const clock = new TestClock('2026-12-10T06:00:00.000Z');

  it('T-CRY-01: round-trips, and the header carries format, provider and KEK version', async () => {
    const crypto = new EnvelopeCrypto([local(kek())], clock);
    const envelope = await crypto.encrypt(text('+919876543210'), CTX);
    expect(envelope[0]).toBe(0x01);
    expect(envelope[1]).toBe(KEK_PROVIDER.LOCAL);
    expect(envelope.readUInt16BE(2)).toBe(1);
    expect(envelope.includes(text('9876543210'))).toBe(false);
    expect((await crypto.decrypt(envelope, CTX)).toString()).toBe('+919876543210');
    // Two encryptions of one value differ (random IV).
    expect((await crypto.encrypt(text('+919876543210'), CTX)).equals(envelope)).toBe(false);
  });

  it('T-CRY-02: AAD binding: a value moved to another row or column does not decrypt', async () => {
    const crypto = new EnvelopeCrypto([local(kek())], clock);
    const envelope = await crypto.encrypt(text('PNR1234567'), CTX);
    await expect(
      crypto.decrypt(envelope, 'idn_user.phone_enc:0193b0a0-0000-7000-8000-000000000002'),
    ).rejects.toThrow();
    await expect(
      crypto.decrypt(envelope, 'usr_profile.email_enc:0193b0a0-0000-7000-8000-000000000001'),
    ).rejects.toThrow();
  });

  it('T-CRY-03: tampering anywhere is detected', async () => {
    const crypto = new EnvelopeCrypto([local(kek())], clock);
    const envelope = await crypto.encrypt(text('secret value'), CTX);
    for (const offset of [
      0,
      1,
      7,
      envelope.length - 30,
      envelope.length - 20,
      envelope.length - 1,
    ]) {
      const tampered = Buffer.from(envelope);
      tampered[offset] = (tampered[offset] ?? 0) ^ 1;
      await expect(crypto.decrypt(tampered, CTX), `offset ${String(offset)}`).rejects.toThrow();
    }
    await expect(crypto.decrypt(envelope.subarray(0, 40), CTX)).rejects.toThrow(/truncated|format/);
  });

  it('T-CRY-04: one data key is reused for up to 1 h (one wrap, not one per field)', async () => {
    const kms = new FakeKmsWrapper();
    const crypto = new EnvelopeCrypto([kms], clock);
    for (let i = 0; i < 50; i += 1) await crypto.encrypt(text(`v${String(i)}`), CTX);
    expect(kms.calls).toBe(1);
    clock.advance(DEK_TTL_MS - 1);
    await crypto.encrypt(text('still the same key'), CTX);
    expect(kms.calls).toBe(1);
    clock.advance(1);
    await crypto.encrypt(text('new key'), CTX);
    expect(kms.calls).toBe(2);
  });

  it('T-CRY-05: an older KEK still decrypts after rotation', async () => {
    const v1 = kek();
    const old = new EnvelopeCrypto([local(v1)], clock);
    const envelope = await old.encrypt(text('secret'), CTX);
    const rotated = new EnvelopeCrypto([local(v1, kek())], clock);
    expect(rotated.isCurrent(envelope)).toBe(false);
    expect((await rotated.decrypt(envelope, CTX)).toString()).toBe('secret');
    expect((await rotated.encrypt(text('new'), CTX)).readUInt16BE(2)).toBe(2);
  });

  it('T-CRY-06: rewrap moves a value to the new KEK without touching IV, body or tag', async () => {
    const v1 = kek();
    const envelope = await new EnvelopeCrypto([local(v1)], clock).encrypt(text('secret'), CTX);
    const rotated = new EnvelopeCrypto([local(v1, kek())], clock);
    const moved = await rotated.rewrap(envelope);
    expect(moved.readUInt16BE(2)).toBe(2);
    const tail = 12 + Buffer.byteLength('secret') + 16;
    expect(
      moved.subarray(moved.length - tail).equals(envelope.subarray(envelope.length - tail)),
    ).toBe(true);
    expect((await rotated.decrypt(moved, CTX)).toString()).toBe('secret');
    expect(rotated.isCurrent(moved)).toBe(true);
    expect(await rotated.rewrap(moved)).toBe(moved);
  });

  it('T-CRY-07: local → KMS (P10-00a): KMS writes, local still reads, rewrap converts', async () => {
    const localWrapper = local(kek());
    const envelope = await new EnvelopeCrypto([localWrapper], clock).encrypt(
      text('beneficiary'),
      CTX,
    );
    const kms = new FakeKmsWrapper();
    const migrating = new EnvelopeCrypto([kms, localWrapper], clock);
    expect((await migrating.decrypt(envelope, CTX)).toString()).toBe('beneficiary');
    const moved = await migrating.rewrap(envelope);
    expect(moved[1]).toBe(KEK_PROVIDER.AWS_KMS);
    expect((await new EnvelopeCrypto([kms], clock).decrypt(moved, CTX)).toString()).toBe(
      'beneficiary',
    );
    await expect(new EnvelopeCrypto([localWrapper], clock).decrypt(moved, CTX)).rejects.toThrow(
      /provider/,
    );
  });

  it('T-CRY-08: keys load from the env format; bad keys are refused', () => {
    const keys = cryptoKeysFromEnv({
      CRYPTO_LOCAL_KEKS: `1:${kek().toString('base64')},2:${kek().toString('base64')}`,
      BLIND_INDEX_KEYS: LOCAL_TEST_BLIND_INDEX_KEYS,
      OTP_PEPPER: LOCAL_TEST_OTP_PEPPER,
    });
    expect(keys.wrappers[0]?.version).toBe(2);
    expect(Object.keys(keys.blindIndexKeys).sort()).toEqual([
      'DOCUMENT',
      'EMAIL',
      'HANDOVER_CODE',
      'PHONE',
      'PSEUDONYM',
      'RATE_LIMIT',
      'RECIPIENT_SESSION',
      'REGISTRATION',
      'SESSION',
    ]);
    expect(() =>
      cryptoKeysFromEnv({
        CRYPTO_LOCAL_KEKS: `1:${randomBytes(16).toString('base64')}`,
        BLIND_INDEX_KEYS: LOCAL_TEST_BLIND_INDEX_KEYS,
        OTP_PEPPER: LOCAL_TEST_OTP_PEPPER,
      }),
    ).toThrow(/32 bytes/);
    expect(() => new LocalKeyWrapper(new Map())).toThrow(/no local KEK/);
    expect(LOCAL_TEST_CRYPTO_LOCAL_KEKS.startsWith('1:')).toBe(true);
  });

  it('T-CRY-09: one phone in different formats → one blind index; kinds and keys differ', () => {
    const crypto = new Crypto(TEST_CRYPTO_KEYS, clock);
    const index = crypto.blindIndex('PHONE', '+919876543210');
    for (const written of ['+91 98765 43210', '09876543210', '9876543210', '0091-98765-43210']) {
      expect(crypto.safeEqual(crypto.blindIndex('PHONE', written), index), written).toBe(true);
    }
    expect(index).toHaveLength(32);
    expect(crypto.safeEqual(crypto.blindIndex('PHONE', '+919876543211'), index)).toBe(false);
    // Same input under another kind (another key) gives another value.
    expect(crypto.safeEqual(crypto.blindIndex('RATE_LIMIT', '+919876543210'), index)).toBe(false);
    expect(crypto.safeEqual(crypto.blindIndex('DOCUMENT', '+919876543210'), index)).toBe(false);
    // E-mail is case- and space-insensitive.
    expect(
      crypto.safeEqual(
        crypto.blindIndex('EMAIL', ' Asha@Example.com '),
        crypto.blindIndex('EMAIL', 'asha@example.com'),
      ),
    ).toBe(true);
    expect(() => crypto.blindIndex('PHONE', 'not a phone')).toThrow();
    // Another PHONE key → another index (the key, not just the value, decides).
    const otherKeys = {
      ...TEST_CRYPTO_KEYS,
      blindIndexKeys: { ...TEST_CRYPTO_KEYS.blindIndexKeys, PHONE: kek() },
    };
    expect(
      crypto.safeEqual(new Crypto(otherKeys, clock).blindIndex('PHONE', '+919876543210'), index),
    ).toBe(false);
  });

  it('OTP hashes are bound to the challenge and keyed with the pepper', () => {
    const crypto = new Crypto(TEST_CRYPTO_KEYS, clock);
    const hash = crypto.otpHash('123456', 'challenge-1');
    expect(crypto.safeEqual(crypto.otpHash('123456', 'challenge-1'), hash)).toBe(true);
    expect(crypto.safeEqual(crypto.otpHash('123456', 'challenge-2'), hash)).toBe(false);
    expect(crypto.safeEqual(crypto.otpHash('123457', 'challenge-1'), hash)).toBe(false);
    const otherPepper = new Crypto({ ...TEST_CRYPTO_KEYS, otpPepper: kek() }, clock);
    expect(crypto.safeEqual(otherPepper.otpHash('123456', 'challenge-1'), hash)).toBe(false);
  });

  it('random codes and tokens come from the CSPRNG in the right shape', () => {
    const crypto = new Crypto(TEST_CRYPTO_KEYS, clock);
    const codes = Array.from({ length: 2000 }, () => crypto.randomCode(6));
    expect(codes.every((c) => /^\d{6}$/.test(c))).toBe(true);
    expect(new Set(codes).size).toBeGreaterThan(1980);
    // Every digit appears in every position (no bias towards non-zero leading digits).
    for (let pos = 0; pos < 6; pos += 1) expect(new Set(codes.map((c) => c[pos])).size).toBe(10);
    expect(crypto.randomCode(12)).toMatch(/^\d{12}$/);
    expect(() => crypto.randomCode(3)).toThrow();
    const token = crypto.randomToken(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(crypto.randomToken()).not.toBe(token);
    expect(() => crypto.randomToken(8)).toThrow();
    expect(crypto.safeEqual(Buffer.from('ab'), Buffer.from('abc'))).toBe(false);
  });

  it('the re-encryption registry takes one command per encrypted column', () => {
    const registry = new ReencryptRegistry();
    registry.register({ name: 'idn_user.phone_enc', run: () => Promise.resolve(0) });
    expect(registry.all().map((c) => c.name)).toEqual(['idn_user.phone_enc']);
    expect(() => {
      registry.register({ name: 'idn_user.phone_enc', run: () => Promise.resolve(0) });
    }).toThrow(/twice/);
    expect(() => {
      registry.register({ name: 'idn_user.phone', run: () => Promise.resolve(0) });
    }).toThrow(/_enc/);
  });

  it('T-EVD-07 (kernel signing port, OP-13): crypto.sign signs with the named Ed25519 key and its key id; publicKey verifies it; a changed byte or another key fails; an unconfigured name is refused; no key material in errors or JSON', async () => {
    const crypto = new Crypto(TEST_CRYPTO_KEYS, new TestClock());
    const bytes = Buffer.from('{"exportId":"x"}', 'utf8');
    const signature = await crypto.sign('EVIDENCE_EXPORT', bytes);
    expect(signature.algorithm).toBe('Ed25519');
    expect(signature.keyId).toBe('local-evidence-export-1');
    expect(signature.signature).toHaveLength(64);
    const publicKey = crypto.publicKey('EVIDENCE_EXPORT');
    expect(publicKey.keyId).toBe(signature.keyId);
    expect(publicKey.publicKeyPem).toMatch(/^-----BEGIN PUBLIC KEY-----/);
    expect(verifyEd25519(publicKey.publicKeyPem, bytes, signature.signature)).toBe(true);
    const changed = Buffer.from(bytes);
    changed[2] = (changed[2] ?? 0) ^ 0x01;
    expect(verifyEd25519(publicKey.publicKeyPem, changed, signature.signature)).toBe(false);
    const other = LocalEd25519Signer.fromEnv(
      JSON.stringify({
        ...(JSON.parse(LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY) as object),
        kid: 'x',
      }),
    );
    expect(other.publicKeyPem()).toBe(publicKey.publicKeyPem);
    const { generateKeyPairSync } = await import('node:crypto');
    const stranger = generateKeyPairSync('ed25519').publicKey.export({
      format: 'pem',
      type: 'spki',
    });
    expect(verifyEd25519(stranger, bytes, signature.signature)).toBe(false);
    expect(verifyEd25519('not a key', bytes, signature.signature)).toBe(false);

    const unsigned = new Crypto({ ...TEST_CRYPTO_KEYS, signers: {} }, new TestClock());
    await expect(unsigned.sign('EVIDENCE_EXPORT', bytes)).rejects.toThrow(/not configured/);
    // A JWK whose x is not the public half of d is refused; messages and JSON never carry the private key.
    const jwk = JSON.parse(LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY) as { d: string; x: string };
    const wrongX = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x;
    const mismatched = JSON.stringify({ ...jwk, x: wrongX });
    let message = '';
    try {
      LocalEd25519Signer.fromEnv(mismatched);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/x is not the public key of d|Invalid JWK/);
    expect(message).not.toContain(jwk.d);
    expect(
      JSON.stringify(LocalEd25519Signer.fromEnv(LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY)),
    ).not.toContain(jwk.d);
  });
});

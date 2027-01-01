// Kernel `crypto` (platform spec §7.1; spike report §6; architecture §10.2): field encryption (envelope v1,
// AES-256-GCM, local KEKs; AWS KMS in P10-00a), blind indexes, OTP hashes and CSPRNG codes and tokens.
// Key material comes only from the environment (CRYPTO_LOCAL_KEKS, BLIND_INDEX_KEYS, OTP_PEPPER).
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  type BlindIndexKind,
  type SigningKeyName,
  normalizePhoneE164,
  parseBlindIndexKeys,
  parseLocalKeks,
} from '@goparcel/contracts';
import type { Clock } from '../clock/clock.js';
import { EnvelopeCrypto, type KeyWrapper, LocalKeyWrapper } from './envelope.js';
import type { PublicKeyInfo, Signature, Signer, Signers } from './signing.js';

export interface CryptoKeys {
  /** Wrappers for data keys; [0] wraps new ones. */
  readonly wrappers: readonly KeyWrapper[];
  readonly blindIndexKeys: Readonly<Record<BlindIndexKind, Buffer>>;
  readonly otpPepper: Buffer;
  /**
   * Named asymmetric signing keys (platform spec §7.1; custody spec OP-13): `EVIDENCE_EXPORT` in the HTTP process.
   * A process without a key for a name refuses `sign` for it.
   */
  readonly signers?: Signers;
}

/** Key material from the environment strings (already validated by the env schema). */
export function cryptoKeysFromEnv(env: {
  readonly CRYPTO_LOCAL_KEKS: string;
  readonly BLIND_INDEX_KEYS: string;
  readonly OTP_PEPPER: string;
}): CryptoKeys {
  const keks = parseLocalKeks(env.CRYPTO_LOCAL_KEKS);
  const indexKeys = parseBlindIndexKeys(env.BLIND_INDEX_KEYS);
  if ('problems' in keks) throw new Error(`CRYPTO_LOCAL_KEKS: ${keks.problems.join('; ')}`);
  if ('problems' in indexKeys)
    throw new Error(`BLIND_INDEX_KEYS: ${indexKeys.problems.join('; ')}`);
  return {
    wrappers: [
      new LocalKeyWrapper(new Map(keks.keks.map(([v, k]) => [v, Buffer.from(k, 'base64')]))),
    ],
    blindIndexKeys: Object.fromEntries(
      Object.entries(indexKeys.keys).map(([kind, k]) => [kind, Buffer.from(k, 'base64')]),
    ) as Record<BlindIndexKind, Buffer>,
    otpPepper: Buffer.from(env.OTP_PEPPER, 'base64'),
  };
}

/** Values are normalised per kind before hashing, so equal values written differently match. */
function normalise(kind: BlindIndexKind, value: string): string {
  switch (kind) {
    case 'PHONE':
      return normalizePhoneE164(value);
    case 'EMAIL':
      return value.trim().toLowerCase();
    default:
      return value; // REGISTRATION, DOCUMENT, PSEUDONYM, RATE_LIMIT: callers pass canonical values
  }
}

export class Crypto {
  private readonly envelope: EnvelopeCrypto;

  constructor(
    private readonly keys: CryptoKeys,
    clock: Clock,
    dekTtlMs?: number,
  ) {
    this.envelope = new EnvelopeCrypto(keys.wrappers, clock, dekTtlMs);
  }

  /** Encrypts for `context` = `"<table>.<column>:<rowId>"`; decrypting under another context fails. */
  encrypt(plaintext: Buffer, context: string): Promise<Buffer> {
    return this.envelope.encrypt(plaintext, context);
  }

  decrypt(ciphertext: Buffer, context: string): Promise<Buffer> {
    return this.envelope.decrypt(ciphertext, context);
  }

  /** True if the value already uses the current KEK (re-encryption batches skip it). */
  isCurrent(ciphertext: Buffer): boolean {
    return this.envelope.isCurrent(ciphertext);
  }

  /** KEK rotation and the move to KMS: re-wraps the data key; the data is never decrypted. */
  rewrap(ciphertext: Buffer): Promise<Buffer> {
    return this.envelope.rewrap(ciphertext);
  }

  /** HMAC-SHA256 with the kind's own key (one shared key for PHONE, schema §1.3a). 32 bytes. */
  blindIndex(kind: BlindIndexKind, value: string): Buffer {
    return createHmac('sha256', this.keys.blindIndexKeys[kind])
      .update(normalise(kind, value), 'utf8')
      .digest();
  }

  /** HMAC-SHA256 of an OTP code bound to its challenge, keyed with the OTP pepper. */
  otpHash(code: string, challengeId: string): Buffer {
    return createHmac('sha256', this.keys.otpPepper)
      .update(`${challengeId}:${code}`, 'utf8')
      .digest();
  }

  /** A uniformly random numeric code of `digits` digits (leading zeros kept), from the CSPRNG. */
  randomCode(digits: number): string {
    if (!Number.isInteger(digits) || digits < 4 || digits > 12)
      throw new Error('randomCode: 4–12 digits');
    let code = '';
    // randomInt's range is limited to 2^48; draw in chunks of 6 digits.
    while (code.length < digits) {
      const chunk = Math.min(6, digits - code.length);
      code += String(randomInt(0, 10 ** chunk)).padStart(chunk, '0');
    }
    return code;
  }

  /** `bytes` random bytes from the CSPRNG, base64url without padding. */
  randomToken(bytes = 32): string {
    if (!Number.isInteger(bytes) || bytes < 16) throw new Error('randomToken: at least 16 bytes');
    return randomBytes(bytes).toString('base64url');
  }

  /**
   * Signs `bytes` with the named key (custody spec §9.6, OP-13): the raw signature and the key id that verifies it.
   * The private key never leaves the signer.
   */
  async sign(keyName: SigningKeyName, bytes: Uint8Array): Promise<Signature> {
    const signer = this.signerOf(keyName);
    return {
      algorithm: signer.algorithm,
      keyId: signer.keyId,
      signature: await signer.sign(bytes),
    };
  }

  /** The public half of the named key, for verifiers (`PUBLIC_KEY.txt` of an evidence export). */
  publicKey(keyName: SigningKeyName): PublicKeyInfo {
    const signer = this.signerOf(keyName);
    return {
      algorithm: signer.algorithm,
      keyId: signer.keyId,
      publicKeyPem: signer.publicKeyPem(),
    };
  }

  private signerOf(keyName: SigningKeyName): Signer {
    const signer = this.keys.signers?.[keyName];
    if (signer === undefined)
      throw new Error(`signing key ${keyName} is not configured in this process`);
    return signer;
  }

  /** Constant-time comparison; false for different lengths. */
  safeEqual(a: Buffer, b: Buffer): boolean {
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

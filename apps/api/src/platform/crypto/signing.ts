// Kernel signing port (platform spec §7.1; custody spec §9.6, OP-13; P6-06): asymmetric signatures over bytes with a
// named key (`crypto.sign(keyName, bytes)`, `crypto.publicKey(keyName)`). The local adapter holds an Ed25519 private key
// from the environment (EVIDENCE_EXPORT_SIGNING_KEY); a managed key service can replace it behind the same `Signer`
// interface without changing callers (the private key then never leaves the service). Key material is never logged,
// returned or put in an error message; only the key id and the public key leave this file.
import { createPrivateKey, createPublicKey, type KeyObject, sign, verify } from 'node:crypto';
import {
  type Ed25519PrivateJwk,
  parseEd25519SigningKey,
  type SigningKeyName,
} from '@goparcel/contracts';

export type SignatureAlgorithm = 'Ed25519';

export interface PublicKeyInfo {
  readonly algorithm: SignatureAlgorithm;
  readonly keyId: string;
  /** SubjectPublicKeyInfo, PEM: verifiable with any standard tool (`openssl pkeyutl -verify -rawin`). */
  readonly publicKeyPem: string;
}

export interface Signature {
  readonly algorithm: SignatureAlgorithm;
  readonly keyId: string;
  /** The raw signature (64 bytes for Ed25519). */
  readonly signature: Buffer;
}

/** One signing key. Adapters: `LocalEd25519Signer` (environment key); a managed key service later. */
export interface Signer {
  readonly algorithm: SignatureAlgorithm;
  readonly keyId: string;
  sign(bytes: Uint8Array): Promise<Buffer>;
  publicKeyPem(): string;
}

/** Ed25519 with a private key held in process memory (the key from the environment). */
export class LocalEd25519Signer implements Signer {
  readonly algorithm = 'Ed25519' as const;
  readonly keyId: string;
  readonly #privateKey: KeyObject;
  readonly #publicKeyPem: string;

  constructor(jwk: Ed25519PrivateJwk) {
    this.keyId = jwk.kid;
    this.#privateKey = createPrivateKey({
      key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d },
      format: 'jwk',
    });
    const publicKey = createPublicKey(this.#privateKey);
    // The JWK's x must be the public half of d: a mismatched pair would sign with a key nobody can verify.
    const x = publicKey.export({ format: 'jwk' }).x;
    if (x !== jwk.x) throw new Error(`signing key ${jwk.kid}: x is not the public key of d`);
    this.#publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' });
  }

  /** From the environment string (already validated by the env schema). */
  static fromEnv(value: string): LocalEd25519Signer {
    const parsed = parseEd25519SigningKey(value);
    if ('problems' in parsed) throw new Error(`signing key: ${parsed.problems.join('; ')}`);
    return new LocalEd25519Signer(parsed.key);
  }

  sign(bytes: Uint8Array): Promise<Buffer> {
    return Promise.resolve(sign(null, bytes, this.#privateKey));
  }

  publicKeyPem(): string {
    return this.#publicKeyPem;
  }

  /** Never print the key (logs, errors, `util.inspect`). */
  toJSON(): { keyId: string } {
    return { keyId: this.keyId };
  }
}

/** The named signers of a process; a name without a signer refuses `sign`. */
export type Signers = Readonly<Partial<Record<SigningKeyName, Signer>>>;

/** Verifies an Ed25519 signature over `bytes` with an SPKI PEM public key. Never throws for a bad signature. */
export function verifyEd25519(
  publicKeyPem: string,
  bytes: Uint8Array,
  signature: Uint8Array,
): boolean {
  try {
    return verify(null, bytes, createPublicKey(publicKeyPem), signature);
  } catch {
    return false;
  }
}

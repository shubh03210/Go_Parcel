// The real kernel `crypto` with the published local test keys (packages/contracts/src/crypto.ts), for tests
// that need a Crypto provider. Nest can construct it with no arguments (`useClass: FakeCrypto`).
import {
  LOCAL_TEST_BLIND_INDEX_KEYS,
  LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY,
  LOCAL_TEST_CRYPTO_LOCAL_KEKS,
  LOCAL_TEST_JWT_ACTIVE_KID,
  LOCAL_TEST_JWT_SIGNING_KEYS,
  LOCAL_TEST_OTP_PEPPER,
} from '@goparcel/contracts';
import { SystemClock } from '../../src/platform/clock/index.js';
import { Crypto, cryptoKeysFromEnv, LocalEd25519Signer } from '../../src/platform/crypto/index.js';

export const TEST_CRYPTO_KEYS = {
  ...cryptoKeysFromEnv({
    CRYPTO_LOCAL_KEKS: LOCAL_TEST_CRYPTO_LOCAL_KEKS,
    BLIND_INDEX_KEYS: LOCAL_TEST_BLIND_INDEX_KEYS,
    OTP_PEPPER: LOCAL_TEST_OTP_PEPPER,
  }),
  // The published local evidence-export signing key (custody spec OP-13).
  signers: {
    EVIDENCE_EXPORT: LocalEd25519Signer.fromEnv(LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY),
  },
};

/** The published local JWT signing key (access spec §5.1). */
export const TEST_JWT_KEYS = {
  keys: LOCAL_TEST_JWT_SIGNING_KEYS,
  activeKid: LOCAL_TEST_JWT_ACTIVE_KID,
} as const;

export class FakeCrypto extends Crypto {
  constructor() {
    super(TEST_CRYPTO_KEYS, new SystemClock());
  }
}

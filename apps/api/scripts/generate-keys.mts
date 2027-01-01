// Generates the kernel crypto keys for one deployed environment (platform spec §7.1; architecture §14.2a):
// CRYPTO_LOCAL_KEKS, BLIND_INDEX_KEYS and OTP_PEPPER as .env lines on stdout. With `--jwt`, instead the API's
// JWT signing key (access spec §5.1): JWT_SIGNING_KEYS and JWT_ACTIVE_KID. With `--blind-index-kind <KIND>`,
// one `<KIND>:<key>` entry to append to an existing BLIND_INDEX_KEYS (a kind added by a later task, e.g. SESSION).
// With `--evidence-export`, the evidence-export signing key (custody spec §9.6, OP-13): EVIDENCE_EXPORT_SIGNING_KEY (api
// only; secret) and, as comments, its key id and PUBLIC key, which you publish to whoever verifies exports.
//
//   node apps/api/scripts/generate-keys.mts >> ~/Go_Parcel/.env.supabase-dev
//   node apps/api/scripts/generate-keys.mts --jwt
//   node apps/api/scripts/generate-keys.mts --blind-index-kind SESSION
//   node apps/api/scripts/generate-keys.mts --evidence-export
//
// Every process that shares a database must use the SAME crypto keys (the Render api and the worker against the
// dev project): generate once per environment, store them in the secret store (Render environment variables in
// the interim), and never commit them. Losing them makes the encrypted columns and blind indexes unreadable.
// Rotation adds a new KEK version (`1:…,2:…`); see platform spec §7.1. A JWT key rotates by adding a new kid,
// switching JWT_ACTIVE_KID, and removing the old key after ACCESS_TOKEN_TTL_SECONDS (architecture §10.2).
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import {
  BLIND_INDEX_KINDS,
  type BlindIndexKind,
  isValidPepper,
  parseBlindIndexKeys,
  parseEd25519SigningKey,
  parseJwtSigningKeys,
  parseLocalKeks,
} from '@goparcel/contracts';

const key = (): string => randomBytes(32).toString('base64');
const today = new Date().toISOString().slice(0, 10);

function jwtLines(): Record<string, string> {
  const kid = `${today}-${randomBytes(3).toString('hex')}`;
  const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  const keys = JSON.stringify([{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d, kid }]);
  if ('problems' in parseJwtSigningKeys(keys)) throw new Error('generated JWT key does not parse');
  return { JWT_SIGNING_KEYS: keys, JWT_ACTIVE_KID: kid };
}

function cryptoLines(): Record<string, string> {
  const lines = {
    CRYPTO_LOCAL_KEKS: `1:${key()}`,
    BLIND_INDEX_KEYS: BLIND_INDEX_KINDS.map((kind) => `${kind}:${key()}`).join(','),
    OTP_PEPPER: key(),
  };
  // Same parsers as the startup check, so a generated set is always accepted.
  if ('problems' in parseLocalKeks(lines.CRYPTO_LOCAL_KEKS))
    throw new Error('generated KEKs do not parse');
  if ('problems' in parseBlindIndexKeys(lines.BLIND_INDEX_KEYS))
    throw new Error('generated blind-index keys do not parse');
  if (!isValidPepper(lines.OTP_PEPPER)) throw new Error('generated pepper is invalid');
  return lines;
}

/** EVIDENCE_EXPORT_SIGNING_KEY and the public key (SPKI PEM) verifiers need; the public key is not secret. */
function evidenceExportLines(): { value: string; kid: string; publicKeyPem: string } {
  const kid = `evidence-export-${today}-${randomBytes(3).toString('hex')}`;
  const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  const value = JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d, kid });
  if ('problems' in parseEd25519SigningKey(value)) {
    throw new Error('generated evidence-export key does not parse');
  }
  const publicKeyPem = createPublicKey(createPrivateKey({ key: { ...jwk }, format: 'jwk' })).export(
    { format: 'pem', type: 'spki' },
  );
  return { value, kid, publicKeyPem };
}

const args = process.argv.slice(2);
const kindAt = args.indexOf('--blind-index-kind');
if (kindAt >= 0) {
  const kind = args[kindAt + 1] ?? '';
  if (!(BLIND_INDEX_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`--blind-index-kind needs one of ${BLIND_INDEX_KINDS.join(', ')}`);
  }
  process.stdout.write(
    `# Append to BLIND_INDEX_KEYS with a comma (keep secret):\n${kind as BlindIndexKind}:${key()}\n`,
  );
} else if (args.includes('--evidence-export')) {
  const { value, kid, publicKeyPem } = evidenceExportLines();
  process.stdout.write(
    `# Evidence export signing key, generated ${today} (keep secret; api only)\n` +
      `EVIDENCE_EXPORT_SIGNING_KEY=${value}\n` +
      `# Public key of kid ${kid} (NOT secret: publish it to verifiers; \`evidence:verify --public-key <file>\`):\n` +
      publicKeyPem
        .trim()
        .split('\n')
        .map((line) => `# ${line}`)
        .join('\n') +
      '\n',
  );
} else {
  const jwt = args.includes('--jwt');
  const lines = jwt ? jwtLines() : cryptoLines();
  process.stdout.write(
    `# ${jwt ? 'JWT signing key' : 'Kernel crypto keys'}, generated ${today} (keep secret${jwt ? '; api only' : '; same in every process of this environment'})\n` +
      Object.entries(lines)
        .map(([name, value]) => `${name}=${value}`)
        .join('\n') +
      '\n',
  );
}

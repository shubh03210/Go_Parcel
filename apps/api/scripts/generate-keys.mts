// Generates the kernel crypto keys for one deployed environment (platform spec §7.1; architecture §14.2a):
// CRYPTO_LOCAL_KEKS, BLIND_INDEX_KEYS and OTP_PEPPER as .env lines on stdout.
//
//   node apps/api/scripts/generate-keys.mts >> ~/Go_Parcel/.env.supabase-dev
//
// Every process that shares a database must use the SAME keys (the Render api and the worker against the dev
// project): generate once per environment, store them in the secret store (Render environment variables in
// the interim), and never commit them. Losing them makes the encrypted columns and blind indexes unreadable.
// Rotation adds a new KEK version (`1:…,2:…`); see platform spec §7.1.
import { randomBytes } from 'node:crypto';
import {
  BLIND_INDEX_KINDS,
  parseBlindIndexKeys,
  parseLocalKeks,
  isValidPepper,
} from '@goparcel/contracts';

const key = (): string => randomBytes(32).toString('base64');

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

process.stdout.write(
  `# Kernel crypto keys, generated ${new Date().toISOString().slice(0, 10)} (keep secret; same in every process of this environment)\n` +
    Object.entries(lines)
      .map(([name, value]) => `${name}=${value}`)
      .join('\n') +
    '\n',
);

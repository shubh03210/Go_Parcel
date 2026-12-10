// Kernel crypto settings shared by the env schema and the API (platform spec §7.1; spike report §6).
//
// Key material comes only from the environment. The LOCAL_TEST_* values below are published in this file
// and in .env.example: they are fixed test keys for APP_ENV local and ci, and the env check refuses them
// everywhere else.

/** Blind-index kinds; each has its own HMAC key. PHONE is the one shared phone key (schema §1.3a). */
export const BLIND_INDEX_KINDS = [
  'PHONE',
  'EMAIL',
  'REGISTRATION',
  'DOCUMENT',
  'PSEUDONYM',
  'RATE_LIMIT',
] as const;
export type BlindIndexKind = (typeof BLIND_INDEX_KINDS)[number];

/** Base64 for exactly or at least `bytes` bytes (standard alphabet, padded). */
function base64Bytes(value: string): number | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) return null;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

/**
 * Parses `CRYPTO_LOCAL_KEKS` = `"<version>:<base64 32 bytes>,…"` into `[version, base64][]`.
 * Returns the problems instead when the value is malformed (never quoting key material).
 */
export function parseLocalKeks(
  value: string,
): { keks: [number, string][] } | { problems: string[] } {
  const problems: string[] = [];
  const keks: [number, string][] = [];
  for (const [i, part] of value.split(',').entries()) {
    const [version, key, extra] = part.trim().split(':');
    const v = Number(version);
    if (extra !== undefined || key === undefined || !Number.isInteger(v) || v < 1 || v > 65_535) {
      problems.push(`entry ${String(i + 1)} must be <version 1..65535>:<base64 key>`);
    } else if (base64Bytes(key) !== 32) {
      problems.push(`KEK v${String(v)} must be 32 bytes, base64`);
    } else if (keks.some(([seen]) => seen === v)) {
      problems.push(`KEK v${String(v)} is listed twice`);
    } else {
      keks.push([v, key]);
    }
  }
  return problems.length > 0 ? { problems } : { keks };
}

/** Parses `BLIND_INDEX_KEYS` = `"PHONE:<base64>,EMAIL:<base64>,…"`: every kind once, each key ≥ 32 bytes. */
export function parseBlindIndexKeys(
  value: string,
): { keys: Record<BlindIndexKind, string> } | { problems: string[] } {
  const problems: string[] = [];
  const keys: Partial<Record<BlindIndexKind, string>> = {};
  for (const [i, part] of value.split(',').entries()) {
    const [kind, key, extra] = part.trim().split(':');
    if (
      extra !== undefined ||
      key === undefined ||
      !(BLIND_INDEX_KINDS as readonly string[]).includes(kind ?? '')
    ) {
      problems.push(`entry ${String(i + 1)} must be <${BLIND_INDEX_KINDS.join('|')}>:<base64 key>`);
      continue;
    }
    const k = kind as BlindIndexKind;
    if ((base64Bytes(key) ?? 0) < 32) problems.push(`${k} key must be at least 32 bytes, base64`);
    else if (keys[k] !== undefined) problems.push(`${k} is listed twice`);
    else keys[k] = key;
  }
  for (const kind of BLIND_INDEX_KINDS) {
    if (keys[kind] === undefined && !problems.some((p) => p.startsWith(kind))) {
      problems.push(`${kind} key is missing`);
    }
  }
  return problems.length > 0 ? { problems } : { keys: keys as Record<BlindIndexKind, string> };
}

/** `OTP_PEPPER`: base64, at least 32 bytes. */
export const isValidPepper = (value: string): boolean => (base64Bytes(value) ?? 0) >= 32;

// Fixed test keys for APP_ENV local and ci only (also in .env.example). Refused in every other environment.
export const LOCAL_TEST_CRYPTO_LOCAL_KEKS = '1:MlffGnJdu9xPg9r06IW+BLHEmF8anWBhzKiP1VlRFZI=';
export const LOCAL_TEST_BLIND_INDEX_KEYS = [
  'PHONE:Rr0NIYAosciKkQn+nhclDPqF0PEQRGut8UNmkiC13B8=',
  'EMAIL:cAFT3oWWGK3brhxhjKI6NiRssi227mIjlgnp+MwjjYk=',
  'REGISTRATION:u+t0AV94eBOOUPL+InXyoeTdNsTpdggTv3JFKjPtCNY=',
  'DOCUMENT:YFkSHmZxoGqj2DSdDqj+x/Rw33L4VlptKTB5Gr35WCQ=',
  'PSEUDONYM:IOBCRb+0hRGmgf3fl3daBjK8ABYQ8d4CZuEZ/EFQDtc=',
  'RATE_LIMIT:ohPoVc5aN5ZVi8/+odZi+JWvGy38zknw5ARNCCMfrAU=',
].join(',');
export const LOCAL_TEST_OTP_PEPPER = 'goSLeQJ7PlKrabQxLJv3IcNsdAroVUlTl6Eibh4xEyQ=';

/** Every base64 key published above; none may appear outside local and ci. */
export const LOCAL_TEST_KEY_MATERIAL: readonly string[] = [
  ...LOCAL_TEST_CRYPTO_LOCAL_KEKS.split(',').map((p) => p.split(':')[1] ?? ''),
  ...LOCAL_TEST_BLIND_INDEX_KEYS.split(',').map((p) => p.split(':')[1] ?? ''),
  LOCAL_TEST_OTP_PEPPER,
];

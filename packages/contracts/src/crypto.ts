// Kernel crypto settings shared by the env schema and the API (platform spec §7.1; spike report §6).
//
// Key material comes only from the environment. The LOCAL_TEST_* values below are published in this file
// and in .env.example: they are fixed test keys for APP_ENV local and ci, and the env check refuses them
// everywhere else.

/**
 * Blind-index kinds; each has its own HMAC key. PHONE is the one shared phone key (schema §1.3a). SESSION hashes
 * refresh tokens into `idn_session.refresh_token_hmac` (access spec OP-8; platform spec §7.1). HANDOVER_CODE hashes
 * `<stageId>:<code>` into `cur_handover_code.code_hmac` with its own key (custody spec §2.1, §20; P6-02).
 * RECIPIENT_SESSION hashes the 256-bit recipient session secret into `cur_recipient_session.session_hmac` (custody spec
 * §2.1, §10.2, §20; P6-07).
 */
export const BLIND_INDEX_KINDS = [
  'PHONE',
  'EMAIL',
  'REGISTRATION',
  'DOCUMENT',
  'PSEUDONYM',
  'RATE_LIMIT',
  'SESSION',
  'HANDOVER_CODE',
  'RECIPIENT_SESSION',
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
  'SESSION:JAcQgrz76VEoi3vcGpfpjOS+HXBtBSTu2kNZSJwGWwE=',
  'HANDOVER_CODE:4CdHsevwpE+JOTfLuP7SCEBG7/zREU3uzp06wkcgHo0=',
  'RECIPIENT_SESSION:fDc9tgQwEyaDiwfalrzQJfYmnkQvEn50SBHH5gV8Oj0=',
].join(',');
export const LOCAL_TEST_OTP_PEPPER = 'goSLeQJ7PlKrabQxLJv3IcNsdAroVUlTl6Eibh4xEyQ=';

/**
 * JWT signing keys (access spec §5.1; architecture §10.2): `JWT_SIGNING_KEYS` is a JSON array of Ed25519
 * private JWKs, each with its own `kid`; `JWT_ACTIVE_KID` names the one that signs. Verification accepts every
 * listed `kid`, so a key is rotated by adding the new one, switching the active kid, and removing the old one
 * once the last token it signed has expired.
 */
export interface Ed25519PrivateJwk {
  readonly kty: 'OKP';
  readonly crv: 'Ed25519';
  /** Public key, base64url (32 bytes). */
  readonly x: string;
  /** Private key, base64url (32 bytes). */
  readonly d: string;
  readonly kid: string;
}

const BASE64URL_32 = /^[A-Za-z0-9_-]{43}$/;
const KID = /^[A-Za-z0-9._-]{1,64}$/;

/** Parses `JWT_SIGNING_KEYS`. Returns the problems instead when malformed (never quoting key material). */
export function parseJwtSigningKeys(
  value: string,
): { keys: Ed25519PrivateJwk[] } | { problems: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { problems: ['must be a JSON array of Ed25519 private JWKs'] };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { problems: ['must be a non-empty JSON array of Ed25519 private JWKs'] };
  }
  const problems: string[] = [];
  const keys: Ed25519PrivateJwk[] = [];
  for (const [i, entry] of (parsed as unknown[]).entries()) {
    const jwk = (entry ?? {}) as Record<string, unknown>;
    const n = String(i + 1);
    if (jwk['kty'] !== 'OKP' || jwk['crv'] !== 'Ed25519') {
      problems.push(`key ${n} must have kty OKP and crv Ed25519`);
    } else if (typeof jwk['kid'] !== 'string' || !KID.test(jwk['kid'])) {
      problems.push(`key ${n} needs a kid of 1-64 characters (A-Z a-z 0-9 . _ -)`);
    } else if (
      typeof jwk['x'] !== 'string' ||
      typeof jwk['d'] !== 'string' ||
      !BASE64URL_32.test(jwk['x']) ||
      !BASE64URL_32.test(jwk['d'])
    ) {
      problems.push(`key ${jwk['kid']} needs x and d of 32 bytes, base64url`);
    } else if (keys.some((k) => k.kid === jwk['kid'])) {
      problems.push(`kid ${jwk['kid']} is listed twice`);
    } else {
      keys.push({ kty: 'OKP', crv: 'Ed25519', x: jwk['x'], d: jwk['d'], kid: jwk['kid'] });
    }
  }
  return problems.length > 0 ? { problems } : { keys };
}

/** Fixed JWT signing key for APP_ENV local and ci only: used when JWT_SIGNING_KEYS is empty there. */
export const LOCAL_TEST_JWT_ACTIVE_KID = 'local-test-1';
export const LOCAL_TEST_JWT_SIGNING_KEYS = JSON.stringify([
  {
    kty: 'OKP',
    crv: 'Ed25519',
    x: '8ULmW9gjTO-lzn8D0IjtUJkPbnhUmW3Jo5TBlTVuRj8',
    d: 'lZqgurJo7vRkSPlrKELXuQitAs94vTvp5cgloyp22zo',
    kid: LOCAL_TEST_JWT_ACTIVE_KID,
  },
]);

/**
 * Named asymmetric signing keys of the kernel signing port (`crypto.sign(keyName, bytes)`, platform spec §7.1; custody
 * spec §9.6, OP-13; P6-06). `EVIDENCE_EXPORT` signs the manifest of an evidence export. Each name has its own key.
 */
export const SIGNING_KEY_NAMES = ['EVIDENCE_EXPORT'] as const;
export type SigningKeyName = (typeof SIGNING_KEY_NAMES)[number];

/**
 * Parses one Ed25519 private JWK with a `kid` (`EVIDENCE_EXPORT_SIGNING_KEY`, OP-13): `{"kty":"OKP","crv":"Ed25519",
 * "x":…,"d":…,"kid":…}`. Returns the problems instead when malformed (never quoting key material).
 */
export function parseEd25519SigningKey(
  value: string,
): { key: Ed25519PrivateJwk } | { problems: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { problems: ['must be one Ed25519 private JWK (JSON object) with a kid'] };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { problems: ['must be one Ed25519 private JWK (JSON object) with a kid'] };
  }
  const result = parseJwtSigningKeys(JSON.stringify([parsed]));
  if ('problems' in result) {
    return { problems: result.problems.map((p) => p.replace(/^key 1 /, 'key ')) };
  }
  const [key] = result.keys;
  return key === undefined ? { problems: ['missing key'] } : { key };
}

/**
 * Fixed evidence-export signing key for APP_ENV local and ci only (also in .env.example): used when
 * EVIDENCE_EXPORT_SIGNING_KEY is empty there; refused anywhere else.
 */
export const LOCAL_TEST_EVIDENCE_EXPORT_KID = 'local-evidence-export-1';
export const LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY = JSON.stringify({
  kty: 'OKP',
  crv: 'Ed25519',
  x: 'sO0Tn_4KL9bcbxPI4Hh7q3OZWqrZaQ-7OnD0mTMYM2g',
  d: 'OqxgE5kvG8gBE4ATMTfjHpWl1h7dMZwF1dszNhP04os',
  kid: LOCAL_TEST_EVIDENCE_EXPORT_KID,
});

/** Every base64 key published above; none may appear outside local and ci. */
export const LOCAL_TEST_KEY_MATERIAL: readonly string[] = [
  ...LOCAL_TEST_CRYPTO_LOCAL_KEKS.split(',').map((p) => p.split(':')[1] ?? ''),
  ...LOCAL_TEST_BLIND_INDEX_KEYS.split(',').map((p) => p.split(':')[1] ?? ''),
  LOCAL_TEST_OTP_PEPPER,
  'lZqgurJo7vRkSPlrKELXuQitAs94vTvp5cgloyp22zo',
  'OqxgE5kvG8gBE4ATMTfjHpWl1h7dMZwF1dszNhP04os',
];

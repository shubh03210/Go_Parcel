// Access and step tokens (access spec §5.1, OP-9; arch §8.1, §10.2): `jose` EdDSA (Ed25519) JWTs with `kid` in
// the header. Signing uses JWT_ACTIVE_KID; verification accepts every listed `kid`, so keys rotate without
// signing anyone out. Times come from the injected clock (platform spec §3.2).
import {
  ACCESS_TOKEN_TTL_SECONDS,
  type Ed25519PrivateJwk,
  parseJwtSigningKeys,
  STAFF_ROLES,
  type StaffRole,
  STEP_TOKEN_TTL_SECONDS,
} from '@goparcel/contracts';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { type CryptoKey, importJWK, jwtVerify, SignJWT } from 'jose';
import { validate as isUuid } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';

export const JWT_KEYS = Symbol('JWT_KEYS');

/** JWT_SIGNING_KEYS (JSON) and JWT_ACTIVE_KID, already checked by the env schema. */
export interface JwtKeysConfig {
  readonly keys: string;
  readonly activeKid: string;
}

const ALG = 'EdDSA';

/** A verified access token. */
export type AccessClaims =
  | { readonly typ: 'user'; readonly sub: string; readonly sid: string; readonly exp: number }
  | {
      readonly typ: 'staff';
      readonly sub: string;
      readonly sid: string;
      readonly roles: readonly StaffRole[];
      readonly exp: number;
    };

/** Purposes of a step token (access spec OP-9): the selfie step (P2-08) and staff TOTP enrolment (P2-05). */
export const STEP_PURPOSES = [
  'RECYCLED_REMATCH',
  'RECOVERY_REMATCH',
  'PHONE_CHANGE_REMATCH',
  'TOTP_ENROLMENT',
] as const;
export type StepPurpose = (typeof STEP_PURPOSES)[number];

export interface StepClaims {
  readonly typ: 'step';
  /** The user or staff user the step belongs to. */
  readonly sub: string;
  readonly purpose: StepPurpose;
  /** The OTP challenge whose verify issued the token. */
  readonly chal: string;
  readonly exp: number;
}

interface LoadedKey {
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
}

@Injectable()
export class Tokens implements OnModuleInit {
  private readonly jwks: readonly Ed25519PrivateJwk[];
  private readonly activeKid: string;
  private loaded = new Map<string, LoadedKey>();

  constructor(
    @Inject(JWT_KEYS) config: JwtKeysConfig,
    private readonly clock: Clock,
  ) {
    const parsed = parseJwtSigningKeys(config.keys);
    if ('problems' in parsed) throw new Error(`JWT_SIGNING_KEYS: ${parsed.problems.join('; ')}`);
    if (!parsed.keys.some((k) => k.kid === config.activeKid)) {
      throw new Error('JWT_ACTIVE_KID must be the kid of one of JWT_SIGNING_KEYS');
    }
    this.jwks = parsed.keys;
    this.activeKid = config.activeKid;
  }

  async onModuleInit(): Promise<void> {
    const loaded = new Map<string, LoadedKey>();
    for (const jwk of this.jwks) {
      const { kty, crv, x, d } = jwk;
      loaded.set(jwk.kid, {
        privateKey: asCryptoKey(await importJWK({ kty, crv, x, d }, ALG)),
        publicKey: asCryptoKey(await importJWK({ kty, crv, x }, ALG)),
      });
    }
    this.loaded = loaded;
  }

  /** An access token for a session (access spec §5.1): `{ token, expiresAt }`. */
  async signAccess(
    claims:
      | { readonly typ: 'user'; readonly sub: string; readonly sid: string }
      | {
          readonly typ: 'staff';
          readonly sub: string;
          readonly sid: string;
          readonly roles: readonly StaffRole[];
        },
  ): Promise<{ readonly token: string; readonly expiresAt: Date }> {
    const payload: Record<string, unknown> = { sid: claims.sid, typ: claims.typ };
    if (claims.typ === 'staff') payload['roles'] = [...claims.roles];
    return this.sign(payload, claims.sub, ACCESS_TOKEN_TTL_SECONDS);
  }

  /** A step token (access spec OP-9), for P2-05 and P2-08. */
  async signStep(
    claims: Omit<StepClaims, 'typ' | 'exp'>,
  ): Promise<{ readonly token: string; readonly expiresAt: Date }> {
    return this.sign(
      { typ: 'step', purpose: claims.purpose, chal: claims.chal },
      claims.sub,
      STEP_TOKEN_TTL_SECONDS,
    );
  }

  /** The claims of a valid user or staff access token, or null (bad signature, unknown kid, expired, a step token). */
  async verifyAccess(token: string): Promise<AccessClaims | null> {
    const payload = await this.verify(token);
    if (payload === null) return null;
    const { sub, sid, typ, exp } = payload;
    if (typeof sub !== 'string' || !isUuid(sub) || typeof sid !== 'string' || !isUuid(sid)) {
      return null;
    }
    if (typeof exp !== 'number') return null;
    if (typ === 'user') return { typ, sub, sid, exp };
    if (typ === 'staff') {
      const roles = payload['roles'];
      if (!Array.isArray(roles)) return null;
      const valid = roles.filter((r): r is StaffRole =>
        (STAFF_ROLES as readonly unknown[]).includes(r),
      );
      if (valid.length !== roles.length) return null;
      return { typ, sub, sid, roles: valid, exp };
    }
    return null;
  }

  /** The claims of a valid step token for `purpose` (or one of several), or null. */
  async verifyStep(
    token: string,
    purpose: StepPurpose | readonly StepPurpose[],
  ): Promise<StepClaims | null> {
    const payload = await this.verify(token);
    const accepted: readonly unknown[] = typeof purpose === 'string' ? [purpose] : purpose;
    if (payload?.['typ'] !== 'step' || !accepted.includes(payload['purpose'])) return null;
    const claimed = payload['purpose'] as StepPurpose;
    const { sub, chal, exp } = payload;
    if (typeof sub !== 'string' || !isUuid(sub) || typeof chal !== 'string' || !isUuid(chal)) {
      return null;
    }
    if (typeof exp !== 'number') return null;
    return { typ: 'step', sub, purpose: claimed, chal, exp };
  }

  private async sign(
    payload: Record<string, unknown>,
    sub: string,
    ttlSeconds: number,
  ): Promise<{ readonly token: string; readonly expiresAt: Date }> {
    const key = this.loaded.get(this.activeKid);
    if (key === undefined) throw new Error('JWT keys are not loaded yet');
    const iat = Math.floor(this.clock.now().getTime() / 1000);
    const exp = iat + ttlSeconds;
    const token = await new SignJWT(payload)
      .setProtectedHeader({ alg: ALG, kid: this.activeKid, typ: 'JWT' })
      .setSubject(sub)
      .setIssuedAt(iat)
      .setExpirationTime(exp)
      .sign(key.privateKey);
    return { token, expiresAt: new Date(exp * 1000) };
  }

  private async verify(token: string): Promise<Record<string, unknown> | null> {
    try {
      const { payload } = await jwtVerify(
        token,
        (header) => {
          const key = header.kid === undefined ? undefined : this.loaded.get(header.kid);
          if (key === undefined) throw new Error('unknown kid');
          return key.publicKey;
        },
        { algorithms: [ALG], currentDate: this.clock.now(), clockTolerance: 0 },
      );
      return payload;
    } catch {
      return null;
    }
  }
}

/** `importJWK` returns raw bytes only for symmetric (`oct`) keys; an OKP key is always a CryptoKey. */
function asCryptoKey(key: CryptoKey | Uint8Array): CryptoKey {
  if (key instanceof Uint8Array) throw new Error('JWT signing key must be an Ed25519 key');
  return key;
}

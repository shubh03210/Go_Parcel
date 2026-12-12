// Staff TOTP (access spec §6.1; schema §3.3; ADMIN-001, PD-02) with `otpauth`: RFC 6238, SHA-1, 6 digits, 30-s
// steps (contracts STAFF_TOTP). A code is accepted within ±1 step of the injected clock, and only if its step is
// after the last step used (replay guard, `totp_last_step`). Secrets are stored only encrypted
// (`idn_staff_user.totp_secret_enc:<id>`, platform spec §7.1); the plain secret lives in memory only.
import { STAFF_TOTP } from '@goparcel/contracts';
import { Secret, TOTP } from 'otpauth';

const CODE = /^\d{6}$/;

/** AAD of the encrypted secret (access spec §2.1 "Encryption contexts"). */
export const totpSecretContext = (staffUserId: string): string =>
  `idn_staff_user.totp_secret_enc:${staffUserId}`;

/** A new random secret (20 bytes, CSPRNG). */
export function newTotpSecret(): Buffer {
  return Buffer.from(new Secret({ size: STAFF_TOTP.secretBytes }).bytes);
}

function totpOf(secret: Buffer, label = 'staff'): TOTP {
  return new TOTP({
    issuer: STAFF_TOTP.issuer,
    label,
    algorithm: STAFF_TOTP.algorithm,
    digits: STAFF_TOTP.digits,
    period: STAFF_TOTP.periodSeconds,
    secret: new Secret({ buffer: Uint8Array.from(secret).buffer }),
  });
}

/**
 * The `otpauth://` URI an authenticator app scans. The label is the staff id prefix, never a name or number (it
 * is shown on the screen and may be photographed).
 */
export function totpUri(secret: Buffer, staffUserId: string): string {
  return totpOf(secret, `staff-${staffUserId.slice(0, 8)}`).toString();
}

/**
 * The step of a valid code: within ±1 step of `now` and after `lastStep` (when set); otherwise null (wrong code,
 * outside the window, or a replay of a step already used).
 */
export function checkTotp(
  secret: Buffer,
  code: string,
  now: Date,
  lastStep: bigint | null,
): bigint | null {
  if (!CODE.test(code)) return null;
  const totp = totpOf(secret);
  const timestamp = now.getTime();
  const delta = totp.validate({ token: code, timestamp, window: STAFF_TOTP.window });
  if (delta === null) return null;
  const step = BigInt(totp.counter({ timestamp }) + delta);
  if (lastStep !== null && step <= lastStep) return null;
  return step;
}

/** The current code of a secret at `now` (tests and the seed's self-check only). */
export function totpCodeAt(secret: Buffer, now: Date): string {
  return totpOf(secret).generate({ timestamp: now.getTime() });
}

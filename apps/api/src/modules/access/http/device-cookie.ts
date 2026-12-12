// Device id for the OTP device budget (access spec §4.6, OP-11): `gp_did`, an HttpOnly, Secure, SameSite=Lax
// first-party cookie holding 128 random bits, set on the first OTP request when absent. Only its blind index
// (`device_hash`) is stored or used in a bucket key.
import type { IncomingMessage, ServerResponse } from 'node:http';

export const DEVICE_COOKIE = 'gp_did';
/** Sent only to the user auth routes that take the device budget (`/auth/otp`, `/auth/phone-change`). */
export const DEVICE_COOKIE_PATH = '/api/v1/auth';
/** 400 days, the longest lifetime browsers keep (RFC 6265bis), so a device keeps one id. */
export const DEVICE_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

/** 16 random bytes in base64url without padding. */
const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;

/** The value of cookie `name` in a `Cookie` header, if present. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** The caller's `gp_did`, or a new one (`generate()`, 16 random bytes) set on the response. */
export function deviceId(
  req: IncomingMessage,
  res: ServerResponse,
  generate: () => string,
): string {
  const current = readCookie(req.headers.cookie, DEVICE_COOKIE);
  if (current !== undefined && DEVICE_ID.test(current)) return current;
  const fresh = generate();
  if (!DEVICE_ID.test(fresh)) throw new Error('device id must be 16 random bytes in base64url');
  res.setHeader(
    'Set-Cookie',
    `${DEVICE_COOKIE}=${fresh}; Path=${DEVICE_COOKIE_PATH}; Max-Age=${String(DEVICE_COOKIE_MAX_AGE_SECONDS)}; HttpOnly; Secure; SameSite=Lax`,
  );
  return fresh;
}

/**
 * The client address as Express resolves it (`req.ip`): behind TRUST_PROXY_HOPS trusted proxies it is taken from
 * `X-Forwarded-For` (architecture §9.4); otherwise, and outside Express, the socket's.
 */
export function clientIp(req: IncomingMessage & { readonly ip?: string }): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

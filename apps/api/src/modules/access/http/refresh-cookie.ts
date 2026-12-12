// The user refresh cookie `gp_rt` (access spec §5.1; arch §8.1, §9.4): HttpOnly, Secure, SameSite=Strict, scoped
// to the refresh path, no Domain attribute (host-only, so the app and admin hosts never share it). The staff
// cookie `gp_srt` on `/api/v1/admin/auth/refresh` (access spec OP-21) is added with P2-05.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readCookie } from './device-cookie.js';

export const REFRESH_COOKIE = 'gp_rt';
export const REFRESH_COOKIE_PATH = '/api/v1/auth/refresh';

const ATTRIBUTES = `Path=${REFRESH_COOKIE_PATH}; HttpOnly; Secure; SameSite=Strict`;

/** Sets the refresh cookie until the session's absolute expiry. */
export function setRefreshCookie(
  res: ServerResponse,
  token: string,
  absoluteExpiresAt: Date,
  now: Date,
): void {
  const maxAge = Math.max(0, Math.floor((absoluteExpiresAt.getTime() - now.getTime()) / 1000));
  res.appendHeader(
    'Set-Cookie',
    `${REFRESH_COOKIE}=${token}; Max-Age=${String(maxAge)}; ${ATTRIBUTES}`,
  );
}

/** Clears the refresh cookie on its path (logout, and every refused refresh). */
export function clearRefreshCookie(res: ServerResponse): void {
  res.appendHeader('Set-Cookie', `${REFRESH_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`);
}

export function readRefreshCookie(req: IncomingMessage): string | undefined {
  return readCookie(req.headers.cookie, REFRESH_COOKIE);
}

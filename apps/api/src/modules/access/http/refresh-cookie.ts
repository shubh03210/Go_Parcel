// Refresh cookies (access spec §5.1; arch §8.1, §9.4): HttpOnly, Secure, SameSite=Strict, scoped to the refresh
// path, no Domain attribute (host-only, so the app and admin hosts never share one). Users: `gp_rt` on
// `/api/v1/auth/refresh`; staff: `gp_srt` on `/api/v1/admin/auth/refresh` (access spec OP-21).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readCookie } from './device-cookie.js';

export interface RefreshCookie {
  readonly name: string;
  readonly path: string;
}

export const USER_REFRESH_COOKIE: RefreshCookie = { name: 'gp_rt', path: '/api/v1/auth/refresh' };
export const STAFF_REFRESH_COOKIE: RefreshCookie = {
  name: 'gp_srt',
  path: '/api/v1/admin/auth/refresh',
};

export const REFRESH_COOKIE = USER_REFRESH_COOKIE.name;
export const REFRESH_COOKIE_PATH = USER_REFRESH_COOKIE.path;

const attributes = (cookie: RefreshCookie): string =>
  `Path=${cookie.path}; HttpOnly; Secure; SameSite=Strict`;

/** Sets the refresh cookie until the session's absolute expiry. */
export function setRefreshCookie(
  res: ServerResponse,
  token: string,
  absoluteExpiresAt: Date,
  now: Date,
  cookie: RefreshCookie = USER_REFRESH_COOKIE,
): void {
  const maxAge = Math.max(0, Math.floor((absoluteExpiresAt.getTime() - now.getTime()) / 1000));
  res.appendHeader(
    'Set-Cookie',
    `${cookie.name}=${token}; Max-Age=${String(maxAge)}; ${attributes(cookie)}`,
  );
}

/** Clears the refresh cookie on its path (logout, and every refused refresh). */
export function clearRefreshCookie(
  res: ServerResponse,
  cookie: RefreshCookie = USER_REFRESH_COOKIE,
): void {
  res.appendHeader('Set-Cookie', `${cookie.name}=; Max-Age=0; ${attributes(cookie)}`);
}

export function readRefreshCookie(
  req: IncomingMessage,
  cookie: RefreshCookie = USER_REFRESH_COOKIE,
): string | undefined {
  return readCookie(req.headers.cookie, cookie.name);
}

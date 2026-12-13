// Client address behind proxies (architecture §9.4, §14.2a; TRUST_PROXY_HOPS). Express `trust proxy` set to a
// hop count trusts exactly that many proxies nearest the API: `req.ip` is then the address that many entries back
// from the right of `X-Forwarded-For` (the socket address counts as the first hop), and `req.host` honours
// `X-Forwarded-Host`. Entries further left are client-supplied and never trusted. With 0 the socket address is
// used and forwarded headers are ignored.
//
// Security: this is right only if every request reaches the API through exactly that many proxies. A client
// that bypasses one of them (for example by calling the API origin directly while the web proxy is counted)
// can choose the address the API sees, and so its rate-limit buckets keyed by IP. Budgets keyed by number,
// device and globally still apply.
import type { INestApplication } from '@nestjs/common';

interface ExpressLike {
  set(setting: string, value: unknown): unknown;
}

export function applyTrustProxy(app: INestApplication, hops: number): void {
  if (!Number.isInteger(hops) || hops < 0)
    throw new Error('TRUST_PROXY_HOPS must be an integer ≥ 0');
  const instance = app.getHttpAdapter().getInstance() as ExpressLike;
  instance.set('trust proxy', hops);
}

/** Number of entries in `X-Forwarded-For` (no addresses), for calibrating TRUST_PROXY_HOPS from the logs. */
export function forwardedForCount(header: string | string[] | undefined): number {
  if (header === undefined) return 0;
  return (Array.isArray(header) ? header.join(',') : header)
    .split(',')
    .filter((part) => part.trim() !== '').length;
}

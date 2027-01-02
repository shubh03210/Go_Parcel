// Response headers of the handover and recipient pages (custody spec §10.7, §12.2; architecture §9.3 item 5; TD-12;
// P6-09). Like the admin host (features/admin/security-headers.ts): a fresh nonce per request, only this origin's
// scripts and styles, no framing, no plugins, no referrer. On top of that:
// - `/r/:token` (the recipient page): no third-party origin at all; images also from the object store (the delivery
//   photo is a short-lived signed URL); no camera, microphone or location; `noindex`.
// - the handover pages (`/deliveries/:id/{pack,pickup,deliver,return,report,evidence}`, `/trips/:id/handovers`): the
//   camera for this origin only, and the object store in `connect-src` (the photo PUT to the signed URL) and `img-src`
//   (evidence photos). The store's origin comes from STORAGE_ORIGIN (web env), never a hard-coded provider.

export type GuardedPage = 'recipient' | 'handover';

const RECIPIENT_PATH = /^\/r\/[^/]+\/?$/;
const HANDOVER_PATH =
  /^\/(?:deliveries\/[^/]+\/(?:pack|pickup|deliver|return|report|evidence)|trips\/[^/]+\/handovers)\/?$/;

/** Which policy a path of the user host gets, or null for every other page. */
export function guardedPageOf(pathname: string): GuardedPage | null {
  if (RECIPIENT_PATH.test(pathname)) return 'recipient';
  if (HANDOVER_PATH.test(pathname)) return 'handover';
  return null;
}

/** The origin of STORAGE_ORIGIN, or undefined when unset or unreadable (then same origin only). */
export function storageOrigin(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function guardedContentSecurityPolicy(
  page: GuardedPage,
  nonce: string,
  options: { dev: boolean; storage: string | undefined },
): string {
  const store = options.storage === undefined ? '' : ` ${options.storage}`;
  return [
    "default-src 'self'",
    // 'strict-dynamic' lets Next's nonced bootstrap load its chunks; development also needs eval for HMR.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${options.dev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    // blob: previews a photo just taken (handover pages); the store serves signed photo URLs.
    page === 'handover' ? `img-src 'self' data: blob:${store}` : `img-src 'self' data:${store}`,
    "font-src 'self'",
    page === 'handover' ? `connect-src 'self'${store}` : "connect-src 'self'",
    "media-src 'self' blob:",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ');
}

export function guardedHeaders(page: GuardedPage): Readonly<Record<string, string>> {
  return {
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    // The in-page camera (D-16) only on the handover pages; location sharing arrives with P7-06.
    'Permissions-Policy':
      page === 'handover'
        ? 'camera=(self), microphone=(), geolocation=(), payment=()'
        : 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cache-Control': 'no-store',
    ...(page === 'recipient' ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
  };
}

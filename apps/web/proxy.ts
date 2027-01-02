// Host routing and the same-origin API proxy (architecture §9.4, App Flow §1).
//
// - One build serves `app.<domain>` and `admin.<domain>`. Staff console routes live under app/(admin)/admin
//   and are reachable ONLY on the admin host, where `/x` is served from `/admin/x`. On any other host
//   `/admin/*` is a 404, and on the admin host every user route is a 404.
// - Each host forwards `/api/v1/*` to the API (API_ORIGIN), so cookies stay first-party. Staff endpoints
//   (`/api/v1/admin/*`) are forwarded only from the admin host, user endpoints only from the app host.
// - Admin pages get a stricter CSP with a per-request nonce, plus no-store and anti-framing headers.
// - The recipient page (`/r/:token`) and the handover pages get their own nonce CSP (custody spec §10.7, §12.2;
//   features/handover/security-headers.ts): no third-party origin, the object store only where photos go or show.
//
// Values are read at request time, so one image serves every environment (instrumentation.ts has already
// validated them at startup).
import { NextResponse, type NextRequest } from 'next/server';
import {
  ADMIN_HEADERS,
  adminContentSecurityPolicy,
  newNonce,
} from './features/admin/security-headers';
import { ADMIN_HOST_PAGES } from './features/admin/console-paths';
import {
  type GuardedPage,
  guardedContentSecurityPolicy,
  guardedHeaders,
  guardedPageOf,
  storageOrigin,
} from './features/handover/security-headers';

const LOCAL_API_ORIGIN = 'http://127.0.0.1:3000';
/** A path no route answers: rewriting to it renders app/not-found.tsx with status 404. */
const NOT_FOUND = '/_goparcel-not-found';
/** Answered on both hosts: the stage for the SIMULATION banner (platform spec §6.5). */
const SHARED_API = new Set(['/api/v1/meta']);

function startsWithSegment(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** The request's host name, lower-cased, without the port. */
function hostOf(request: NextRequest): string {
  const host = request.headers.get('host') ?? request.nextUrl.host;
  return host.replace(/:\d+$/, '').toLowerCase();
}

function notFound(request: NextRequest): NextResponse {
  return NextResponse.rewrite(new URL(NOT_FOUND, request.url));
}

/** Rewrites to the console route with the admin CSP on the request (for Next's nonces) and response. */
function withAdminHeaders(request: NextRequest, url: URL): NextResponse {
  const nonce = newNonce();
  const csp = adminContentSecurityPolicy(nonce, process.env.NODE_ENV === 'development');
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', csp);
  const response = NextResponse.rewrite(url, { request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  for (const [name, value] of Object.entries(ADMIN_HEADERS)) response.headers.set(name, value);
  return response;
}

/** The recipient or handover page with its CSP on the request (for Next's nonces) and the response. */
function withGuardedHeaders(request: NextRequest, page: GuardedPage): NextResponse {
  const nonce = newNonce();
  const csp = guardedContentSecurityPolicy(page, nonce, {
    dev: process.env.NODE_ENV === 'development',
    storage: storageOrigin(process.env['STORAGE_ORIGIN']),
  });
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  for (const [name, value] of Object.entries(guardedHeaders(page)))
    response.headers.set(name, value);
  return response;
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const adminHost = process.env['ADMIN_HOST'] || undefined;
  const onAdmin = adminHost !== undefined && hostOf(request) === adminHost;

  if (startsWithSegment(pathname, '/api/v1')) {
    const staffApi = startsWithSegment(pathname, '/api/v1/admin');
    if (!SHARED_API.has(pathname) && staffApi !== onAdmin) return notFound(request);
    const origin = process.env['API_ORIGIN'] || LOCAL_API_ORIGIN;
    return NextResponse.rewrite(new URL(`${pathname}${search}`, origin));
  }

  if (onAdmin) {
    // One URL per page: /admin/x on the admin host redirects to /x.
    if (startsWithSegment(pathname, '/admin')) {
      const url = request.nextUrl.clone();
      url.pathname = pathname.slice('/admin'.length) || '/';
      return NextResponse.redirect(url, 308);
    }
    // Unknown console pages are 404 here: the pages render only after the client-side staff check.
    const first = pathname.split('/')[1] ?? '';
    const url = request.nextUrl.clone();
    url.pathname = ADMIN_HOST_PAGES.has(first)
      ? pathname === '/'
        ? '/admin'
        : `/admin${pathname}`
      : NOT_FOUND;
    return withAdminHeaders(request, url);
  }

  if (startsWithSegment(pathname, '/admin')) return notFound(request);
  const guarded = guardedPageOf(pathname);
  if (guarded !== null) return withGuardedHeaders(request, guarded);
  return NextResponse.next();
}

export const config = {
  // Everything except build output, the service worker and static files in public/.
  matcher: [
    '/((?!_next/static|_next/image|serwist/|brand/|icons/|fonts/|manifest\\.webmanifest|favicon\\.ico|robots\\.txt).*)',
  ],
};

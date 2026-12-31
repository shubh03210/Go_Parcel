// Signed-in client for the browser (access spec §5; architecture §8.1, §9.4; TRD §5).
//
// - Access tokens live in memory only, one per audience: `user` (app host) and `staff` (admin host). They are
//   never written to storage; a new tab or a reload gets one from the refresh cookie.
// - The refresh token is the HttpOnly, path-scoped cookie (`gp_rt` on /api/v1/auth/refresh, `gp_srt` on
//   /api/v1/admin/auth/refresh). Refresh rotates it, and presenting an already-rotated token revokes the whole
//   session family (reuse detection, schema §3.2). Two tabs refreshing at once would do exactly that, so every
//   refresh runs under the Web Locks API (`navigator.locks.request('gp-refresh', …)`, access spec §5.2): the
//   second tab waits and then sends the cookie the first one received. Calls in one tab share one refresh.
// - Every request to a signed-in route carries `Authorization: Bearer` (CSRF, arch §9.4). A 401 triggers one
//   refresh and one retry of the same request (same body, same Idempotency-Key); a failed refresh signs the
//   audience out and listeners are told (the app then sends the user to /login, App Flow §3.3). A 401 whose problem
//   names another code (e.g. `OTP_INVALID` on a signed-in verify) is returned as it is.
// - Every mutation carries an `Idempotency-Key` (platform spec §4) unless the caller set one, so a "Try again"
//   after a network error can resend the same key (App Flow §9).
import { type ApiClient, createApiClient } from './client.js';
import type { components } from './schema.js';

export type Audience = 'user' | 'staff';
export type SessionState = 'unknown' | 'signed-in' | 'signed-out';

/** The subset of the Web Locks API this client needs (navigator.locks in browsers). */
export interface LockRequester {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export interface SessionClientOptions {
  /** Origin to call; '' (default) = the page's own origin, i.e. the same-origin /api/v1 proxy. */
  readonly baseUrl?: string;
  readonly fetch?: (input: Request) => Promise<Response>;
  /** `navigator.locks` where available; without it refreshes are serialised within this page only. */
  readonly locks?: LockRequester | undefined;
  readonly randomUUID?: () => string;
  /** Milliseconds; a token this close to its expiry is refreshed before use. */
  readonly expirySkewMs?: number;
  readonly now?: () => number;
}

export interface SessionClient {
  /** The typed client: tokens, retry and Idempotency-Key are handled for every call. */
  readonly api: ApiClient;
  /** Stores the access token of a sign-in response. */
  signIn(audience: Audience, token: { accessToken: string; expiresAt: string }): void;
  /** Forgets the access token (logout, or the session ended). */
  signOut(audience: Audience): void;
  /** Gets a fresh access token from the refresh cookie; false when there is no valid session. */
  refresh(audience: Audience): Promise<boolean>;
  /** A usable access token exists in memory, or one could be refreshed. */
  ensure(audience: Audience): Promise<boolean>;
  state(audience: Audience): SessionState;
  /** Called whenever an audience's state changes. Returns the unsubscribe function. */
  subscribe(listener: (audience: Audience, state: SessionState) => void): () => void;
}

/** Name of the cross-tab lock per audience (access spec §5.2). */
export const REFRESH_LOCKS: Readonly<Record<Audience, string>> = {
  user: 'gp-refresh',
  staff: 'gp-staff-refresh',
};

/**
 * A request header that marks a call as anonymous even when a token exists (logged-out recovery on
 * `/auth/phone-change`, which otherwise reads an optional user token). Removed before sending.
 */
export const ANONYMOUS_HEADER = 'X-GoParcel-Anonymous';

const IDEMPOTENCY_HEADER = 'Idempotency-Key';

/** Routes that never take a token (public, or authenticated by a cookie or a step token). */
const PUBLIC_PATHS: ReadonlySet<string> = new Set([
  '/api/v1/meta',
  '/api/v1/auth/otp',
  '/api/v1/auth/otp/verify',
  '/api/v1/auth/refresh',
  '/api/v1/auth/recovery/selfie',
  '/api/v1/auth/recovery/selfie/stub-result',
  '/api/v1/admin/auth/otp',
  '/api/v1/admin/auth/verify',
  '/api/v1/admin/auth/totp-enrolment',
  '/api/v1/admin/auth/refresh',
]);

/** Public when signed out, the caller's own when a token exists (access spec §11.1, OP-1). */
const OPTIONAL_TOKEN_PATHS: ReadonlySet<string> = new Set(['/api/v1/auth/phone-change']);

interface Token {
  readonly value: string;
  readonly expiresAt: number;
}

type Problem = components['schemas']['Problem'];

function unauthenticated(): Response {
  const body: Problem = {
    type: 'urn:goparcel:problem:UNAUTHENTICATED',
    title: 'Sign in again',
    status: 401,
    code: 'UNAUTHENTICATED',
    requestId: null,
  };
  return new Response(JSON.stringify(body), {
    status: 401,
    headers: { 'Content-Type': 'application/problem+json' },
  });
}

/** True unless the 401 body is a problem naming a code other than `UNAUTHENTICATED`. */
async function sessionEnded(response: Response): Promise<boolean> {
  try {
    const body = (await response.clone().json()) as { code?: unknown };
    return typeof body.code !== 'string' || body.code === 'UNAUTHENTICATED';
  } catch {
    return true;
  }
}

export function createSessionClient(options: SessionClientOptions = {}): SessionClient {
  const baseFetch = options.fetch ?? ((input: Request) => globalThis.fetch(input));
  const uuid = options.randomUUID ?? (() => globalThis.crypto.randomUUID());
  const now = options.now ?? Date.now;
  const skew = options.expirySkewMs ?? 30_000;
  const tokens: Record<Audience, Token | undefined> = { user: undefined, staff: undefined };
  const states: Record<Audience, SessionState> = { user: 'unknown', staff: 'unknown' };
  const inflight = new Map<Audience, Promise<boolean>>();
  const listeners = new Set<(audience: Audience, state: SessionState) => void>();

  // The refresh itself goes through a plain client: it is authenticated by the cookie alone.
  const bare = createApiClient({ baseUrl: options.baseUrl ?? '', fetch: baseFetch });

  const setState = (audience: Audience, next: SessionState): void => {
    if (states[audience] === next) return;
    states[audience] = next;
    for (const listener of listeners) listener(audience, next);
  };

  const store = (audience: Audience, accessToken: string, expiresAt: string): void => {
    const at = Date.parse(expiresAt);
    tokens[audience] = { value: accessToken, expiresAt: Number.isNaN(at) ? now() + 60_000 : at };
    setState(audience, 'signed-in');
  };

  const fresh = (token: Token | undefined): token is Token =>
    token !== undefined && token.expiresAt - skew > now();

  const signOut = (audience: Audience): void => {
    tokens[audience] = undefined;
    setState(audience, 'signed-out');
  };

  const refreshOnce = async (audience: Audience, stale: string | undefined): Promise<boolean> => {
    // Another call in this tab may have refreshed while this one waited for the lock.
    const current = tokens[audience];
    if (fresh(current) && current.value !== stale) return true;
    const { data } =
      audience === 'user'
        ? await bare.POST('/api/v1/auth/refresh')
        : await bare.POST('/api/v1/admin/auth/refresh');
    if (data === undefined) {
      signOut(audience);
      return false;
    }
    store(audience, data.accessToken, data.expiresAt);
    return true;
  };

  const refresh = (audience: Audience, stale?: string): Promise<boolean> => {
    const running = inflight.get(audience);
    if (running !== undefined) return running;
    const task = (async () => {
      try {
        const run = () => refreshOnce(audience, stale);
        return await (options.locks === undefined
          ? run()
          : options.locks.request(REFRESH_LOCKS[audience], run));
      } catch {
        // Network failure: the session may still be valid, so the state is left as it was.
        return false;
      } finally {
        inflight.delete(audience);
      }
    })();
    inflight.set(audience, task);
    return task;
  };

  const ensure = async (audience: Audience): Promise<boolean> =>
    fresh(tokens[audience]) || refresh(audience);

  const authFetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const audience: Audience = url.pathname.startsWith('/api/v1/admin/') ? 'staff' : 'user';
    const headers = new Headers(request.headers);
    const anonymous = headers.has(ANONYMOUS_HEADER);
    headers.delete(ANONYMOUS_HEADER);
    const mutation = request.method !== 'GET' && request.method !== 'HEAD';
    if (mutation && !headers.has(IDEMPOTENCY_HEADER)) headers.set(IDEMPOTENCY_HEADER, uuid());
    // The body is read once, so the retry after a refresh can send it again.
    const body = mutation ? await request.arrayBuffer() : undefined;
    const send = (token: string | undefined): Promise<Response> => {
      const h = new Headers(headers);
      if (token !== undefined) h.set('Authorization', `Bearer ${token}`);
      return baseFetch(
        new Request(url, {
          method: request.method,
          headers: h,
          ...(body === undefined || body.byteLength === 0 ? {} : { body }),
          credentials: 'same-origin',
          cache: 'no-store',
          signal: request.signal,
        }),
      );
    };

    if (anonymous || PUBLIC_PATHS.has(url.pathname)) return send(undefined);

    const optional = OPTIONAL_TOKEN_PATHS.has(url.pathname);
    if (!optional && !(await ensure(audience))) return unauthenticated();
    const token = tokens[audience]?.value;
    const first = await send(token);
    if (first.status !== 401 || token === undefined) return first;
    // A 401 that names another code (`OTP_INVALID` on a signed-in route, P5-10 payout account) is the request's own
    // answer, not an ended session: no refresh, no sign-out.
    if (!(await sessionEnded(first))) return first;
    // One refresh and one retry (the token may have been revoked or rotated by another tab).
    if (!(await refresh(audience, token))) {
      signOut(audience);
      return first;
    }
    const second = await send(tokens[audience]?.value);
    if (second.status === 401) signOut(audience);
    return second;
  };

  return {
    api: createApiClient({ baseUrl: options.baseUrl ?? '', fetch: authFetch }),
    signIn: (audience, token) => {
      store(audience, token.accessToken, token.expiresAt);
    },
    signOut,
    refresh: (audience) => refresh(audience),
    ensure,
    state: (audience) => states[audience],
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

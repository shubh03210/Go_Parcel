// The browser session client (src/session.ts; access spec §5.2): tokens in memory, one refresh per tab under a
// cross-tab lock, retry once after a 401, Idempotency-Key on mutations, sign-out when the refresh fails.
import { describe, expect, it } from 'vitest';
import { createSessionClient, type LockRequester } from '../src/index.js';

const json = (status: number, body: unknown): Response =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': status < 400 ? 'application/json' : 'application/problem+json',
    },
  });

const problem = (status: number, code: string) => ({
  type: `urn:goparcel:problem:${code}`,
  title: code,
  status,
  code,
  requestId: null,
});

const later = new Date(Date.now() + 600_000).toISOString();

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly auth: string | null;
  readonly idempotencyKey: string | null;
  readonly body: string;
}

/** A fake API: `handler` answers by path; every request is recorded. */
function fakeApi(handler: (path: string, auth: string | null) => Response) {
  const seen: Seen[] = [];
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const auth = request.headers.get('authorization');
    seen.push({
      method: request.method,
      path,
      auth,
      idempotencyKey: request.headers.get('idempotency-key'),
      body: await request.text(),
    });
    return handler(path, auth);
  };
  return { fetch, seen };
}

/** A lock manager shared by several "tabs": one holder per name at a time, in request order. */
function sharedLocks(): LockRequester & { readonly granted: string[] } {
  const tails = new Map<string, Promise<unknown>>();
  const granted: string[] = [];
  return {
    granted,
    request<T>(name: string, callback: () => Promise<T>): Promise<T> {
      const previous = tails.get(name) ?? Promise.resolve();
      const next = previous.then(
        () => {
          granted.push(name);
          return callback();
        },
        () => {
          granted.push(name);
          return callback();
        },
      );
      tails.set(name, next);
      return next;
    },
  };
}

describe('createSessionClient', () => {
  it('refreshes from the cookie before the first signed-in call and sends the bearer token', async () => {
    const { fetch, seen } = fakeApi((path) =>
      path === '/api/v1/auth/refresh'
        ? json(200, { accessToken: 'access-1', expiresAt: later })
        : json(200, { language: 'en', whatsappOptIn: true, marketingOptIn: false }),
    );
    const client = createSessionClient({ baseUrl: 'https://app.example', fetch });
    const { data } = await client.api.GET('/api/v1/me/preferences');
    expect(data?.language).toBe('en');
    expect(seen.map((s) => s.path)).toEqual(['/api/v1/auth/refresh', '/api/v1/me/preferences']);
    expect(seen[0]?.auth).toBeNull();
    expect(seen[1]?.auth).toBe('Bearer access-1');
    expect(client.state('user')).toBe('signed-in');
  });

  it('never sends a token to public routes', async () => {
    const { fetch, seen } = fakeApi(() =>
      json(200, { challengeId: 'c', expiresAt: later, resendAfterSeconds: 30 }),
    );
    const client = createSessionClient({ baseUrl: 'https://app.example', fetch });
    client.signIn('user', { accessToken: 'access-1', expiresAt: later });
    await client.api.POST('/api/v1/auth/otp', {
      body: { phone: '+919876543210', purpose: 'LOGIN', language: 'en' },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.auth).toBeNull();
  });

  it('adds an Idempotency-Key to mutations, keeps a caller-chosen one, and none on GET', async () => {
    const { fetch, seen } = fakeApi(() => json(204, null));
    let n = 0;
    const client = createSessionClient({
      baseUrl: 'https://app.example',
      fetch,
      randomUUID: () => `00000000-0000-4000-8000-00000000000${String(++n)}`,
    });
    client.signIn('user', { accessToken: 'access-1', expiresAt: later });
    await client.api.POST('/api/v1/auth/logout');
    await client.api.POST('/api/v1/auth/logout', {
      headers: { 'Idempotency-Key': '11111111-1111-4111-8111-111111111111' },
    });
    await client.api.GET('/api/v1/me');
    expect(seen.map((s) => s.idempotencyKey)).toEqual([
      '00000000-0000-4000-8000-000000000001',
      '11111111-1111-4111-8111-111111111111',
      null,
    ]);
  });

  it('after a 401 refreshes once and retries the same request with the same key and body', async () => {
    let refreshed = 0;
    const { fetch, seen } = fakeApi((path, auth) => {
      if (path === '/api/v1/auth/refresh') {
        refreshed += 1;
        return json(200, { accessToken: 'access-2', expiresAt: later });
      }
      return auth === 'Bearer access-2'
        ? json(200, { language: 'hi', whatsappOptIn: false, marketingOptIn: false })
        : json(401, problem(401, 'UNAUTHENTICATED'));
    });
    const client = createSessionClient({ baseUrl: 'https://app.example', fetch });
    client.signIn('user', { accessToken: 'access-1', expiresAt: later });
    const { data } = await client.api.PATCH('/api/v1/me/preferences', {
      body: { language: 'hi' },
    });
    expect(data?.language).toBe('hi');
    expect(refreshed).toBe(1);
    const patches = seen.filter((s) => s.method === 'PATCH');
    expect(patches).toHaveLength(2);
    expect(patches[0]?.idempotencyKey).toBe(patches[1]?.idempotencyKey);
    expect(patches[1]?.body).toBe('{"language":"hi"}');
  });

  it('returns a 401 that names another code (OTP_INVALID on a signed-in route) without refreshing or signing out', async () => {
    let refreshed = 0;
    const { fetch, seen } = fakeApi((path) => {
      if (path === '/api/v1/auth/refresh') {
        refreshed += 1;
        return json(200, { accessToken: 'access-2', expiresAt: later });
      }
      return json(401, { ...problem(401, 'OTP_INVALID'), attemptsLeft: 4 });
    });
    const client = createSessionClient({ baseUrl: 'https://app.example', fetch });
    client.signIn('user', { accessToken: 'access-1', expiresAt: later });
    const { error, response } = await client.api.POST('/api/v1/me/beneficiaries/{id}/verify', {
      params: { path: { id: '00000000-0000-4000-8000-000000000001' } },
      body: {
        challengeId: '00000000-0000-4000-8000-000000000002',
        code: '123456',
        rematchProviderRef: 'stub',
      },
    });
    expect(response.status).toBe(401);
    expect(error?.code).toBe('OTP_INVALID');
    expect(refreshed).toBe(0);
    expect(seen.filter((s) => s.method === 'POST')).toHaveLength(1);
    expect(client.state('user')).toBe('signed-in');
  });

  it('signs out and tells listeners when the refresh is refused', async () => {
    const { fetch } = fakeApi(() => json(401, problem(401, 'UNAUTHENTICATED')));
    const client = createSessionClient({ baseUrl: 'https://app.example', fetch });
    const events: string[] = [];
    client.subscribe((audience, state) => events.push(`${audience}:${state}`));
    const { error, response } = await client.api.GET('/api/v1/me');
    expect(response.status).toBe(401);
    expect(error?.code).toBe('UNAUTHENTICATED');
    expect(client.state('user')).toBe('signed-out');
    expect(events).toEqual(['user:signed-out']);
  });

  it('shares one refresh between concurrent calls in a tab', async () => {
    let refreshed = 0;
    const { fetch } = fakeApi((path) => {
      if (path === '/api/v1/auth/refresh') {
        refreshed += 1;
        return json(200, { accessToken: 'access-1', expiresAt: later });
      }
      return json(200, { language: 'en', whatsappOptIn: true, marketingOptIn: false });
    });
    const client = createSessionClient({ baseUrl: 'https://app.example', fetch });
    await Promise.all([
      client.api.GET('/api/v1/me/preferences'),
      client.api.GET('/api/v1/me/preferences'),
      client.api.GET('/api/v1/me/preferences'),
    ]);
    expect(refreshed).toBe(1);
  });

  it('two tabs refreshing at once take turns under the lock, so the second sends the rotated cookie', async () => {
    // The server rotates: each refresh token works once, and a reused one revokes the family (§5.2).
    let cookie = 'rt-0';
    const used = new Set<string>();
    let revoked = false;
    const serverRefresh = (sent: string): Response => {
      if (revoked || used.has(sent)) {
        revoked = true;
        return json(401, problem(401, 'UNAUTHENTICATED'));
      }
      used.add(sent);
      cookie = `rt-${String(used.size)}`;
      return json(200, { accessToken: `access-${cookie}`, expiresAt: later });
    };
    // Each tab reads the cookie jar when its request starts, as a browser does.
    const tabFetch = async (request: Request): Promise<Response> => {
      const sent = cookie;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return new URL(request.url).pathname === '/api/v1/auth/refresh'
        ? serverRefresh(sent)
        : json(200, {});
    };
    const locks = sharedLocks();
    const tabA = createSessionClient({ baseUrl: 'https://app.example', fetch: tabFetch, locks });
    const tabB = createSessionClient({ baseUrl: 'https://app.example', fetch: tabFetch, locks });
    const results = await Promise.all([tabA.refresh('user'), tabB.refresh('user')]);
    expect(results).toEqual([true, true]);
    expect(revoked).toBe(false);
    expect(locks.granted).toEqual(['gp-refresh', 'gp-refresh']);

    // Without the lock the same race is a reuse, and both tabs lose the session.
    cookie = 'rt-x';
    used.clear();
    const tabC = createSessionClient({ baseUrl: 'https://app.example', fetch: tabFetch });
    const tabD = createSessionClient({ baseUrl: 'https://app.example', fetch: tabFetch });
    expect(await Promise.all([tabC.refresh('user'), tabD.refresh('user')])).toContain(false);
    expect(revoked).toBe(true);
  });

  it('keeps the staff token apart from the user token and uses the staff refresh route', async () => {
    const { fetch, seen } = fakeApi((path) =>
      path === '/api/v1/admin/auth/refresh'
        ? json(200, { accessToken: 'staff-1', expiresAt: later })
        : json(200, { id: '0193b6c4-1c2d-7e8f-9a0b-1c2d3e4f5a6b', name: 'A', roles: [] }),
    );
    const client = createSessionClient({ baseUrl: 'https://admin.example', fetch });
    client.signIn('user', { accessToken: 'user-1', expiresAt: later });
    await client.api.GET('/api/v1/admin/me');
    expect(seen.map((s) => s.path)).toEqual(['/api/v1/admin/auth/refresh', '/api/v1/admin/me']);
    expect(seen[1]?.auth).toBe('Bearer staff-1');
  });

  it('sends an optional-token route anonymously when asked to', async () => {
    const { fetch, seen } = fakeApi(() =>
      json(200, { challengeId: 'c', expiresAt: later, resendAfterSeconds: 30 }),
    );
    const client = createSessionClient({ baseUrl: 'https://app.example', fetch });
    client.signIn('user', { accessToken: 'user-1', expiresAt: later });
    const body = { newPhone: '+919876543210', language: 'en' as const };
    await client.api.POST('/api/v1/auth/phone-change', { body });
    await client.api.POST('/api/v1/auth/phone-change', {
      body: { ...body, oldPhone: '+919876543211' },
      headers: { 'X-GoParcel-Anonymous': '1' },
    });
    expect(seen.map((s) => s.auth)).toEqual(['Bearer user-1', null]);
  });
});

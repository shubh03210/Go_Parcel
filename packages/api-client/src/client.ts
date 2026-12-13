// @goparcel/api-client: the typed client for /api/v1 (TRD §3.4, §5; AD-05). `schema.ts` is generated from
// `openapi.json` by `pnpm api:generate` and never edited by hand; CI regenerates both and fails on any
// difference (`pnpm api:check`).
//
// The web app calls the API through its same-origin /api/v1 proxy (architecture §9.4), so the default base
// URL is the page's own origin. The access token stays in memory (TRD §5) and is read per request.
import createClient, { type Client, type Middleware } from 'openapi-fetch';
import type { components, paths } from './schema.js';

export type { components, paths } from './schema.js';
export type Problem = components['schemas']['Problem'];
export type Meta = components['schemas']['Meta'];
export type ApiClient = Client<paths>;

export interface ApiClientOptions {
  /** Origin to call; '' (default) means the page's own origin, i.e. the /api/v1 proxy. */
  readonly baseUrl?: string;
  /** Returns the current access token, if signed in. Sent as `Authorization: Bearer …` (CSRF, §9.4). */
  readonly accessToken?: () => string | undefined;
  /** For tests, server-side calls and the session client (session.ts). */
  readonly fetch?: (input: Request) => Promise<Response>;
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const client = createClient<paths>({
    baseUrl: options.baseUrl ?? '',
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const { accessToken } = options;
  if (accessToken !== undefined) {
    const auth: Middleware = {
      onRequest({ request }) {
        const token = accessToken();
        if (token !== undefined) request.headers.set('Authorization', `Bearer ${token}`);
        return request;
      },
    };
    client.use(auth);
  }
  return client;
}

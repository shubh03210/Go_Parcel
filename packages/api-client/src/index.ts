// @goparcel/api-client: the typed client for /api/v1 (TRD §3.4, §5; AD-05). `schema.ts` is generated from
// `openapi.json` by `pnpm api:generate` and never edited by hand; CI regenerates both and fails on any
// difference (`pnpm api:check`).
//
// The web app calls the API through its same-origin /api/v1 proxy (architecture §9.4), so the default base
// URL is the page's own origin. The access token stays in memory (TRD §5) and is read per request.
export type { components, paths } from './schema.js';
export {
  type ApiClient,
  type ApiClientOptions,
  createApiClient,
  type Meta,
  type Problem,
} from './client.js';
export {
  ANONYMOUS_HEADER,
  type Audience,
  createSessionClient,
  type LockRequester,
  REFRESH_LOCKS,
  type SessionClient,
  type SessionClientOptions,
  type SessionState,
} from './session.js';

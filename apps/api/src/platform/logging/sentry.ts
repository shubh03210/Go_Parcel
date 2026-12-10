// Error reporting (platform spec §9.2): @sentry/nestjs in the API and the worker. Off when SENTRY_DSN is
// empty. No personal data: every data-collection category off (Sentry 11's replacement for sendDefaultPii),
// no request bodies, cookies or user, and the log redaction applied to everything else before an event
// leaves the process.
import * as Sentry from '@sentry/nestjs';
import type { AppEnv } from '@goparcel/contracts';
import { RequestContext } from '../request/request-context.js';
import type { Service } from './logger.js';
import { redact, redactString } from './redact.js';

export interface SentryOptions {
  readonly dsn: string | undefined;
  readonly environment: AppEnv;
  /** Git SHA of the build. */
  readonly release: string | undefined;
  readonly service: Service;
}

let enabled = false;

export function sentryEnabled(): boolean {
  return enabled;
}

/** Initialises Sentry once, before the Nest application is created. Returns whether it is on. */
export function initSentry(options: SentryOptions): boolean {
  if (options.dsn === undefined || options.dsn === '') return false;
  Sentry.init(sentryInitOptions({ ...options, dsn: options.dsn }));
  enabled = true;
  return true;
}

/** The options passed to Sentry.init (exported for tests). */
export function sentryInitOptions(options: SentryOptions & { dsn: string }): Sentry.NodeOptions {
  return {
    dsn: options.dsn,
    environment: options.environment,
    // The service, never the host name (a developer's machine or a container id).
    serverName: options.service,
    ...(options.release === undefined ? {} : { release: options.release }),
    // Sentry 11 replaced `sendDefaultPii` with per-category settings: collect none of them.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    tracesSampleRate: 0,
    initialScope: { tags: { service: options.service } },
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
  };
}

type SentryEvent = Parameters<NonNullable<Sentry.NodeOptions['beforeSend']>>[0];
type Breadcrumb = Parameters<NonNullable<Sentry.NodeOptions['beforeBreadcrumb']>>[0];

/** Strips everything personal from an event (exported for tests). */
export function scrubEvent<E extends SentryEvent>(event: E): E {
  delete event.user;
  if (event.request !== undefined) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.query_string;
    if (event.request.url !== undefined) event.request.url = redactString(event.request.url);
    if (event.request.headers !== undefined) {
      event.request.headers = redact(event.request.headers) as Record<string, string>;
    }
  }
  if (event.message !== undefined) event.message = redactString(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (ex.value !== undefined) ex.value = redactString(ex.value);
  }
  if (event.extra !== undefined) event.extra = redact(event.extra) as Record<string, unknown>;
  if (event.contexts !== undefined)
    event.contexts = redact(event.contexts) as typeof event.contexts;
  if (event.breadcrumbs !== undefined) {
    event.breadcrumbs = event.breadcrumbs.map((b) => scrubBreadcrumb(b));
  }
  return event;
}

export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb {
  if (crumb.message !== undefined) crumb.message = redactString(crumb.message);
  if (crumb.data !== undefined) crumb.data = redact(crumb.data) as Record<string, unknown>;
  return crumb;
}

/** Reports an unexpected error with the current request id; a no-op when Sentry is off. */
export function reportError(error: unknown, tags: Readonly<Record<string, string>> = {}): void {
  if (!enabled) return;
  const requestId = RequestContext.requestId();
  Sentry.withScope((scope) => {
    if (requestId !== undefined) scope.setTag('requestId', requestId);
    for (const [k, v] of Object.entries(tags)) scope.setTag(k, v);
    Sentry.captureException(error);
  });
}

/** Raises an operational alert (outbox lag, queue age, dead letters); grouped by `key`. */
export function reportAlert(
  key: string,
  message: string,
  extra: Readonly<Record<string, unknown>>,
): void {
  if (!enabled) return;
  Sentry.withScope((scope) => {
    scope.setFingerprint(['alert', key]);
    scope.setTag('alert', key);
    scope.setExtras({ ...extra });
    Sentry.captureMessage(message, 'error');
  });
}

/** Sends queued events before the process exits (startup refusal, shutdown). */
export async function flushSentry(timeoutMs = 2_000): Promise<void> {
  if (enabled) await Sentry.flush(timeoutMs);
}

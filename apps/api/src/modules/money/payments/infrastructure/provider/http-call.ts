// One provider HTTP call, classified into the port's result shape (money spec §5.1). Shared by the payment adapters;
// the vendor-specific body parsing is the adapter's `parse`.
import { performance } from 'node:perf_hooks';
import type { ProviderResult } from './port.js';

export interface HttpCallInput<T> {
  readonly fetch: typeof fetch;
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly timeoutMs: number;
  /** Maps a 2xx JSON body to the port type; throws when the body is not understood. */
  readonly parse: (body: unknown) => T;
  /** Reads the provider's failure code from a 4xx body. */
  readonly failureCodeOf: (body: unknown) => string | undefined;
}

/**
 * - no answer (network error, abort after `timeoutMs`), 5xx, 429, or a 2xx body the adapter cannot read → TIMEOUT
 *   (unknown: the caller fetches by reference);
 * - 404 → NOT_FOUND; any other 4xx → FAILED (the provider says nothing moved);
 * - 2xx → OK with the parsed data.
 */
export async function httpCall<T>(input: HttpCallInput<T>): Promise<ProviderResult<T>> {
  const started = performance.now();
  const elapsed = (): number => Math.max(0, Math.round(performance.now() - started));
  let res: Response;
  try {
    res = await input.fetch(input.url, {
      method: input.method,
      headers: {
        ...input.headers,
        ...(input.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      signal: AbortSignal.timeout(input.timeoutMs),
      redirect: 'error',
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return {
      outcome: 'TIMEOUT',
      failureCode: timedOut ? 'TIMEOUT' : 'NETWORK',
      httpStatus: null,
      durationMs: elapsed(),
    };
  }
  let body: unknown;
  try {
    const text = await res.text();
    body = text === '' ? null : (JSON.parse(text) as unknown);
  } catch {
    body = undefined;
  }
  const httpStatus = res.status;
  if (httpStatus >= 500 || httpStatus === 429) {
    return {
      outcome: 'TIMEOUT',
      failureCode: httpStatus === 429 ? 'RATE_LIMITED' : 'PROVIDER_ERROR',
      httpStatus,
      durationMs: elapsed(),
    };
  }
  if (httpStatus === 404) {
    return { outcome: 'NOT_FOUND', httpStatus, durationMs: elapsed() };
  }
  if (httpStatus >= 400 || httpStatus < 200 || httpStatus >= 300) {
    return {
      outcome: 'FAILED',
      failureCode: input.failureCodeOf(body) ?? `HTTP_${String(httpStatus)}`,
      httpStatus,
      durationMs: elapsed(),
    };
  }
  try {
    return { outcome: 'OK', data: input.parse(body), httpStatus, durationMs: elapsed() };
  } catch {
    return { outcome: 'TIMEOUT', failureCode: 'BAD_RESPONSE', httpStatus, durationMs: elapsed() };
  }
}

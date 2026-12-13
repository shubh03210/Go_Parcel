// One shape for every API result in the screens: data, or a problem (App Flow §9). A thrown fetch (network
// down) becomes a problem with no code, shown as "Something went wrong (code NET). Try again."
import type { Problem } from './client';

/** The problem body plus its safe extras (platform spec §3.4), e.g. `attemptsLeft`, `restrictionReasons`. */
export type ProblemBody = Problem & Readonly<Record<string, unknown>>;

export type Outcome<T> =
  | { readonly ok: true; readonly data: T; readonly status: number }
  | {
      readonly ok: false;
      readonly problem: ProblemBody | undefined;
      readonly status: number;
      /** Seconds, from Retry-After on a 429. */
      readonly retryAfter: number | undefined;
    };

interface FetchResult {
  readonly data?: unknown;
  readonly error?: unknown;
  readonly response: Response;
}

export async function call<R extends FetchResult>(
  request: Promise<R>,
): Promise<Outcome<Exclude<R['data'], undefined>>> {
  try {
    const { data, error, response } = await request;
    if (response.ok) {
      return { ok: true, data: data as Exclude<R['data'], undefined>, status: response.status };
    }
    const retry = Number(response.headers.get('Retry-After'));
    return {
      ok: false,
      problem: isProblem(error) ? error : undefined,
      status: response.status,
      retryAfter: Number.isFinite(retry) && retry > 0 ? retry : undefined,
    };
  } catch {
    return { ok: false, problem: undefined, status: 0, retryAfter: undefined };
  }
}

function isProblem(value: unknown): value is ProblemBody {
  return typeof value === 'object' && value !== null && 'code' in value;
}

export type Failure = Extract<Outcome<unknown>, { ok: false }>;

/** A success answer the screen did not expect: shown as the generic "Something went wrong (code 500)". */
export const UNEXPECTED: Failure = {
  ok: false,
  problem: undefined,
  status: 500,
  retryAfter: undefined,
};

export const codeOf = (failure: Failure): string | undefined => failure.problem?.code;

/** Field paths of a VALIDATION_FAILED problem (e.g. `displayFirstName`, `emergencyContact.phone`). */
export function invalidPaths(failure: Failure): Set<string> {
  return new Set((failure.problem?.errors ?? []).map((e) => e.path));
}

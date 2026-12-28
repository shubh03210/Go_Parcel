'use client';
// One read of the API for a screen (App Flow §2.5): loading, the data, or a failure the screen shows with
// "Try again" (App Flow §9). `reload` reads again, e.g. after a command changed the record.
import { useCallback, useEffect, useState } from 'react';
import { call, type Failure, type Outcome } from '../auth/call';

export type Loaded<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly failure: Failure }
  | { readonly kind: 'ready'; readonly data: T };

interface FetchResult {
  readonly data?: unknown;
  readonly error?: unknown;
  readonly response: Response;
}

export function useApi<R extends FetchResult>(
  request: (() => Promise<R>) | null,
  deps: readonly unknown[],
): {
  state: Loaded<Exclude<R['data'], undefined>>;
  reload: () => void;
  set: (data: Exclude<R['data'], undefined>) => void;
} {
  type T = Exclude<R['data'], undefined>;
  const [state, setState] = useState<Loaded<T>>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (request === null) return;
    let live = true;
    void call(request()).then((result: Outcome<T>) => {
      if (!live) return;
      setState(
        result.ok ? { kind: 'ready', data: result.data } : { kind: 'error', failure: result },
      );
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller lists what the request depends on
  }, [...deps, round]);

  const reload = useCallback(() => {
    setState({ kind: 'loading' });
    setRound((r) => r + 1);
  }, []);
  const set = useCallback((data: T) => {
    setState({ kind: 'ready', data });
  }, []);
  return { state, reload, set };
}

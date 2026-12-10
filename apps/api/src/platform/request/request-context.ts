// Per-request context (platform spec §3.3), carried through async calls with AsyncLocalStorage. Holds the
// request id, and the actor once `authz` has resolved it (P1-14; a test resolver until then).
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Actor } from '@goparcel/contracts';

export interface RequestContextData {
  readonly requestId: string;
  actor?: Actor;
}

const storage = new AsyncLocalStorage<RequestContextData>();

export const RequestContext = {
  run<T>(data: RequestContextData, work: () => T): T {
    return storage.run(data, work);
  },
  current(): RequestContextData | undefined {
    return storage.getStore();
  },
  /** The current request id, or undefined outside a request (worker jobs set their own in P1-09). */
  requestId(): string | undefined {
    return storage.getStore()?.requestId;
  },
  /** The resolved actor, or undefined before `authz` ran (or on public routes). */
  actor(): Actor | undefined {
    return storage.getStore()?.actor;
  },
  /** Called by `authz` once the actor is known. Throws outside a request. */
  setActor(actor: Actor): void {
    const store = storage.getStore();
    if (store === undefined) throw new Error('RequestContext.setActor outside a request');
    store.actor = actor;
  },
};

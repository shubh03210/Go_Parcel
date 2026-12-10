// Per-request context (platform spec §3.3), carried through async calls with AsyncLocalStorage. Holds the
// request id now; `authz` adds the actor in P1-14. Read it with `RequestContext.requestId()`.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContextData {
  readonly requestId: string;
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
};

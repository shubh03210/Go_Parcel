// Browser globals that may be missing: the offline code also runs in the service worker (no window or document),
// in browsers without a feature, and in Node tests. The DOM types declare them always present.
export interface MaybeGlobals {
  readonly navigator?: Partial<Navigator>;
  readonly indexedDB?: IDBFactory;
  readonly window?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  readonly document?: Pick<Document, 'visibilityState'>;
}

export const maybe = globalThis as MaybeGlobals;

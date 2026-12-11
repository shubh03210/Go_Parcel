/// <reference lib="webworker" />
// Service worker (TD-11, architecture §13.1): caches static assets ONLY. API responses and pages are never
// cached, so no personal data (codes, addresses, phone numbers) is ever stored by the worker.
import type { PrecacheEntry, RuntimeCaching, SerwistGlobalConfig } from 'serwist';
import { CacheFirst, ExpirationPlugin, Serwist } from 'serwist';

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

/** Build output, fonts, icons and brand files; everything else goes to the network untouched. */
const STATIC_ASSET = /^\/(?:_next\/static\/|brand\/|icons\/|fonts\/)/;

const runtimeCaching: RuntimeCaching[] = [
  {
    matcher: ({ url, sameOrigin }) => sameOrigin && STATIC_ASSET.test(url.pathname),
    handler: new CacheFirst({
      cacheName: 'static-assets',
      plugins: [new ExpirationPlugin({ maxEntries: 200, maxAgeSeconds: 30 * 24 * 60 * 60 })],
    }),
  },
];

const serwist = new Serwist({
  // Precache only build assets, never HTML documents.
  precacheEntries: (self.__SW_MANIFEST ?? []).filter((entry) => {
    const url = typeof entry === 'string' ? entry : entry.url;
    return STATIC_ASSET.test(new URL(url, self.location.origin).pathname);
  }),
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: false,
  runtimeCaching,
});

serwist.addEventListeners();

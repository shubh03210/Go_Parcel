/// <reference lib="webworker" />
// Service worker (TD-11, architecture §13.1): caches static assets ONLY. API responses and pages are never
// cached, so no personal data (codes, addresses, phone numbers) is ever stored by the worker.
import { createSessionClient } from '@goparcel/api-client';
import {
  createEvidenceApi,
  createHandoverSender,
  flushOffline,
  HandoverQueue,
  offlineSyncListener,
  openOfflineDb,
  PhotoQueue,
} from '@goparcel/ui/offline';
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

// Background Sync (custody spec §12.1, Chromium only): sends the offline handover queue and the photo uploads after the
// tab is closed. The worker keeps no token: it gets an access token from the refresh cookie under the same Web Lock
// as the tabs (access spec §5.2) and holds it in memory for this run only. Recipient entries need the link token, which
// the device does not store, so only the recipient page sends them. Safari and Firefox rely on the page's own flush.
const onSync = offlineSyncListener(async () => {
  const db = await openOfflineDb(self.indexedDB);
  const queue = new HandoverQueue({ db, locks: self.navigator.locks });
  try {
    const { api } = createSessionClient({ locks: self.navigator.locks });
    return await flushOffline({
      queue,
      photos: new PhotoQueue({ db, locks: self.navigator.locks }),
      evidence: createEvidenceApi(api, (input, init) => self.fetch(input, init)),
      send: createHandoverSender(api),
    });
  } finally {
    queue.close();
    db.close();
  }
});
self.addEventListener('sync', (event) => {
  onSync(event);
});

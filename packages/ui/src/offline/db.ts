// The device's offline database (custody spec §12.1; arch §8.9 "Offline queue"). One IndexedDB database per origin,
// shared by the pages and the service worker:
// - `handover-queue`: code entries, cash taps and handover claims waiting for the server (auto-increment `seq`, so
//   the order survives a reload or a closed tab);
// - `handover-outcomes`: what the server answered to an entry that needs the user's attention (a deterministic
//   refusal, or an entry that expired unsent) — never the code;
// - `photo-uploads`: evidence photos waiting to be uploaded (bytes, checksum, upload progress).
// Nothing else is stored: no tokens, no API responses, no personal data beyond the code until it is acknowledged.

import { maybe } from '../env.js';

export const OFFLINE_DB_NAME = 'goparcel-offline';
const OFFLINE_DB_VERSION = 1;

export const STORES = {
  queue: 'handover-queue',
  outcomes: 'handover-outcomes',
  photos: 'photo-uploads',
} as const;
export type StoreName = (typeof STORES)[keyof typeof STORES];

/** A small promise layer over one open database. */
export interface OfflineDb {
  all<T>(store: StoreName): Promise<T[]>;
  get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined>;
  /** Inserts or replaces; resolves with the key (the new `seq` for an auto-increment insert). */
  put(store: StoreName, value: object): Promise<IDBValidKey>;
  delete(store: StoreName, key: IDBValidKey): Promise<void>;
  /** Several writes in one transaction: all or none (e.g. delete an entry and record its outcome). */
  write(
    stores: readonly StoreName[],
    run: (tx: {
      put(store: StoreName, value: object): void;
      delete(store: StoreName, key: IDBValidKey): void;
    }) => void,
  ): Promise<void>;
  close(): void;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('IndexedDB request failed'));
    };
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error('IndexedDB transaction failed'));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    };
  });
}

/**
 * Opens (and on first use creates) the offline database. `factory` is `indexedDB` in pages and in the service
 * worker; tests pass a fake one.
 */
export async function openOfflineDb(
  factory: IDBFactory | undefined = maybe.indexedDB,
): Promise<OfflineDb> {
  if (factory === undefined) throw new Error('IndexedDB is not available');
  const open = factory.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
  open.onupgradeneeded = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains(STORES.queue)) {
      db.createObjectStore(STORES.queue, { keyPath: 'seq', autoIncrement: true });
    }
    if (!db.objectStoreNames.contains(STORES.outcomes)) {
      db.createObjectStore(STORES.outcomes, { keyPath: 'seq' });
    }
    if (!db.objectStoreNames.contains(STORES.photos)) {
      db.createObjectStore(STORES.photos, { keyPath: 'id' });
    }
  };
  const db = await request(open);
  // Another context opening a newer version asks this one to let go.
  db.onversionchange = () => {
    db.close();
  };

  const store = (name: StoreName, mode: IDBTransactionMode) =>
    db.transaction(name, mode).objectStore(name);

  return {
    all: <T>(name: StoreName) => request(store(name, 'readonly').getAll()) as Promise<T[]>,
    get: <T>(name: StoreName, key: IDBValidKey) =>
      request(store(name, 'readonly').get(key)) as Promise<T | undefined>,
    put: (name, value) => request(store(name, 'readwrite').put(value)),
    delete: async (name, key) => {
      await request(store(name, 'readwrite').delete(key));
    },
    write: async (names, run) => {
      const tx = db.transaction([...names], 'readwrite');
      const finished = done(tx);
      run({
        put: (name, value) => {
          tx.objectStore(name).put(value);
        },
        delete: (name, key) => {
          tx.objectStore(name).delete(key);
        },
      });
      await finished;
    },
    close: () => {
      db.close();
    },
  };
}

/**
 * Asks the browser not to evict this origin's storage under pressure (best effort: Chrome grants it to installed or
 * engaged sites, Safari and Firefox may ask or ignore it). Resolves with the browser's answer; never throws.
 */
export async function requestPersistentStorage(
  storage: Partial<StorageManager> | undefined = maybe.navigator?.storage,
): Promise<boolean> {
  try {
    if (storage?.persist === undefined || storage.persisted === undefined) return false;
    if (await storage.persisted()) return true;
    return await storage.persist();
  } catch {
    return false;
  }
}

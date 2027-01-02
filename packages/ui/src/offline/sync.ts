// When the offline queues are sent (custody spec §12.1; arch §8.9 step 2): on `online`, on app open, when the page
// becomes visible again, on a backoff timer while something is waiting, and through Background Sync where the
// browser has it (Chromium). Safari and Firefox have no Background Sync: there the page flushes on its own events,
// and whatever is left waits for the next app open (entries keep for 24 h).
import { maybe } from '../env.js';
import type { FlushOptions, FlushReport, HandoverQueue } from './handover-queue.js';
import type { EvidenceApi, PhotoQueue, PhotoRunReport } from './photo-queue.js';

/** The Background Sync tag the service worker answers. */
export const OFFLINE_SYNC_TAG = 'gp-offline-queue';

export interface OfflineFlushOptions extends FlushOptions {
  readonly queue: HandoverQueue;
  readonly photos?: PhotoQueue;
  readonly evidence?: EvidenceApi;
}

export interface OfflineFlushReport {
  readonly handover: FlushReport;
  readonly photos?: PhotoRunReport;
  /** Something is still waiting (the caller retries later; a sync event rejects so the browser retries). */
  readonly pending: boolean;
}

/** Handover entries first (a handover photo needs the verification), then the due photo uploads. */
export async function flushOffline(options: OfflineFlushOptions): Promise<OfflineFlushReport> {
  const handover = await options.queue.flush(options);
  if (options.photos === undefined || options.evidence === undefined) {
    return { handover, pending: handover.remaining > 0 };
  }
  const waiting = new Set(
    (await options.queue.pending())
      .filter((e) => e.kind === 'code')
      .map((e) => `${e.deliveryId}:${e.stage}`),
  );
  const photos = await options.photos.run(options.evidence, waiting);
  return { handover, photos, pending: handover.remaining > 0 || photos.remaining > 0 };
}

interface SyncRegistration {
  readonly sync?: { register(tag: string): Promise<void> };
}

/**
 * Asks the service worker for a Background Sync (Chromium), so the queue is sent even after the tab is closed.
 * Resolves false where the browser has none or refuses; never throws.
 */
export async function requestBackgroundSync(
  container: Partial<ServiceWorkerContainer> | undefined = maybe.navigator?.serviceWorker,
): Promise<boolean> {
  try {
    if (container?.ready === undefined) return false;
    const registration = (await container.ready) as ServiceWorkerRegistration & SyncRegistration;
    if (registration.sync === undefined) return false;
    await registration.sync.register(OFFLINE_SYNC_TAG);
    return true;
  } catch {
    return false;
  }
}

export interface ForegroundSyncOptions {
  /** One flush; the page passes `() => flushOffline({...})` with its own client. */
  readonly flush: () => Promise<OfflineFlushReport>;
  /** `window` in pages (events `online`, `visibilitychange`); tests pass a fake. */
  readonly target?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  readonly isVisible?: () => boolean;
  readonly isOnline?: () => boolean;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  /** Called after each flush (the page refreshes its pending list). */
  readonly onReport?: (report: OfflineFlushReport) => void;
}

/** Retry timer while something waits: 5 s, doubling, at most 5 minutes. */
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;

/**
 * The foreground fallback: flushes now (app open), on `online`, when the page becomes visible, and on a backoff
 * timer while entries wait. Returns `stop` and a `kick` the page calls after saving something.
 */
export function startForegroundSync(options: ForegroundSyncOptions): {
  stop(): void;
  kick(): void;
} {
  const target = options.target ?? maybe.window;
  const isVisible = options.isVisible ?? (() => maybe.document?.visibilityState !== 'hidden');
  const isOnline = options.isOnline ?? (() => maybe.navigator?.onLine ?? true);
  const setTimer =
    options.setTimer ?? ((run: () => void, ms: number) => globalThis.setTimeout(run, ms));
  const clearTimer =
    options.clearTimer ??
    ((handle: unknown) => {
      globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
    });
  let running: Promise<void> | undefined;
  const state = { again: false, stopped: false };
  // A kick during a flush asks for one more pass (read through a function: the flag changes across awaits).
  const rerun = (): boolean => state.again && !state.stopped;
  let timer: unknown;
  let delay = RETRY_MIN_MS;

  const schedule = (pending: boolean): void => {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
    if (!pending || state.stopped) {
      delay = RETRY_MIN_MS;
      return;
    }
    timer = setTimer(() => {
      timer = undefined;
      kick();
    }, delay);
    delay = Math.min(delay * 2, RETRY_MAX_MS);
  };

  const kick = (): void => {
    if (state.stopped) return;
    if (running !== undefined) {
      state.again = true;
      return;
    }
    const loop = async (): Promise<void> => {
      do {
        state.again = false;
        let pending = true;
        try {
          if (isOnline()) {
            const report = await options.flush();
            pending = report.pending;
            options.onReport?.(report);
          }
        } catch {
          pending = true;
        }
        schedule(pending && isOnline());
      } while (rerun());
    };
    // Cleared in `finally`, never inside the loop: offline, the loop finishes without an await, before `running` is
    // assigned, and clearing it there left a settled promise behind that turned every later kick into a no-op
    // (found by the P6-09 screen test: a code saved offline was never sent on `online`).
    running = loop().finally(() => {
      running = undefined;
    });
  };

  const onOnline = (): void => {
    delay = RETRY_MIN_MS;
    kick();
  };
  const onVisible = (): void => {
    if (isVisible()) kick();
  };
  target?.addEventListener('online', onOnline);
  target?.addEventListener('visibilitychange', onVisible);
  kick();
  return {
    kick,
    stop() {
      state.stopped = true;
      if (timer !== undefined) clearTimer(timer);
      target?.removeEventListener('online', onOnline);
      target?.removeEventListener('visibilitychange', onVisible);
    },
  };
}

/** The Background Sync event as the service worker receives it. */
export interface SyncEventLike {
  readonly tag: string;
  waitUntil(promise: Promise<unknown>): void;
}

/**
 * The service worker's `sync` listener. The flush runs in the worker (the tab may be closed); when something is still
 * waiting the promise rejects, so the browser schedules another sync with its own backoff.
 */
export function offlineSyncListener(
  flush: () => Promise<OfflineFlushReport>,
): (event: SyncEventLike) => void {
  return (event) => {
    if (event.tag !== OFFLINE_SYNC_TAG) return;
    event.waitUntil(
      flush().then((report) => {
        if (report.pending) throw new Error('offline queue: entries still waiting');
      }),
    );
  };
}

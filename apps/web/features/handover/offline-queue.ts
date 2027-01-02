'use client';
// The page side of the offline handover queue and the photo uploads (custody spec §12.1; P6-08 `@goparcel/ui/offline`;
// P6-09). One hook per page: it opens the IndexedDB outbox, flushes on open, on `online`, when the page becomes visible
// and on a backoff timer, asks the service worker for a Background Sync where the browser has one, and exposes what is
// still waiting for this delivery (never a code) and the server's late answers (outcomes, shown once).
//
// `submit` resolves ACCEPTED only for a server 2xx; QUEUED means "Saved — will verify when you're back online". The
// client is passed in: the session client on the signed-in pages, a plain client on the recipient page (its session is
// the `gp_rs` cookie), so this file never loads the user session code on `/r/:token`.
import type { ApiClient } from '@goparcel/api-client';
import type { CapturedPhoto } from '@goparcel/ui/camera';
import {
  createEvidenceApi,
  createHandoverSender,
  type EvidenceStage,
  flushOffline,
  type HandoverAction,
  HandoverQueue,
  openOfflineDb,
  type OfflineDb,
  type PendingEntry,
  PhotoQueue,
  type PhotoJobView,
  type QueueOutcome,
  requestBackgroundSync,
  requestPersistentStorage,
  startForegroundSync,
  type SubmitResult,
} from '@goparcel/ui/offline';
import { useCallback, useEffect, useRef, useState } from 'react';

export type { PendingEntry, PhotoJobView, QueueOutcome, SubmitResult };

export interface QueueSettings {
  /** `clientConfig.photoMaxKb` of `GET /deliveries/{id}` (the package default until the first read). */
  readonly photoMaxKb?: number | undefined;
  /** `clientConfig.uploadRetryMinutes`. */
  readonly uploadRetryMinutes?: number | undefined;
}

export interface OfflineQueue {
  /** False until IndexedDB is open (or failed: then `submit` sends directly and never queues). */
  readonly ready: boolean;
  /** IndexedDB could not be opened (private mode on some browsers): nothing can wait offline. */
  readonly unavailable: boolean;
  readonly pending: readonly PendingEntry[];
  /** Late answers for this delivery since the page opened (deleted from the device once read). */
  readonly outcomes: readonly QueueOutcome[];
  readonly photos: readonly PhotoJobView[];
  /** Ids of photos that left the queue as stored since the page opened. */
  readonly uploaded: readonly string[];
  /** Counts background sends the server answered (a saved action accepted, refused or expired): pages read again. */
  readonly settled: number;
  submit(action: HandoverAction): Promise<SubmitResult | { state: 'FAILED' }>;
  addPhoto(photo: CapturedPhoto, stage: EvidenceStage): Promise<string | null>;
  retryPhoto(id: string): Promise<void>;
  discardPhoto(id: string): Promise<void>;
  dismissOutcome(seq: number): void;
}

interface Engine {
  readonly db: OfflineDb;
  readonly queue: HandoverQueue;
  readonly photos: PhotoQueue;
}

export function useOfflineQueue(
  client: ApiClient,
  deliveryId: string | undefined,
  /** `null` until the page knows the delivery's limits (the outbox is opened once, with them). */
  settings: QueueSettings | null,
  recipientToken?: string,
): OfflineQueue {
  const [engine, setEngine] = useState<Engine | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [pending, setPending] = useState<readonly PendingEntry[]>([]);
  const [outcomes, setOutcomes] = useState<readonly QueueOutcome[]>([]);
  const [photos, setPhotos] = useState<readonly PhotoJobView[]>([]);
  const [uploaded, setUploaded] = useState<readonly string[]>([]);
  const [settled, setSettled] = useState(0);
  const kickRef = useRef<() => void>(() => undefined);
  const known = useRef(new Set<string>());
  /** Refusals this page got as the direct answer of its own submit (shown there, never again as a late answer). */
  const answeredHere = useRef(new Set<number>());
  const waiting = settings === null;
  const photoMaxKb = settings?.photoMaxKb;
  const uploadRetryMinutes = settings?.uploadRetryMinutes;

  // Open the outbox once per page and per settings (the photo limits come from the delivery read).
  useEffect(() => {
    if (waiting) return;
    const guard = { live: true };
    let opened: Engine | null = null;
    void (async () => {
      try {
        const db = await openOfflineDb();
        const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
        opened = {
          db,
          queue: new HandoverQueue({ db, locks }),
          photos: new PhotoQueue({
            db,
            locks,
            ...(photoMaxKb === undefined ? {} : { maxBytes: photoMaxKb * 1024 }),
            ...(uploadRetryMinutes === undefined
              ? {}
              : { retryWindowMs: uploadRetryMinutes * 60_000 }),
          }),
        };
        if (!guard.live) {
          opened.queue.close();
          db.close();
          return;
        }
        void requestPersistentStorage();
        setEngine(opened);
      } catch {
        if (guard.live) setUnavailable(true);
      }
    })();
    return () => {
      guard.live = false;
      if (opened !== null) {
        opened.queue.close();
        opened.db.close();
        // Nothing may use the closed connection (a read in flight fails quietly, see refresh).
        setEngine(null);
      }
    };
  }, [waiting, photoMaxKb, uploadRetryMinutes]);

  // Without a delivery (the trip's day of travel) the page sees every delivery's waiting actions.
  const mine = useCallback(
    (e: { deliveryId: string }) => deliveryId === undefined || e.deliveryId === deliveryId,
    [deliveryId],
  );

  const refresh = useCallback(async () => {
    if (engine === null) return;
    let read;
    try {
      read = await Promise.all([
        engine.queue.pending(),
        engine.queue.outcomes(),
        engine.photos.list(),
      ]);
    } catch {
      // The connection closed under the read (the page is leaving or reopening the outbox): the next read shows it.
      return;
    }
    const [entries, answers, jobs] = read;
    setPending(entries.filter(mine));
    // Only a delivery's own page shows (and so deletes) its late answers.
    const fresh =
      deliveryId === undefined
        ? []
        : answers.filter((o) => mine(o) && !answeredHere.current.has(o.seq));
    if (fresh.length > 0) {
      // Shown once, then deleted from the device (custody spec §12.1).
      setOutcomes((current) => [
        ...current,
        ...fresh.filter((o) => !current.some((c) => c.seq === o.seq)),
      ]);
      for (const o of fresh) void engine.queue.dismissOutcome(o.seq);
    }
    const ours = jobs.filter(mine);
    // A job that left the queue without failing was stored (stored jobs are deleted at once).
    const gone = [...known.current].filter((id) => !ours.some((j) => j.id === id));
    if (gone.length > 0) setUploaded((u) => [...u, ...gone.filter((id) => !u.includes(id))]);
    known.current = new Set(ours.filter((j) => j.status === 'PENDING').map((j) => j.id));
    for (const j of ours) if (j.status === 'FAILED') known.current.delete(j.id);
    setPhotos(ours);
  }, [engine, mine, deliveryId]);

  const send = useCallback(() => createHandoverSender(client), [client]);

  useEffect(() => {
    if (engine === null) return;
    const evidence = createEvidenceApi(client);
    const sender = send();
    const sync = startForegroundSync({
      flush: () =>
        flushOffline({
          queue: engine.queue,
          photos: engine.photos,
          evidence,
          send: sender,
          ...(recipientToken === undefined ? {} : { recipientToken }),
        }),
      onReport: (report) => {
        const { accepted, rejected, expired } = report.handover;
        if (accepted + rejected + expired > 0) setSettled((n) => n + 1);
        void refresh();
      },
    });
    kickRef.current = () => {
      sync.kick();
    };
    const unsubscribe = engine.queue.subscribe(() => {
      void refresh();
    });
    queueMicrotask(() => {
      void refresh();
    });
    return () => {
      sync.stop();
      unsubscribe();
      kickRef.current = () => undefined;
    };
  }, [engine, client, send, refresh, recipientToken]);

  const submit = useCallback(
    async (action: HandoverAction): Promise<SubmitResult | { state: 'FAILED' }> => {
      if (engine === null) {
        if (!unavailable) return { state: 'FAILED' };
        // No outbox on this browser: send once with a fresh key; a lost answer is a failure the user retries.
        const stage =
          action.kind === 'code'
            ? action.route === 'pickup'
              ? 'PICKUP'
              : action.route === 'return-handover'
                ? 'RETURN'
                : 'DELIVERY'
            : action.stage;
        try {
          const sender = send();
          const answer = await sender(
            {
              ...action,
              seq: 0,
              stage,
              idempotencyKey: crypto.randomUUID(),
              createdAt: Date.now(),
              attempts: 0,
              ...(recipientToken === undefined ? {} : { recipientKey: 'direct' }),
              ...(action.kind === 'cash-received' ? {} : { claimedAt: new Date().toISOString() }),
            } as Parameters<ReturnType<typeof createHandoverSender>>[0],
            recipientToken === undefined ? {} : { recipientToken },
          );
          if (answer.status >= 200 && answer.status < 300) {
            return { state: 'ACCEPTED', seq: 0, body: answer.body };
          }
          if (answer.status >= 400 && answer.status < 500 && answer.status !== 408) {
            return {
              state: 'REJECTED',
              seq: 0,
              outcome: {
                seq: 0,
                deliveryId: action.deliveryId,
                stage,
                kind: action.kind,
                result: 'REJECTED',
                status: answer.status,
                ...(answer.problemCode === undefined ? {} : { problemCode: answer.problemCode }),
                ...(answer.attemptsLeft === undefined ? {} : { attemptsLeft: answer.attemptsLeft }),
                at: Date.now(),
              },
            };
          }
          return { state: 'FAILED' };
        } catch {
          return { state: 'FAILED' };
        }
      }
      const result = await engine.queue.submit(action, {
        send: send(),
        ...(recipientToken === undefined ? {} : { recipientToken }),
      });
      if (result.state === 'QUEUED') {
        void requestBackgroundSync();
        kickRef.current();
      }
      // A refusal answered now is shown by the page that sent it; it is not a late answer to show again.
      if (result.state === 'REJECTED') {
        answeredHere.current.add(result.seq);
        setOutcomes((current) => current.filter((o) => o.seq !== result.seq));
        await engine.queue.dismissOutcome(result.seq).catch(() => undefined);
      }
      await refresh();
      return result;
    },
    [engine, unavailable, send, recipientToken, refresh],
  );

  const addPhoto = useCallback(
    async (photo: CapturedPhoto, stage: EvidenceStage): Promise<string | null> => {
      if (engine === null || deliveryId === undefined) return null;
      const id = await engine.photos.add(photo, { deliveryId, stage });
      known.current.add(id);
      void requestBackgroundSync();
      await refresh();
      kickRef.current();
      return id;
    },
    [engine, deliveryId, refresh],
  );

  const retryPhoto = useCallback(
    async (id: string) => {
      if (engine === null) return;
      await engine.photos.retry(id);
      known.current.add(id);
      await refresh();
      kickRef.current();
    },
    [engine, refresh],
  );

  const discardPhoto = useCallback(
    async (id: string) => {
      if (engine === null) return;
      await engine.photos.discard(id);
      known.current.delete(id);
      await refresh();
    },
    [engine, refresh],
  );

  const dismissOutcome = useCallback((seq: number) => {
    setOutcomes((current) => current.filter((o) => o.seq !== seq));
  }, []);

  return {
    ready: engine !== null || unavailable,
    unavailable,
    pending,
    outcomes,
    photos,
    uploaded,
    settled,
    submit,
    addPhoto,
    retryPhoto,
    discardPhoto,
    dismissOutcome,
  };
}

/**
 * A saved action was answered in the background (sent when the network came back): read the delivery again, so the
 * page shows the server's state ("Picked up ✓" only once the server has the verification, custody spec §12.1).
 */
export function useReadAgainWhenSettled(settled: number, reload: () => void): void {
  const seen = useRef(settled);
  useEffect(() => {
    if (settled === seen.current) return;
    seen.current = settled;
    reload();
  }, [settled, reload]);
}

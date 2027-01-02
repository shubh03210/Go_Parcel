'use client';
// `GET /deliveries/{id}` (marketplace, P6-09a) for the signed-in handover pages: the party view with the live camera
// and queue settings (`clientConfig`), and the page's offline queue built on the session client.
import { api } from '../auth/client';
import { useApi } from '../data/use-api';
import { useState } from 'react';
import { type OfflineQueue, type QueueSettings, useOfflineQueue } from './offline-queue';
import type { DeliveryView } from './shared';

export function useDelivery(id: string) {
  return useApi(() => api.GET('/api/v1/deliveries/{id}', { params: { path: { id } } }), [id]);
}

/**
 * The offline queue of a party page. The outbox opens once the delivery's live photo settings are known (the first
 * read), or with the package defaults if that read failed (offline at page open: saved actions still flush). A later
 * read of the delivery (after an action) keeps the settings, so the outbox is not reopened.
 */
export function usePartyQueue(
  id: string,
  view: DeliveryView | undefined,
  failed = false,
): OfflineQueue {
  const [settings, setSettings] = useState<QueueSettings | null>(null);
  const next: QueueSettings | null =
    view !== undefined
      ? {
          photoMaxKb: view.clientConfig.photoMaxKb,
          uploadRetryMinutes: view.clientConfig.uploadRetryMinutes,
        }
      : failed && settings === null
        ? {}
        : settings;
  if (
    next !== settings &&
    (next === null ||
      settings === null ||
      next.photoMaxKb !== settings.photoMaxKb ||
      next.uploadRetryMinutes !== settings.uploadRetryMinutes)
  ) {
    setSettings(next);
  }
  return useOfflineQueue(api, id, settings);
}

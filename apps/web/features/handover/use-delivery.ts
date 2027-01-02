'use client';
// `GET /deliveries/{id}` (marketplace, P6-09a) for the signed-in handover pages: the party view with the live camera
// and queue settings (`clientConfig`), and the page's offline queue built on the session client.
import { api } from '../auth/client';
import { useApi } from '../data/use-api';
import { type OfflineQueue, useOfflineQueue } from './offline-queue';
import type { DeliveryView } from './shared';

export function useDelivery(id: string) {
  return useApi(() => api.GET('/api/v1/deliveries/{id}', { params: { path: { id } } }), [id]);
}

/** The offline queue of a party page, with the delivery's live photo settings once read. */
export function usePartyQueue(id: string, view: DeliveryView | undefined): OfflineQueue {
  return useOfflineQueue(api, id, {
    photoMaxKb: view?.clientConfig.photoMaxKb,
    uploadRetryMinutes: view?.clientConfig.uploadRetryMinutes,
  });
}

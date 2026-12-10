'use client';
// Registers the static-asset-only service worker (TD-11) in production builds. A plain registration keeps
// the JavaScript budget (TD-13) free of Serwist's window helper, which the app does not need.
import { useEffect } from 'react';

export function RegisterServiceWorker({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    if (!enabled || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/serwist/sw.js', { scope: '/' }).catch(() => {
      // Offline support is an enhancement; the app works without it.
    });
  }, [enabled]);
  return null;
}

'use client';
// "You're offline" (App Flow §2.2), announced politely when the connection drops.
import { WifiOff } from 'lucide-react';
import { useSyncExternalStore } from 'react';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

export function OfflineBanner({ label }: { label: string }) {
  const online = useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
  return (
    <div aria-live="polite">
      {!online && (
        <p
          data-testid="offline-banner"
          className="flex items-center gap-2 bg-warning-light px-4 py-2 text-small font-bold text-warning-text sm:px-6"
        >
          <WifiOff aria-hidden="true" className="size-4 shrink-0" />
          {label}
        </p>
      )}
    </div>
  );
}

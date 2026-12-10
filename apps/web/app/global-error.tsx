'use client';
// Last resort when the root layout itself fails: no providers are available, so the English text is read
// from the message file directly.
import en from '../messages/en.json';
import { ErrorView, errorCode } from '../features/shell/error-view';
import './globals.css';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-bg">
        <ErrorView
          text={{
            title: en.errors.genericTitle,
            body: en.errors.genericBody.replace('{code}', errorCode(error)),
            tryAgain: en.errors.tryAgain,
          }}
          onRetry={reset}
        />
      </body>
    </html>
  );
}

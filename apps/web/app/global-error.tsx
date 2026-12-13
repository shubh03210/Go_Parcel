'use client';
// Last resort when the root layout itself fails: no providers are available, so the English text is written
// here. It is a copy of `errors.genericTitle`, `errors.genericBody` and `errors.tryAgain` in messages/en.json:
// importing that file would put every message into the JavaScript of every page (TD-13 budget).
import type en from '../messages/en.json';
import { ErrorView, errorCode } from '../features/shell/error-view';
import './globals.css';

type ErrorCopy = Pick<(typeof en)['errors'], 'genericTitle' | 'genericBody' | 'tryAgain'>;

const COPY: ErrorCopy = {
  genericTitle: 'Something went wrong',
  genericBody: 'Something went wrong (code {code}). Try again.',
  tryAgain: 'Try again',
};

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
            title: COPY.genericTitle,
            body: COPY.genericBody.replace('{code}', errorCode(error)),
            tryAgain: COPY.tryAgain,
          }}
          onRetry={reset}
        />
      </body>
    </html>
  );
}

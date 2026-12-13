'use client';
// "Something went wrong (code XXX). Try again." (App Flow §9, any 5xx or network error). The code is the
// server's error digest when there is one, so support can find it in the logs; never the error message.

export interface ErrorViewText {
  title: string;
  body: string;
  tryAgain: string;
}

export function ErrorView({
  text,
  onRetry,
  inline = false,
}: {
  text: ErrorViewText;
  onRetry: () => void;
  /** Inside a page's own <main> (a failed load), rather than a whole error page. */
  inline?: boolean;
}) {
  const Root = inline ? 'div' : 'main';
  return (
    <Root
      {...(inline ? {} : { id: 'content' })}
      className="mx-auto flex min-h-[70dvh] max-w-task flex-col items-center justify-center gap-4 px-4 text-center"
    >
      <h1 className="text-h1">{text.title}</h1>
      <p role="alert" className="text-body text-muted">
        {text.body}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="press inline-flex min-h-12 items-center justify-center gap-2 rounded-control bg-primary px-6 text-h3 text-white shadow-primary"
      >
        <RetryIcon />
        {text.tryAgain}
      </button>
    </Root>
  );
}

/** lucide `RefreshCw`, inlined: the error boundary is on every page, so it must not pull in the icon library. */
function RetryIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

export function errorCode(error: Error & { digest?: string }): string {
  return error.digest?.slice(0, 10) ?? 'WEB';
}

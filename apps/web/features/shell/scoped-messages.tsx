// Gives client components only the message groups a part of the app needs (TRD §4.2). Every message sent to
// the browser is part of the page's inline payload, which counts toward the JavaScript budget (TD-13).
import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import type { ReactNode } from 'react';

/** Groups every client part uses (the root layout sends the same ones). */
export const BASE_GROUPS = ['nav', 'shell', 'errors', 'common'] as const;

/** Groups of the signed-in user app (app/(user)/layout.tsx); sections add their own on top (P3-09). */
export const USER_GROUPS = [
  'loading',
  'apiErrors',
  'auth',
  'account',
  'home',
  'more',
  'settings',
  'kyc',
] as const;

type Messages = { [key: string]: unknown };

/**
 * Copies `messages[path]` into `into` at the same path. A dotted key (`market.bookingStatus`) sends only that part of
 * a group, for a screen that needs a few of another section's strings (P4-09).
 */
function pick(messages: Messages, into: Messages, path: readonly string[]): void {
  const [head, ...rest] = path;
  if (head === undefined) return;
  const value = messages[head];
  if (rest.length === 0 || typeof value !== 'object' || value === null) {
    into[head] = value;
    return;
  }
  const existing = into[head];
  const next = (typeof existing === 'object' && existing !== null ? existing : {}) as Messages;
  into[head] = next;
  pick(value as Messages, next, rest);
}

export async function ScopedMessages({
  groups,
  children,
}: {
  groups: readonly string[];
  children: ReactNode;
}) {
  const messages = await getMessages();
  const scoped: Messages = {};
  for (const key of [...BASE_GROUPS, ...groups]) pick(messages as Messages, scoped, key.split('.'));
  return <NextIntlClientProvider messages={scoped}>{children}</NextIntlClientProvider>;
}

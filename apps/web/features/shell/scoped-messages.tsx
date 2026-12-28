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

export async function ScopedMessages({
  groups,
  children,
}: {
  groups: readonly string[];
  children: ReactNode;
}) {
  const messages = await getMessages();
  const scoped = Object.fromEntries([...BASE_GROUPS, ...groups].map((key) => [key, messages[key]]));
  return <NextIntlClientProvider messages={scoped}>{children}</NextIntlClientProvider>;
}

// Staff console root (P1-22; App Flow §11, Design Brief §11.17): served only on the admin host, with a
// stricter CSP (proxy.ts). The sign-in page (`/login`, ADMIN-001) and the console pages (`(console)`, behind
// the staff session) share it.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ScopedMessages } from '../../../features/shell/scoped-messages';

/** Message groups the console's client components read. */
const ADMIN_GROUPS = ['admin', 'staffLogin', 'apiErrors', 'review'] as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin');
  return { title: { default: t('title'), template: `%s · ${t('title')}` } };
}

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('shell');
  return (
    <ScopedMessages groups={ADMIN_GROUPS}>
      <a
        href="#content"
        className="sr-only z-50 rounded-control bg-primary px-4 py-2 text-white focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('skipToContent')}
      </a>
      {children}
    </ScopedMessages>
  );
}

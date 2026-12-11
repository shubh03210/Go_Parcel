// Staff console shell (P1-22; App Flow §11, Design Brief §11.17): desktop-first, sidebar from 1024 px,
// SIMULATION banner in alpha. Served only on the admin host, with a stricter CSP (proxy.ts). Staff sign-in
// (OTP + TOTP, ADMIN-001) arrives in P2; until then every page is an empty shell with no data.
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ConsoleMenu, ConsoleSidebar } from '../../../features/admin/console-sidebar';
import { Banners } from '../../../features/shell/banners';
import { Logo } from '../../../features/shell/logo';

/** Message groups the console's client components read. */
const ADMIN_MESSAGES = ['nav', 'shell', 'errors', 'common', 'admin'] as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin');
  return { title: { default: t('title'), template: `%s · ${t('title')}` } };
}

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations();
  const messages = await getMessages();
  const clientMessages = Object.fromEntries(ADMIN_MESSAGES.map((key) => [key, messages[key]]));
  return (
    <NextIntlClientProvider messages={clientMessages}>
      <a
        href="#content"
        className="sr-only z-50 rounded-control bg-primary px-4 py-2 text-white focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('shell.skipToContent')}
      </a>
      <div className="flex min-h-dvh">
        <ConsoleSidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-header items-center gap-3 border-b border-border bg-surface px-4 sm:px-6">
            <Logo size={24} />
            <span className="text-small font-semibold text-muted">{t('admin.badge')}</span>
          </header>
          <Banners />
          <ConsoleMenu />
          <main id="content" className="w-full max-w-[80rem] flex-1 px-4 py-6 sm:px-6 lg:px-8">
            {children}
          </main>
        </div>
      </div>
    </NextIntlClientProvider>
  );
}

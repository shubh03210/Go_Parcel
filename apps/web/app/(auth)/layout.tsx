// Entry pages (Design Brief W1; App Flow §3.1, §3.2): login, code, selfie step, recovery. No navigation and no
// session: a narrow centred column under the logo. Kept light (JavaScript budget, TD-13): only the message
// groups these forms use reach the browser.
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Banners } from '../../features/shell/banners';
import { Logo } from '../../features/shell/logo';
import { ScopedMessages } from '../../features/shell/scoped-messages';

export default async function EntryLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('shell');
  return (
    <ScopedMessages groups={['apiErrors', 'auth']}>
      <Banners />
      <header className="mx-auto flex max-w-task justify-center px-4 pt-8">
        <Link href="/" aria-label={t('goHome')} className="rounded-control">
          <Logo size={32} />
        </Link>
      </header>
      <main
        id="content"
        className="mx-auto flex max-w-task animate-fade-in flex-col gap-6 px-4 py-8"
      >
        {children}
      </main>
    </ScopedMessages>
  );
}

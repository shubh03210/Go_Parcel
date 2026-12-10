// User app shell (App Flow §2.1, Design Brief §6): sticky header, banner stack, sidebar from 768 px,
// bottom tabs below it.
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Banners } from '../../features/shell/banners';
import { Header } from '../../features/shell/header';
import { BottomNav, Sidebar } from '../../features/shell/main-nav';

export default async function UserLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('shell');
  return (
    <>
      <a
        href="#content"
        className="sr-only z-50 rounded-control bg-primary px-4 py-2 text-white focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('skipToContent')}
      </a>
      <Header />
      <Banners />
      <div className="mx-auto flex max-w-page gap-6 px-4 pt-6 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:px-6 md:pb-10">
        <Sidebar />
        <main id="content" className="min-w-0 flex-1">
          {children}
        </main>
      </div>
      <BottomNav />
    </>
  );
}

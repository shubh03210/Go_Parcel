// User app shell (App Flow §2.1, Design Brief §6): sticky header, banner stack, sidebar from 768 px,
// bottom tabs below it. Every page here needs a session: `UserSession` gets it from the refresh cookie and
// GET /me, and `SessionGate` applies the App Flow §3.3 gates before the page shows (P2-10).
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { AccountBanners } from '../../features/account/account-banners';
import { SessionGate } from '../../features/account/session-gate';
import { UserSession } from '../../features/account/session';
import { Banners } from '../../features/shell/banners';
import { Header } from '../../features/shell/header';
import { legalVersions } from '../../features/shell/legal';
import { BottomNav, Sidebar } from '../../features/shell/main-nav';
import { ScopedMessages } from '../../features/shell/scoped-messages';

const USER_GROUPS = [
  'loading',
  'apiErrors',
  'auth',
  'account',
  'home',
  'more',
  'settings',
  'kyc',
] as const;

export default async function UserLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('shell');
  return (
    <ScopedMessages groups={USER_GROUPS}>
      <UserSession legal={legalVersions()}>
        <a
          href="#content"
          className="sr-only z-50 rounded-control bg-primary px-4 py-2 text-white focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
        >
          {t('skipToContent')}
        </a>
        <Header />
        <Banners account={<AccountBanners />} />
        <div className="mx-auto flex max-w-page gap-6 px-4 pt-6 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:px-6 md:pb-10">
          <Sidebar />
          <main id="content" className="min-w-0 flex-1">
            <SessionGate>{children}</SessionGate>
          </main>
        </div>
        <BottomNav />
      </UserSession>
    </ScopedMessages>
  );
}

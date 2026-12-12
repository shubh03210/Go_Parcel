// Staff console shell (P1-22; Design Brief §11.17): desktop-first, sidebar from 1024 px, SIMULATION banner in
// alpha. Every console page needs a staff session (ADMIN-001): `StaffGate` gets one from the staff refresh
// cookie and ⇢ GET /admin/me, or sends the visitor to /login (P2-10).
import type { ReactNode } from 'react';
import { ConsoleMenu, ConsoleSidebar } from '../../../../features/admin/console-sidebar';
import { StaffAccount, StaffGate } from '../../../../features/admin/staff-gate';
import { Banners } from '../../../../features/shell/banners';
import { Logo } from '../../../../features/shell/logo';
import { getTranslations } from 'next-intl/server';

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('admin');
  return (
    <StaffGate>
      <div className="flex min-h-dvh">
        <ConsoleSidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-header items-center gap-3 border-b border-border bg-surface px-4 sm:px-6">
            <Logo size={24} />
            <span className="text-small font-semibold text-muted">{t('badge')}</span>
            <StaffAccount />
          </header>
          <Banners />
          <ConsoleMenu />
          <main id="content" className="w-full max-w-[80rem] flex-1 px-4 py-6 sm:px-6 lg:px-8">
            {children}
          </main>
        </div>
      </div>
    </StaffGate>
  );
}

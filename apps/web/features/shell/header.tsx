// Sticky header (Design Brief §6, App Flow §2.1): logo left; bell → /notifications and avatar → /more right.
import { Bell, CircleUserRound } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Logo } from './logo';

export async function Header() {
  const t = await getTranslations('shell');
  const iconLink =
    'press inline-flex size-11 items-center justify-center rounded-control text-dark hover:bg-primary-light';
  return (
    <header className="sticky top-0 z-30 h-header border-b border-border bg-surface/90 backdrop-blur">
      <div className="mx-auto flex h-full max-w-page items-center justify-between px-4 sm:px-6">
        <Link href="/home" aria-label={t('goHome')} className="rounded-control">
          <Logo />
        </Link>
        <nav aria-label={t('account')} className="flex items-center gap-2">
          <Link href="/notifications" aria-label={t('notifications')} className={iconLink}>
            <Bell aria-hidden="true" className="size-5" strokeWidth={2.2} />
          </Link>
          <Link href="/more" aria-label={t('account')} className={iconLink}>
            <CircleUserRound aria-hidden="true" className="size-5" strokeWidth={2.2} />
          </Link>
        </nav>
      </div>
    </header>
  );
}

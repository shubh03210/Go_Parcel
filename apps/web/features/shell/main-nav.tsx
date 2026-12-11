'use client';
// Bottom tabs on mobile, left sidebar from 768 px (Design Brief §6). Icon 20 px + label 11 px; active =
// primary, and aria-current for screen readers.
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { NAV_ITEMS, isActive } from './nav-items';

export function BottomNav() {
  const t = useTranslations();
  const pathname = usePathname();
  return (
    <nav
      aria-label={t('shell.mainNav')}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="mx-auto grid max-w-page grid-cols-5">
        {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
          const active = isActive(pathname, href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? 'page' : undefined}
                className={`press flex min-h-14 flex-col items-center justify-center gap-1 text-overline normal-case tracking-normal ${
                  active ? 'text-primary' : 'text-muted'
                }`}
              >
                <Icon aria-hidden="true" className="size-5" strokeWidth={2.2} />
                {t(`nav.${label}`)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function Sidebar() {
  const t = useTranslations();
  const pathname = usePathname();
  return (
    <nav aria-label={t('shell.mainNav')} className="hidden w-sidebar shrink-0 md:block">
      <ul className="sticky top-[calc(var(--spacing-header)+1.5rem)] flex flex-col gap-1">
        {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
          const active = isActive(pathname, href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? 'page' : undefined}
                className={`press flex min-h-11 items-center gap-3 rounded-control px-3 text-body font-semibold ${
                  active
                    ? 'bg-primary-light text-primary'
                    : 'text-muted hover:bg-primary-light/50 hover:text-dark'
                }`}
              >
                <Icon aria-hidden="true" className="size-5" strokeWidth={2.2} />
                {t(`nav.${label}`)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

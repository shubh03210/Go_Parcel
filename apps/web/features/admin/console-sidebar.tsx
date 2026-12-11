'use client';
// Staff console sidebar (Design Brief §11.17): grouped menu, active item marked with aria-current. From
// 1024 px it is a fixed column; below that it folds into a "Menu" disclosure above the page.
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { CONSOLE_GROUPS, consoleHref, isConsoleActive, navKey } from './console-nav';

function Groups() {
  const t = useTranslations('admin');
  const pathname = usePathname();
  return (
    <div className="flex flex-col gap-5">
      {CONSOLE_GROUPS.map((group) => (
        <div key={group.key} className="flex flex-col gap-1">
          {group.key !== 'overview' && (
            <p className="px-3 text-overline text-muted">{t(`groups.${group.key}`)}</p>
          )}
          <ul className="flex flex-col gap-0.5">
            {group.items.map(({ slug, icon: Icon }) => {
              const active = isConsoleActive(pathname, slug);
              return (
                <li key={slug}>
                  <Link
                    href={consoleHref(slug)}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-10 items-center gap-3 rounded-control px-3 text-body font-semibold ${
                      active
                        ? 'bg-primary-light text-primary'
                        : 'text-muted hover:bg-primary-light/50 hover:text-dark'
                    }`}
                  >
                    <Icon aria-hidden="true" className="size-4.5 shrink-0" strokeWidth={2.2} />
                    {t(`nav.${navKey(slug)}`)}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function ConsoleSidebar() {
  const t = useTranslations('admin');
  return (
    <nav
      aria-label={t('menu')}
      className="sticky top-0 hidden h-dvh w-sidebar shrink-0 overflow-y-auto border-r border-border bg-surface px-3 py-5 lg:block"
    >
      <Groups />
    </nav>
  );
}

export function ConsoleMenu() {
  const t = useTranslations('admin');
  return (
    <details className="group border-b border-border bg-surface lg:hidden">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 text-body font-semibold">
        {t('menu')}
      </summary>
      <nav aria-label={t('menu')} className="px-3 pb-4">
        <Groups />
      </nav>
    </details>
  );
}

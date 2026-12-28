// The settings pages (App Flow §2.4 `/settings*`): a back link to /more on each, and the list of the other
// settings under the profile, including `/settings/travel` (Travel Partner, P3-05).
import { BackLink } from '@goparcel/ui';
import { Bell, Car, ChevronRight, LogOut, type LucideIcon, Shield, Smartphone } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import type { ReactNode } from 'react';

const PAGES: readonly { href: string; key: string; icon: LucideIcon }[] = [
  { href: '/settings/notifications', key: 'notifications', icon: Bell },
  { href: '/settings/travel', key: 'travel', icon: Car },
  { href: '/settings/phone', key: 'phone', icon: Smartphone },
  { href: '/settings/sessions', key: 'sessions', icon: LogOut },
  { href: '/settings/privacy', key: 'privacy', icon: Shield },
];

export async function SettingsPage({
  title,
  intro,
  back = '/settings',
  children,
}: {
  title: string;
  intro?: string;
  back?: string;
  children: ReactNode;
}) {
  const t = await getTranslations('settings');
  return (
    <div className="flex max-w-task animate-fade-in flex-col gap-5">
      <BackLink href={back} as={Link}>
        {back === '/more' ? t('backToMore') : t('backToSettings')}
      </BackLink>
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">{title}</h1>
        {intro !== undefined && <p className="text-body text-muted">{intro}</p>}
      </div>
      {children}
    </div>
  );
}

export async function SettingsLinks() {
  const t = await getTranslations('settings');
  return (
    <nav aria-label={t('more')}>
      <ul className="flex flex-col overflow-hidden rounded-card border border-border bg-surface shadow-sm">
        {PAGES.map(({ href, key, icon: Icon }) => (
          <li key={key} className="border-b border-border last:border-b-0">
            <Link
              href={href}
              className="flex min-h-14 items-center gap-3 px-4 text-body font-semibold hover:bg-bg"
            >
              <Icon aria-hidden="true" className="size-5 text-primary" strokeWidth={2.2} />
              <span className="flex-1">{t(`pages.${key}`)}</span>
              <ChevronRight aria-hidden="true" className="size-4 text-muted" />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

'use client';
// /more (App Flow §2.1, §8; Design Brief W14): profile row, Money, Claims, Help, Profile & settings, Language,
// Log out (⇢ POST /auth/logout → `/`). Money, Claims and Help open their placeholder screens until P5–P8.
// The language switch stores the choice in the locale cookie and ⇢ PATCH /me/preferences (USER-002).
import { Button, StatusBadge } from '@goparcel/ui';
import {
  BadgeCheck,
  ChevronRight,
  CircleUserRound,
  Languages,
  LifeBuoy,
  type LucideIcon,
  Scale,
  Wallet,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call } from '../auth/call';
import { api } from '../auth/client';
import { useProblemText } from '../auth/problem-text';
import { setLocaleCookie } from './locale';
import { useSession } from './session';

const ROWS: readonly { href: string; key: string; icon: LucideIcon }[] = [
  { href: '/money', key: 'money', icon: Wallet },
  { href: '/disputes', key: 'claims', icon: Scale },
  { href: '/help', key: 'help', icon: LifeBuoy },
  { href: '/settings', key: 'settings', icon: CircleUserRound },
];

export function MoreMenu() {
  const t = useTranslations('more');
  const tc = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const problemText = useProblemText();
  const { me, setMe, logout } = useSession();
  const [busy, setBusy] = useState<'language' | 'logout' | undefined>();
  const [error, setError] = useState<string | undefined>();

  const name =
    me.profile.displayFirstName === null
      ? t('noName')
      : [me.profile.displayFirstName, me.profile.lastNameInitial].filter(Boolean).join(' ');

  const setLanguage = async (language: 'en' | 'hi'): Promise<void> => {
    if (language === locale) return;
    setBusy('language');
    setError(undefined);
    const result = await call(api.PATCH('/api/v1/me/preferences', { body: { language } }));
    setBusy(undefined);
    if (!result.ok) {
      setError(problemText(result));
      return;
    }
    setMe({ ...me, preferences: result.data });
    setLocaleCookie(language);
    router.refresh();
  };

  return (
    <div className="flex animate-fade-in flex-col gap-6">
      <h1 className="sr-only">{t('title')}</h1>
      <div className="flex items-center gap-3 rounded-card border border-border bg-surface p-4 shadow-sm">
        <span
          aria-hidden="true"
          className="flex size-12 items-center justify-center rounded-full bg-primary-light text-h3 font-bold text-primary"
        >
          {(me.profile.displayFirstName ?? '?').slice(0, 1).toUpperCase()}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-h3">{name}</span>
          <span className="text-small text-muted">
            {t('phone', { last4: me.phoneLast4 ?? '' })}
          </span>
        </div>
        {me.kyc.status === 'VERIFIED' && (
          <StatusBadge tone="success" icon={<BadgeCheck aria-hidden="true" className="size-3.5" />}>
            {t('verified')}
          </StatusBadge>
        )}
      </div>

      <nav aria-label={t('title')}>
        <ul className="flex flex-col overflow-hidden rounded-card border border-border bg-surface shadow-sm">
          {ROWS.map(({ href, key, icon: Icon }) => (
            <li key={key} className="border-b border-border last:border-b-0">
              <Link
                href={href}
                className="flex min-h-14 items-center gap-3 px-4 text-body font-semibold hover:bg-bg"
              >
                <Icon aria-hidden="true" className="size-5 text-primary" strokeWidth={2.2} />
                <span className="flex-1">{t(`rows.${key}`)}</span>
                <ChevronRight aria-hidden="true" className="size-4 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <fieldset className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4 shadow-sm">
        <legend className="flex items-center gap-2 px-1 text-body font-semibold">
          <Languages aria-hidden="true" className="size-5 text-primary" />
          {t('language')}
        </legend>
        <div className="grid grid-cols-2 gap-2">
          {(['en', 'hi'] as const).map((value) => (
            <Button
              key={value}
              variant={locale === value ? 'primary' : 'outline'}
              aria-pressed={locale === value}
              disabled={busy !== undefined}
              lang={value}
              onClick={() => void setLanguage(value)}
            >
              {value === 'en' ? 'English' : 'हिन्दी'}
            </Button>
          ))}
        </div>
      </fieldset>

      <p role="alert" className="text-small text-danger empty:hidden">
        {error}
      </p>

      <Button
        variant="outline"
        size="lg"
        fullWidth
        loading={busy === 'logout'}
        loadingText={tc('pleaseWait')}
        onClick={() => {
          setBusy('logout');
          void logout(false, '/').then((ok) => {
            if (!ok) {
              setBusy(undefined);
              setError(
                problemText({ ok: false, problem: undefined, status: 0, retryAfter: undefined }),
              );
            }
          });
        }}
      >
        {t('logOut')}
      </Button>
    </div>
  );
}

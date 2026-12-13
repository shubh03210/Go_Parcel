'use client';
// Account banners of App Flow §2.2, after SIMULATION and offline, highest priority first: suspended; one
// restriction banner chosen by reason order (DUES → "Pay dues", RELIABILITY and others → "See why"); identity
// re-verification; scheduled deletion. The dues amount, cash-pause, sender-dues, payout-account and
// service-paused banners arrive with money (P5) and switches; their data is not in GET /me.
import { Banner, buttonClasses } from '@goparcel/ui';
import { BadgeAlert, CalendarClock, ShieldAlert, Wallet } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { withReturnTo } from '../auth/navigation';
import { orderedReasons, reasonKey } from './restrictions';
import { useOptionalSession } from './session';

function Action({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} className={buttonClasses({ variant: 'outline', size: 'sm' })}>
      {children}
    </Link>
  );
}

export function AccountBanners() {
  const t = useTranslations('account');
  const format = useFormatter();
  const path = usePathname();
  const session = useOptionalSession();
  if (session === null) return null;
  const { me } = session;
  const banners: { key: string; node: ReactNode }[] = [];

  if (me.status === 'SUSPENDED') {
    banners.push({
      key: 'suspended',
      node: (
        <Banner
          tone="error"
          icon={<ShieldAlert />}
          action={<Action href="/account/status">{t('viewStatus')}</Action>}
        >
          {t('suspendedBanner')}
        </Banner>
      ),
    });
  }

  const first = orderedReasons(me.restrictionReasons)[0];
  if (me.status === 'RESTRICTED' && first !== undefined) {
    const key = reasonKey(first);
    banners.push({
      key: 'restricted',
      node: (
        <Banner
          tone={key === 'reliability' ? 'warning' : 'error'}
          icon={key === 'dues' ? <Wallet /> : <ShieldAlert />}
          action={
            key === 'dues' ? (
              <Action href="/money/dues">{t('payDues')}</Action>
            ) : (
              <Action href="/account/status">{t('seeWhy')}</Action>
            )
          }
        >
          <span data-testid="restriction-banner">{t(`restriction.${key}`)}</span>
        </Banner>
      ),
    });
  }

  if (me.kyc.status === 'REVERIFY_REQUIRED' && me.status !== 'SUSPENDED') {
    banners.push({
      key: 'reverify',
      node: (
        <Banner
          tone="warning"
          icon={<BadgeAlert />}
          action={<Action href={withReturnTo('/kyc', path)}>{t('verify')}</Action>}
        >
          {t('reverifyBanner')}
        </Banner>
      ),
    });
  }

  if (me.status === 'PENDING_DELETION' && me.deletionDueAt !== null) {
    banners.push({
      key: 'deletion',
      node: (
        <Banner
          tone="warning"
          icon={<CalendarClock />}
          action={<Action href="/settings/privacy">{t('cancelDeletion')}</Action>}
        >
          {t('deletionBanner', {
            date: format.dateTime(new Date(me.deletionDueAt), { dateStyle: 'medium' }),
          })}
        </Banner>
      ),
    });
  }

  if (banners.length === 0) return null;
  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-2 px-4 pt-3 sm:px-6">
      {banners.map((b) => (
        <div key={b.key}>{b.node}</div>
      ))}
    </div>
  );
}

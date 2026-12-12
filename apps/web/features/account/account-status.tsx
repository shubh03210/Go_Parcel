'use client';
// /account/status (App Flow §8, §3.3; AUTH-005; Design Brief W13): the account's status, every open
// restriction reason in banner order (DUES first, then RELIABILITY, then the others; Plan P2-10), what still
// works, and the actions: **Pay dues** (reason DUES) → /money/dues, **Help** → /help. **Appeal** (⇢ POST
// /me/appeals) arrives with disputes and appeals (P8). A suspended account can still log out here.
import { Button, Card, buttonClasses } from '@goparcel/ui';
import { CircleCheck, ShieldAlert, Wallet } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { orderedReasons, reasonKey } from './restrictions';
import { useSession } from './session';

export function AccountStatus() {
  const t = useTranslations('account');
  const { me, logout } = useSession();
  const reasons = me.status === 'RESTRICTED' ? orderedReasons(me.restrictionReasons) : [];
  const suspended = me.status === 'SUSPENDED';
  const fine = !suspended && reasons.length === 0;
  const tone = fine ? 'bg-success-light text-success-text' : 'bg-danger-light text-danger-text';
  const Icon = fine ? CircleCheck : reasons[0] === 'DUES' ? Wallet : ShieldAlert;

  return (
    <div className="mx-auto flex max-w-task animate-fade-in flex-col items-center gap-5 text-center">
      <span
        aria-hidden="true"
        className={`flex size-14 items-center justify-center rounded-control ${tone}`}
      >
        <Icon className="size-7" />
      </span>
      <h1 className="text-h1">
        {suspended
          ? t('suspendedTitle')
          : fine
            ? t('activeTitle')
            : t(`restriction.${reasonKey(reasons[0] ?? 'STAFF')}`)}
      </h1>
      {reasons.length > 0 && (
        <Card className="w-full text-left">
          <h2 className="mb-2 text-h3">{t('openReasons')}</h2>
          <ol className="flex flex-col gap-2" data-testid="restriction-reasons">
            {reasons.map((reason) => (
              <li key={reason} className="flex items-start gap-2 text-body" data-reason={reason}>
                <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-danger" />
                {t(`restriction.${reasonKey(reason)}`)}
              </li>
            ))}
          </ol>
        </Card>
      )}
      <p className="text-body text-muted">
        {suspended ? t('suspendedWorks') : fine ? t('activeBody') : t('restrictedWorks')}
      </p>
      <div className="flex w-full flex-col gap-2">
        {reasons.includes('DUES') && (
          <Link href="/money/dues" className={buttonClasses({ size: 'lg', fullWidth: true })}>
            {t('payDues')}
          </Link>
        )}
        {fine ? (
          <Link href="/home" className={buttonClasses({ size: 'lg', fullWidth: true })}>
            {t('goHome')}
          </Link>
        ) : (
          <Link
            href="/help"
            className={buttonClasses({ variant: 'outline', size: 'lg', fullWidth: true })}
          >
            {t('help')}
          </Link>
        )}
        {suspended && (
          <Button variant="ghost" size="lg" fullWidth onClick={() => void logout(false, '/')}>
            {t('logOut')}
          </Button>
        )}
      </div>
    </div>
  );
}

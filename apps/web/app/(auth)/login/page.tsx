// /login (App Flow §3.1, Design Brief W1): the promise, the number, Send code. During a messaging incident a
// status message says codes may be late (R-08); after a phone change, a note to sign in with the new number.
import { Banner } from '@goparcel/ui';
import { CircleCheck, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoginForm } from '../../../features/auth/login-form';
import { messagingIncidentOpen } from '../../../features/auth/messaging-status';
import { safeReturnTo } from '../../../features/auth/navigation';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: t('loginTitle') };
}

interface Props {
  searchParams: Promise<{ returnTo?: string | string[]; changed?: string | string[] }>;
}

export default async function LoginPage({ searchParams }: Props) {
  const t = await getTranslations();
  const params = await searchParams;
  const returnTo = safeReturnTo(typeof params.returnTo === 'string' ? params.returnTo : undefined);
  const incident = await messagingIncidentOpen();
  return (
    <>
      <h1 className="text-center text-display">{t('brand.promise')}</h1>
      {params.changed === '1' && (
        <Banner tone="success" icon={<CircleCheck />}>
          {t('auth.numberChanged')}
        </Banner>
      )}
      {incident && (
        <div data-testid="messaging-incident">
          <Banner tone="warning" icon={<TriangleAlert />}>
            {t('auth.messagingIncident')}
          </Banner>
        </div>
      )}
      <LoginForm returnTo={returnTo} />
      <p className="flex items-center gap-3 rounded-card bg-primary-light px-4 py-3 text-small font-semibold text-info-text">
        <ShieldCheck aria-hidden="true" className="size-5 shrink-0" />
        {t('auth.trustStrip')}
      </p>
    </>
  );
}

// /kyc/status (App Flow §2.4, §10 "KYC result"; Design Brief W13): the verification status and what next.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { safeReturnTo } from '../../../../features/auth/navigation';
import { KycStatusView } from '../../../../features/kyc/kyc';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('kyc');
  return { title: t('statusTitle') };
}

interface Props {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}

export default async function KycStatusPage({ searchParams }: Props) {
  const t = await getTranslations('kyc');
  const { returnTo } = await searchParams;
  return (
    <div className="mx-auto flex max-w-task animate-fade-in flex-col gap-5">
      <h1 className="text-center text-h1">{t('statusTitle')}</h1>
      <KycStatusView returnTo={safeReturnTo(typeof returnTo === 'string' ? returnTo : undefined)} />
    </div>
  );
}

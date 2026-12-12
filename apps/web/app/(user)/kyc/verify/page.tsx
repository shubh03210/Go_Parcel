// /kyc/verify (App Flow §2.4; access spec §8.1 stub, OP-16): in Stage A the KYC provider is a stub and this is
// its panel, where a tester picks the outcome. Alpha only: a 404 in pilot (the real provider has its own page).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { safeReturnTo } from '../../../../features/auth/navigation';
import { KycStubPanel } from '../../../../features/kyc/kyc';
import { isSimulation } from '../../../../features/shell/stage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('kyc');
  return { title: t('verifyTitle') };
}

interface Props {
  searchParams: Promise<{ attemptId?: string | string[]; returnTo?: string | string[] }>;
}

export default async function KycVerifyPage({ searchParams }: Props) {
  if (!isSimulation()) notFound();
  const t = await getTranslations('kyc');
  const { attemptId, returnTo } = await searchParams;
  return (
    <div className="mx-auto flex max-w-task animate-fade-in flex-col gap-5">
      <h1 className="text-h1">{t('verifyTitle')}</h1>
      <KycStubPanel
        attemptId={typeof attemptId === 'string' ? attemptId : undefined}
        returnTo={safeReturnTo(typeof returnTo === 'string' ? returnTo : undefined)}
      />
    </div>
  );
}

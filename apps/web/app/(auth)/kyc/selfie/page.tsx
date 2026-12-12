// /kyc/selfie (App Flow §2.4; access spec §9 "Stub selfie", OP-16): in Stage A the selfie provider is a stub,
// and this is its panel. It serves the recycled-number, recovery and phone-change steps, which carry a step
// token instead of a session, so it lives with the entry pages. Alpha only: a 404 in pilot.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { SelfieStubPanel } from '../../../../features/auth/selfie';
import { isSimulation } from '../../../../features/shell/stage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: t('selfieTitle') };
}

interface Props {
  searchParams: Promise<{ attemptId?: string | string[] }>;
}

export default async function SelfiePage({ searchParams }: Props) {
  if (!isSimulation()) notFound();
  const t = await getTranslations('auth');
  const { attemptId } = await searchParams;
  return (
    <>
      <h1 className="text-h1">{t('selfieTitle')}</h1>
      <SelfieStubPanel attemptId={typeof attemptId === 'string' ? attemptId : undefined} />
    </>
  );
}

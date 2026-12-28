// /travel/onboarding (App Flow §6.1; Design Brief W5): the Travel Partner checklist.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TravelOnboarding } from '../../../../features/travel/onboarding';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('travel');
  return { title: t('onboarding.title') };
}

export default function TravelOnboardingPage() {
  return <TravelOnboarding />;
}

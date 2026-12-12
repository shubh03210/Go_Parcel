// /onboarding/profile (App Flow §3.1, §3.3 "Profile incomplete", USER-001): first-time profile.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ProfileSetup } from '../../../../features/account/profile-form';
import { safeReturnTo } from '../../../../features/auth/navigation';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: t('setupTitle') };
}

interface Props {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}

export default async function ProfileSetupPage({ searchParams }: Props) {
  const { returnTo } = await searchParams;
  const target = safeReturnTo(typeof returnTo === 'string' ? returnTo : undefined);
  return (
    <ProfileSetup returnTo={target?.startsWith('/onboarding') === true ? undefined : target} />
  );
}

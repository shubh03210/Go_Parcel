// /settings/phone (App Flow §3.2, AUTH-004): logged-in phone change — new number, code, selfie.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SettingsPage } from '../../../../features/account/settings-nav';
import { NumberChangeFlow } from '../../../../features/auth/number-change';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: t('pages.phone') };
}

export default async function PhoneSettingsPage() {
  const t = await getTranslations('settings');
  return (
    <SettingsPage title={t('pages.phone')} intro={t('phoneIntro')}>
      <NumberChangeFlow mode="change" />
    </SettingsPage>
  );
}

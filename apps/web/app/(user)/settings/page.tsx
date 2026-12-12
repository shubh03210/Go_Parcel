// /settings (App Flow §8, USER-001; Design Brief W4): profile — name, email, emergency contact — and the
// other settings pages.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ProfileSettings } from '../../../features/account/profile-form';
import { SettingsLinks, SettingsPage } from '../../../features/account/settings-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: t('profileTitle') };
}

export default async function ProfileSettingsPage() {
  const t = await getTranslations('settings');
  return (
    <SettingsPage title={t('profileTitle')} back="/more">
      <ProfileSettings />
      <h2 className="text-h2">{t('more')}</h2>
      <SettingsLinks />
    </SettingsPage>
  );
}

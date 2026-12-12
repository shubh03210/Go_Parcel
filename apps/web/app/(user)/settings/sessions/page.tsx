// /settings/sessions (App Flow §8, AUTH-003): log out, log out of all devices.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SessionsSettings } from '../../../../features/account/sessions-settings';
import { SettingsPage } from '../../../../features/account/settings-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: t('pages.sessions') };
}

export default async function SessionsSettingsPage() {
  const t = await getTranslations('settings');
  return (
    <SettingsPage title={t('pages.sessions')}>
      <SessionsSettings />
    </SettingsPage>
  );
}

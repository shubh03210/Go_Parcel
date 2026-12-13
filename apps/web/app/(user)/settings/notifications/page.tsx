// /settings/notifications (App Flow §8, USER-002): WhatsApp updates and marketing.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NotificationSettings } from '../../../../features/account/notification-settings';
import { SettingsPage } from '../../../../features/account/settings-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: t('pages.notifications') };
}

export default async function NotificationSettingsPage() {
  const t = await getTranslations('settings');
  return (
    <SettingsPage title={t('pages.notifications')}>
      <NotificationSettings />
    </SettingsPage>
  );
}

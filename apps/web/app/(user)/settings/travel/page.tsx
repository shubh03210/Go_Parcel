// /settings/travel (App Flow §8; PD-19): Accept cash bookings. Built with the Travel Partner profile (P3-05).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SettingsPage } from '../../../../features/account/settings-nav';
import { TravelSettings } from '../../../../features/account/travel-settings';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: t('pages.travel') };
}

export default async function TravelSettingsPage() {
  const t = await getTranslations('settings');
  return (
    <SettingsPage title={t('pages.travel')} intro={t('travelIntro')}>
      <TravelSettings />
    </SettingsPage>
  );
}

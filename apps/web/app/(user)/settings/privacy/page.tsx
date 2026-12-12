// /settings/privacy (App Flow §8, PRIV-002, AUTH-006). Download, correction and deletion are built with the
// privacy controls in P9-06; until then the page says so and offers nothing that would fail.
import { EmptyState } from '@goparcel/ui';
import { Shield } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SettingsPage } from '../../../../features/account/settings-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: t('pages.privacy') };
}

export default async function PrivacySettingsPage() {
  const t = await getTranslations('settings');
  return (
    <SettingsPage title={t('pages.privacy')}>
      <EmptyState icon={<Shield />} title={t('privacySoonTitle')}>
        {t('privacySoonBody')}
      </EmptyState>
    </SettingsPage>
  );
}

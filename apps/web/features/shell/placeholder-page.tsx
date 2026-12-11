// Stand-in for screens built in later phases (P2–P9), so the shell's navigation works on staging.
import { getTranslations } from 'next-intl/server';
import { EmptyState } from './empty-state';

type Screen = 'home' | 'parcels' | 'trips' | 'bookings' | 'more' | 'notifications';

export async function PlaceholderPage({ screen }: { screen: Screen }) {
  const t = await getTranslations('placeholder');
  return (
    <div className="flex animate-fade-in flex-col gap-6">
      <h1 className="text-h1">{t(screen)}</h1>
      <EmptyState title={t(screen)}>{t('comingSoon')}</EmptyState>
    </div>
  );
}

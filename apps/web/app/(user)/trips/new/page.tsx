// /trips/new (App Flow §6.2; Design Brief W5; TRIP-001): the trip wizard, step 1.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TripWizard } from '../../../../features/trips/trip-wizard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('trips');
  return { title: t('create') };
}

export default function NewTripPage() {
  return <TripWizard />;
}

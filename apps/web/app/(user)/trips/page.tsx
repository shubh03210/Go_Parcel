// /trips (App Flow §2.4; Design Brief W3; TRIP-*): my trips.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TripList } from '../../../features/trips/trip-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('trips');
  return { title: t('listTitle') };
}

interface Props {
  searchParams: Promise<{ notice?: string | string[] }>;
}

export default async function TripsPage({ searchParams }: Props) {
  const { notice } = await searchParams;
  return <TripList notice={typeof notice === 'string' ? notice : undefined} />;
}

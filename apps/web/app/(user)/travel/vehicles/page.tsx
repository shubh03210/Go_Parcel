// /travel/vehicles (App Flow §2.4; Design Brief W3; KYC-005): my vehicles.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { VehicleList } from '../../../../features/travel/vehicles';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('travel');
  return { title: t('vehicles.title') };
}

interface Props {
  searchParams: Promise<{ notice?: string | string[] }>;
}

export default async function VehiclesPage({ searchParams }: Props) {
  const { notice } = await searchParams;
  return <VehicleList notice={typeof notice === 'string' ? notice : undefined} />;
}

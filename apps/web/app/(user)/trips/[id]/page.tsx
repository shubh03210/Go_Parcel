// /trips/:id (App Flow §6.3; Design Brief W7): trip detail.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../features/kyc/resume';
import { TripDetail } from '../../../../features/trips/trip-detail';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('trips');
  return { title: t('detailTitle') };
}

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ published?: string | string[] }>;
}

export default async function TripPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { published } = await searchParams;
  if (!UUID.test(id)) notFound();
  return (
    <TripDetail tripId={id} published={typeof published === 'string' ? published : undefined} />
  );
}

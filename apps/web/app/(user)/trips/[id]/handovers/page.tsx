// /trips/:id/handovers (App Flow §6.6; custody spec §12.2; HAND-001/002; P6-09).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { TripHandoversScreen } from '../../../../../features/handover/trip-handovers';
import { UUID } from '../../../../../features/kyc/resume';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('handover');
  return { title: t('trip.title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <TripHandoversScreen id={id} />;
}

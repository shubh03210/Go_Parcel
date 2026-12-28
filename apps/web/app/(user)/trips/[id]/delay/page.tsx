// /trips/:id/delay (App Flow §6.3; Design Brief W4; TRIP-005): report a delay.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../features/kyc/resume';
import { DelayForm } from '../../../../../features/trips/delay-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('trips');
  return { title: t('delay.title') };
}

export default async function TripDelayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <DelayForm tripId={id} />;
}

// /trips/:id/edit (App Flow §6.2, §6.3; TRIP-001, TRIP-003): the wizard for a saved trip; `?step=` reopens a step.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../features/kyc/resume';
import { TripWizard } from '../../../../../features/trips/trip-wizard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('trips');
  return { title: t('editTitle') };
}

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ step?: string | string[] }>;
}

export default async function EditTripPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { step } = await searchParams;
  if (!UUID.test(id)) notFound();
  return <TripWizard tripId={id} {...(typeof step === 'string' ? { step } : {})} />;
}

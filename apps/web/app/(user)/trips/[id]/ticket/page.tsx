// /trips/:id/ticket (App Flow §6.3; Design Brief W4; TRIP-002): upload a new ticket.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../features/kyc/resume';
import { TicketPage } from '../../../../../features/trips/ticket-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('trips');
  return { title: t('ticket.pageTitle') };
}

export default async function TripTicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <TicketPage tripId={id} />;
}

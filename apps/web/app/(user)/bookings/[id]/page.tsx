// /bookings/:id (App Flow §4; BOOK-001 … BOOK-008): booking detail with state-driven actions.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../features/kyc/resume';
import { BookingDetail } from '../../../../features/market/booking-detail';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('market');
  return { title: t('bookingsTitle') };
}

interface Props {
  params: Promise<{ id: string }>;
}

export default async function BookingPage({ params }: Props) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <BookingDetail bookingId={id} />;
}

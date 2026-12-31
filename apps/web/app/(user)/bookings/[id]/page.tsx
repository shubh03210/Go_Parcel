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
  searchParams: Promise<{ paid?: string | string[] }>;
}

export default async function BookingPage({ params, searchParams }: Props) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  // `paid=1`: back from the pay status page after the booking was CONFIRMED (P5-10, App Flow §5.2).
  const { paid } = await searchParams;
  return <BookingDetail bookingId={id} paid={paid === '1'} />;
}

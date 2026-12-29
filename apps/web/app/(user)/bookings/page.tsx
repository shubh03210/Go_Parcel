// /bookings (App Flow §2.4, §2.5; BOOK-*): all bookings, as sender and as Travel Partner.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BookingList } from '../../../features/market/booking-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('market');
  return { title: t('bookingsTitle') };
}

export default function BookingsPage() {
  return <BookingList />;
}

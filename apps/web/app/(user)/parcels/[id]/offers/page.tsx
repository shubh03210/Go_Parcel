// /parcels/:id/offers (App Flow §5.1; BOOK-008): the parcel's live offers from Travel Partners.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../features/kyc/resume';
import { OfferList } from '../../../../../features/market/booking-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('market');
  return { title: t('offersTitle') };
}

interface Props {
  params: Promise<{ id: string }>;
}

export default async function OffersPage({ params }: Props) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <OfferList shipmentId={id} />;
}

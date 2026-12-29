// /trips/:id/open-parcels (App Flow §6.4; MATCH-006): OPEN parcels the own PUBLISHED trip can carry.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../features/kyc/resume';
import { OpenParcelList } from '../../../../../features/market/open-parcels';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('market');
  return { title: t('openParcelsTitle') };
}

interface Props {
  params: Promise<{ id: string }>;
}

export default async function OpenParcelsPage({ params }: Props) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <OpenParcelList tripId={id} />;
}

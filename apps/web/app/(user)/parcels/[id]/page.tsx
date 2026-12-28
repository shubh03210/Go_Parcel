// /parcels/:id (App Flow §5.1; Design Brief W7; SHIP-003 … SHIP-006): parcel detail.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../features/kyc/resume';
import { ParcelDetail } from '../../../../features/parcels/parcel-detail';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('parcels');
  return { title: t('detailTitle') };
}

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ published?: string | string[] }>;
}

export default async function ParcelPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { published } = await searchParams;
  if (!UUID.test(id)) notFound();
  return <ParcelDetail shipmentId={id} published={published === '1'} />;
}

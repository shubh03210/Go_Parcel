// /parcels/:id/edit (App Flow §5.1; Design Brief W4; SHIP-001, SHIP-004): edit a draft.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../features/kyc/resume';
import { ParcelForm } from '../../../../../features/parcels/parcel-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('parcels');
  return { title: t('editTitle') };
}

export default async function EditParcelPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <ParcelForm shipmentId={id} />;
}

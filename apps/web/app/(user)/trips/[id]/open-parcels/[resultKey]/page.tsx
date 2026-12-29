// /trips/:id/open-parcels/:resultKey (App Flow §6.4; BOOK-008): one parcel leg and **Send offer**. The key is
// `<shipmentId>.<pickupStopId>.<deliveryStopId>` (marketplace spec §4.4, OP-18).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../../features/kyc/resume';
import { OpenParcelDetail } from '../../../../../../features/market/open-parcels';
import { RESULT_KEY } from '../../../../../../features/market/result-key';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('market');
  return { title: t('openParcelTitle') };
}

interface Props {
  params: Promise<{ id: string; resultKey: string }>;
}

export default async function OpenParcelPage({ params }: Props) {
  const { id, resultKey } = await params;
  if (!UUID.test(id) || !RESULT_KEY.test(resultKey)) notFound();
  return <OpenParcelDetail tripId={id} resultKey={resultKey} />;
}

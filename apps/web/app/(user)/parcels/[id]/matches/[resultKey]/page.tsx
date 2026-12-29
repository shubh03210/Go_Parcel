// /parcels/:id/matches/:resultKey (App Flow §5.1; MATCH-001, BOOK-001, PD-24): one trip leg and **Request ₹X**.
// The key is `<tripId>.<pickupStopId>.<deliveryStopId>` (marketplace spec §4.4, OP-18).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../../features/kyc/resume';
import { MatchDetail } from '../../../../../../features/market/matches';
import { RESULT_KEY } from '../../../../../../features/market/result-key';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('market');
  return { title: t('matchTitle') };
}

interface Props {
  params: Promise<{ id: string; resultKey: string }>;
}

export default async function MatchPage({ params }: Props) {
  const { id, resultKey } = await params;
  if (!UUID.test(id) || !RESULT_KEY.test(resultKey)) notFound();
  return <MatchDetail shipmentId={id} resultKey={resultKey} />;
}

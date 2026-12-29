// /parcels/:id/matches (App Flow §5.1; MATCH-001 … MATCH-003, PD-50): matching trips for the own OPEN parcel.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../features/kyc/resume';
import { MatchList } from '../../../../../features/market/matches';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('market');
  return { title: t('matchesTitle') };
}

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ published?: string | string[] }>;
}

export default async function MatchesPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { published } = await searchParams;
  if (!UUID.test(id)) notFound();
  return <MatchList shipmentId={id} published={published === '1'} />;
}

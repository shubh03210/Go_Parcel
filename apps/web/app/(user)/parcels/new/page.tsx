// /parcels/new (App Flow §5.1; Design Brief W4; SHIP-001): create a parcel; `?from=<id>` duplicates one (SHIP-005).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { UUID } from '../../../../features/kyc/resume';
import { ParcelForm } from '../../../../features/parcels/parcel-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('parcels');
  return { title: t('newTitle') };
}

interface Props {
  searchParams: Promise<{ from?: string | string[] }>;
}

export default async function NewParcelPage({ searchParams }: Props) {
  const { from } = await searchParams;
  return <ParcelForm {...(typeof from === 'string' && UUID.test(from) ? { fromId: from } : {})} />;
}

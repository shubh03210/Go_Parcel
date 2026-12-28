// /kyc on the admin host (App Flow §11.1 `/admin/kyc`, tabs People · Vehicles; backoffice spec §8, §9; KYC-002,
// KYC-005): `?tab=vehicles` picks the vehicle-document queue, `?id=` the open item in the detail drawer (Design
// Brief W17).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { UUID } from '../../../../../features/kyc/resume';
import { KycReview } from '../../../../../features/review/kyc-review';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin');
  return { title: t('nav.kyc') };
}

interface Props {
  searchParams: Promise<{ id?: string | string[]; tab?: string | string[] }>;
}

export default async function KycReviewPage({ searchParams }: Props) {
  const { id, tab } = await searchParams;
  return (
    <KycReview
      tab={tab === 'vehicles' ? 'vehicles' : 'people'}
      selected={typeof id === 'string' && UUID.test(id) ? id : undefined}
    />
  );
}

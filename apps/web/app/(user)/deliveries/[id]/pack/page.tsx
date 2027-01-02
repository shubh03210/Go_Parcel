// /deliveries/:id/pack (App Flow §5.3, HAND-003; custody spec §12.2; P6-09).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { PackScreen } from '../../../../../features/handover/pack';
import { UUID } from '../../../../../features/kyc/resume';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('handover');
  return { title: t('pack.title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <PackScreen id={id} />;
}

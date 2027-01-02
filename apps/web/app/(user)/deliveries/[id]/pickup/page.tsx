// /deliveries/:id/pickup (App Flow §5.4, §6.7, HAND-004; custody spec §12.2; P6-09).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { StageScreen } from '../../../../../features/handover/stage-screen';
import { UUID } from '../../../../../features/kyc/resume';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('handover');
  return { title: t('pickup.title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <StageScreen id={id} stage="PICKUP" />;
}

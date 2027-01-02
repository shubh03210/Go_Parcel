// /deliveries/:id/evidence (HAND-007, custody spec §9.4; custody spec §12.2; P6-09).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { EvidenceScreen } from '../../../../../features/handover/evidence';
import { UUID } from '../../../../../features/kyc/resume';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('handover');
  return { title: t('evidence.title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <EvidenceScreen id={id} />;
}

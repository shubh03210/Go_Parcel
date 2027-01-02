// /deliveries/:id/report (App Flow §6.8, HAND-012, custody OP-18; custody spec §12.2; P6-09).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { ReportScreen } from '../../../../../features/handover/report';
import { UUID } from '../../../../../features/kyc/resume';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('handover');
  return { title: t('report.title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <ReportScreen id={id} />;
}

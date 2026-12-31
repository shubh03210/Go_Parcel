// /bookings/:id/pay (App Flow §5.2; money spec §14; PAY-001): amount, countdown and the redirect to the provider.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../features/kyc/resume';
import { PayScreen } from '../../../../../features/money/pay';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('money');
  return { title: t('payTitle') };
}

interface Props {
  params: Promise<{ id: string }>;
}

export default async function PayPage({ params }: Props) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <PayScreen bookingId={id} />;
}

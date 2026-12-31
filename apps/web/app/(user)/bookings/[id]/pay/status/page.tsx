// /bookings/:id/pay/status (App Flow §5.2; money spec §14; BR-06): where the provider returns; polls the booking.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../../features/kyc/resume';
import { PayStatus } from '../../../../../../features/money/pay';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('money');
  return { title: t('statusTitle') };
}

interface Props {
  params: Promise<{ id: string }>;
}

export default async function PayStatusPage({ params }: Props) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <PayStatus bookingId={id} />;
}

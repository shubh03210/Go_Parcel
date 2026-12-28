// /tickets on the admin host (App Flow §11.1 `/admin/tickets`; backoffice spec §7; TRIP-002): the ticket review
// queue with the open item (`?id=<proofId>`) in the detail drawer (Design Brief W17).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { UUID } from '../../../../../features/kyc/resume';
import { TicketReview } from '../../../../../features/review/ticket-review';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin');
  return { title: t('nav.tickets') };
}

interface Props {
  searchParams: Promise<{ id?: string | string[] }>;
}

export default async function TicketReviewPage({ searchParams }: Props) {
  const { id } = await searchParams;
  return <TicketReview selected={typeof id === 'string' && UUID.test(id) ? id : undefined} />;
}

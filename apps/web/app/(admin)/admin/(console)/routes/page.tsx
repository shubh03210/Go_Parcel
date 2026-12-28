// /routes on the admin host (App Flow §11.1 `/admin/routes`, §11.2; backoffice spec §6): the route-distance review
// queue with the open item (`?id=<reviewItemId>`) in the detail drawer (Design Brief W17).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { UUID } from '../../../../../features/kyc/resume';
import { RouteReview } from '../../../../../features/review/route-review';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin');
  return { title: t('nav.routes') };
}

interface Props {
  searchParams: Promise<{ id?: string | string[] }>;
}

export default async function RouteReviewPage({ searchParams }: Props) {
  const { id } = await searchParams;
  return <RouteReview selected={typeof id === 'string' && UUID.test(id) ? id : undefined} />;
}

// /deliveries on the admin host (App Flow §11.1 "Deliveries monitor"; custody spec §13; P6-09): the six monitor views
// (`?view=`) with the open delivery (`?id=`) in the detail drawer (Design Brief W17).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { UUID } from '../../../../../features/kyc/resume';
import { DeliveryMonitor } from '../../../../../features/review/delivery-monitor';
import { MONITOR_VIEWS, type MonitorView } from '../../../../../features/review/monitor-views';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin');
  return { title: t('nav.deliveries') };
}

interface Props {
  searchParams: Promise<{ view?: string | string[]; id?: string | string[] }>;
}

const isView = (value: unknown): value is MonitorView =>
  typeof value === 'string' && (MONITOR_VIEWS as readonly string[]).includes(value);

export default async function DeliveriesPage({ searchParams }: Props) {
  const { view, id } = await searchParams;
  const current = isView(view) ? view : 'today';
  return (
    // A new view is a new list: the key starts its first page again (useQueue reads once per mount).
    <DeliveryMonitor
      key={current}
      view={current}
      selected={typeof id === 'string' && UUID.test(id) ? id : undefined}
    />
  );
}

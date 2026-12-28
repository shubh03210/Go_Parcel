'use client';
// /parcels (App Flow §2.4, §2.5; Design Brief W3; SHIP-*): my parcels ⇢* GET /shipments (every status but CANCELLED
// unless filtered), filter chips and "Show more" for the next page.
import { Card, EmptyState, StatusBadge, buttonClasses, cn } from '@goparcel/ui';
import { ChevronRight, Package } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { call } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { localName, type MasterData, useMasterData } from '../data/master-data';
import { PARCEL_TONE, type ParcelStatus } from '../data/status';
import { useApi } from '../data/use-api';
import { LoadFailed, Loading, PageFrame } from '../data/ui';

type Summary = Schemas['ShipmentSummary'];
const FILTERS: readonly (ParcelStatus | 'ALL')[] = ['ALL', 'DRAFT', 'OPEN', 'EXPIRED', 'CANCELLED'];

export function ParcelList() {
  const t = useTranslations('parcels');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const masterData = master.state.kind === 'ready' ? master.state.data : undefined;
  const [filter, setFilter] = useState<ParcelStatus | 'ALL'>('ALL');
  const query = (cursor?: string) => ({
    limit: 20,
    ...(filter === 'ALL' ? {} : { status: filter }),
    ...(cursor === undefined ? {} : { cursor }),
  });
  const { state, reload } = useApi(
    () => api.GET('/api/v1/shipments', { params: { query: query() } }),
    [filter],
  );
  const [more, setMore] = useState<
    { key: string; items: Summary[]; cursor: string | null } | undefined
  >();
  const extra = more?.key === filter ? more : undefined;
  const items = state.kind === 'ready' ? [...state.data.items, ...(extra?.items ?? [])] : [];
  const cursor =
    extra === undefined ? (state.kind === 'ready' ? state.data.nextCursor : null) : extra.cursor;

  const showMore = async (): Promise<void> => {
    if (cursor === null) return;
    const page = await call(api.GET('/api/v1/shipments', { params: { query: query(cursor) } }));
    if (page.ok)
      setMore({
        key: filter,
        items: [...(extra?.items ?? []), ...page.data.items],
        cursor: page.data.nextCursor,
      });
  };

  return (
    <PageFrame
      title={t('listTitle')}
      wide
      action={
        <Link href="/parcels/new" className={buttonClasses({ size: 'md' })}>
          {t('send')}
        </Link>
      }
    >
      <div
        role="group"
        aria-label={t('filter')}
        className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1"
      >
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => {
              setFilter(f);
            }}
            className={cn(
              'press min-h-11 shrink-0 rounded-full border px-4 text-body font-semibold',
              filter === f
                ? 'border-primary bg-primary-light text-primary'
                : 'border-border bg-surface text-dark',
            )}
          >
            {t(`filters.${f}`)}
          </button>
        ))}
      </div>
      {state.kind === 'loading' || master.state.kind === 'loading' ? (
        <Loading label={tl('label')} />
      ) : state.kind === 'error' ? (
        <LoadFailed failure={state.failure} onRetry={reload} />
      ) : master.state.kind === 'error' ? (
        <LoadFailed failure={master.state.failure} onRetry={master.retry} />
      ) : masterData === undefined ? null : items.length === 0 ? (
        <EmptyState
          icon={<Package />}
          title={filter === 'ALL' ? t('emptyTitle') : t('emptyFiltered')}
          action={
            <Link href="/parcels/new" className={buttonClasses({ variant: 'secondary' })}>
              {t('send')}
            </Link>
          }
        >
          {t('emptyBody')}
        </EmptyState>
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {items.map((p) => (
              <li key={p.id}>
                <ParcelCard parcel={p} master={masterData} />
              </li>
            ))}
          </ul>
          {cursor !== null && (
            <button
              type="button"
              onClick={() => void showMore()}
              className={buttonClasses({ variant: 'outline' })}
            >
              {t('showMore')}
            </button>
          )}
        </>
      )}
    </PageFrame>
  );
}

function ParcelCard({ parcel, master }: { parcel: Summary; master: MasterData }) {
  const t = useTranslations('parcels');
  const tn = useTranslations('network');
  const locale = useLocale();
  const f = useFormat();
  const from = localName(master.city(parcel.originCityId), locale);
  const to = localName(master.city(parcel.destinationCityId), locale);
  return (
    <Link
      href={`/parcels/${parcel.id}`}
      className="block rounded-card focus-visible:ring-2 focus-visible:ring-primary"
    >
      <Card interactive className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex size-10 shrink-0 items-center justify-center rounded-control bg-primary-light text-primary"
        >
          <Package className="size-5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-body font-semibold">
              {from !== undefined && to !== undefined
                ? t('routeName', { from, to })
                : t('routeNotSet')}
            </span>
            <StatusBadge tone={PARCEL_TONE[parcel.status]}>
              {tn(`parcelStatus.${parcel.status}`)}
            </StatusBadge>
          </span>
          <span className="text-small text-muted tabular-nums">
            {parcel.sizeClass === null ? t('sizeNotSet') : t(`size.${parcel.sizeClass}`)}
            {parcel.windowEnd !== null &&
              ` · ${t('deliverBy', { date: f.dateTime(parcel.windowEnd) })}`}
          </span>
        </div>
        <ChevronRight aria-hidden="true" className="size-4 text-muted" />
      </Card>
    </Link>
  );
}

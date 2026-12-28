'use client';
// /trips (App Flow §2.4, §2.5; Design Brief W3; TRIP-*): my trips, newest first ⇢* GET /trips with "Show more" for
// the next page. `?notice=ROUTE_NOT_SUPPORTED` comes from the wizard (App Flow §6.2 errors).
import { Card, EmptyState, StatusBadge, buttonClasses } from '@goparcel/ui';
import { Bus, Car, ChevronRight, Route, TrainFront } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { call } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { localName, type MasterData, useMasterData } from '../data/master-data';
import { TRIP_TONE } from '../data/status';
import { useApi } from '../data/use-api';
import { FormMessage, LoadFailed, Loading, PageFrame } from '../data/ui';

type Summary = Schemas['TripSummary'];

export const MODE_ICON = { TRAIN: TrainFront, BUS: Bus, CAR: Car } as const;

export function TripList({ notice }: { notice: string | undefined }) {
  const t = useTranslations('trips');
  const tn = useTranslations('network');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const masterData = master.state.kind === 'ready' ? master.state.data : undefined;
  const { state, reload } = useApi(
    () => api.GET('/api/v1/trips', { params: { query: { limit: 20 } } }),
    [],
  );
  const [more, setMore] = useState<{ items: Summary[]; cursor: string | null } | undefined>();
  const [loadingMore, setLoadingMore] = useState(false);

  const items = state.kind === 'ready' ? [...state.data.items, ...(more?.items ?? [])] : [];
  const cursor =
    more === undefined ? (state.kind === 'ready' ? state.data.nextCursor : null) : more.cursor;

  const showMore = async (): Promise<void> => {
    if (cursor === null) return;
    setLoadingMore(true);
    const page = await call(api.GET('/api/v1/trips', { params: { query: { limit: 20, cursor } } }));
    setLoadingMore(false);
    if (page.ok)
      setMore({
        items: [...(more?.items ?? []), ...page.data.items],
        cursor: page.data.nextCursor,
      });
  };

  return (
    <PageFrame
      title={t('listTitle')}
      wide
      action={
        <Link href="/trips/new" className={buttonClasses({ size: 'md' })}>
          {t('create')}
        </Link>
      }
    >
      {notice === 'ROUTE_NOT_SUPPORTED' && (
        <FormMessage>{tn('errors.ROUTE_NOT_SUPPORTED')}</FormMessage>
      )}
      {state.kind === 'loading' || master.state.kind === 'loading' ? (
        <Loading label={tl('label')} />
      ) : state.kind === 'error' ? (
        <LoadFailed failure={state.failure} onRetry={reload} />
      ) : master.state.kind === 'error' ? (
        <LoadFailed failure={master.state.failure} onRetry={master.retry} />
      ) : masterData === undefined ? null : items.length === 0 ? (
        <EmptyState
          icon={<Route />}
          title={t('emptyTitle')}
          action={
            <Link href="/trips/new" className={buttonClasses({ variant: 'secondary' })}>
              {t('create')}
            </Link>
          }
        >
          {t('emptyBody')}
        </EmptyState>
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {items.map((trip) => (
              <li key={trip.id}>
                <TripCard trip={trip} master={masterData} />
              </li>
            ))}
          </ul>
          {cursor !== null && (
            <button
              type="button"
              onClick={() => void showMore()}
              disabled={loadingMore}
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

function TripCard({ trip, master }: { trip: Summary; master: MasterData }) {
  const t = useTranslations('trips');
  const tn = useTranslations('network');
  const locale = useLocale();
  const f = useFormat();
  const Icon = MODE_ICON[trip.mode];
  const from = localName(master.place(trip.originPlaceId), locale);
  const to = localName(master.place(trip.destinationPlaceId), locale);
  return (
    <Link
      href={`/trips/${trip.id}`}
      className="block rounded-card focus-visible:ring-2 focus-visible:ring-primary"
    >
      <Card interactive className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex size-10 shrink-0 items-center justify-center rounded-control bg-primary-light text-primary"
        >
          <Icon className="size-5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-body font-semibold">
              {from !== undefined && to !== undefined
                ? t('routeName', { from, to })
                : t('routeNotSet', { mode: tn(`mode.${trip.mode}`) })}
            </span>
            <StatusBadge tone={TRIP_TONE[trip.status]}>
              {tn(`tripStatus.${trip.status}`)}
            </StatusBadge>
          </span>
          <span className="text-small text-muted tabular-nums">
            {tn(`mode.${trip.mode}`)}
            {trip.firstDepartureAt !== null && ` · ${f.dateTime(trip.firstDepartureAt)}`}
          </span>
        </div>
        <ChevronRight aria-hidden="true" className="size-4 text-muted" />
      </Card>
    </Link>
  );
}

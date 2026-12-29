'use client';
// /bookings (App Flow §2.4, §2.5; BOOK-*) ⇢ GET /bookings?role=&status=: every booking of the user, newest first, with
// role chips (All / As sender / As Travel Partner) and status chips (Active / Past), "Show more" for the next page.
// /parcels/:id/offers (App Flow §5.1; BOOK-008) is the same list filtered to the parcel's live offers.
import { BackLink, EmptyState, buttonClasses, cn } from '@goparcel/ui';
import { ClipboardList, HandCoins } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { call } from '../auth/call';
import { api } from '../auth/client';
import { type MasterData, useMasterData } from '../data/master-data';
import { useApi } from '../data/use-api';
import { LoadFailed, Loading, PageFrame } from '../data/ui';
import { ACTIVE_STATUSES, type Booking, BookingCard, PAST_STATUSES } from './shared';

type Role = 'ALL' | 'SENDER' | 'TRAVELER';
type StatusFilter = 'ACTIVE' | 'PAST';
const ROLES: readonly Role[] = ['ALL', 'SENDER', 'TRAVELER'];
const STATUS_FILTERS: readonly StatusFilter[] = ['ACTIVE', 'PAST'];

interface ListQuery {
  role?: 'SENDER' | 'TRAVELER';
  status?: string;
  shipmentId?: string;
  tripId?: string;
}

/** One list of bookings with "Show more" (the next page by cursor). */
function usePagedBookings(query: ListQuery, key: string) {
  const { state, reload } = useApi(
    () => api.GET('/api/v1/bookings', { params: { query: { ...query, limit: 20 } } }),
    [key],
  );
  const [more, setMore] = useState<{ key: string; items: Booking[]; cursor: string | null }>();
  const extra = more?.key === key ? more : undefined;
  const items = state.kind === 'ready' ? [...state.data.items, ...(extra?.items ?? [])] : [];
  const cursor =
    extra === undefined ? (state.kind === 'ready' ? state.data.nextCursor : null) : extra.cursor;
  const showMore = async (): Promise<void> => {
    if (cursor === null) return;
    const page = await call(
      api.GET('/api/v1/bookings', { params: { query: { ...query, limit: 20, cursor } } }),
    );
    if (page.ok)
      setMore({
        key,
        items: [...(extra?.items ?? []), ...page.data.items],
        cursor: page.data.nextCursor,
      });
  };
  return { state, reload, items, cursor, showMore };
}

function Chips<V extends string>({
  label,
  values,
  value,
  text,
  onChange,
}: {
  label: string;
  values: readonly V[];
  value: V;
  text: (v: V) => string;
  onChange: (v: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
      {values.map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => {
            onChange(v);
          }}
          className={cn(
            'press min-h-11 shrink-0 rounded-full border px-4 text-body font-semibold',
            value === v
              ? 'border-primary bg-primary-light text-primary'
              : 'border-border bg-surface text-dark',
          )}
        >
          {text(v)}
        </button>
      ))}
    </div>
  );
}

function Cards({
  items,
  master,
  cursor,
  showMore,
}: {
  items: readonly Booking[];
  master: MasterData;
  cursor: string | null;
  showMore: () => Promise<void>;
}) {
  const t = useTranslations('market');
  return (
    <>
      <ul className="flex flex-col gap-3">
        {items.map((b) => (
          <li key={b.id}>
            <BookingCard booking={b} master={master} />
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
  );
}

export function BookingList() {
  const t = useTranslations('market');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const [role, setRole] = useState<Role>('ALL');
  const [status, setStatus] = useState<StatusFilter>('ACTIVE');
  const query: ListQuery = {
    ...(role === 'ALL' ? {} : { role }),
    status: (status === 'ACTIVE' ? ACTIVE_STATUSES : PAST_STATUSES).join(','),
  };
  const list = usePagedBookings(query, `${role}:${status}`);
  return (
    <PageFrame title={t('bookingsTitle')} wide>
      <Chips
        label={t('roleFilter')}
        values={ROLES}
        value={role}
        text={(v) => t(`roles.${v}`)}
        onChange={setRole}
      />
      <Chips
        label={t('statusFilter')}
        values={STATUS_FILTERS}
        value={status}
        text={(v) => t(`statusFilters.${v}`)}
        onChange={setStatus}
      />
      {list.state.kind === 'loading' || master.state.kind === 'loading' ? (
        <Loading label={tl('label')} />
      ) : list.state.kind === 'error' ? (
        <LoadFailed failure={list.state.failure} onRetry={list.reload} />
      ) : master.state.kind === 'error' ? (
        <LoadFailed failure={master.state.failure} onRetry={master.retry} />
      ) : list.items.length === 0 ? (
        <EmptyState
          icon={<ClipboardList />}
          title={
            role === 'ALL' && status === 'ACTIVE' ? t('emptyBookings') : t('emptyBookingsFiltered')
          }
        >
          {t('emptyBookingsBody')}
        </EmptyState>
      ) : (
        <Cards
          items={list.items}
          master={master.state.data}
          cursor={list.cursor}
          showMore={list.showMore}
        />
      )}
    </PageFrame>
  );
}

export function OfferList({ shipmentId }: { shipmentId: string }) {
  const t = useTranslations('market');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const list = usePagedBookings({ role: 'SENDER', shipmentId, status: 'OFFERED' }, shipmentId);
  return (
    <PageFrame
      back={
        <BackLink href={`/parcels/${shipmentId}/matches`} as={Link}>
          {t('backToMatches')}
        </BackLink>
      }
      title={t('offersTitle')}
    >
      {list.state.kind === 'loading' || master.state.kind === 'loading' ? (
        <Loading label={tl('label')} />
      ) : list.state.kind === 'error' ? (
        <LoadFailed failure={list.state.failure} onRetry={list.reload} />
      ) : master.state.kind === 'error' ? (
        <LoadFailed failure={master.state.failure} onRetry={master.retry} />
      ) : list.items.length === 0 ? (
        <EmptyState icon={<HandCoins />} title={t('emptyOffers')}>
          {t('emptyOffersBody')}
        </EmptyState>
      ) : (
        <Cards
          items={list.items}
          master={master.state.data}
          cursor={list.cursor}
          showMore={list.showMore}
        />
      )}
    </PageFrame>
  );
}

/** The live bookings of a parcel or trip, for its detail page (App Flow §5.1 "live requests and offers", §6.3). */
export function LiveBookings({
  query,
  title,
}: {
  query: { shipmentId: string } | { tripId: string };
  title: string;
}) {
  const t = useTranslations('market');
  const master = useMasterData();
  const key = 'shipmentId' in query ? query.shipmentId : query.tripId;
  const list = usePagedBookings(
    {
      ...query,
      role: 'shipmentId' in query ? 'SENDER' : 'TRAVELER',
      status: ACTIVE_STATUSES.join(','),
    },
    key,
  );
  if (list.state.kind !== 'ready' || master.state.kind !== 'ready') return null;
  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <h2 className="text-h3">{title}</h2>
      {list.items.length === 0 ? (
        <p className="text-body text-muted">{t('section.none')}</p>
      ) : (
        <Cards
          items={list.items}
          master={master.state.data}
          cursor={list.cursor}
          showMore={list.showMore}
        />
      )}
    </section>
  );
}

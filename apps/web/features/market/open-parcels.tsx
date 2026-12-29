'use client';
// /trips/:id/open-parcels and /trips/:id/open-parcels/:resultKey (App Flow §6.4; MATCH-006, BOOK-008, PRICE-003;
// marketplace spec §4.4, §5.2). Cards per (parcel, stop pair): size, weight, category, cities, the stops on this trip,
// window, declared-value band, payment method, short-halt flag, the sender and **You earn ₹X**; the detail adds the
// description and fragile flag and sends **Send offer** ▣ ⇢ POST /trips/:id/offers → /bookings/:id (OFFERED).
import { BackLink, Button, Card, EmptyState, StatusBadge, buttonClasses } from '@goparcel/ui';
import { ChevronRight, Package } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { Confirm } from '../data/confirm';
import { useFormat } from '../data/format';
import { localName, type MasterData, useMasterData } from '../data/master-data';
import { useApi } from '../data/use-api';
import { Facts, FormMessage, LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import {
  FailureNote,
  kycGateHref,
  Leg,
  type MarketFailure,
  PartyLine,
  shortestHalt,
  useMarketFailure,
} from './shared';

type OpenParcel = Schemas['OpenParcel'];

export function OpenParcelList({ tripId }: { tripId: string }) {
  const t = useTranslations('market');
  const tn = useTranslations('network');
  const tt = useTranslations('trips');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const masterData = master.state.kind === 'ready' ? master.state.data : undefined;
  const { state, reload } = useApi(
    () => api.GET('/api/v1/trips/{id}/open-parcels', { params: { path: { id: tripId } } }),
    [tripId],
  );
  const [more, setMore] = useState<{ items: OpenParcel[]; cursor: string | null }>();
  const items = state.kind === 'ready' ? [...state.data.items, ...(more?.items ?? [])] : [];
  const cursor =
    more === undefined ? (state.kind === 'ready' ? state.data.nextCursor : null) : more.cursor;
  const showMore = async (): Promise<void> => {
    if (cursor === null) return;
    const page = await call(
      api.GET('/api/v1/trips/{id}/open-parcels', {
        params: { path: { id: tripId }, query: { cursor } },
      }),
    );
    if (page.ok)
      setMore({
        items: [...(more?.items ?? []), ...page.data.items],
        cursor: page.data.nextCursor,
      });
  };
  const back = (
    <BackLink href={`/trips/${tripId}`} as={Link}>
      {tt('backToTrip')}
    </BackLink>
  );
  return (
    <PageFrame back={back} title={t('openParcelsTitle')} wide>
      {state.kind === 'loading' || master.state.kind === 'loading' ? (
        <Loading label={tl('label')} />
      ) : state.kind === 'error' ? (
        <LoadFailed failure={state.failure} onRetry={reload} />
      ) : master.state.kind === 'error' ? (
        <LoadFailed failure={master.state.failure} onRetry={master.retry} />
      ) : masterData === undefined ? null : state.data.tripStatus !== 'PUBLISHED' ? (
        <EmptyState
          icon={<Package />}
          title={tn(`tripStatus.${state.data.tripStatus}`)}
          action={
            <Link href={`/trips/${tripId}`} className={buttonClasses({ variant: 'secondary' })}>
              {tt('backToTrip')}
            </Link>
          }
        >
          {t('notPublished')}
        </EmptyState>
      ) : items.length === 0 ? (
        <EmptyState icon={<Package />} title={t('emptyOpenParcels')}>
          {t('emptyOpenParcelsBody')}
        </EmptyState>
      ) : (
        <>
          <ul className="flex flex-col gap-3" aria-label={t('openParcelsTitle')}>
            {items.map((p) => (
              <li key={p.resultKey}>
                <OpenParcelCard parcel={p} tripId={tripId} master={masterData} />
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

function useParcelLabels(master: MasterData) {
  const t = useTranslations('market');
  const tp = useTranslations('parcels');
  const locale = useLocale();
  return {
    route: (p: OpenParcel) =>
      t('routeName', {
        from: localName(master.city(p.originCityId), locale) ?? '—',
        to: localName(master.city(p.destinationCityId), locale) ?? '—',
      }),
    size: (p: OpenParcel) => tp(`size.${p.sizeClass}`),
    payment: (p: OpenParcel) => tp(`payment.${p.paymentMethod}`),
  };
}

function OpenParcelCard({
  parcel,
  tripId,
  master,
}: {
  parcel: OpenParcel;
  tripId: string;
  master: MasterData;
}) {
  const t = useTranslations('market');
  const f = useFormat();
  const label = useParcelLabels(master);
  return (
    <Link
      href={`/trips/${tripId}/open-parcels/${parcel.resultKey}`}
      className="block rounded-card focus-visible:ring-2 focus-visible:ring-primary"
      data-testid="open-parcel-card"
    >
      <Card interactive className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <span className="flex flex-col gap-0.5">
              <span className="text-body font-semibold">{label.route(parcel)}</span>
              <span className="text-small text-muted tabular-nums">
                {label.size(parcel)} · {f.kg(parcel.weightG)} · {parcel.categoryName}
              </span>
            </span>
            <span className="text-h3 text-success-text tabular-nums">
              {t('youEarn', { amount: f.money(parcel.earningPaise) })}
            </span>
          </div>
          <PartyLine party={parcel.sender} fallback={t('detail.senderUnknown')} />
          <span className="flex flex-wrap items-center gap-2 text-small text-muted tabular-nums">
            <span>
              {t('window', {
                start: f.dateTime(parcel.windowStart),
                end: f.dateTime(parcel.windowEnd),
              })}
            </span>
            <span>· {t(`valueBand.${parcel.declaredValueBand}`)}</span>
            <span>· {label.payment(parcel)}</span>
            {parcel.liveBooking !== null && (
              <StatusBadge tone="attention">
                {parcel.liveBooking.status === 'OFFERED' ? t('liveOffered') : t('liveRequested')}
              </StatusBadge>
            )}
          </span>
          <Leg
            pickup={parcel.pickupStop}
            delivery={parcel.deliveryStop}
            shortHalt={parcel.shortHalt}
          />
        </div>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </Card>
    </Link>
  );
}

export function OpenParcelDetail({ tripId, resultKey }: { tripId: string; resultKey: string }) {
  const t = useTranslations('market');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const { state, reload } = useApi(
    () =>
      api.GET('/api/v1/trips/{id}/open-parcels', {
        params: { path: { id: tripId }, query: { resultKey } },
      }),
    [tripId, resultKey],
  );
  const back = (
    <BackLink href={`/trips/${tripId}/open-parcels`} as={Link}>
      {t('backToOpenParcels')}
    </BackLink>
  );
  const parcel = state.kind === 'ready' ? state.data.items[0] : undefined;
  return (
    <PageFrame back={back} title={t('openParcelTitle')}>
      {state.kind === 'loading' || master.state.kind === 'loading' ? (
        <Loading label={tl('label')} rows={4} />
      ) : state.kind === 'error' ? (
        <LoadFailed failure={state.failure} onRetry={reload} />
      ) : master.state.kind === 'error' ? (
        <LoadFailed failure={master.state.failure} onRetry={master.retry} />
      ) : parcel === undefined ? (
        <EmptyState
          icon={<Package />}
          title={t('openParcelTitle')}
          action={
            <Link
              href={`/trips/${tripId}/open-parcels`}
              className={buttonClasses({ variant: 'secondary' })}
            >
              {t('next.openParcels')}
            </Link>
          }
        >
          {t('notFoundResult')}
        </EmptyState>
      ) : (
        <OpenParcelView parcel={parcel} tripId={tripId} master={master.state.data} />
      )}
    </PageFrame>
  );
}

function OpenParcelView({
  parcel,
  tripId,
  master,
}: {
  parcel: OpenParcel;
  tripId: string;
  master: MasterData;
}) {
  const t = useTranslations('market');
  const tc = useTranslations('common');
  const f = useFormat();
  const router = useRouter();
  const label = useParcelLabels(master);
  const failureOf = useMarketFailure();
  const [failure, setFailure] = useState<MarketFailure | undefined>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const halt = shortestHalt(parcel.pickupStop, parcel.deliveryStop);

  const send = async (): Promise<void> => {
    setBusy(true);
    const result = await call(
      api.POST('/api/v1/trips/{id}/offers', {
        params: { path: { id: tripId } },
        body: {
          shipmentId: parcel.shipmentId,
          pickupStopId: parcel.pickupStop.stopId,
          deliveryStopId: parcel.deliveryStop.stopId,
        },
      }),
    );
    setBusy(false);
    setOpen(false);
    if (result.ok) {
      router.push(`/bookings/${result.data.id}`);
      return;
    }
    const kyc = kycGateHref(
      result,
      `/trips/${tripId}/open-parcels/${parcel.resultKey}`,
      'SEND_OFFER',
      tripId,
    );
    if (kyc !== undefined) {
      router.push(kyc);
      return;
    }
    setFailure(failureOf(result, { role: 'TRAVELER', shipmentId: parcel.shipmentId, tripId }));
  };

  return (
    <>
      <Section title={t('detail.parcel')}>
        <p className="text-h3">{label.route(parcel)}</p>
        <Facts
          rows={[
            [t('facts.size'), label.size(parcel)],
            [t('facts.weight'), f.kg(parcel.weightG)],
            [t('facts.category'), parcel.categoryName],
            [t('facts.contents'), parcel.description],
            [t('facts.fragile'), parcel.fragile ? t('facts.yes') : t('facts.no')],
            [t('facts.valueBand'), t(`valueBand.${parcel.declaredValueBand}`)],
            [
              t('facts.window'),
              t('window', {
                start: f.dateTime(parcel.windowStart),
                end: f.dateTime(parcel.windowEnd),
              }),
            ],
            [t('facts.payment'), label.payment(parcel)],
            [t('facts.earning'), f.money(parcel.earningPaise)],
          ]}
        />
      </Section>
      <Section title={t('facts.sender')}>
        <PartyLine party={parcel.sender} fallback={t('detail.senderUnknown')} />
      </Section>
      <Section title={t('detail.trip')}>
        <Leg
          pickup={parcel.pickupStop}
          delivery={parcel.deliveryStop}
          shortHalt={parcel.shortHalt}
        />
        {parcel.shortHalt && Number.isFinite(halt) && (
          <FormMessage tone="info">{t('shortHaltWarning', { minutes: halt })}</FormMessage>
        )}
      </Section>
      <FailureNote failure={failure} />
      {parcel.liveBooking !== null ? (
        <>
          <FormMessage tone="info">
            {parcel.liveBooking.status === 'OFFERED'
              ? t('alreadyOfferedByYou')
              : t('alreadyRequestedOfYou')}
          </FormMessage>
          <Link
            href={`/bookings/${parcel.liveBooking.id}`}
            className={buttonClasses({ size: 'lg', fullWidth: true })}
          >
            {t('viewBooking')}
          </Link>
        </>
      ) : (
        <Button
          size="lg"
          fullWidth
          onClick={() => {
            setFailure(undefined);
            setOpen(true);
          }}
        >
          {t('offer')}
        </Button>
      )}
      <Confirm
        open={open}
        onOpenChange={setOpen}
        title={t('offerTitle')}
        description={t('offerBody')}
        closeLabel={tc('back')}
        action={
          <Button loading={busy} loadingText={tc('pleaseWait')} onClick={() => void send()}>
            {t('offerConfirm')}
          </Button>
        }
      />
    </>
  );
}

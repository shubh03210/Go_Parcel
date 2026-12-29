'use client';
// /parcels/:id/matches and /parcels/:id/matches/:resultKey (App Flow §5.1; MATCH-001 … MATCH-003, BOOK-001, PD-24,
// PD-50; marketplace spec §4.4, §5.1). The list ⇢ GET /shipments/:id/matches?sort= with cards per (trip, pickup
// stop, delivery stop), the sort chips, "Requests used N of M" and **Offers (N)**; the detail reads the one result
// (`resultKey`) and sends **Request ₹X** ▣ ⇢ POST /bookings → /bookings/:id, with the short-halt checkbox (PD-24).
import { BackLink, Button, Card, EmptyState, StatusBadge, buttonClasses, cn } from '@goparcel/ui';
import { ChevronRight, Route } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { Confirm } from '../data/confirm';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { Checkbox, Facts, FormMessage, LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import {
  FailureNote,
  kycGateHref,
  Leg,
  type MarketFailure,
  PartyLine,
  partyName,
  shortestHalt,
  useMarketFailure,
} from './shared';

type Match = Schemas['MatchResult'];
type Sort = 'arrival' | 'rating' | 'price';
const SORTS: readonly Sort[] = ['arrival', 'rating', 'price'];

export function MatchList({ shipmentId, published }: { shipmentId: string; published: boolean }) {
  const t = useTranslations('market');
  const tn = useTranslations('network');
  const tp = useTranslations('parcels');
  const tl = useTranslations('loading');
  const [sort, setSort] = useState<Sort>('arrival');
  const query = (cursor?: string) => ({ sort, ...(cursor === undefined ? {} : { cursor }) });
  const { state, reload } = useApi(
    () =>
      api.GET('/api/v1/shipments/{id}/matches', {
        params: { path: { id: shipmentId }, query: query() },
      }),
    [shipmentId, sort],
  );
  const [more, setMore] = useState<{ key: Sort; items: Match[]; cursor: string | null }>();
  const extra = more?.key === sort ? more : undefined;
  const items = state.kind === 'ready' ? [...state.data.items, ...(extra?.items ?? [])] : [];
  const cursor =
    extra === undefined ? (state.kind === 'ready' ? state.data.nextCursor : null) : extra.cursor;
  const showMore = async (): Promise<void> => {
    if (cursor === null) return;
    const page = await call(
      api.GET('/api/v1/shipments/{id}/matches', {
        params: { path: { id: shipmentId }, query: query(cursor) },
      }),
    );
    if (page.ok)
      setMore({
        key: sort,
        items: [...(extra?.items ?? []), ...page.data.items],
        cursor: page.data.nextCursor,
      });
  };

  return (
    <PageFrame
      back={
        <BackLink href={`/parcels/${shipmentId}`} as={Link}>
          {tp('backToParcel')}
        </BackLink>
      }
      title={t('matchesTitle')}
      wide
    >
      {published && <FormMessage tone="success">{tp('detail.publishedNote')}</FormMessage>}
      {state.kind === 'loading' ? (
        <Loading label={tl('label')} />
      ) : state.kind === 'error' ? (
        <LoadFailed failure={state.failure} onRetry={reload} />
      ) : state.data.shipmentStatus !== 'OPEN' ? (
        <EmptyState
          icon={<Route />}
          title={tn(`parcelStatus.${state.data.shipmentStatus}`)}
          action={
            <Link
              href={`/parcels/${shipmentId}`}
              className={buttonClasses({ variant: 'secondary' })}
            >
              {tp('backToParcel')}
            </Link>
          }
        >
          {t('notOpen')}
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-body text-muted tabular-nums">
              {t('requestsUsed', { used: state.data.requestsUsed, max: state.data.requestsMax })}
            </p>
            <Link
              href={`/parcels/${shipmentId}/offers`}
              className={buttonClasses({ variant: 'outline', size: 'sm' })}
            >
              {t('offersLink', { count: state.data.offersCount })}
            </Link>
          </div>
          <div
            role="group"
            aria-label={t('sort')}
            className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1"
          >
            {SORTS.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={sort === s}
                onClick={() => {
                  setSort(s);
                }}
                className={cn(
                  'press min-h-11 shrink-0 rounded-full border px-4 text-body font-semibold',
                  sort === s
                    ? 'border-primary bg-primary-light text-primary'
                    : 'border-border bg-surface text-dark',
                )}
              >
                {t(`sorts.${s}`)}
              </button>
            ))}
          </div>
          {state.data.pausedModes.length > 0 && (
            <FormMessage tone="info">
              {t('pausedModes', {
                modes: state.data.pausedModes.map((m) => tn(`mode.${m}`)).join(', '),
              })}
            </FormMessage>
          )}
          {items.length === 0 ? (
            <EmptyState
              icon={<Route />}
              title={t('emptyMatches')}
              action={
                <Link
                  href={`/parcels/${shipmentId}`}
                  className={buttonClasses({ variant: 'secondary' })}
                >
                  {t('changeWindow')}
                </Link>
              }
            >
              {t('emptyMatchesBody')}
            </EmptyState>
          ) : (
            <>
              <ul className="flex flex-col gap-3" aria-label={t('matchesTitle')}>
                {items.map((m) => (
                  <li key={m.resultKey}>
                    <MatchCard match={m} shipmentId={shipmentId} />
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
        </>
      )}
    </PageFrame>
  );
}

function MatchCard({ match, shipmentId }: { match: Match; shipmentId: string }) {
  const t = useTranslations('market');
  const tn = useTranslations('network');
  const f = useFormat();
  return (
    <Link
      href={`/parcels/${shipmentId}/matches/${match.resultKey}`}
      className="block rounded-card focus-visible:ring-2 focus-visible:ring-primary"
      data-testid="match-card"
    >
      <Card interactive className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <PartyLine
              party={match.traveler}
              fallback={t('detail.nameUnknown')}
              completed={match.traveler.completedCount}
            />
            <span className="text-h3 tabular-nums">{f.money(match.pricePaise)}</span>
          </div>
          <span className="flex flex-wrap items-center gap-2 text-small text-muted">
            <StatusBadge tone="neutral">{tn(`mode.${match.mode}`)}</StatusBadge>
            <span className="tabular-nums">{t('eta', { time: f.dateTime(match.etaAt) })}</span>
            {match.liveBooking !== null && (
              <StatusBadge tone="attention">
                {match.liveBooking.status === 'REQUESTED' ? t('liveRequested') : t('liveOffered')}
              </StatusBadge>
            )}
          </span>
          <Leg
            pickup={match.pickupStop}
            delivery={match.deliveryStop}
            shortHalt={match.shortHalt}
          />
        </div>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </Card>
    </Link>
  );
}

export function MatchDetail({ shipmentId, resultKey }: { shipmentId: string; resultKey: string }) {
  const t = useTranslations('market');
  const tl = useTranslations('loading');
  const { state, reload } = useApi(
    () =>
      api.GET('/api/v1/shipments/{id}/matches', {
        params: { path: { id: shipmentId }, query: { resultKey } },
      }),
    [shipmentId, resultKey],
  );
  const back = (
    <BackLink href={`/parcels/${shipmentId}/matches`} as={Link}>
      {t('backToMatches')}
    </BackLink>
  );
  const match = state.kind === 'ready' ? state.data.items[0] : undefined;
  return (
    <PageFrame back={back} title={t('matchTitle')}>
      {state.kind === 'loading' ? (
        <Loading label={tl('label')} rows={4} />
      ) : state.kind === 'error' ? (
        <LoadFailed failure={state.failure} onRetry={reload} />
      ) : match === undefined ? (
        <EmptyState
          icon={<Route />}
          title={t('matchTitle')}
          action={
            <Link
              href={`/parcels/${shipmentId}/matches`}
              className={buttonClasses({ variant: 'secondary' })}
            >
              {t('next.matches')}
            </Link>
          }
        >
          {t('notFoundResult')}
        </EmptyState>
      ) : (
        <MatchView match={match} shipmentId={shipmentId} />
      )}
    </PageFrame>
  );
}

function MatchView({ match, shipmentId }: { match: Match; shipmentId: string }) {
  const t = useTranslations('market');
  const tn = useTranslations('network');
  const tc = useTranslations('common');
  const f = useFormat();
  const router = useRouter();
  const failureOf = useMarketFailure();
  const [ack, setAck] = useState(false);
  const [ackError, setAckError] = useState<string | undefined>();
  const [failure, setFailure] = useState<MarketFailure | undefined>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const halt = shortestHalt(match.pickupStop, match.deliveryStop);
  const name = partyName(match.traveler, t('detail.nameUnknown'));
  const price = f.money(match.pricePaise);

  const send = async (): Promise<void> => {
    setBusy(true);
    const result = await call(
      api.POST('/api/v1/bookings', {
        body: {
          shipmentId,
          tripId: match.tripId,
          pickupStopId: match.pickupStop.stopId,
          deliveryStopId: match.deliveryStop.stopId,
          expectedPricePaise: match.pricePaise,
          ...(match.shortHalt ? { shortHaltAck: ack } : {}),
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
      `/parcels/${shipmentId}/matches/${match.resultKey}`,
      'REQUEST',
      shipmentId,
    );
    if (kyc !== undefined) {
      router.push(kyc);
      return;
    }
    if (result.problem?.code === 'SHORT_HALT_NOT_ACKNOWLEDGED') {
      setAckError(t('shortHaltAckRequired'));
    }
    setFailure(failureOf(result, { role: 'SENDER', shipmentId, tripId: match.tripId }));
  };

  return (
    <>
      <Section title={t('facts.travelPartner')}>
        <PartyLine
          party={match.traveler}
          fallback={t('detail.nameUnknown')}
          completed={match.traveler.completedCount}
        />
        <Facts
          rows={[
            [t('facts.mode'), tn(`mode.${match.mode}`)],
            [t('facts.price'), price],
          ]}
        />
      </Section>
      <Section title={t('detail.trip')}>
        <Leg pickup={match.pickupStop} delivery={match.deliveryStop} shortHalt={match.shortHalt} />
        {match.shortHalt && Number.isFinite(halt) && (
          <FormMessage tone="info">{t('shortHaltWarning', { minutes: halt })}</FormMessage>
        )}
      </Section>
      <FailureNote failure={failure} />
      {match.liveBooking !== null ? (
        <>
          <FormMessage tone="info">
            {match.liveBooking.status === 'REQUESTED' ? t('alreadyRequested') : t('alreadyOffered')}
          </FormMessage>
          <Link
            href={`/bookings/${match.liveBooking.id}`}
            className={buttonClasses({ size: 'lg', fullWidth: true })}
          >
            {t('viewBooking')}
          </Link>
        </>
      ) : (
        <div className="flex flex-col gap-3">
          {match.shortHalt && Number.isFinite(halt) && (
            <Checkbox
              label={t('shortHaltAck', { minutes: halt })}
              checked={ack}
              error={ackError}
              onChange={(v) => {
                setAck(v);
                setAckError(undefined);
              }}
            />
          )}
          <Button
            size="lg"
            fullWidth
            onClick={() => {
              setFailure(undefined);
              if (match.shortHalt && !ack) {
                setAckError(t('shortHaltAckRequired'));
                return;
              }
              setOpen(true);
            }}
          >
            {t('request', { price })}
          </Button>
        </div>
      )}
      <Confirm
        open={open}
        onOpenChange={setOpen}
        title={t('requestTitle')}
        description={t('requestBody', { name })}
        closeLabel={tc('back')}
        action={
          <Button loading={busy} loadingText={tc('pleaseWait')} onClick={() => void send()}>
            {t('requestConfirm')}
          </Button>
        }
      />
    </>
  );
}

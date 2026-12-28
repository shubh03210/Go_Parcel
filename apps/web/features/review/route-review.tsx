'use client';
// /admin/routes (App Flow §11.1 "Route distance review", §11.2; backoffice spec §6, OP-3, OP-7; network spec §7.4;
// Design Brief W17): open route-distance items, overdue first then oldest, with the trip facts (mode, status, stops,
// how many segments fell back to the straight-line city-pair distance, first departure, due time). The detail shows
// the stops with their distance and its source, the fallback segments and the item history. Decisions (O, SA ⚠):
// Accept fallback (the item closes), Set distance for one segment (the item closes when no fallback is left,
// otherwise it stays open for the next one), Close item when the trip no longer needs a decision (moot, OP-3), and
// Take this item (OPEN → IN_PROGRESS).
import { SEGMENT_OVERRIDE_MAX_M } from '@goparcel/contracts/backoffice';
import { Button, Input, StatusBadge } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call, type Failure } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { Facts, FormMessage, LoadFailed, Loading } from '../data/ui';
import { Decision, type DecisionInput } from './decision';
import {
  Drawer,
  DrawerHint,
  DrawerSection,
  DueChip,
  Notice,
  QueueFrame,
  QueueList,
  QueueRow,
  QueueTable,
  shortId,
  ShortId,
  SmallTable,
  useQueue,
  useReviewProblem,
} from './queue';

type Detail = Schemas['ReviewItemDetail'];
type Segment = Schemas['FallbackSegment'];

const BASE = '/routes';
const ACCEPT_REASONS = ['FALLBACK_ACCEPTABLE'] as const;
const OVERRIDE_REASONS = ['ROAD_DISTANCE_CHECKED', 'SCHEDULE_DISTANCE_CHECKED'] as const;
const CLOSE_REASONS = ['TRIP_NO_LONGER_ACTIVE'] as const;

export function RouteReview({ selected }: { selected: string | undefined }) {
  const t = useTranslations('review.routes');
  const tr = useTranslations('review');
  const ta = useTranslations('admin');
  const f = useFormat();
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);
  const { state, reload, loadMore } = useQueue((cursor) =>
    api.GET('/api/v1/admin/review-items', {
      params: {
        query: {
          type: 'ROUTE_DISTANCE_FALLBACK',
          ...(cursor === undefined ? {} : { cursor }),
        },
      },
    }),
  );
  const decided = (message: string, closed: boolean): void => {
    setNotice(message);
    reload();
    if (closed) router.replace(BASE, { scroll: false });
  };
  return (
    <QueueFrame
      title={ta('nav.routes')}
      count={
        state.kind === 'ready'
          ? t('count', { open: state.head.counts.open, overdue: state.head.counts.overdue })
          : undefined
      }
      intro={t('intro')}
      notice={notice === null ? null : <Notice>{notice}</Notice>}
      list={
        <QueueList state={state} reload={reload} loadMore={loadMore}>
          {(ready) => (
            <QueueTable
              caption={t('caption')}
              columns={[
                t('colTrip'),
                t('colSegments'),
                t('colDeparture'),
                t('colStatus'),
                t('colDue'),
              ]}
            >
              {ready.items.map((item) => (
                <QueueRow
                  key={item.id}
                  selected={item.id === selected}
                  href={`${BASE}?id=${item.id}`}
                  label={
                    <span className="flex flex-col">
                      <ShortId id={item.tripId ?? item.id} />
                      {item.facts !== null && (
                        <span className="text-small font-normal text-muted">
                          {tr(`mode.${item.facts.mode}`)} ·{' '}
                          {tr(`tripStatus.${item.facts.tripStatus}`)}
                        </span>
                      )}
                    </span>
                  }
                  cells={[
                    item.facts === null
                      ? '—'
                      : t('segmentsValue', {
                          n: item.facts.fallbackSegments.length,
                          stops: item.facts.stopCount,
                        }),
                    item.facts === null || item.facts.firstDepartureAt === null
                      ? t('noDeparture')
                      : f.dateTime(item.facts.firstDepartureAt),
                    <StatusBadge
                      key="status"
                      tone={item.status === 'OPEN' ? 'attention' : 'active'}
                    >
                      {t(`status.${item.status}`)}
                    </StatusBadge>,
                    <DueChip
                      key="due"
                      due={item.slaDueAt}
                      now={ready.loadedAt}
                      overdue={item.overdue}
                    />,
                  ]}
                />
              ))}
            </QueueTable>
          )}
        </QueueList>
      }
      detail={
        selected === undefined ? (
          <DrawerHint />
        ) : (
          <RouteDrawer key={selected} id={selected} onDecided={decided} onConflict={reload} />
        )
      }
    />
  );
}

function RouteDrawer({
  id,
  onDecided,
  onConflict,
}: {
  id: string;
  onDecided: (message: string, closed: boolean) => void;
  onConflict: () => void;
}) {
  const t = useTranslations('review.routes');
  const tr = useTranslations('review');
  const { state, reload } = useApi(
    () => api.GET('/api/v1/admin/review-items/{id}', { params: { path: { id } } }),
    [id],
  );
  if (state.kind !== 'ready') {
    return (
      <Drawer title={t('detailTitle', { trip: '…' })} closeHref={BASE}>
        {state.kind === 'error' ? (
          <LoadFailed failure={state.failure} onRetry={reload} />
        ) : (
          <Loading label={tr('loading')} rows={2} />
        )}
      </Drawer>
    );
  }
  return (
    <RouteDetail
      detail={state.data}
      onDecided={(message, closed) => {
        onDecided(message, closed);
        if (!closed) reload();
      }}
      onConflict={onConflict}
    />
  );
}

function RouteDetail({
  detail,
  onDecided,
  onConflict,
}: {
  detail: Detail;
  onDecided: (message: string, closed: boolean) => void;
  onConflict: () => void;
}) {
  const t = useTranslations('review.routes');
  const tr = useTranslations('review');
  const tc = useTranslations('common');
  const f = useFormat();
  const problemText = useReviewProblem();
  const [now] = useState(() => Date.now());
  const [taking, setTaking] = useState(false);
  const [takeFailure, setTakeFailure] = useState<Failure | null>(null);
  const { item, stops, stateEvents } = detail;
  const facts = item.facts;
  const open = item.status === 'OPEN' || item.status === 'IN_PROGRESS';
  const path = { params: { path: { id: item.id } } };

  const failed = (result: Failure): Failure => {
    if (result.problem?.code === 'STATE_CONFLICT') onConflict();
    return result;
  };

  const take = async (): Promise<void> => {
    setTaking(true);
    const result = await call(api.POST('/api/v1/admin/review-items/{id}/start', path));
    setTaking(false);
    if (result.ok) onDecided(t('taken'), false);
    else setTakeFailure(failed(result));
  };

  const accept = async (input: DecisionInput): Promise<Failure | null> => {
    const result = await call(
      api.POST('/api/v1/admin/review-items/{id}/route-distance/accept-fallback', {
        ...path,
        body: input,
      }),
    );
    if (!result.ok) return failed(result);
    onDecided(t('done.ACCEPT_FALLBACK'), true);
    return null;
  };

  const close = async (input: DecisionInput): Promise<Failure | null> => {
    const result = await call(
      api.POST('/api/v1/admin/review-items/{id}/close', { ...path, body: input }),
    );
    if (!result.ok) return failed(result);
    onDecided(t('done.CLOSE'), true);
    return null;
  };

  return (
    <Drawer title={t('detailTitle', { trip: shortId(item.tripId ?? item.id) })} closeHref={BASE}>
      <DrawerSection title={t('tripFacts')}>
        <Facts
          rows={[
            facts !== null && [t('mode'), tr(`mode.${facts.mode}`)],
            facts !== null && [t('tripStatus'), tr(`tripStatus.${facts.tripStatus}`)],
            facts !== null && [
              t('departure'),
              facts.firstDepartureAt === null
                ? t('noDeparture')
                : f.dateTime(facts.firstDepartureAt),
            ],
            [t('itemStatus'), t(`status.${item.status}`)],
            open && [
              t('due'),
              <DueChip key="due" due={item.slaDueAt} now={now} overdue={item.overdue} />,
            ],
          ]}
        />
      </DrawerSection>
      <DrawerSection title={t('segments')}>
        {facts === null || facts.fallbackSegments.length === 0 ? (
          <p className="text-body text-muted">{t('noSegments')}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {facts.fallbackSegments.map((segment) => (
              <li
                key={`${String(segment.fromSeq)}-${String(segment.toSeq)}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-border px-3 py-2"
              >
                <span className="flex flex-col">
                  <span className="font-semibold">
                    {t('segment', { from: segment.fromSeq + 1, to: segment.toSeq + 1 })}
                  </span>
                  <span className="text-small text-muted">
                    {t('segmentDistance', { km: f.km(segment.distanceM) })}
                  </span>
                </span>
                {open && (
                  <OverrideSegment
                    itemId={item.id}
                    segment={segment}
                    onDone={onDecided}
                    onFailed={failed}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </DrawerSection>
      <DrawerSection title={t('stops')}>
        <SmallTable
          caption={t('stopsCaption')}
          columns={[t('colSeq'), t('colPlace'), t('colDistance'), t('colSource')]}
          rows={stops.map((s) => [
            String(s.seq + 1),
            <ShortId key="place" id={s.placeId} />,
            s.cumDistanceM === null ? '—' : f.km(s.cumDistanceM),
            s.distanceSource === null ? (
              '—'
            ) : (
              <StatusBadge
                key="source"
                tone={s.distanceSource === 'CITY_PAIR_FALLBACK' ? 'attention' : 'neutral'}
              >
                {t(`source.${s.distanceSource}`)}
              </StatusBadge>
            ),
          ])}
        />
      </DrawerSection>
      {stateEvents.length > 0 && (
        <DrawerSection title={t('history')}>
          <ul className="flex flex-col gap-1 text-small">
            {stateEvents.map((e, i) => (
              <li key={i} className="flex flex-wrap gap-2">
                <span className="text-muted">{f.dateTime(e.createdAt)}</span>
                <span className="font-semibold">{t(`status.${e.toStatus}`)}</span>
                <span className="text-muted">{e.cause}</span>
              </li>
            ))}
          </ul>
        </DrawerSection>
      )}
      {open && (
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <FormMessage>{takeFailure === null ? null : problemText(takeFailure)}</FormMessage>
          <div className="flex flex-wrap gap-3">
            {facts !== null && facts.fallbackSegments.length > 0 && (
              <Decision
                label={t('accept')}
                variant="primary"
                title={t('acceptTitle')}
                body={t('acceptBody')}
                confirmLabel={t('accept')}
                reasons={ACCEPT_REASONS.map((r) => ({
                  value: r,
                  label: tr(`decision.approveReasons.${r}`),
                }))}
                submit={accept}
              />
            )}
            {item.status === 'OPEN' && (
              <Button
                variant="outline"
                loading={taking}
                loadingText={tc('pleaseWait')}
                onClick={() => void take()}
              >
                {t('take')}
              </Button>
            )}
            <Decision
              label={t('closeItem')}
              variant="ghost"
              title={t('closeTitle')}
              body={t('closeBody')}
              confirmLabel={t('closeItem')}
              reasons={CLOSE_REASONS.map((r) => ({
                value: r,
                label: tr(`decision.approveReasons.${r}`),
              }))}
              submit={close}
            />
          </div>
        </div>
      )}
    </Drawer>
  );
}

/** "Set distance" for one fallback segment: kilometres in, metres to the API (1 … 5,000,000 m). */
function OverrideSegment({
  itemId,
  segment,
  onDone,
  onFailed,
}: {
  itemId: string;
  segment: Segment;
  onDone: (message: string, closed: boolean) => void;
  onFailed: (failure: Failure) => Failure;
}) {
  const t = useTranslations('review.routes');
  const tr = useTranslations('review');
  const [km, setKm] = useState('');
  const [error, setError] = useState<string | undefined>();
  const from = segment.fromSeq + 1;
  const to = segment.toSeq + 1;

  const metres = (): number | null => {
    const value = Number(km.replace(',', '.'));
    if (km.trim() === '' || !Number.isFinite(value)) return null;
    const m = Math.round(value * 1000);
    return m >= 1 && m <= SEGMENT_OVERRIDE_MAX_M ? m : null;
  };

  const submit = async (input: DecisionInput): Promise<Failure | null> => {
    const distanceM = metres();
    if (distanceM === null) return null;
    const result = await call(
      api.POST('/api/v1/admin/review-items/{id}/route-distance/override', {
        params: { path: { id: itemId } },
        body: { fromSeq: segment.fromSeq, toSeq: segment.toSeq, distanceM, ...input },
      }),
    );
    if (!result.ok) return onFailed(result);
    const left = result.data.remainingFallbackSegments.length;
    const closed = result.data.status === 'CLOSED' || result.data.status === 'DECIDED';
    onDone(closed ? t('done.OVERRIDE_CLOSED') : t('done.OVERRIDE_OPEN', { n: left }), closed);
    return null;
  };

  return (
    <Decision
      label={t('override')}
      title={t('overrideTitle', { from, to })}
      body={t('overrideBody')}
      confirmLabel={t('override')}
      reasons={OVERRIDE_REASONS.map((r) => ({
        value: r,
        label: tr(`decision.approveReasons.${r}`),
      }))}
      check={() => {
        const ok = metres() !== null;
        setError(ok ? undefined : tr('errors.distanceRange'));
        return ok;
      }}
      submit={submit}
      testId={`override-${String(segment.fromSeq)}`}
    >
      <Input
        label={t('distanceKm')}
        inputMode="decimal"
        value={km}
        error={error}
        onChange={(e) => {
          setKm(e.target.value);
          setError(undefined);
        }}
      />
    </Decision>
  );
}

'use client';
// /trips/:id/handovers (App Flow §6.6; custody spec §12.2; HAND-001/002; P6-09): the Travel Partner's day of travel.
// Pickups, deliveries and returns grouped by stop and time with the sender's first name and the booking code; the cash
// to collect; "Send '30 min away'" / "Send 'Arrived'" on bus and car trips; pending-sync and claim badges from the
// server and, from this phone's offline queue, "Saved — will verify when you're back online". Car trips: "Pull over
// before using the app". Location sharing arrives with P7-06 (custody OP-19).
import { Button, EmptyState, StatusBadge } from '@goparcel/ui';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { call } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { LoadFailed, Loading, PageFrame } from '../data/ui';
import { useOfflineQueue } from './offline-queue';
import { retryable, useHandoverProblem, useIdempotencyKey } from './shared';

type Row = Schemas['TripHandovers']['items'][number];
const PAGE = { PICKUP: 'pickup', DELIVERY: 'deliver', RETURN: 'return' } as const;

export function TripHandoversScreen({ id }: { id: string }) {
  const t = useTranslations('handover.trip');
  const tl = useTranslations('handover.common');
  const f = useFormat();
  const { state, reload } = useApi(
    () => api.GET('/api/v1/trips/{id}/handovers', { params: { path: { id } } }),
    [id],
  );
  // Every delivery's waiting actions on this phone (no delivery filter on this page).
  const queue = useOfflineQueue(api, undefined, {});

  const body = (() => {
    if (state.kind === 'loading') return <Loading label={tl('loading')} />;
    if (state.kind === 'error') return <LoadFailed failure={state.failure} onRetry={reload} />;
    const { items, tripMode } = state.data;
    if (items.length === 0)
      return <EmptyState title={t('emptyTitle')}>{t('emptyBody')}</EmptyState>;
    const groups: { key: string; stopName: string; time: string | null; rows: Row[] }[] = [];
    for (const row of items) {
      const key = `${row.stopId}|${row.stopTime ?? ''}`;
      const last = groups.at(-1);
      if (last?.key === key) last.rows.push(row);
      else groups.push({ key, stopName: row.stopName, time: row.stopTime, rows: [row] });
    }
    return (
      <>
        {tripMode === 'CAR' && (
          <p className="flex items-center gap-2 rounded-control bg-warning-light px-4 py-3 text-body font-semibold text-warning-text">
            <TriangleAlert aria-hidden="true" className="size-5 shrink-0" />
            {tl('pullOver')}
          </p>
        )}
        {groups.map((g) => (
          <section key={g.key} aria-labelledby={`stop-${g.key}`} className="flex flex-col gap-3">
            <h2 id={`stop-${g.key}`} className="text-h3">
              {g.stopName}
              {g.time !== null && (
                <span className="ml-2 text-body font-normal text-muted tabular-nums">
                  {f.dateTime(g.time)}
                </span>
              )}
            </h2>
            <ul className="flex flex-col gap-3">
              {g.rows.map((row) => (
                <HandoverRow
                  key={`${row.deliveryId}:${row.stage}`}
                  row={row}
                  approach={tripMode !== 'TRAIN'}
                  savedOffline={queue.pending.some(
                    (e) => e.deliveryId === row.deliveryId && e.stage === row.stage,
                  )}
                />
              ))}
            </ul>
          </section>
        ))}
      </>
    );
  })();

  return (
    <PageFrame title={t('title')} intro={t('intro')}>
      {body}
    </PageFrame>
  );
}

function HandoverRow({
  row,
  approach,
  savedOffline,
}: {
  row: Row;
  approach: boolean;
  savedOffline: boolean;
}) {
  const t = useTranslations('handover.trip');
  const tl = useTranslations('handover.common');
  const f = useFormat();
  const done = row.verifiedAt !== null;
  const name = row.sender.firstName ?? tl('theSender');
  return (
    <li className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="text-body font-semibold">{t(`stage.${row.stage}`, { name })}</span>
          <span className="text-small text-muted">
            {tl('bookingCode', { code: row.shortCode })}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {done ? (
            <StatusBadge tone="success">{t('done')}</StatusBadge>
          ) : row.live ? (
            <StatusBadge tone="active">{t('now')}</StatusBadge>
          ) : (
            <StatusBadge tone="neutral">{t('later')}</StatusBadge>
          )}
          {row.badges.map((b) => (
            <StatusBadge key={b} tone={b === 'CLAIMED' ? 'active' : 'attention'}>
              {t(`badge.${b}`)}
            </StatusBadge>
          ))}
          {savedOffline && <StatusBadge tone="attention">{t('savedOffline')}</StatusBadge>}
        </div>
      </div>
      {row.cashAmountPaise !== null && !done && (
        <p className="text-body font-semibold text-dark">
          {t('collect', { amount: f.money(row.cashAmountPaise) })}
        </p>
      )}
      {row.live && !done && (
        <>
          {approach && <Approach row={row} />}
          <Link
            href={`/deliveries/${row.deliveryId}/${PAGE[row.stage]}`}
            className="press flex min-h-12 items-center justify-between rounded-control bg-primary px-4 text-body font-semibold text-white"
          >
            {t(`open.${row.stage}`)}
            <ChevronRight aria-hidden="true" className="size-5" />
          </Link>
        </>
      )}
    </li>
  );
}

/** "Send '30 min away'" / "Send 'Arrived'" (bus and car, HAND-002): each once per stage. */
function Approach({ row }: { row: Row }) {
  const t = useTranslations('handover.trip');
  const problem = useHandoverProblem();
  const idem = useIdempotencyKey();
  const [sent, setSent] = useState({
    THIRTY_MIN: row.approach30At !== null,
    ARRIVED: row.arrivedAt !== null,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const send = async (kind: 'THIRTY_MIN' | 'ARRIVED') => {
    setBusy(kind);
    setError(null);
    const result = await call(
      api.POST('/api/v1/deliveries/{id}/approach', {
        params: { path: { id: row.deliveryId } },
        headers: { 'Idempotency-Key': idem.key() },
        body: { stage: row.stage, kind },
      }),
    );
    setBusy(null);
    if (result.ok) {
      idem.done();
      setSent((s) => ({ ...s, [kind]: true }));
      return;
    }
    if (!retryable(result)) idem.done();
    setError(problem(result));
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">
        {(['THIRTY_MIN', 'ARRIVED'] as const).map((kind) => (
          <Button
            key={kind}
            variant="outline"
            disabled={sent[kind] || busy !== null}
            loading={busy === kind}
            loadingText={t('sending')}
            onClick={() => void send(kind)}
          >
            {sent[kind] ? t(`sent.${kind}`) : t(`send.${kind}`)}
          </Button>
        ))}
      </div>
      {error !== null && (
        <p role="alert" className="text-body text-danger-text">
          {error}
        </p>
      )}
    </div>
  );
}

'use client';
// Count and age chip of a review-queue tile on the console dashboard (ADMIN-002, Design Brief W17 dashboard variant)
// for the queues whose list answers counts (backoffice spec §11.1): KYC `{ inReview, overdue }`, tickets
// `{ pending }`, route distance `{ open, overdue }`. One item is read for the oldest age (the head of KYC and ticket
// lists is the oldest; the route list puts overdue items first, so its chip shows the overdue count). A failed read
// (e.g. a role without the queue's command) keeps the "—" of the other tiles.
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { call } from '../auth/call';
import { api } from '../auth/client';
import { useAge } from './queue';

export type CountedQueue = 'kyc' | 'tickets' | 'routes';

interface Summary {
  readonly count: number;
  readonly overdue: number;
  /** Age of the oldest item in milliseconds, when the queue is not empty. */
  readonly oldestMs: number | null;
}

async function summary(queue: CountedQueue): Promise<Summary | null> {
  const now = Date.now();
  const query = { limit: 1 };
  if (queue === 'tickets') {
    const r = await call(api.GET('/api/v1/admin/tickets', { params: { query } }));
    if (!r.ok) return null;
    const head = r.data.items[0];
    return {
      count: r.data.counts.pending,
      overdue: 0,
      oldestMs: head === undefined ? null : head.ageSeconds * 1000,
    };
  }
  if (queue === 'kyc') {
    const r = await call(api.GET('/api/v1/admin/kyc/reviews', { params: { query } }));
    if (!r.ok) return null;
    const head = r.data.items[0];
    return {
      count: r.data.counts.inReview,
      overdue: r.data.counts.overdue,
      oldestMs: head === undefined ? null : now - Date.parse(head.inReviewSince),
    };
  }
  const r = await call(
    api.GET('/api/v1/admin/review-items', {
      params: { query: { ...query, type: 'ROUTE_DISTANCE_FALLBACK' } },
    }),
  );
  if (!r.ok) return null;
  const head = r.data.items[0];
  return {
    count: r.data.counts.open,
    overdue: r.data.counts.overdue,
    oldestMs: head === undefined ? null : now - Date.parse(head.createdAt),
  };
}

export function QueueCount({ queue }: { queue: CountedQueue }) {
  const t = useTranslations('review');
  const ta = useTranslations('admin');
  const age = useAge();
  const [state, setState] = useState<Summary | null | 'loading'>('loading');
  useEffect(() => {
    let live = true;
    void summary(queue).then((s) => {
      if (live) setState(s);
    });
    return () => {
      live = false;
    };
  }, [queue]);

  if (state === 'loading' || state === null) {
    return (
      <span className="flex items-baseline justify-between gap-2">
        <span
          className="text-amount text-dark"
          aria-label={state === null ? t('dashboard.unavailable') : t('dashboard.loading')}
        >
          —
        </span>
        <span className="rounded-control bg-border px-2 py-0.5 text-small text-dark">
          {state === null ? ta('noData') : t('loading')}
        </span>
      </span>
    );
  }
  const chip =
    state.overdue > 0
      ? t('overdueCount', { n: state.overdue })
      : state.oldestMs !== null
        ? t('oldest', { age: age(state.oldestMs) })
        : t('nothingWaiting');
  return (
    <span className="flex items-baseline justify-between gap-2">
      <span className="text-amount text-dark tabular-nums" data-testid={`tile-count-${queue}`}>
        {state.count}
      </span>
      <span
        className={
          state.overdue > 0
            ? 'rounded-control bg-danger-light px-2 py-0.5 text-small text-danger-text'
            : 'rounded-control bg-border px-2 py-0.5 text-small text-dark'
        }
      >
        {chip}
      </span>
    </span>
  );
}

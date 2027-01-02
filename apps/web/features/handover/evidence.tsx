'use client';
// /deliveries/:id/evidence (custody spec §9.4, §12.2; HAND-007; P6-09): the photos of the delivery the viewer may see
// (sender: all; traveler: their own handover photos), through short-lived signed URLs (≤ 5 min). Images load lazily
// (mobile data); "Refresh photos" asks for new links once they expire. The photos come from the object store, which the
// page's CSP allows (STORAGE_ORIGIN); nothing is cached by the service worker.
import { Button, EmptyState, StatusBadge } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { api, type Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { LoadFailed, Loading, PageFrame } from '../data/ui';

type Item = Schemas['EvidenceItem'];
const ORDER = [
  'PACK_CONTENTS',
  'PACK_SEALED',
  'PICKUP',
  'DELIVERY',
  'RETURN',
  'MISMATCH',
  'EXCEPTION',
  'DISPUTE',
];

export function EvidenceScreen({ id }: { id: string }) {
  const t = useTranslations('handover.evidence');
  const tl = useTranslations('handover.common');
  const f = useFormat();
  const { state, reload } = useApi(
    () => api.GET('/api/v1/deliveries/{id}/evidence', { params: { path: { id } } }),
    [id],
  );
  const body =
    state.kind === 'loading' ? (
      <Loading label={tl('loading')} />
    ) : state.kind === 'error' ? (
      <LoadFailed failure={state.failure} onRetry={reload} />
    ) : state.data.items.length === 0 ? (
      <EmptyState title={t('emptyTitle')}>{t('emptyBody')}</EmptyState>
    ) : (
      <>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-small text-muted">{t('linkNote')}</p>
          <Button variant="outline" onClick={reload}>
            {t('refresh')}
          </Button>
        </div>
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {[...state.data.items]
            .sort((a, b) => ORDER.indexOf(a.stage) - ORDER.indexOf(b.stage))
            .map((item: Item) => (
              <li
                key={item.evidenceId}
                className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-body font-semibold">{t(`stage.${item.stage}`)}</span>
                  {item.status !== 'STORED' && (
                    <StatusBadge tone={item.status === 'PENDING' ? 'attention' : 'problem'}>
                      {t(`status.${item.status}`)}
                    </StatusBadge>
                  )}
                </div>
                {item.status === 'STORED' && (
                  // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL, never optimised or cached
                  <img
                    src={item.url}
                    alt={t('photoAlt', { stage: t(`stage.${item.stage}`) })}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="aspect-[3/4] w-full rounded-control bg-bg object-cover"
                  />
                )}
                {item.capturedAt !== null && (
                  <span className="text-small text-muted">
                    {t('takenAt', { time: f.dateTime(item.capturedAt) })}
                  </span>
                )}
              </li>
            ))}
        </ul>
      </>
    );
  return (
    <PageFrame title={t('title')} intro={t('intro')}>
      {body}
    </PageFrame>
  );
}

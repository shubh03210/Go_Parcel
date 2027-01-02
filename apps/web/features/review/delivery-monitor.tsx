'use client';
// /deliveries on the admin host (App Flow §11.1 "Deliveries monitor"; custody spec §13, §9.4, §9.6; P6-09a backend,
// P6-09 screen): six views — today, overdue, pending sync, handover claims, exceptions and lockouts, early deliveries —
// each a keyset-paged list, oldest problem first ("Load more"). Rows carry ids, codes, times and flags only (no names or
// phones). Opening a row reads the detail, which is audited (`DELIVERY_VIEW`): rounds, claims, state and custody events,
// pending-sync reports, evidence metadata, review items and support cases. A photo opens only with a reason (BR-15;
// logged), in a new tab for five minutes; the signed evidence export needs a reason too (O, SA).
import { Button, Select, StatusBadge } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import { call, type Failure } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { Facts, LoadFailed, Loading } from '../data/ui';
import {
  Drawer,
  DrawerHint,
  DrawerSection,
  ImageLink,
  QueueFrame,
  QueueList,
  QueueRow,
  QueueTable,
  ShortId,
  SmallTable,
  useQueue,
  useReviewProblem,
} from './queue';
import { MONITOR_VIEWS, type MonitorView } from './monitor-views';

type Row = Schemas['DeliveryMonitorRow'];
type Detail = Schemas['DeliveryMonitorDetail'];
const REASONS = [
  'DISPUTE',
  'SUPPORT_CASE',
  'REVIEW_ITEM',
  'CUSTODY_RESOLUTION',
  'LEGAL',
  'INTEGRITY',
] as const;
type Reason = (typeof REASONS)[number];

const BASE = '/deliveries';
const href = (view: MonitorView, id?: string): string =>
  `${BASE}?view=${view}${id === undefined ? '' : `&id=${id}`}`;

export function DeliveryMonitor({
  view,
  selected,
}: {
  view: MonitorView;
  selected: string | undefined;
}) {
  const t = useTranslations('review.deliveries');
  const ta = useTranslations('admin');
  const f = useFormat();
  const { state, reload, loadMore } = useQueue((cursor) =>
    api.GET('/api/v1/admin/deliveries', {
      params: { query: { view, ...(cursor === undefined ? {} : { cursor }) } },
    }),
  );
  return (
    <QueueFrame
      title={ta('nav.deliveries')}
      intro={t('intro')}
      count={
        state.kind === 'ready'
          ? t('asOf', { time: f.dateTime(state.head.asOf), n: state.items.length })
          : undefined
      }
      tabs={
        <nav aria-label={t('viewsLabel')} className="flex flex-wrap gap-2">
          {MONITOR_VIEWS.map((v) => (
            <Link
              key={v}
              href={href(v)}
              scroll={false}
              aria-current={v === view ? 'page' : undefined}
              className={
                v === view
                  ? 'press min-h-11 rounded-control border border-primary bg-primary-light px-4 py-2.5 text-body font-semibold text-primary'
                  : 'press min-h-11 rounded-control border border-border bg-surface px-4 py-2.5 text-body font-semibold text-dark hover:bg-bg'
              }
            >
              {t(`view.${v}`)}
            </Link>
          ))}
        </nav>
      }
      list={
        <QueueList state={state} reload={reload} loadMore={loadMore}>
          {(ready) => (
            <QueueTable
              caption={t(`view.${view}`)}
              columns={[
                t('colBooking'),
                t('colStatus'),
                t('colExpected'),
                t('colFlags'),
                t('colOpen'),
              ]}
            >
              {ready.items.map((row: Row) => (
                <QueueRow
                  key={row.deliveryId}
                  selected={row.deliveryId === selected}
                  href={href(view, row.deliveryId)}
                  label={
                    <span className="flex flex-col">
                      <span>{row.shortCode ?? '—'}</span>
                      <span className="text-small font-normal text-muted">
                        {row.tripMode === null ? '—' : t(`mode.${row.tripMode}`)} ·{' '}
                        {row.paymentMethod === null ? '—' : t(`payment.${row.paymentMethod}`)}
                      </span>
                    </span>
                  }
                  cells={[
                    <StatusBadge key="s" tone={row.status === 'EXCEPTION' ? 'problem' : 'active'}>
                      {t(`status.${row.status}`)}
                    </StatusBadge>,
                    f.dateTime(row.expectedArrivalAt),
                    <span key="f" className="flex flex-wrap gap-1">
                      {row.flags.length === 0
                        ? '—'
                        : row.flags.map((flag) => (
                            <StatusBadge
                              key={flag}
                              tone={flag === 'CLAIMED' ? 'active' : 'attention'}
                            >
                              {t(`flag.${flag}`)}
                            </StatusBadge>
                          ))}
                    </span>,
                    t('openItems', {
                      items: row.openReviewItems.length,
                      cases: row.supportCases.open,
                    }),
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
          <DeliveryDrawer key={selected} id={selected} closeHref={href(view)} />
        )
      }
    />
  );
}

function DeliveryDrawer({ id, closeHref }: { id: string; closeHref: string }) {
  const t = useTranslations('review.deliveries');
  const tr = useTranslations('review');
  const f = useFormat();
  const { state, reload } = useApi(
    () => api.GET('/api/v1/admin/deliveries/{id}', { params: { path: { id } } }),
    [id],
  );
  if (state.kind === 'loading') return <Loading label={tr('loading')} rows={2} />;
  if (state.kind === 'error') return <LoadFailed failure={state.failure} onRetry={reload} />;
  const d: Detail = state.data;
  const row = d.delivery;
  const at = (iso: string | null) => (iso === null ? '—' : f.dateTime(iso));
  return (
    <Drawer
      title={t('detailTitle', { code: row.shortCode ?? id.slice(0, 8) })}
      closeHref={closeHref}
    >
      <Facts
        rows={[
          [t('delivery'), <ShortId key="d" id={row.deliveryId} />],
          [t('booking'), <ShortId key="b" id={row.bookingId} />],
          [t('colStatus'), t(`status.${row.status}`)],
          row.exceptionCause !== null && [t('cause'), row.exceptionCause],
          [t('colExpected'), at(row.expectedArrivalAt)],
          [t('terminal'), at(row.terminalAt)],
        ]}
      />
      <DrawerSection title={t('rounds')}>
        <SmallTable
          caption={t('rounds')}
          columns={[
            t('stage'),
            t('window'),
            t('syncDue'),
            t('verified'),
            t('claimed'),
            t('attempts'),
          ]}
          rows={d.rounds.map((r) => [
            `${t(`stageName.${r.stage}`)} ${String(r.round)}`,
            at(r.windowStartsAt),
            at(r.syncDueAt),
            r.verifiedAt === null ? '—' : `${at(r.verifiedAt)} (${r.verifiedBySide ?? '—'})`,
            at(r.claimedAt),
            r.lockedAt === null ? String(r.attempts) : t('locked', { n: r.attempts }),
          ])}
        />
      </DrawerSection>
      {d.claims.length > 0 && (
        <DrawerSection title={t('claims')}>
          <SmallTable
            caption={t('claims')}
            columns={[t('stage'), t('party'), t('claimed'), t('received')]}
            rows={d.claims.map((c) => [
              t(`stageName.${c.stage}`),
              c.party,
              at(c.claimedAt),
              at(c.receivedAt),
            ])}
          />
        </DrawerSection>
      )}
      {d.pendingReports.length > 0 && (
        <DrawerSection title={t('pendingReports')}>
          <SmallTable
            caption={t('pendingReports')}
            columns={[t('type'), t('colStatus'), t('applyAt')]}
            rows={d.pendingReports.map((p) => [
              p.type,
              p.deferred ? t('deferred') : p.status,
              at(p.applyAt),
            ])}
          />
        </DrawerSection>
      )}
      <DrawerSection title={t('events')}>
        <SmallTable
          caption={t('events')}
          columns={[t('time'), t('change'), t('actor')]}
          rows={[
            ...d.stateEvents.map((e) => ({
              at: e.at,
              cells: [at(e.at), `${e.fromStatus ?? '—'} → ${e.toStatus} (${e.cause})`, e.actorType],
            })),
            ...d.custodyEvents.map((e) => ({ at: e.at, cells: [at(e.at), e.type, e.actorType] })),
          ]
            .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
            .map((e) => e.cells)}
        />
      </DrawerSection>
      <DrawerSection title={t('evidence')}>
        {d.evidence.length === 0 ? (
          <p className="text-body text-muted">{tr('none')}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {d.evidence.map((e) => (
              <li
                key={e.id}
                className="flex flex-col gap-1 border-b border-border pb-3 last:border-0"
              >
                <span className="text-body font-semibold">
                  {t(`evidenceStage.${e.stage}`)} · {t(`evidenceStatus.${e.status}`)}
                </span>
                <span className="text-small text-muted">
                  {t('uploadedBy', {
                    actor: e.uploadedByActorType,
                    time: at(e.uploadedAt ?? e.capturedAt),
                  })}
                </span>
                {e.status !== 'PENDING' && (
                  <PhotoView deliveryId={row.deliveryId} evidenceId={e.id} />
                )}
              </li>
            ))}
          </ul>
        )}
        {d.evidence.some((e) => e.status === 'STORED') && (
          <EvidenceExport deliveryId={row.deliveryId} />
        )}
      </DrawerSection>
      <DrawerSection title={t('reviewItems')}>
        {d.reviewItems.length === 0 ? (
          <p className="text-body text-muted">{tr('none')}</p>
        ) : (
          <SmallTable
            caption={t('reviewItems')}
            columns={[t('type'), t('colStatus'), t('due')]}
            rows={d.reviewItems.map((i) => [i.type, i.status, at(i.slaDueAt)])}
          />
        )}
      </DrawerSection>
      <DrawerSection title={t('supportCases')}>
        {d.supportCases.length === 0 ? (
          <p className="text-body text-muted">{tr('none')}</p>
        ) : (
          <SmallTable
            caption={t('supportCases')}
            columns={[t('category'), t('colStatus'), t('time')]}
            rows={d.supportCases.map((c) => [c.category, c.status, at(c.createdAt)])}
          />
        )}
      </DrawerSection>
    </Drawer>
  );
}

/** A reason picker and a button; `run` does the audited call. */
function WithReason({
  label,
  run,
  result,
}: {
  label: string;
  run: (reason: Reason) => Promise<Failure | null>;
  result: ReactNode;
}) {
  const t = useTranslations('review.deliveries');
  const problem = useReviewProblem();
  const [reason, setReason] = useState<Reason | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <Select
        label={t('reason')}
        value={reason}
        onChange={(e) => {
          setReason(e.target.value as Reason | '');
        }}
      >
        <option value="">{t('chooseReason')}</option>
        {REASONS.map((r) => (
          <option key={r} value={r}>
            {t(`reasonCode.${r}`)}
          </option>
        ))}
      </Select>
      <Button
        variant="outline"
        disabled={reason === ''}
        loading={busy}
        loadingText={t('opening')}
        onClick={() => {
          if (reason === '') return;
          setBusy(true);
          setError(null);
          void run(reason).then((failure) => {
            setBusy(false);
            setError(failure === null ? null : problem(failure));
          });
        }}
      >
        {label}
      </Button>
      {error !== null && (
        <p role="alert" className="text-body text-danger-text">
          {error}
        </p>
      )}
      {result}
    </div>
  );
}

function PhotoView({ deliveryId, evidenceId }: { deliveryId: string; evidenceId: string }) {
  const t = useTranslations('review.deliveries');
  const [url, setUrl] = useState<string | null>(null);
  return (
    <WithReason
      label={t('viewPhoto')}
      run={async (reasonCode) => {
        const result = await call(
          api.POST('/api/v1/admin/deliveries/{id}/evidence/{eid}/view', {
            params: { path: { id: deliveryId, eid: evidenceId } },
            body: { reasonCode },
          }),
        );
        if (!result.ok) return result;
        setUrl(result.data.url);
        return null;
      }}
      result={url === null ? null : <ImageLink href={url} label={t('photo')} />}
    />
  );
}

function EvidenceExport({ deliveryId }: { deliveryId: string }) {
  const t = useTranslations('review.deliveries');
  const [url, setUrl] = useState<string | null>(null);
  return (
    <div className="mt-3 border-t border-border pt-3">
      <WithReason
        label={t('export')}
        run={async (reasonCode) => {
          const result = await call(
            api.POST('/api/v1/admin/deliveries/{id}/evidence-export', {
              params: { path: { id: deliveryId } },
              body: { reasonCode },
            }),
          );
          if (!result.ok) return result;
          setUrl(result.data.downloadUrl);
          return null;
        }}
        result={
          url === null ? null : (
            <a
              href={url}
              target="_blank"
              rel="noreferrer noopener"
              className="text-body font-semibold text-primary underline underline-offset-2"
            >
              {t('download')}
            </a>
          )
        }
      />
    </div>
  );
}

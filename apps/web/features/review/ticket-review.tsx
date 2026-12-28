'use client';
// /admin/tickets (App Flow §11.1–§11.2; backoffice spec §7; TRIP-002; Design Brief W17): tickets the reader could not
// confirm, oldest first, with the reader's checks (never the PNR or a name). Opening one reads the detail — the
// PNR read is logged by network (`PNR_VIEW`, D-07) — and shows the trip facts, what the reader found, the KYC name
// check result and a 5-minute link to the image. Decisions (O, SA ⚠): Approve (→ the trip is published after its
// publish checks), Reject, Ask for a new ticket (→ the trip goes back to draft; the Travel Partner is told).
import { TICKET_REJECT_REASONS } from '@goparcel/contracts/network';
import { StatusBadge } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { call, type Failure } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { Facts, LoadFailed, Loading } from '../data/ui';
import { Decision, type DecisionInput } from './decision';
import {
  Drawer,
  DrawerHint,
  DrawerSection,
  ImageLink,
  Masked,
  Notice,
  QueueFrame,
  QueueList,
  QueueRow,
  QueueTable,
  shortId,
  ShortId,
  useAge,
  useQueue,
} from './queue';

type Pending = Schemas['PendingTicket'];
type Review = Schemas['TicketReview'];
type Hints = NonNullable<Pending['hints']>;

const BASE = '/tickets';
/** Approve reason codes (`STAFF_REASON_CODE`); fixed, never free text. */
const APPROVE_REASONS = ['TICKET_MATCHES_TRIP', 'OCR_MISREAD_CHECKED'] as const;

export function TicketReview({ selected }: { selected: string | undefined }) {
  const t = useTranslations('review.tickets');
  const tr = useTranslations('review');
  const ta = useTranslations('admin');
  const age = useAge();
  const f = useFormat();
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);
  const { state, reload, loadMore } = useQueue((cursor) =>
    api.GET('/api/v1/admin/tickets', { params: { query: cursor === undefined ? {} : { cursor } } }),
  );

  const decided = (message: string): void => {
    setNotice(message);
    reload();
    router.replace(BASE, { scroll: false });
  };

  return (
    <QueueFrame
      title={ta('nav.tickets')}
      count={state.kind === 'ready' ? t('count', { n: state.head.counts.pending }) : undefined}
      intro={t('intro')}
      notice={notice === null ? null : <Notice>{notice}</Notice>}
      list={
        <QueueList state={state} reload={reload} loadMore={loadMore}>
          {(ready) => (
            <QueueTable
              caption={t('caption')}
              columns={[t('colTrip'), t('colTravel'), t('colChecks'), t('colWaiting')]}
            >
              {ready.items.map((item) => (
                <QueueRow
                  key={item.proofId}
                  selected={item.proofId === selected}
                  href={`${BASE}?id=${item.proofId}`}
                  label={<ShortId id={item.tripId} />}
                  cells={[
                    <span key="travel" className="flex flex-col">
                      <span>
                        {tr(`mode.${item.mode}`)} · {item.trainNumber ?? t('noNumber')}
                      </span>
                      <span className="text-small text-muted">
                        {item.travelDate === null ? t('noDate') : f.date(item.travelDate)}
                      </span>
                    </span>,
                    <HintBadges key="hints" hints={item.hints} ocr={item.ocrStatus} />,
                    age(item.ageSeconds * 1000),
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
          <TicketDrawer key={selected} proofId={selected} onDecided={decided} onConflict={reload} />
        )
      }
    />
  );
}

function HintBadges({ hints, ocr }: { hints: Hints | null; ocr: Pending['ocrStatus'] }) {
  const t = useTranslations('review.tickets');
  if (hints === null) {
    return <StatusBadge tone="attention">{t(`ocr.${ocr}`)}</StatusBadge>;
  }
  const checks: [string, boolean | null][] = [
    [t('hint.name'), hints.nameMatch === 'MATCH'],
    [t('hint.date'), hints.dateMatch],
    [t('hint.number'), hints.numberMatch],
    [t('hint.route'), hints.routeMatch],
  ];
  return (
    <span className="flex flex-wrap gap-1.5">
      {checks
        .filter((c): c is [string, boolean] => c[1] !== null)
        .map(([label, ok]) => (
          <StatusBadge key={label} tone={ok ? 'success' : 'problem'}>
            {ok ? t('hint.match', { label }) : t('hint.mismatch', { label })}
          </StatusBadge>
        ))}
      {!hints.confident && <StatusBadge tone="attention">{t('hint.lowConfidence')}</StatusBadge>}
    </span>
  );
}

function TicketDrawer({
  proofId,
  onDecided,
  onConflict,
}: {
  proofId: string;
  onDecided: (message: string) => void;
  onConflict: () => void;
}) {
  const t = useTranslations('review.tickets');
  const tr = useTranslations('review');
  const { state, reload } = useApi(
    () => api.GET('/api/v1/admin/tickets/{proofId}', { params: { path: { proofId } } }),
    [proofId],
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
  return <TicketDetail ticket={state.data} onDecided={onDecided} onConflict={onConflict} />;
}

function TicketDetail({
  ticket,
  onDecided,
  onConflict,
}: {
  ticket: Review;
  onDecided: (message: string) => void;
  onConflict: () => void;
}) {
  const t = useTranslations('review.tickets');
  const tr = useTranslations('review');
  const f = useFormat();
  const path = { params: { path: { proofId: ticket.proofId } } };

  const decide = async (
    kind: 'APPROVE' | 'REJECT' | 'ASK_REUPLOAD',
    input: DecisionInput,
  ): Promise<Failure | null> => {
    const result = await call(
      kind === 'APPROVE'
        ? api.POST('/api/v1/admin/tickets/{proofId}/approve', { ...path, body: input })
        : api.POST(
            kind === 'REJECT'
              ? '/api/v1/admin/tickets/{proofId}/reject'
              : '/api/v1/admin/tickets/{proofId}/request-reupload',
            { ...path, body: input as Schemas['TicketRejectRequest'] },
          ),
    );
    if (!result.ok) {
      if (result.problem?.code === 'STATE_CONFLICT') onConflict();
      return result;
    }
    onDecided(t(`done.${kind}`, { status: tr(`tripStatus.${result.data.tripStatus}`) }));
    return null;
  };

  const rejectReasons = TICKET_REJECT_REASONS.map((r) => ({
    value: r,
    label: t(`rejectReasons.${r}`),
  }));
  const ocr = ticket.ocr;
  const facts: (readonly [string, ReactNode] | false)[] = [
    [t('mode'), tr(`mode.${ticket.mode}`)],
    [t('tripStatus'), tr(`tripStatus.${ticket.tripStatus}`)],
    [t('trainNumber'), ticket.trainNumber ?? t('noNumber')],
    [t('travelDate'), ticket.travelDate === null ? t('noDate') : f.date(ticket.travelDate)],
    [
      t('from'),
      ticket.originPlaceId === null ? tr('unknown') : <ShortId id={ticket.originPlaceId} />,
    ],
    [
      t('to'),
      ticket.destinationPlaceId === null ? (
        tr('unknown')
      ) : (
        <ShortId id={ticket.destinationPlaceId} />
      ),
    ],
    [t('submitted'), f.dateTime(ticket.submittedAt)],
    [t('pnr'), ticket.pnr === null ? t('noPnr') : <Masked value={ticket.pnr} label={t('pnr')} />],
  ];

  return (
    <Drawer title={t('detailTitle', { trip: shortId(ticket.tripId) })} closeHref={BASE}>
      <DrawerSection title={t('tripFacts')}>
        <Facts rows={facts} />
      </DrawerSection>
      <DrawerSection title={t('readFacts')}>
        <p>
          <StatusBadge tone={ticket.ocrStatus === 'DONE' ? 'neutral' : 'attention'}>
            {t(`ocr.${ticket.ocrStatus}`)}
          </StatusBadge>
        </p>
        {ocr === null ? (
          <p className="text-body text-muted">{t('noOcr')}</p>
        ) : (
          <Facts
            rows={[
              [t('confidence'), `${String(Math.round(ocr.confidence * 100))}%`],
              [t('ocrName'), ocr.name ?? tr('none')],
              [t('ocrDate'), ocr.date ?? tr('none')],
              [t('ocrNumber'), ocr.number ?? tr('none')],
              [t('ocrOrigin'), ocr.origin ?? tr('none')],
              [t('ocrDestination'), ocr.destination ?? tr('none')],
            ]}
          />
        )}
        {ticket.hints !== null && (
          <Facts rows={[[t('nameCheck'), t(`nameMatch.${ticket.hints.nameMatch}`)]]} />
        )}
        <HintBadges hints={ticket.hints} ocr={ticket.ocrStatus} />
        <ImageLink href={ticket.downloadUrl} label={t('image')} />
      </DrawerSection>
      <div className="flex flex-wrap gap-3 border-t border-border pt-4">
        <Decision
          label={t('approve')}
          variant="primary"
          title={t('approveTitle')}
          body={t('approveBody')}
          confirmLabel={t('approve')}
          reasons={APPROVE_REASONS.map((r) => ({
            value: r,
            label: tr(`decision.approveReasons.${r}`),
          }))}
          submit={(input) => decide('APPROVE', input)}
        />
        <Decision
          label={t('reupload')}
          title={t('reuploadTitle')}
          body={t('reuploadBody')}
          confirmLabel={t('reupload')}
          reasons={rejectReasons}
          submit={(input) => decide('ASK_REUPLOAD', input)}
        />
        <Decision
          label={t('reject')}
          variant="danger"
          title={t('rejectTitle')}
          body={t('rejectBody')}
          confirmLabel={t('reject')}
          confirmVariant="danger"
          reasons={rejectReasons}
          submit={(input) => decide('REJECT', input)}
        />
      </div>
    </Drawer>
  );
}

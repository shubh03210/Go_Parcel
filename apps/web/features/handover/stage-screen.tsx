'use client';
// /deliveries/:id/pickup, /deliver and /return (App Flow §5.4, §5.6, §6.7, §6.8; custody spec §12.2; HAND-004/006/010;
// P6-09). One screen per stage for both parties, built for one hand in a station or at a bus door: large targets, the
// code step first, and nothing claims success before the server answered (custody spec §12.1).
// - Sender (PICKUP, RETURN): where and when (seat or meeting point after the reveal), cash to pay, "Show my code"
//   (default) / "Enter their code instead", "Get new codes" after a lockout, "Handed over — waiting for network",
//   "Travel Partner didn't come" from the scheduled time.
// - Traveler (all stages): checklist (pickup), "Cash ₹X received" before the code (OP-3), "Enter their code" (default)
//   / "Show my code", the claim, "Sender did not come" / "Recipient not here", then the handover photo.
// Hidden until their backend exists (custody OP-19): decline at pickup (P7-02), recipient refused, "I missed the
// handover", the return plan (P7-03), call, quick message and location (P7-06); "That's not right" (cash dispute, P8-03).
import { Card, EmptyState } from '@goparcel/ui';
import { TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useState } from 'react';
import { call } from '../auth/call';
import { api } from '../auth/client';
import { Checkbox, LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import { CashReceived, HandoverClaim, NoShow, PayCash } from './actions';
import { CameraCapture } from './camera';
import { CodeStep, type RegenerateCalls } from './code-entry';
import { type OfflineQueue, type QueueOutcome, useReadAgainWhenSettled } from './offline-queue';
import { PhotoUploads } from './photos';
import {
  BackToBooking,
  BigLink,
  type DeliveryStage,
  type DeliveryView,
  Done,
  failureOf,
  LIVE_STATUS,
  type Stage,
  StageFacts,
  stageOf,
  useCounterpartName,
  useHandoverProblem,
} from './shared';
import { useDelivery, usePartyQueue } from './use-delivery';

const ROUTE = { PICKUP: 'pickup', DELIVERY: 'deliver', RETURN: 'return-handover' } as const;
const KEY = { PICKUP: 'pickup', DELIVERY: 'deliver', RETURN: 'return' } as const;

/** Re-renders every 30 s, for the buttons that appear at the handover's scheduled time. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

export function StageScreen({ id, stage }: { id: string; stage: Stage }) {
  const t = useTranslations(`handover.${KEY[stage]}`);
  const tl = useTranslations('handover.common');
  const { state, reload } = useDelivery(id);
  const view = state.kind === 'ready' ? state.data : undefined;
  const queue = usePartyQueue(id, view, state.kind === 'error');
  useReadAgainWhenSettled(queue.settled, reload);
  if (state.kind === 'loading') {
    return (
      <PageFrame title={t('title')}>
        <Loading label={tl('loading')} />
      </PageFrame>
    );
  }
  if (state.kind === 'error') {
    return (
      <PageFrame title={t('title')}>
        <LoadFailed failure={state.failure} onRetry={reload} />
      </PageFrame>
    );
  }
  return <StageBody view={state.data} stage={stage} queue={queue} reload={reload} />;
}

function StageBody({
  view,
  stage,
  queue,
  reload,
}: {
  view: DeliveryView;
  stage: Stage;
  queue: OfflineQueue;
  reload: () => void;
}) {
  const t = useTranslations(`handover.${KEY[stage]}`);
  const tl = useTranslations('handover.common');
  const name = useCounterpartName(view);
  const round = stageOf(view, stage);
  const [verified, setVerified] = useState(false);
  const traveler = view.role === 'TRAVELER';
  const frame = (children: ReactNode) => (
    <PageFrame title={t('title')} intro={tl('bookingCode', { code: view.shortCode })}>
      {children}
    </PageFrame>
  );

  if (stage === 'DELIVERY' && !traveler) {
    return frame(
      <>
        <EmptyState title={t('notForSender')}>{t('notForSenderBody')}</EmptyState>
        <BackToBooking view={view} />
      </>,
    );
  }
  if (round === undefined) {
    return frame(
      <>
        <EmptyState title={t('none')}>{t('noneBody')}</EmptyState>
        <BackToBooking view={view} />
      </>,
    );
  }
  if (round.verifiedAt !== null || verified) {
    return frame(
      <>
        <Done title={t('done')}>{t('doneBody', { name })}</Done>
        {traveler && <HandoverPhoto view={view} stage={stage} queue={queue} />}
        <BackToBooking view={view} />
      </>,
    );
  }
  if (view.status !== LIVE_STATUS[stage]) {
    return frame(
      <>
        <EmptyState title={t('closed')}>{t('closedBody')}</EmptyState>
        <BackToBooking view={view} />
      </>,
    );
  }
  return frame(
    <Live
      view={view}
      stage={stage}
      round={round}
      queue={queue}
      name={name}
      reload={reload}
      onVerified={() => {
        setVerified(true);
        reload();
      }}
    />,
  );
}

function Live({
  view,
  stage,
  round,
  queue,
  name,
  reload,
  onVerified,
}: {
  view: DeliveryView;
  stage: Stage;
  round: DeliveryStage;
  queue: OfflineQueue;
  name: string;
  reload: () => void;
  onVerified: () => void;
}) {
  const t = useTranslations(`handover.${KEY[stage]}`);
  const tl = useTranslations('handover.common');
  const now = useNow();
  const traveler = view.role === 'TRAVELER';
  const [cashTapped, setCashTapped] = useState(false);
  const [checks, setChecks] = useState({ seal: false, size: false });
  const waiting = (kind: string) => queue.pending.some((e) => e.stage === stage && e.kind === kind);
  const cashStage = view.cashConfirmation?.stage === stage ? view.cashConfirmation : null;
  // The traveler confirms the cash before the code of a cash or COD handover (OP-3).
  const cashOpen =
    traveler &&
    cashStage !== null &&
    cashStage.confirmedAt === null &&
    !cashTapped &&
    !waiting('cash-received');
  const outcomes = queue.outcomes.filter((o) => o.stage === stage);

  return (
    <>
      <Section title={tl('whereWhen')}>
        <StageFacts view={view} stage={round} />
        {view.tripMode === 'CAR' && traveler && (
          <p className="flex items-center gap-2 text-small font-semibold text-warning-text">
            <TriangleAlert aria-hidden="true" className="size-4" />
            {tl('pullOver')}
          </p>
        )}
      </Section>
      {outcomes.map((o) => (
        <LateAnswer
          key={o.seq}
          outcome={o}
          name={name}
          onSeen={() => {
            queue.dismissOutcome(o.seq);
          }}
        />
      ))}
      {!traveler && stage === 'PICKUP' && (
        <>
          <PayCash view={view} name={name} />
          <p className="rounded-control bg-bg px-4 py-3 text-body text-dark">
            {t('inspectionInfo', { name })}
          </p>
        </>
      )}
      {traveler && stage === 'PICKUP' && (
        <Card className="flex flex-col gap-1">
          <h2 className="text-h3">{t('checklist')}</h2>
          <Checkbox
            label={t('checkSeal', { code: view.shortCode })}
            checked={checks.seal}
            onChange={(seal) => {
              setChecks((c) => ({ ...c, seal }));
            }}
          />
          <Checkbox
            label={t('checkSize')}
            checked={checks.size}
            onChange={(size) => {
              setChecks((c) => ({ ...c, size }));
            }}
          />
        </Card>
      )}
      {traveler && cashStage !== null && (stage === 'PICKUP' || stage === 'DELIVERY') && (
        <CashReceived
          view={view}
          stage={stage}
          queue={queue}
          queued={waiting('cash-received')}
          onConfirmed={() => {
            setCashTapped(true);
          }}
        />
      )}
      <Section title={tl('codeTitle')}>
        <CodeStep
          defaultMode={traveler ? 'enter' : 'show'}
          counterpartName={traveler && stage === 'DELIVERY' ? tl('theRecipient') : name}
          showCode={() =>
            call(
              api.GET('/api/v1/deliveries/{id}/codes/{stage}', {
                params: { path: { id: view.deliveryId, stage } },
              }),
            )
          }
          submitCode={(code) =>
            queue.submit({ kind: 'code', deliveryId: view.deliveryId, route: ROUTE[stage], code })
          }
          waiting={waiting('code')}
          locked={round.locked}
          regenerate={
            !traveler && stage !== 'DELIVERY' ? regenerateCalls(view.deliveryId, stage) : undefined
          }
          entryBlocked={
            cashOpen ? (
              <p className="rounded-control bg-bg px-4 py-3 text-body text-dark">
                {tl('cashFirst')}
              </p>
            ) : undefined
          }
          onVerified={onVerified}
          onChanged={reload}
        />
      </Section>
      <HandoverClaim view={view} stage={round} queue={queue} queued={waiting('handover-claim')} />
      {stage === 'PICKUP' && (
        <NoShow
          view={view}
          stage={round}
          kind={traveler ? 'sender-no-show' : 'traveler-no-show'}
          now={now}
          onReported={reload}
        />
      )}
      {stage === 'DELIVERY' && (
        <>
          <NoShow view={view} stage={round} kind="recipient-missed" now={now} onReported={reload} />
          <BigLink href={`/deliveries/${view.deliveryId}/report`}>{t('reportLink')}</BigLink>
        </>
      )}
    </>
  );
}

function regenerateCalls(id: string, stage: 'PICKUP' | 'RETURN'): RegenerateCalls {
  const post = (body: { otpId?: string; otpCode?: string }, key: string) =>
    call(
      api.POST('/api/v1/deliveries/{id}/codes/{stage}/regenerate', {
        params: { path: { id, stage } },
        headers: { 'Idempotency-Key': key },
        body,
      }),
    );
  return {
    start: (key) => post({}, key),
    verify: (otpId, otpCode, key) => post({ otpId, otpCode }, key),
  };
}

/** A queued action the server answered later (e.g. a saved code that turned out wrong), shown once. */
export function LateAnswer({
  outcome,
  name,
  onSeen,
}: {
  outcome: QueueOutcome;
  name: string;
  onSeen: () => void;
}) {
  const t = useTranslations('handover.common');
  const problem = useHandoverProblem();
  const text =
    outcome.result === 'EXPIRED'
      ? problem(failureOf(0, 'EXPIRED'))
      : problem(failureOf(outcome.status ?? 400, outcome.problemCode, outcome.attemptsLeft), name);
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-control bg-danger-light px-4 py-3 text-body text-danger-text"
    >
      <span className="font-semibold">{t(`lateAnswer.${outcome.kind}`)}</span>
      <span>{text}</span>
      <button type="button" className="self-start font-semibold underline" onClick={onSeen}>
        {t('dismiss')}
      </button>
    </div>
  );
}

/** The traveler's handover photo after the verification (App Flow §6.7 step 6, §6.8; HAND-004 AC 4). */
function HandoverPhoto({
  view,
  stage,
  queue,
}: {
  view: DeliveryView;
  stage: Stage;
  queue: OfflineQueue;
}) {
  const t = useTranslations('handover.common');
  const stored = view.evidence.some(
    (e) => e.stage === stage && e.status === 'STORED' && e.count > 0,
  );
  const inQueue = queue.photos.some((j) => j.stage === stage);
  const [taking, setTaking] = useState(false);
  const done = stored || queue.uploaded.length > 0;
  return (
    <Section title={t('photoTitle')}>
      <PhotoUploads
        queue={queue}
        stages={[stage]}
        onRetake={() => {
          setTaking(true);
        }}
      />
      {done && !inQueue && <p className="text-body text-success-text">{t('photoStored')}</p>}
      {!done && !inQueue && !taking && (
        <button
          type="button"
          onClick={() => {
            setTaking(true);
          }}
          className="press min-h-12 rounded-control bg-primary px-5 text-body font-semibold text-white"
        >
          {t('takePhoto')}
        </button>
      )}
      {taking && (
        <CameraCapture
          maxBytes={view.clientConfig.photoMaxKb * 1024}
          onUse={async (photo) => {
            await queue.addPhoto(photo, stage);
            setTaking(false);
          }}
        />
      )}
    </Section>
  );
}

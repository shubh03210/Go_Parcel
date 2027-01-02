'use client';
// Handover actions beside the code step (App Flow §5.4, §6.7, §6.8; custody spec §6.1, §7; PD-27, OP-3, OP-10):
// - the traveler's "Cash ₹X received" tap (queued like a code, sent before the code of the same stage) and the sender's
//   "Pay ₹X cash to {name}" / "{name} confirmed ₹X received";
// - "Handed over — waiting for network" (a claim, not custody; queued);
// - the no-show reports ("Travel Partner didn't come", "Sender did not come", "Recipient not here"), shown from the
//   handover's scheduled time and answered 202 PENDING_SYNC inside the sync window ("We'll confirm after the handover
//   check at {time}"). These need the network: a failure keeps the same Idempotency-Key for "Try again".
import { Button } from '@goparcel/ui';
import { Banknote, Hand } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { call, type Failure } from '../auth/call';
import { api } from '../auth/client';
import { Confirm } from '../data/confirm';
import { useFormat } from '../data/format';
import type { OfflineQueue } from './offline-queue';
import {
  type DeliveryStage,
  type DeliveryView,
  Done,
  failureOf,
  retryable,
  SavedOffline,
  useHandoverProblem,
  useIdempotencyKey,
} from './shared';

/** The traveler's cash tap; `onConfirmed` once the server or the queue has it. */
export function CashReceived({
  view,
  stage,
  queue,
  queued,
  onConfirmed,
}: {
  view: DeliveryView;
  stage: 'PICKUP' | 'DELIVERY';
  queue: OfflineQueue;
  /** A cash tap of this stage waits in the queue. */
  queued: boolean;
  onConfirmed: () => void;
}) {
  const t = useTranslations('handover.cash');
  const tc = useTranslations('common');
  const f = useFormat();
  const problem = useHandoverProblem();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server answered 2xx on this page (before the page reads the delivery again).
  const [confirmedHere, setConfirmedHere] = useState(false);
  const cash = view.cashConfirmation;
  if (cash?.stage !== stage) return null;
  const amount = f.money(cash.amountPaise);
  if (cash.confirmedAt !== null || confirmedHere)
    return <Done title={t('confirmed', { amount })} />;
  if (queued) return <SavedOffline>{t('savedOfflineHint', { amount })}</SavedOffline>;

  const confirm = async () => {
    setBusy(true);
    setError(null);
    const result = await queue.submit({
      kind: 'cash-received',
      deliveryId: view.deliveryId,
      stage,
    });
    setBusy(false);
    setOpen(false);
    if (result.state === 'FAILED') setError(problem(failureOf(0)));
    else if (result.state === 'REJECTED') {
      setError(problem(failureOf(result.outcome.status ?? 400, result.outcome.problemCode)));
    } else {
      if (result.state === 'ACCEPTED') setConfirmedHere(true);
      onConfirmed();
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-card border border-warning/50 bg-warning-light px-4 py-4">
      <p className="text-h3 text-dark">{t('collect', { amount })}</p>
      <p className="text-body text-dark">{t('collectHint')}</p>
      <Button
        size="lg"
        fullWidth
        onClick={() => {
          setOpen(true);
        }}
      >
        <Banknote aria-hidden="true" className="size-5" />
        {t('received', { amount })}
      </Button>
      {error !== null && (
        <p role="alert" className="text-body text-danger-text">
          {error}
        </p>
      )}
      <Confirm
        open={open}
        onOpenChange={setOpen}
        title={t('confirmTitle', { amount })}
        description={t('confirmBody')}
        closeLabel={tc('back')}
        action={
          <Button onClick={() => void confirm()} loading={busy} loadingText={tc('pleaseWait')}>
            {t('received', { amount })}
          </Button>
        }
      />
    </div>
  );
}

/** The sender's side of a cash-at-pickup booking (App Flow §5.4 "Cash at pickup"). */
export function PayCash({ view, name }: { view: DeliveryView; name: string }) {
  const t = useTranslations('handover.cash');
  const f = useFormat();
  const cash = view.cashConfirmation;
  if (cash?.stage !== 'PICKUP') return null;
  const amount = f.money(cash.amountPaise);
  return cash.confirmedAt === null ? (
    <div className="rounded-card border border-warning/50 bg-warning-light px-4 py-4">
      <p className="text-h3 text-dark">{t('pay', { amount, name })}</p>
      <p className="mt-1 text-body text-dark">{t('payHint', { name })}</p>
    </div>
  ) : (
    // "That's not right" opens a cash dispute, which arrives with disputes (P8-03).
    <Done title={t('senderConfirmed', { amount, name })} />
  );
}

/** "Handed over — waiting for network" (PD-27): a claim, never custody. */
export function HandoverClaim({
  view,
  stage,
  queue,
  queued,
}: {
  view: DeliveryView;
  stage: DeliveryStage;
  queue: OfflineQueue;
  queued: boolean;
}) {
  const t = useTranslations('handover.claim');
  const problem = useHandoverProblem();
  const [state, setState] = useState<'idle' | 'busy' | 'noted' | 'queued'>(
    stage.claimedAt !== null ? 'noted' : 'idle',
  );
  const [error, setError] = useState<string | null>(null);
  if (stage.verifiedAt !== null) return null;
  if (queued || state === 'queued') return <SavedOffline>{t('savedOfflineHint')}</SavedOffline>;
  if (state === 'noted') {
    return (
      <p
        role="status"
        className="rounded-control bg-primary-light px-4 py-3 text-body text-primary"
      >
        {t('noted')}
      </p>
    );
  }
  const claim = async () => {
    setState('busy');
    setError(null);
    const result = await queue.submit({
      kind: 'handover-claim',
      deliveryId: view.deliveryId,
      stage: stage.stage,
    });
    if (result.state === 'ACCEPTED') setState('noted');
    else if (result.state === 'QUEUED') setState('queued');
    else {
      setState('idle');
      setError(
        problem(
          result.state === 'FAILED'
            ? failureOf(0)
            : failureOf(result.outcome.status ?? 400, result.outcome.problemCode),
        ),
      );
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="outline"
        size="lg"
        fullWidth
        loading={state === 'busy'}
        loadingText={t('saving')}
        onClick={() => void claim()}
      >
        <Hand aria-hidden="true" className="size-5" />
        {t('button')}
      </Button>
      <p className="text-small text-muted">{t('hint')}</p>
      {error !== null && (
        <p role="alert" className="text-body text-danger-text">
          {error}
        </p>
      )}
    </div>
  );
}

export type NoShowKind = 'traveler-no-show' | 'sender-no-show' | 'recipient-missed';
const REPORT_TYPE: Readonly<Record<NoShowKind, string>> = {
  'traveler-no-show': 'TRAVELER_NO_SHOW',
  'sender-no-show': 'SENDER_NO_SHOW',
  'recipient-missed': 'RECIPIENT_MISSED',
};

/** A no-show report (▣), shown from the handover's scheduled time (App Flow §5.4, §6.7, §6.8). */
export function NoShow({
  view,
  stage,
  kind,
  now,
  onReported,
}: {
  view: DeliveryView;
  stage: DeliveryStage;
  kind: NoShowKind;
  now: number;
  onReported: () => void;
}) {
  const t = useTranslations('handover.noShow');
  const tc = useTranslations('common');
  const f = useFormat();
  const problem = useHandoverProblem();
  const idem = useIdempotencyKey();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  if (stage.verifiedAt !== null) return null;
  const existing = view.pendingReports.find(
    (r) => r.type === REPORT_TYPE[kind] && r.status === 'PENDING',
  );
  const applyAt = held ?? existing?.applyAt ?? null;
  if (applyAt !== null) {
    return (
      <p
        role="status"
        className="rounded-control bg-primary-light px-4 py-3 text-body text-primary"
      >
        {t('held', { time: f.time(applyAt) })}
      </p>
    );
  }
  const from = Date.parse(stage.stopTime ?? stage.windowStartsAt);
  if (now < from) return null;

  const report = async () => {
    setBusy(true);
    setError(null);
    const init = {
      params: { path: { id: view.deliveryId } },
      headers: { 'Idempotency-Key': idem.key() },
    };
    const result = await call(
      kind === 'traveler-no-show'
        ? api.POST('/api/v1/deliveries/{id}/traveler-no-show', init)
        : kind === 'sender-no-show'
          ? api.POST('/api/v1/deliveries/{id}/sender-no-show', init)
          : api.POST('/api/v1/deliveries/{id}/recipient-missed', init),
    );
    setBusy(false);
    if (result.ok) {
      idem.done();
      setOpen(false);
      setHeld(result.data.applyAt);
      onReported();
      return;
    }
    if (!retryable(result)) idem.done();
    setError(result);
  };

  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="outline"
        size="lg"
        fullWidth
        onClick={() => {
          setOpen(true);
        }}
      >
        {t(`${kind}.button`)}
      </Button>
      {error !== null && !open && (
        <p role="alert" className="text-body text-danger-text">
          {problem(error)}
        </p>
      )}
      <Confirm
        open={open}
        onOpenChange={setOpen}
        title={t(`${kind}.confirmTitle`)}
        description={t(`${kind}.confirmBody`)}
        closeLabel={tc('back')}
        action={
          <Button
            variant="danger"
            onClick={() => void report()}
            loading={busy}
            loadingText={tc('pleaseWait')}
          >
            {t(`${kind}.confirm`)}
          </Button>
        }
      >
        {error !== null && (
          <p role="alert" className="text-body text-danger-text">
            {problem(error)}
          </p>
        )}
      </Confirm>
    </div>
  );
}

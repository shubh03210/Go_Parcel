'use client';
// Shared parts of the handover screens (custody spec §12.2; App Flow §5.3–§5.6, §6.6–§6.8, §9; P6-09): the delivery
// read, the §9 texts of the handover codes, an Idempotency-Key that survives "Try again", and the small status blocks.
// Nothing here stores or logs a code; codes live only in component state (and, until acknowledged, in the offline
// queue, custody spec §12.1).
import { cn, StatusBadge } from '@goparcel/ui';
import { CheckCircle2, CloudOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type ReactNode, useCallback, useRef } from 'react';
import type { Failure } from '../auth/call';
import type { Schemas } from '../auth/client';
import { useProblemText } from '../auth/problem-text';
import { useFormat } from '../data/format';

export type DeliveryView = Schemas['DeliveryView'];
export type DeliveryStage = DeliveryView['stages'][number];
export type Stage = DeliveryStage['stage'];

/** The latest round of a stage, if the delivery has one. */
export const stageOf = (view: DeliveryView, stage: Stage): DeliveryStage | undefined =>
  view.stages.find((s) => s.stage === stage);

/** The delivery status in which a stage is the current one (custody spec §3.2). */
export const LIVE_STATUS: Readonly<Record<Stage, DeliveryView['status']>> = {
  PICKUP: 'PENDING_PICKUP',
  DELIVERY: 'IN_TRANSIT',
  RETURN: 'RETURN_IN_TRANSIT',
};

/** The name to show for the other party; "the Travel Partner" / "the sender" when they have no profile name. */
export function useCounterpartName(view: DeliveryView): string {
  const t = useTranslations('handover.common');
  return view.role === 'SENDER'
    ? (view.traveler.firstName ?? t('theTraveler'))
    : (view.sender.firstName ?? t('theSender'));
}

/**
 * One Idempotency-Key per user action: the same key on "Try again" after a network failure or a 5xx (App Flow §9),
 * a fresh one after an answer the server gave (success or a deterministic refusal).
 */
export function useIdempotencyKey(): { key: () => string; done: () => void } {
  const ref = useRef<string | null>(null);
  const key = useCallback(() => {
    ref.current ??= crypto.randomUUID();
    return ref.current;
  }, []);
  const done = useCallback(() => {
    ref.current = null;
  }, []);
  return { key, done };
}

/** True when a failure is worth retrying with the same key (no answer, 408/425/429, 5xx). */
export const retryable = (failure: Failure): boolean =>
  failure.status === 0 ||
  failure.status === 408 ||
  failure.status === 425 ||
  failure.status === 429 ||
  failure.status >= 500;

/** A failure built from a queue outcome or a raw answer (never carries the code). */
export function failureOf(status: number, problemCode?: string, attemptsLeft?: number): Failure {
  return {
    ok: false,
    status,
    retryAfter: undefined,
    problem:
      problemCode === undefined
        ? undefined
        : {
            type: 'about:blank',
            title: problemCode,
            status,
            // A queue outcome carries the server's code as a string; EXPIRED is the queue's own.
            code: problemCode as NonNullable<Failure['problem']>['code'],
            requestId: '',
            ...(attemptsLeft === undefined ? {} : { attemptsLeft }),
          },
  };
}

const HANDOVER_CODES = new Set([
  'CODE_LOCKED',
  'REGENERATE_NOT_ALLOWED',
  'REGEN_LIMIT_REACHED',
  'PICKUP_BLOCKED_ACCOUNT',
  'CANCEL_NOT_ALLOWED',
  'CHECKSUM_MISMATCH',
  'LOST_CLAIM_TOO_EARLY',
]);

/** App Flow §9 texts of the handover codes, on top of the generic ones. `name` is the other party. */
export function useHandoverProblem(): (failure: Failure, name?: string) => string {
  const t = useTranslations('handover.errors');
  const generic = useProblemText();
  return (failure, name) => {
    const problem = failure.problem;
    const code = problem?.code;
    if (code === 'CODE_INVALID') {
      const left = problem?.['attemptsLeft'];
      return typeof left === 'number' ? t('CODE_INVALID_LEFT', { left }) : t('CODE_INVALID');
    }
    if (code === 'CASH_NOT_CONFIRMED') return t('CASH_NOT_CONFIRMED', { name: name ?? '' });
    if (code === 'STATE_CONFLICT') return t('STATE_CONFLICT');
    if ((code as string | undefined) === 'EXPIRED') return t('EXPIRED');
    if (code !== undefined && HANDOVER_CODES.has(code)) return t(code);
    return generic(failure);
  };
}

/** "Saved — will verify when you're back online" (custody spec §12.1): never a success. */
export function SavedOffline({ children }: { children?: ReactNode }) {
  const t = useTranslations('handover.common');
  return (
    <div
      role="status"
      data-testid="saved-offline"
      className="flex items-start gap-3 rounded-control bg-warning-light px-4 py-3 text-body text-warning-text"
    >
      <CloudOff aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      <span className="flex flex-col gap-0.5">
        <span className="font-semibold">{t('savedOffline')}</span>
        {children}
      </span>
    </div>
  );
}

/** A confirmed step ("Picked up ✓"), shown only after a server 2xx. */
export function Done({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-card bg-success-light px-4 py-4 text-body text-success-text"
    >
      <CheckCircle2 aria-hidden="true" className="mt-0.5 size-6 shrink-0" />
      <span className="flex flex-col gap-1">
        <span className="text-h3">{title}</span>
        {children}
      </span>
    </div>
  );
}

/** Where and when the stage happens: stop, time, and the seat or meeting point once revealed. */
export function StageFacts({ view, stage }: { view: DeliveryView; stage: DeliveryStage }) {
  const t = useTranslations('handover.common');
  const f = useFormat();
  const seat = view.seat?.stage === stage.stage ? view.seat : undefined;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-body">
      <dt className="text-muted">{t('where')}</dt>
      <dd className="text-right font-semibold break-words">{stage.stopName}</dd>
      {stage.stopTime !== null && (
        <>
          <dt className="text-muted">{t('when')}</dt>
          <dd className="text-right font-semibold tabular-nums">{f.dateTime(stage.stopTime)}</dd>
        </>
      )}
      {seat !== undefined && (
        <>
          <dt className="text-muted">{t('seat')}</dt>
          <dd className="text-right font-semibold" data-testid="seat">
            {[seat.coach, seat.seat, seat.seatPosition].filter(Boolean).join(' · ')}
          </dd>
        </>
      )}
      {view.tripMode === 'CAR' && stage.revealed && (
        <>
          <dt className="text-muted">{t('meetingPoint')}</dt>
          <dd className="text-right font-semibold break-words">{stage.stopName}</dd>
        </>
      )}
      {!stage.revealed && view.tripMode !== 'CAR' && view.role === 'SENDER' && (
        <>
          <dt className="text-muted">{t('seat')}</dt>
          <dd className="text-right text-muted">
            {t('seatRevealAt', { time: f.dateTime(stage.revealAt) })}
          </dd>
        </>
      )}
      {stage.approach30At !== null && stage.arrivedAt === null && (
        <>
          <dt className="text-muted">{t('status')}</dt>
          <dd className="text-right">
            <StatusBadge tone="active">{t('thirtyMinAway')}</StatusBadge>
          </dd>
        </>
      )}
      {stage.arrivedAt !== null && (
        <>
          <dt className="text-muted">{t('status')}</dt>
          <dd className="text-right">
            <StatusBadge tone="active">{t('arrived')}</StatusBadge>
          </dd>
        </>
      )}
    </dl>
  );
}

/** A big, one-handed action link (Design Brief §12: 48 px targets on handover screens). */
export function BigLink({
  href,
  children,
  tone = 'outline',
}: {
  href: string;
  children: ReactNode;
  tone?: 'primary' | 'outline';
}) {
  return (
    <Link
      href={href}
      className={cn(
        'press flex min-h-12 items-center justify-center rounded-control px-5 text-body font-semibold',
        tone === 'primary'
          ? 'bg-primary text-white'
          : 'border border-border bg-surface text-primary hover:bg-bg',
      )}
    >
      {children}
    </Link>
  );
}

/** The booking link every handover page offers when it is done or cannot continue. */
export function BackToBooking({ view }: { view: DeliveryView }) {
  const t = useTranslations('handover.common');
  return (
    <BigLink
      href={
        view.role === 'TRAVELER' ? `/trips/${view.tripId}/handovers` : `/bookings/${view.bookingId}`
      }
    >
      {view.role === 'TRAVELER' ? t('backToHandovers') : t('backToBooking')}
    </BigLink>
  );
}

'use client';
// Problem texts of the handover screens and the recipient page (App Flow §9; custody spec §12.2), kept apart from the
// handover components so the recipient page's first load (the OTP gate) does not carry them (TD-13).
import { useTranslations } from 'next-intl';
import type { Failure } from '../auth/call';
import { useProblemText } from '../auth/problem-text';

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

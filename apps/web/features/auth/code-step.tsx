'use client';
// "Enter the code" (App Flow §3.1 `/login/verify`, Design Brief W1 OTP variant), shared by login, recovery and
// phone change: six boxes with one-time-code autofill that submit on the sixth digit (once: a second
// completion while a check is running is ignored), a resend timer from the API's `resendAfterSeconds`, the
// WhatsApp hint, and the error under the boxes. A wrong code clears the boxes and gives focus back to the
// first one with "Wrong code (N left)". A code that can no longer work (locked at the attempt limit, expired,
// already used, or no attempts left) disables the boxes: the way on is "Resend code" (App Flow §3.1
// "at the limit 'Request a new code'"). A refused resend (RATE_LIMITED Retry-After, OTP_NOT_SENT
// `resendAfterSeconds`) restarts the timer.
import { Button, OtpInput } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { codeOf, type Failure } from './call';
import { useProblemText } from './problem-text';

export interface CodeStepProps {
  /** Last four digits of the number the code went to. */
  readonly last4: string;
  readonly sentAt: number;
  readonly resendAfterSeconds: number;
  /** Resolves with the failure, or undefined when the code was accepted (the caller navigates on). */
  readonly onSubmit: (code: string) => Promise<Failure | undefined>;
  /** Resolves with the failure, or undefined when a new code was sent (the caller passes the new sentAt). */
  readonly onResend: () => Promise<Failure | undefined>;
}

const CODE_LENGTH = 6;
const DEAD_CODES = new Set(['OTP_LOCKED', 'OTP_EXPIRED', 'OTP_ALREADY_USED']);

/** True when this challenge can no longer be verified: only a new code helps. */
export function isDeadCode(failure: Failure): boolean {
  const code = codeOf(failure);
  return (
    (code !== undefined && DEAD_CODES.has(code)) ||
    (code === 'OTP_INVALID' && failure.problem?.['attemptsLeft'] === 0)
  );
}

/** Seconds a refused resend asks to wait (Retry-After on 429, `resendAfterSeconds` on OTP_NOT_SENT). */
function waitAfterRefusedResend(failure: Failure): number {
  const extra = failure.problem?.['resendAfterSeconds'];
  return failure.retryAfter ?? (typeof extra === 'number' ? extra : 0);
}

function secondsLeft(until: number, now: number): number {
  return Math.max(0, Math.ceil((until - now) / 1000));
}

export function CodeStep({ last4, sentAt, resendAfterSeconds, onSubmit, onResend }: CodeStepProps) {
  const t = useTranslations('auth');
  const tc = useTranslations('common');
  const problemText = useProblemText();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [dead, setDead] = useState(false);
  const [notice, setNotice] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [blockedUntil, setBlockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  // State updates are not seen until the next render: the ref stops a second submit in the same tick.
  const inFlight = useRef(false);
  const wait = secondsLeft(Math.max(sentAt + resendAfterSeconds * 1000, blockedUntil), now);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  const submit = async (value: string): Promise<void> => {
    if (inFlight.current || dead || value.length !== CODE_LENGTH) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(undefined);
    const failure = await onSubmit(value);
    inFlight.current = false;
    if (failure !== undefined) {
      setError(problemText(failure));
      setDead(isDeadCode(failure));
      setCode('');
      setBusy(false);
    }
  };

  const resend = async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(undefined);
    const failure = await onResend();
    inFlight.current = false;
    setNow(Date.now());
    if (failure === undefined) {
      setCode('');
      setError(undefined);
      setDead(false);
      setNotice(t('codeResent'));
    } else {
      setError(problemText(failure));
      const seconds = waitAfterRefusedResend(failure);
      if (seconds > 0) setBlockedUntil(Date.now() + seconds * 1000);
    }
    setBusy(false);
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(code);
      }}
    >
      <p className="text-body text-muted">{t('codeSentTo', { last4 })}</p>
      <OtpInput
        value={code}
        onChange={(v) => {
          setCode(v);
          if (v.length > 0 && !dead) setError(undefined);
        }}
        onComplete={(v) => void submit(v)}
        length={CODE_LENGTH}
        label={tc('codeLabel')}
        digitLabel={(n, total) => tc('digitLabel', { n, total })}
        error={error}
        disabled={busy || dead}
        autoFocus
      />
      <Button
        type="submit"
        size="lg"
        fullWidth
        loading={busy}
        loadingText={tc('pleaseWait')}
        disabled={code.length !== CODE_LENGTH || dead}
      >
        {t('verify')}
      </Button>
      <div className="flex flex-col items-center gap-1 text-center">
        {/* One button: disabled with the countdown, then "Resend code" (App Flow §3.1). The countdown is
            not a live region, so it is not read out every second. */}
        <Button
          variant={dead && wait === 0 ? 'secondary' : 'ghost'}
          size="sm"
          disabled={busy || wait > 0}
          data-testid="resend"
          onClick={() => void resend()}
        >
          {wait > 0 ? t('resendIn', { seconds: wait }) : t('resend')}
        </Button>
        <p role="status" className="text-small text-success-text">
          {notice}
        </p>
        <p className="text-small text-muted">{t('codesOnWhatsApp')}</p>
      </div>
    </form>
  );
}

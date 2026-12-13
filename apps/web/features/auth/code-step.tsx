'use client';
// "Enter the code" (App Flow §3.1 `/login/verify`, Design Brief W1 OTP variant), shared by login, recovery and
// phone change: six boxes with one-time-code autofill that submit on the sixth digit, a 30 s resend timer,
// the WhatsApp hint, and the error under the boxes ("Wrong code (N left)", "Code expired" …).
import { Button, OtpInput } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

export interface CodeStepProps {
  /** Last four digits of the number the code went to. */
  readonly last4: string;
  readonly sentAt: number;
  readonly resendAfterSeconds: number;
  /** Resolves with an error text, or undefined when the code was accepted (the caller navigates on). */
  readonly onSubmit: (code: string) => Promise<string | undefined>;
  /** Resolves with an error text, or undefined when a new code was sent. */
  readonly onResend: () => Promise<string | undefined>;
}

function secondsLeft(sentAt: number, after: number, now: number): number {
  return Math.max(0, Math.ceil((sentAt + after * 1000 - now) / 1000));
}

export function CodeStep({ last4, sentAt, resendAfterSeconds, onSubmit, onResend }: CodeStepProps) {
  const t = useTranslations('auth');
  const tc = useTranslations('common');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const wait = secondsLeft(sentAt, resendAfterSeconds, now);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  const submit = async (value: string): Promise<void> => {
    if (busy || value.length !== 6) return;
    setBusy(true);
    setNotice(undefined);
    const problem = await onSubmit(value);
    if (problem !== undefined) {
      setError(problem);
      setCode('');
      setBusy(false);
    }
  };

  const resend = async (): Promise<void> => {
    setBusy(true);
    const problem = await onResend();
    setBusy(false);
    setCode('');
    setError(problem);
    setNotice(problem === undefined ? t('codeResent') : undefined);
  };

  return (
    <form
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
          if (v.length < 6) setError(undefined);
        }}
        onComplete={(v) => void submit(v)}
        label={tc('codeLabel')}
        digitLabel={(n, total) => tc('digitLabel', { n, total })}
        error={error}
        disabled={busy}
        autoFocus
      />
      <Button
        type="submit"
        size="lg"
        fullWidth
        loading={busy}
        loadingText={tc('pleaseWait')}
        disabled={code.length !== 6}
      >
        {t('verify')}
      </Button>
      <div className="flex flex-col items-center gap-1 text-center">
        {wait > 0 ? (
          <p className="text-small text-muted" aria-live="off">
            {t('resendIn', { seconds: wait })}
          </p>
        ) : (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void resend()}>
            {t('resend')}
          </Button>
        )}
        <p role="status" className="text-small text-success-text empty:hidden">
          {notice}
        </p>
        <p className="text-small text-muted">{t('codesOnWhatsApp')}</p>
      </div>
    </form>
  );
}

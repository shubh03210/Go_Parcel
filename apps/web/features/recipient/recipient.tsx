'use client';
// /r/:token — the recipient page (App Flow §7; custody spec §10, §10.7; PD-12, TD-12; P6-09). One page, no login, no
// third-party script, font or image, no error-reporting SDK. The server sends a static shell; everything personal comes
// by `fetch` after the WhatsApp OTP (session cookie `gp_rs`, path-bound to this link). States: generic page (invalid or
// expired link), OTP gate with the privacy notice, delivery status (before / after the reveal), codes after a tap
// ("My code" · "Enter their code instead", "Get new codes" after a lockout), COD cash confirmation, delivered with the
// photo, and "Report a problem". Call, quick message, location and the missed-delivery choice arrive with P7 (custody
// OP-19).
//
// This file uses a plain API client (no user session code) and never logs or stores the token; the offline queue keeps
// only its SHA-256 (custody spec §12.1).
import { createApiClient } from '@goparcel/api-client';
import { Button, Card, OtpInput } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { call, type Failure } from '../auth/call';
import type { Schemas } from '../auth/client';
import { retryable, useHandoverProblem } from '../handover/problem';

type View = Schemas['RecipientView'];

/** The page's own client: same-origin `/api/v1`, cookies only (no Authorization header, no session refresh). */
const client = createApiClient();

const key = (): string => crypto.randomUUID();

/** The verified part of the page, fetched only after the OTP (first-load budget, TD-13). */
const Ready = dynamic(() => import('./recipient-ready'), {
  ssr: false,
  loading: () => <ReadyLoading />,
});

function ReadyLoading() {
  const t = useTranslations('recipient');
  return (
    <p role="status" className="text-body text-muted">
      {t('loading')}
    </p>
  );
}

export function RecipientPage({ token }: { token: string }) {
  const t = useTranslations('recipient');
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'error'; failure: Failure } | { kind: 'ready'; view: View }
  >({ kind: 'loading' });
  const [round, setRound] = useState(0);
  const reload = useCallback(() => {
    setRound((r) => r + 1);
  }, []);

  useEffect(() => {
    let live = true;
    void call(client.GET('/api/v1/recipient/{token}', { params: { path: { token } } })).then(
      (result) => {
        if (!live) return;
        setState(
          result.ok ? { kind: 'ready', view: result.data } : { kind: 'error', failure: result },
        );
      },
    );
    return () => {
      live = false;
    };
  }, [token, round]);

  return (
    <main
      id="content"
      className="mx-auto flex min-h-dvh w-full max-w-task flex-col gap-5 px-4 py-6"
    >
      <p className="text-small font-semibold tracking-wide text-primary uppercase">{t('brand')}</p>
      {state.kind === 'loading' ? (
        <p role="status" className="text-body text-muted">
          {t('loading')}
        </p>
      ) : state.kind === 'error' ? (
        <Unavailable failure={state.failure} onRetry={reload} />
      ) : state.view.state === 'UNAVAILABLE' ? (
        <Unavailable />
      ) : state.view.state === 'OTP_REQUIRED' || state.view.delivery === undefined ? (
        <OtpGate token={token} onVerified={reload} />
      ) : (
        <Ready token={token} view={state.view} delivery={state.view.delivery} reload={reload} />
      )}
    </main>
  );
}

function Unavailable({ failure, onRetry }: { failure?: Failure; onRetry?: () => void }) {
  const t = useTranslations('recipient');
  const problem = useHandoverProblem();
  // A network failure offers "Try again"; anything else is the generic page (no hint whether the link ever existed).
  if (failure !== undefined && retryable(failure) && onRetry !== undefined) {
    return (
      <Card className="flex flex-col gap-3">
        <p role="alert" className="text-body">
          {problem(failure)}
        </p>
        <Button onClick={onRetry}>{t('tryAgain')}</Button>
      </Card>
    );
  }
  return (
    <Card className="flex flex-col gap-2">
      <h1 className="text-h1">{t('unavailableTitle')}</h1>
      <p className="text-body text-muted">{t('unavailableBody')}</p>
    </Card>
  );
}

/** Privacy notice + WhatsApp OTP (App Flow §7 "OTP gate"; custody spec §10.2). */
function OtpGate({ token, onVerified }: { token: string; onVerified: () => void }) {
  const t = useTranslations('recipient');
  const tc = useTranslations('common');
  const problem = useHandoverProblem();
  const [sent, setSent] = useState<{ maskedPhone: string; resendAt: number } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const [keys, setKeys] = useState({ send: key(), verify: key() });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (sent === null) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [sent]);

  const send = async () => {
    setBusy(true);
    setError(null);
    const result = await call(
      client.POST('/api/v1/recipient/{token}/otp', {
        params: { path: { token } },
        headers: { 'Idempotency-Key': keys.send },
        body: {},
      }),
    );
    setBusy(false);
    if (!result.ok) {
      setError(result);
      if (!retryable(result)) setKeys((k) => ({ ...k, send: key() }));
      return;
    }
    setKeys((k) => ({ ...k, send: key() }));
    if ('maskedPhone' in result.data) {
      setSent({
        maskedPhone: result.data.maskedPhone,
        resendAt: Date.now() + result.data.resendAfterSeconds * 1000,
      });
      setNow(Date.now());
    }
  };

  const verify = async (value: string) => {
    if (busy || value.length !== 6) return;
    setBusy(true);
    setError(null);
    const result = await call(
      client.POST('/api/v1/recipient/{token}/otp', {
        params: { path: { token } },
        headers: { 'Idempotency-Key': keys.verify },
        body: { code: value },
      }),
    );
    setBusy(false);
    if (!result.ok) {
      setError(result);
      setCode('');
      if (!retryable(result)) setKeys((k) => ({ ...k, verify: key() }));
      return;
    }
    setKeys((k) => ({ ...k, verify: key() }));
    onVerified();
  };

  const wait = sent === null ? 0 : Math.max(0, Math.ceil((sent.resendAt - now) / 1000));
  return (
    <>
      <h1 className="text-h1">{t('title')}</h1>
      <Card className="flex flex-col gap-3">
        <h2 className="text-h3">{t('privacyTitle')}</h2>
        <p className="text-body">{t('privacyNotice')}</p>
        <Link
          href="/legal/recipient-privacy"
          className="text-body font-semibold text-primary underline underline-offset-2"
        >
          {t('privacyLink')}
        </Link>
      </Card>
      <Card className="flex flex-col gap-4">
        {sent === null ? (
          <>
            <p className="text-body">{t('otpIntro')}</p>
            <Button
              size="lg"
              fullWidth
              loading={busy}
              loadingText={tc('pleaseWait')}
              onClick={() => void send()}
            >
              {t('sendCode')}
            </Button>
            {error !== null && (
              <p role="alert" className="text-body text-danger-text">
                {problem(error)}
              </p>
            )}
          </>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void verify(code);
            }}
          >
            <p className="text-body">{t('otpSent', { phone: sent.maskedPhone })}</p>
            <OtpInput
              value={code}
              onChange={setCode}
              onComplete={(value) => void verify(value)}
              label={tc('codeLabel')}
              digitLabel={(n, total) => tc('digitLabel', { n, total })}
              error={error === null ? undefined : problem(error)}
              disabled={busy}
              autoFocus
            />
            <Button
              type="submit"
              size="lg"
              fullWidth
              disabled={code.length !== 6}
              loading={busy}
              loadingText={tc('pleaseWait')}
            >
              {t('verify')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={wait > 0 || busy}
              onClick={() => void send()}
            >
              {wait > 0 ? t('resendIn', { seconds: wait }) : t('resend')}
            </Button>
          </form>
        )}
      </Card>
    </>
  );
}

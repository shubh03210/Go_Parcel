'use client';
// The code step of a handover (App Flow §5.4, §5.6, §6.7, §6.8, §7; custody spec §5, §12.1; HAND-004/006): "Show my
// code" (a tap reads it, never pre-fetched) or "Enter their code instead". A typed code goes through the offline queue:
// success only on the server's 2xx; without network "Saved — will verify when you're back online". When code entry is
// locked, the counterparty (sender, recipient) can get new codes after a WhatsApp OTP ("Get new codes"); the traveler
// is told to ask for them. Used by the party pages and the recipient page, so it takes its calls as props.
import { Button, cn, OtpInput } from '@goparcel/ui';
import { Eye, EyeOff, KeyRound, ShieldAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type ReactNode, useRef, useState } from 'react';
import type { Failure, Outcome } from '../auth/call';
import type { Schemas } from '../auth/client';
import type { SubmitResult } from './offline-queue';
import { failureOf, SavedOffline, useHandoverProblem } from './shared';

type CodeDisplay = Schemas['HandoverCodeDisplay'];
type OtpSent = Schemas['CodeRegenerateOtpSent'];
type Regenerated = Schemas['CodeRegenerated'];

export interface RegenerateCalls {
  /** Step 1: sends the WhatsApp OTP (202). `key` is the step's Idempotency-Key. */
  start(key: string): Promise<Outcome<OtpSent | Regenerated>>;
  /** Step 2: the OTP → new codes (200). */
  verify(otpId: string, otpCode: string, key: string): Promise<Outcome<OtpSent | Regenerated>>;
}

export interface CodeStepProps {
  /** Which view opens first (sender and recipient: their own code; traveler: the other party's code). */
  defaultMode: 'show' | 'enter';
  counterpartName: string;
  /** `GET …/codes/{stage}` — only after the tap. */
  showCode: () => Promise<Outcome<CodeDisplay>>;
  /** Sends the typed code (through the offline queue). */
  submitCode: (code: string) => Promise<SubmitResult | { state: 'FAILED' }>;
  /** A code entry of this stage is waiting in the queue (e.g. the page was reopened). */
  waiting: boolean;
  locked: boolean;
  /** Present for the counterparty (sender of PICKUP/RETURN, recipient): "Get new codes" after a lockout. */
  regenerate?: RegenerateCalls | undefined;
  /** Shown instead of the code entry while it cannot be used yet (e.g. the cash tap comes first, OP-3). */
  entryBlocked?: ReactNode;
  onVerified: () => void;
  /** The server changed the stage (locked, new codes): the page reads the delivery again. */
  onChanged: () => void;
}

export function CodeStep(outer: CodeStepProps) {
  const t = useTranslations('handover.codes');
  const [mode, setMode] = useState<'show' | 'enter'>(outer.defaultMode);
  // A lockout the server reported on this page (a refused code, or the code read) before the page read it again.
  const [lockedHere, setLockedHere] = useState(false);
  const props: CodeStepProps = {
    ...outer,
    locked: outer.locked || lockedHere,
    showCode: async () => {
      const result = await outer.showCode();
      if (result.ok && result.data.locked) setLockedHere(true);
      return result;
    },
    submitCode: async (code) => {
      const result = await outer.submitCode(code);
      if (
        result.state === 'REJECTED' &&
        (result.outcome.problemCode === 'CODE_LOCKED' || result.outcome.attemptsLeft === 0)
      ) {
        setLockedHere(true);
      }
      return result;
    },
  };
  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label={t('modeLabel')} className="grid grid-cols-2 gap-2">
        {(['show', 'enter'] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => {
              setMode(m);
            }}
            className={cn(
              'press min-h-12 rounded-control border px-3 text-body font-semibold',
              mode === m
                ? 'border-primary bg-primary-light text-primary'
                : 'border-border bg-surface text-dark',
            )}
          >
            {m === 'show' ? t('showMine') : t('enterTheirs', { name: props.counterpartName })}
          </button>
        ))}
      </div>
      {props.locked ? (
        <Locked
          {...props}
          onNewCodes={() => {
            setLockedHere(false);
            outer.onChanged();
          }}
        />
      ) : mode === 'show' ? (
        <ShowCode showCode={props.showCode} />
      ) : (
        (props.entryBlocked ?? <EnterCode {...props} />)
      )}
    </div>
  );
}

/** "Tap to show my code": a large code for the other party to read, with the phone warning. */
function ShowCode({ showCode }: { showCode: CodeStepProps['showCode'] }) {
  const t = useTranslations('handover.codes');
  const problem = useHandoverProblem();
  const [state, setState] = useState<
    | { kind: 'hidden' }
    | { kind: 'loading' }
    | { kind: 'shown'; code: string }
    | { kind: 'error'; failure: Failure }
  >({ kind: 'hidden' });
  const reveal = async () => {
    setState({ kind: 'loading' });
    const result = await showCode();
    setState(
      result.ok ? { kind: 'shown', code: result.data.code } : { kind: 'error', failure: result },
    );
  };
  return (
    <div className="flex flex-col items-center gap-3 rounded-card border border-border bg-surface px-4 py-5 text-center">
      {state.kind === 'shown' ? (
        <>
          <p className="text-small text-muted" id="my-code-label">
            {t('myCode')}
          </p>
          <p
            aria-labelledby="my-code-label"
            data-testid="my-code"
            className="font-mono text-[2.5rem] leading-none font-bold tracking-[0.3em] text-dark tabular-nums"
          >
            {state.code}
          </p>
          <NeverShare />
          <Button
            variant="ghost"
            onClick={() => {
              setState({ kind: 'hidden' });
            }}
          >
            <EyeOff aria-hidden="true" className="size-5" />
            {t('hide')}
          </Button>
        </>
      ) : (
        <>
          <Button
            size="lg"
            fullWidth
            loading={state.kind === 'loading'}
            loadingText={t('loading')}
            onClick={() => void reveal()}
          >
            <Eye aria-hidden="true" className="size-5" />
            {t('tapToShow')}
          </Button>
          <NeverShare />
          {state.kind === 'error' && (
            <p role="alert" className="text-body text-danger-text">
              {problem(state.failure)}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** "Never share your code by phone" beside every code (App Flow §7, custody spec §10.7). */
export function NeverShare() {
  const t = useTranslations('handover.codes');
  return (
    <p className="flex items-center justify-center gap-2 text-small font-semibold text-dark">
      <ShieldAlert aria-hidden="true" className="size-4 text-warning-text" />
      {t('neverShare')}
    </p>
  );
}

function EnterCode({ counterpartName, submitCode, waiting, onVerified, onChanged }: CodeStepProps) {
  const t = useTranslations('handover.codes');
  const tc = useTranslations('common');
  const problem = useHandoverProblem();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(waiting);
  const [error, setError] = useState<string | undefined>(undefined);
  // Follow the queue's waiting flag when it changes (React's "adjust state on a prop change" pattern).
  const [seenWaiting, setSeenWaiting] = useState(waiting);
  if (seenWaiting !== waiting) {
    setSeenWaiting(waiting);
    setSaved(waiting);
  }

  const send = async (value: string) => {
    if (busy || value.length !== 6) return;
    setBusy(true);
    setError(undefined);
    const result = await submitCode(value);
    setBusy(false);
    if (result.state === 'ACCEPTED') {
      onVerified();
      return;
    }
    if (result.state === 'QUEUED') {
      setSaved(true);
      setCode('');
      return;
    }
    if (result.state === 'FAILED') {
      setError(problem(failureOf(0)));
      return;
    }
    const { outcome } = result;
    setCode('');
    setError(
      problem(
        failureOf(outcome.status ?? 400, outcome.problemCode, outcome.attemptsLeft),
        counterpartName,
      ),
    );
    if (
      outcome.problemCode === 'CODE_LOCKED' ||
      outcome.attemptsLeft === 0 ||
      outcome.problemCode === 'STATE_CONFLICT'
    ) {
      onChanged();
    }
  };

  if (saved) {
    return <SavedOffline>{t('savedOfflineHint', { name: counterpartName })}</SavedOffline>;
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void send(code);
      }}
    >
      <p className="text-body">{t('enterHint', { name: counterpartName })}</p>
      <OtpInput
        value={code}
        onChange={setCode}
        onComplete={(value) => void send(value)}
        label={t('codeLabel', { name: counterpartName })}
        digitLabel={(n, total) => tc('digitLabel', { n, total })}
        error={error}
        disabled={busy}
      />
      <Button
        type="submit"
        size="lg"
        fullWidth
        disabled={code.length !== 6}
        loading={busy}
        loadingText={t('checking')}
      >
        <KeyRound aria-hidden="true" className="size-5" />
        {t('verify')}
      </Button>
    </form>
  );
}

/** Code entry locked: "Get new codes" for the counterparty (OTP), or who to ask. */
function Locked({
  counterpartName,
  regenerate,
  onNewCodes,
}: CodeStepProps & { onNewCodes: () => void }) {
  const t = useTranslations('handover.codes');
  const tc = useTranslations('common');
  const problem = useHandoverProblem();
  const [step, setStep] = useState<
    { kind: 'idle' } | { kind: 'otp'; otpId: string; resendAfterSeconds: number } | { kind: 'done' }
  >({ kind: 'idle' });
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const keys = useRef<{ start: string; verify: string } | null>(null);
  const keyOf = (step: 'start' | 'verify'): string => {
    keys.current ??= { start: crypto.randomUUID(), verify: crypto.randomUUID() };
    return keys.current[step];
  };
  const renew = (step: 'start' | 'verify'): void => {
    if (keys.current !== null) keys.current[step] = crypto.randomUUID();
  };

  const start = async () => {
    if (regenerate === undefined) return;
    setBusy(true);
    setError(null);
    const result = await regenerate.start(keyOf('start'));
    setBusy(false);
    if (!result.ok) {
      setError(result);
      if (result.status > 0 && result.status < 500) renew('start');
      return;
    }
    renew('start');
    if ('otpId' in result.data) {
      setStep({
        kind: 'otp',
        otpId: result.data.otpId,
        resendAfterSeconds: result.data.resendAfterSeconds,
      });
    }
  };

  const verify = async (value: string) => {
    if (regenerate === undefined || step.kind !== 'otp' || busy) return;
    setBusy(true);
    setError(null);
    const result = await regenerate.verify(step.otpId, value, keyOf('verify'));
    setBusy(false);
    if (!result.ok) {
      setError(result);
      setOtp('');
      if (result.status > 0 && result.status < 500) renew('verify');
      return;
    }
    renew('verify');
    setStep({ kind: 'done' });
    onNewCodes();
  };

  return (
    <div className="flex flex-col gap-3 rounded-card border border-danger/40 bg-danger-light px-4 py-4">
      <p role="alert" className="text-h3 text-danger-text">
        {t('locked')}
      </p>
      {regenerate === undefined ? (
        <p className="text-body text-dark">{t('askForNewCodes', { name: counterpartName })}</p>
      ) : step.kind === 'done' ? (
        <p role="status" className="text-body text-success-text">
          {t('newCodesReady')}
        </p>
      ) : step.kind === 'otp' ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void verify(otp);
          }}
        >
          <p className="text-body text-dark">{t('otpSent')}</p>
          <OtpInput
            value={otp}
            onChange={setOtp}
            onComplete={(value) => void verify(value)}
            label={tc('codeLabel')}
            digitLabel={(n, total) => tc('digitLabel', { n, total })}
            error={error === null ? undefined : problem(error)}
            disabled={busy}
            autoFocus
          />
          <Button
            type="submit"
            fullWidth
            disabled={otp.length !== 6}
            loading={busy}
            loadingText={t('checking')}
          >
            {t('confirmNewCodes')}
          </Button>
          <Button type="button" variant="ghost" onClick={() => void start()} disabled={busy}>
            {t('resend')}
          </Button>
        </form>
      ) : (
        <>
          <p className="text-body text-dark">{t('getNewCodesHint')}</p>
          <Button
            fullWidth
            size="lg"
            loading={busy}
            loadingText={t('loading')}
            onClick={() => void start()}
          >
            {t('getNewCodes')}
          </Button>
          {error !== null && (
            <p role="alert" className="text-body text-danger-text">
              {problem(error)}
            </p>
          )}
        </>
      )}
    </div>
  );
}

'use client';
// /money/payout-account (P5-10; money spec §12.1, §14; App Flow §6.9, §9; KYC-004, PD-07, PD-13, PD-56, PD-59) ⇢
// GET /me/beneficiaries: the current account (masked values only), the payout hold after a replacement, or the
// account in name review. Adding or changing: UPI or bank ⇢ POST /me/beneficiaries → the WhatsApp code → the selfie
// re-match → ⇢ POST /me/beneficiaries/:id/verify → ready (200) or in review (202) → `returnTo` or /money.
// - The code is kept in the page and sent with the selfie result in one verify call. A wrong code brings the code
//   step back (the selfie result is kept, money spec §12.3); "Resend code" is a new start (new code and selfie).
// - Stage A: the selfie is the in-page stub panel ⇢ POST /kyc/rematch/:attemptId/stub-result (alpha only, OP-16).
//   With a real provider the page opens the provider's selfie page (its return is wired with the vendor task).
// - 72 h hold notice only when replacing a verified account (PD-56). KYC not verified → "Verify identity" first.
// Served to SUSPENDED and RESTRICTED accounts (App Flow §3.3).
import { Banner, Button, Input, buttonClasses } from '@goparcel/ui';
import { BadgeCheck, FlaskConical, Hourglass } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call, codeOf, type Failure, invalidPaths } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { CodeStep } from '../auth/code-step';
import { goTo, withReturnTo } from '../auth/navigation';
import { useSession } from '../account/session';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { ChoiceChips, FormMessage, LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import { useMoneyProblem } from './shared';

type Kind = 'UPI' | 'BANK';
type View = Schemas['Beneficiaries'];
type Started = Schemas['BeneficiaryStarted'];
type Verified = Schemas['BeneficiaryVerified'];
type Details = Schemas['BeneficiaryStartRequest'];

const UPI = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
const ACCOUNT = /^[0-9]{9,18}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;

type Step =
  | { readonly kind: 'form' }
  | {
      readonly kind: 'code';
      readonly started: Started;
      readonly sentAt: number;
      readonly details: Details;
      readonly ref?: string | undefined;
      readonly error?: string | undefined;
    }
  | {
      readonly kind: 'selfie';
      readonly started: Started;
      readonly sentAt: number;
      readonly details: Details;
      readonly code: string;
    }
  | { readonly kind: 'done'; readonly result: Verified };

export function PayoutAccountScreen({
  returnTo,
  stubSelfie,
}: {
  returnTo: string | undefined;
  stubSelfie: boolean;
}) {
  const t = useTranslations('money');
  const tl = useTranslations('loading');
  const { state, reload } = useApi(() => api.GET('/api/v1/me/beneficiaries'), []);
  const [step, setStep] = useState<Step>({ kind: 'form' });

  const title = t('payoutTitle');
  if (step.kind === 'done') {
    return (
      <PageFrame title={title}>
        <Result result={step.result} returnTo={returnTo} />
      </PageFrame>
    );
  }
  if (state.kind !== 'ready') {
    return (
      <PageFrame title={title} intro={t('payoutIntro')}>
        {state.kind === 'error' ? (
          <LoadFailed failure={state.failure} onRetry={reload} />
        ) : (
          <Loading label={tl('label')} rows={2} />
        )}
      </PageFrame>
    );
  }
  return (
    <PageFrame title={title} intro={t('payoutIntro')}>
      {step.kind === 'form' && (
        <>
          <Current view={state.data} />
          <AccountForm
            replacing={state.data.current !== null}
            onStarted={(started, details) => {
              setStep({ kind: 'code', started, details, sentAt: Date.now() });
            }}
          />
        </>
      )}
      {(step.kind === 'code' || step.kind === 'selfie') && (
        <Verify
          step={step}
          stubSelfie={stubSelfie}
          onStep={setStep}
          onRestart={() => {
            setStep({ kind: 'form' });
            reload();
          }}
        />
      )}
    </PageFrame>
  );
}

function Current({ view }: { view: View }) {
  const t = useTranslations('money');
  const f = useFormat();
  return (
    <>
      {view.current !== null && (
        <Section title={t('current')}>
          <div className="flex flex-col gap-1">
            <span className="text-body font-semibold" data-testid="payout-current">
              {t(`kind.${view.current.kind}`)} · {view.current.masked}
            </span>
            <span className="text-small text-muted">
              {t('verifiedOn', { date: f.date(view.current.verifiedAt) })}
            </span>
          </div>
          {view.holdUntil !== null && (
            <Banner tone="warning" icon={<Hourglass />}>
              <span data-testid="payout-hold">
                {t('holdNotice', { date: f.dateTime(view.holdUntil) })}
              </span>
            </Banner>
          )}
        </Section>
      )}
      {view.pending?.status === 'IN_REVIEW' && (
        <FormMessage tone="info">{t('inReview', { masked: view.pending.masked })}</FormMessage>
      )}
    </>
  );
}

function AccountForm({
  replacing,
  onStarted,
}: {
  replacing: boolean;
  onStarted: (started: Started, details: Details) => void;
}) {
  const t = useTranslations('money');
  const tc = useTranslations('common');
  const { me } = useSession();
  const problemText = useMoneyProblem();
  const [kind, setKind] = useState<Kind>('UPI');
  const [upiId, setUpiId] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [errors, setErrors] = useState<Partial<Record<'upiId' | 'accountNumber' | 'ifsc', string>>>(
    {},
  );
  const [failure, setFailure] = useState<Failure | undefined>();
  const [busy, setBusy] = useState(false);

  if (
    me.kyc.status !== 'VERIFIED' ||
    (failure !== undefined && codeOf(failure) === 'KYC_REQUIRED')
  ) {
    return (
      <Section title={replacing ? t('changeTitle') : t('addTitle')}>
        <p className="text-body">{t('kycFirst')}</p>
        <Link
          href={
            me.kyc.status === 'IN_REVIEW'
              ? '/kyc/status'
              : withReturnTo('/kyc', '/money/payout-account')
          }
          className={buttonClasses({ fullWidth: true })}
        >
          {t('verifyIdentity')}
        </Link>
      </Section>
    );
  }

  const submit = async (): Promise<void> => {
    const details: Details =
      kind === 'UPI'
        ? { kind, upiId: upiId.trim() }
        : { kind, accountNumber: accountNumber.trim(), ifsc: ifsc.trim().toUpperCase() };
    const found: typeof errors = {};
    if (details.kind === 'UPI' && !UPI.test(details.upiId ?? '')) found.upiId = t('upiInvalid');
    if (details.kind === 'BANK') {
      if (!ACCOUNT.test(details.accountNumber ?? '')) found.accountNumber = t('accountInvalid');
      if (!IFSC.test(details.ifsc ?? '')) found.ifsc = t('ifscInvalid');
    }
    setErrors(found);
    setFailure(undefined);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    const result = await call(api.POST('/api/v1/me/beneficiaries', { body: details }));
    setBusy(false);
    if (result.ok) {
      onStarted(result.data, details);
      return;
    }
    if (codeOf(result) === 'VALIDATION_FAILED') {
      const paths = invalidPaths(result);
      setErrors({
        ...(paths.has('upiId') ? { upiId: t('upiInvalid') } : {}),
        ...(paths.has('accountNumber') ? { accountNumber: t('accountInvalid') } : {}),
        ...(paths.has('ifsc') ? { ifsc: t('ifscInvalid') } : {}),
      });
    }
    setFailure(result);
  };

  return (
    <Section title={replacing ? t('changeTitle') : t('addTitle')}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <ChoiceChips
          legend={t('kindLegend')}
          name="kind"
          value={kind}
          columns={2}
          options={[
            { value: 'UPI', label: t('kind.UPI') },
            { value: 'BANK', label: t('kind.BANK') },
          ]}
          onChange={(v) => {
            setKind(v);
            setErrors({});
          }}
        />
        {kind === 'UPI' ? (
          <Input
            label={t('upiLabel')}
            hint={t('upiHint')}
            error={errors.upiId}
            value={upiId}
            autoComplete="off"
            inputMode="email"
            onChange={(e) => {
              setUpiId(e.target.value);
            }}
          />
        ) : (
          <>
            <Input
              label={t('accountLabel')}
              error={errors.accountNumber}
              value={accountNumber}
              autoComplete="off"
              inputMode="numeric"
              onChange={(e) => {
                setAccountNumber(e.target.value.replace(/\s/g, ''));
              }}
            />
            <Input
              label={t('ifscLabel')}
              hint={t('ifscHint')}
              error={errors.ifsc}
              value={ifsc}
              autoComplete="off"
              autoCapitalize="characters"
              onChange={(e) => {
                setIfsc(e.target.value.toUpperCase());
              }}
            />
          </>
        )}
        {replacing && (
          <p className="text-small text-muted" data-testid="replace-notice">
            {t('replaceNotice')}
          </p>
        )}
        <FormMessage tone="error">
          {failure !== undefined && codeOf(failure) !== 'VALIDATION_FAILED'
            ? problemText(failure)
            : undefined}
        </FormMessage>
        <Button type="submit" size="lg" fullWidth loading={busy} loadingText={tc('pleaseWait')}>
          {t('continue')}
        </Button>
      </form>
    </Section>
  );
}

/** Codes after which this start cannot go on: only a new start (new code and selfie) helps. */
const RESTART = new Set(['SELFIE_MISMATCH', 'OTP_ALREADY_USED', 'NOT_FOUND', 'STATE_CONFLICT']);

function Verify({
  step,
  stubSelfie,
  onStep,
  onRestart,
}: {
  step: Extract<Step, { kind: 'code' } | { kind: 'selfie' }>;
  stubSelfie: boolean;
  onStep: (step: Step) => void;
  onRestart: () => void;
}) {
  const t = useTranslations('money');
  const ta = useTranslations('auth');
  const tc = useTranslations('common');
  const router = useRouter();
  const { me } = useSession();
  const problemText = useMoneyProblem();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | undefined>();

  const verify = async (
    code: string,
    ref: string,
    fromCode = false,
  ): Promise<Failure | undefined> => {
    const result = await call(
      api.POST('/api/v1/me/beneficiaries/{id}/verify', {
        params: { path: { id: step.started.beneficiaryId } },
        body: { challengeId: step.started.otp.challengeId, code, rematchProviderRef: ref },
      }),
    );
    if (result.ok) {
      onStep({ kind: 'done', result: result.data });
      return undefined;
    }
    const c = codeOf(result);
    if (c?.startsWith('OTP_') === true && !RESTART.has(c)) {
      // Wrong, expired or locked code: back to the code step (which shows it); the selfie result is kept.
      if (fromCode) return result;
      onStep({
        kind: 'code',
        started: step.started,
        sentAt: step.sentAt,
        details: step.details,
        ref,
        error: problemText(result),
      });
      return result;
    }
    setFailure(result);
    return result;
  };

  if (failure !== undefined) {
    const c = codeOf(failure);
    const reason = failure.problem?.['reason'];
    return (
      <div className="flex flex-col gap-3">
        <FormMessage tone="error">
          {problemText(failure)}
          {c === 'BENEFICIARY_INVALID' &&
            typeof reason === 'string' &&
            ['ACCOUNT_INVALID', 'ACCOUNT_CLOSED', 'UNSUPPORTED'].includes(reason) &&
            ` ${t(`invalidReason.${reason as 'ACCOUNT_INVALID'}`)}`}
        </FormMessage>
        <Button size="lg" fullWidth onClick={onRestart}>
          {t('startAgain')}
        </Button>
      </div>
    );
  }

  if (step.kind === 'code') {
    return (
      <Section title={t('codeTitle')}>
        {step.error !== undefined && <FormMessage tone="error">{step.error}</FormMessage>}
        <CodeStep
          key={step.started.otp.challengeId}
          last4={me.phoneLast4 ?? '····'}
          sentAt={step.sentAt}
          resendAfterSeconds={step.started.otp.resendAfterSeconds}
          onSubmit={async (code) => {
            if (step.ref !== undefined) return verify(code, step.ref, true);
            onStep({
              kind: 'selfie',
              started: step.started,
              sentAt: step.sentAt,
              details: step.details,
              code,
            });
            return undefined;
          }}
          onResend={async () => {
            const result = await call(api.POST('/api/v1/me/beneficiaries', { body: step.details }));
            if (!result.ok) return result;
            onStep({
              kind: 'code',
              started: result.data,
              sentAt: Date.now(),
              details: step.details,
            });
            return undefined;
          }}
        />
      </Section>
    );
  }

  const choose = async (outcome: 'MATCH' | 'NO_MATCH'): Promise<void> => {
    setBusy(true);
    const stub = await call(
      api.POST('/api/v1/kyc/rematch/{id}/stub-result', {
        params: { path: { id: step.started.rematch.attemptId } },
        body: { outcome },
      }),
    );
    if (!stub.ok) {
      setBusy(false);
      setFailure(stub);
      return;
    }
    await verify(step.code, stub.data.providerSessionRef);
    setBusy(false);
  };

  const url = step.started.rematch.provider.url;
  return (
    <Section title={t('selfieTitle')}>
      <p className="text-body text-muted">{t('selfieBody')}</p>
      {stubSelfie && url.startsWith('/') ? (
        <>
          <Banner tone="system" icon={<FlaskConical />}>
            {ta('selfieStubNotice')}
          </Banner>
          <p className="text-body text-muted">{ta('selfieStubBody')}</p>
          <div className="flex flex-col gap-2">
            <Button
              size="lg"
              fullWidth
              loading={busy}
              loadingText={tc('pleaseWait')}
              onClick={() => void choose('MATCH')}
            >
              {ta('selfieMatch')}
            </Button>
            <Button
              variant="outline"
              size="lg"
              fullWidth
              disabled={busy}
              onClick={() => void choose('NO_MATCH')}
            >
              {ta('selfieNoMatch')}
            </Button>
          </div>
        </>
      ) : (
        <Button
          size="lg"
          fullWidth
          onClick={() => {
            goTo(url, (href) => {
              router.push(href);
            });
          }}
        >
          {t('takeSelfie')}
        </Button>
      )}
    </Section>
  );
}

function Result({ result, returnTo }: { result: Verified; returnTo: string | undefined }) {
  const t = useTranslations('money');
  const f = useFormat();
  const review = result.status === 'IN_REVIEW';
  return (
    <div className="flex flex-col gap-4">
      <div
        role="status"
        className="flex flex-col gap-2 rounded-card border border-border bg-surface px-4 py-4"
      >
        <span className="flex items-center gap-2 text-h3">
          {review ? (
            <Hourglass aria-hidden className="size-5 text-warning" />
          ) : (
            <BadgeCheck aria-hidden className="size-5 text-success" />
          )}
          {review ? t('reviewTitle') : t('verifiedTitle')}
        </span>
        <p className="text-body">
          {review ? t('reviewBody') : t('verifiedBody', { masked: result.masked })}
        </p>
        {!review && result.holdUntil !== null && (
          <p className="text-body" data-testid="payout-hold">
            {t('holdNotice', { date: f.dateTime(result.holdUntil) })}
          </p>
        )}
      </div>
      <Link href={returnTo ?? '/money'} className={buttonClasses({ size: 'lg', fullWidth: true })}>
        {t('done')}
      </Link>
    </div>
  );
}

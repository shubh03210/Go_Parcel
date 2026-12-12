'use client';
// Identity verification (App Flow §2.4 `/kyc*`, §3.3 KYC gate; KYC-001, KYC-003, PRIV-001; access spec §8;
// Design Brief W5 stepper, W13 status).
// - `KycStart` (/kyc): the purpose notice and the document choice → ⇢ POST /kyc/sessions { method,
//   kycPurposeVersion, resume? } → the provider page (Stage A: the stub panel /kyc/verify).
// - `KycStubPanel` (/kyc/verify, alpha only, OP-16): the tester picks the outcome ⇢ POST
//   /kyc/sessions/{id}/stub-result → /kyc/status.
// - `KycStatusView` (/kyc/status): ⇢ GET /kyc/status; VERIFIED → Continue to `returnTo` (the action resumes
//   there, §8.4); REJECTED with retries → Try again; IN_REVIEW → "We'll notify you".
import { Banner, Button, Card, StatusBadge, type BadgeTone, buttonClasses } from '@goparcel/ui';
import { BadgeCheck, Clock, FlaskConical, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useSession } from '../account/session';
import { call, codeOf } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { goTo, withReturnTo } from '../auth/navigation';
import { useProblemText } from '../auth/problem-text';
import { type KycResume, UUID } from './resume';

type Method = Schemas['KycSessionRequest']['method'];
type KycStatus = Schemas['KycStatus'];
type Outcome = Schemas['KycStubResultRequest']['outcome'];

const METHODS: readonly Method[] = [
  'DIGILOCKER',
  'OFFLINE_EKYC',
  'DRIVING_LICENCE',
  'VOTER_ID',
  'PASSPORT',
];
const OUTCOMES: readonly Outcome[] = [
  'PASS',
  'INCONCLUSIVE',
  'FAIL',
  'DUPLICATE',
  'UNDER_AGE',
  'PROVIDER_DOWN',
];

const STATUS_TONE: Readonly<Record<KycStatus['status'], BadgeTone>> = {
  NOT_STARTED: 'neutral',
  PENDING: 'attention',
  IN_REVIEW: 'attention',
  VERIFIED: 'success',
  REJECTED: 'problem',
  REVERIFY_REQUIRED: 'attention',
};

function query(returnTo: string | undefined, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(extra);
  if (returnTo !== undefined) params.set('returnTo', returnTo);
  const s = params.toString();
  return s === '' ? '' : `?${s}`;
}

export function KycStart({
  returnTo,
  resume,
}: {
  returnTo: string | undefined;
  resume: KycResume | undefined;
}) {
  const t = useTranslations('kyc');
  const tc = useTranslations('common');
  const router = useRouter();
  const problemText = useProblemText();
  const { me, legal } = useSession();
  const [method, setMethod] = useState<Method>('DIGILOCKER');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const status = me.kyc.status;

  if (status === 'VERIFIED' || status === 'IN_REVIEW') {
    return (
      <Card className="flex flex-col gap-3">
        <p className="text-body">{t(status === 'VERIFIED' ? 'alreadyVerified' : 'inReviewBody')}</p>
        <Link
          href={`/kyc/status${query(returnTo)}`}
          className={buttonClasses({ variant: 'secondary' })}
        >
          {t('seeStatus')}
        </Link>
      </Card>
    );
  }

  const start = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    const result = await call(
      api.POST('/api/v1/kyc/sessions', {
        body: {
          method,
          kycPurposeVersion: legal.KYC_PURPOSE,
          ...(resume === undefined ? {} : { resume }),
        },
      }),
    );
    if (!result.ok) {
      setBusy(false);
      setError(problemText(result));
      return;
    }
    // The stub panel is on this site and keeps `returnTo`; a provider page returns to /kyc/status itself.
    const url = result.data.provider.url;
    const target =
      url.startsWith('/') && returnTo !== undefined
        ? `${url}${url.includes('?') ? '&' : '?'}returnTo=${encodeURIComponent(returnTo)}`
        : url;
    goTo(target, (href) => {
      router.push(href);
    });
  };

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <Card className="flex flex-col gap-2">
        <h2 className="flex items-center gap-2 text-h3">
          <ShieldCheck aria-hidden="true" className="size-5 text-primary" />
          {t('purposeTitle')}
        </h2>
        <p className="text-body text-muted">{t('purposeBody')}</p>
        <Link href="/legal/privacy" className="text-body font-semibold text-primary underline">
          {t('privacyLink')}
        </Link>
      </Card>
      {status === 'REJECTED' && (
        <Banner tone="warning">{t('retriesLeft', { count: me.kyc.retriesLeft })}</Banner>
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-body font-semibold">{t('methodLegend')}</legend>
        {METHODS.map((m) => (
          <label
            key={m}
            className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-control border px-4 text-body font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/30 ${
              method === m
                ? 'border-primary bg-primary-light text-primary'
                : 'border-border bg-surface'
            }`}
          >
            <input
              type="radio"
              name="method"
              value={m}
              checked={method === m}
              onChange={() => {
                setMethod(m);
              }}
              className="size-4 accent-primary"
            />
            {t(`methods.${m}`)}
          </label>
        ))}
      </fieldset>
      {error !== undefined && (
        <Banner tone="error" live>
          {error}
        </Banner>
      )}
      <Button type="submit" size="lg" fullWidth loading={busy} loadingText={tc('pleaseWait')}>
        {t('start')}
      </Button>
    </form>
  );
}

export function KycStubPanel({
  attemptId,
  returnTo,
}: {
  attemptId: string | undefined;
  returnTo: string | undefined;
}) {
  const t = useTranslations('kyc');
  const tc = useTranslations('common');
  const router = useRouter();
  const problemText = useProblemText();
  const { reload } = useSession();
  const [busy, setBusy] = useState<Outcome | undefined>();
  const [error, setError] = useState<string | undefined>();

  if (attemptId === undefined || !UUID.test(attemptId)) {
    return (
      <Card className="flex flex-col gap-3">
        <p className="text-body">{t('noAttempt')}</p>
        <Link href={`/kyc${query(returnTo)}`} className={buttonClasses({ variant: 'secondary' })}>
          {t('startAgain')}
        </Link>
      </Card>
    );
  }

  const choose = async (outcome: Outcome): Promise<void> => {
    setBusy(outcome);
    setError(undefined);
    const result = await call(
      api.POST('/api/v1/kyc/sessions/{id}/stub-result', {
        params: { path: { id: attemptId } },
        body: { outcome },
      }),
    );
    if (!result.ok) {
      setBusy(undefined);
      setError(
        codeOf(result) === 'STATE_CONFLICT' || codeOf(result) === 'NOT_FOUND'
          ? t('attemptFinished')
          : problemText(result),
      );
      return;
    }
    await reload();
    router.replace(`/kyc/status${query(returnTo)}`);
  };

  return (
    <div className="flex flex-col gap-5">
      <Banner tone="system" icon={<FlaskConical />}>
        {t('stubNotice')}
      </Banner>
      <p className="text-body text-muted">{t('stubBody')}</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {OUTCOMES.map((outcome) => (
          <Button
            key={outcome}
            variant={outcome === 'PASS' ? 'primary' : 'outline'}
            loading={busy === outcome}
            loadingText={tc('pleaseWait')}
            disabled={busy !== undefined}
            onClick={() => void choose(outcome)}
          >
            {t(`outcomes.${outcome}`)}
          </Button>
        ))}
      </div>
      {error !== undefined && (
        <Banner tone="error" live>
          {error}
        </Banner>
      )}
    </div>
  );
}

export function KycStatusView({ returnTo }: { returnTo: string | undefined }) {
  const t = useTranslations('kyc');
  const te = useTranslations('errors');
  const problemText = useProblemText();
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'ready'; kyc: KycStatus } | { kind: 'error'; text: string }
  >({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    void call(api.GET('/api/v1/kyc/status')).then((result) => {
      if (!live) return;
      setState(
        result.ok
          ? { kind: 'ready', kyc: result.data }
          : { kind: 'error', text: problemText(result) },
      );
    });
    return () => {
      live = false;
    };
    // problemText is a fresh function each render; the status is read once per visit.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per visit
  }, []);

  if (state.kind === 'loading') {
    return (
      <p role="status" className="text-body text-muted">
        {t('loading')}
      </p>
    );
  }
  if (state.kind === 'error') {
    return (
      <Banner tone="error" live>
        {state.text}
      </Banner>
    );
  }

  const { kyc } = state;
  const Icon =
    kyc.status === 'VERIFIED'
      ? BadgeCheck
      : kyc.status === 'REJECTED'
        ? ShieldAlert
        : kyc.status === 'PENDING' || kyc.status === 'IN_REVIEW'
          ? Clock
          : ShieldCheck;
  const tone = STATUS_TONE[kyc.status];
  const iconTone =
    tone === 'success'
      ? 'bg-success-light text-success-text'
      : tone === 'problem'
        ? 'bg-danger-light text-danger-text'
        : 'bg-warning-light text-warning-text';

  return (
    <div className="flex flex-col items-center gap-4 text-center" data-testid="kyc-status">
      <span
        aria-hidden="true"
        className={`flex size-14 items-center justify-center rounded-control ${iconTone}`}
      >
        <Icon className="size-7" />
      </span>
      <StatusBadge tone={tone}>{t(`statusName.${kyc.status}`)}</StatusBadge>
      <p className="text-body text-muted">
        {kyc.status === 'REJECTED'
          ? t('rejectedBody', {
              reason: t(`reasons.${kyc.outcomeReason ?? 'PROVIDER_REJECTED'}`),
              count: kyc.retriesLeft,
            })
          : t(`statusBody.${kyc.status}`)}
      </p>
      <div className="flex w-full flex-col gap-2">
        {kyc.status === 'VERIFIED' && (
          <Link
            href={returnTo ?? '/home'}
            className={buttonClasses({ size: 'lg', fullWidth: true })}
          >
            {t('continue')}
          </Link>
        )}
        {(kyc.status === 'NOT_STARTED' ||
          kyc.status === 'PENDING' ||
          kyc.status === 'REVERIFY_REQUIRED' ||
          (kyc.status === 'REJECTED' && kyc.retriesLeft > 0)) && (
          <Link
            href={withReturnTo('/kyc', returnTo)}
            className={buttonClasses({ size: 'lg', fullWidth: true })}
          >
            {kyc.status === 'REJECTED' ? t('tryAgain') : t('start')}
          </Link>
        )}
        {kyc.status !== 'VERIFIED' && (
          <Link
            href={returnTo ?? '/home'}
            className={buttonClasses({ variant: 'outline', size: 'lg', fullWidth: true })}
          >
            {returnTo === undefined ? te('goHome') : t('back')}
          </Link>
        )}
      </div>
    </div>
  );
}

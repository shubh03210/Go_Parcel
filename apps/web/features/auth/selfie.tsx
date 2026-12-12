'use client';
// The selfie step of AUTH-004 / PD-13 (access spec §9): recycled number at login, recovery, phone change.
// - `StartSelfie` ⇢ POST /auth/recovery/selfie START and opens the provider page; in Stage A that is the stub
//   panel `/kyc/selfie?attemptId=…` (access spec §9 "Stub selfie", OP-16).
// - `SelfieStubPanel` is that panel: the tester picks match or no match (⇢ …/selfie/stub-result), then the page
//   submits (⇢ …/selfie SUBMIT) and routes by the result.
import { Banner, Button } from '@goparcel/ui';
import { FlaskConical } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call, codeOf } from './call';
import { api, signIn, signOut } from './client';
import { type SelfieStep, selfieStep } from './flow-store';
import { destinationAfterSignIn, goTo } from './navigation';
import { useProblemText } from './problem-text';

export function StartSelfie({ step }: { step: SelfieStep }) {
  const t = useTranslations('auth');
  const tc = useTranslations('common');
  const router = useRouter();
  const problemText = useProblemText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const start = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    const result = await call(
      api.POST('/api/v1/auth/recovery/selfie', {
        body: { stepToken: step.stepToken, action: 'START' },
      }),
    );
    if (!result.ok) {
      setBusy(false);
      setError(codeOf(result) === 'UNAUTHENTICATED' ? t('stepExpired') : problemText(result));
      return;
    }
    if (!('provider' in result.data)) {
      setBusy(false);
      return;
    }
    goTo(result.data.provider.url, (href) => {
      router.push(href);
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <Button
        size="lg"
        fullWidth
        loading={busy}
        loadingText={tc('pleaseWait')}
        onClick={() => void start()}
      >
        {t('takeSelfie')}
      </Button>
      <p role="alert" className="text-small text-danger empty:hidden">
        {error}
      </p>
    </div>
  );
}

export function SelfieStubPanel({ attemptId }: { attemptId: string | undefined }) {
  const t = useTranslations('auth');
  const tc = useTranslations('common');
  const router = useRouter();
  const problemText = useProblemText();
  const [step] = useState(selfieStep.get);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  if (step === undefined || attemptId === undefined) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-body text-muted">{t('startAgainBody')}</p>
        <Link href="/login" className="font-semibold text-primary underline">
          {t('startAgain')}
        </Link>
      </div>
    );
  }

  const back = (result: SelfieStep['result']): void => {
    selfieStep.set({ ...step, result });
    router.replace(step.origin);
  };

  const choose = async (outcome: 'MATCH' | 'NO_MATCH'): Promise<void> => {
    setBusy(true);
    setError(undefined);
    const stub = await call(
      api.POST('/api/v1/auth/recovery/selfie/stub-result', {
        body: { stepToken: step.stepToken, attemptId, outcome },
      }),
    );
    if (!stub.ok) {
      setBusy(false);
      setError(codeOf(stub) === 'UNAUTHENTICATED' ? t('stepExpired') : problemText(stub));
      return;
    }
    const submit = await call(
      api.POST('/api/v1/auth/recovery/selfie', {
        body: {
          stepToken: step.stepToken,
          action: 'SUBMIT',
          providerSessionRef: stub.data.providerSessionRef,
          ...(step.phone === undefined ? {} : { phone: step.phone }),
        },
      }),
    );
    if (!submit.ok) {
      const code = codeOf(submit);
      if (code === 'SELFIE_MISMATCH' || code === 'PHONE_IN_USE') {
        back(code === 'SELFIE_MISMATCH' ? 'MISMATCH' : 'PHONE_IN_USE');
        return;
      }
      setBusy(false);
      setError(code === 'UNAUTHENTICATED' ? t('stepExpired') : problemText(submit));
      return;
    }
    const body = submit.data;
    if ('result' in body && body.result === 'SESSION') {
      signIn('user', body);
      selfieStep.set(undefined);
      router.replace(destinationAfterSignIn(body, step.returnTo));
      return;
    }
    // PHONE_CHANGED: every session of the account was ended (access spec §9.3); sign in with the new number.
    signOut('user');
    selfieStep.set(undefined);
    router.replace('/login?changed=1');
  };

  return (
    <div className="flex flex-col gap-5">
      <Banner tone="system" icon={<FlaskConical />}>
        {t('selfieStubNotice')}
      </Banner>
      <p className="text-body text-muted">{t('selfieStubBody')}</p>
      <div className="flex flex-col gap-2">
        <Button
          size="lg"
          fullWidth
          loading={busy}
          loadingText={tc('pleaseWait')}
          onClick={() => void choose('MATCH')}
        >
          {t('selfieMatch')}
        </Button>
        <Button
          variant="outline"
          size="lg"
          fullWidth
          disabled={busy}
          onClick={() => void choose('NO_MATCH')}
        >
          {t('selfieNoMatch')}
        </Button>
      </div>
      <p role="alert" className="text-small text-danger empty:hidden">
        {error}
      </p>
    </div>
  );
}

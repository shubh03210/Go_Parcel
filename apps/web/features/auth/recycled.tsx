'use client';
// `/login/recycled` (App Flow §3.1, PD-13): the number was inactive for a long time and the account has KYC,
// so a selfie must match before a session exists. No match → the result page: no access, still logged out
// (a support case is opened by the system, access spec §9.1).
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { selfieStep } from './flow-store';
import { StartSelfie } from './selfie';

export function RecycledStep() {
  const t = useTranslations('auth');
  const [step] = useState(selfieStep.get);

  // The no-match result is shown once.
  useEffect(() => {
    if (selfieStep.get()?.result !== undefined) selfieStep.set(undefined);
  }, []);

  if (step?.kind !== 'RECYCLED') {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-h1">{t('recycledTitle')}</h1>
        <p className="text-body text-muted">{t('startAgainBody')}</p>
        <Link href="/login" className="font-semibold text-primary underline">
          {t('startAgain')}
        </Link>
      </div>
    );
  }

  if (step.result === 'MISMATCH') {
    return (
      <div className="flex flex-col gap-4" data-testid="selfie-no-match">
        <h1 className="text-h1">{t('noMatchTitle')}</h1>
        <p className="text-body text-muted">{t('noMatchCaseBody')}</p>
        <Link href="/" className="font-semibold text-primary underline">
          {t('backToStart')}
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-h1">{t('recycledTitle')}</h1>
      <p className="text-body text-muted">{t('recycledBody')}</p>
      <StartSelfie step={step} />
    </div>
  );
}

'use client';
// Recovery and phone change (App Flow §3.2, AUTH-004, access spec §9.3):
// - `/recover` (logged out): old number + new number ⇢ POST /auth/phone-change (anonymous) → code to the new
//   number ⇢ POST /auth/otp/verify → selfie → number changed, every session ended → /login.
// - `/settings/phone` (logged in): new number only, with the user's token; otherwise the same.
// Results: no KYC on file or unknown old number → "We'll help you through support"; the new number already has
// an account → PHONE_IN_USE text; no selfie match → no change, a case is opened.
import { ANONYMOUS_HEADER } from '@goparcel/api-client';
import { Banner, Button } from '@goparcel/ui';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { call, codeOf, invalidPaths } from './call';
import { api } from './client';
import { CodeStep } from './code-step';
import { selfieStep, type SelfieStep } from './flow-store';
import { isIndianMobile, nationalDigits, toE164 } from './phone';
import { PhoneInput } from './phone-input';
import { useProblemText } from './problem-text';
import { StartSelfie } from './selfie';

type Mode = 'recover' | 'change';

type Stage =
  | { readonly kind: 'numbers' }
  | {
      readonly kind: 'code';
      readonly challengeId: string;
      readonly newPhone: string;
      readonly oldPhone: string | undefined;
      readonly sentAt: number;
      readonly resendAfterSeconds: number;
    }
  | { readonly kind: 'selfie'; readonly step: SelfieStep }
  | { readonly kind: 'support' }
  | { readonly kind: 'in-use' }
  | { readonly kind: 'no-match' };

const ORIGIN = { recover: '/recover', change: '/settings/phone' } as const;

function initialStage(mode: Mode): Stage {
  const step = selfieStep.get();
  if (step?.origin !== ORIGIN[mode]) return { kind: 'numbers' };
  if (step.result === 'MISMATCH') return { kind: 'no-match' };
  if (step.result === 'PHONE_IN_USE') return { kind: 'in-use' };
  return { kind: 'selfie', step };
}

export function NumberChangeFlow({ mode }: { mode: Mode }) {
  const t = useTranslations('auth');
  const tc = useTranslations('common');
  const locale = useLocale();
  const problemText = useProblemText();
  const [stage, setStage] = useState<Stage>(() => initialStage(mode));
  const [oldNumber, setOldNumber] = useState('');
  const [newNumber, setNewNumber] = useState('');
  const [errors, setErrors] = useState<{ old?: string; new?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const language = locale === 'hi' ? 'hi' : 'en';

  // A result is shown once; a later visit starts again.
  useEffect(() => {
    if (selfieStep.get()?.result !== undefined) selfieStep.set(undefined);
  }, []);

  const request = (newPhone: string, oldPhone: string | undefined) =>
    call(
      api.POST('/api/v1/auth/phone-change', {
        body: { newPhone, language, ...(oldPhone === undefined ? {} : { oldPhone }) },
        ...(mode === 'recover' ? { headers: { [ANONYMOUS_HEADER]: '1' } } : {}),
      }),
    );

  const sendCode = async (): Promise<void> => {
    const next: typeof errors = {};
    const oldDigits = nationalDigits(oldNumber);
    const newDigits = nationalDigits(newNumber);
    if (mode === 'recover' && !isIndianMobile(oldDigits)) next.old = t('phoneInvalid');
    if (!isIndianMobile(newDigits)) next.new = t('phoneInvalid');
    else if (mode === 'recover' && newDigits === oldDigits) next.new = t('sameNumber');
    setErrors(next);
    if (next.old !== undefined || next.new !== undefined) return;
    setBusy(true);
    const newPhone = toE164(newDigits);
    const oldPhone = mode === 'recover' ? toE164(oldDigits) : undefined;
    const result = await request(newPhone, oldPhone);
    setBusy(false);
    if (!result.ok) {
      const paths = invalidPaths(result);
      if (codeOf(result) === 'VALIDATION_FAILED' && paths.size > 0) {
        const sameAsCurrent = result.problem?.errors?.some((e) => e.code === 'same_as_current');
        setErrors({
          ...(paths.has('oldPhone') ? { old: t('phoneInvalid') } : {}),
          new: sameAsCurrent === true ? t('sameAsCurrent') : t('phoneInvalid'),
        });
      } else setErrors({ form: problemText(result) });
      return;
    }
    setStage({
      kind: 'code',
      challengeId: result.data.challengeId,
      newPhone,
      oldPhone,
      sentAt: Date.now(),
      resendAfterSeconds: result.data.resendAfterSeconds,
    });
  };

  if (stage.kind === 'support') {
    return <Result testId="recovery-support" title={t('supportTitle')} body={t('supportBody')} />;
  }
  if (stage.kind === 'in-use') {
    return <Result testId="recovery-in-use" title={t('inUseTitle')} body={t('inUseBody')} />;
  }
  if (stage.kind === 'no-match') {
    return (
      <Result testId="selfie-no-match" title={t('noMatchTitle')} body={t('noMatchNoChange')} />
    );
  }
  if (stage.kind === 'selfie') {
    return (
      <div className="flex flex-col gap-5">
        <p className="text-body text-muted">{t('recoverSelfieBody')}</p>
        <StartSelfie step={stage.step} />
      </div>
    );
  }
  if (stage.kind === 'code') {
    const verify = async (code: string): Promise<string | undefined> => {
      const result = await call(
        api.POST('/api/v1/auth/otp/verify', {
          body: { challengeId: stage.challengeId, code, phone: stage.newPhone },
        }),
      );
      if (!result.ok) {
        if (codeOf(result) === 'PHONE_IN_USE') {
          setStage({ kind: 'in-use' });
          return undefined;
        }
        return problemText(result);
      }
      if (result.data.result === 'SUPPORT_NEEDED') {
        setStage({ kind: 'support' });
        return undefined;
      }
      if (result.data.result === 'SELFIE_REQUIRED') {
        const step: SelfieStep = {
          kind: mode === 'recover' ? 'RECOVERY' : 'PHONE_CHANGE',
          stepToken: result.data.stepToken,
          phone: stage.newPhone,
          origin: ORIGIN[mode],
          returnTo: undefined,
        };
        selfieStep.set(step);
        setStage({ kind: 'selfie', step });
        return undefined;
      }
      return problemText({ ok: false, problem: undefined, status: 500, retryAfter: undefined });
    };
    const resend = async (): Promise<string | undefined> => {
      const result = await request(stage.newPhone, stage.oldPhone);
      if (!result.ok) return problemText(result);
      setStage({
        ...stage,
        challengeId: result.data.challengeId,
        sentAt: Date.now(),
        resendAfterSeconds: result.data.resendAfterSeconds,
      });
      return undefined;
    };
    return (
      <CodeStep
        last4={stage.newPhone.slice(-4)}
        sentAt={stage.sentAt}
        resendAfterSeconds={stage.resendAfterSeconds}
        onSubmit={verify}
        onResend={resend}
      />
    );
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void sendCode();
      }}
    >
      {mode === 'recover' && (
        <PhoneInput
          name="oldPhone"
          label={t('oldNumber')}
          hint={t('oldNumberHint')}
          value={oldNumber}
          onChange={setOldNumber}
          error={errors.old}
          autoFocus
        />
      )}
      <PhoneInput
        name="newPhone"
        label={t('newNumber')}
        hint={t('newNumberHint')}
        value={newNumber}
        onChange={setNewNumber}
        error={errors.new}
        autoFocus={mode === 'change'}
      />
      {errors.form !== undefined && (
        <Banner tone="error" live>
          {errors.form}
        </Banner>
      )}
      <Button type="submit" size="lg" fullWidth loading={busy} loadingText={tc('pleaseWait')}>
        {t('sendCode')}
      </Button>
    </form>
  );
}

function Result({ title, body, testId }: { title: string; body: string; testId: string }) {
  const t = useTranslations('auth');
  return (
    <div className="flex flex-col gap-4" data-testid={testId}>
      <h2 className="text-h2">{title}</h2>
      <p className="text-body text-muted">{body}</p>
      <Link href="/" className="font-semibold text-primary underline">
        {t('backToStart')}
      </Link>
    </div>
  );
}

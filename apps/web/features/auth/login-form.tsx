'use client';
// `/login` (App Flow §3.1, AUTH-001): the mobile number, the consent notice shown to everyone, and Send code
// (⇢ POST /auth/otp; the code comes on WhatsApp only, PD-59). A browser that had a session first tries a
// refresh and, if it works, goes straight on.
import { Button } from '@goparcel/ui';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { call } from './call';
import { api, ensureSession, hadSession } from './client';
import { pendingLogin } from './flow-store';
import { withReturnTo } from './navigation';
import { isIndianMobile, nationalDigits, toE164 } from './phone';
import { PhoneInput } from './phone-input';
import { useProblemText } from './problem-text';

export function LoginForm({ returnTo }: { returnTo: string | undefined }) {
  const t = useTranslations('auth');
  const tc = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const problemText = useProblemText();
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!hadSession()) return;
    void ensureSession('user').then((ok) => {
      if (ok) router.replace(returnTo ?? '/home');
    });
  }, [returnTo, router]);

  const send = async (): Promise<void> => {
    const digits = nationalDigits(phone);
    if (!isIndianMobile(digits)) {
      setError(t('phoneInvalid'));
      return;
    }
    setBusy(true);
    setError(undefined);
    const e164 = toE164(digits);
    const result = await call(
      api.POST('/api/v1/auth/otp', {
        body: { phone: e164, purpose: 'LOGIN', language: locale === 'hi' ? 'hi' : 'en' },
      }),
    );
    if (!result.ok) {
      setBusy(false);
      setError(
        result.problem?.code === 'VALIDATION_FAILED' ? t('phoneInvalid') : problemText(result),
      );
      return;
    }
    pendingLogin.set({
      challengeId: result.data.challengeId,
      phone: e164,
      resendAfterSeconds: result.data.resendAfterSeconds,
      sentAt: Date.now(),
      returnTo,
    });
    router.push(withReturnTo('/login/verify', returnTo));
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <PhoneInput
        name="phone"
        label={t('phoneLabel')}
        value={phone}
        onChange={(v) => {
          setPhone(v);
          setError(undefined);
        }}
        error={error}
        autoFocus
      />
      <p className="text-small text-muted">
        {t.rich('consentNotice', {
          terms: (chunks) => (
            <Link href="/legal/terms" className="font-semibold text-primary underline">
              {chunks}
            </Link>
          ),
          privacy: (chunks) => (
            <Link href="/legal/privacy" className="font-semibold text-primary underline">
              {chunks}
            </Link>
          ),
        })}
      </p>
      <Button type="submit" size="lg" fullWidth loading={busy} loadingText={tc('pleaseWait')}>
        {t('sendCode')}
      </Button>
      <Link
        href="/recover"
        className="mx-auto inline-flex min-h-11 items-center text-body font-semibold text-primary"
      >
        {t('changedNumber')}
      </Link>
    </form>
  );
}

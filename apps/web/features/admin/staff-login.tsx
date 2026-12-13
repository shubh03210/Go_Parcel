'use client';
// Staff sign-in on the admin host (ADMIN-001, PD-02; access spec §6.1, §11.2; App Flow §11.1 `/admin/login`):
// 1. number ⇢ POST /admin/auth/otp (the same answer for every number);
// 2. the WhatsApp code and the authenticator code ⇢ POST /admin/auth/verify; both are checked before any session
//    exists. A wrong authenticator code does not use up the WhatsApp code.
// 3. First sign-in without an enrolled authenticator: the server answers TOTP_ENROLMENT_REQUIRED with a new
//    secret (shown once) → the first authenticator code ⇢ POST /admin/auth/totp-enrolment → signed in.
import { Banner, Button, Input, OtpInput } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { type SyntheticEvent, useState } from 'react';
import { call, codeOf } from '../auth/call';
import { api, signIn } from '../auth/client';
import { isIndianMobile, nationalDigits, toE164 } from '../auth/phone';
import { PhoneInput } from '../auth/phone-input';
import { useProblemText } from '../auth/problem-text';

type Stage =
  | { readonly kind: 'phone' }
  | { readonly kind: 'codes'; readonly challengeId: string }
  | { readonly kind: 'enrol'; readonly stepToken: string; readonly otpauthUri: string };

/** The base32 secret of an otpauth:// URI, for typing into an authenticator by hand. */
function secretOf(uri: string): string | undefined {
  try {
    return new URL(uri).searchParams.get('secret') ?? undefined;
  } catch {
    return undefined;
  }
}

const sixDigits = (value: string): boolean => /^\d{6}$/.test(value);

export function StaffLogin() {
  const t = useTranslations('staffLogin');
  const tc = useTranslations('common');
  const router = useRouter();
  const problemText = useProblemText();
  const [stage, setStage] = useState<Stage>({ kind: 'phone' });
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [totp, setTotp] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [codeError, setCodeError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const done = (session: { accessToken: string; expiresAt: string }): void => {
    signIn('staff', session);
    router.replace('/');
  };

  const fail = (text: string): void => {
    setBusy(false);
    setError(text);
  };

  const requestCode = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault();
    const digits = nationalDigits(phone);
    if (!isIndianMobile(digits)) {
      setError(t('phoneInvalid'));
      return;
    }
    setBusy(true);
    setError(undefined);
    const result = await call(
      api.POST('/api/v1/admin/auth/otp', { body: { phone: toE164(digits) } }),
    );
    if (!result.ok) {
      fail(problemText(result));
      return;
    }
    setBusy(false);
    setStage({ kind: 'codes', challengeId: result.data.challengeId });
  };

  const verify = async (e: SyntheticEvent, challengeId: string): Promise<void> => {
    e.preventDefault();
    if (!sixDigits(code)) {
      setCodeError(t('codeRequired'));
      return;
    }
    if (totp !== '' && !sixDigits(totp)) {
      setError(t('totpInvalid'));
      return;
    }
    setBusy(true);
    setError(undefined);
    setCodeError(undefined);
    const result = await call(
      api.POST('/api/v1/admin/auth/verify', {
        body: { challengeId, code, ...(totp === '' ? {} : { totp }) },
      }),
    );
    if (!result.ok) {
      const c = codeOf(result);
      if (c === 'FORBIDDEN') fail(t('enrolmentClosed'));
      else if (c === 'TOTP_INVALID') {
        setTotp('');
        fail(t('totpWrong'));
      } else if (c?.startsWith('OTP_') === true) {
        // About the WhatsApp code: shown under the boxes, which are cleared and take focus again.
        setCode('');
        setBusy(false);
        setCodeError(problemText(result));
      } else fail(problemText(result));
      return;
    }
    const body = result.data;
    if (body.result === 'TOTP_ENROLMENT_REQUIRED') {
      setBusy(false);
      setTotp('');
      setStage({ kind: 'enrol', stepToken: body.stepToken, otpauthUri: body.otpauthUri });
      return;
    }
    done(body);
  };

  const enrol = async (e: SyntheticEvent, stepToken: string): Promise<void> => {
    e.preventDefault();
    if (!sixDigits(totp)) {
      setError(t('totpInvalid'));
      return;
    }
    setBusy(true);
    setError(undefined);
    const result = await call(
      api.POST('/api/v1/admin/auth/totp-enrolment', { body: { stepToken, totp } }),
    );
    if (!result.ok) {
      const c = codeOf(result);
      setTotp('');
      fail(
        c === 'FORBIDDEN'
          ? t('enrolmentClosed')
          : c === 'TOTP_INVALID'
            ? t('totpWrong')
            : c === 'UNAUTHENTICATED'
              ? t('enrolmentExpired')
              : problemText(result),
      );
      return;
    }
    done(result.data);
  };

  const errorBanner = error !== undefined && (
    <Banner tone="error" live>
      {error}
    </Banner>
  );

  if (stage.kind === 'enrol') {
    const secret = secretOf(stage.otpauthUri);
    return (
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(e) => void enrol(e, stage.stepToken)}
      >
        <h2 className="text-h2">{t('enrolTitle')}</h2>
        <p className="text-body text-muted">{t('enrolBody')}</p>
        <div className="flex flex-col gap-2 rounded-card border border-border bg-bg p-4">
          <p className="text-small font-semibold">{t('secretLabel')}</p>
          <code
            className="break-all rounded-control bg-surface px-3 py-2 text-body tracking-wider"
            data-testid="totp-secret"
          >
            {secret ?? stage.otpauthUri}
          </code>
          <p className="text-small font-semibold">{t('uriLabel')}</p>
          <code className="break-all text-small text-muted" data-testid="totp-uri">
            {stage.otpauthUri}
          </code>
        </div>
        <Input
          label={t('totpLabel')}
          name="totp"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={totp}
          onChange={(e) => {
            setTotp(e.target.value.replace(/\D/g, ''));
          }}
        />
        {errorBanner}
        <Button type="submit" size="lg" fullWidth loading={busy} loadingText={tc('pleaseWait')}>
          {t('confirmAndSignIn')}
        </Button>
      </form>
    );
  }

  if (stage.kind === 'codes') {
    return (
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(e) => void verify(e, stage.challengeId)}
      >
        <p className="text-body text-muted">{t('codeSent')}</p>
        <div className="flex flex-col gap-1.5">
          <p className="text-body font-semibold">{t('whatsappCode')}</p>
          <OtpInput
            value={code}
            onChange={(v) => {
              setCode(v);
              if (v.length > 0) setCodeError(undefined);
            }}
            label={t('whatsappCode')}
            digitLabel={(n, total) => tc('digitLabel', { n, total })}
            error={codeError}
            disabled={busy}
            compact
            autoFocus
          />
        </div>
        <Input
          label={t('totpLabel')}
          hint={t('totpHint')}
          name="totp"
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          value={totp}
          onChange={(e) => {
            setTotp(e.target.value.replace(/\D/g, ''));
          }}
        />
        {errorBanner}
        <Button type="submit" size="lg" fullWidth loading={busy} loadingText={tc('pleaseWait')}>
          {t('signIn')}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setStage({ kind: 'phone' });
            setCode('');
            setTotp('');
            setError(undefined);
            setCodeError(undefined);
          }}
        >
          {t('startAgain')}
        </Button>
      </form>
    );
  }

  return (
    <form noValidate className="flex flex-col gap-5" onSubmit={(e) => void requestCode(e)}>
      <PhoneInput
        name="phone"
        label={t('phoneLabel')}
        value={phone}
        onChange={(v) => {
          setPhone(v);
          setError(undefined);
        }}
        autoFocus
      />
      {errorBanner}
      <Button type="submit" size="lg" fullWidth loading={busy} loadingText={tc('pleaseWait')}>
        {t('sendCode')}
      </Button>
    </form>
  );
}

'use client';
// `/login/verify` (App Flow §3.1, AUTH-002): the code auto-submits (⇢ POST /auth/otp/verify) and the result
// routes: new or existing account → profile set-up, `returnTo` or /home; inactive number with KYC → selfie step
// (/login/recycled); suspended → /account/status. The Terms and Privacy versions shown on /login go with every
// verify; the server records them only when the account is created (PRIV-001).
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call } from './call';
import { api, signIn } from './client';
import { CodeStep } from './code-step';
import { pendingLogin, selfieStep } from './flow-store';
import { destinationAfterSignIn } from './navigation';
import { useProblemText } from './problem-text';

export function VerifyForm({ consent }: { consent: { terms: string; privacy: string } }) {
  const t = useTranslations('auth');
  const locale = useLocale();
  const router = useRouter();
  const problemText = useProblemText();
  const [pending, setPending] = useState(pendingLogin.get);

  if (pending === undefined) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-body text-muted">{t('startAgainBody')}</p>
        <Link href="/login" className="font-semibold text-primary underline">
          {t('startAgain')}
        </Link>
      </div>
    );
  }

  const submit = async (code: string): Promise<string | undefined> => {
    const result = await call(
      api.POST('/api/v1/auth/otp/verify', {
        body: { challengeId: pending.challengeId, code, phone: pending.phone, consent },
      }),
    );
    if (!result.ok) return problemText(result);
    const body = result.data;
    if (body.result === 'SESSION') {
      signIn('user', body);
      pendingLogin.set(undefined);
      router.replace(destinationAfterSignIn(body, pending.returnTo));
      return undefined;
    }
    if (body.result === 'SELFIE_REQUIRED') {
      selfieStep.set({
        kind: 'RECYCLED',
        stepToken: body.stepToken,
        origin: '/login/recycled',
        returnTo: pending.returnTo,
      });
      pendingLogin.set(undefined);
      router.replace('/login/recycled');
      return undefined;
    }
    // SUPPORT_NEEDED belongs to recovery, never to a LOGIN challenge.
    return problemText({ ok: false, problem: undefined, status: 500, retryAfter: undefined });
  };

  const resend = async (): Promise<string | undefined> => {
    const result = await call(
      api.POST('/api/v1/auth/otp', {
        body: { phone: pending.phone, purpose: 'LOGIN', language: locale === 'hi' ? 'hi' : 'en' },
      }),
    );
    if (!result.ok) return problemText(result);
    const next = {
      ...pending,
      challengeId: result.data.challengeId,
      resendAfterSeconds: result.data.resendAfterSeconds,
      sentAt: Date.now(),
    };
    pendingLogin.set(next);
    setPending(next);
    return undefined;
  };

  return (
    <CodeStep
      last4={pending.phone.slice(-4)}
      sentAt={pending.sentAt}
      resendAfterSeconds={pending.resendAfterSeconds}
      onSubmit={submit}
      onResend={resend}
    />
  );
}

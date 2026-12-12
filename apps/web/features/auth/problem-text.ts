'use client';
// Error messages of App Flow §9 for the access codes (access spec §12) and the generic ones. Texts are in the
// `apiErrors` message group.
import { useTranslations } from 'next-intl';
import type { Failure } from './call';

const KNOWN = new Set([
  'RATE_LIMITED',
  'OTP_EXPIRED',
  'OTP_LOCKED',
  'OTP_ALREADY_USED',
  'OTP_NOT_SENT',
  'SELFIE_MISMATCH',
  'ACCOUNT_SUSPENDED',
  'PHONE_IN_USE',
  'KYC_UNAVAILABLE',
  'KYC_SESSION_NOT_ALLOWED',
  'TOTP_INVALID',
  'FORBIDDEN',
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'SERVICE_PAUSED',
  'STATE_CONFLICT',
  'NOT_FOUND',
]);

export function useProblemText(): (failure: Failure) => string {
  const t = useTranslations('apiErrors');
  return (failure) => {
    const code = failure.problem?.code;
    if (code === 'OTP_INVALID') {
      const left = failure.problem?.['attemptsLeft'];
      return typeof left === 'number' ? t('OTP_INVALID_LEFT', { left }) : t('OTP_INVALID');
    }
    if (code === 'RATE_LIMITED') {
      const minutes = Math.max(1, Math.ceil((failure.retryAfter ?? 60) / 60));
      return t('RATE_LIMITED', { minutes });
    }
    if (code !== undefined && KNOWN.has(code)) return t(code);
    // App Flow §9: any 5xx or network failure.
    return t('generic', {
      code: failure.status === 0 ? 'NET' : (code ?? String(failure.status)),
    });
  };
}

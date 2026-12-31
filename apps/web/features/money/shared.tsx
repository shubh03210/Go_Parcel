'use client';
// Pieces shared by the money screens (P5-10; money spec §14): a ticking clock for countdowns, the "mm:ss" countdown,
// the provider-page redirect (OP-16: the checkout is a top-level navigation, never a script or frame on our pages)
// and the App Flow §9 texts of the money codes.
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import type { Failure } from '../auth/call';
import { useProblemText } from '../auth/problem-text';

/** "now", refreshed every `everyMs`. */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, everyMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [everyMs]);
  return now;
}

/** "m:ss" until an instant ("0:00" once passed). */
export function countdown(iso: string, now: number): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(iso) - now) / 1000));
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * Opens the provider's hosted page (checkout or payment link) as a top-level navigation. Only http(s) URLs: anything
 * else from the API is refused rather than followed.
 */
export function openProviderPage(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url, window.location.href);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  window.location.assign(parsed.href);
  return true;
}

/** App Flow §9 for the money codes, then the shared texts. */
export function useMoneyProblem(): (failure: Failure) => string {
  const t = useTranslations('money');
  const problemText = useProblemText();
  return (failure) => {
    switch (failure.problem?.code) {
      case 'PAYMENT_WINDOW_CLOSED':
        return t('windowClosed');
      case 'PAYMENT_UNAVAILABLE':
        return t('unavailable');
      case 'NO_DUES_OWED':
        return t('noDues');
      case 'SELFIE_MISMATCH':
        return t('mismatch');
      case 'BENEFICIARY_INVALID':
        return t('invalid');
      default:
        return problemText(failure);
    }
  };
}

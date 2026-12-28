'use client';
// App Flow §9 texts for the trip, vehicle and parcel codes (network spec §10.1, shipments spec §10), on top of the
// generic ones (problem-text.ts). ACCOUNT_RESTRICTED shows the first open reason as the §2.2 banners do.
import { useTranslations } from 'next-intl';
import type { Failure } from '../auth/call';
import { useProblemText } from '../auth/problem-text';
import { orderedReasons, reasonKey, type RestrictionReason } from '../account/restrictions';

const KNOWN = new Set([
  'TICKET_REQUIRED',
  'TRIP_TOO_SOON',
  'ROUTE_NOT_SUPPORTED',
  'TRIP_LOCKED',
  'TRIP_OVERLAP',
  'VEHICLE_INSURANCE_EXPIRED',
  'TRAVEL_SETUP_REQUIRED',
  'CANCEL_NOT_ALLOWED',
  'DUES_BLOCKED',
  'KYC_REQUIRED',
  'QUOTE_UNAVAILABLE',
]);

export function useMarketProblem(): (failure: Failure, mode?: string) => string {
  const t = useTranslations('network.errors');
  const ta = useTranslations('account.restriction');
  const generic = useProblemText();
  return (failure, mode) => {
    const problem = failure.problem;
    const code = problem?.code;
    if (code === 'ACCOUNT_RESTRICTED') {
      const reasons = Array.isArray(problem?.['restrictionReasons'])
        ? (problem['restrictionReasons'] as RestrictionReason[])
        : [];
      const [first] = orderedReasons(reasons);
      return ta(first === undefined ? 'other' : reasonKey(first));
    }
    if (code === 'DECLARED_VALUE_ABOVE_CAP') {
      const cap = problem?.['capPaise'];
      return typeof cap === 'number'
        ? t('DECLARED_VALUE_ABOVE_CAP', { cap: cap / 100 })
        : t('DECLARED_VALUE_ABOVE_CAP', { cap: 5000 });
    }
    if (code === 'SERVICE_PAUSED') {
      const key = problem?.['switchKey'];
      if (key === 'SWITCH-TRAVELER-ONBOARDING') return t('pausedOnboarding');
      if (key === 'SWITCH-NEW-BOOKINGS') return t('pausedBookings');
      if (key === 'SWITCH-CITY-PAIR') return t('pausedRoute');
      if (typeof key === 'string' && key.startsWith('SWITCH-MODE-')) {
        return t('pausedMode', { mode: mode ?? key.slice('SWITCH-MODE-'.length) });
      }
    }
    if (code !== undefined && KNOWN.has(code)) return t(code);
    return generic(failure);
  };
}

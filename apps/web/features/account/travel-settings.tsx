'use client';
// /settings/travel (App Flow §8, §6.1; PD-19; network spec §8.1): **Accept cash bookings** ⇢* GET / PATCH
// /me/travel-settings ⟳. Off by default. Turning it on the first time also creates the Travel Partner profile when
// there is none; while new Travel Partner sign-ups are paused (`SWITCH-TRAVELER-ONBOARDING`) a first opt-in fails
// with SERVICE_PAUSED. Turning it off later never changes trips already published (the per-trip switch stays).
import type { components } from '@goparcel/api-client';
import { Skeleton } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { call, codeOf, type Failure } from '../auth/call';
import { api } from '../auth/client';
import { useProblemText } from '../auth/problem-text';
import { SettingsSwitch } from './notification-settings';

type TravelSettingsBody = components['schemas']['TravelSettings'];

export function TravelSettings() {
  const t = useTranslations('settings');
  const problemText = useProblemText();
  const [settings, setSettings] = useState<TravelSettingsBody | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const message = (failure: Failure): string => {
    const code = codeOf(failure);
    if (code === 'SERVICE_PAUSED') return t('travelPaused');
    if (code === 'ACCOUNT_RESTRICTED') return t('travelRestricted');
    return problemText(failure);
  };

  useEffect(() => {
    let live = true;
    void call(api.GET('/api/v1/me/travel-settings')).then((result) => {
      if (!live) return;
      if (result.ok) setSettings(result.data);
      else setError(problemText(result));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, []);

  const change = async (cashOptIn: boolean): Promise<void> => {
    setBusy(true);
    setError(undefined);
    const result = await call(api.PATCH('/api/v1/me/travel-settings', { body: { cashOptIn } }));
    setBusy(false);
    if (result.ok) setSettings(result.data);
    else setError(message(result));
  };

  return (
    <div className="flex flex-col gap-3">
      {settings === undefined ? (
        error === undefined && <Skeleton className="h-24" />
      ) : (
        <SettingsSwitch
          label={t('cashSwitch')}
          hint={t('cashSwitchHint')}
          checked={settings.cashOptIn}
          disabled={busy}
          onChange={(v) => void change(v)}
        />
      )}
      <p role="alert" className="text-small text-danger empty:hidden">
        {error}
      </p>
    </div>
  );
}

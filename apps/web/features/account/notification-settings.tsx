'use client';
// /settings/notifications (App Flow §8, USER-002): WhatsApp updates (off → on-screen notifications only; codes
// the user asks for still come on WhatsApp, PD-59) and marketing (off by default). Each switch ⇢ PATCH
// /me/preferences ⟳; the server records the consent with its time and version.
import { cn } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { call } from '../auth/call';
import { api } from '../auth/client';
import { useProblemText } from '../auth/problem-text';
import { useSession } from './session';

type Key = 'whatsappOptIn' | 'marketingOptIn';

export function SettingsSwitch({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-4 rounded-card border border-border bg-surface p-4 shadow-sm">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <label htmlFor={id} className="text-body font-semibold">
          {label}
        </label>
        <p id={`${id}-hint`} className="text-small text-muted">
          {hint}
        </p>
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={`${id}-hint`}
        disabled={disabled}
        onClick={() => {
          onChange(!checked);
        }}
        className={cn(
          'press relative inline-flex h-8 w-14 shrink-0 items-center rounded-full transition-colors disabled:opacity-50',
          checked ? 'bg-primary' : 'bg-muted',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'inline-block size-6 rounded-full bg-white shadow-sm transition-transform',
            checked ? 'translate-x-7' : 'translate-x-1',
          )}
        />
      </button>
    </div>
  );
}

export function NotificationSettings() {
  const t = useTranslations('settings');
  const problemText = useProblemText();
  const { me, setMe } = useSession();
  const [busy, setBusy] = useState<Key | undefined>();
  const [error, setError] = useState<string | undefined>();

  const change = async (key: Key, value: boolean): Promise<void> => {
    setBusy(key);
    setError(undefined);
    const result = await call(api.PATCH('/api/v1/me/preferences', { body: { [key]: value } }));
    setBusy(undefined);
    if (result.ok) setMe({ ...me, preferences: result.data });
    else setError(problemText(result));
  };

  return (
    <div className="flex flex-col gap-3">
      <SettingsSwitch
        label={t('whatsappSwitch')}
        hint={t('whatsappSwitchHint')}
        checked={me.preferences.whatsappOptIn}
        disabled={busy !== undefined}
        onChange={(v) => void change('whatsappOptIn', v)}
      />
      <SettingsSwitch
        label={t('marketingSwitch')}
        hint={t('marketingSwitchHint')}
        checked={me.preferences.marketingOptIn}
        disabled={busy !== undefined}
        onChange={(v) => void change('marketingOptIn', v)}
      />
      <p role="alert" className="text-small text-danger empty:hidden">
        {error}
      </p>
    </div>
  );
}

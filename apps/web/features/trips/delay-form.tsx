'use client';
// /trips/:id/delay (App Flow §6.3; Design Brief W4; TRIP-005, network spec §4.7): how late, from which stop, and the
// reason* ("Outside my control" or "My reason" — it decides whether a later cancellation leaves a reliability mark)
// ⇢ POST /trips/:id/delay → /trips/:id. The new estimates are previewed before sending.
import { BackLink, Button, Input, Select } from '@goparcel/ui';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { plusMinutes, useFormat } from '../data/format';
import { localName, type MasterData, useMasterData } from '../data/master-data';
import { useMarketProblem } from '../data/problems';
import { useApi } from '../data/use-api';
import {
  ActionBar,
  ChoiceChips,
  FormMessage,
  focusFirstInvalid,
  LoadFailed,
  Loading,
  PageFrame,
  Section,
} from '../data/ui';

type Trip = Schemas['Trip'];

export function DelayForm({ tripId }: { tripId: string }) {
  const t = useTranslations('trips');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const { state, reload } = useApi(
    () => api.GET('/api/v1/trips/{id}', { params: { path: { id: tripId } } }),
    [tripId],
  );
  return (
    <PageFrame
      back={
        <BackLink href={`/trips/${tripId}`} as={Link}>
          {t('backToTrip')}
        </BackLink>
      }
      title={t('delay.title')}
      intro={t('delay.intro')}
    >
      {state.kind === 'error' ? (
        <LoadFailed failure={state.failure} onRetry={reload} />
      ) : master.state.kind === 'error' ? (
        <LoadFailed failure={master.state.failure} onRetry={master.retry} />
      ) : state.kind === 'loading' || master.state.kind === 'loading' ? (
        <Loading label={tl('label')} rows={2} />
      ) : (
        <DelayFields trip={state.data} master={master.state.data} />
      )}
    </PageFrame>
  );
}

function DelayFields({ trip, master }: { trip: Trip; master: MasterData }) {
  const t = useTranslations('trips');
  const tc = useTranslations('common');
  const locale = useLocale();
  const f = useFormat();
  const router = useRouter();
  const problemText = useMarketProblem();
  const [minutes, setMinutes] = useState('');
  const [fromSeq, setFromSeq] = useState(String(trip.stops[0]?.seq ?? 0));
  const [reason, setReason] = useState<'OUTSIDE_CONTROL' | 'OWN' | undefined>();
  const [errors, setErrors] = useState<Partial<Record<'minutes' | 'reason', string>>>({});
  const [message, setMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const delay = Number(minutes);
  const valid = minutes !== '' && Number.isInteger(delay) && delay >= 1 && delay <= 1440;

  const submit = async (): Promise<void> => {
    const next: typeof errors = {};
    if (!valid) next.minutes = t('delay.errors.minutes');
    if (reason === undefined) next.reason = t('delay.errors.reason');
    setErrors(next);
    if (Object.keys(next).length > 0 || reason === undefined) {
      focusFirstInvalid();
      return;
    }
    setBusy(true);
    const result = await call(
      api.POST('/api/v1/trips/{id}/delay', {
        params: { path: { id: trip.id } },
        body: { delayMinutes: delay, fromSeq: Number(fromSeq), reason },
      }),
    );
    setBusy(false);
    if (result.ok) router.push(`/trips/${trip.id}`);
    else setMessage(problemText(result));
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="flex flex-col gap-4"
    >
      <Section title={t('delay.howLate')}>
        <Select
          label={t('delay.fromStop')}
          value={fromSeq}
          onChange={(e) => {
            setFromSeq(e.target.value);
          }}
        >
          {trip.stops.map((s) => (
            <option key={s.id} value={s.seq}>
              {localName(master.place(s.placeId), locale) ?? t('unknownPlace')}
            </option>
          ))}
        </Select>
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={1440}
          label={t('delay.minutes')}
          hint={t('delay.minutesHint')}
          value={minutes}
          error={errors.minutes}
          onChange={(e) => {
            setMinutes(e.target.value);
          }}
        />
        {valid && (
          <ul className="flex flex-col gap-1 text-small text-muted" aria-live="polite">
            {trip.stops
              .filter((s) => s.seq >= Number(fromSeq))
              .map((s) => {
                const base = s.estArrival ?? s.schedArrival;
                return (
                  <li key={s.id} className="flex justify-between gap-2 tabular-nums">
                    <span>{localName(master.place(s.placeId), locale)}</span>
                    {base !== null && (
                      <span>
                        {t('nowExpected', { time: f.dateTime(plusMinutes(base, delay)) })}
                      </span>
                    )}
                  </li>
                );
              })}
          </ul>
        )}
      </Section>
      <ChoiceChips
        legend={t('delay.reason')}
        name="reason"
        columns={1}
        value={reason}
        error={errors.reason}
        options={[
          { value: 'OUTSIDE_CONTROL', label: t('delay.outside'), detail: t('delay.outsideHint') },
          { value: 'OWN', label: t('delay.own'), detail: t('delay.ownHint') },
        ]}
        onChange={(v) => {
          setReason(v);
        }}
      />
      <FormMessage>{message}</FormMessage>
      <ActionBar>
        <Button type="submit" fullWidth size="lg" loading={busy} loadingText={tc('pleaseWait')}>
          {t('delay.send')}
        </Button>
      </ActionBar>
    </form>
  );
}

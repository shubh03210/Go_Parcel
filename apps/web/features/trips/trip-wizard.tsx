'use client';
// Trip wizard (App Flow §6.2; Design Brief W5; TRIP-001, PD-24, PD-37; network spec §4.1–§4.5). /trips/new starts at
// step 1 (mode) and creates the DRAFT ⇢ POST /trips; every later **Next** autosaves ⇢ PATCH /trips/:id, and
// /trips/:id/edit reopens the same steps for a saved trip. Gates (App Flow §3.3): the Travel Partner checklist
// (profile + rules, OP-24) → /travel/onboarding; mode Car without a verified vehicle →
// /travel/vehicles/new?returnTo=/trips/new. Step 2 route: train number + date → stops prefilled from the schedule
// (⇢ GET /trains/:number/schedule; when the provider is down the stations are picked by hand), bus and car stops from
// the master list with arrival and planned halt. Step 3 (train, bus): coach, seat or GEN position, PNR (train; never
// shown again: the API returns only whether it is set) and the ticket. Step 4: capacity and cash for this trip.
// Step 5: review and **Publish** ▣ ⇢ POST /trips/:id/publish, with the App Flow §6.2 error routing.
import {
  COACH_PATTERN,
  GENERAL_COACH,
  PNR_PATTERN,
  TRAIN_NUMBER_PATTERN,
} from '@goparcel/contracts/network';
import { BackLink, Button, Input, Select, buttonClasses } from '@goparcel/ui';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { call, codeOf, type Failure, invalidPaths } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { withReturnTo } from '../auth/navigation';
import { SettingsSwitch } from '../account/notification-settings';
import { Confirm } from '../data/confirm';
import { istToIso, isoToIst, plusMinutes, useFormat } from '../data/format';
import { localName, type MasterData, useMasterData } from '../data/master-data';
import { useMarketProblem } from '../data/problems';
import {
  ActionBar,
  ChoiceChips,
  Facts,
  FormMessage,
  focusFirstInvalid,
  focusHeading,
  LoadFailed,
  Loading,
  PageFrame,
  Section,
} from '../data/ui';
import { travelReady } from '../travel/onboarding';
import { StopList } from './stops';
import { TicketState, TicketUpload } from './ticket-upload';

type Trip = Schemas['Trip'];
type Mode = Trip['mode'];
type Settings = Schemas['TravelSettings'];
type StopInput = Schemas['TripStopInput'];
type Patch = Schemas['TripUpdateRequest'];
export type StepKey = 'mode' | 'route' | 'seat' | 'capacity' | 'review';

const MODES: readonly Mode[] = ['TRAIN', 'BUS', 'CAR'];
const SEAT_PATTERN = /^[A-Z0-9/-]{1,8}$/;

export const stepsFor = (mode: Mode | undefined): readonly StepKey[] =>
  mode === 'CAR'
    ? ['mode', 'route', 'capacity', 'review']
    : ['mode', 'route', 'seat', 'capacity', 'review'];

const isStep = (value: string | undefined): value is StepKey =>
  value === 'mode' ||
  value === 'route' ||
  value === 'seat' ||
  value === 'capacity' ||
  value === 'review';

/** Where a VALIDATION_FAILED path is fixed (publish completeness, network spec §4.2). */
function stepOfPath(path: string): StepKey {
  if (/^(coach|seat|seatPosition|pnr|ticket)/.test(path)) return 'seat';
  if (path.startsWith('capacity')) return 'capacity';
  return 'route';
}

type Save = (body: Patch) => Promise<Failure | undefined>;

type Load =
  | { kind: 'loading' }
  | { kind: 'error'; failure: Failure; retry: () => void }
  | { kind: 'ready'; settings: Settings; master: MasterData };

export function TripWizard({ tripId, step: stepParam }: { tripId?: string; step?: string }) {
  const t = useTranslations('trips');
  const tl = useTranslations('loading');
  const router = useRouter();
  const master = useMasterData();
  const [settings, setSettings] = useState<Settings | Failure | undefined>();
  const [trip, setTrip] = useState<Trip | Failure | undefined>();
  const [round, setRound] = useState(0);
  const [step, setStep] = useState<StepKey>(
    isStep(stepParam) ? stepParam : tripId === undefined ? 'mode' : 'route',
  );
  const [message, setMessage] = useState<string | undefined>();

  useEffect(() => {
    let live = true;
    void call(api.GET('/api/v1/me/travel-settings')).then((r) => {
      if (live) setSettings(r.ok ? r.data : r);
    });
    if (tripId !== undefined) {
      void call(api.GET('/api/v1/trips/{id}', { params: { path: { id: tripId } } })).then((r) => {
        if (live) setTrip(r.ok ? r.data : r);
      });
    }
    return () => {
      live = false;
    };
  }, [tripId, round]);

  const ready = settings !== undefined && !('ok' in settings) ? settings : undefined;
  useEffect(() => {
    if (ready !== undefined && !travelReady(ready)) router.replace('/travel/onboarding');
  }, [ready, router]);

  const retry = () => {
    setSettings(undefined);
    setTrip(undefined);
    setRound((r) => r + 1);
    master.retry();
  };
  let load: Load = { kind: 'loading' };
  if (settings !== undefined && 'ok' in settings)
    load = { kind: 'error', failure: settings, retry };
  else if (trip !== undefined && 'ok' in trip) load = { kind: 'error', failure: trip, retry };
  else if (master.state.kind === 'error')
    load = { kind: 'error', failure: master.state.failure, retry };
  else if (
    ready !== undefined &&
    travelReady(ready) &&
    master.state.kind === 'ready' &&
    (tripId === undefined || trip !== undefined)
  )
    load = { kind: 'ready', settings: ready, master: master.state.data };

  const current = trip !== undefined && !('ok' in trip) ? trip : undefined;
  const steps = stepsFor(current?.mode);
  const index = Math.max(0, steps.indexOf(step));

  const go = (next: StepKey, note?: string): void => {
    setStep(next);
    setMessage(note);
    if (current !== undefined) {
      window.history.replaceState(null, '', `/trips/${current.id}/edit?step=${next}`);
    }
    window.scrollTo({ top: 0 });
    focusHeading();
  };

  const save: Save = async (body) => {
    if (current === undefined) return undefined;
    const result = await call(
      api.PATCH('/api/v1/trips/{id}', { params: { path: { id: current.id } }, body }),
    );
    if (result.ok) {
      setTrip(result.data);
      return undefined;
    }
    return result;
  };

  const refresh = async (): Promise<void> => {
    if (current === undefined) return;
    const r = await call(api.GET('/api/v1/trips/{id}', { params: { path: { id: current.id } } }));
    if (r.ok) setTrip(r.data);
  };

  const back =
    current === undefined ? (
      <BackLink href="/trips" as={Link}>
        {t('listTitle')}
      </BackLink>
    ) : (
      <BackLink href={`/trips/${current.id}`} as={Link}>
        {t('backToTrip')}
      </BackLink>
    );

  const title = t(`steps.${step}`);
  const progress = (
    <div className="flex flex-col gap-2">
      <p className="text-small font-semibold text-muted">
        {t('stepOf', { n: index + 1, total: steps.length })}
      </p>
      <div aria-hidden="true" className="flex gap-1.5">
        {steps.map((s, i) => (
          <span
            key={s}
            className={`h-1.5 flex-1 rounded-full ${i <= index ? 'bg-primary' : 'bg-border'}`}
          />
        ))}
      </div>
    </div>
  );

  if (load.kind !== 'ready') {
    return (
      <PageFrame back={back} title={tripId === undefined ? t('create') : t('editTitle')}>
        {load.kind === 'loading' ? (
          <Loading label={tl('label')} />
        ) : (
          <LoadFailed failure={load.failure} onRetry={load.retry} />
        )}
      </PageFrame>
    );
  }

  const prev = (): void => {
    const p = steps[index - 1];
    if (p !== undefined && !(p === 'mode' && current !== undefined)) go(p);
  };
  const nextStep = (): void => {
    const n = steps[index + 1];
    if (n !== undefined) go(n);
  };
  const canGoBack = index > 0 && !(index === 1 && current !== undefined);

  return (
    <PageFrame back={back} title={title} badge={progress}>
      <FormMessage>{message}</FormMessage>
      {step === 'mode' || current === undefined ? (
        <ModeStep
          settings={load.settings}
          onCreated={(created) => {
            setTrip(created);
            window.history.replaceState(null, '', `/trips/${created.id}/edit?step=route`);
            setStep('route');
            setMessage(undefined);
            focusHeading();
          }}
          onMessage={setMessage}
        />
      ) : step === 'route' ? (
        current.mode === 'TRAIN' ? (
          <TrainRoute trip={current} master={load.master} save={save} onNext={nextStep} />
        ) : (
          <ManualRoute trip={current} master={load.master} save={save} onNext={nextStep} />
        )
      ) : step === 'seat' ? (
        <SeatStep
          trip={current}
          save={save}
          onNext={nextStep}
          onBack={canGoBack ? prev : undefined}
          onTicket={() => void refresh()}
        />
      ) : step === 'capacity' ? (
        <CapacityStep
          trip={current}
          settings={load.settings}
          save={save}
          onNext={nextStep}
          onBack={prev}
        />
      ) : (
        <ReviewStep trip={current} master={load.master} onBack={prev} onGo={go} />
      )}
    </PageFrame>
  );
}

function StepButtons({
  onBack,
  busy,
  nextLabel,
  onNext,
}: {
  onBack: (() => void) | undefined;
  busy: boolean;
  nextLabel?: string;
  onNext?: () => void;
}) {
  const t = useTranslations('trips');
  const tc = useTranslations('common');
  return (
    <ActionBar>
      {onBack !== undefined && (
        <Button variant="outline" onClick={onBack}>
          {tc('back')}
        </Button>
      )}
      <Button
        type={onNext === undefined ? 'submit' : 'button'}
        onClick={onNext}
        loading={busy}
        loadingText={tc('pleaseWait')}
        className="ml-auto min-w-32"
      >
        {nextLabel ?? t('next')}
      </Button>
    </ActionBar>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Step 1 — mode

function ModeStep({
  settings,
  onCreated,
  onMessage,
}: {
  settings: Settings;
  onCreated: (trip: Trip) => void;
  onMessage: (message: string | undefined) => void;
}) {
  const t = useTranslations('trips');
  const tn = useTranslations('network');
  const router = useRouter();
  const problemText = useMarketProblem();
  const [mode, setMode] = useState<Mode | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    if (mode === undefined) {
      setError(t('errors.mode'));
      focusFirstInvalid();
      return;
    }
    if (mode === 'CAR' && !settings.vehicles.some((v) => v.status === 'VERIFIED')) {
      // App Flow §3.3 car-documents gate.
      if (settings.vehicles.length === 0) {
        router.push(withReturnTo('/travel/vehicles/new', '/trips/new'));
        return;
      }
      onMessage(t('errors.vehicleInReview'));
      return;
    }
    setBusy(true);
    const result = await call(api.POST('/api/v1/trips', { body: { mode } }));
    setBusy(false);
    if (result.ok) onCreated(result.data);
    else if (codeOf(result) === 'TRAVEL_SETUP_REQUIRED') router.replace('/travel/onboarding');
    else onMessage(problemText(result));
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <ChoiceChips
        legend={t('modeLegend')}
        name="mode"
        columns={1}
        value={mode}
        error={error}
        options={MODES.map((m) => ({
          value: m,
          label: tn(`mode.${m}`),
          detail: t(`modeHint.${m}`),
        }))}
        onChange={(m) => {
          setMode(m);
          setError(undefined);
        }}
      />
      <StepButtons onBack={undefined} busy={busy} />
    </form>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Step 2 — route

function trainStopsOf(stops: readonly Schemas['TrainScheduleStop'][]): StopInput[] {
  return stops.map((s) => ({
    placeId: s.placeId,
    schedArrival: s.schedArrival ?? s.schedDeparture,
    schedDeparture: s.schedDeparture ?? s.schedArrival,
    haltMinutes: s.haltMinutes,
  }));
}

/** India date (YYYY-MM-DD) of an instant: the trip's travel date is the boarding stop's departure date. */
const istDate = (iso: string): string => isoToIst(iso).slice(0, 10);

type Lookup =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'found'; stops: Schemas['TrainScheduleStop'][]; dropped: number }
  | { kind: 'unavailable' };

function TrainRoute({
  trip,
  master,
  save,
  onNext,
}: {
  trip: Trip;
  master: MasterData;
  save: Save;
  onNext: () => void;
}) {
  const t = useTranslations('trips');
  const locale = useLocale();
  const f = useFormat();
  const problemText = useMarketProblem();
  const [number, setNumber] = useState(trip.trainNumber ?? '');
  const [date, setDate] = useState(trip.travelDate ?? '');
  const [lookup, setLookup] = useState<Lookup>({ kind: 'idle' });
  const [board, setBoard] = useState(0);
  const [alight, setAlight] = useState(0);
  const [errors, setErrors] = useState<Partial<Record<'number' | 'date' | 'stops', string>>>({});
  const [message, setMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const find = async (): Promise<void> => {
    const next: typeof errors = {};
    if (!TRAIN_NUMBER_PATTERN.test(number)) next.number = t('errors.trainNumber');
    if (date === '') next.date = t('errors.date');
    setErrors(next);
    setMessage(undefined);
    if (Object.keys(next).length > 0) {
      focusFirstInvalid();
      return;
    }
    setLookup({ kind: 'loading' });
    const result = await call(
      api.GET('/api/v1/trains/{number}/schedule', {
        params: { path: { number }, query: { date } },
      }),
    );
    if (!result.ok) {
      setLookup({ kind: 'idle' });
      if (result.status === 404) setErrors({ number: t('errors.trainNotFound') });
      else setMessage(problemText(result));
      return;
    }
    if (!result.data.available || result.data.stops === undefined) {
      setLookup({ kind: 'unavailable' });
      return;
    }
    const stops = result.data.stops;
    setBoard(0);
    setAlight(Math.max(0, stops.length - 1));
    setLookup({ kind: 'found', stops, dropped: result.data.droppedStations ?? 0 });
  };

  if (lookup.kind === 'unavailable') {
    return (
      <div className="flex flex-col gap-4">
        <FormMessage tone="info">{t('route.scheduleUnavailable')}</FormMessage>
        <ManualRoute
          trip={trip}
          master={master}
          save={save}
          onNext={onNext}
          train={{ trainNumber: number, travelDate: date }}
        />
      </div>
    );
  }

  const submit = async (): Promise<void> => {
    if (lookup.kind !== 'found') {
      if (trip.stops.length >= 2 && number === trip.trainNumber && date === trip.travelDate) {
        onNext();
        return;
      }
      setErrors({ stops: t('errors.findTrain') });
      focusFirstInvalid();
      return;
    }
    if (alight <= board) {
      setErrors({ stops: t('errors.alightAfterBoard') });
      focusFirstInvalid();
      return;
    }
    const stops = trainStopsOf(lookup.stops.slice(board, alight + 1));
    const boarding = stops[0]?.schedDeparture;
    setBusy(true);
    const failure = await save({
      trainNumber: number,
      travelDate: boarding === null || boarding === undefined ? date : istDate(boarding),
      stops,
    });
    setBusy(false);
    if (failure === undefined) onNext();
    else setMessage(problemText(failure));
  };

  const stationLabel = (s: Schemas['TrainScheduleStop']): string => {
    const name = localName(master.place(s.placeId), locale) ?? s.stationCode;
    const time = s.schedDeparture ?? s.schedArrival;
    return time === null
      ? `${name} (${s.stationCode})`
      : `${name} (${s.stationCode}) · ${f.dateTime(time)}`;
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Section title={t('route.train')}>
        <Input
          label={t('route.trainNumber')}
          hint={t('route.trainNumberHint')}
          inputMode="numeric"
          autoComplete="off"
          maxLength={5}
          value={number}
          error={errors.number}
          onChange={(e) => {
            setNumber(e.target.value.replace(/\D/g, ''));
          }}
        />
        <Input
          type="date"
          label={t('route.trainDate')}
          hint={t('route.trainDateHint')}
          value={date}
          error={errors.date}
          onChange={(e) => {
            setDate(e.target.value);
          }}
        />
        <Button
          variant="secondary"
          onClick={() => void find()}
          loading={lookup.kind === 'loading'}
          loadingText={t('route.finding')}
          className="self-start"
        >
          {t('route.find')}
        </Button>
      </Section>
      {lookup.kind === 'found' ? (
        <Section title={t('route.yourStops')}>
          {lookup.dropped > 0 && (
            <p className="text-small text-muted">{t('route.dropped', { count: lookup.dropped })}</p>
          )}
          <Select
            label={t('route.board')}
            value={String(board)}
            onChange={(e) => {
              setBoard(Number(e.target.value));
            }}
          >
            {lookup.stops.map((s, i) => (
              <option key={s.placeId} value={i} disabled={i === lookup.stops.length - 1}>
                {stationLabel(s)}
              </option>
            ))}
          </Select>
          <Select
            label={t('route.alight')}
            value={String(alight)}
            error={errors.stops}
            onChange={(e) => {
              setAlight(Number(e.target.value));
            }}
          >
            {lookup.stops.map((s, i) => (
              <option key={s.placeId} value={i} disabled={i <= board}>
                {stationLabel(s)}
              </option>
            ))}
          </Select>
          <ol className="flex flex-col gap-1 text-small text-muted" data-testid="schedule-stops">
            {lookup.stops.slice(board, alight + 1).map((s, i, all) => (
              <li key={s.placeId} className="flex justify-between gap-2 tabular-nums">
                <span>
                  {i + 1}. {localName(master.place(s.placeId), locale) ?? s.stationCode}
                </span>
                <span>
                  {i > 0 && i < all.length - 1 && t('halt', { minutes: s.haltMinutes })}
                  {i > 0 && i < all.length - 1 && ' · '}
                  {f.km(s.cumDistanceM - (all[0]?.cumDistanceM ?? 0))}
                </span>
              </li>
            ))}
          </ol>
        </Section>
      ) : (
        trip.stops.length > 0 && (
          <Section title={t('route.savedStops')}>
            <StopList stops={trip.stops} master={master} />
            <p aria-live="polite" className="text-small text-danger empty:hidden">
              {errors.stops}
            </p>
          </Section>
        )
      )}
      {lookup.kind !== 'found' && trip.stops.length === 0 && (
        <p aria-live="polite" className="text-small text-danger empty:hidden">
          {errors.stops}
        </p>
      )}
      <FormMessage>{message}</FormMessage>
      <StepButtons onBack={undefined} busy={busy} />
    </form>
  );
}

interface Row {
  key: number;
  cityId: string;
  placeId: string;
  arrival: string;
  halt: string;
}

const PLACE_TYPE: Readonly<Record<Mode, Schemas['Place']['type']>> = {
  TRAIN: 'STATION',
  BUS: 'BUS_STAND',
  CAR: 'MEETING_POINT',
};

let rowKey = 0;

function ManualRoute({
  trip,
  master,
  save,
  onNext,
  train,
}: {
  trip: Trip;
  master: MasterData;
  save: Save;
  onNext: () => void;
  /** Train stations picked by hand when the schedule provider is down (network spec OP-20). */
  train?: { trainNumber: string; travelDate: string };
}) {
  const t = useTranslations('trips');
  const locale = useLocale();
  const problemText = useMarketProblem();
  const type = PLACE_TYPE[trip.mode];
  const defaultHalt = trip.mode === 'CAR' ? '10' : '5';
  const [rows, setRows] = useState<Row[]>(() => {
    const saved = trip.stops.map((s) => ({
      key: ++rowKey,
      cityId: master.place(s.placeId)?.cityId ?? '',
      placeId: s.placeId,
      arrival: isoToIst(s.schedArrival),
      halt: s.haltMinutes === null ? defaultHalt : String(s.haltMinutes),
    }));
    if (saved.length >= 2) return saved;
    return [0, 1].map(() => ({
      key: ++rowKey,
      cityId: '',
      placeId: '',
      arrival: '',
      halt: defaultHalt,
    }));
  });
  const [vehicleId, setVehicleId] = useState(trip.vehicleId ?? '');
  const [vehicles, setVehicles] = useState<Schemas['Vehicle'][] | undefined>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (trip.mode !== 'CAR') return;
    let live = true;
    void call(api.GET('/api/v1/vehicles')).then((r) => {
      if (!live || !r.ok) return;
      const verified = r.data.items.filter((v) => v.status === 'VERIFIED');
      setVehicles(verified);
      if (verified.length === 1 && verified[0] !== undefined) {
        setVehicleId((current) => (current === '' ? (verified[0]?.id ?? '') : current));
      }
    });
    return () => {
      live = false;
    };
  }, [trip.mode]);

  const placesOfType = master.places.filter((p) => p.type === type);
  const cityIds = new Set(placesOfType.map((p) => p.cityId));
  const cities = master.cities.filter((c) => cityIds.has(c.id));

  const update = (key: number, patch: Partial<Row>): void => {
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const submit = async (): Promise<void> => {
    const next: Record<string, string> = {};
    if (trip.mode === 'CAR' && vehicleId === '') next['vehicle'] = t('errors.vehicle');
    let previous: string | undefined;
    rows.forEach((r, i) => {
      if (r.placeId === '') next[`place${String(i)}`] = t('errors.place');
      const iso = istToIso(r.arrival);
      if (iso === undefined) next[`arrival${String(i)}`] = t('errors.time');
      else if (previous !== undefined && iso <= previous)
        next[`arrival${String(i)}`] = t('errors.notIncreasing');
      if (iso !== undefined) previous = iso;
      const halt = Number(r.halt);
      if (r.halt === '' || !Number.isInteger(halt) || halt < 0 || halt > 1440)
        next[`halt${String(i)}`] = t('errors.halt');
    });
    setErrors(next);
    setMessage(undefined);
    if (Object.keys(next).length > 0) {
      focusFirstInvalid();
      return;
    }
    const stops: StopInput[] = rows.map((r) => {
      const arrival = istToIso(r.arrival) ?? '';
      const halt = Number(r.halt);
      return {
        placeId: r.placeId,
        schedArrival: arrival,
        haltMinutes: halt,
        ...(train === undefined ? {} : { schedDeparture: plusMinutes(arrival, halt) }),
      };
    });
    const first = stops[0]?.schedArrival;
    setBusy(true);
    const failure = await save({
      stops,
      ...(trip.mode === 'CAR' ? { vehicleId } : {}),
      ...(train === undefined
        ? {}
        : {
            trainNumber: train.trainNumber,
            travelDate: first === null || first === undefined ? train.travelDate : istDate(first),
          }),
    });
    setBusy(false);
    if (failure === undefined) {
      onNext();
      return;
    }
    const paths = invalidPaths(failure);
    if (paths.has('vehicleId')) {
      setErrors({ vehicle: t('errors.vehicle') });
      focusFirstInvalid();
    } else setMessage(problemText(failure));
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {trip.mode === 'CAR' && (
        <Section title={t('route.vehicle')}>
          {vehicles === undefined ? null : vehicles.length === 0 ? (
            <p className="text-body text-muted">
              {t('errors.noVerifiedVehicle')}{' '}
              <Link href="/travel/vehicles" className="font-semibold text-primary underline">
                {t('route.myVehicles')}
              </Link>
            </p>
          ) : (
            <Select
              label={t('route.vehicle')}
              value={vehicleId}
              error={errors['vehicle']}
              onChange={(e) => {
                setVehicleId(e.target.value);
              }}
            >
              <option value="">{t('route.choose')}</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.makeModel} · {v.registrationMasked}
                </option>
              ))}
            </Select>
          )}
        </Section>
      )}
      <p className="text-body text-muted">{t(`route.manualHint.${trip.mode}`)}</p>
      <ol className="flex flex-col gap-3">
        {rows.map((r, i) => {
          const label =
            i === 0
              ? t('route.origin')
              : i === rows.length - 1
                ? t('route.destination')
                : t('route.stopN', { n: i + 1 });
          return (
            <li key={r.key}>
              <Section title={label}>
                <Select
                  label={t('route.city')}
                  value={r.cityId}
                  onChange={(e) => {
                    update(r.key, { cityId: e.target.value, placeId: '' });
                  }}
                >
                  <option value="">{t('route.choose')}</option>
                  {cities.map((c) => (
                    <option key={c.id} value={c.id}>
                      {localName(c, locale)}
                    </option>
                  ))}
                </Select>
                <Select
                  label={t(`route.place.${trip.mode}`)}
                  value={r.placeId}
                  disabled={r.cityId === ''}
                  error={errors[`place${String(i)}`]}
                  onChange={(e) => {
                    update(r.key, { placeId: e.target.value });
                  }}
                >
                  <option value="">{t('route.choose')}</option>
                  {placesOfType
                    .filter((p) => p.cityId === r.cityId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {localName(p, locale)}
                        {p.code === null ? '' : ` (${p.code})`}
                      </option>
                    ))}
                </Select>
                <Input
                  type="datetime-local"
                  label={i === 0 ? t('route.departureTime') : t('route.arrivalTime')}
                  value={r.arrival}
                  error={errors[`arrival${String(i)}`]}
                  onChange={(e) => {
                    update(r.key, { arrival: e.target.value });
                  }}
                />
                <Input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={1440}
                  label={t('route.haltLabel')}
                  hint={trip.mode === 'CAR' ? t('route.haltHintCar') : t('route.haltHint')}
                  value={r.halt}
                  error={errors[`halt${String(i)}`]}
                  onChange={(e) => {
                    update(r.key, { halt: e.target.value });
                  }}
                />
                {rows.length > 2 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="self-start"
                    onClick={() => {
                      setRows((all) => all.filter((x) => x.key !== r.key));
                    }}
                  >
                    {t('route.removeStop')}
                  </Button>
                )}
              </Section>
            </li>
          );
        })}
      </ol>
      <Button
        variant="outline"
        className="self-start"
        disabled={rows.length >= 20}
        onClick={() => {
          setRows((all) => [
            ...all.slice(0, -1),
            { key: ++rowKey, cityId: '', placeId: '', arrival: '', halt: defaultHalt },
            ...all.slice(-1),
          ]);
        }}
      >
        {t('route.addStop')}
      </Button>
      <FormMessage>{message}</FormMessage>
      <StepButtons onBack={undefined} busy={busy} />
    </form>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Step 3 — seat and ticket (train, bus)

function SeatStep({
  trip,
  save,
  onNext,
  onBack,
  onTicket,
}: {
  trip: Trip;
  save: Save;
  onNext: () => void;
  onBack: (() => void) | undefined;
  onTicket: () => void;
}) {
  const t = useTranslations('trips');
  const problemText = useMarketProblem();
  const [coach, setCoach] = useState(trip.coach ?? '');
  const [seat, setSeat] = useState(trip.seat ?? '');
  const [position, setPosition] = useState(trip.seatPosition ?? '');
  const [pnr, setPnr] = useState('');
  const [errors, setErrors] = useState<
    Partial<Record<'coach' | 'seat' | 'position' | 'pnr', string>>
  >({});
  const [message, setMessage] = useState<string | undefined>();
  const [ticketNote, setTicketNote] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const general = coach === GENERAL_COACH;
  const isTrain = trip.mode === 'TRAIN';
  const canUpload =
    trip.status === 'DRAFT' ||
    trip.ticket === null ||
    trip.ticket.status === 'REJECTED' ||
    trip.ticket.status === 'NEEDS_REUPLOAD';

  const submit = async (): Promise<void> => {
    const next: typeof errors = {};
    if (!COACH_PATTERN.test(coach)) next.coach = t('errors.coach');
    if (general && (position.trim().length === 0 || position.length > 60))
      next.position = t('errors.position');
    if (!general && !SEAT_PATTERN.test(seat)) next.seat = t('errors.seat');
    if (isTrain && pnr !== '' && !PNR_PATTERN.test(pnr)) next.pnr = t('errors.pnr');
    if (isTrain && pnr === '' && !trip.pnrSet) next.pnr = t('errors.pnr');
    setErrors(next);
    setMessage(undefined);
    if (Object.keys(next).length > 0) {
      focusFirstInvalid();
      return;
    }
    setBusy(true);
    const failure = await save({
      coach,
      ...(general ? { seatPosition: position.trim(), seat: null } : { seat, seatPosition: null }),
      ...(isTrain && pnr !== '' ? { pnr } : {}),
    });
    setBusy(false);
    if (failure === undefined) {
      setPnr('');
      onNext();
      return;
    }
    const paths = invalidPaths(failure);
    const mapped: typeof errors = {};
    if (paths.has('coach')) mapped.coach = t('errors.coach');
    if (paths.has('seat')) mapped.seat = t('errors.seat');
    if (paths.has('seatPosition')) mapped.position = t('errors.position');
    if (paths.has('pnr')) mapped.pnr = t('errors.pnr');
    if (Object.keys(mapped).length > 0) {
      setErrors(mapped);
      focusFirstInvalid();
    } else setMessage(problemText(failure));
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Section title={t('seat.title')}>
        <Input
          label={isTrain ? t('seat.coach') : t('seat.busCoach')}
          hint={isTrain ? t('seat.coachHint') : t('seat.busCoachHint')}
          autoCapitalize="characters"
          autoComplete="off"
          maxLength={4}
          value={coach}
          error={errors.coach}
          onChange={(e) => {
            setCoach(e.target.value.toUpperCase());
          }}
        />
        {general ? (
          <Input
            label={t('seat.position')}
            hint={t('seat.positionHint')}
            maxLength={60}
            value={position}
            error={errors.position}
            onChange={(e) => {
              setPosition(e.target.value);
            }}
          />
        ) : (
          <Input
            label={t('seat.seat')}
            autoCapitalize="characters"
            autoComplete="off"
            maxLength={8}
            value={seat}
            error={errors.seat}
            onChange={(e) => {
              setSeat(e.target.value.toUpperCase());
            }}
          />
        )}
        {isTrain && (
          <Input
            label={t('seat.pnr')}
            hint={trip.pnrSet ? t('seat.pnrSaved') : t('seat.pnrHint')}
            inputMode="numeric"
            autoComplete="off"
            maxLength={10}
            value={pnr}
            error={errors.pnr}
            onChange={(e) => {
              setPnr(e.target.value.replace(/\D/g, ''));
            }}
          />
        )}
      </Section>
      <Section title={t('ticket.title')}>
        <div className="flex items-center justify-between gap-3">
          <span className="text-body">{t('ticket.current')}</span>
          <TicketState ticket={trip.ticket} />
        </div>
        <FormMessage tone="success">{ticketNote}</FormMessage>
        {canUpload && (
          <TicketUpload
            tripId={trip.id}
            onUploaded={() => {
              setTicketNote(t('ticket.uploaded'));
              onTicket();
            }}
          />
        )}
      </Section>
      <FormMessage>{message}</FormMessage>
      <StepButtons onBack={onBack} busy={busy} />
    </form>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Step 4 — capacity and cash

function CapacityStep({
  trip,
  settings,
  save,
  onNext,
  onBack,
}: {
  trip: Trip;
  settings: Settings;
  save: Save;
  onNext: () => void;
  onBack: () => void;
}) {
  const t = useTranslations('trips');
  const problemText = useMarketProblem();
  const sizes = ['S', 'M', 'L'] as const;
  const [slots, setSlots] = useState<Record<'S' | 'M' | 'L', string>>({
    S: String(trip.capacity?.S.total ?? 0),
    M: String(trip.capacity?.M.total ?? 0),
    L: String(trip.capacity?.L.total ?? 0),
  });
  const [weight, setWeight] = useState(
    trip.capacity === null ? '' : String(trip.capacity.weightCapG / 1000),
  );
  const [cash, setCash] = useState(trip.cashEnabled && settings.cashOptIn);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    const next: Record<string, string> = {};
    const counts = { S: Number(slots.S), M: Number(slots.M), L: Number(slots.L) };
    for (const s of sizes) {
      if (slots[s] === '' || !Number.isInteger(counts[s]) || counts[s] < 0 || counts[s] > 50)
        next[s] = t('errors.slots');
    }
    if (Object.keys(next).length === 0 && counts.S + counts.M + counts.L === 0)
      next['S'] = t('errors.noSlots');
    const kg = Number(weight);
    if (weight === '' || !Number.isFinite(kg) || kg <= 0 || kg > 1000)
      next['weight'] = t('errors.weight');
    setErrors(next);
    setMessage(undefined);
    if (Object.keys(next).length > 0) {
      focusFirstInvalid();
      return;
    }
    setBusy(true);
    const capacity: Schemas['TripCapacityInput'] = { weightCapG: Math.round(kg * 1000) };
    for (const s of sizes) if (counts[s] > 0) capacity[s] = counts[s];
    const failure = await save({ capacity, cashEnabled: cash });
    setBusy(false);
    if (failure === undefined) {
      onNext();
      return;
    }
    const issues = failure.problem?.errors ?? [];
    const mapped: Record<string, string> = {};
    for (const issue of issues) {
      const m = /^capacity\.(S|M|L)$/.exec(issue.path);
      if (m?.[1] !== undefined)
        mapped[m[1]] =
          issue.code === 'class_not_allowed' ? t('errors.classNotAllowed') : t('errors.slots');
      if (issue.path === 'capacity.weightCapG' || issue.path === 'capacity')
        mapped['weight'] =
          issue.code === 'above_mode_cap' ? t('errors.aboveModeCap') : t('errors.weight');
    }
    if (Object.keys(mapped).length > 0) {
      setErrors(mapped);
      focusFirstInvalid();
    } else setMessage(problemText(failure));
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Section title={t('capacity.title')}>
        <p className="text-small text-muted">{t('capacity.intro')}</p>
        <div className="grid grid-cols-3 gap-3">
          {sizes.map((s) => (
            <Input
              key={s}
              type="number"
              inputMode="numeric"
              min={0}
              max={50}
              label={t('capacity.slots', { size: s })}
              value={slots[s]}
              error={errors[s]}
              onChange={(e) => {
                setSlots((all) => ({ ...all, [s]: e.target.value }));
              }}
            />
          ))}
        </div>
        <Input
          type="number"
          inputMode="decimal"
          min={0}
          step={0.5}
          label={t('capacity.weight')}
          hint={t('capacity.weightHint')}
          value={weight}
          error={errors['weight']}
          onChange={(e) => {
            setWeight(e.target.value);
          }}
        />
      </Section>
      {settings.cashOptIn ? (
        <SettingsSwitch
          label={t('capacity.cash')}
          hint={t('capacity.cashHint')}
          checked={cash}
          disabled={false}
          onChange={setCash}
        />
      ) : (
        <p className="text-small text-muted">
          {t('capacity.cashOff')}{' '}
          <Link href="/settings/travel" className="font-semibold text-primary underline">
            {t('capacity.cashSettings')}
          </Link>
        </p>
      )}
      <FormMessage>{message}</FormMessage>
      <StepButtons onBack={onBack} busy={busy} />
    </form>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Step 5 — review and publish

function ReviewStep({
  trip,
  master,
  onBack,
  onGo,
}: {
  trip: Trip;
  master: MasterData;
  onBack: () => void;
  onGo: (step: StepKey, note?: string) => void;
}) {
  const t = useTranslations('trips');
  const tn = useTranslations('network');
  const tc = useTranslations('common');
  const router = useRouter();
  const f = useFormat();
  const problemText = useMarketProblem();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | undefined>();
  const draft = trip.status === 'DRAFT';
  const mode = tn(`mode.${trip.mode}`);

  const publish = async (): Promise<void> => {
    setBusy(true);
    setMessage(undefined);
    const result = await call(
      api.POST('/api/v1/trips/{id}/publish', { params: { path: { id: trip.id } } }),
    );
    setBusy(false);
    setOpen(false);
    if (result.ok) {
      router.push(`/trips/${trip.id}?published=${result.data.status}`);
      return;
    }
    const code = codeOf(result);
    const text = problemText(result, mode);
    switch (code) {
      case 'TICKET_REQUIRED':
        onGo('seat', text);
        return;
      case 'TRIP_TOO_SOON':
      case 'TRIP_OVERLAP':
        onGo('route', text);
        return;
      case 'ROUTE_NOT_SUPPORTED':
        router.push('/trips?notice=ROUTE_NOT_SUPPORTED');
        return;
      case 'VEHICLE_INSURANCE_EXPIRED':
        router.push('/travel/vehicles?notice=VEHICLE_INSURANCE_EXPIRED');
        return;
      case 'KYC_REQUIRED': {
        const kyc = result.problem?.['kycStatus'];
        if (kyc === 'IN_REVIEW') router.push('/kyc/status');
        else
          router.push(
            `/kyc?returnTo=${encodeURIComponent(`/trips/${trip.id}/edit?step=review`)}&resume=PUBLISH_TRIP&entityId=${trip.id}`,
          );
        return;
      }
      case 'VALIDATION_FAILED': {
        const first = result.problem?.errors?.[0]?.path;
        onGo(first === undefined ? 'route' : stepOfPath(first), tn('errors.incomplete'));
        return;
      }
      default:
        setMessage(text);
    }
  };

  const cap = trip.capacity;
  const slots =
    cap === null
      ? t('review.notSet')
      : (['S', 'M', 'L'] as const)
          .filter((s) => cap[s].total > 0)
          .map((s) => `${s} × ${String(cap[s].total)}`)
          .join(', ') || t('review.notSet');

  const summary: ReactNode = (
    <>
      <Section title={t('review.route')}>
        <Facts
          rows={[
            [t('review.mode'), mode],
            trip.trainNumber !== null && [t('route.trainNumber'), trip.trainNumber],
          ]}
        />
        {trip.stops.length > 0 ? (
          <StopList stops={trip.stops} master={master} showDistance />
        ) : (
          <p className="text-body text-muted">{t('review.noStops')}</p>
        )}
        <p className="text-small text-muted">
          {trip.stops.some((s) => s.cumDistanceM !== null)
            ? t('review.distanceDone')
            : t(`review.distanceSource.${trip.mode}`)}
        </p>
      </Section>
      {trip.mode !== 'CAR' && (
        <Section title={t('seat.title')}>
          <Facts
            rows={[
              [t('seat.coach'), trip.coach ?? t('review.notSet')],
              trip.seatPosition !== null
                ? [t('seat.position'), trip.seatPosition]
                : [t('seat.seat'), trip.seat ?? t('review.notSet')],
              trip.mode === 'TRAIN' && [
                t('seat.pnr'),
                trip.pnrSet ? t('review.pnrSaved') : t('review.notSet'),
              ],
              [t('ticket.title'), <TicketState key="ticket" ticket={trip.ticket} />],
            ]}
          />
        </Section>
      )}
      <Section title={t('capacity.title')}>
        <Facts
          rows={[
            [t('review.slots'), slots],
            [t('capacity.weight'), cap === null ? t('review.notSet') : f.kg(cap.weightCapG)],
            [t('capacity.cash'), trip.cashEnabled ? t('review.yes') : t('review.no')],
          ]}
        />
      </Section>
    </>
  );

  return (
    <div className="flex flex-col gap-4">
      {summary}
      {draft && <p className="text-small text-muted">{t(`review.after.${trip.mode}`)}</p>}
      <FormMessage>{message}</FormMessage>
      <ActionBar>
        <Button variant="outline" onClick={onBack}>
          {tc('back')}
        </Button>
        {draft ? (
          <>
            <Button
              className="ml-auto min-w-32"
              onClick={() => {
                setOpen(true);
              }}
            >
              {t('review.publish')}
            </Button>
            <Confirm
              open={open}
              onOpenChange={setOpen}
              title={t('review.confirmTitle')}
              description={t(`review.after.${trip.mode}`)}
              closeLabel={tc('back')}
              action={
                <Button
                  loading={busy}
                  loadingText={tc('pleaseWait')}
                  onClick={() => void publish()}
                >
                  {t('review.publish')}
                </Button>
              }
            />
          </>
        ) : (
          <Link href={`/trips/${trip.id}`} className={`ml-auto min-w-32 ${buttonClasses()}`}>
            {t('review.done')}
          </Link>
        )}
      </ActionBar>
    </div>
  );
}

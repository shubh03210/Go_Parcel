'use client';
// /parcels/new and /parcels/:id/edit (App Flow §5.1; Design Brief W4; SHIP-001, SHIP-004, PD-14, PD-37; shipments
// spec §4.1, §8.4). The form autosaves as a DRAFT ⇢ POST /shipments (first change), then PATCH /shipments/:id; the
// estimated price ⇢ GET /shipments/:id/estimate shows once origin, destination and size are set ("Exact price depends
// on the trip"). **Continue** checks every field and goes to the declaration; **Delete draft** ▣ ⇢
// POST /shipments/:id/cancel → /parcels. `?from=<id>` prefills a copy of an ended parcel ("Duplicate", SHIP-005;
// T-E2E-SHP-02). An OPEN parcel is never edited directly (SHIP-004): it must be withdrawn first.
import { BackLink, Button, Input, Select, Textarea, buttonClasses } from '@goparcel/ui';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { call, codeOf, type Failure } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { Confirm } from '../data/confirm';
import { useFormat } from '../data/format';
import { localName, type MasterData, useMasterData } from '../data/master-data';
import { useMarketProblem } from '../data/problems';
import {
  ActionBar,
  Checkbox,
  ChoiceChips,
  FormMessage,
  focusFirstInvalid,
  LoadFailed,
  Loading,
  PageFrame,
  Section,
} from '../data/ui';
import {
  draftOf,
  EMPTY,
  type Errors,
  type Field,
  FIELD_OF_PATH,
  type PaymentMethod,
  type SizeClass,
  validate,
  type Values,
  valuesOf,
} from './values';

type Shipment = Schemas['Shipment'];
type Categories = Schemas['ShipmentCategories'];
type Estimate = Schemas['ShipmentEstimate'];

const PAYMENTS: readonly PaymentMethod[] = ['ONLINE', 'CASH_PICKUP', 'COD'];
const SIZES: readonly SizeClass[] = ['S', 'M', 'L'];
const ISSUE_KEY: Readonly<Record<string, string>> = {
  same_city: 'sameCity',
  window_order: 'windowOrder',
  window_past: 'windowPast',
  above_class_limit: 'weightAboveClass',
  prohibited: 'prohibited',
  inactive: 'inactive',
};

type Source =
  | { kind: 'loading' }
  | { kind: 'error'; failure: Failure }
  | { kind: 'ready'; shipment: Shipment | undefined; categories: Categories };

export function ParcelForm({ shipmentId, fromId }: { shipmentId?: string; fromId?: string }) {
  const t = useTranslations('parcels');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const [source, setSource] = useState<Source>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  const readId = shipmentId ?? fromId;

  useEffect(() => {
    const alive = { current: true };
    void (async () => {
      const [categories, shipment] = await Promise.all([
        call(api.GET('/api/v1/shipment-categories')),
        readId === undefined
          ? Promise.resolve(undefined)
          : call(api.GET('/api/v1/shipments/{id}', { params: { path: { id: readId } } })),
      ]);
      if (!alive.current) return;
      if (!categories.ok) setSource({ kind: 'error', failure: categories });
      else if (shipment !== undefined && !shipment.ok)
        setSource({ kind: 'error', failure: shipment });
      else setSource({ kind: 'ready', categories: categories.data, shipment: shipment?.data });
    })();
    return () => {
      alive.current = false;
    };
  }, [readId, round]);

  const back = (
    <BackLink href={shipmentId === undefined ? '/parcels' : `/parcels/${shipmentId}`} as={Link}>
      {shipmentId === undefined ? t('listTitle') : t('backToParcel')}
    </BackLink>
  );
  const title = shipmentId === undefined ? t('newTitle') : t('editTitle');

  if (source.kind !== 'ready' || master.state.kind !== 'ready') {
    return (
      <PageFrame back={back} title={title}>
        {source.kind === 'error' ? (
          <LoadFailed
            failure={source.failure}
            onRetry={() => {
              setSource({ kind: 'loading' });
              setRound((r) => r + 1);
            }}
          />
        ) : master.state.kind === 'error' ? (
          <LoadFailed failure={master.state.failure} onRetry={master.retry} />
        ) : (
          <Loading label={tl('label')} rows={4} />
        )}
      </PageFrame>
    );
  }

  const editing = shipmentId === undefined ? undefined : source.shipment;
  if (editing !== undefined && editing.status !== 'DRAFT') {
    return (
      <PageFrame back={back} title={title}>
        <FormMessage tone="info">{t('form.notDraft')}</FormMessage>
        <Link href={`/parcels/${editing.id}`} className={buttonClasses({ variant: 'secondary' })}>
          {t('backToParcel')}
        </Link>
      </PageFrame>
    );
  }

  return (
    <PageFrame back={back} title={title} intro={t('form.intro')}>
      <FormBody
        master={master.state.data}
        categories={source.categories}
        saved={editing}
        copyOf={shipmentId === undefined ? source.shipment : undefined}
      />
    </PageFrame>
  );
}

type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

/** The estimate needs both cities and the size (SHIP-001 workflow). */
const estimable = (v: Values): boolean =>
  v.origin !== '' && v.destination !== '' && v.size !== '' && v.origin !== v.destination;

function FormBody({
  master,
  categories,
  saved,
  copyOf,
}: {
  master: MasterData;
  categories: Categories;
  saved: Shipment | undefined;
  copyOf: Shipment | undefined;
}) {
  const t = useTranslations('parcels');
  const tc = useTranslations('common');
  const locale = useLocale();
  const f = useFormat();
  const router = useRouter();
  const problemText = useMarketProblem();
  const [values, setValues] = useState<Values>(() =>
    saved !== undefined ? valuesOf(saved) : copyOf !== undefined ? valuesOf(copyOf, false) : EMPTY,
  );
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState<string | undefined>();
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [estimate, setEstimate] = useState<Estimate | undefined>();
  const [dirty, setDirty] = useState(copyOf !== undefined);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [shipmentId, setShipmentId] = useState(saved?.id);
  const idRef = useRef<string | undefined>(saved?.id);
  const chain = useRef<Promise<Failure | undefined>>(Promise.resolve(undefined));

  const errorText = useCallback(
    (field: Field, key: string): string =>
      t(`form.errors.${key === 'required' ? `required.${field}` : key}`),
    [t],
  );

  const applyFailure = useCallback(
    (failure: Failure): void => {
      const code = codeOf(failure);
      if (code === 'DECLARED_VALUE_ABOVE_CAP') {
        setErrors((e) => ({ ...e, valueRupees: problemText(failure) }));
        return;
      }
      const issues = failure.problem?.errors ?? [];
      const mapped: Errors = {};
      for (const issue of issues) {
        const field = FIELD_OF_PATH[issue.path];
        if (field !== undefined)
          mapped[field] = errorText(field, ISSUE_KEY[issue.code] ?? 'invalid');
      }
      if (Object.keys(mapped).length > 0) setErrors((e) => ({ ...e, ...mapped }));
      else setMessage(problemText(failure));
    },
    [errorText, problemText],
  );

  const refreshEstimate = useCallback(async (id: string, v: Values): Promise<void> => {
    if (!estimable(v)) return;
    const r = await call(api.GET('/api/v1/shipments/{id}/estimate', { params: { path: { id } } }));
    if (r.ok) setEstimate(r.data);
  }, []);

  /** Saves the values after any save still running; resolves with the failure, if any. */
  const persist = useCallback(
    (v: Values): Promise<Failure | undefined> => {
      chain.current = chain.current.then(async () => {
        setSaveState('saving');
        const body = draftOf(v);
        const id = idRef.current;
        const result =
          id === undefined
            ? await call(api.POST('/api/v1/shipments', { body }))
            : await call(api.PATCH('/api/v1/shipments/{id}', { params: { path: { id } }, body }));
        if (!result.ok) {
          setSaveState('failed');
          applyFailure(result);
          return result;
        }
        if (id === undefined) {
          idRef.current = result.data.id;
          setShipmentId(result.data.id);
          window.history.replaceState(null, '', `/parcels/${result.data.id}/edit`);
        }
        setSaveState('saved');
        if (estimable(v)) void refreshEstimate(result.data.id, v);
        else setEstimate(undefined);
        return undefined;
      });
      return chain.current;
    },
    [applyFailure, refreshEstimate],
  );

  // Autosave one second after the last change (SHIP-001 "autosave as DRAFT").
  useEffect(() => {
    if (!dirty) return;
    const timer = setTimeout(() => {
      void persist(values);
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [values, dirty, persist]);

  // The saved draft's estimate on first render.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sets state only after awaiting the API
    if (saved !== undefined) void refreshEstimate(saved.id, valuesOf(saved));
  }, [saved, refreshEstimate]);

  const set = (patch: Partial<Values>): void => {
    setValues((v) => ({ ...v, ...patch }));
    setDirty(true);
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !(k in patch))));
  };

  const onContinue = async (): Promise<void> => {
    const found = validate(values, categories.sizeClasses, Date.now());
    const mapped: Errors = {};
    for (const [field, key] of Object.entries(found) as [Field, string][])
      mapped[field] = errorText(field, key);
    setErrors(mapped);
    setMessage(undefined);
    if (Object.keys(mapped).length > 0) {
      setMessage(t('form.fixErrors'));
      focusFirstInvalid();
      return;
    }
    setBusy(true);
    const failure = await persist(values);
    setBusy(false);
    if (failure !== undefined) {
      focusFirstInvalid();
      return;
    }
    if (idRef.current !== undefined) router.push(`/parcels/${idRef.current}/declaration`);
  };

  const deleteDraft = async (): Promise<void> => {
    const id = idRef.current;
    if (id === undefined) {
      router.push('/parcels');
      return;
    }
    const r = await call(api.POST('/api/v1/shipments/{id}/cancel', { params: { path: { id } } }));
    if (r.ok) router.push('/parcels');
    else setMessage(problemText(r));
  };

  const sizeInfo = (s: SizeClass) => categories.sizeClasses.find((c) => c.sizeClass === s);
  const cityOptions = master.cities.map((c) => (
    <option key={c.id} value={c.id}>
      {localName(c, locale)}
    </option>
  ));

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void onContinue();
      }}
    >
      <p role="status" className="text-small text-muted" data-testid="save-state">
        {saveState === 'saving' ? t('form.saving') : saveState === 'saved' ? t('form.saved') : ''}
      </p>
      <Section title={t('form.route')}>
        <Select
          label={t('form.origin')}
          value={values.origin}
          error={errors.origin}
          onChange={(e) => {
            set({ origin: e.target.value });
          }}
        >
          <option value="">{t('form.chooseCity')}</option>
          {cityOptions}
        </Select>
        <Select
          label={t('form.destination')}
          value={values.destination}
          error={errors.destination}
          onChange={(e) => {
            set({ destination: e.target.value });
          }}
        >
          <option value="">{t('form.chooseCity')}</option>
          {cityOptions}
        </Select>
        <p className="text-small text-muted">{t('form.routeHint')}</p>
      </Section>
      <Section title={t('form.parcel')}>
        <ChoiceChips
          legend={t('form.size')}
          name="size"
          value={values.size === '' ? undefined : values.size}
          error={errors.size}
          options={SIZES.map((s) => {
            const info = sizeInfo(s);
            return {
              value: s,
              label: t(`size.${s}`),
              ...(info === undefined
                ? {}
                : {
                    detail: t('form.sizeDetail', {
                      l: info.lengthMm / 10,
                      w: info.widthMm / 10,
                      h: info.heightMm / 10,
                      kg: info.maxWeightG / 1000,
                    }),
                  }),
            };
          })}
          onChange={(s) => {
            set({ size: s });
          }}
        />
        <Input
          type="number"
          inputMode="decimal"
          min={0}
          step={0.1}
          label={t('form.weight')}
          value={values.weightKg}
          error={errors.weightKg}
          onChange={(e) => {
            set({ weightKg: e.target.value });
          }}
        />
        <Select
          label={t('form.category')}
          hint={t('form.categoryHint')}
          value={values.category}
          error={errors.category}
          onChange={(e) => {
            set({ category: e.target.value });
          }}
        >
          <option value="">{t('form.chooseCategory')}</option>
          {categories.items.map((c) => (
            <option key={c.id} value={c.id}>
              {localName(c, locale)}
            </option>
          ))}
        </Select>
        <Textarea
          label={t('form.description')}
          hint={t('form.descriptionHint')}
          maxLength={200}
          rows={3}
          value={values.description}
          error={errors.description}
          onChange={(e) => {
            set({ description: e.target.value });
          }}
        />
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          label={t('form.value')}
          hint={t('form.valueHint')}
          value={values.valueRupees}
          error={errors.valueRupees}
          onChange={(e) => {
            set({ valueRupees: e.target.value });
          }}
        />
        <Checkbox
          label={t('form.fragile')}
          hint={t('form.fragileHint')}
          checked={values.fragile}
          onChange={(v) => {
            set({ fragile: v });
          }}
        />
      </Section>
      <Section title={t('form.window')}>
        <p className="text-small text-muted">{t('form.windowHint')}</p>
        <Input
          type="datetime-local"
          label={t('form.windowStart')}
          value={values.windowStart}
          error={errors.windowStart}
          onChange={(e) => {
            set({ windowStart: e.target.value });
          }}
        />
        <Input
          type="datetime-local"
          label={t('form.windowEnd')}
          value={values.windowEnd}
          error={errors.windowEnd}
          onChange={(e) => {
            set({ windowEnd: e.target.value });
          }}
        />
      </Section>
      <Section title={t('form.recipient')}>
        <Checkbox
          label={t('form.toSelf')}
          hint={t('form.toSelfHint')}
          checked={values.toSelf}
          onChange={(v) => {
            set({ toSelf: v });
          }}
        />
        {!values.toSelf && (
          <div className="flex flex-col gap-4" data-testid="recipient-fields">
            <Input
              label={t('form.recipientName')}
              maxLength={60}
              autoComplete="off"
              value={values.recipientName}
              error={errors.recipientName}
              onChange={(e) => {
                set({ recipientName: e.target.value });
              }}
            />
            <Input
              type="tel"
              inputMode="tel"
              label={t('form.recipientPhone')}
              hint={t('form.recipientPhoneHint')}
              autoComplete="off"
              maxLength={16}
              value={values.recipientPhone}
              error={errors.recipientPhone}
              onChange={(e) => {
                set({ recipientPhone: e.target.value });
              }}
            />
            <Checkbox
              label={t('form.consent')}
              checked={values.consent}
              error={errors.consent}
              onChange={(v) => {
                set({ consent: v });
              }}
            />
          </div>
        )}
      </Section>
      <Section title={t('form.payment')}>
        <ChoiceChips
          legend={t('form.paymentLegend')}
          name="payment"
          columns={1}
          value={values.payment === '' ? undefined : values.payment}
          error={errors.payment}
          options={PAYMENTS.map((p) => ({
            value: p,
            label: t(`payment.${p}`),
            detail: t(`paymentHint.${p}`),
          }))}
          onChange={(p) => {
            set({ payment: p });
          }}
        />
      </Section>
      <FormMessage>{message}</FormMessage>
      {shipmentId !== undefined && (
        <>
          <Button
            variant="ghost"
            onClick={() => {
              setDeleting(true);
            }}
          >
            {t('form.deleteDraft')}
          </Button>
          <Confirm
            open={deleting}
            onOpenChange={setDeleting}
            title={t('form.deleteTitle')}
            description={t('form.deleteBody')}
            closeLabel={tc('back')}
            action={
              <Button variant="danger" onClick={() => void deleteDraft()}>
                {t('form.deleteConfirm')}
              </Button>
            }
          />
        </>
      )}
      <ActionBar>
        <div className="flex min-w-0 flex-1 flex-col" aria-live="polite" data-testid="estimate">
          {estimate?.available === true && estimate.estimatePaise !== undefined ? (
            <>
              <span className="text-h3 tabular-nums">
                {t('form.estimate', { price: f.money(estimate.estimatePaise) })}
              </span>
              <span className="text-small text-muted">{t('form.estimateNote')}</span>
            </>
          ) : (
            <span className="text-small text-muted">
              {estimate?.reason === 'NO_CITY_PAIR' || estimate?.reason === 'NOT_PRICED'
                ? t('form.noEstimate')
                : t('form.estimateLater')}
            </span>
          )}
        </div>
        <Button type="submit" loading={busy} loadingText={tc('pleaseWait')} className="min-w-32">
          {t('form.continue')}
        </Button>
      </ActionBar>
    </form>
  );
}

'use client';
// /parcels/:id/declaration (App Flow §5.1; Design Brief W4; SHIP-002, SHIP-003; shipments spec §5): summary, the
// prohibited list, the declaration text and the typed full name; **Sign & publish** ▣ ⇢ POST /shipments/:id/publish
// with { textVersion, typedName, accepted }. Gates and errors (App Flow §3.3, §9): KYC not verified →
// /kyc?returnTo=…&resume=PUBLISH_PARCEL (in review → /kyc/status); DUES_BLOCKED → pay dues; ACCOUNT_RESTRICTED → the
// reason; SERVICE_PAUSED ("New bookings are paused" / "This route is paused") keeps the DRAFT; DECLARED_VALUE_ABOVE_CAP
// and missing fields → **Edit**. Published → /parcels/:id/matches?published=1 (App Flow §5.1, P4-09).
import { CURRENT_DECLARATION_TEXT_VERSION, TYPED_NAME_LENGTH } from '@goparcel/contracts/shipments';
import { BackLink, Button, Input, buttonClasses } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { call, codeOf, type Failure } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { Confirm } from '../data/confirm';
import { type MasterData, useMasterData } from '../data/master-data';
import { useMarketProblem } from '../data/problems';
import {
  ActionBar,
  Checkbox,
  FormMessage,
  focusFirstInvalid,
  LoadFailed,
  Loading,
  PageFrame,
  Section,
} from '../data/ui';
import { ParcelFacts } from './summary';

type Shipment = Schemas['Shipment'];
type Categories = Schemas['ShipmentCategories'];

type Load =
  | { kind: 'loading' }
  | { kind: 'error'; failure: Failure }
  | { kind: 'ready'; shipment: Shipment; categories: Categories };

export function Declaration({ shipmentId }: { shipmentId: string }) {
  const t = useTranslations('parcels');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [round, setRound] = useState(0);

  useEffect(() => {
    let live = true;
    void Promise.all([
      call(api.GET('/api/v1/shipments/{id}', { params: { path: { id: shipmentId } } })),
      call(api.GET('/api/v1/shipment-categories')),
    ]).then(([shipment, categories]) => {
      if (!live) return;
      if (!shipment.ok) setLoad({ kind: 'error', failure: shipment });
      else if (!categories.ok) setLoad({ kind: 'error', failure: categories });
      else setLoad({ kind: 'ready', shipment: shipment.data, categories: categories.data });
    });
    return () => {
      live = false;
    };
  }, [shipmentId, round]);

  const back = (
    <BackLink href={`/parcels/${shipmentId}/edit`} as={Link}>
      {t('declaration.backToEdit')}
    </BackLink>
  );
  if (load.kind !== 'ready' || master.state.kind !== 'ready') {
    return (
      <PageFrame back={back} title={t('declaration.title')}>
        {load.kind === 'error' ? (
          <LoadFailed
            failure={load.failure}
            onRetry={() => {
              setLoad({ kind: 'loading' });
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
  if (load.shipment.status !== 'DRAFT') {
    return (
      <PageFrame back={back} title={t('declaration.title')}>
        <FormMessage tone="info">{t('declaration.notDraft')}</FormMessage>
        <Link href={`/parcels/${shipmentId}`} className={buttonClasses({ variant: 'secondary' })}>
          {t('backToParcel')}
        </Link>
      </PageFrame>
    );
  }
  return (
    <PageFrame back={back} title={t('declaration.title')} intro={t('declaration.intro')}>
      <Sign shipment={load.shipment} categories={load.categories} master={master.state.data} />
    </PageFrame>
  );
}

function Sign({
  shipment,
  categories,
  master,
}: {
  shipment: Shipment;
  categories: Categories;
  master: MasterData;
}) {
  const t = useTranslations('parcels');
  const tc = useTranslations('common');
  const router = useRouter();
  const problemText = useMarketProblem();
  const [accepted, setAccepted] = useState(false);
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<Partial<Record<'accepted' | 'name', string | undefined>>>(
    {},
  );
  const [message, setMessage] = useState<string | undefined>();
  const [link, setLink] = useState<{ href: string; label: string } | undefined>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const editHref = `/parcels/${shipment.id}/edit`;

  const check = (): boolean => {
    const next: typeof errors = {};
    const typed = name.trim().length;
    if (!accepted) next.accepted = t('declaration.errors.accept');
    if (typed < TYPED_NAME_LENGTH.min || typed > TYPED_NAME_LENGTH.max)
      next.name = t('declaration.errors.name');
    setErrors(next);
    if (Object.keys(next).length > 0) {
      focusFirstInvalid();
      return false;
    }
    return true;
  };

  const publish = async (): Promise<void> => {
    setBusy(true);
    setMessage(undefined);
    setLink(undefined);
    const result = await call(
      api.POST('/api/v1/shipments/{id}/publish', {
        params: { path: { id: shipment.id } },
        body: {
          declaration: {
            textVersion: CURRENT_DECLARATION_TEXT_VERSION,
            typedName: name.trim(),
            accepted: true,
          },
        },
      }),
    );
    setBusy(false);
    setOpen(false);
    if (result.ok) {
      router.push(`/parcels/${shipment.id}/matches?published=1`);
      return;
    }
    const code = codeOf(result);
    if (code === 'KYC_REQUIRED') {
      const kyc = result.problem?.['kycStatus'];
      if (kyc === 'IN_REVIEW') router.push('/kyc/status');
      else
        router.push(
          `/kyc?returnTo=${encodeURIComponent(`/parcels/${shipment.id}/declaration`)}&resume=PUBLISH_PARCEL&entityId=${shipment.id}`,
        );
      return;
    }
    if (code === 'VALIDATION_FAILED') {
      const paths = (result.problem?.errors ?? []).map((e) => e.path);
      if (paths.length > 0 && paths.every((p) => p.startsWith('declaration'))) {
        setErrors({ name: t('declaration.errors.name') });
        focusFirstInvalid();
        return;
      }
      setMessage(t('declaration.incomplete'));
      setLink({ href: editHref, label: t('declaration.edit') });
      return;
    }
    setMessage(problemText(result));
    if (code === 'DECLARED_VALUE_ABOVE_CAP')
      setLink({ href: editHref, label: t('declaration.edit') });
    if (code === 'DUES_BLOCKED') setLink({ href: '/money/dues', label: t('declaration.payDues') });
    if (code === 'ACCOUNT_RESTRICTED') {
      const reasons = result.problem?.['restrictionReasons'];
      const dues = Array.isArray(reasons) && reasons[0] === 'DUES';
      setLink(
        dues
          ? { href: '/money/dues', label: t('declaration.payDues') }
          : { href: '/account/status', label: t('declaration.seeWhy') },
      );
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <ParcelFacts shipment={shipment} master={master} categories={categories} />
      <Link href={editHref} className={buttonClasses({ variant: 'outline' })}>
        {t('declaration.edit')}
      </Link>
      <Section title={t('declaration.prohibitedTitle')}>
        <p className="text-small text-muted">{t('declaration.prohibitedIntro')}</p>
        <ul className="list-disc pl-5 text-body" data-testid="prohibited">
          {categories.prohibitedExamples.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </Section>
      <Section title={t('declaration.textTitle')}>
        <div className="flex flex-col gap-2 text-body">
          <p>{t('declaration.text1')}</p>
          <p>{t('declaration.text2')}</p>
          <p>{t('declaration.text3')}</p>
          <p>{t('declaration.text4')}</p>
        </div>
        <Checkbox
          label={t('declaration.accept')}
          checked={accepted}
          error={errors.accepted}
          onChange={(v) => {
            setAccepted(v);
            setErrors((e) => ({ ...e, accepted: undefined }));
          }}
        />
        <Input
          label={t('declaration.typedName')}
          hint={t('declaration.typedNameHint')}
          autoComplete="name"
          maxLength={80}
          value={name}
          error={errors.name}
          onChange={(e) => {
            setName(e.target.value);
            setErrors((x) => ({ ...x, name: undefined }));
          }}
        />
      </Section>
      <FormMessage>
        {message}
        {link !== undefined && (
          <>
            {' '}
            <Link href={link.href} className="font-semibold underline">
              {link.label}
            </Link>
          </>
        )}
      </FormMessage>
      <ActionBar>
        <>
          <Button
            size="lg"
            fullWidth
            onClick={() => {
              if (check()) setOpen(true);
            }}
          >
            {t('declaration.publish')}
          </Button>
          <Confirm
            open={open}
            onOpenChange={setOpen}
            title={t('declaration.confirmTitle')}
            description={t('declaration.confirmBody')}
            closeLabel={tc('back')}
            action={
              <Button loading={busy} loadingText={tc('pleaseWait')} onClick={() => void publish()}>
                {t('declaration.publish')}
              </Button>
            }
          />
        </>
      </ActionBar>
    </div>
  );
}

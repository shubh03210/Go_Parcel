'use client';
// /parcels/:id (App Flow §5.1; Design Brief W7; SHIP-003 … SHIP-006): status, the parcel's facts and timeline.
// Actions by status: DRAFT → **Continue** (edit) and **Delete draft** ▣; OPEN → **Withdraw parcel** ▣
// (⇢ POST /shipments/:id/withdraw → /parcels/:id/edit, SHIP-004) and **Cancel parcel** ▣ (⇢ POST …/cancel →
// /parcels); EXPIRED, CANCELLED or CLOSED → **Duplicate** (/parcels/new?from=:id). Matches, requests and offers
// arrive with marketplace (P4).
import { BackLink, Button, StatusBadge, buttonClasses } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { call, type Failure } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { Confirm } from '../data/confirm';
import { useFormat } from '../data/format';
import { useMasterData } from '../data/master-data';
import { useMarketProblem } from '../data/problems';
import { LiveBookings } from '../market/booking-list';
import { PARCEL_TONE } from '../data/status';
import { FormMessage, LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import { ParcelFacts } from './summary';

type Shipment = Schemas['Shipment'];
type Confirming = 'withdraw' | 'cancel' | 'delete';
type Load =
  | { kind: 'loading' }
  | { kind: 'error'; failure: Failure }
  | { kind: 'ready'; shipment: Shipment; categories: Schemas['ShipmentCategories'] | undefined };

export function ParcelDetail({
  shipmentId,
  published,
}: {
  shipmentId: string;
  published: boolean;
}) {
  const t = useTranslations('parcels');
  const tn = useTranslations('network');
  const tl = useTranslations('loading');
  const tc = useTranslations('common');
  const tm = useTranslations('market');
  const f = useFormat();
  const router = useRouter();
  const problemText = useMarketProblem();
  const master = useMasterData();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  const [message, setMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState<'withdraw' | 'cancel' | undefined>();
  const [confirming, setConfirming] = useState<Confirming>('cancel');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    void Promise.all([
      call(api.GET('/api/v1/shipments/{id}', { params: { path: { id: shipmentId } } })),
      call(api.GET('/api/v1/shipment-categories')),
    ]).then(([shipment, categories]) => {
      if (!live) return;
      if (!shipment.ok) setLoad({ kind: 'error', failure: shipment });
      else
        setLoad({
          kind: 'ready',
          shipment: shipment.data,
          categories: categories.ok ? categories.data : undefined,
        });
    });
    return () => {
      live = false;
    };
  }, [shipmentId, round]);

  const back = (
    <BackLink href="/parcels" as={Link}>
      {t('listTitle')}
    </BackLink>
  );
  if (load.kind !== 'ready' || master.state.kind !== 'ready') {
    return (
      <PageFrame back={back} title={t('detailTitle')}>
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

  const s = load.shipment;
  const run = async (which: 'withdraw' | 'cancel'): Promise<void> => {
    setBusy(which);
    setMessage(undefined);
    const result =
      which === 'withdraw'
        ? await call(
            api.POST('/api/v1/shipments/{id}/withdraw', { params: { path: { id: s.id } } }),
          )
        : await call(api.POST('/api/v1/shipments/{id}/cancel', { params: { path: { id: s.id } } }));
    setBusy(undefined);
    if (result.ok) router.push(which === 'withdraw' ? `/parcels/${s.id}/edit` : '/parcels');
    else setMessage(problemText(result));
  };

  const confirm = (which: Confirming, variant: 'outline' | 'ghost') => (
    <Button
      variant={variant}
      fullWidth
      onClick={() => {
        setConfirming(which);
        setOpen(true);
      }}
    >
      {t(`detail.${which}`)}
    </Button>
  );

  const timeline: [string, string][] = [
    [t('detail.created'), s.createdAt],
    ...(s.publishedAt === null
      ? []
      : [[t('detail.publishedAt'), s.publishedAt] as [string, string]]),
    ...(s.declarationSignedAt === null
      ? []
      : [[t('detail.signed'), s.declarationSignedAt] as [string, string]]),
    ...(s.cancelledAt === null ? [] : [[t('detail.cancelled'), s.cancelledAt] as [string, string]]),
  ];

  return (
    <PageFrame
      back={back}
      title={t('detailTitle')}
      badge={
        <span>
          <StatusBadge tone={PARCEL_TONE[s.status]}>{tn(`parcelStatus.${s.status}`)}</StatusBadge>
        </span>
      }
      intro={
        s.status === 'OPEN' && s.expiresAt !== null
          ? t('detail.openUntil', { date: f.dateTime(s.expiresAt) })
          : undefined
      }
    >
      {published && s.status === 'OPEN' && (
        <FormMessage tone="success">{t('detail.publishedNote')}</FormMessage>
      )}
      <FormMessage>{message}</FormMessage>
      <ParcelFacts shipment={s} master={master.state.data} categories={load.categories} />
      <Section title={t('detail.timeline')}>
        <ol className="flex flex-col gap-2 text-body">
          {timeline.map(([label, at]) => (
            <li key={label} className="flex justify-between gap-3">
              <span>{label}</span>
              <span className="text-muted tabular-nums">{f.dateTime(at)}</span>
            </li>
          ))}
        </ol>
      </Section>
      {s.status === 'OPEN' && (
        <Section title={tm('section.find')}>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Link
              href={`/parcels/${s.id}/matches`}
              className={buttonClasses({ size: 'lg', fullWidth: true })}
            >
              {tm('section.seeMatches')}
            </Link>
            <Link
              href={`/parcels/${s.id}/offers`}
              className={buttonClasses({ variant: 'outline', size: 'lg', fullWidth: true })}
            >
              {tm('section.seeOffers')}
            </Link>
          </div>
        </Section>
      )}
      {(s.status === 'OPEN' || s.status === 'LOCKED' || s.status === 'IN_DELIVERY') && (
        <LiveBookings query={{ shipmentId: s.id }} title={tm('section.parcelBookings')} />
      )}
      <div className="flex flex-col gap-2">
        {s.status === 'DRAFT' && (
          <>
            <Link
              href={`/parcels/${s.id}/edit`}
              className={buttonClasses({ size: 'lg', fullWidth: true })}
            >
              {t('detail.continue')}
            </Link>
            {confirm('delete', 'ghost')}
          </>
        )}
        {s.status === 'OPEN' && (
          <>
            {confirm('withdraw', 'outline')}
            {confirm('cancel', 'ghost')}
          </>
        )}
        {(s.status === 'EXPIRED' || s.status === 'CANCELLED' || s.status === 'CLOSED') && (
          <Link
            href={`/parcels/new?from=${s.id}`}
            className={buttonClasses({ variant: 'secondary', fullWidth: true })}
          >
            {t('detail.duplicate')}
          </Link>
        )}
      </div>
      <Confirm
        open={open}
        onOpenChange={setOpen}
        title={t(`detail.${confirming}Title`)}
        description={t(`detail.${confirming}Body`)}
        closeLabel={tc('back')}
        action={
          <Button
            variant={confirming === 'withdraw' ? 'primary' : 'danger'}
            loading={busy !== undefined}
            loadingText={tc('pleaseWait')}
            onClick={() => void run(confirming === 'withdraw' ? 'withdraw' : 'cancel')}
          >
            {t(`detail.${confirming}Confirm`)}
          </Button>
        }
      />
    </PageFrame>
  );
}

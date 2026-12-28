'use client';
// /travel/vehicles (App Flow §2.4, §2.5; Design Brief W3; KYC-005, network spec §8.2): my vehicles ⇢* GET /vehicles
// with their status and the newest document of each kind. A vehicle missing a document, or with a rejected one,
// links to the upload step of /travel/vehicles/new. `?notice=VEHICLE_INSURANCE_EXPIRED` comes from the trip wizard
// (App Flow §6.2 errors: update the insurance).
import {
  BackLink,
  Card,
  EmptyState,
  StatusBadge,
  type BadgeTone,
  buttonClasses,
} from '@goparcel/ui';
import { Car } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { api, type Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { FormMessage, LoadFailed, Loading, PageFrame } from '../data/ui';

type Vehicle = Schemas['Vehicle'];
export const DOCUMENT_KINDS = ['DRIVING_LICENCE', 'REGISTRATION', 'INSURANCE'] as const;

export const VEHICLE_TONE: Readonly<Record<Vehicle['status'], BadgeTone>> = {
  PENDING: 'attention',
  VERIFIED: 'success',
  REJECTED: 'problem',
  EXPIRED: 'problem',
};

const DOC_TONE: Readonly<Record<string, BadgeTone>> = {
  UPLOADING: 'neutral',
  PENDING: 'attention',
  VERIFIED: 'success',
  REJECTED: 'problem',
};

export function VehicleList({ notice }: { notice: string | undefined }) {
  const t = useTranslations('travel');
  const tl = useTranslations('loading');
  const { state, reload } = useApi(() => api.GET('/api/v1/vehicles'), []);

  return (
    <PageFrame
      back={
        <BackLink href="/travel/onboarding" as={Link}>
          {t('onboarding.title')}
        </BackLink>
      }
      title={t('vehicles.title')}
      action={
        <Link href="/travel/vehicles/new" className={buttonClasses({ size: 'md' })}>
          {t('vehicles.add')}
        </Link>
      }
    >
      {notice === 'VEHICLE_INSURANCE_EXPIRED' && (
        <FormMessage>{t('vehicles.insuranceNotice')}</FormMessage>
      )}
      {state.kind === 'loading' && <Loading label={tl('label')} />}
      {state.kind === 'error' && <LoadFailed failure={state.failure} onRetry={reload} />}
      {state.kind === 'ready' &&
        (state.data.items.length === 0 ? (
          <EmptyState
            icon={<Car />}
            title={t('vehicles.emptyTitle')}
            action={
              <Link href="/travel/vehicles/new" className={buttonClasses({ variant: 'secondary' })}>
                {t('vehicles.add')}
              </Link>
            }
          >
            {t('vehicles.emptyBody')}
          </EmptyState>
        ) : (
          <ul className="flex flex-col gap-3">
            {state.data.items.map((v) => (
              <li key={v.id}>
                <VehicleCard vehicle={v} />
              </li>
            ))}
          </ul>
        ))}
    </PageFrame>
  );
}

function VehicleCard({ vehicle }: { vehicle: Vehicle }) {
  const t = useTranslations('travel');
  const f = useFormat();
  const byKind = new Map(vehicle.documents.map((d) => [d.kind, d]));
  const needsUpload = DOCUMENT_KINDS.some(
    (k) => byKind.get(k) === undefined || byKind.get(k)?.status === 'REJECTED',
  );
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-h3">{vehicle.makeModel}</h2>
          <p className="text-small text-muted">
            {vehicle.colour} · <span className="tabular-nums">{vehicle.registrationMasked}</span>
          </p>
        </div>
        <StatusBadge tone={VEHICLE_TONE[vehicle.status]}>
          {t(`vehicleStatus.${vehicle.status}`)}
        </StatusBadge>
      </div>
      <ul className="flex flex-col gap-2 border-t border-border pt-3">
        {DOCUMENT_KINDS.map((kind) => {
          const doc = byKind.get(kind);
          return (
            <li key={kind} className="flex items-center justify-between gap-3 text-body">
              <span>
                {t(`documents.${kind}`)}
                {kind === 'INSURANCE' && vehicle.insuranceExpiresOn !== null && (
                  <span className="block text-small text-muted">
                    {t('vehicles.insuranceUntil', { date: f.date(vehicle.insuranceExpiresOn) })}
                  </span>
                )}
              </span>
              <StatusBadge
                tone={doc === undefined ? 'neutral' : (DOC_TONE[doc.status] ?? 'neutral')}
              >
                {t(`documentStatus.${doc?.status ?? 'MISSING'}`)}
              </StatusBadge>
            </li>
          );
        })}
      </ul>
      {needsUpload && (
        <Link
          href={`/travel/vehicles/new?vehicle=${vehicle.id}`}
          className={buttonClasses({ variant: 'secondary', size: 'sm' })}
        >
          {t('vehicles.uploadDocuments')}
        </Link>
      )}
    </Card>
  );
}

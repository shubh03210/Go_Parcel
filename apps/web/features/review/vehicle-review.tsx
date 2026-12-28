'use client';
// Vehicles tab of /admin/kyc (App Flow §11.1–§11.2; backoffice spec §9, OP-6; network spec §8.3, OP-14; KYC-005):
// vehicle documents waiting for a decision, oldest first (ids, kind and time only). Opening one reads the detail
// (audited by network): the vehicle, the document number (hidden until shown), the name on it with the KYC name
// check result, the expiry date and a 5-minute link to the image. Decisions (O, SA ⚠): Approve — a driving licence
// whose name does not match KYC needs the reviewer's confirmation — and Reject with a reason.
import { VEHICLE_DOCUMENT_REJECT_REASONS } from '@goparcel/contracts/network';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { call, type Failure } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { Checkbox, Facts, LoadFailed, Loading } from '../data/ui';
import { Decision, type DecisionInput } from './decision';
import {
  Drawer,
  DrawerHint,
  DrawerSection,
  ImageLink,
  Masked,
  Notice,
  QueueFrame,
  QueueList,
  QueueRow,
  QueueTable,
  ShortId,
  useAge,
  useQueue,
} from './queue';

type Review = Schemas['VehicleDocumentReview'];

const BASE = '/kyc?tab=vehicles';
const APPROVE_REASONS = ['DOCUMENT_VALID', 'NAME_CONFIRMED_BY_EYE'] as const;

export function VehicleReview({
  selected,
  tabs,
}: {
  selected: string | undefined;
  tabs: ReactNode;
}) {
  const t = useTranslations('review.vehicles');
  const ta = useTranslations('admin');
  const age = useAge();
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);
  const { state, reload, loadMore } = useQueue((cursor) =>
    api.GET('/api/v1/admin/vehicle-documents', {
      params: { query: cursor === undefined ? {} : { cursor } },
    }),
  );
  const decided = (message: string): void => {
    setNotice(message);
    reload();
    router.replace(BASE, { scroll: false });
  };
  return (
    <QueueFrame
      title={ta('nav.kyc')}
      intro={t('intro')}
      tabs={tabs}
      notice={notice === null ? null : <Notice>{notice}</Notice>}
      list={
        <QueueList state={state} reload={reload} loadMore={loadMore}>
          {(ready) => (
            <QueueTable
              caption={t('caption')}
              columns={[t('colDocument'), t('colVehicle'), t('colSubmitted')]}
            >
              {ready.items.map((item) => (
                <QueueRow
                  key={item.documentId}
                  selected={item.documentId === selected}
                  href={`${BASE}&id=${item.documentId}`}
                  label={t(`kind.${item.kind}`)}
                  cells={[
                    <ShortId key="vehicle" id={item.vehicleId} />,
                    age(ready.loadedAt - Date.parse(item.submittedAt)),
                  ]}
                />
              ))}
            </QueueTable>
          )}
        </QueueList>
      }
      detail={
        selected === undefined ? (
          <DrawerHint />
        ) : (
          <VehicleDrawer key={selected} id={selected} onDecided={decided} onConflict={reload} />
        )
      }
    />
  );
}

function VehicleDrawer({
  id,
  onDecided,
  onConflict,
}: {
  id: string;
  onDecided: (message: string) => void;
  onConflict: () => void;
}) {
  const t = useTranslations('review.vehicles');
  const tr = useTranslations('review');
  const { state, reload } = useApi(
    () => api.GET('/api/v1/admin/vehicle-documents/{id}', { params: { path: { id } } }),
    [id],
  );
  if (state.kind !== 'ready') {
    return (
      <Drawer title={t('documentFacts')} closeHref={BASE}>
        {state.kind === 'error' ? (
          <LoadFailed failure={state.failure} onRetry={reload} />
        ) : (
          <Loading label={tr('loading')} rows={2} />
        )}
      </Drawer>
    );
  }
  return <VehicleDetail doc={state.data} onDecided={onDecided} onConflict={onConflict} />;
}

function VehicleDetail({
  doc,
  onDecided,
  onConflict,
}: {
  doc: Review;
  onDecided: (message: string) => void;
  onConflict: () => void;
}) {
  const t = useTranslations('review.vehicles');
  const tr = useTranslations('review');
  const f = useFormat();
  const needsConfirm = doc.kind === 'DRIVING_LICENCE' && doc.nameComparison !== 'MATCH';
  const [confirmed, setConfirmed] = useState(false);
  const [confirmError, setConfirmError] = useState<string | undefined>();
  const path = { params: { path: { id: doc.documentId } } };

  const decide = async (
    kind: 'APPROVE' | 'REJECT',
    input: DecisionInput,
  ): Promise<Failure | null> => {
    const result = await call(
      kind === 'APPROVE'
        ? api.POST('/api/v1/admin/vehicle-documents/{id}/approve', {
            ...path,
            body: { ...input, ...(needsConfirm ? { nameMatchConfirmed: confirmed } : {}) },
          })
        : api.POST('/api/v1/admin/vehicle-documents/{id}/reject', {
            ...path,
            body: input as Schemas['VehicleDocumentRejectRequest'],
          }),
    );
    if (!result.ok) {
      if (result.problem?.code === 'STATE_CONFLICT') onConflict();
      return result;
    }
    onDecided(t(`done.${kind}`, { status: t(`status.${result.data.vehicleStatus}`) }));
    return null;
  };

  return (
    <Drawer
      title={t('detailTitle', { kind: t(`kind.${doc.kind}`), vehicle: doc.registration })}
      closeHref={BASE}
    >
      <DrawerSection title={t('documentFacts')}>
        <Facts
          rows={[
            [t('colDocument'), t(`kind.${doc.kind}`)],
            [
              t('number'),
              doc.number === null ? tr('none') : <Masked value={doc.number} label={t('number')} />,
            ],
            [t('nameOnDocument'), doc.nameOnDocument ?? tr('none')],
            [
              t('nameCheck'),
              doc.nameComparison === null ? tr('none') : t(`nameMatch.${doc.nameComparison}`),
            ],
            [t('expiresOn'), doc.expiresOn === null ? t('noExpiry') : f.date(doc.expiresOn)],
          ]}
        />
        <ImageLink href={doc.downloadUrl} label={t('image')} />
      </DrawerSection>
      <DrawerSection title={t('vehicleFacts')}>
        <Facts
          rows={[
            [t('registration'), doc.registration],
            [t('makeModel'), doc.makeModel],
            [t('colour'), doc.colour],
            [t('vehicleStatus'), t(`status.${doc.vehicleStatus}`)],
            [t('colVehicle'), <ShortId key="v" id={doc.vehicleId} />],
          ]}
        />
      </DrawerSection>
      <div className="flex flex-wrap gap-3 border-t border-border pt-4">
        <Decision
          label={t('approve')}
          variant="primary"
          title={t('approveTitle')}
          body={t('approveBody')}
          confirmLabel={t('approve')}
          reasons={APPROVE_REASONS.map((r) => ({
            value: r,
            label: tr(`decision.approveReasons.${r}`),
          }))}
          check={() => {
            const ok = !needsConfirm || confirmed;
            setConfirmError(ok ? undefined : tr('errors.NAME_CONFIRM_REQUIRED'));
            return ok;
          }}
          submit={(input) => decide('APPROVE', input)}
        >
          {needsConfirm && (
            <Checkbox
              label={t('confirmName')}
              checked={confirmed}
              error={confirmError}
              onChange={(on) => {
                setConfirmed(on);
                setConfirmError(undefined);
              }}
            />
          )}
        </Decision>
        <Decision
          label={t('reject')}
          variant="danger"
          title={t('rejectTitle')}
          body={t('rejectBody')}
          confirmLabel={t('reject')}
          confirmVariant="danger"
          reasons={VEHICLE_DOCUMENT_REJECT_REASONS.map((r) => ({
            value: r,
            label: t(`rejectReasons.${r}`),
          }))}
          submit={(input) => decide('REJECT', input)}
        />
      </div>
    </Drawer>
  );
}

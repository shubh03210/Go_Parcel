'use client';
// /admin/kyc (App Flow §11.1 "KYC review (tabs: People · Vehicles)", §11.2; backoffice spec §8; KYC-002; Design Brief
// W17). People: KYC records in manual review, oldest first, with the cause, method, face score, duplicate count and
// review due time (`CFG-KYC-REVIEW-SLA`); no names in the list. Opening one reads the detail — the legal name and
// birth date reads are logged by access (`STAFF_REVEAL`) — with the attempts, the duplicate signals (masked facts of
// the other record) and document images where the provider returns them. Decisions (O, SA ⚠): Approve (identity
// entered when the provider gave none), Reject (uses a retry; duplicate and fraud use all), Ask to verify again (no
// retry). The Vehicles tab is vehicle-review.tsx.
import { KYC_RESUBMISSION_REASONS, KYC_REVIEW_REJECT_REASONS } from '@goparcel/contracts/access';
import { Input } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call, type Failure } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { Facts, LoadFailed, Loading } from '../data/ui';
import { Decision, type DecisionInput } from './decision';
import {
  Drawer,
  DrawerHint,
  DrawerSection,
  DueChip,
  ImageLink,
  Notice,
  QueueFrame,
  QueueList,
  QueueRow,
  QueueTable,
  shortId,
  SmallTable,
  ShortId,
  useQueue,
} from './queue';
import { VehicleReview } from './vehicle-review';

type Detail = Schemas['KycReviewDetail'];

const BASE = '/kyc';
const APPROVE_REASONS = ['IDENTITY_CONFIRMED', 'DUPLICATE_CHECKED'] as const;

export type KycTab = 'people' | 'vehicles';

/** People · Vehicles tabs: links, so each tab has its own address. */
export function KycTabs({ tab }: { tab: KycTab }) {
  const t = useTranslations('review.kyc');
  const tabs: [KycTab, string, string][] = [
    ['people', t('people'), BASE],
    ['vehicles', t('vehicles'), `${BASE}?tab=vehicles`],
  ];
  return (
    <nav aria-label={t('tabs')} className="flex gap-1 border-b border-border">
      {tabs.map(([key, label, href]) => (
        <Link
          key={key}
          href={href}
          scroll={false}
          aria-current={tab === key ? 'page' : undefined}
          className={
            tab === key
              ? '-mb-px border-b-2 border-primary px-4 py-2.5 text-body font-semibold text-primary'
              : '-mb-px border-b-2 border-transparent px-4 py-2.5 text-body font-semibold text-muted hover:text-dark'
          }
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function KycReview({ tab, selected }: { tab: KycTab; selected: string | undefined }) {
  return tab === 'vehicles' ? (
    <VehicleReview selected={selected} tabs={<KycTabs tab="vehicles" />} />
  ) : (
    <PeopleReview selected={selected} />
  );
}

function PeopleReview({ selected }: { selected: string | undefined }) {
  const t = useTranslations('review.kyc');
  const ta = useTranslations('admin');
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);
  const { state, reload, loadMore } = useQueue((cursor) =>
    api.GET('/api/v1/admin/kyc/reviews', {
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
      count={state.kind === 'ready' ? t('count', { n: state.head.counts.inReview }) : undefined}
      intro={t('intro')}
      tabs={<KycTabs tab="people" />}
      notice={notice === null ? null : <Notice>{notice}</Notice>}
      list={
        <QueueList state={state} reload={reload} loadMore={loadMore}>
          {(ready) => (
            <QueueTable
              caption={t('caption')}
              columns={[
                t('colRecord'),
                t('colCause'),
                t('colMethod'),
                t('colFace'),
                t('colDuplicates'),
                t('colDue'),
              ]}
            >
              {ready.items.map((item) => (
                <QueueRow
                  key={item.kycRecordId}
                  selected={item.kycRecordId === selected}
                  href={`${BASE}?id=${item.kycRecordId}`}
                  label={<ShortId id={item.kycRecordId} />}
                  cells={[
                    t(`cause.${item.cause}`),
                    item.method === null ? '—' : t(`method.${item.method}`),
                    item.faceScoreBp === null ? '—' : percent(item.faceScoreBp),
                    String(item.duplicateMatches),
                    <DueChip
                      key="due"
                      due={item.slaDueAt}
                      now={ready.loadedAt}
                      overdue={item.overdue}
                    />,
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
          <KycDrawer key={selected} id={selected} onDecided={decided} onConflict={reload} />
        )
      }
    />
  );
}

/** Basis points → "87%". */
const percent = (bp: number): string => `${String(Math.round(bp / 100))}%`;

function KycDrawer({
  id,
  onDecided,
  onConflict,
}: {
  id: string;
  onDecided: (message: string) => void;
  onConflict: () => void;
}) {
  const t = useTranslations('review.kyc');
  const tr = useTranslations('review');
  const { state, reload } = useApi(
    () => api.GET('/api/v1/admin/kyc/reviews/{id}', { params: { path: { id } } }),
    [id],
  );
  if (state.kind !== 'ready') {
    return (
      <Drawer title={t('detailTitle', { record: shortId(id) })} closeHref={BASE}>
        {state.kind === 'error' ? (
          <LoadFailed failure={state.failure} onRetry={reload} />
        ) : (
          <Loading label={tr('loading')} rows={2} />
        )}
      </Drawer>
    );
  }
  return <KycDetail record={state.data} onDecided={onDecided} onConflict={onConflict} />;
}

function KycDetail({
  record,
  onDecided,
  onConflict,
}: {
  record: Detail;
  onDecided: (message: string) => void;
  onConflict: () => void;
}) {
  const t = useTranslations('review.kyc');
  const tr = useTranslations('review');
  const f = useFormat();
  const [now] = useState(() => Date.now());
  const needsName = record.legalName === null;
  const needsDob = record.dob === null;
  const [legalName, setLegalName] = useState('');
  const [dob, setDob] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const [dobError, setDobError] = useState<string | undefined>();
  const path = { params: { path: { id: record.kycRecordId } } };

  const decide = async (
    kind: 'APPROVE' | 'REJECT' | 'REQUEST_RESUBMISSION',
    input: DecisionInput,
  ): Promise<Failure | null> => {
    const result = await call(
      kind === 'APPROVE'
        ? api.POST('/api/v1/admin/kyc/reviews/{id}/approve', {
            ...path,
            body: {
              ...input,
              ...(needsName ? { legalName: legalName.trim() } : {}),
              ...(needsDob ? { dob } : {}),
            },
          })
        : kind === 'REJECT'
          ? api.POST('/api/v1/admin/kyc/reviews/{id}/reject', {
              ...path,
              body: input as Schemas['KycRejectRequest'],
            })
          : api.POST('/api/v1/admin/kyc/reviews/{id}/request-resubmission', {
              ...path,
              body: input as Schemas['KycResubmissionRequest'],
            }),
    );
    if (!result.ok) {
      if (result.problem?.code === 'STATE_CONFLICT' && result.problem['cause'] === undefined) {
        onConflict();
      }
      return result;
    }
    onDecided(t(`done.${kind}`, { left: result.data.retriesLeft }));
    return null;
  };

  const checkIdentity = (): boolean => {
    const nameMissing = needsName && legalName.trim().length < 2;
    const dobMissing = needsDob && !/^\d{4}-\d{2}-\d{2}$/.test(dob);
    setNameError(nameMissing ? tr('errors.LEGAL_NAME_REQUIRED') : undefined);
    setDobError(dobMissing ? tr('errors.DOB_REQUIRED') : undefined);
    return !nameMissing && !dobMissing;
  };

  return (
    <Drawer title={t('detailTitle', { record: shortId(record.kycRecordId) })} closeHref={BASE}>
      <DrawerSection title={t('identity')}>
        <Facts
          rows={[
            [t('legalName'), record.legalName ?? tr('unknown')],
            [t('dob'), record.dob === null ? tr('unknown') : f.date(record.dob)],
            [
              t('document'),
              record.docType === null
                ? tr('unknown')
                : record.docLast4 === null
                  ? record.docType
                  : t('docValue', { type: record.docType, last4: record.docLast4 }),
            ],
            [t('colMethod'), record.method === null ? tr('unknown') : t(`method.${record.method}`)],
            [t('provider'), record.provider ?? tr('unknown')],
            [
              t('faceScore'),
              record.faceScoreBp === null ? tr('none') : percent(record.faceScoreBp),
            ],
            [t('colCause'), t(`cause.${record.cause}`)],
            [
              t('retries'),
              t('retriesValue', { used: record.retriesUsed, left: record.retriesLeft }),
            ],
            [t('inReviewSince'), f.dateTime(record.inReviewSince)],
            [
              t('due'),
              <DueChip key="due" due={record.slaDueAt} now={now} overdue={record.overdue} />,
            ],
          ]}
        />
      </DrawerSection>
      <DrawerSection title={t('images')}>
        {record.documentImages.length === 0 ? (
          <p className="text-body text-muted">{t('noImages')}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {record.documentImages.map((image) => (
              <li key={image.url}>
                <ImageLink href={image.url} label={image.label} />
              </li>
            ))}
          </ul>
        )}
      </DrawerSection>
      <DrawerSection title={t('attempts')}>
        {record.attempts.length === 0 ? (
          <p className="text-body text-muted">{t('noAttempts')}</p>
        ) : (
          <SmallTable
            caption={t('attemptsCaption')}
            columns={[t('colStarted'), t('colStatus'), t('faceScore'), t('colResult')]}
            rows={record.attempts.map((a) => [
              f.dateTime(a.createdAt),
              a.status,
              a.faceScoreBp === null ? '—' : percent(a.faceScoreBp),
              a.failureReason ?? '—',
            ])}
          />
        )}
      </DrawerSection>
      <DrawerSection title={t('duplicates')}>
        {record.duplicates.length === 0 ? (
          <p className="text-body text-muted">{t('noDuplicates')}</p>
        ) : (
          <SmallTable
            caption={t('duplicatesCaption')}
            columns={[
              t('colRecord'),
              t('colSignal'),
              t('colStatus'),
              t('colLast4'),
              t('colCreated'),
            ]}
            rows={record.duplicates.map((d) => [
              <ShortId key="id" id={d.kycRecordId} />,
              d.signalType,
              t(`status.${d.status}`),
              d.docLast4 ?? '—',
              f.date(d.createdAt),
            ])}
          />
        )}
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
          check={checkIdentity}
          submit={(input) => decide('APPROVE', input)}
        >
          {(needsName || needsDob) && (
            <>
              <p className="text-body text-muted">{t('approveMissing')}</p>
              {needsName && (
                <Input
                  label={t('enterLegalName')}
                  value={legalName}
                  maxLength={100}
                  autoComplete="off"
                  error={nameError}
                  onChange={(e) => {
                    setLegalName(e.target.value);
                  }}
                />
              )}
              {needsDob && (
                <Input
                  label={t('enterDob')}
                  type="date"
                  value={dob}
                  error={dobError}
                  onChange={(e) => {
                    setDob(e.target.value);
                  }}
                />
              )}
            </>
          )}
        </Decision>
        <Decision
          label={t('resubmit')}
          title={t('resubmitTitle')}
          body={t('resubmitBody')}
          confirmLabel={t('resubmit')}
          reasons={KYC_RESUBMISSION_REASONS.map((r) => ({
            value: r,
            label: t(`resubmitReasons.${r}`),
          }))}
          submit={(input) => decide('REQUEST_RESUBMISSION', input)}
        />
        <Decision
          label={t('reject')}
          variant="danger"
          title={t('rejectTitle')}
          body={t('rejectBody')}
          confirmLabel={t('reject')}
          confirmVariant="danger"
          reasons={KYC_REVIEW_REJECT_REASONS.map((r) => ({
            value: r,
            label: t(`rejectReasons.${r}`),
          }))}
          submit={(input) => decide('REJECT', input)}
        />
      </div>
    </Drawer>
  );
}

'use client';
// /deliveries/:id/pack (App Flow §5.3; custody spec §9.1, §12.2; HAND-003; P6-09): one uninterrupted in-page camera
// session (D-16). 1 "Show what's inside" → 2 preview (Retake / Use photo) → 3 "Seal the parcel and write GP-XXXX across
// the tape" → 4 sealed photo with the code visible → 5 upload (retries for `CFG-UPLOAD-RETRY-MINUTES`, continues after a
// reload) → "Packed ✓" only once the server stored both photos. A gap over `CFG-PACKING-MAX-GAP-MINUTES` flags the
// delivery for review on the server; the sender is not blocked.
import { EmptyState } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import { CameraCapture } from './camera';
import { PhotoUploads } from './photos';
import { BackToBooking, BigLink, type DeliveryView, Done } from './shared';
import { useDelivery, usePartyQueue } from './use-delivery';

type Step = 'contents' | 'seal' | 'sealed' | 'upload';

export function PackScreen({ id }: { id: string }) {
  const t = useTranslations('handover.pack');
  const tl = useTranslations('handover.common');
  const { state, reload } = useDelivery(id);
  const view = state.kind === 'ready' ? state.data : undefined;
  const queue = usePartyQueue(id, view, state.kind === 'error');
  const [step, setStep] = useState<Step>('contents');

  if (state.kind === 'loading') {
    return (
      <PageFrame title={t('title')}>
        <Loading label={tl('loading')} />
      </PageFrame>
    );
  }
  if (state.kind === 'error') {
    return (
      <PageFrame title={t('title')}>
        <LoadFailed failure={state.failure} onRetry={reload} />
      </PageFrame>
    );
  }
  const v: DeliveryView = state.data;
  const stored = (stage: string) =>
    v.evidence.some((e) => e.stage === stage && e.status === 'STORED' && e.count > 0);
  const waiting = queue.photos.filter(
    (j) => j.stage === 'PACK_CONTENTS' || j.stage === 'PACK_SEALED',
  );
  const packed =
    (stored('PACK_SEALED') || (step === 'upload' && queue.uploaded.length >= 2)) &&
    waiting.length === 0;
  const frame = (children: ReactNode, intro?: string) => (
    <PageFrame title={t('title')} intro={intro ?? tl('bookingCode', { code: v.shortCode })}>
      {children}
    </PageFrame>
  );

  if (v.role !== 'SENDER') {
    return frame(
      <>
        <EmptyState title={t('senderOnly')}>{t('senderOnlyBody')}</EmptyState>
        <BackToBooking view={v} />
      </>,
    );
  }
  if (packed) {
    return frame(
      <>
        <Done title={t('done')}>{t('doneBody')}</Done>
        <BigLink href={`/deliveries/${v.deliveryId}/pickup`} tone="primary">
          {t('toPickup')}
        </BigLink>
        <BackToBooking view={v} />
      </>,
    );
  }
  if (v.status !== 'PENDING_PICKUP') {
    return frame(
      <>
        <EmptyState title={t('closed')}>{t('closedBody')}</EmptyState>
        <BackToBooking view={v} />
      </>,
    );
  }
  // Photos already waiting (a reload during the upload) go straight to the upload step.
  const current: Step = waiting.length > 0 && step === 'contents' ? 'upload' : step;
  const maxBytes = v.clientConfig.photoMaxKb * 1024;
  const stepNo = { contents: 1, seal: 3, sealed: 4, upload: 5 }[current];

  return frame(
    <>
      <p className="text-small font-semibold text-muted" aria-live="polite">
        {t('step', { n: stepNo, total: 5 })}
      </p>
      {queue.unavailable && (
        <p
          role="alert"
          className="rounded-control bg-danger-light px-4 py-3 text-body text-danger-text"
        >
          {tl('noStorage')}
        </p>
      )}
      {current === 'contents' && (
        <Section title={t('contentsTitle')}>
          <CameraCapture
            maxBytes={maxBytes}
            prompt={t('contentsPrompt')}
            onUse={async (photo) => {
              if ((await queue.addPhoto(photo, 'PACK_CONTENTS')) !== null) setStep('seal');
            }}
          />
        </Section>
      )}
      {current === 'seal' && (
        <Section title={t('sealTitle')}>
          <p className="text-body">{t('sealPrompt')}</p>
          <p
            className="rounded-card border-2 border-dashed border-primary bg-primary-light px-4 py-5 text-center font-mono text-[2rem] font-bold tracking-widest text-primary"
            data-testid="booking-code"
          >
            {v.shortCode}
          </p>
          <button
            type="button"
            onClick={() => {
              setStep('sealed');
            }}
            className="press min-h-12 rounded-control bg-primary px-5 text-body font-semibold text-white"
          >
            {t('sealDone')}
          </button>
        </Section>
      )}
      {current === 'sealed' && (
        <Section title={t('sealedTitle')}>
          <CameraCapture
            maxBytes={maxBytes}
            prompt={t('sealedPrompt', { code: v.shortCode })}
            onUse={async (photo) => {
              if ((await queue.addPhoto(photo, 'PACK_SEALED')) !== null) setStep('upload');
            }}
          />
        </Section>
      )}
      {current === 'upload' && (
        <Section title={t('uploadTitle')}>
          <p className="text-body">{t('uploadBody')}</p>
          <PhotoUploads
            queue={queue}
            stages={['PACK_CONTENTS', 'PACK_SEALED']}
            onRetake={(job) => {
              setStep(job.stage === 'PACK_CONTENTS' ? 'contents' : 'sealed');
            }}
          />
        </Section>
      )}
    </>,
  );
}

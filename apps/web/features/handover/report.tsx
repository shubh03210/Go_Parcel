'use client';
// /deliveries/:id/report (App Flow §6.8 "Report loss or damage"; custody spec §6.5, §12.2, OP-18; HAND-012; P6-09): the
// traveler reports the parcel lost or damaged while carrying it. Type, description, up to four photos from the in-page
// camera, Submit ▣ → `POST /deliveries/{id}/exception-report` → the delivery is in EXCEPTION and ops investigate
// (DISP-002, P8). The report needs the network (same Idempotency-Key on "Try again"); the photos are kept in memory
// until the report is accepted, then queued as EXCEPTION evidence and uploaded with retries (a weak signal never holds
// the report back).
import { Button, EmptyState, Textarea } from '@goparcel/ui';
import type { CapturedPhoto } from '@goparcel/ui/camera';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { call, type Failure } from '../auth/call';
import { api } from '../auth/client';
import { Confirm } from '../data/confirm';
import { ChoiceChips, LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import { CameraCapture } from './camera';
import { PhotoUploads } from './photos';
import { BackToBooking, Done, retryable, useHandoverProblem, useIdempotencyKey } from './shared';
import { useDelivery, usePartyQueue } from './use-delivery';

type Cause = 'LOSS_REPORTED' | 'DAMAGE_REPORTED';
const DESCRIPTION = { min: 10, max: 500 } as const;
/** `EVIDENCE_PER_STAGE_MAX` (custody spec §9.1): the server refuses a fifth photo of a stage. */
const EVIDENCE_PER_STAGE_MAX = 4;

export function ReportScreen({ id }: { id: string }) {
  const t = useTranslations('handover.report');
  const tl = useTranslations('handover.common');
  const tc = useTranslations('common');
  const problem = useHandoverProblem();
  const { state, reload } = useDelivery(id);
  const view = state.kind === 'ready' ? state.data : undefined;
  const queue = usePartyQueue(id, view, state.kind === 'error');
  const idem = useIdempotencyKey();
  const [cause, setCause] = useState<Cause | null>(null);
  const [description, setDescription] = useState('');
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [camera, setCamera] = useState(false);
  const [errors, setErrors] = useState<{ cause?: string; description?: string }>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sent, setSent] = useState(false);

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
  const v = state.data;
  const intro = tl('bookingCode', { code: v.shortCode });
  if (sent || (v.status === 'EXCEPTION' && !confirming)) {
    return (
      <PageFrame title={t('title')} intro={intro}>
        <Done title={t('sent')}>{t('sentBody')}</Done>
        <PhotoUploads queue={queue} stages={['EXCEPTION']} />
        <BackToBooking view={v} />
      </PageFrame>
    );
  }
  if (v.role !== 'TRAVELER' || v.status !== 'IN_TRANSIT') {
    return (
      <PageFrame title={t('title')} intro={intro}>
        <EmptyState title={t('notOpen')}>{t('notOpenBody')}</EmptyState>
        <BackToBooking view={v} />
      </PageFrame>
    );
  }

  const validate = (): boolean => {
    const next: { cause?: string; description?: string } = {};
    if (cause === null) next.cause = t('causeRequired');
    const length = description.trim().length;
    if (length < DESCRIPTION.min || length > DESCRIPTION.max) {
      next.description = t('descriptionLength', DESCRIPTION);
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async () => {
    if (cause === null) return;
    setBusy(true);
    setFailure(null);
    const result = await call(
      api.POST('/api/v1/deliveries/{id}/exception-report', {
        params: { path: { id: v.deliveryId } },
        headers: { 'Idempotency-Key': idem.key() },
        body: { type: cause, description: description.trim() },
      }),
    );
    setBusy(false);
    if (!result.ok) {
      if (!retryable(result)) idem.done();
      setFailure(result);
      return;
    }
    idem.done();
    for (const photo of photos) await queue.addPhoto(photo, 'EXCEPTION');
    setPhotos([]);
    setConfirming(false);
    setSent(true);
    reload();
  };

  return (
    <PageFrame title={t('title')} intro={intro}>
      <form
        className="flex flex-col gap-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (validate()) setConfirming(true);
        }}
      >
        <ChoiceChips
          legend={t('causeLegend')}
          name="cause"
          value={cause}
          columns={2}
          options={[
            { value: 'LOSS_REPORTED', label: t('lost') },
            { value: 'DAMAGE_REPORTED', label: t('damaged') },
          ]}
          onChange={setCause}
          error={errors.cause}
        />
        <Textarea
          label={t('descriptionLabel')}
          hint={t('descriptionHint', DESCRIPTION)}
          value={description}
          maxLength={DESCRIPTION.max}
          onChange={(e) => {
            setDescription(e.target.value);
          }}
          error={errors.description}
        />
        <Section title={t('photosTitle')}>
          <p className="text-small text-muted">
            {t('photosHint', { max: EVIDENCE_PER_STAGE_MAX })}
          </p>
          {photos.length > 0 && (
            <p role="status" className="text-body font-semibold">
              {t('photosTaken', { n: photos.length })}
            </p>
          )}
          {camera ? (
            <CameraCapture
              maxBytes={v.clientConfig.photoMaxKb * 1024}
              onUse={(photo) => {
                setPhotos((p) => [...p, photo]);
                setCamera(false);
              }}
            />
          ) : (
            photos.length < EVIDENCE_PER_STAGE_MAX && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setCamera(true);
                }}
              >
                {t('addPhoto')}
              </Button>
            )
          )}
        </Section>
        {failure !== null && !confirming && (
          <p role="alert" className="text-body text-danger-text">
            {problem(failure)}
          </p>
        )}
        <Button type="submit" size="lg" fullWidth variant="danger">
          {t('submit')}
        </Button>
      </form>
      <Confirm
        open={confirming}
        onOpenChange={setConfirming}
        title={t('confirmTitle')}
        description={t('confirmBody')}
        closeLabel={tc('back')}
        action={
          <Button
            variant="danger"
            onClick={() => void submit()}
            loading={busy}
            loadingText={tc('pleaseWait')}
          >
            {t('submit')}
          </Button>
        }
      >
        {failure !== null && (
          <p role="alert" className="text-body text-danger-text">
            {problem(failure)}
          </p>
        )}
      </Confirm>
    </PageFrame>
  );
}

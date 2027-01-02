'use client';
// Upload state of the photos of one delivery (custody spec §9.2, §12.1; App Flow §5.3 step 5, §6.7 step 6, §9
// CHECKSUM_MISMATCH): saved on the phone and uploading (with retries for `CFG-UPLOAD-RETRY-MINUTES`), waiting for the
// code to be verified, uploaded ✓, or "Photo upload failed" with "Try again" (or "Retake" when the server refused the
// bytes). A photo is never reported uploaded before the server stored it.
import { Button, StatusBadge } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import type { OfflineQueue, PhotoJobView } from './offline-queue';

const RETAKE = new Set(['METADATA', 'TOO_LARGE', 'WRONG_TYPE']);

export function PhotoUploads({
  queue,
  stages,
  onRetake,
}: {
  queue: OfflineQueue;
  /** The evidence stages this page shows. */
  stages: readonly string[];
  onRetake?: (job: PhotoJobView) => void;
}) {
  const t = useTranslations('handover.photos');
  const jobs = queue.photos.filter((j) => stages.includes(j.stage));
  const done = queue.uploaded.length;
  if (jobs.length === 0 && done === 0) return null;
  return (
    <ul className="flex flex-col gap-2" aria-label={t('listLabel')} data-testid="photo-uploads">
      {jobs.map((job) => (
        <li
          key={job.id}
          className="flex flex-col gap-2 rounded-control border border-border bg-surface px-4 py-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body font-semibold">{t(`stage.${job.stage}`)}</span>
            {job.status === 'FAILED' ? (
              <StatusBadge tone="problem">{t('failed')}</StatusBadge>
            ) : (
              <StatusBadge tone="attention">{t('uploading')}</StatusBadge>
            )}
          </div>
          {job.status === 'FAILED' ? (
            <div className="flex flex-col gap-2">
              <p role="alert" className="text-body text-danger-text">
                {RETAKE.has(job.failure ?? '') ? t('retakeNeeded') : t('failedHint')}
              </p>
              {RETAKE.has(job.failure ?? '') ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    void queue.discardPhoto(job.id);
                    onRetake?.(job);
                  }}
                >
                  {t('retake')}
                </Button>
              ) : (
                <Button variant="outline" onClick={() => void queue.retryPhoto(job.id)}>
                  {t('tryAgain')}
                </Button>
              )}
            </div>
          ) : (
            <p className="text-small text-muted">{t('savedOnPhone')}</p>
          )}
        </li>
      ))}
      {done > 0 && (
        <li
          role="status"
          className="rounded-control bg-success-light px-4 py-3 text-body text-success-text"
        >
          {t('uploaded', { n: done })}
        </li>
      )}
    </ul>
  );
}

'use client';
// The in-page camera (D-16: no gallery input; custody spec §12.1; App Flow §5.3 steps 1–2, §6.7 step 6, §6.8): live
// preview from the rear camera → "Take photo" → preview → "Retake" / "Use photo". The photo is re-encoded under
// `CFG-PHOTO-MAX-KB` and hashed by `@goparcel/ui/camera`; the stream is stopped as soon as a photo is taken or the
// step closes (battery and privacy on low-end phones).
import { Button } from '@goparcel/ui';
import {
  type CapturedPhoto,
  capturePhoto,
  openCamera,
  PhotoError,
  stopCamera,
} from '@goparcel/ui/camera';
import { Camera, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

export interface CameraCaptureProps {
  /** `clientConfig.photoMaxKb × 1024`. */
  maxBytes: number;
  /** Extra guidance above the preview (e.g. the booking code to write on the tape). */
  prompt?: string;
  /** Label of the button that accepts the photo. */
  useLabel?: string;
  onUse: (photo: CapturedPhoto) => void | Promise<void>;
}

type State =
  | { kind: 'starting' }
  | { kind: 'live' }
  | { kind: 'capturing' }
  | { kind: 'preview'; photo: CapturedPhoto; url: string }
  | { kind: 'error'; code: string };

export function CameraCapture({ maxBytes, prompt, useLabel, onUse }: CameraCaptureProps) {
  const t = useTranslations('handover.camera');
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [state, setState] = useState<State>({ kind: 'starting' });
  const [round, setRound] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const guard = { live: true };
    void (async () => {
      try {
        const s = await openCamera();
        if (!guard.live) {
          stopCamera(s);
          return;
        }
        stream.current = s;
        if (video.current !== null) {
          video.current.srcObject = s;
          await video.current.play().catch(() => undefined);
        }
        setState({ kind: 'live' });
      } catch (error) {
        if (guard.live)
          setState({
            kind: 'error',
            code: error instanceof PhotoError ? error.code : 'CAMERA_UNAVAILABLE',
          });
      }
    })();
    return () => {
      guard.live = false;
      if (stream.current !== null) stopCamera(stream.current);
      stream.current = null;
    };
  }, [round]);

  // The preview URL is released when the preview goes away.
  useEffect(() => {
    if (state.kind !== 'preview') return;
    const { url } = state;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [state]);

  const take = async () => {
    if (video.current === null) return;
    setState({ kind: 'capturing' });
    try {
      const photo = await capturePhoto(video.current, { maxBytes });
      if (stream.current !== null) stopCamera(stream.current);
      stream.current = null;
      const url = URL.createObjectURL(
        new Blob([photo.bytes.slice().buffer], { type: photo.contentType }),
      );
      setState({ kind: 'preview', photo, url });
    } catch (error) {
      setState({ kind: 'error', code: error instanceof PhotoError ? error.code : 'ENCODE_FAILED' });
    }
  };

  const retake = () => {
    setState({ kind: 'starting' });
    setRound((r) => r + 1);
  };

  const use = async () => {
    if (state.kind !== 'preview') return;
    setSaving(true);
    try {
      await onUse(state.photo);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {prompt !== undefined && <p className="text-body font-semibold text-dark">{prompt}</p>}
      <div className="relative aspect-[3/4] w-full overflow-hidden rounded-card bg-dark">
        {state.kind === 'preview' ? (
          // eslint-disable-next-line @next/next/no-img-element -- a local blob preview, never optimised
          <img src={state.url} alt={t('previewAlt')} className="size-full object-contain" />
        ) : (
          <video
            ref={video}
            muted
            playsInline
            autoPlay
            aria-label={t('liveLabel')}
            className="size-full object-cover"
          />
        )}
        {state.kind === 'starting' && (
          <p
            role="status"
            className="absolute inset-0 flex items-center justify-center text-body text-white"
          >
            {t('starting')}
          </p>
        )}
      </div>
      {state.kind === 'error' && (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-control bg-danger-light px-4 py-3 text-body text-danger-text"
        >
          <span>{t(`error.${errorKey(state.code)}`)}</span>
          <Button variant="outline" onClick={retake}>
            {t('tryAgain')}
          </Button>
        </div>
      )}
      {state.kind === 'preview' ? (
        <div className="grid grid-cols-2 gap-3">
          <Button variant="outline" size="lg" onClick={retake} disabled={saving}>
            <RotateCcw aria-hidden="true" className="size-5" />
            {t('retake')}
          </Button>
          <Button size="lg" onClick={() => void use()} loading={saving} loadingText={t('saving')}>
            {useLabel ?? t('use')}
          </Button>
        </div>
      ) : (
        state.kind !== 'error' && (
          <Button
            size="lg"
            fullWidth
            onClick={() => void take()}
            disabled={state.kind !== 'live'}
            loading={state.kind === 'capturing'}
            loadingText={t('preparing')}
          >
            <Camera aria-hidden="true" className="size-5" />
            {t('take')}
          </Button>
        )
      )}
    </div>
  );
}

const ERRORS = new Set(['CAMERA_DENIED', 'CAMERA_UNAVAILABLE', 'TOO_LARGE', 'NOT_READY']);
const errorKey = (code: string): string => (ERRORS.has(code) ? code : 'OTHER');

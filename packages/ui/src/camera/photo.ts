// Camera pipeline (custody spec §12.1; arch §8.10 step 1, §13.2; D-16).
//
// getUserMedia only (no gallery input) → the current video frame drawn on a canvas → re-encoded as JPEG (or WebP),
// stepping the quality and then the size down until the file is within `CFG-PHOTO-MAX-KB` → metadata check →
// SHA-256 through SubtleCrypto → `capturedAt` in device time. The result is exactly what the server later verifies
// (`POST …/evidence` sha256 and sizeBytes, then `…/complete`).
import { maybe } from '../env.js';
import { sha256Hex } from '../sha256.js';
import {
  hasEmbeddedMetadata,
  type ImageType,
  sniffImageType,
  stripEmbeddedMetadata,
} from './metadata.js';

export interface CapturedPhoto {
  /** The encoded file, metadata-free; the bytes the checksum and the upload use. */
  readonly bytes: Uint8Array;
  readonly contentType: ImageType;
  readonly sizeBytes: number;
  /** Lower-case hex SHA-256 of `bytes` (the server compares it with what it reads back). */
  readonly sha256: string;
  /** Device time of the capture (ISO 8601); evidence times on the server are its own receipt times. */
  readonly capturedAt: string;
  readonly width: number;
  readonly height: number;
}

export type PhotoErrorCode =
  'CAMERA_UNAVAILABLE' | 'CAMERA_DENIED' | 'NOT_READY' | 'TOO_LARGE' | 'ENCODE_FAILED' | 'METADATA';

/** A camera or encoding failure; `code` picks the copy, the message is for developers only. */
export class PhotoError extends Error {
  constructor(
    readonly code: PhotoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PhotoError';
  }
}

/** Encodes the frame scaled by `scale` as `type` at `quality`; resolves with the file or null. */
export type FrameEncoder = (
  scale: number,
  type: ImageType,
  quality: number,
) => Promise<Blob | null>;

export interface EncodeOptions {
  /** `CFG-PHOTO-MAX-KB` × 1024. */
  readonly maxBytes: number;
  /** Source frame size in pixels. */
  readonly width: number;
  readonly height: number;
  /** Longest edge of the first attempt (default 1600 px). */
  readonly maxEdge?: number;
  /** Smallest longest edge tried before giving up (default 640 px). */
  readonly minEdge?: number;
  /** Formats in order of preference (default JPEG only). */
  readonly types?: readonly ImageType[];
  /** Quality steps (default 0.85 → 0.45). */
  readonly qualities?: readonly number[];
}

export interface EncodedFrame {
  readonly blob: Blob;
  readonly contentType: ImageType;
  readonly width: number;
  readonly height: number;
}

const DEFAULT_QUALITIES = [0.85, 0.75, 0.65, 0.55, 0.45] as const;
/** Each size step keeps 80 % of the edge (64 % of the pixels). */
const SCALE_STEP = 0.8;

/**
 * Finds the first encoding within `maxBytes`: for each size (from `maxEdge` down by 20 % per step to `minEdge`) and
 * format, quality steps down. A format the engine does not produce (Safari answers WebP with PNG) is skipped.
 */
export async function encodeUnderLimit(
  encode: FrameEncoder,
  options: EncodeOptions,
): Promise<EncodedFrame> {
  const { maxBytes, width, height } = options;
  const longest = Math.max(width, height);
  if (longest <= 0) throw new PhotoError('NOT_READY', 'the frame has no size');
  const maxEdge = options.maxEdge ?? 1600;
  const minEdge = Math.min(options.minEdge ?? 640, longest);
  const types = options.types ?? ['image/jpeg'];
  const qualities = options.qualities ?? DEFAULT_QUALITIES;
  const unsupported = new Set<ImageType>();
  for (
    let scale = Math.min(1, maxEdge / longest);
    longest * scale >= minEdge - 0.5;
    scale *= SCALE_STEP
  ) {
    for (const type of types) {
      if (unsupported.has(type)) continue;
      for (const quality of qualities) {
        const blob = await encode(scale, type, quality);
        if (blob === null) continue;
        if (blob.type !== type) {
          unsupported.add(type);
          break;
        }
        if (blob.size <= maxBytes) {
          return {
            blob,
            contentType: type,
            width: Math.round(width * scale),
            height: Math.round(height * scale),
          };
        }
      }
    }
  }
  if (unsupported.size === types.length) {
    throw new PhotoError('ENCODE_FAILED', 'the browser produced none of the accepted formats');
  }
  throw new PhotoError('TOO_LARGE', `no encoding within ${String(maxBytes)} bytes`);
}

/**
 * The final checks on an encoded file: metadata removed (defence in depth; a canvas writes none), type sniffed from
 * the bytes, size within `maxBytes`, checksum computed over exactly the bytes that will be uploaded.
 */
export async function finalizePhoto(
  encoded: EncodedFrame,
  options: { readonly maxBytes: number; readonly now?: () => number },
): Promise<CapturedPhoto> {
  const raw = new Uint8Array(await encoded.blob.arrayBuffer());
  const bytes = stripEmbeddedMetadata(raw);
  if (hasEmbeddedMetadata(bytes)) throw new PhotoError('METADATA', 'metadata could not be removed');
  const contentType = sniffImageType(bytes);
  if (contentType === undefined) throw new PhotoError('ENCODE_FAILED', 'not a JPEG or WebP file');
  if (bytes.length > options.maxBytes) throw new PhotoError('TOO_LARGE', 'over the size limit');
  const now = options.now ?? Date.now;
  return {
    bytes,
    contentType,
    sizeBytes: bytes.length,
    sha256: await sha256Hex(bytes),
    capturedAt: new Date(now()).toISOString(),
    width: encoded.width,
    height: encoded.height,
  };
}

/** The camera constraints: rear camera, about 1080p, no audio. */
export const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1920 },
    height: { ideal: 1080 },
  },
};

/** Opens the rear camera (D-16: the in-page camera is the only source; there is no gallery input). */
export async function openCamera(
  mediaDevices: Partial<MediaDevices> | undefined = maybe.navigator?.mediaDevices,
): Promise<MediaStream> {
  if (mediaDevices?.getUserMedia === undefined) {
    throw new PhotoError('CAMERA_UNAVAILABLE', 'getUserMedia is not available');
  }
  try {
    return await mediaDevices.getUserMedia(CAMERA_CONSTRAINTS);
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    throw new PhotoError(
      name === 'NotAllowedError' || name === 'SecurityError'
        ? 'CAMERA_DENIED'
        : 'CAMERA_UNAVAILABLE',
      `getUserMedia failed: ${name}`,
    );
  }
}

/** Stops every track, so the camera light goes off. */
export function stopCamera(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

export interface CaptureOptions extends Omit<EncodeOptions, 'width' | 'height'> {
  readonly now?: () => number;
}

/**
 * Captures the video's current frame. One canvas is reused for every attempt and released afterwards (width and
 * height 0): low-end phones and iOS Safari cap total canvas memory, and a full-size frame is tens of megabytes.
 */
export async function capturePhoto(
  video: HTMLVideoElement,
  options: CaptureOptions,
): Promise<CapturedPhoto> {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (width === 0 || height === 0) throw new PhotoError('NOT_READY', 'the video has no frame yet');
  const canvas = document.createElement('canvas');
  try {
    const encode: FrameEncoder = (scale, type, quality) => {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const context = canvas.getContext('2d', { alpha: false });
      if (context === null) return Promise.resolve(null);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      return new Promise((resolve) => {
        canvas.toBlob(resolve, type, quality);
      });
    };
    const encoded = await encodeUnderLimit(encode, { ...options, width, height });
    return await finalizePhoto(encoded, options);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

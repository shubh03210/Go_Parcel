// @goparcel/ui/camera — the in-page camera pipeline (custody spec §12.1). A separate entry point, so only the
// routes that take photos load it (170 KB per-route budget).
export {
  CAMERA_CONSTRAINTS,
  type CapturedPhoto,
  type CaptureOptions,
  capturePhoto,
  type EncodedFrame,
  type EncodeOptions,
  encodeUnderLimit,
  finalizePhoto,
  type FrameEncoder,
  openCamera,
  PhotoError,
  type PhotoErrorCode,
  stopCamera,
} from './photo.js';
export {
  hasEmbeddedMetadata,
  type ImageType,
  sniffImageType,
  stripEmbeddedMetadata,
} from './metadata.js';
export { sha256Hex } from '../sha256.js';

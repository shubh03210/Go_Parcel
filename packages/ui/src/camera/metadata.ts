// Embedded image metadata (custody spec §9.2 "Embedded metadata", §12.1; arch §8.10 steps 1 and 3).
//
// The server refuses an evidence photo with a JPEG APP1 segment (EXIF or XMP) or a WebP `EXIF` / `XMP ` chunk
// (`CHECKSUM_MISMATCH`, reason `METADATA`), because such data can carry a location or device details. The camera
// pipeline re-encodes every frame on a canvas, which writes none; these functions are the defence in depth that
// checks (and, should an engine ever add some, removes) it before the checksum is computed. The detection mirrors
// `hasEmbeddedMetadata` in apps/api/src/platform/files/files.ts.

export type ImageType = 'image/jpeg' | 'image/webp';

/** The image type from the file's magic bytes; undefined for anything else. */
export function sniffImageType(bytes: Uint8Array): ImageType | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0) === 'RIFF' && ascii(bytes, 8) === 'WEBP') return 'image/webp';
  return undefined;
}

/** True when the photo carries a JPEG APP1 segment or a WebP EXIF / XMP chunk (what the server refuses). */
export function hasEmbeddedMetadata(bytes: Uint8Array): boolean {
  const type = sniffImageType(bytes);
  if (type === 'image/jpeg') return jpegSegments(bytes).some((s) => s.marker === APP1);
  if (type === 'image/webp') return webpChunks(bytes).some((c) => METADATA_CHUNKS.has(c.id));
  return false;
}

/**
 * The same image without metadata: JPEG APP1 (EXIF, XMP), APP13 (IPTC) and COM segments; WebP `EXIF` and `XMP `
 * chunks, with the VP8X flags and the RIFF size updated. Image data is copied byte for byte. Returns the input
 * itself when there is nothing to remove.
 */
export function stripEmbeddedMetadata(bytes: Uint8Array): Uint8Array {
  const type = sniffImageType(bytes);
  if (type === 'image/jpeg') return stripJpeg(bytes);
  if (type === 'image/webp') return stripWebp(bytes);
  return bytes;
}

const APP1 = 0xe1;
const APP13 = 0xed;
const COM = 0xfe;
const SOS = 0xda;
const EOI = 0xd9;
const JPEG_DROPPED = new Set([APP1, APP13, COM]);
const METADATA_CHUNKS = new Set(['EXIF', 'XMP ']);
/** VP8X flag bits: EXIF present (0x08), XMP present (0x04). */
const VP8X_METADATA_FLAGS = 0x08 | 0x04;

function ascii(bytes: Uint8Array, from: number): string {
  return String.fromCharCode(...bytes.subarray(from, from + 4));
}

interface Segment {
  readonly marker: number;
  readonly start: number;
  readonly end: number;
}

/** Header segments up to (not including) the start of scan; stops at anything malformed. */
function jpegSegments(bytes: Uint8Array): Segment[] {
  const segments: Segment[] = [];
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0;
    if (marker === SOS || marker === EOI) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      segments.push({ marker, start: at, end: at + 2 });
      at += 2;
      continue;
    }
    const end = at + 2 + (((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0));
    segments.push({ marker, start: at, end: Math.min(end, bytes.length) });
    at = end;
  }
  return segments;
}

function stripJpeg(bytes: Uint8Array): Uint8Array {
  const dropped = jpegSegments(bytes).filter((s) => JPEG_DROPPED.has(s.marker));
  if (dropped.length === 0) return bytes;
  const parts: Uint8Array[] = [];
  let from = 0;
  for (const segment of dropped) {
    parts.push(bytes.subarray(from, segment.start));
    from = segment.end;
  }
  parts.push(bytes.subarray(from));
  return concat(parts);
}

interface Chunk {
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

function webpChunks(bytes: Uint8Array): Chunk[] {
  const chunks: Chunk[] = [];
  let at = 12;
  while (at + 8 <= bytes.length) {
    const size =
      ((bytes[at + 4] ?? 0) |
        ((bytes[at + 5] ?? 0) << 8) |
        ((bytes[at + 6] ?? 0) << 16) |
        ((bytes[at + 7] ?? 0) << 24)) >>>
      0;
    const end = at + 8 + size + (size % 2);
    chunks.push({ id: ascii(bytes, at), start: at, end: Math.min(end, bytes.length) });
    at = end;
  }
  return chunks;
}

function stripWebp(bytes: Uint8Array): Uint8Array {
  const chunks = webpChunks(bytes);
  if (!chunks.some((c) => METADATA_CHUNKS.has(c.id))) return bytes;
  const kept = chunks.filter((c) => !METADATA_CHUNKS.has(c.id));
  const out = concat([bytes.subarray(0, 12), ...kept.map((c) => bytes.subarray(c.start, c.end))]);
  // The copy is a fresh buffer, so the header fields can be rewritten in place.
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(4, out.length - 8, true);
  let at = 12;
  for (const chunk of kept) {
    if (chunk.id === 'VP8X' && at + 8 < out.length) {
      out[at + 8] = (out[at + 8] ?? 0) & ~VP8X_METADATA_FLAGS;
    }
    at += chunk.end - chunk.start;
  }
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

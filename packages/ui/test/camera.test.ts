import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  encodeUnderLimit,
  finalizePhoto,
  type FrameEncoder,
  hasEmbeddedMetadata,
  PhotoError,
  sniffImageType,
  stripEmbeddedMetadata,
} from '../src/camera/index.js';

const MAX_BYTES = 800 * 1024; // CFG-PHOTO-MAX-KB 800 [PROPOSED]

const bytes = (...parts: (number[] | string)[]): Uint8Array =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === 'string' ? Array.from(new TextEncoder().encode(p)) : p)),
  );

/** A JPEG header with APP0 (JFIF), APP1 (EXIF with a fake GPS tag), APP13, COM, DQT, then scan data and EOI. */
function jpegWithMetadata(): Uint8Array {
  return bytes(
    [0xff, 0xd8],
    [0xff, 0xe0, 0x00, 0x10],
    'JFIF\0',
    [1, 1, 0, 0, 1, 0, 1, 0, 0],
    [0xff, 0xe1, 0x00, 0x0e],
    'Exif\0\0GPS:',
    [0x00, 0x01],
    [0xff, 0xed, 0x00, 0x06],
    'IPTC',
    [0xff, 0xfe, 0x00, 0x05],
    'hi!',
    [0xff, 0xdb, 0x00, 0x04, 0x00, 0x01],
    [0xff, 0xda, 0x00, 0x04, 0x00, 0x00],
    [0x12, 0x34, 0xff, 0x00, 0x56],
    [0xff, 0xd9],
  );
}

const le32 = (n: number): number[] => [
  n & 0xff,
  (n >> 8) & 0xff,
  (n >> 16) & 0xff,
  (n >> 24) & 0xff,
];

/** A WebP file: VP8X (EXIF and XMP flags set), VP8 data, EXIF and XMP chunks (odd size, padded). */
function webpWithMetadata(): Uint8Array {
  const body = bytes(
    'WEBP',
    'VP8X',
    le32(10),
    [0x0c, 0, 0, 0, 9, 0, 0, 9, 0, 0],
    'VP8 ',
    le32(4),
    [1, 2, 3, 4],
    'EXIF',
    le32(5),
    'GPS!!',
    [0],
    'XMP ',
    le32(2),
    'xx',
  );
  return bytes('RIFF', le32(body.length), [...body]);
}

const blob = (data: Uint8Array, type: string): Blob =>
  new Blob([data as Uint8Array<ArrayBuffer>], { type });
const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

describe('camera pipeline (custody spec §12.1, arch §8.10 step 1)', () => {
  it('T-UI-CUS-01 EXIF/XMP stripped: JPEG APP1 (and APP13, COM) removed, image data kept byte for byte', () => {
    const input = jpegWithMetadata();
    expect(hasEmbeddedMetadata(input)).toBe(true);
    const out = stripEmbeddedMetadata(input);
    expect(hasEmbeddedMetadata(out)).toBe(false);
    expect(sniffImageType(out)).toBe('image/jpeg');
    const text = String.fromCharCode(...out);
    expect(text).not.toContain('Exif');
    expect(text).not.toContain('IPTC');
    expect(text).toContain('JFIF');
    // Everything from the quantisation table to the end is untouched.
    const tail = input.subarray(input.indexOf(0xdb) - 1);
    expect(out.subarray(out.length - tail.length)).toEqual(tail);
    // Nothing to remove → the same bytes back.
    expect(stripEmbeddedMetadata(out)).toBe(out);
  });

  it('T-UI-CUS-01 EXIF/XMP stripped: WebP EXIF and XMP chunks removed, VP8X flags and RIFF size fixed', () => {
    const input = webpWithMetadata();
    expect(hasEmbeddedMetadata(input)).toBe(true);
    const out = stripEmbeddedMetadata(input);
    expect(hasEmbeddedMetadata(out)).toBe(false);
    expect(sniffImageType(out)).toBe('image/webp');
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    expect(view.getUint32(4, true)).toBe(out.length - 8);
    expect((out[20] ?? 0xff) & 0x0c).toBe(0); // VP8X flags byte: EXIF and XMP bits cleared
    expect(String.fromCharCode(...out)).not.toContain('GPS');
    expect(String.fromCharCode(...out)).toContain('VP8 ');
  });

  it('T-UI-CUS-01 checksum matches: finalizePhoto hashes exactly the metadata-free bytes it returns', async () => {
    const photo = await finalizePhoto(
      {
        blob: blob(jpegWithMetadata(), 'image/jpeg'),
        contentType: 'image/jpeg',
        width: 1600,
        height: 1200,
      },
      { maxBytes: MAX_BYTES, now: () => Date.UTC(2027, 0, 1, 10, 0, 0) },
    );
    expect(hasEmbeddedMetadata(photo.bytes)).toBe(false);
    expect(photo.sha256).toBe(sha(photo.bytes));
    expect(photo.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(photo.sizeBytes).toBe(photo.bytes.length);
    expect(photo.contentType).toBe('image/jpeg');
    expect(photo.capturedAt).toBe('2027-01-01T10:00:00.000Z');
  });

  it('T-UI-CUS-01 size cap: quality steps down, then the size, until the file is within CFG-PHOTO-MAX-KB', async () => {
    const calls: [number, string, number][] = [];
    // A fake encoder: bytes ∝ pixels × quality, about 1.2 MB at full size and quality 0.85.
    const encode: FrameEncoder = (scale, type, quality) => {
      calls.push([scale, type, quality]);
      const size = Math.round(1_450_000 * scale * scale * quality);
      return Promise.resolve(blob(new Uint8Array(size), type));
    };
    const frame = await encodeUnderLimit(encode, {
      maxBytes: MAX_BYTES,
      width: 1600,
      height: 1200,
    });
    expect(frame.blob.size).toBeLessThanOrEqual(MAX_BYTES);
    expect(frame.contentType).toBe('image/jpeg');
    // Full size first, stepping quality: 0.85, 0.75 and 0.65 are too big; 0.55 fits (797 500 bytes).
    expect(calls.map((c) => c[2])).toEqual([0.85, 0.75, 0.65, 0.55]);
    expect(frame.width).toBe(1600);

    // A frame that fits nowhere at full size is scaled down by 20 % per step.
    const big = await encodeUnderLimit(
      (scale, type, quality) =>
        Promise.resolve(
          blob(new Uint8Array(Math.round(4_000_000 * scale * scale * quality)), type),
        ),
      { maxBytes: MAX_BYTES, width: 4000, height: 3000 },
    );
    expect(big.blob.size).toBeLessThanOrEqual(MAX_BYTES);
    expect(big.width).toBeLessThanOrEqual(1600); // the first attempt is already capped at a 1600 px edge

    // Nothing fits → TOO_LARGE, never a file over the limit.
    await expect(
      encodeUnderLimit((_s, type) => Promise.resolve(blob(new Uint8Array(MAX_BYTES + 1), type)), {
        maxBytes: MAX_BYTES,
        width: 1600,
        height: 1200,
      }),
    ).rejects.toMatchObject({ code: 'TOO_LARGE' });
  });

  it('T-UI-CUS-01 size cap: a format the browser does not produce (Safari WebP → PNG) falls back to JPEG', async () => {
    const frame = await encodeUnderLimit(
      (_s, type) =>
        Promise.resolve(blob(new Uint8Array(1000), type === 'image/webp' ? 'image/png' : type)),
      { maxBytes: MAX_BYTES, width: 800, height: 600, types: ['image/webp', 'image/jpeg'] },
    );
    expect(frame.contentType).toBe('image/jpeg');
  });

  it('T-UI-CUS-01 size cap: finalizePhoto refuses a file over the limit and anything not JPEG or WebP', async () => {
    const jpeg = jpegWithMetadata();
    await expect(
      finalizePhoto(
        { blob: blob(jpeg, 'image/jpeg'), contentType: 'image/jpeg', width: 1, height: 1 },
        { maxBytes: 10 },
      ),
    ).rejects.toBeInstanceOf(PhotoError);
    await expect(
      finalizePhoto(
        {
          blob: blob(bytes([0x89], 'PNG'), 'image/jpeg'),
          contentType: 'image/jpeg',
          width: 1,
          height: 1,
        },
        { maxBytes: MAX_BYTES },
      ),
    ).rejects.toMatchObject({ code: 'ENCODE_FAILED' });
  });
});

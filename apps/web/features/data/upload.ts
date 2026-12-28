'use client';
// Direct upload of a ticket or vehicle document (platform spec §8): the API gives a signed URL, the browser PUTs the
// file there, then the API checks it against its SHA-256. Images (JPEG, WebP) and PDF up to 10 MB.
export const UPLOAD_TYPES = ['image/jpeg', 'image/webp', 'application/pdf'] as const;
export type UploadType = (typeof UPLOAD_TYPES)[number];
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

export function uploadTypeOf(file: File): UploadType | undefined {
  return UPLOAD_TYPES.find((t) => t === file.type);
}

export async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** PUT to the signed URL; true when the store accepted it. */
export async function putFile(
  upload: { url: string; headers: Record<string, string> },
  file: File,
): Promise<boolean> {
  try {
    const res = await fetch(upload.url, { method: 'PUT', headers: upload.headers, body: file });
    return res.ok;
  } catch {
    return false;
  }
}

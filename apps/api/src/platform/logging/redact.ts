// Redaction for logs and Sentry events (platform spec §9.1–§9.2; PRD privacy rules). One list, used by both:
// a field whose name matches is replaced by REDACTED at any depth, and recipient links lose their token in
// every string (`/recipient/<token>` → `/recipient/[redacted]`).

export const REDACTED = '[redacted]';

/** Field names redacted wherever they appear (compared lower-case). */
const EXACT = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'pnr',
  'seat',
  'coach',
  'token',
  'code',
  'otp',
  'pan',
  'recipientname',
  'email',
  'password',
  'secret',
  // WhatsApp Graph API and webhook fields that hold the phone number (platform spec §14.11)
  'wa_id',
  'recipient_id',
]);

/** `*.phone*` and `*.document*` in the spec; also any `…token` / `…secret` / `…password` field. */
const CONTAINS = ['phone', 'document'];
const ENDS_WITH = ['token', 'secret', 'password'];

export function isRedactedKey(key: string): boolean {
  const k = key.toLowerCase();
  return (
    EXACT.has(k) || CONTAINS.some((p) => k.includes(p)) || ENDS_WITH.some((p) => k.endsWith(p))
  );
}

const RECIPIENT_PATH = /\/recipient\/[^/?#\s"']+/g;

/** Removes the token from recipient links anywhere in a string. */
export function redactString(value: string): string {
  return value.replace(RECIPIENT_PATH, '/recipient/[redacted]');
}

const MAX_DEPTH = 10;

/**
 * A copy of `value` with listed fields replaced and recipient tokens removed from strings. Errors keep their
 * name, message and stack (themselves cleaned); cycles and very deep values are cut.
 */
export function redact(value: unknown): unknown {
  return walk(value, 0, new WeakSet());
}

function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date || Buffer.isBuffer(value)) return value;
  if (seen.has(value)) return '[circular]';
  if (depth >= MAX_DEPTH) return '[truncated]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item: unknown) => walk(item, depth + 1, seen));
  const out: Record<string, unknown> = {};
  if (value instanceof Error) {
    out['name'] = value.name;
    out['message'] = redactString(value.message);
    if (value.stack !== undefined) out['stack'] = redactString(value.stack);
  }
  for (const [key, item] of Object.entries(value)) {
    out[key] = isRedactedKey(key) ? REDACTED : walk(item, depth + 1, seen);
  }
  return out;
}

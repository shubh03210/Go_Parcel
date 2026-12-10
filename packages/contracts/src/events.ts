// Integration events (architecture §7.5; platform spec §5). Name = `<module>.<aggregate>.<fact>`; the payload
// schema is the contract. Payloads carry ids and non-personal facts only: never a token, code, phone
// number or name (checked by test T-EVT-01 against FORBIDDEN_PAYLOAD_WORDS).
import { z } from 'zod';
import { FILE_PURPOSE_NAMES, parseObjectKey, SHA256_HEX } from './files.js';

export const SWITCH_STATES = ['ON', 'PAUSED'] as const;
export type SwitchState = (typeof SWITCH_STATES)[number];

export const EVENTS = {
  // Platform events (platform spec §5.6). Domain events are added by their modules' tasks.
  'platform.config.changed': z
    .object({ key: z.string(), version: z.number().int().nonnegative() })
    .strict(),
  'platform.switch.changed': z
    .object({ key: z.string(), scopeId: z.string().nullable(), state: z.enum(SWITCH_STATES) })
    .strict(),
  /**
   * A module verified an uploaded object (platform spec §8); the worker's `files.replicate` copies it to the
   * replica bucket. The purpose names the bucket pair, so environment-specific bucket names stay out of it.
   */
  'platform.file.verified': z
    .object({
      purpose: z.enum(FILE_PURPOSE_NAMES),
      objectKey: z.string().refine((key) => parseObjectKey(key) !== null, 'not an object key'),
      sha256: z.string().regex(SHA256_HEX),
    })
    .strict(),
} as const satisfies Record<string, z.ZodType>;

export type EventName = keyof typeof EVENTS;
export type EventPayload<N extends EventName> = z.infer<(typeof EVENTS)[N]>;

export function isEventName(value: string): value is EventName {
  return Object.hasOwn(EVENTS, value);
}

/** A payload field is refused if any word of its name (camelCase or snake_case) is one of these. */
export const FORBIDDEN_PAYLOAD_WORDS = [
  'phone',
  'name',
  'token',
  'code',
  'otp',
  'pnr',
  'seat',
  'email',
  'address',
] as const;

// Integration events (architecture §7.5; platform spec §5). Name = `<module>.<aggregate>.<fact>`; the payload
// schema is the contract. Payloads carry ids and non-personal facts only: never a token, code, phone
// number or name (checked by test T-EVT-01 against FORBIDDEN_PAYLOAD_WORDS).
import { z } from 'zod';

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

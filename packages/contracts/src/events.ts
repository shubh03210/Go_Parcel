// Integration events (architecture §7.5; platform spec §5). Name = `<module>.<aggregate>.<fact>`; the payload
// schema is the contract. Payloads carry ids and non-personal facts only: never a token, code, phone
// number or name (checked by test T-EVT-01 against FORBIDDEN_PAYLOAD_WORDS).
import { z } from 'zod';
import {
  KYC_IN_REVIEW_CAUSES,
  KYC_OUTCOME_REASONS,
  KYC_RESUME_ACTIONS,
  KYC_REVERIFY_CAUSES,
  SESSION_SUBJECT_TYPES,
} from './access.js';
import { FILE_PURPOSE_NAMES, parseObjectKey, SHA256_HEX } from './files.js';
import {
  DELIVERY_REPORT_STATUSES,
  MESSAGE_FAILURE_CLASSES,
  MESSAGE_SUBJECT_TYPES,
} from './messaging.js';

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
  /**
   * A message first reached DELIVERED (directly or through READ) or FAILED (platform spec §14.8). Ids and
   * facts only: the subject names the caller's own record; `providerMessageId` lets a caller that sent several
   * attempts for one subject ignore a report for an older one. `failureClass` is null unless FAILED.
   */
  'platform.message.delivery_reported': z
    .object({
      messageId: z.uuid(),
      providerMessageId: z.string().min(1),
      subjectType: z.enum(MESSAGE_SUBJECT_TYPES),
      subjectId: z.uuid(),
      status: z.enum(DELIVERY_REPORT_STATUSES),
      failureClass: z.enum(MESSAGE_FAILURE_CLASSES).nullable(),
    })
    .strict()
    .refine((p) => (p.status === 'FAILED') === (p.failureClass !== null), {
      error: 'failureClass is set exactly when status is FAILED',
    }),

  // access (access spec §13.1)
  /**
   * A rotated refresh token was presented again (access spec §5.2): the whole session family was revoked with
   * `REUSE`. Trust raises the FRAUD-001 `REFRESH_TOKEN_REUSE` flag (P8).
   */
  'access.session.reuse_detected': z
    .object({
      subjectType: z.enum(SESSION_SUBJECT_TYPES),
      subjectId: z.uuid(),
      familyId: z.uuid(),
    })
    .strict(),
  /**
   * KYC → VERIFIED (access spec §8.3, §8.4, §8.5). `reverification` is true after a re-verification (KYC-003). The
   * resume fields come from the session's `resume` (OP-12), so the owning module can resume the action and comms
   * can deep-link the notification; both or neither are present.
   */
  'access.kyc.verified': z
    .object({
      userId: z.uuid(),
      kycRecordId: z.uuid(),
      reverification: z.boolean(),
      resumeAction: z.enum(KYC_RESUME_ACTIONS).optional(),
      resumeEntityId: z.uuid().optional(),
    })
    .strict()
    .refine((p) => (p.resumeAction === undefined) === (p.resumeEntityId === undefined), {
      error: 'resumeAction and resumeEntityId come together',
    }),
  /** KYC → IN_REVIEW (access spec §8.3): inconclusive, name unreadable or a duplicate identity (trust flag, P8). */
  'access.kyc.in_review': z
    .object({
      userId: z.uuid(),
      kycRecordId: z.uuid(),
      cause: z.enum(KYC_IN_REVIEW_CAUSES),
      matchedKycRecordId: z.uuid().optional(),
    })
    .strict()
    .refine((p) => (p.cause === 'DUPLICATE_IDENTITY') === (p.matchedKycRecordId !== undefined), {
      error: 'matchedKycRecordId is set exactly for DUPLICATE_IDENTITY',
    }),
  /** KYC → REJECTED (access spec §8.3): the reason category and the self-service retries left (KYC-001). */
  'access.kyc.rejected': z
    .object({
      userId: z.uuid(),
      kycRecordId: z.uuid(),
      outcomeReason: z.enum(KYC_OUTCOME_REASONS),
      retriesLeft: z.int().nonnegative(),
    })
    .strict(),
  /** VERIFIED → REVERIFY_REQUIRED (access spec §8.5; KYC-003). */
  'access.kyc.reverify_required': z
    .object({
      userId: z.uuid(),
      kycRecordId: z.uuid(),
      cause: z.enum(KYC_REVERIFY_CAUSES),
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

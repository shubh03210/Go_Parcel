// HTTP response schemas shared by the API's OpenAPI document and the generated client (P1-23;
// architecture §9, TRD §3.2). Every endpoint's request and response body is a Zod schema here; nestjs-zod
// turns them into OpenAPI, and packages/api-client generates its types from that document.
import { z } from 'zod';
import { LANGUAGES, LEGAL_DOCUMENT_KINDS, LEGAL_VERSION, USER_STATUSES } from './access.js';
import {
  APPROVAL_STATUSES,
  STAFF_COMMANDS,
  STAFF_REASON_CODE,
  STAFF_ROLES,
} from './permissions.js';
import { APP_STAGES } from './env.js';
import { ERROR_CODES, type ErrorCode } from './errors.js';
import { InvalidPhoneError, normalizePhoneE164 } from './phone.js';

const errorCodes = Object.keys(ERROR_CODES) as [ErrorCode, ...ErrorCode[]];

/** Body of every error response (problem+json, RFC 9457); mirrors `ProblemDetails`. */
export const problemDetailsSchema = z
  .object({
    type: z.string().meta({ example: 'urn:goparcel:problem:NOT_FOUND' }),
    title: z.string(),
    status: z.int().min(100).max(599),
    code: z.enum(errorCodes),
    requestId: z.string().nullable(),
    errors: z.array(z.object({ path: z.string(), code: z.string() })).optional(),
  })
  .catchall(z.unknown())
  .meta({ id: 'Problem', description: 'Error response (application/problem+json).' });

/** `GET /api/v1/meta` (platform spec §7.6, §14.9). */
export const metaResponseSchema = z
  .object({
    stage: z.enum(APP_STAGES),
    messagingIncident: z.boolean().meta({
      description:
        'A messaging incident is open (WhatsApp channel failing, PD-29): the login page shows a status message.',
    }),
  })
  .meta({
    id: 'Meta',
    description:
      'Deployment stage, for the SIMULATION banner, and whether a messaging incident is open.',
  });

export type MetaResponse = z.infer<typeof metaResponseSchema>;

/** India only (access spec §4.1 step 1): a number `normalizePhoneE164` turns into +91 and ten digits. */
export function isIndianPhone(value: string): boolean {
  try {
    return normalizePhoneE164(value).startsWith('+91');
  } catch (error) {
    if (error instanceof InvalidPhoneError) return false;
    throw error;
  }
}

/** `POST /api/v1/auth/otp` (access spec §4.1, §11.1; AUTH-001). */
export const otpRequestSchema = z
  .object({
    phone: z.string().max(32).refine(isIndianPhone, { error: 'not an Indian mobile number' }),
    purpose: z.literal('LOGIN'),
    language: z.enum(LANGUAGES).meta({
      description: 'Language of the WhatsApp message when the number has no account yet.',
    }),
  })
  .strict()
  .meta({ id: 'OtpRequest', description: 'Ask for a sign-in code by WhatsApp.' });

export type OtpRequest = z.infer<typeof otpRequestSchema>;

/** The same body for every number (AUTH-001): a challenge to verify against, and when a resend is allowed. */
export const otpChallengeSchema = z
  .object({
    challengeId: z.uuid(),
    expiresAt: z.iso.datetime(),
    resendAfterSeconds: z.int().nonnegative(),
  })
  .meta({
    id: 'OtpChallenge',
    description: 'A code was sent (or the request looks the same as if it was).',
  });

export type OtpChallenge = z.infer<typeof otpChallengeSchema>;

const legalVersion = z.string().regex(LEGAL_VERSION, { error: 'must be a YYYY-MM-DD version' });

/** `POST /api/v1/auth/otp/verify` (access spec §4.2, §4.3, §11.1; AUTH-002). */
export const otpVerifyRequestSchema = z
  .object({
    challengeId: z.uuid(),
    code: z.string().regex(/^\d{6}$/, { error: 'must be 6 digits' }),
    phone: z.string().max(32).refine(isIndianPhone, { error: 'not an Indian mobile number' }).meta({
      description:
        'The number the code was sent to (as in the OTP request). It must match the challenge; a new account stores it encrypted.',
    }),
    consent: z.object({ terms: legalVersion, privacy: legalVersion }).strict().optional().meta({
      description:
        'Versions of the Terms and the Privacy Notice shown on the login page; recorded when the number has no account yet (required then).',
    }),
  })
  .strict()
  .meta({ id: 'OtpVerifyRequest', description: 'Verify a sign-in code.' });

export type OtpVerifyRequest = z.infer<typeof otpVerifyRequestSchema>;

/** A new access token (body) with its expiry; the refresh token travels only in the `gp_rt` cookie. */
export const accessTokenSchema = z
  .object({
    accessToken: z.string().meta({
      description: 'EdDSA JWT for the Authorization header; keep it in memory only.',
    }),
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'AccessToken', description: 'A new access token; the refresh cookie is rotated.' });

export type AccessToken = z.infer<typeof accessTokenSchema>;

/**
 * A verify that signed the user in (access spec §4.3). `SELFIE_REQUIRED` and `SUPPORT_NEEDED` (recycled numbers,
 * recovery, phone change) are added with Plan P2-08.
 */
export const sessionResponseSchema = accessTokenSchema
  .extend({
    result: z.literal('SESSION'),
    isNew: z.boolean().meta({ description: 'The account was created by this sign-in.' }),
    needsProfile: z.boolean().meta({ description: 'No first name yet: go to profile set-up.' }),
    reconsent: z.array(z.enum(LEGAL_DOCUMENT_KINDS)).meta({
      description: 'Legal texts the user must accept again before continuing (PRIV-001).',
    }),
    status: z.enum(USER_STATUSES),
  })
  .meta({ id: 'Session', description: 'Signed in; the refresh cookie is set.' });

export type SessionResponse = z.infer<typeof sessionResponseSchema>;

// ---------------------------------------------------------------------------------------------------------
// Staff surface (`admin.<domain>/api/v1/admin`; access spec §6, §11.2; ADMIN-001)
// ---------------------------------------------------------------------------------------------------------

const indianPhone = z
  .string()
  .max(32)
  .refine(isIndianPhone, { error: 'not an Indian mobile number' });
const sixDigits = z.string().regex(/^\d{6}$/, { error: 'must be 6 digits' });
const reasonCode = z
  .string()
  .regex(STAFF_REASON_CODE, { error: 'must be an UPPER_SNAKE_CASE reason code' })
  .meta({
    description: 'Reason code of the command (PRD §3.5 rule 3); a code, never free text.',
    example: 'NEW_HIRE',
  });

/** `POST /api/v1/admin/auth/otp` (access spec §6.1 step 1, §11.2). */
export const staffOtpRequestSchema = z
  .object({ phone: indianPhone })
  .strict()
  .meta({ id: 'StaffOtpRequest', description: 'Ask for a staff sign-in code by WhatsApp.' });

export type StaffOtpRequest = z.infer<typeof staffOtpRequestSchema>;

/** The same body for every number, staff or not (access spec §4.1). */
export const staffOtpChallengeSchema = z
  .object({ challengeId: z.uuid(), expiresAt: z.iso.datetime() })
  .meta({
    id: 'StaffOtpChallenge',
    description: 'A code was sent (or the request looks the same as if it was).',
  });

export type StaffOtpChallenge = z.infer<typeof staffOtpChallengeSchema>;

/** `POST /api/v1/admin/auth/verify` (access spec §6.1 step 2). */
export const staffVerifyRequestSchema = z
  .object({
    challengeId: z.uuid(),
    code: sixDigits,
    totp: sixDigits.optional().meta({
      description:
        'The authenticator code. Required once TOTP is enrolled; omitted at the first sign-in.',
    }),
  })
  .strict()
  .meta({
    id: 'StaffVerifyRequest',
    description: 'Verify a staff sign-in code and authenticator code.',
  });

export type StaffVerifyRequest = z.infer<typeof staffVerifyRequestSchema>;

/** A staff sign-in: the access token (the `gp_srt` refresh cookie is set). */
export const staffSessionSchema = accessTokenSchema
  .extend({ result: z.literal('SESSION') })
  .meta({ id: 'StaffSession', description: 'Signed in; the staff refresh cookie is set.' });

export type StaffSessionResponse = z.infer<typeof staffSessionSchema>;

/** First sign-in without an enrolled authenticator (access spec §6.1 step 3). */
export const staffTotpEnrolmentRequiredSchema = z
  .object({
    result: z.literal('TOTP_ENROLMENT_REQUIRED'),
    stepToken: z.string().meta({
      description: 'Short-lived token for POST /api/v1/admin/auth/totp-enrolment.',
    }),
    otpauthUri: z.string().meta({
      description: 'otpauth:// URI of the new authenticator secret (shown once, as a QR code).',
    }),
  })
  .meta({
    id: 'StaffTotpEnrolmentRequired',
    description: 'Add the authenticator, then confirm its first code to sign in.',
  });

export type StaffTotpEnrolmentRequired = z.infer<typeof staffTotpEnrolmentRequiredSchema>;

export const staffVerifyResponseSchema = z
  .discriminatedUnion('result', [staffSessionSchema, staffTotpEnrolmentRequiredSchema])
  .meta({ id: 'StaffVerifyResponse', description: 'A staff session, or the TOTP enrolment step.' });

export type StaffVerifyResponse = z.infer<typeof staffVerifyResponseSchema>;

/** `POST /api/v1/admin/auth/totp-enrolment` (access spec §6.1 step 3). */
export const staffTotpEnrolmentRequestSchema = z
  .object({ stepToken: z.string().min(1).max(2048), totp: sixDigits })
  .strict()
  .meta({
    id: 'StaffTotpEnrolmentRequest',
    description: 'Confirm the first authenticator code; signs in.',
  });

export type StaffTotpEnrolmentRequest = z.infer<typeof staffTotpEnrolmentRequestSchema>;

/** `GET /api/v1/admin/me` (access spec §11.2). */
export const staffMeSchema = z
  .object({ id: z.uuid(), name: z.string(), roles: z.array(z.enum(STAFF_ROLES)) })
  .meta({ id: 'StaffMe', description: 'The signed-in staff member and their active roles.' });

export type StaffMe = z.infer<typeof staffMeSchema>;

/** `POST /api/v1/admin/staff` (access spec §6.4 `STAFF_CREATE`, OP-13). */
export const staffCreateRequestSchema = z
  .object({ name: z.string().trim().min(2).max(80), phone: indianPhone, reason: reasonCode })
  .strict()
  .meta({ id: 'StaffCreateRequest', description: 'Create a staff account with no roles.' });

export type StaffCreateRequest = z.infer<typeof staffCreateRequestSchema>;

export const staffCreatedSchema = z
  .object({ staffUserId: z.uuid() })
  .meta({ id: 'StaffCreated', description: 'The new staff account (no roles yet).' });

export type StaffCreated = z.infer<typeof staffCreatedSchema>;

/** `POST /api/v1/admin/staff/{id}/role-grants` (access spec §6.4 `STAFF_ROLE_GRANT`). */
export const staffRoleGrantRequestSchema = z
  .object({ role: z.enum(STAFF_ROLES), reason: reasonCode })
  .strict()
  .meta({ id: 'StaffRoleGrantRequest', description: 'Propose a role grant (two-person).' });

export type StaffRoleGrantRequest = z.infer<typeof staffRoleGrantRequestSchema>;

/** `POST /api/v1/admin/staff/{id}/role-grants/{role}/revoke` (access spec §6.4 `STAFF_ROLE_REVOKE`). */
export const staffRoleRevokeRequestSchema = z
  .object({ reason: reasonCode })
  .strict()
  .meta({ id: 'StaffRoleRevokeRequest', description: 'Propose a role removal (two-person).' });

export type StaffRoleRevokeRequest = z.infer<typeof staffRoleRevokeRequestSchema>;

const approvalActions = Object.keys(STAFF_COMMANDS).filter(
  (name) => STAFF_COMMANDS[name as keyof typeof STAFF_COMMANDS].mode === 'TWO_PERSON',
) as [string, ...string[]];

/**
 * `202 APPROVAL_REQUIRED` (architecture §9.1; platform spec §7.2): problem+json whose `approvalId` names the stored
 * approval a second staff member must approve.
 */
export const approvalRequiredSchema = problemDetailsSchema
  .extend({ code: z.literal('APPROVAL_REQUIRED'), approvalId: z.uuid() })
  .meta({
    id: 'ApprovalRequired',
    description: 'Stored as a pending approval; a second staff member must approve it.',
  });

export type ApprovalRequired = z.infer<typeof approvalRequiredSchema>;

/** One pending approval (backoffice, access spec OP-15). Ids and codes only (schema §8.4). */
export const pendingApprovalSchema = z
  .object({
    id: z.uuid(),
    command: z.enum(approvalActions),
    targetType: z.string(),
    targetId: z.uuid().nullable(),
    data: z.unknown().meta({ description: 'Command input: ids and codes only.' }),
    reason: z.string(),
    proposedBy: z.uuid(),
    status: z.enum(APPROVAL_STATUSES),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'PendingApproval', description: 'A two-person command waiting for its approver.' });

export type PendingApproval = z.infer<typeof pendingApprovalSchema>;

/** `GET /api/v1/admin/approvals`: pending approvals the caller's roles may decide, oldest first. */
export const pendingApprovalListSchema = z
  .object({ items: z.array(pendingApprovalSchema) })
  .meta({ id: 'PendingApprovalList', description: 'Pending approvals, oldest first.' });

export type PendingApprovalList = z.infer<typeof pendingApprovalListSchema>;

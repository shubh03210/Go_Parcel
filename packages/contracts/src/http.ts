// HTTP response schemas shared by the API's OpenAPI document and the generated client (P1-23;
// architecture §9, TRD §3.2). Every endpoint's request and response body is a Zod schema here; nestjs-zod
// turns them into OpenAPI, and packages/api-client generates its types from that document.
import { z } from 'zod';
import {
  KYC_METHODS,
  KYC_OUTCOME_REASONS,
  KYC_RESUME_ACTIONS,
  KYC_STATUSES,
  KYC_STUB_OUTCOMES,
  LANGUAGES,
  LEGAL_DOCUMENT_KINDS,
  LEGAL_VERSION,
  RESTRICTION_REASONS,
  SELFIE_STUB_OUTCOMES,
  USER_STATUSES,
} from './access.js';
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

/** A verify or a selfie step that signed the user in (access spec §4.3, §9.1). */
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

const stepToken = z.string().min(1).max(2048);

/** The selfie step comes next (access spec §4.3 recycled number with KYC, §9.1; recovery and phone change, §9.3). */
export const selfieRequiredSchema = z
  .object({
    result: z.literal('SELFIE_REQUIRED'),
    stepToken: z.string().meta({
      description: 'Short-lived token (10 min) for POST /api/v1/auth/recovery/selfie.',
    }),
  })
  .meta({ id: 'SelfieRequired', description: 'Confirm it is you with a selfie.' });

export type SelfieRequired = z.infer<typeof selfieRequiredSchema>;

/** Recovery or phone change that support must handle (access spec §9.3, OP-10): no KYC face reference on file. */
export const supportNeededSchema = z
  .object({ result: z.literal('SUPPORT_NEEDED') })
  .meta({ id: 'SupportNeeded', description: "We'll help you through support." });

export type SupportNeeded = z.infer<typeof supportNeededSchema>;

/** `POST /api/v1/auth/otp/verify` (access spec §4.3, §9, §11.1). */
export const otpVerifyResponseSchema = z
  .discriminatedUnion('result', [sessionResponseSchema, selfieRequiredSchema, supportNeededSchema])
  .meta({
    id: 'OtpVerifyResponse',
    description: 'Signed in, or the selfie step, or support (recovery and phone change).',
  });

export type OtpVerifyResponse = z.infer<typeof otpVerifyResponseSchema>;

// ---------------------------------------------------------------------------------------------------------
// Recovery and phone change (access spec §9, §11.1; AUTH-004, PD-13, PD-45)
// ---------------------------------------------------------------------------------------------------------

const userPhone = z
  .string()
  .max(32)
  .refine(isIndianPhone, { error: 'not an Indian mobile number' });

/**
 * `POST /api/v1/auth/phone-change` (access spec §9.3, §11.1, OP-10): with a user access token, a phone change of the
 * signed-in account (`oldPhone` not sent); without one, recovery of the account on `oldPhone` (required). The code
 * goes to `newPhone`.
 */
export const phoneChangeRequestSchema = z
  .object({
    newPhone: userPhone.meta({ description: 'The new number; the code is sent to it.' }),
    oldPhone: userPhone.optional().meta({
      description: 'Logged-out recovery only: the number of the account to recover.',
    }),
    language: z.enum(LANGUAGES).meta({
      description: 'Language of the WhatsApp message (a signed-in account uses its own language).',
    }),
  })
  .strict()
  .meta({ id: 'PhoneChangeRequest', description: 'Send a code to a new number by WhatsApp.' });

export type PhoneChangeRequest = z.infer<typeof phoneChangeRequestSchema>;

/** `POST /api/v1/auth/recovery/selfie` (access spec §9.1, §9.3, §11.1). */
export const recoverySelfieRequestSchema = z
  .object({
    action: z.enum(['START', 'SUBMIT']),
    stepToken,
    providerSessionRef: z.string().min(1).max(200).optional().meta({
      description:
        'SUBMIT only (required): the provider session of the selfie, as the provider returned it.',
    }),
    phone: userPhone.optional().meta({
      description:
        'SUBMIT of a recovery or phone change only (required then): the new number, as in the OTP request. It must be the number the code was sent to; it is stored encrypted.',
    }),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.action === 'SUBMIT' && body.providerSessionRef === undefined) {
      ctx.addIssue({ code: 'custom', path: ['providerSessionRef'], message: 'required' });
    }
    if (body.action === 'START') {
      for (const key of ['providerSessionRef', 'phone'] as const) {
        if (body[key] !== undefined) {
          ctx.addIssue({ code: 'custom', path: [key], message: 'only with SUBMIT' });
        }
      }
    }
  })
  .meta({ id: 'RecoverySelfieRequest', description: 'Start the selfie, or submit its result.' });

export type RecoverySelfieRequest = z.infer<typeof recoverySelfieRequestSchema>;

/** `START`: where the in-page selfie continues (the provider's, or the Stage A stub panel `/kyc/selfie`). */
export const selfieStartedSchema = z
  .object({ provider: z.object({ url: z.string() }) })
  .meta({ id: 'SelfieStarted', description: 'The selfie session was started.' });

export type SelfieStarted = z.infer<typeof selfieStartedSchema>;

/** `SUBMIT` of a recovery or phone change that matched (access spec §9.3): every session ended; sign in again. */
export const phoneChangedSchema = z.object({ result: z.literal('PHONE_CHANGED') }).meta({
  id: 'PhoneChanged',
  description: 'The number was changed; sign in with the new number.',
});

export type PhoneChanged = z.infer<typeof phoneChangedSchema>;

export const recoverySelfieResponseSchema = z
  .union([selfieStartedSchema, sessionResponseSchema, phoneChangedSchema])
  .meta({
    id: 'RecoverySelfieResponse',
    description:
      'START: the selfie session. SUBMIT: signed in (recycled number) or the number changed (recovery, phone change).',
  });

export type RecoverySelfieResponse = z.infer<typeof recoverySelfieResponseSchema>;

/** `POST /api/v1/auth/recovery/selfie/stub-result` (Stage A only; access spec §8.1, §9). */
export const selfieStubResultRequestSchema = z
  .object({
    stepToken,
    attemptId: z.uuid().meta({ description: 'The attempt id from the stub panel URL.' }),
    outcome: z.enum(SELFIE_STUB_OUTCOMES),
  })
  .strict()
  .meta({
    id: 'SelfieStubResultRequest',
    description: 'The selfie outcome a tester picked on the Stage A stub panel.',
  });

export type SelfieStubResultRequest = z.infer<typeof selfieStubResultRequestSchema>;

export const selfieStubResultSchema = z.object({ providerSessionRef: z.string() }).meta({
  id: 'SelfieStubResult',
  description: 'The provider session to SUBMIT with POST /api/v1/auth/recovery/selfie.',
});

export type SelfieStubResult = z.infer<typeof selfieStubResultSchema>;

// ---------------------------------------------------------------------------------------------------------
// Profile, preferences, consents (access spec §7, §11.1; USER-001, USER-002, PRIV-001)
// ---------------------------------------------------------------------------------------------------------

/** Characters a stored name may not contain: control and format characters (line breaks, bidi overrides). */
const NO_CONTROL_CHARACTERS = /^[^\p{Cc}\p{Cf}]*$/u;

/** Length in characters (code points), as Postgres `char_length` counts them. */
const charLength = (value: string): number => Array.from(value).length;

/** `usr_profile.display_first_name`: 2–40 characters (USER-001; CHECK in access spec §2.1). */
export const DISPLAY_FIRST_NAME_LENGTH = { min: 2, max: 40 } as const;

/** Emergency contact name length (USER-001; access spec §7.1). */
export const EMERGENCY_CONTACT_NAME_LENGTH = { min: 2, max: 80 } as const;

/**
 * A trimmed name of `min`–`max` characters. `max` limits UTF-16 units, so the character count is at most `max`
 * too; `min` counts characters (code points), so one emoji is one character, as in the database CHECK.
 */
const personName = (length: { readonly min: number; readonly max: number }) =>
  z
    .string()
    .trim()
    .max(length.max)
    .regex(NO_CONTROL_CHARACTERS, { error: 'must not contain control characters' })
    .refine((value) => charLength(value) >= length.min, {
      error: `must be at least ${String(length.min)} characters`,
    });

/** `GET` and `PATCH /api/v1/me/preferences` (access spec §7.2, §11.1; USER-002). */
export const preferencesSchema = z
  .object({
    language: z.enum(LANGUAGES),
    whatsappOptIn: z.boolean().meta({
      description:
        'WhatsApp notifications. Off → on-screen notifications only; requested sign-in codes still come by WhatsApp (PD-59).',
    }),
    marketingOptIn: z.boolean().meta({ description: 'Marketing messages; off by default.' }),
  })
  .meta({ id: 'Preferences', description: 'Language and notification choices.' });

export type Preferences = z.infer<typeof preferencesSchema>;

/** `PATCH /api/v1/me/preferences`: only the fields sent change. */
export const preferencesUpdateRequestSchema = z
  .object({
    language: z.enum(LANGUAGES).optional(),
    whatsappOptIn: z.boolean().optional().meta({
      description:
        'A change records the time and the WhatsApp opt-in text version, and a WHATSAPP consent (accepted or not).',
    }),
    marketingOptIn: z.boolean().optional().meta({
      description: 'A change records a MARKETING consent (accepted or not).',
    }),
  })
  .strict()
  .meta({
    id: 'PreferencesUpdateRequest',
    description: 'Change language or notification choices.',
  });

export type PreferencesUpdateRequest = z.infer<typeof preferencesUpdateRequestSchema>;

/** A legal text accepted again from the re-consent screen (access spec §7.3; PRIV-001). */
export const consentAcceptanceSchema = z
  .object({
    kind: z.enum(LEGAL_DOCUMENT_KINDS),
    version: legalVersion.meta({
      description:
        'The version shown (`LEGAL_DOCUMENTS[kind].current`); at least `minimumAccepted` and at most `current`.',
    }),
  })
  .strict()
  .meta({ id: 'ConsentAcceptance', description: 'A legal text and the version accepted.' });

export type ConsentAcceptance = z.infer<typeof consentAcceptanceSchema>;

/** `PATCH /api/v1/me` (access spec §7.1, §7.3, §11.1; USER-001, PRIV-001): only the fields sent change. */
export const meUpdateRequestSchema = z
  .object({
    displayFirstName: personName(DISPLAY_FIRST_NAME_LENGTH).optional().meta({
      description:
        'First name shown to others (2–40 characters). Read-only once KYC has verified the user: the name then comes from the legal name.',
    }),
    email: z.email().max(254).nullable().optional().meta({
      description:
        'For receipts; stored unverified (no email channel yet, access spec OP-19). `null` removes it.',
    }),
    emergencyContact: z
      .object({
        name: personName(EMERGENCY_CONTACT_NAME_LENGTH),
        phone: z.string().max(32).refine(isIndianPhone, { error: 'not an Indian mobile number' }),
      })
      .strict()
      .nullable()
      .optional()
      .meta({ description: 'Name and Indian mobile number. `null` removes it.' }),
    consents: z.array(consentAcceptanceSchema).max(LEGAL_DOCUMENT_KINDS.length).optional().meta({
      description:
        'Legal texts accepted on the re-consent screen; each kind at most once. The only field a SUSPENDED account may send.',
    }),
  })
  .strict()
  .meta({
    id: 'MeUpdateRequest',
    description: 'Change the profile, or accept changed legal texts.',
  });

export type MeUpdateRequest = z.infer<typeof meUpdateRequestSchema>;

/** `GET /api/v1/me` (access spec §7.4); also the body of `PATCH /api/v1/me`. Own data only, never staff data. */
export const meSchema = z
  .object({
    id: z.uuid(),
    status: z.enum(USER_STATUSES),
    statusReason: z.string().nullable().meta({
      description:
        'While RESTRICTED: the oldest open restriction reason; while SUSPENDED: the suspension reason code.',
    }),
    restrictionReasons: z.array(z.enum(RESTRICTION_REASONS)).meta({
      description:
        'Every open restriction reason, in banner order: DUES, RELIABILITY, then the others by opening time (App Flow §2.2).',
    }),
    phoneLast4: z.string().nullable(),
    profile: z.object({
      displayFirstName: z.string().nullable(),
      lastNameInitial: z.string().nullable(),
      nameFromKyc: z.boolean().meta({
        description: 'The name comes from the verified legal name and cannot be edited.',
      }),
      email: z.string().nullable(),
      emailVerified: z.boolean(),
      emergencyContact: z.object({ name: z.string(), phone: z.string() }).nullable(),
      needsProfile: z.boolean().meta({ description: 'No first name yet: go to profile set-up.' }),
    }),
    preferences: preferencesSchema,
    kyc: z.object({ status: z.enum(KYC_STATUSES), retriesLeft: z.int().nonnegative() }),
    reconsent: z.array(z.enum(LEGAL_DOCUMENT_KINDS)).meta({
      description: 'Legal texts the user must accept again (PRIV-001); accept with PATCH /me.',
    }),
    hasEmergencyContact: z.boolean(),
    deletionDueAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'Me', description: 'The signed-in user: account, profile, preferences and KYC.' });

export type Me = z.infer<typeof meSchema>;

// ---------------------------------------------------------------------------------------------------------
// KYC (access spec §8, §11.1; KYC-001, KYC-003, PRIV-001)
// ---------------------------------------------------------------------------------------------------------

/** `POST /api/v1/kyc/sessions` (access spec §8.2). */
export const kycSessionRequestSchema = z
  .object({
    method: z.enum(KYC_METHODS),
    kycPurposeVersion: legalVersion.meta({
      description:
        'Version of the KYC purpose notice shown (`LEGAL_DOCUMENTS.KYC_PURPOSE.current`); recorded as the KYC_PURPOSE consent (PRIV-001).',
    }),
    resume: z
      .object({ action: z.enum(KYC_RESUME_ACTIONS), entityId: z.uuid() })
      .strict()
      .optional()
      .meta({
        description:
          'The action that sent the user to KYC (App Flow §3.3); it resumes on VERIFIED (`access.kyc.verified`).',
      }),
  })
  .strict()
  .meta({ id: 'KycSessionRequest', description: 'Start identity verification.' });

export type KycSessionRequest = z.infer<typeof kycSessionRequestSchema>;

/** `201` of `POST /api/v1/kyc/sessions`: the attempt and where the provider flow continues. */
export const kycSessionSchema = z
  .object({
    attemptId: z.uuid(),
    provider: z.object({
      url: z.string().meta({
        description:
          'Where the verification continues: the provider page, or the web stub panel (`/kyc/verify`) in Stage A.',
      }),
    }),
  })
  .meta({ id: 'KycSession', description: 'A KYC attempt was started.' });

export type KycSession = z.infer<typeof kycSessionSchema>;

/** `GET /api/v1/kyc/status` (access spec §11.1; KYC-001). */
export const kycStatusSchema = z
  .object({
    status: z.enum(KYC_STATUSES),
    retriesLeft: z.int().nonnegative().meta({
      description: 'Self-service attempts left after a rejection (`CFG-KYC-MAX-RETRIES`).',
    }),
    outcomeReason: z.enum(KYC_OUTCOME_REASONS).nullable().meta({
      description: 'The reason category of the last rejection; null otherwise.',
    }),
    verifiedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'KycStatus', description: 'Identity verification of the signed-in user.' });

export type KycStatusResponse = z.infer<typeof kycStatusSchema>;

/** `POST /api/v1/kyc/sessions/{id}/stub-result` (Stage A only; access spec §8.1, OP-16). */
export const kycStubResultRequestSchema = z
  .object({ outcome: z.enum(KYC_STUB_OUTCOMES) })
  .strict()
  .meta({
    id: 'KycStubResultRequest',
    description: 'The outcome a tester picked on the Stage A stub panel.',
  });

export type KycStubResultRequest = z.infer<typeof kycStubResultRequestSchema>;

export const kycStubResultSchema = z
  .object({ status: z.enum(KYC_STATUSES) })
  .meta({ id: 'KycStubResult', description: 'The KYC status after the stub result.' });

export type KycStubResult = z.infer<typeof kycStubResultSchema>;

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

/** `GET /api/v1/trains/{number}/schedule` query (network spec §4.1, §10.1, OP-4): the travel date (IST). */
export const trainScheduleQuerySchema = z
  .object({
    date: z.iso.date().meta({ description: 'Travel date, YYYY-MM-DD (India time).' }),
  })
  .strict()
  .meta({ id: 'TrainScheduleQuery' });

export type TrainScheduleQuery = z.infer<typeof trainScheduleQuerySchema>;

/** One stopping station of the schedule that is on the station master list (network spec §4.1). */
export const trainScheduleStopSchema = z
  .object({
    placeId: z.uuid(),
    stationCode: z.string(),
    schedArrival: z.iso.datetime().nullable().meta({ description: 'Null at the train origin.' }),
    schedDeparture: z.iso
      .datetime()
      .nullable()
      .meta({ description: 'Null at the train destination.' }),
    haltMinutes: z.int().nonnegative(),
    cumDistanceM: z.int().nonnegative().meta({
      description: "Route distance from the train's origin station, in metres (from the schedule).",
    }),
  })
  .meta({ id: 'TrainScheduleStop' });

/**
 * `GET /api/v1/trains/{number}/schedule` (network spec §4.1, §10.1, OP-4, OP-16; INT-06): the scheduled stops mapped
 * to master-list stations, or `available: false` when the train-data provider cannot be reached (the traveler then
 * picks stations by hand, OP-20).
 */
export const trainScheduleSchema = z
  .object({
    available: z.boolean().meta({
      description: 'False when the train-data provider cannot be reached; `stops` is then absent.',
    }),
    stops: z.array(trainScheduleStopSchema).optional(),
    droppedStations: z.int().nonnegative().optional().meta({
      description:
        'Scheduled stops left out because the station is not on the master list (OP-16).',
    }),
  })
  .meta({ id: 'TrainSchedule', description: 'A train schedule for prefilling trip stops.' });

export type TrainScheduleResponse = z.infer<typeof trainScheduleSchema>;

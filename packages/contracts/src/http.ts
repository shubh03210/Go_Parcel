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
import {
  CASH_STAGES,
  DELIVERY_STATUSES,
  EXCEPTION_REPORT_CAUSES,
  APPROACH_KINDS,
  EVIDENCE_CONTENT_TYPES,
  EVIDENCE_STAGES,
  EVIDENCE_STATUSES,
  HANDOVER_CLAIM_PARTIES,
  HANDOVER_STAGES,
  RECIPIENT_REPORT_DESCRIPTION_LENGTH,
  RECIPIENT_REPORT_TYPES,
  RECIPIENT_VIEW_STATES,
  UPLOADABLE_EVIDENCE_STAGES,
} from './custody.js';
import { SIZE_CLASSES, TRAVEL_MODES } from './config.js';
import { APP_STAGES } from './env.js';
import { ERROR_CODES, type ErrorCode } from './errors.js';
import { FILE_PURPOSES, SHA256_HEX } from './files.js';
import {
  BANK_ACCOUNT_NUMBER_PATTERN,
  BENEFICIARY_KINDS,
  DUES_ROLES,
  DUES_SOURCES,
  IFSC_PATTERN,
  PAYMENT_ATTEMPT_STATUSES,
  REFUND_KINDS,
  REFUND_STATUSES,
  UPI_ID_PATTERN,
} from './money.js';
import {
  CANCEL_NOTE_MAX,
  COACH_PATTERN,
  DELAY_MAX_MINUTES,
  PLACE_TYPES,
  PNR_PATTERN,
  REGISTRATION_PATTERN,
  SEAT_MAX,
  SEAT_POSITION_MAX,
  STOP_DISTANCE_SOURCES,
  TICKET_REJECT_REASONS,
  TICKET_VERIFICATION_STATUSES,
  TRAIN_NUMBER_PATTERN,
  TRIP_CANCEL_REASONS,
  TRIP_DELAY_REASONS,
  TRIP_SLOTS_MAX,
  TRIP_STATUSES,
  TRIP_STOPS_MAX,
  VEHICLE_DOCUMENT_KINDS,
  VEHICLE_DOCUMENT_STATUSES,
  VEHICLE_DOCUMENT_TEXT_MAX,
  VEHICLE_STATUSES,
  VEHICLE_TEXT_MAX,
} from './network.js';
import {
  DECLARED_VALUE_PAISE,
  DESCRIPTION_LENGTH,
  ESTIMATE_UNAVAILABLE_REASONS,
  PAYMENT_METHODS,
  RECIPIENT_NAME_LENGTH,
  SHIPMENT_STATUSES,
} from './shipments.js';
import { InvalidPhoneError, normalizePhoneE164 } from './phone.js';
import {
  BOOKING_ACTIONS,
  BOOKING_CANCEL_REASONS,
  BOOKING_INITIATORS,
  BOOKING_OPS_ATTENTION,
  BOOKING_STATE_CAUSES,
  BOOKING_STATUSES,
  BOOKING_VIEWER_ROLES,
  DECLARED_VALUE_BAND_CODES,
  MATCH_SORTS,
  PENDING_REPORT_STAGES,
  PENDING_REPORT_STATUSES,
  PENDING_REPORT_TYPES,
  RESULT_KEY_PATTERN,
} from './marketplace.js';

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

/**
 * `POST /api/v1/kyc/rematch/{id}/stub-result` (Stage A only; access spec §8.1, OP-16; P5-10): the outcome a tester
 * picked on the in-page selfie stub panel of a signed-in re-match (the payout-account flow, money spec §12.1).
 */
export const rematchStubResultRequestSchema = z
  .object({ outcome: z.enum(SELFIE_STUB_OUTCOMES) })
  .strict()
  .meta({
    id: 'RematchStubResultRequest',
    description: 'The selfie outcome a tester picked on the Stage A in-page stub panel.',
  });

export type RematchStubResultRequest = z.infer<typeof rematchStubResultRequestSchema>;

export const rematchStubResultSchema = z.object({ providerSessionRef: z.string() }).meta({
  id: 'RematchStubResult',
  description:
    'The provider session to send as `rematchProviderRef` with POST /api/v1/me/beneficiaries/{id}/verify.',
});

export type RematchStubResult = z.infer<typeof rematchStubResultSchema>;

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

// ---------------------------------------------------------------------------------------------------------
// Master data: cities and places (network spec §2.6, §10.1, OP-4; ROUTE-001, ROUTE-002; P3-09)
// ---------------------------------------------------------------------------------------------------------

/** `GET /api/v1/cities` query: `pilotOnly=true` lists only the pilot cities. */
export const cityListQuerySchema = z
  .object({
    pilotOnly: z
      .enum(['true', 'false'])
      .optional()
      .meta({ description: 'true: pilot cities only.' }),
  })
  .strict()
  .meta({ id: 'CityListQuery' });

export type CityListQuery = z.infer<typeof cityListQuerySchema>;

/** `GET /api/v1/cities` (network spec §10.1, OP-4): active cities of the master list, by name. */
export const cityListSchema = z
  .object({
    items: z.array(
      z
        .object({
          id: z.uuid(),
          name: z.string(),
          nameHi: z.string().nullable(),
          state: z.string(),
        })
        .meta({ id: 'City' }),
    ),
  })
  .meta({ id: 'CityList', description: 'Active cities of the master list, by name.' });

export type CityListResponse = z.infer<typeof cityListSchema>;

/** `GET /api/v1/places` query (network spec §10.1): filter by city and place type. */
export const placeListQuerySchema = z
  .object({
    cityId: z.uuid().optional(),
    type: z.enum(PLACE_TYPES).optional(),
  })
  .strict()
  .meta({ id: 'PlaceListQuery' });

export type PlaceListQuery = z.infer<typeof placeListQuerySchema>;

/**
 * `GET /api/v1/places` (network spec §10.1, OP-4; ROUTE-002): active stations, bus stands and meeting points; a
 * meeting point only when it is public.
 */
export const placeListSchema = z
  .object({
    items: z.array(
      z
        .object({
          id: z.uuid(),
          type: z.enum(PLACE_TYPES),
          name: z.string(),
          nameHi: z.string().nullable(),
          code: z.string().nullable().meta({ description: 'Station code (stations only).' }),
          cityId: z.uuid(),
          location: z.object({ lat: z.number(), lon: z.number() }),
        })
        .meta({ id: 'Place' }),
    ),
  })
  .meta({ id: 'PlaceList', description: 'Active public places of the master list.' });

export type PlaceListResponse = z.infer<typeof placeListSchema>;

// ---------------------------------------------------------------------------------------------------------
// Trips (network spec §4, §10.1; P3-04)
// ---------------------------------------------------------------------------------------------------------

const instant = z.iso.datetime({ offset: true });

/** `POST /api/v1/trips` (network spec §4.1): step 1 of the wizard creates a DRAFT. */
export const tripCreateRequestSchema = z
  .object({
    mode: z.enum(TRAVEL_MODES).meta({ description: 'Train, bus or car (TRIP-001, D-06a).' }),
  })
  .strict()
  .meta({ id: 'TripCreateRequest' });

export type TripCreateRequest = z.infer<typeof tripCreateRequestSchema>;

/** One stop as the traveler sends it; the whole ordered list replaces the stops (network spec §4.1, OP-7). */
export const tripStopInputSchema = z
  .object({
    placeId: z
      .uuid()
      .meta({ description: 'A station, bus stand or meeting point of the master list.' }),
    schedArrival: instant.nullable().optional().meta({
      description:
        'Scheduled arrival; at the origin of a train trip it may be null (then = departure).',
    }),
    schedDeparture: instant.nullable().optional().meta({
      description:
        'Train only (from the schedule); bus and car departures are arrival + halt, set by the server.',
    }),
    haltMinutes: z.int().min(0).max(DELAY_MAX_MINUTES).nullable().optional(),
  })
  .strict()
  .meta({ id: 'TripStopInput' });

const slots = z.int().min(0).max(TRIP_SLOTS_MAX);

/** Capacity for the whole trip (PD-18): slots per size class and the weight cap in grams. */
export const tripCapacityInputSchema = z
  .object({
    S: slots.optional(),
    M: slots.optional(),
    L: slots.optional(),
    weightCapG: z.int().min(0).max(1_000_000),
  })
  .strict()
  .meta({ id: 'TripCapacityInput', description: 'Absent classes have no slots.' });

/** `PATCH /api/v1/trips/{id}` (network spec §4.1, §4.4): any subset of the editable fields (autosave). */
export const tripUpdateRequestSchema = z
  .object({
    trainNumber: z.string().regex(TRAIN_NUMBER_PATTERN).nullable().optional(),
    travelDate: z.iso.date().nullable().optional().meta({
      description:
        "Train: the train's start date the schedule is read for (YYYY-MM-DD, India time).",
    }),
    vehicleId: z.uuid().nullable().optional(),
    stops: z.array(tripStopInputSchema).max(TRIP_STOPS_MAX).optional(),
    coach: z.string().regex(COACH_PATTERN).nullable().optional(),
    seat: z
      .string()
      .regex(new RegExp(`^[A-Z0-9/-]{1,${String(SEAT_MAX)}}$`))
      .nullable()
      .optional(),
    seatPosition: z.string().trim().min(1).max(SEAT_POSITION_MAX).nullable().optional().meta({
      description: 'GEN coach: where the traveler sits, instead of a seat (D-07).',
    }),
    pnr: z.string().regex(PNR_PATTERN).nullable().optional().meta({
      description: 'Train PNR, 10 digits; stored encrypted and never returned (D-07).',
    }),
    capacity: tripCapacityInputSchema.optional(),
    cashEnabled: z.boolean().optional(),
  })
  .strict()
  .meta({ id: 'TripUpdateRequest' });

export type TripUpdateRequest = z.infer<typeof tripUpdateRequestSchema>;

export const tripStopSchema = z
  .object({
    id: z.uuid(),
    seq: z.int().nonnegative(),
    placeId: z.uuid(),
    schedArrival: instant.nullable(),
    schedDeparture: instant.nullable(),
    estArrival: instant.nullable(),
    estDeparture: instant.nullable(),
    haltMinutes: z.int().nonnegative().nullable(),
    shortHalt: z.boolean().meta({ description: 'Halt below CFG-SHORT-HALT-WARN-MINUTES.' }),
    cumDistanceM: z.int().nonnegative().nullable().meta({
      description: "Route distance from the trip's origin in metres; set at publish.",
    }),
    distanceSource: z.enum(STOP_DISTANCE_SOURCES).nullable(),
  })
  .meta({ id: 'TripStop' });

const classCapacity = z.object({ total: z.int().nonnegative(), used: z.int().nonnegative() });

export const tripCapacitySchema = z
  .object({
    S: classCapacity,
    M: classCapacity,
    L: classCapacity,
    weightCapG: z.int().nonnegative(),
    weightUsedG: z.int().nonnegative(),
  })
  .meta({ id: 'TripCapacity' });

export const tripTicketSchema = z
  .object({
    proofId: z.uuid(),
    status: z.enum(TICKET_VERIFICATION_STATUSES),
    uploaded: z.boolean().meta({ description: 'The upload was completed and verified.' }),
    rejectReason: z.enum(TICKET_REJECT_REASONS).nullable(),
  })
  .meta({ id: 'TripTicket', description: 'The current (newest) ticket proof.' });

/** `GET /api/v1/trips/{id}` (network spec §4.8): the owner's view. The PNR is never returned, only `pnrSet`. */
export const tripSchema = z
  .object({
    id: z.uuid(),
    mode: z.enum(TRAVEL_MODES),
    status: z.enum(TRIP_STATUSES),
    trainNumber: z.string().nullable(),
    travelDate: z.iso.date().nullable(),
    vehicleId: z.uuid().nullable(),
    coach: z.string().nullable(),
    seat: z.string().nullable(),
    seatPosition: z.string().nullable(),
    pnrSet: z.boolean(),
    cashEnabled: z.boolean(),
    distanceReview: z.boolean(),
    firstDepartureAt: instant.nullable(),
    lastArrivalAt: instant.nullable(),
    publishedAt: instant.nullable(),
    cancelledAt: instant.nullable(),
    cancelReason: z.enum(TRIP_CANCEL_REASONS).nullable(),
    stops: z.array(tripStopSchema),
    capacity: tripCapacitySchema.nullable(),
    ticket: tripTicketSchema.nullable(),
    createdAt: instant,
    updatedAt: instant,
  })
  .meta({ id: 'Trip' });

export type TripResponse = z.infer<typeof tripSchema>;
export type TripStopResponse = z.infer<typeof tripStopSchema>;

export const tripSummarySchema = z
  .object({
    id: z.uuid(),
    mode: z.enum(TRAVEL_MODES),
    status: z.enum(TRIP_STATUSES),
    originPlaceId: z.uuid().nullable(),
    destinationPlaceId: z.uuid().nullable(),
    firstDepartureAt: instant.nullable(),
    lastArrivalAt: instant.nullable(),
    createdAt: instant,
  })
  .meta({ id: 'TripSummary' });

export const tripListQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict()
  .meta({ id: 'TripListQuery' });

export type TripListQuery = z.infer<typeof tripListQuerySchema>;

/** `GET /api/v1/trips` (network spec §4.8): own trips, newest first, with a cursor for the next page. */
export const tripListSchema = z
  .object({ items: z.array(tripSummarySchema), nextCursor: z.string().nullable() })
  .meta({ id: 'TripList' });

export type TripListResponse = z.infer<typeof tripListSchema>;

/** `POST /api/v1/trips/{id}/publish` (network spec §4.3). */
export const tripPublishSchema = z
  .object({
    status: z.enum(['PENDING_VERIFICATION', 'PUBLISHED']),
    distanceReview: z.boolean(),
  })
  .meta({ id: 'TripPublishResult' });

export type TripPublishResponse = z.infer<typeof tripPublishSchema>;

/** `POST /api/v1/trips/{id}/ticket` (network spec §4.5 step 1): image or PDF, camera or file. */
export const ticketUploadRequestSchema = z
  .object({
    contentType: z.enum(FILE_PURPOSES.ticket.contentTypes),
    byteSize: z.int().min(1).max(FILE_PURPOSES.ticket.maxBytes),
  })
  .strict()
  .meta({ id: 'TicketUploadRequest' });

export type TicketUploadRequest = z.infer<typeof ticketUploadRequestSchema>;

export const ticketUploadSchema = z
  .object({
    proofId: z.uuid(),
    upload: z.object({
      url: z.string(),
      method: z.literal('PUT'),
      headers: z.record(z.string(), z.string()),
    }),
  })
  .meta({
    id: 'TicketUpload',
    description: 'PUT the file to the signed URL, then complete the upload.',
  });

export type TicketUploadResponse = z.infer<typeof ticketUploadSchema>;

/** `POST /api/v1/trips/{id}/ticket/{proofId}/complete` (network spec §4.5 step 2): the file's SHA-256. */
export const ticketCompleteRequestSchema = z
  .object({ sha256: z.string().regex(SHA256_HEX).meta({ description: 'Lowercase hex SHA-256.' }) })
  .strict()
  .meta({ id: 'TicketCompleteRequest' });

export type TicketCompleteRequest = z.infer<typeof ticketCompleteRequestSchema>;

export const ticketCompleteSchema = z
  .object({ ticketStatus: z.enum(TICKET_VERIFICATION_STATUSES) })
  .meta({ id: 'TicketCompleteResult' });

export type TicketCompleteResponse = z.infer<typeof ticketCompleteSchema>;

/** `POST /api/v1/trips/{id}/cancel` (network spec §4.6; TRIP-004): `note` is required for `OTHER`. */
export const tripCancelRequestSchema = z
  .object({
    reason: z.enum(TRIP_CANCEL_REASONS),
    note: z.string().trim().min(1).max(CANCEL_NOTE_MAX).optional(),
  })
  .strict()
  .meta({ id: 'TripCancelRequest' });

export type TripCancelRequest = z.infer<typeof tripCancelRequestSchema>;

export const tripCancelSchema = z
  .object({ status: z.literal('CANCELLED') })
  .meta({ id: 'TripCancelResult' });

export type TripCancelResponse = z.infer<typeof tripCancelSchema>;

/** `POST /api/v1/trips/{id}/delay` (network spec §4.7; TRIP-005). */
export const tripDelayRequestSchema = z
  .object({
    delayMinutes: z.int().min(1).max(DELAY_MAX_MINUTES),
    fromSeq: z.int().nonnegative().optional().meta({
      description: 'First stop the delay applies to; default the next stop not yet departed.',
    }),
    reason: z
      .enum(TRIP_DELAY_REASONS)
      .meta({ description: '"Outside my control" or "My reason".' }),
  })
  .strict()
  .meta({ id: 'TripDelayRequest' });

export type TripDelayRequest = z.infer<typeof tripDelayRequestSchema>;

export const tripDelaySchema = z
  .object({ stops: z.array(tripStopSchema) })
  .meta({ id: 'TripDelayResult', description: 'The stops with their new estimates.' });

export type TripDelayResponse = z.infer<typeof tripDelaySchema>;

// --- Travel Partner profile, vehicles and documents (network spec §8, §10.1; P3-05) ---------------------------

/** `GET` / `PATCH /api/v1/me/travel-settings` (network spec §8.1, OP-4; PD-19). */
export const travelSettingsSchema = z
  .object({
    exists: z.boolean().meta({ description: 'A Travel Partner profile exists.' }),
    cashOptIn: z.boolean(),
    rulesAcceptedAt: z.iso.datetime().nullable(),
    hasPublishedTrip: z.boolean(),
    vehicles: z.array(z.object({ id: z.uuid(), status: z.enum(VEHICLE_STATUSES) })),
  })
  .meta({ id: 'TravelSettings' });

export type TravelSettingsResponse = z.infer<typeof travelSettingsSchema>;

/**
 * `PATCH /api/v1/me/travel-settings` (network spec §8.1, OP-24): creates the profile when there is none (any body,
 * `{}` included); `rulesAccepted: true` records the "I understand" step once (false is ignored).
 */
export const travelSettingsUpdateRequestSchema = z
  .object({
    cashOptIn: z.boolean().optional().meta({ description: 'Accept cash bookings (PD-19).' }),
    rulesAccepted: z.boolean().optional(),
  })
  .strict()
  .meta({ id: 'TravelSettingsUpdateRequest' });

export type TravelSettingsUpdateRequest = z.infer<typeof travelSettingsUpdateRequestSchema>;

/** Upper case, without spaces or hyphens (network spec §8.2). */
export const normalizeRegistration = (value: string): string =>
  value.toUpperCase().replace(/[\s-]+/g, '');

/** `POST /api/v1/vehicles` (network spec §8.2; KYC-005). */
export const vehicleCreateRequestSchema = z
  .object({
    registration: z
      .string()
      .max(20)
      .refine((v) => REGISTRATION_PATTERN.test(normalizeRegistration(v)), {
        error: 'not an Indian registration number',
      })
      .meta({
        description:
          'Registration number, e.g. MP 09 AB 1234 (normalised: upper case, no spaces); stored encrypted.',
      }),
    makeModel: z.string().trim().min(2).max(VEHICLE_TEXT_MAX),
    colour: z.string().trim().min(2).max(VEHICLE_TEXT_MAX),
  })
  .strict()
  .meta({ id: 'VehicleCreateRequest' });

export type VehicleCreateRequest = z.infer<typeof vehicleCreateRequestSchema>;

export const vehicleCreatedSchema = z
  .object({ vehicleId: z.uuid() })
  .meta({ id: 'VehicleCreated' });

export type VehicleCreatedResponse = z.infer<typeof vehicleCreatedSchema>;

export const vehicleDocumentSummarySchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(VEHICLE_DOCUMENT_KINDS),
    status: z.enum(VEHICLE_DOCUMENT_STATUSES),
    expiresOn: z.iso.date().nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'VehicleDocumentSummary', description: 'The newest submitted document of a kind.' });

/** `GET /api/v1/vehicles` (network spec §8.2): own vehicles, the registration masked. */
export const vehicleSchema = z
  .object({
    id: z.uuid(),
    registrationMasked: z.string().meta({ description: 'e.g. MP09AB••34' }),
    makeModel: z.string(),
    colour: z.string(),
    status: z.enum(VEHICLE_STATUSES),
    verifiedAt: z.iso.datetime().nullable(),
    documents: z.array(vehicleDocumentSummarySchema),
    insuranceExpiresOn: z.iso
      .date()
      .nullable()
      .meta({ description: 'Expiry of the newest verified insurance (checked at trip publish).' }),
  })
  .meta({ id: 'Vehicle' });

export const vehicleListSchema = z
  .object({ items: z.array(vehicleSchema) })
  .meta({ id: 'VehicleList' });

export type VehicleListResponse = z.infer<typeof vehicleListSchema>;

/** `POST /api/v1/vehicles/{id}/documents` (network spec §8.3 step 1): INSURANCE needs `expiresOn`. */
export const vehicleDocumentUploadRequestSchema = z
  .object({
    kind: z.enum(VEHICLE_DOCUMENT_KINDS),
    number: z.string().trim().min(1).max(VEHICLE_DOCUMENT_TEXT_MAX).optional(),
    nameOnDocument: z.string().trim().min(1).max(VEHICLE_DOCUMENT_TEXT_MAX).optional().meta({
      description: 'Driving licence: the name as printed; compared with the KYC legal name.',
    }),
    expiresOn: z.iso.date().optional(),
    contentType: z.enum(FILE_PURPOSES.vehicle_document.contentTypes),
    byteSize: z.int().min(1).max(FILE_PURPOSES.vehicle_document.maxBytes),
  })
  .strict()
  .meta({ id: 'VehicleDocumentUploadRequest' });

export type VehicleDocumentUploadRequest = z.infer<typeof vehicleDocumentUploadRequestSchema>;

export const vehicleDocumentUploadSchema = z
  .object({
    documentId: z.uuid(),
    upload: z.object({
      url: z.string(),
      method: z.literal('PUT'),
      headers: z.record(z.string(), z.string()),
    }),
  })
  .meta({
    id: 'VehicleDocumentUpload',
    description: 'PUT the file to the signed URL, then complete the upload.',
  });

export type VehicleDocumentUploadResponse = z.infer<typeof vehicleDocumentUploadSchema>;

/** `POST /api/v1/vehicles/{id}/documents/{docId}/complete` (network spec §8.3 step 2, OP-4): the file's SHA-256. */
export const vehicleDocumentCompleteRequestSchema = z
  .object({ sha256: z.string().regex(SHA256_HEX).meta({ description: 'Lowercase hex SHA-256.' }) })
  .strict()
  .meta({ id: 'VehicleDocumentCompleteRequest' });

export type VehicleDocumentCompleteRequest = z.infer<typeof vehicleDocumentCompleteRequestSchema>;

export const vehicleDocumentCompleteSchema = z
  .object({ status: z.enum(VEHICLE_DOCUMENT_STATUSES) })
  .meta({ id: 'VehicleDocumentCompleteResult' });

export type VehicleDocumentCompleteResponse = z.infer<typeof vehicleDocumentCompleteSchema>;

// ---------------------------------------------------------------------------------------------------------
// Shipments (shipments spec §4, §5, §6, §9; P3-06)
// ---------------------------------------------------------------------------------------------------------

/**
 * The recipient (SHIP-001; shipments spec §4.1, OP-4): `{ isSender: true }` ("Send to myself": no name or phone is
 * stored, consent is implied), or a name, an Indian mobile number and the recipient's consent. Consent may be saved
 * as false in a draft; publish needs it.
 */
export const shipmentRecipientInputSchema = z
  .object({
    isSender: z.boolean().optional().meta({ description: 'Send to myself; default false.' }),
    name: z
      .string()
      .trim()
      .min(RECIPIENT_NAME_LENGTH.min)
      .max(RECIPIENT_NAME_LENGTH.max)
      .optional(),
    phone: z
      .string()
      .max(32)
      .refine(isIndianPhone, { error: 'not an Indian mobile number' })
      .optional()
      .meta({ description: 'Indian mobile number; stored encrypted. May be your own number.' }),
    consent: z.boolean().optional().meta({
      description: 'The recipient agreed to be contacted (required as true at publish).',
    }),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.isSender === true) {
      for (const key of ['name', 'phone'] as const) {
        if (r[key] !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'not allowed when sending to yourself',
          });
        }
      }
      return;
    }
    for (const key of ['name', 'phone'] as const) {
      if (r[key] === undefined) ctx.addIssue({ code: 'custom', path: [key], message: 'required' });
    }
  })
  .meta({ id: 'ShipmentRecipientInput' });

/**
 * `POST /api/v1/shipments` and `PATCH /api/v1/shipments/{id}` (shipments spec §4.1; SHIP-001): any subset of the
 * fields (autosave); `null` clears a field of the draft. Completeness is checked at publish.
 */
export const shipmentDraftRequestSchema = z
  .object({
    originCityId: z.uuid().nullable().optional(),
    destinationCityId: z.uuid().nullable().optional(),
    sizeClass: z.enum(SIZE_CLASSES).nullable().optional(),
    weightG: z.int().positive().max(1_000_000).nullable().optional().meta({
      description: 'Grams; at most the size class limit (CFG-SIZE-DIMENSIONS maxWeightG).',
    }),
    categoryId: z.uuid().nullable().optional(),
    description: z
      .string()
      .trim()
      .min(DESCRIPTION_LENGTH.min)
      .max(DESCRIPTION_LENGTH.max)
      .nullable()
      .optional(),
    declaredValuePaise: z
      .int()
      .min(DECLARED_VALUE_PAISE.min)
      .max(2_000_000_000)
      .nullable()
      .optional()
      .meta({
        description: 'At least ₹1; above CFG-DECLARED-VALUE-CAP → DECLARED_VALUE_ABOVE_CAP.',
      }),
    fragile: z.boolean().optional(),
    windowStart: instant.nullable().optional(),
    windowEnd: instant.nullable().optional(),
    recipient: shipmentRecipientInputSchema.nullable().optional(),
    paymentMethod: z.enum(PAYMENT_METHODS).nullable().optional(),
  })
  .strict()
  .meta({ id: 'ShipmentDraftRequest' });

export type ShipmentDraftRequest = z.infer<typeof shipmentDraftRequestSchema>;

/** `GET /api/v1/shipments/{id}` (shipments spec §4.2): every field; the recipient decrypted for the owner. */
export const shipmentSchema = z
  .object({
    id: z.uuid(),
    status: z.enum(SHIPMENT_STATUSES),
    originCityId: z.uuid().nullable(),
    destinationCityId: z.uuid().nullable(),
    sizeClass: z.enum(SIZE_CLASSES).nullable(),
    weightG: z.int().nullable(),
    categoryId: z.uuid().nullable(),
    description: z.string().nullable(),
    declaredValuePaise: z.int().nullable(),
    fragile: z.boolean(),
    windowStart: instant.nullable(),
    windowEnd: instant.nullable(),
    recipient: z
      .object({
        isSender: z.boolean(),
        name: z.string().nullable(),
        phone: z.string().nullable().meta({ description: 'E.164.' }),
        consent: z.boolean(),
      })
      .meta({ id: 'ShipmentRecipient' }),
    paymentMethod: z.enum(PAYMENT_METHODS).nullable(),
    published: z.boolean().meta({ description: 'The parcel was published at least once.' }),
    publishedAt: instant.nullable(),
    expiresAt: instant.nullable(),
    cancelledAt: instant.nullable(),
    declarationSignedAt: instant.nullable().meta({ description: 'The latest signed declaration.' }),
    createdAt: instant,
    updatedAt: instant,
  })
  .meta({ id: 'Shipment' });

export type ShipmentResponse = z.infer<typeof shipmentSchema>;

export const shipmentSummarySchema = z
  .object({
    id: z.uuid(),
    status: z.enum(SHIPMENT_STATUSES),
    originCityId: z.uuid().nullable(),
    destinationCityId: z.uuid().nullable(),
    sizeClass: z.enum(SIZE_CLASSES).nullable(),
    windowEnd: instant.nullable(),
    expiresAt: instant.nullable(),
    createdAt: instant,
    updatedAt: instant,
  })
  .meta({ id: 'ShipmentSummary' });

export const shipmentListQuerySchema = z
  .object({
    status: z.enum(SHIPMENT_STATUSES).optional().meta({
      description: 'Only this status. Without it every status except CANCELLED (OP-19).',
    }),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict()
  .meta({ id: 'ShipmentListQuery' });

export type ShipmentListQuery = z.infer<typeof shipmentListQuerySchema>;

/** `GET /api/v1/shipments` (shipments spec §4.2): own parcels, newest first, with a cursor for the next page. */
export const shipmentListSchema = z
  .object({ items: z.array(shipmentSummarySchema), nextCursor: z.string().nullable() })
  .meta({ id: 'ShipmentList' });

export type ShipmentListResponse = z.infer<typeof shipmentListSchema>;

/**
 * `POST /api/v1/shipments/{id}/publish` (shipments spec §5.1, §5.3; SHIP-002, SHIP-003): the signed declaration.
 * A missing or invalid declaration is refused after the dues, account and KYC checks (`VALIDATION_FAILED`, path
 * `declaration`).
 */
export const shipmentPublishRequestSchema = z
  .object({
    declaration: z
      .object({
        textVersion: z
          .string()
          .max(40)
          .meta({ description: 'The current DECLARATION_TEXT_VERSIONS entry.' }),
        typedName: z
          .string()
          .max(200)
          .meta({ description: 'Typed name, 2–80 characters after trimming.' }),
        accepted: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .meta({ id: 'ShipmentPublishRequest' });

export type ShipmentPublishRequest = z.infer<typeof shipmentPublishRequestSchema>;

export const shipmentPublishSchema = z
  .object({ status: z.literal('OPEN'), expiresAt: instant })
  .meta({ id: 'ShipmentPublishResult' });

export type ShipmentPublishResponse = z.infer<typeof shipmentPublishSchema>;

/** `POST /api/v1/shipments/{id}/withdraw` (shipments spec §6.1; SHIP-004). */
export const shipmentWithdrawSchema = z
  .object({ status: z.literal('DRAFT') })
  .meta({ id: 'ShipmentWithdrawResult' });

export type ShipmentWithdrawResponse = z.infer<typeof shipmentWithdrawSchema>;

/** `POST /api/v1/shipments/{id}/cancel` (shipments spec §6.2; SHIP-006, App Flow "Delete draft"). */
export const shipmentCancelSchema = z
  .object({ status: z.literal('CANCELLED') })
  .meta({ id: 'ShipmentCancelResult' });

export type ShipmentCancelResponse = z.infer<typeof shipmentCancelSchema>;

/**
 * `GET /api/v1/shipment-categories` (shipments spec §9, OP-8; T-SHP-02): selectable categories (active, not
 * prohibited), the prohibited names for the declaration page, and each size class's largest dimensions and weight
 * from `CFG-SIZE-DIMENSIONS` for the parcel form.
 */
export const shipmentCategoriesSchema = z
  .object({
    items: z.array(
      z
        .object({ id: z.uuid(), code: z.string(), name: z.string(), nameHi: z.string().nullable() })
        .meta({ id: 'ShipmentCategory' }),
    ),
    prohibitedExamples: z.array(z.string()),
    sizeClasses: z.array(
      z
        .object({
          sizeClass: z.enum(SIZE_CLASSES),
          lengthMm: z.int().positive(),
          widthMm: z.int().positive(),
          heightMm: z.int().positive(),
          maxWeightG: z.int().positive(),
        })
        .meta({ id: 'ShipmentSizeClass' }),
    ),
  })
  .meta({ id: 'ShipmentCategories' });

export type ShipmentCategoriesResponse = z.infer<typeof shipmentCategoriesSchema>;

/**
 * `GET /api/v1/shipments/{id}/estimate` (shipments spec §8.4; SHIP-001, PRICE-001, PD-37): the draft estimate from
 * the city-pair distance, never persisted and never used for a booking. `available: false` with a `reason` while the
 * draft lacks origin, destination or size (`INCOMPLETE`), the cities have no city-pair distance (`NO_CITY_PAIR`,
 * OP-17) or there is no price for it yet (`NOT_PRICED`, OP-9).
 */
export const shipmentEstimateSchema = z
  .object({
    available: z.boolean(),
    reason: z.enum(ESTIMATE_UNAVAILABLE_REASONS).optional().meta({
      description: 'Why there is no estimate; present only when `available` is false.',
    }),
    estimatePaise: z.int().positive().optional().meta({
      description:
        'The price for the city-pair distance with the draft payment method (ONLINE when unset); shown as "Estimated ₹X · exact price depends on the trip".',
    }),
    distanceM: z.int().positive().optional().meta({ description: 'City-pair distance, metres.' }),
    band: z.string().optional().meta({ description: 'Distance band code of the estimate.' }),
  })
  .meta({ id: 'ShipmentEstimate' });

export type ShipmentEstimateResponse = z.infer<typeof shipmentEstimateSchema>;

// --- Matching (marketplace spec §4, §13; MATCH-001 … MATCH-003, MATCH-006; P4-02) --------------------------------

const resultKey = z.string().regex(RESULT_KEY_PATTERN, { error: 'must be <id>.<stopId>.<stopId>' });

/** A stop of a match result: the concrete place on the trip with its times and halt (MATCH-001 display). */
export const matchStopSchema = z
  .object({
    stopId: z.uuid(),
    placeId: z.uuid(),
    placeName: z.string(),
    cityId: z.uuid(),
    schedArrival: instant.nullable(),
    schedDeparture: instant.nullable(),
    estArrival: instant.nullable(),
    estDeparture: instant.nullable(),
    haltMinutes: z.int().nonnegative().nullable(),
  })
  .meta({ id: 'MatchStop' });

/** What the other party sees of a user in a match list (USER-001 "What others see"; never the full name or phone). */
export const matchPartySchema = z
  .object({
    firstName: z.string().nullable(),
    lastNameInitial: z.string().nullable(),
    kycVerified: z.boolean(),
    ratingAvg: z
      .number()
      .nullable()
      .meta({ description: 'Average of visible ratings, one decimal.' }),
    ratingCount: z.int().nonnegative(),
    reliabilityMarks: z.int().nonnegative().meta({
      description:
        'Reliability score: non-voided marks in CFG-RELIABILITY-WINDOW-DAYS, shown apart from the rating (OP-19).',
    }),
  })
  .meta({ id: 'MatchParty' });

/** A REQUESTED or OFFERED booking that already exists for the leg (one per leg, BOOK-001, BOOK-008). */
export const matchLiveBookingSchema = z
  .object({ id: z.uuid(), status: z.enum(['REQUESTED', 'OFFERED']) })
  .meta({ id: 'MatchLiveBooking' });

export const matchListQuerySchema = z
  .object({
    sort: z.enum(MATCH_SORTS).optional().meta({
      description:
        'arrival (default: arrival, reliability, rating, published), rating, or price (lowest first).',
    }),
    cursor: z.string().max(200).optional(),
    resultKey: resultKey.optional().meta({
      description:
        'Only this result, `<tripId>.<pickupStopId>.<deliveryStopId>` (the match-detail screen).',
    }),
  })
  .strict()
  .meta({ id: 'MatchListQuery' });

export type MatchListQuery = z.infer<typeof matchListQuerySchema>;

/** One (trip, pickup stop, delivery stop) leg that passes every MATCH-001 rule, with its own price (PD-37). */
export const matchResultSchema = z
  .object({
    resultKey: z.string(),
    tripId: z.uuid(),
    mode: z.enum(TRAVEL_MODES),
    traveler: matchPartySchema.extend({ completedCount: z.int().nonnegative() }),
    pickupStop: matchStopSchema,
    deliveryStop: matchStopSchema,
    shortHalt: z.boolean().meta({
      description:
        'A halt at either stop below CFG-SHORT-HALT-WARN-MINUTES; the request needs shortHaltAck.',
    }),
    pricePaise: z.int().positive(),
    etaAt: instant.meta({
      description: 'Arrival at the delivery stop: latest estimate, else schedule.',
    }),
    liveBooking: matchLiveBookingSchema.nullable(),
  })
  .meta({ id: 'MatchResult' });

/** `GET /api/v1/shipments/{id}/matches` (marketplace spec §4.4): empty unless the parcel is OPEN. */
export const matchListSchema = z
  .object({
    shipmentStatus: z.enum(SHIPMENT_STATUSES),
    items: z.array(matchResultSchema),
    pausedModes: z.array(z.enum(TRAVEL_MODES)).meta({
      description: 'Modes whose switch is paused: their legs are omitted (OP-17).',
    }),
    requestsUsed: z.int().nonnegative(),
    requestsMax: z.int().positive(),
    offersCount: z.int().nonnegative(),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'MatchList' });

export type MatchListResponse = z.infer<typeof matchListSchema>;
export type MatchResultResponse = z.infer<typeof matchResultSchema>;

export const openParcelListQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    resultKey: resultKey.optional().meta({
      description:
        'Only this result, `<shipmentId>.<pickupStopId>.<deliveryStopId>` (the detail screen).',
    }),
  })
  .strict()
  .meta({ id: 'OpenParcelListQuery' });

export type OpenParcelListQuery = z.infer<typeof openParcelListQuerySchema>;

/** An OPEN parcel this trip can carry between two of its stops (MATCH-006); never recipient data. */
export const openParcelSchema = z
  .object({
    resultKey: z.string(),
    shipmentId: z.uuid(),
    sizeClass: z.enum(SIZE_CLASSES),
    weightG: z.int().positive(),
    categoryName: z.string(),
    description: z.string(),
    fragile: z.boolean(),
    originCityId: z.uuid(),
    destinationCityId: z.uuid(),
    pickupStop: matchStopSchema,
    deliveryStop: matchStopSchema,
    windowStart: instant,
    windowEnd: instant,
    declaredValueBand: z.enum(DECLARED_VALUE_BAND_CODES).meta({
      description: 'DECLARED_VALUE_BANDS code (OP-12); the exact value is shown on the booking.',
    }),
    paymentMethod: z.enum(PAYMENT_METHODS),
    shortHalt: z.boolean(),
    sender: matchPartySchema,
    earningPaise: z.int().positive().meta({ description: '"You earn ₹X" (PRICE-003).' }),
    etaAt: instant,
    liveBooking: matchLiveBookingSchema.nullable(),
  })
  .meta({ id: 'OpenParcel' });

/** `GET /api/v1/trips/{id}/open-parcels` (marketplace spec §4.4): empty unless the trip is PUBLISHED. */
export const openParcelListSchema = z
  .object({
    tripStatus: z.enum(TRIP_STATUSES),
    items: z.array(openParcelSchema),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'OpenParcelList' });

export type OpenParcelListResponse = z.infer<typeof openParcelListSchema>;
export type OpenParcelResponse = z.infer<typeof openParcelSchema>;

// --- Requests, offers and bookings (marketplace spec §5, §13; BOOK-001, BOOK-002, BOOK-008; P4-03) ----------------

/** `POST /api/v1/bookings` (§5.1): a sender's request for one leg of a match result. */
export const bookingRequestSchema = z
  .object({
    shipmentId: z.uuid(),
    tripId: z.uuid(),
    pickupStopId: z.uuid(),
    deliveryStopId: z.uuid(),
    shortHaltAck: z.boolean().optional().meta({
      description:
        'Required true when the result is a short halt (PD-24); else SHORT_HALT_NOT_ACKNOWLEDGED.',
    }),
    expectedPricePaise: z.int().positive().meta({
      description:
        'The price the sender saw on the result; a different quote → NO_LONGER_MATCHES with reason PRICE_CHANGED (OP-13).',
    }),
  })
  .strict()
  .meta({ id: 'BookingRequest' });

export type BookingRequest = z.infer<typeof bookingRequestSchema>;

/** `POST /api/v1/trips/{id}/offers` (§5.2): a traveler's offer to carry an OPEN parcel on one of the trip's legs. */
export const offerRequestSchema = z
  .object({
    shipmentId: z.uuid(),
    pickupStopId: z.uuid(),
    deliveryStopId: z.uuid(),
  })
  .strict()
  .meta({ id: 'OfferRequest' });

export type OfferRequest = z.infer<typeof offerRequestSchema>;

/** `POST /api/v1/bookings/{id}/accept` (§6.1): the receiving party accepts a request (traveler) or an offer (sender). */
export const acceptBookingSchema = z
  .object({
    shortHaltAck: z.boolean().optional().meta({
      description:
        'Required true when the sender accepts an offer on a short-halt leg (PD-24); else SHORT_HALT_NOT_ACKNOWLEDGED.',
    }),
  })
  .strict()
  .meta({ id: 'AcceptBookingRequest' });

export type AcceptBookingRequest = z.infer<typeof acceptBookingSchema>;

/**
 * `POST /api/v1/bookings/{id}/cancel` (marketplace spec §7, §13.1; BOOK-005, BOOK-006, PD-17): either party cancels a
 * booking that is ACCEPTED_AWAITING_PAYMENT. The cancel reason follows from who cancels; `reason` is an optional note
 * that P4 neither reads nor stores (the OpenAPI body only; the CONFIRMED rows of P7-02 decide its use).
 */
export const cancelBookingSchema = z
  .object({
    reason: z.string().trim().min(1).max(CANCEL_NOTE_MAX).optional().meta({
      description: 'Optional note; not read or stored before P7-02.',
    }),
  })
  .strict()
  .meta({ id: 'CancelBookingRequest' });

export type CancelBookingRequest = z.infer<typeof cancelBookingSchema>;

/**
 * The money summary of a booking (marketplace spec §13.2; money spec §6, OP-15; P5-04), from
 * `MoneyCheckout.summaryForBookings`: the latest online payment attempt and the booking's refunds. Refunds are the
 * sender's money: the traveler gets an empty list (BR-27).
 */
export const bookingPaymentSchema = z
  .object({
    latestAttempt: z
      .object({ status: z.enum(PAYMENT_ATTEMPT_STATUSES), expiresAt: instant })
      .nullable(),
    refunds: z.array(
      z.object({
        kind: z.enum(REFUND_KINDS),
        amountPaise: z.int().positive(),
        status: z.enum(REFUND_STATUSES),
      }),
    ),
  })
  .meta({ id: 'BookingPayment' });

export type BookingPayment = z.infer<typeof bookingPaymentSchema>;

/**
 * `POST /api/v1/bookings/{id}/payments` (money spec §6.1, OP-3; PAY-001; P5-04): the sender starts or resumes the
 * checkout of an ACCEPTED_AWAITING_PAYMENT booking. 201 with a new attempt, 200 with the open one. No body.
 */
export const checkoutResponseSchema = z
  .object({
    attemptId: z.uuid(),
    status: z.enum(PAYMENT_ATTEMPT_STATUSES),
    amountPaise: z.int().positive(),
    expiresAt: instant,
    checkout: z.object({
      kind: z.literal('REDIRECT'),
      url: z
        .string()
        .meta({ description: "The provider's hosted checkout; open it in the browser." }),
    }),
  })
  .meta({ id: 'Checkout' });

export type CheckoutResponse = z.infer<typeof checkoutResponseSchema>;

/**
 * `GET /me/dues` (money spec §10.2 `getSummary`, §15; PAY-009, PAY-010; P5-07): totals in paise (both roles; written-off
 * dues included and also shown on their own), the outstanding items oldest first, and the open unexpired payment link.
 */
export const duesSummarySchema = z
  .object({
    totalPaise: z.int().nonnegative(),
    senderPaise: z.int().nonnegative(),
    travelerPaise: z.int().nonnegative(),
    writtenOffPaise: z.int().nonnegative(),
    oldestUnpaidAt: instant.nullable(),
    items: z.array(
      z
        .object({
          id: z.uuid(),
          role: z.enum(DUES_ROLES),
          source: z.enum(DUES_SOURCES),
          bookingId: z.uuid().nullable(),
          amountPaise: z.int().positive(),
          outstandingPaise: z.int().positive(),
          createdAt: instant,
          writtenOff: z.boolean(),
        })
        .meta({ id: 'DuesItem' }),
    ),
    openLink: z
      .object({
        id: z.uuid(),
        amountPaise: z.int().positive(),
        expiresAt: instant,
        url: z.string().meta({ description: "The provider's hosted payment page." }),
      })
      .nullable(),
  })
  .meta({ id: 'DuesSummary' });

export type DuesSummaryResponse = z.infer<typeof duesSummarySchema>;

/** `POST /me/dues/payment-link` (money spec §10.3 step 4; P5-07): 201 a new link, 200 the open one reused. */
export const duesLinkResponseSchema = z
  .object({
    linkId: z.uuid(),
    amountPaise: z.int().positive(),
    expiresAt: instant,
    url: z
      .string()
      .meta({ description: "The provider's hosted payment page; open it in the browser." }),
  })
  .meta({ id: 'DuesPaymentLink' });

export type DuesLinkResponse = z.infer<typeof duesLinkResponseSchema>;

/**
 * `POST /me/beneficiaries` (money spec §12.1 step 1; KYC-004; P5-08): a UPI ID or a bank account. Format errors answer
 * `VALIDATION_FAILED` with the paths only, never the values.
 */
export const beneficiaryStartSchema = z
  .object({
    kind: z.enum(BENEFICIARY_KINDS),
    upiId: z
      .string()
      .max(320)
      .regex(UPI_ID_PATTERN, { error: 'must look like handle@psp' })
      .optional()
      .meta({ description: 'UPI only.' }),
    accountNumber: z
      .string()
      .regex(BANK_ACCOUNT_NUMBER_PATTERN, { error: 'must be 9 to 18 digits' })
      .optional()
      .meta({ description: 'BANK only.' }),
    ifsc: z
      .string()
      .regex(IFSC_PATTERN, { error: 'must be a valid IFSC' })
      .optional()
      .meta({ description: 'BANK only.' }),
  })
  .strict()
  .superRefine((body, ctx) => {
    const needed =
      body.kind === 'UPI' ? (['upiId'] as const) : (['accountNumber', 'ifsc'] as const);
    const refused =
      body.kind === 'UPI' ? (['accountNumber', 'ifsc'] as const) : (['upiId'] as const);
    for (const key of needed) {
      if (body[key] === undefined)
        ctx.addIssue({ code: 'custom', path: [key], message: 'required' });
    }
    for (const key of refused) {
      if (body[key] !== undefined) {
        ctx.addIssue({ code: 'custom', path: [key], message: `not with ${body.kind}` });
      }
    }
  })
  .meta({ id: 'BeneficiaryStartRequest' });

export type BeneficiaryStartRequest = z.infer<typeof beneficiaryStartSchema>;

/** `201` of `POST /me/beneficiaries`: the masked account, the WhatsApp OTP challenge and the selfie re-match step. */
export const beneficiaryStartResponseSchema = z
  .object({
    beneficiaryId: z.uuid(),
    masked: z.string(),
    otp: z.object({ challengeId: z.uuid(), resendAfterSeconds: z.int().nonnegative() }),
    rematch: z.object({
      attemptId: z.uuid(),
      provider: z.object({
        url: z.string().meta({ description: 'Where the selfie step continues.' }),
      }),
    }),
  })
  .meta({ id: 'BeneficiaryStarted' });

export type BeneficiaryStartResponse = z.infer<typeof beneficiaryStartResponseSchema>;

/** `POST /me/beneficiaries/{id}/verify` (money spec §12.1 step 2): the WhatsApp code and the selfie session. */
export const beneficiaryVerifySchema = z
  .object({
    challengeId: z.uuid(),
    code: z.string().regex(/^\d{6}$/, { error: 'must be 6 digits' }),
    rematchProviderRef: z.string().min(1).max(200),
  })
  .strict()
  .meta({ id: 'BeneficiaryVerifyRequest' });

export type BeneficiaryVerifyRequest = z.infer<typeof beneficiaryVerifySchema>;

/**
 * `200` (VERIFIED) or `202` (IN_REVIEW: the name at the bank did not match the KYC name, ops reviews it) of the verify
 * step. `holdUntil`: payouts wait until then after a replacement (PD-56); null for a first account and while in review.
 */
export const beneficiaryVerifyResponseSchema = z
  .object({
    status: z.enum(['VERIFIED', 'IN_REVIEW']),
    beneficiaryId: z.uuid(),
    masked: z.string(),
    verifiedAt: instant.nullable(),
    holdUntil: instant.nullable(),
  })
  .meta({ id: 'BeneficiaryVerified' });

export type BeneficiaryVerifyResponse = z.infer<typeof beneficiaryVerifyResponseSchema>;

/** `GET /me/beneficiaries` (money spec §12.1 "Read"): masked values only. */
export const beneficiariesSchema = z
  .object({
    current: z
      .object({
        id: z.uuid(),
        kind: z.enum(BENEFICIARY_KINDS),
        masked: z.string(),
        verifiedAt: instant,
      })
      .nullable(),
    pending: z
      .object({
        id: z.uuid(),
        kind: z.enum(BENEFICIARY_KINDS),
        masked: z.string(),
        status: z.enum(['PENDING', 'IN_REVIEW']),
      })
      .nullable(),
    holdUntil: instant
      .nullable()
      .meta({ description: 'Payouts wait until then after the account was replaced (PD-56).' }),
  })
  .meta({ id: 'Beneficiaries' });

export type BeneficiariesResponse = z.infer<typeof beneficiariesSchema>;

/** A stop of a booking's leg: the place with its times and halt (§13.2). */
export const bookingStopSchema = z
  .object({
    stopId: z.uuid(),
    placeId: z.uuid(),
    placeName: z.string(),
    cityId: z.uuid(),
    schedArrival: instant.nullable(),
    schedDeparture: instant.nullable(),
    estArrival: instant.nullable(),
    estDeparture: instant.nullable(),
    haltMinutes: z.int().nonnegative().nullable(),
  })
  .meta({ id: 'BookingStop' });

/**
 * A booking as one party sees it (marketplace spec §13.2). Never PNR, coach, seat, phone, full name or recipient
 * data (BR-27). `pricePaise` only for the sender, `earningPaise` only for the traveler.
 */
export const bookingSchema = z
  .object({
    id: z.uuid(),
    shortCode: z.string(),
    status: z.enum(BOOKING_STATUSES),
    cancelReason: z.enum(BOOKING_CANCEL_REASONS).nullable(),
    initiator: z.enum(BOOKING_INITIATORS),
    viewerRole: z.enum(BOOKING_VIEWER_ROLES),
    /** The delivery, once the booking is CONFIRMED (custody P6-02); the handover screens hang off it (P6-09). */
    deliveryId: z.uuid().nullable(),
    paymentMethod: z.enum(PAYMENT_METHODS),
    requestExpiresAt: instant.nullable(),
    paymentDueAt: instant.nullable(),
    acceptedAt: instant.nullable(),
    confirmedAt: instant.nullable(),
    opsAttention: z.enum(BOOKING_OPS_ATTENTION).nullable(),
    shortHaltAck: z.boolean(),
    parcel: z.object({
      id: z.uuid(),
      sizeClass: z.enum(SIZE_CLASSES),
      weightG: z.int().positive(),
      categoryName: z.string().nullable(),
      description: z.string().nullable(),
      fragile: z.boolean(),
      declaredValuePaise: z.int().positive(),
      originCityId: z.uuid(),
      destinationCityId: z.uuid(),
      windowStart: instant,
      windowEnd: instant,
    }),
    trip: z.object({
      id: z.uuid(),
      mode: z.enum(TRAVEL_MODES),
      pickupStop: bookingStopSchema,
      deliveryStop: bookingStopSchema,
      shortHalt: z.boolean(),
    }),
    pricePaise: z.int().positive().optional().meta({ description: 'Sender only.' }),
    earningPaise: z
      .int()
      .positive()
      .optional()
      .meta({ description: 'Traveler only: "You earn ₹X".' }),
    counterpart: z.object({
      firstName: z.string().nullable(),
      lastNameInitial: z.string().nullable(),
      kycVerified: z.boolean(),
      ratingAvg: z.number().nullable(),
      ratingCount: z.int().nonnegative(),
    }),
    timeline: z.array(
      z.object({
        status: z.enum(BOOKING_STATUSES),
        cause: z.string().meta({
          description: `BOOKING_STATE_CAUSES (${BOOKING_STATE_CAUSES.join(', ')}), CANCELLED with its reason.`,
        }),
        at: instant,
      }),
    ),
    allowedActions: z.array(z.enum(BOOKING_ACTIONS)),
    payment: bookingPaymentSchema,
  })
  .meta({ id: 'Booking' });

export type BookingResponse = z.infer<typeof bookingSchema>;

const bookingStatusSet = new Set<string>(BOOKING_STATUSES);

/**
 * `GET /api/v1/bookings` (marketplace spec §13.1; P4-09): the filters serve `/bookings`, `/parcels/:id/offers`,
 * `/parcels/:id` and `/trips/:id` (App Flow §5.1, §6.3) without new paths.
 */
export const bookingListQuerySchema = z
  .object({
    role: z.enum(BOOKING_VIEWER_ROLES).optional().meta({
      description:
        'Only bookings where the viewer is the sender (SENDER) or the traveler (TRAVELER).',
    }),
    status: z
      .string()
      .max(400)
      .refine((v) => v.split(',').every((s) => bookingStatusSet.has(s)), {
        error: 'must be booking statuses separated by commas',
      })
      .optional()
      .meta({
        description: 'One status or several separated by commas, e.g. `REQUESTED,OFFERED`.',
      }),
    shipmentId: z.uuid().optional(),
    tripId: z.uuid().optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict()
  .meta({ id: 'BookingListQuery' });

export type BookingListQuery = z.infer<typeof bookingListQuerySchema>;

/** `GET /api/v1/bookings`: the viewer's bookings, newest first, each as the §13.2 body, with a cursor. */
export const bookingListSchema = z
  .object({ items: z.array(bookingSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'BookingList' });

export type BookingListResponse = z.infer<typeof bookingListSchema>;

// --- custody (custody spec §5.3, §14; P6-02) ---------------------------------------------------------------------

/**
 * `POST /deliveries/{id}/codes/{stage}/regenerate` (custody spec §5.3, OP-22): `{}` asks for a `CODE_REGEN` WhatsApp
 * code (202); `{ otpId, otpCode }` replaces both codes of the locked-out stage round (200).
 */
export const codeRegenerateSchema = z
  .object({
    otpId: z.uuid().optional(),
    otpCode: z
      .string()
      .regex(/^\d{6}$/, { error: 'must be 6 digits' })
      .optional(),
  })
  .strict()
  .refine((b) => (b.otpId === undefined) === (b.otpCode === undefined), {
    error: 'send both otpId and otpCode, or neither',
    path: ['otpCode'],
  })
  .meta({ id: 'CodeRegenerateRequest' });

export type CodeRegenerateRequest = z.infer<typeof codeRegenerateSchema>;

/** `202` of the first regenerate call: the code went to the sender's own WhatsApp number. */
export const codeRegenerateOtpSentSchema = z
  .object({
    otpSent: z.literal(true),
    otpId: z.uuid(),
    resendAfterSeconds: z.int().nonnegative(),
  })
  .meta({ id: 'CodeRegenerateOtpSent' });

export type CodeRegenerateOtpSent = z.infer<typeof codeRegenerateOtpSentSchema>;

/** `200` of the second call: both codes are new; the client fetches its code again (custody spec §5.2). */
export const codeRegeneratedSchema = z
  .object({
    regeneratedCount: z.int().nonnegative(),
    regenerationsLeft: z.int().nonnegative(),
  })
  .meta({ id: 'CodeRegenerated' });

export type CodeRegenerated = z.infer<typeof codeRegeneratedSchema>;

// --- handovers (custody spec §5.2, §6, §14; P6-03) ----------------------------------------------------------------

/** `GET /deliveries/{id}/codes/{stage}` (custody spec §5.2): the viewer's own code; `Cache-Control: no-store`. */
export const handoverCodeDisplaySchema = z
  .object({
    code: z.string().regex(/^\d{6}$/),
    stage: z.enum(HANDOVER_STAGES),
    attemptsLeft: z.int().nonnegative(),
    locked: z.boolean(),
  })
  .meta({ id: 'HandoverCodeDisplay' });

export type HandoverCodeDisplay = z.infer<typeof handoverCodeDisplaySchema>;

/** `POST /deliveries/{id}/cash-received` (custody spec §6.1, OP-3): the traveler confirms the cash of a stage. */
export const cashReceivedSchema = z
  .object({ stage: z.enum(CASH_STAGES) })
  .strict()
  .meta({ id: 'CashReceivedRequest' });

export type CashReceivedRequest = z.infer<typeof cashReceivedSchema>;

export const cashConfirmationSchema = z
  .object({
    deliveryId: z.uuid(),
    stage: z.enum(CASH_STAGES),
    amountPaise: z.int().positive(),
    confirmedAt: z.iso.datetime(),
  })
  .meta({ id: 'CashConfirmation' });

export type CashConfirmationResponse = z.infer<typeof cashConfirmationSchema>;

/** `POST /deliveries/{id}/pickup | deliver | return-handover` (custody spec §6.2–§6.4): the other side's code. */
export const handoverSubmitSchema = z
  .object({
    code: z.string().regex(/^\d{6}$/, { error: 'must be 6 digits' }),
    /** Device time of the entry when it was queued offline (custody spec §5.4). */
    claimedAt: z.iso.datetime().optional(),
  })
  .strict()
  .meta({ id: 'HandoverSubmitRequest' });

export type HandoverSubmitRequest = z.infer<typeof handoverSubmitSchema>;

export const handoverResultSchema = z
  .object({
    bookingId: z.uuid(),
    deliveryId: z.uuid(),
    stage: z.enum(HANDOVER_STAGES),
    verifiedAt: z.iso.datetime(),
    status: z.enum(DELIVERY_STATUSES),
  })
  .meta({ id: 'HandoverResult' });

export type HandoverResult = z.infer<typeof handoverResultSchema>;

/** `POST /deliveries/{id}/exception-report` (custody spec §6.5, OP-18): lost or damaged while in transit. */
export const exceptionReportSchema = z
  .object({
    type: z.enum(EXCEPTION_REPORT_CAUSES),
    description: z.string().trim().min(10).max(500),
    evidenceIds: z.array(z.uuid()).max(4).optional(),
  })
  .strict()
  .meta({ id: 'ExceptionReportRequest' });

export type ExceptionReportRequest = z.infer<typeof exceptionReportSchema>;

export const exceptionReportResultSchema = z
  .object({
    deliveryId: z.uuid(),
    reportId: z.uuid(),
    status: z.literal('EXCEPTION'),
    cause: z.enum(EXCEPTION_REPORT_CAUSES),
  })
  .meta({ id: 'ExceptionReportResult' });

export type ExceptionReportResult = z.infer<typeof exceptionReportResultSchema>;

/**
 * `202 PENDING_SYNC` (custody spec §7.1, §15; arch §8.9, §9.1; PD-27; P6-04): a report made inside a handover's sync
 * window is held until `applyAt` (the stage's sync deadline) and applied or superseded then. A success body, not an
 * error. Returned by `POST /bookings/{id}/cancel` (CONFIRMED), `/deliveries/{id}/traveler-no-show`, `/sender-no-show`
 * and `/recipient-missed`; a repeat of the same report returns the same `pendingReportId`.
 */
export const pendingSyncSchema = z
  .object({
    status: z.literal('PENDING_SYNC'),
    pendingReportId: z.uuid(),
    bookingId: z.uuid(),
    type: z.enum(PENDING_REPORT_TYPES),
    applyAt: z.iso.datetime(),
  })
  .meta({ id: 'PendingSync' });

export type PendingSync = z.infer<typeof pendingSyncSchema>;

/** `POST /deliveries/{id}/handover-claim` (custody spec §7.2; PD-27): "Handed over — waiting for network". */
export const handoverClaimSchema = z
  .object({
    stage: z.enum(HANDOVER_STAGES),
    /** Device time of the tap when it was queued offline; later than server time is clamped. */
    claimedAt: z.iso.datetime().optional(),
  })
  .strict()
  .meta({ id: 'HandoverClaimRequest' });

export type HandoverClaimRequest = z.infer<typeof handoverClaimSchema>;

/** A recorded claim (not custody: no transition, no money; arch §8.9 offline step 4). */
export const handoverClaimResultSchema = z
  .object({
    claimId: z.uuid(),
    deliveryId: z.uuid(),
    stage: z.enum(HANDOVER_STAGES),
    party: z.enum(HANDOVER_CLAIM_PARTIES),
    claimedAt: z.iso.datetime(),
  })
  .meta({ id: 'HandoverClaimResult' });

export type HandoverClaimResult = z.infer<typeof handoverClaimResultSchema>;

/** `POST /deliveries/{id}/approach` (custody spec §8.2; HAND-002; P6-05): "30 min away" or "Arrived" (bus, car). */
export const approachSchema = z
  .object({ stage: z.enum(HANDOVER_STAGES), kind: z.enum(APPROACH_KINDS) })
  .strict()
  .meta({ id: 'ApproachRequest' });

export type ApproachRequest = z.infer<typeof approachSchema>;

/** The recorded tap; a repeat returns the first time (`reportedAt`) and tells nobody again. */
export const approachResultSchema = z
  .object({
    deliveryId: z.uuid(),
    stage: z.enum(HANDOVER_STAGES),
    kind: z.enum(APPROACH_KINDS),
    reportedAt: z.iso.datetime(),
  })
  .meta({ id: 'ApproachResult' });

export type ApproachResult = z.infer<typeof approachResultSchema>;

// --- Evidence (custody spec §9; arch §8.10; HAND-003, HAND-007; P6-06) ----------------------------------------

/**
 * `POST /deliveries/{id}/evidence` (custody spec §9.2 step 1): the photo's SHA-256 (computed in the browser with
 * SubtleCrypto), size, type and device capture time. Size ≤ `CFG-PHOTO-MAX-KB` × 1024 is checked by the server.
 */
export const evidenceUploadRequestSchema = z
  .object({
    stage: z.enum(UPLOADABLE_EVIDENCE_STAGES),
    sha256: z.string().regex(SHA256_HEX, { error: 'must be 64 lowercase hex characters' }),
    sizeBytes: z.int().min(1).max(FILE_PURPOSES.evidence.maxBytes),
    contentType: z.enum(EVIDENCE_CONTENT_TYPES),
    /** Device time of the capture: kept as evidence only; every deadline uses server time. */
    capturedAt: z.iso.datetime({ offset: true }),
  })
  .strict()
  .meta({ id: 'EvidenceUploadRequest' });

export type EvidenceUploadRequest = z.infer<typeof evidenceUploadRequestSchema>;

/** A signed, write-once upload URL for the photo; retry with a new request until `expiresAt`. */
export const evidenceUploadSchema = z
  .object({
    evidenceId: z.uuid(),
    uploadUrl: z.string(),
    /** Until when the client keeps retrying this photo (`CFG-UPLOAD-RETRY-MINUTES` after the slot opened). */
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'EvidenceUpload' });

export type EvidenceUpload = z.infer<typeof evidenceUploadSchema>;

/** `POST /deliveries/{id}/evidence/{eid}/complete` → the stored photo (custody spec §9.2 step 3). */
export const evidenceStoredSchema = z
  .object({
    evidenceId: z.uuid(),
    stage: z.enum(EVIDENCE_STAGES),
    status: z.literal('STORED'),
    /** Server receipt time: the evidence time (arch §8.10 step 3). */
    uploadedAt: z.iso.datetime(),
  })
  .meta({ id: 'EvidenceStored' });

export type EvidenceStored = z.infer<typeof evidenceStoredSchema>;

/** One stored photo with a signed view URL of at most 5 minutes (custody spec §9.4). */
export const evidenceItemSchema = z
  .object({
    evidenceId: z.uuid(),
    stage: z.enum(EVIDENCE_STAGES),
    status: z.enum(EVIDENCE_STATUSES),
    capturedAt: z.iso.datetime().nullable(),
    uploadedAt: z.iso.datetime().nullable(),
    /** The primary copy failed the integrity sweep; the URL serves the replica (arch §8.10 step 6). */
    integrityFailed: z.boolean(),
    url: z.string(),
    urlExpiresAt: z.iso.datetime(),
  })
  .meta({ id: 'EvidenceItem' });

export type EvidenceItem = z.infer<typeof evidenceItemSchema>;

/** `GET /deliveries/{id}/evidence`: the photos the viewer may see, oldest first. */
export const evidenceListSchema = z
  .object({ items: z.array(evidenceItemSchema) })
  .meta({ id: 'EvidenceList' });

export type EvidenceList = z.infer<typeof evidenceListSchema>;

// --- Recipient access (custody spec §10; arch §9.3; HAND-006, PD-12; P6-07) --------------------------------------

/**
 * `POST /recipient/{token}/otp` (custody spec §10.2): `{}` sends a WhatsApp code to the recipient phone (202);
 * `{ code }` verifies it and sets the recipient session cookie (200).
 */
export const recipientOtpSchema = z
  .object({
    code: z
      .string()
      .regex(/^\d{6}$/, { error: 'must be 6 digits' })
      .optional(),
  })
  .strict()
  .meta({ id: 'RecipientOtpRequest' });

export type RecipientOtpRequest = z.infer<typeof recipientOtpSchema>;

/** `202` of the first call: the code went to the recipient's WhatsApp; the number itself is never returned. */
export const recipientOtpSentSchema = z
  .object({
    sent: z.literal(true),
    resendAfterSeconds: z.int().nonnegative(),
    /** The last four digits only, e.g. `••••1234`. */
    maskedPhone: z.string(),
  })
  .meta({ id: 'RecipientOtpSent' });

export type RecipientOtpSent = z.infer<typeof recipientOtpSentSchema>;

/** `200` of the second call; the session is the `gp_rs` cookie (never in the body). */
export const recipientOtpVerifiedSchema = z
  .object({ state: z.literal('READY') })
  .meta({ id: 'RecipientOtpVerified' });

export type RecipientOtpVerified = z.infer<typeof recipientOtpVerifiedSchema>;

/**
 * `GET /recipient/{token}` (custody spec §10.3): `UNAVAILABLE` (unknown or expired link), `OTP_REQUIRED` (with the
 * privacy notice version) or `READY` with the delivery. Never the sender's phone or surname, the traveler's surname,
 * the PNR or a code.
 */
export const recipientViewSchema = z
  .object({
    state: z.enum(RECIPIENT_VIEW_STATES),
    privacyNoticeVersion: z.string().optional(),
    delivery: z
      .object({
        status: z.enum(DELIVERY_STATUSES),
        stage: z.object({
          revealed: z.boolean(),
          expectedArrivalAt: z.iso.datetime(),
          stopName: z.string(),
          stopTime: z.iso.datetime().nullable(),
        }),
        seat: z
          .object({
            coach: z.string().nullable(),
            seat: z.string().nullable(),
            seatPosition: z.string().nullable(),
          })
          .optional(),
        meetingPoint: z.object({ placeName: z.string() }).optional(),
        codAmountPaise: z.int().positive().optional(),
        cashConfirmedAt: z.iso.datetime().nullable().optional(),
        deliveredAt: z.iso.datetime().nullable(),
        deliveryPhotoUrl: z.string().optional(),
        /** When a `NOT_DELIVERED` report is accepted (delivery deadline + `CFG-LOST-CLAIM-GRACE`). */
        lostClaimFrom: z.iso.datetime(),
      })
      .optional(),
    sender: z.object({ firstName: z.string().nullable() }).optional(),
  })
  .meta({ id: 'RecipientView' });

export type RecipientView = z.infer<typeof recipientViewSchema>;

/** `POST /recipient/{token}/handover-claim` (custody spec §7.2, §14; PD-27): the DELIVERY stage only. */
export const recipientHandoverClaimSchema = z
  .object({ claimedAt: z.iso.datetime().optional() })
  .strict()
  .meta({ id: 'RecipientHandoverClaimRequest' });

export type RecipientHandoverClaimRequest = z.infer<typeof recipientHandoverClaimSchema>;

/** `POST /recipient/{token}/report` (custody spec §10.6; DISP-001, SUP-001). */
export const recipientReportSchema = z
  .object({
    type: z.enum(RECIPIENT_REPORT_TYPES),
    description: z
      .string()
      .trim()
      .min(RECIPIENT_REPORT_DESCRIPTION_LENGTH.min)
      .max(RECIPIENT_REPORT_DESCRIPTION_LENGTH.max),
    claimedAmountPaise: z.int().positive().max(100_000_000).optional(),
  })
  .strict()
  .meta({ id: 'RecipientReportRequest' });

export type RecipientReportRequest = z.infer<typeof recipientReportSchema>;

export const recipientReportResultSchema = z
  .object({ reportId: z.uuid() })
  .meta({ id: 'RecipientReportResult' });

export type RecipientReportResult = z.infer<typeof recipientReportResultSchema>;

/**
 * `GET /deliveries/{id}` (custody spec §12.2, §14; HAND-001/005; P6-09a, for the P6-09 handover screens): the delivery
 * as a party (sender or traveler) sees it; not a party → `NOT_FOUND`; serves SUSPENDED accounts. Parties by first
 * name only; the seat (coach, seat, position) only for the counterparty after the stage's reveal (logged
 * `SEAT_REVEAL`); never a code (codes: `GET …/codes/{stage}`), phone, surname or PNR. `clientConfig` carries the live
 * values the camera and the photo queue use (`CFG-PHOTO-MAX-KB`, `CFG-UPLOAD-RETRY-MINUTES`; the server still
 * enforces its own).
 */
export const deliveryViewSchema = z
  .object({
    deliveryId: z.uuid(),
    bookingId: z.uuid(),
    shortCode: z.string(),
    role: z.enum(['SENDER', 'TRAVELER']),
    status: z.enum(DELIVERY_STATUSES),
    paymentMethod: z.enum(PAYMENT_METHODS),
    tripId: z.uuid(),
    tripMode: z.enum(TRAVEL_MODES),
    expectedArrivalAt: z.iso.datetime(),
    terminalAt: z.iso.datetime().nullable(),
    sender: z.object({ firstName: z.string().nullable() }),
    traveler: z.object({ firstName: z.string().nullable() }),
    stages: z.array(
      z.object({
        stage: z.enum(HANDOVER_STAGES),
        round: z.int(),
        stopId: z.uuid(),
        stopName: z.string(),
        /** The stop's estimated, else scheduled, time. */
        stopTime: z.iso.datetime().nullable(),
        windowStartsAt: z.iso.datetime(),
        syncDueAt: z.iso.datetime(),
        /** When the seat or meeting point is revealed to the counterparty (`CFG-SEAT-REVEAL-LEAD`). */
        revealAt: z.iso.datetime(),
        revealed: z.boolean(),
        approach30At: z.iso.datetime().nullable(),
        arrivedAt: z.iso.datetime().nullable(),
        verifiedAt: z.iso.datetime().nullable(),
        /** The earliest handover claim ("Handed over — waiting for network"), PD-27. */
        claimedAt: z.iso.datetime().nullable(),
        locked: z.boolean(),
        attemptsLeft: z.int().min(0),
        regenerationsLeft: z.int().min(0),
        /** A pending-sync report holds the stage (custody OP-11). */
        reportPending: z.boolean(),
      }),
    ),
    /** Present only for the sender after the reveal of a live PICKUP / RETURN round (absent otherwise). */
    seat: z
      .object({
        stage: z.enum(HANDOVER_STAGES),
        coach: z.string().nullable(),
        seat: z.string().nullable(),
        seatPosition: z.string().nullable(),
      })
      .optional(),
    pendingReports: z.array(
      z.object({
        id: z.uuid(),
        stage: z.enum(PENDING_REPORT_STAGES),
        type: z.enum(PENDING_REPORT_TYPES),
        status: z.enum(PENDING_REPORT_STATUSES),
        reportedAt: z.iso.datetime(),
        applyAt: z.iso.datetime(),
      }),
    ),
    cashConfirmation: z
      .object({
        stage: z.enum(['PICKUP', 'DELIVERY']),
        /** The cash to collect: the booking price (P6-09: "Cash ₹X received", "Pay ₹X cash to {name}"). */
        amountPaise: z.int().positive(),
        confirmedAt: z.iso.datetime().nullable(),
      })
      .nullable(),
    evidence: z.array(
      z.object({
        stage: z.enum(EVIDENCE_STAGES),
        status: z.enum(EVIDENCE_STATUSES),
        count: z.int().min(0),
      }),
    ),
    clientConfig: z.object({
      photoMaxKb: z.int().positive(),
      uploadRetryMinutes: z.int().positive(),
    }),
  })
  .meta({ id: 'DeliveryView' });

export type DeliveryViewResponse = z.infer<typeof deliveryViewSchema>;

/** Badges of a row of `GET /trips/{id}/handovers` (custody spec §12.2; App Flow §6.6 "pending-sync badges and claims"). */
export const TRIP_HANDOVER_BADGES = [
  /** Unverified past the stage's sync deadline (`sync_due_at`). */
  'SYNC_OVERDUE',
  /** A pending-sync report holds the stage (custody OP-11). */
  'REPORT_PENDING',
  /** A "Handed over — waiting for network" claim and no verification yet (PD-27). */
  'CLAIMED',
  /** Code entry locked (`CFG-HANDOVER-CODE-MAX-ATTEMPTS`); the counterparty gets new codes. */
  'LOCKED',
] as const;
export type TripHandoverBadge = (typeof TRIP_HANDOVER_BADGES)[number];

/**
 * `GET /trips/{id}/handovers` (custody spec §12.2, §14; HAND-001/002; P6-09): the traveler's day of travel — one row
 * per delivery and stage (the latest round), by stop and time, with the sender's first name, the booking code, the cash
 * to collect and the badges. Only the trip's traveler (anyone else → `NOT_FOUND`); serves SUSPENDED (a suspended
 * traveler still hands over what they carry, BR-41). Never a code, phone, surname, seat or PNR; no-store.
 */
export const tripHandoversSchema = z
  .object({
    tripId: z.uuid(),
    tripMode: z.enum(TRAVEL_MODES),
    items: z.array(
      z.object({
        deliveryId: z.uuid(),
        bookingId: z.uuid(),
        shortCode: z.string(),
        deliveryStatus: z.enum(DELIVERY_STATUSES),
        paymentMethod: z.enum(PAYMENT_METHODS),
        /** The cash to collect at this stage (cash at pickup: PICKUP; COD: DELIVERY), else null. */
        cashAmountPaise: z.int().positive().nullable(),
        sender: z.object({ firstName: z.string().nullable() }),
        stage: z.enum(HANDOVER_STAGES),
        round: z.int(),
        /** The stage is the delivery's current one (PICKUP while PENDING_PICKUP, DELIVERY while IN_TRANSIT, …). */
        live: z.boolean(),
        stopId: z.uuid(),
        stopName: z.string(),
        /** The stop's estimated, else scheduled, time. */
        stopTime: z.iso.datetime().nullable(),
        windowStartsAt: z.iso.datetime(),
        syncDueAt: z.iso.datetime(),
        approach30At: z.iso.datetime().nullable(),
        arrivedAt: z.iso.datetime().nullable(),
        verifiedAt: z.iso.datetime().nullable(),
        claimedAt: z.iso.datetime().nullable(),
        badges: z.array(z.enum(TRIP_HANDOVER_BADGES)),
      }),
    ),
  })
  .meta({ id: 'TripHandovers' });

export type TripHandoversResponse = z.infer<typeof tripHandoversSchema>;

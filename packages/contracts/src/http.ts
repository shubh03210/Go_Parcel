// HTTP response schemas shared by the API's OpenAPI document and the generated client (P1-23;
// architecture §9, TRD §3.2). Every endpoint's request and response body is a Zod schema here; nestjs-zod
// turns them into OpenAPI, and packages/api-client generates its types from that document.
import { z } from 'zod';
import { LANGUAGES } from './access.js';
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

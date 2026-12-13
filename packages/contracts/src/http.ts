// HTTP response schemas shared by the API's OpenAPI document and the generated client (P1-23;
// architecture §9, TRD §3.2). Every endpoint's request and response body is a Zod schema here; nestjs-zod
// turns them into OpenAPI, and packages/api-client generates its types from that document.
import { z } from 'zod';
import { APP_STAGES } from './env.js';
import { ERROR_CODES, type ErrorCode } from './errors.js';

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

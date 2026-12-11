// Raw request bodies for provider webhooks (TRD §3.4: "raw body on /api/v1/webhooks/*"; platform spec §14.8).
// A signature is computed over the exact bytes, so these routes read the body themselves, before Nest's JSON
// parser (which then sees a finished request and skips it). Limit 1 MB.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { DomainError } from '../errors/domain-error.js';
import { toProblem } from '../errors/problem.js';

export const WEBHOOKS_PATH = '/api/v1/webhooks';
export const WEBHOOK_BODY_LIMIT_BYTES = 1024 * 1024;

export type RequestWithRawBody = IncomingMessage & { rawBody?: Buffer };

/** Middleware that stores a POST body as `req.rawBody` (Buffer), refusing bodies over the limit with 400. */
export function rawBodyMiddleware(limit = WEBHOOK_BODY_LIMIT_BYTES) {
  return (req: RequestWithRawBody, res: ServerResponse, next: (error?: unknown) => void): void => {
    if (req.method !== 'POST') {
      next();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    let settled = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) tooLarge = true;
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (tooLarge) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/problem+json');
        res.end(JSON.stringify(toProblem(new DomainError('VALIDATION_FAILED'), undefined)));
        return;
      }
      req.rawBody = Buffer.concat(chunks);
      next();
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      next(error);
    });
  };
}

/** Installs the raw-body reader on `/api/v1/webhooks/*`. Call before `app.init()` / `app.listen()`. */
export function captureWebhookRawBody(app: INestApplication): void {
  app.use(WEBHOOKS_PATH, rawBodyMiddleware());
}

// Request id (platform spec §3.3; TRD §3.7): `X-Request-Id` from the caller is kept only if it is a UUID;
// otherwise a UUIDv7 is generated. It is echoed on every response, including errors.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { RequestContext } from './request-context.js';

export const REQUEST_ID_HEADER = 'X-Request-Id';

/** The request object carries the id too, for code that runs outside the async context (error filter). */
export type RequestWithId = IncomingMessage & { requestId?: string };

export function requestIdFrom(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  return value !== undefined && isUuid(value) ? value.toLowerCase() : uuidv7();
}

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: RequestWithId, res: ServerResponse, next: () => void): void {
    const requestId = requestIdFrom(req.headers['x-request-id']);
    req.requestId = requestId;
    res.setHeader(REQUEST_ID_HEADER, requestId);
    // Never reveal the framework (platform spec §9.4); Express adds this before any middleware runs.
    res.removeHeader('X-Powered-By');
    RequestContext.run({ requestId }, next);
  }
}

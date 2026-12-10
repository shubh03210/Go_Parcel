import type { ServerResponse } from 'node:http';
import { type ArgumentsHost, Catch, type ExceptionFilter, Logger } from '@nestjs/common';
import { reportError } from '../logging/sentry.js';
import type { RequestWithId } from '../request/request-id.js';
import { toProblem } from './problem.js';
import { StoredResponse } from './stored-response.js';

export const IDEMPOTENT_REPLAYED_HEADER = 'Idempotent-Replayed';

/**
 * Global filter of the HTTP process: every error leaves as problem+json with the request id. 5xx causes are
 * logged and reported to Sentry; request bodies are never logged. Stored idempotent responses are written as
 * they were stored.
 */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<RequestWithId>();
    const res = http.getResponse<ServerResponse>();
    if (res.headersSent) {
      res.end();
      return;
    }
    if (exception instanceof StoredResponse) {
      res.statusCode = exception.status;
      if (exception.body !== '') {
        res.setHeader(
          'Content-Type',
          exception.status >= 400 ? 'application/problem+json' : 'application/json; charset=utf-8',
        );
      }
      if (exception.replayed) res.setHeader(IDEMPOTENT_REPLAYED_HEADER, 'true');
      res.end(exception.body);
      return;
    }
    const problem = toProblem(exception, req.requestId);
    if (problem.status >= 500) {
      const cause = exception instanceof Error ? (exception.stack ?? exception.name) : 'non-error';
      this.logger.error(`${problem.code} request ${String(problem.requestId)}: ${cause}`);
      reportError(exception, { code: problem.code });
    }
    res.statusCode = problem.status;
    res.setHeader('Content-Type', 'application/problem+json');
    // 429 carries Retry-After from the rate limiter (platform spec §7.5).
    const retryAfter = (problem as { retryAfterSeconds?: unknown }).retryAfterSeconds;
    if (problem.code === 'RATE_LIMITED' && typeof retryAfter === 'number') {
      res.setHeader('Retry-After', String(retryAfter));
    }
    res.end(JSON.stringify(problem));
  }
}

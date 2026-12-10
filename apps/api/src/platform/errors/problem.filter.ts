import type { ServerResponse } from 'node:http';
import { type ArgumentsHost, Catch, type ExceptionFilter, Logger } from '@nestjs/common';
import type { RequestWithId } from '../request/request-id.js';
import { toProblem } from './problem.js';

/**
 * Global filter of the HTTP process: every error leaves as problem+json with the request id. 5xx causes are
 * logged (Sentry from P1-16); request bodies are never logged.
 */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<RequestWithId>();
    const res = http.getResponse<ServerResponse>();
    const problem = toProblem(exception, req.requestId);
    if (problem.status >= 500) {
      const cause = exception instanceof Error ? (exception.stack ?? exception.name) : 'non-error';
      this.logger.error(`${problem.code} request ${String(problem.requestId)}: ${cause}`);
    }
    if (res.headersSent) {
      res.end();
      return;
    }
    res.statusCode = problem.status;
    res.setHeader('Content-Type', 'application/problem+json');
    res.end(JSON.stringify(problem));
  }
}

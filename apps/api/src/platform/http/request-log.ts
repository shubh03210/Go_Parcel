// One log line and two metrics per request (platform spec §9.1, §9.3): method, route pattern, status and
// duration; never the body, query string or headers. Health checks are not logged or measured.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import { Metrics } from '../metrics/metrics.js';
import type { RequestWithId } from '../request/request-id.js';
import { forwardedForCount } from './trust-proxy.js';

export const HEALTH_PATHS = new Set(['/healthz', '/readyz']);

/** Express sets `route` on the request once a handler matched; its path is the pattern, not the URL. */
type RoutedRequest = RequestWithId & {
  route?: { path?: unknown };
  baseUrl?: string;
  originalUrl?: string;
};

/** Nest answers unknown routes from a catch-all; they share one dimension value. */
const CATCH_ALL = /^\/?(\*|\{\*[^}]*\})$/;

export function routeOf(req: RoutedRequest): string {
  const pattern = req.route?.path;
  if (typeof pattern !== 'string' || CATCH_ALL.test(pattern)) return 'unmatched';
  return `${req.baseUrl ?? ''}${pattern}`;
}

const statusClass = (status: number): string => `${String(Math.floor(status / 100))}xx`;

@Injectable()
export class RequestLogMiddleware implements NestMiddleware {
  private readonly logger = new Logger('Http');

  constructor(private readonly metrics: Metrics) {}

  use(req: IncomingMessage, res: ServerResponse, next: () => void): void {
    const routed = req as RoutedRequest;
    const path = (routed.originalUrl ?? req.url ?? '').split('?')[0] ?? '';
    if (HEALTH_PATHS.has(path)) {
      next();
      return;
    }
    const started = performance.now();
    res.once('finish', () => {
      const ms = Math.round(performance.now() - started);
      const route = routeOf(routed);
      const dimensions = { route, statusClass: statusClass(res.statusCode) };
      this.metrics.emit('http.latency_ms', ms, 'Milliseconds', dimensions);
      if (res.statusCode >= 400) this.metrics.emit('http.errors', 1, 'Count', dimensions);
      this.logger.log({
        msg: 'request',
        requestId: routed.requestId,
        method: req.method,
        route,
        status: res.statusCode,
        ms,
      });
      // LOG_LEVEL=debug only: how many X-Forwarded-For entries arrived (a count, never an address), to
      // calibrate TRUST_PROXY_HOPS on a new hosting setup (architecture §9.4).
      this.logger.debug({
        msg: 'forwarded',
        requestId: routed.requestId,
        forwardedFor: forwardedForCount(req.headers['x-forwarded-for']),
      });
    });
    next();
  }
}

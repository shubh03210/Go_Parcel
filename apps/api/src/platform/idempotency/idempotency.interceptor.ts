import type { IncomingHttpHeaders } from 'node:http';
import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Observable, from, lastValueFrom } from 'rxjs';
import { validate as isUuid } from 'uuid';
import { DomainError } from '../errors/domain-error.js';
import { RequestContext } from '../request/request-context.js';
import { IDEMPOTENCY_EXEMPT } from './idempotency.decorator.js';
import { Idempotency } from './idempotency.js';
import { requestHash } from './request-hash.js';

// Nest's metadata key for @HttpCode (not exported from @nestjs/common's public entry point).
const HTTP_CODE_METADATA = '__httpCode__';

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface HttpRequest {
  readonly method: string;
  readonly headers: IncomingHttpHeaders;
  readonly route?: { readonly path?: unknown };
  readonly params?: unknown;
  readonly query?: unknown;
  readonly body?: unknown;
  readonly requestId?: string;
}

/** Applies the idempotency algorithm to every mutation that is not exempt (platform spec §4.1). */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly idempotency: Idempotency,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<HttpRequest>();
    if (!MUTATING.has(req.method)) return next.handle();
    const handler = context.getHandler();
    const exempt = this.reflector.getAllAndOverride<string | undefined>(IDEMPOTENCY_EXEMPT, [
      handler,
      context.getClass(),
    ]);
    if (exempt !== undefined) return next.handle();

    const raw = req.headers['idempotency-key'];
    const key = Array.isArray(raw) ? undefined : raw;
    if (key === undefined || !isUuid(key)) throw new DomainError('IDEMPOTENCY_KEY_REQUIRED');
    const actor = RequestContext.actor();
    if (actor === undefined) throw new DomainError('UNAUTHENTICATED');

    const routeTemplate =
      typeof req.route?.path === 'string'
        ? req.route.path
        : `${context.getClass().name}.${handler.name}`;
    const successStatus =
      this.reflector.get<number | undefined>(HTTP_CODE_METADATA, handler) ??
      (req.method === 'POST' ? 201 : 200);

    return from(
      this.idempotency.run(
        {
          actor,
          key: key.toLowerCase(),
          hash: requestHash({
            method: req.method,
            routeTemplate,
            params: req.params,
            query: req.query,
            body: req.body,
          }),
          successStatus,
          requestId: req.requestId,
        },
        () => lastValueFrom(next.handle(), { defaultValue: undefined }),
      ),
    );
  }
}

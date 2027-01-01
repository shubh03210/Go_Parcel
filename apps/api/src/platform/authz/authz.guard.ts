// Global guard of the HTTP process (platform spec §7.4–§7.5; PRD ADMIN common AC 1; NFR-SEC-05). In order:
// 1. the route's access rule (none → refused); 2. the actor from the ActorResolver (none → 401) — for `@Recipient()`
//    routes from the RecipientResolver when one is installed (an unknown or expired link → 404, the generic answer);
// 3. the rule (wrong actor type or staff role → 403, staff refusals audited as AUTHZ_DENIED);
// 4. the generic write limit for every mutation (429 with Retry-After).
// Guards run before interceptors, so idempotency always sees the resolved actor.
import type { IncomingMessage } from 'node:http';
import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { roleMayRun, WRITE_RATE_LIMIT } from '@goparcel/contracts';
import { Audit } from '../audit/audit.js';
import { DomainError } from '../errors/domain-error.js';
import { RateLimiter } from '../rate-limit/rate-limit.js';
import { RequestContext } from '../request/request-context.js';
import { ACCESS_RULE, type AccessRule } from './access.decorators.js';
import { ActorResolver, RecipientResolver } from './actor-resolver.js';

const MUTATIONS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

@Injectable()
export class AuthzGuard implements CanActivate {
  private readonly logger = new Logger('Authz');

  constructor(
    private readonly reflector: Reflector,
    private readonly resolver: ActorResolver,
    private readonly audit: Audit,
    private readonly rateLimiter: RateLimiter,
    @Optional() private readonly recipients?: RecipientResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_RULE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (rule === undefined) {
      this.logger.error(
        `${context.getClass().name}.${context.getHandler().name} has no access decorator; refused`,
      );
      throw new DomainError('FORBIDDEN');
    }
    if (rule.kind === 'PUBLIC') return true;

    const req = context.switchToHttp().getRequest<IncomingMessage>();
    if (rule.kind === 'ACTOR' && rule.type === 'RECIPIENT' && this.recipients !== undefined) {
      const recipient = await this.recipients.resolve(req);
      if (recipient === null) {
        if (rule.optional === true) return true;
        throw new DomainError('NOT_FOUND');
      }
      RequestContext.setActor(recipient);
      await this.writeLimit(req, recipient);
      return true;
    }
    const actor = await this.resolver.resolve(req);
    if (actor === null) throw new DomainError('UNAUTHENTICATED');
    RequestContext.setActor(actor);

    if (rule.kind === 'STAFF') {
      if (actor.type !== 'STAFF' || !roleMayRun(actor.roles ?? [], rule.command)) {
        await this.audit.recordDenied(actor, rule.command);
        throw new DomainError('FORBIDDEN');
      }
    } else if (rule.kind === 'STAFF_SESSION') {
      if (actor.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    } else if (actor.type !== rule.type) {
      throw new DomainError('FORBIDDEN');
    }

    await this.writeLimit(req, actor);
    return true;
  }

  /** The generic write limit of every mutation, per actor. */
  private async writeLimit(
    req: IncomingMessage,
    actor: { readonly type: string; readonly id: string },
  ): Promise<void> {
    if (MUTATIONS.has(req.method ?? '')) {
      await this.rateLimiter.take(`write:${actor.type}:${actor.id}`, WRITE_RATE_LIMIT);
    }
  }
}

// Account-status guard on user routes (access spec §11.3; AUTH-002; arch §8.1). Runs after the kernel `authz`
// guard (global guards run before controller guards), on the account status the ActorResolver read with the
// session. Every user route serves ACTIVE and RESTRICTED; a route also serves SUSPENDED or PENDING_DELETION only
// when it says so with @ServesAccountStatus. Other statuses: SUSPENDED → 403 ACCOUNT_SUSPENDED;
// PENDING_DELETION → 403 FORBIDDEN (arch §8.1; its routes arrive with P9-06).
//
// Use: `@UseGuards(AccountStatusGuard)` on a controller with user routes, and `@ServesAccountStatus(...)` on the
// routes that serve more than the default.
import type { IncomingMessage } from 'node:http';
import type { UserStatus } from '@goparcel/contracts';
import { type CanActivate, type ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DomainError } from '../../../platform/errors/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { resolvedSessionOf } from '../application/access-actor-resolver.js';

export const ACCOUNT_STATUSES_SERVED = 'goparcel:account-statuses-served';

/** Statuses every user route serves (§11.3). */
export const DEFAULT_SERVED_STATUSES: readonly UserStatus[] = ['ACTIVE', 'RESTRICTED'];

/** The route also serves these statuses (§11.3), e.g. `@ServesAccountStatus('SUSPENDED')`. */
export const ServesAccountStatus = (
  ...statuses: readonly Exclude<UserStatus, 'ACTIVE' | 'RESTRICTED' | 'DELETED'>[]
): MethodDecorator & ClassDecorator =>
  SetMetadata(ACCOUNT_STATUSES_SERVED, [...DEFAULT_SERVED_STATUSES, ...statuses]);

@Injectable()
export class AccountStatusGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    // Public routes and non-user actors are not this guard's business.
    if (RequestContext.actor()?.type !== 'USER') return true;
    const served =
      this.reflector.getAllAndOverride<readonly UserStatus[] | undefined>(ACCOUNT_STATUSES_SERVED, [
        context.getHandler(),
        context.getClass(),
      ]) ?? DEFAULT_SERVED_STATUSES;
    const status = resolvedSessionOf(context.switchToHttp().getRequest<IncomingMessage>())?.status;
    if (status === undefined) throw new DomainError('UNAUTHENTICATED');
    if (served.includes(status)) return true;
    if (status === 'SUSPENDED') throw new DomainError('ACCOUNT_SUSPENDED');
    throw new DomainError('FORBIDDEN');
  }
}

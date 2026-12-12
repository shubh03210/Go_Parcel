// Rules of the restriction model (access spec §3.1, §3.2, §10; arch §8.1; PD-58), free of I/O so unit tests cover
// them: who may open and lift each reason, and what an eligibility check answers for each account status.
import {
  type Actor,
  RESTRICTION_ACTORS,
  RESTRICTION_REASONS,
  type RestrictionReason,
  roleMayRun,
  type StaffCommandName,
  USER_STATUSES,
} from '@goparcel/contracts';
import { DomainError } from '../../../platform/errors/index.js';

/** State-event cause of RESTRICTED → ACTIVE when the last open row is lifted (§3.1, §10). */
export const RESTRICTION_LIFTED_CAUSE = 'RESTRICTION_LIFTED';

export function assertRestrictionReason(reason: string): asserts reason is RestrictionReason {
  if (!(RESTRICTION_REASONS as readonly string[]).includes(reason)) {
    throw new Error(`${reason} is not a restriction reason`);
  }
}

/**
 * `access.restrict` (§3.2): the actor type must open the reason, and a staff actor must hold a role of
 * `USER_RESTRICT` (OPS, SENIOR_ADMIN); anything else → `FORBIDDEN`.
 */
export function requireMayOpen(reason: RestrictionReason, actor: Actor): void {
  const openers: readonly string[] = RESTRICTION_ACTORS[reason].open;
  if (!openers.includes(actor.type)) throw new DomainError('FORBIDDEN');
  requireStaffRole(actor, 'USER_RESTRICT');
}

/**
 * `access.liftRestriction` (§3.2): a staff actor must hold a role of `USER_LIFT_RESTRICTION` (OPS,
 * SENIOR_ADMIN); staff lifting `DUES` → `RESTRICTION_NOT_LIFTABLE` (PD-58); any other actor type the reason does
 * not allow → `FORBIDDEN`.
 */
export function requireMayLift(reason: RestrictionReason, actor: Actor): void {
  if (actor.type !== 'SYSTEM' && actor.type !== 'STAFF') throw new DomainError('FORBIDDEN');
  requireStaffRole(actor, 'USER_LIFT_RESTRICTION');
  const lifters: readonly string[] = RESTRICTION_ACTORS[reason].lift;
  if (lifters.includes(actor.type)) return;
  if (reason === 'DUES') throw new DomainError('RESTRICTION_NOT_LIFTABLE');
  throw new DomainError('FORBIDDEN');
}

function requireStaffRole(actor: Actor, command: StaffCommandName): void {
  if (actor.type === 'STAFF' && !roleMayRun(actor.roles ?? [], command)) {
    throw new DomainError('FORBIDDEN');
  }
}

/**
 * `access.requireActive` (§10, §12; AUTH-005 AC 3): ACTIVE passes; RESTRICTED → `ACCOUNT_RESTRICTED` with every
 * open reason (banner order, as `GET /me`); SUSPENDED → `ACCOUNT_SUSPENDED`; PENDING_DELETION → `FORBIDDEN`
 * (arch §8.1); DELETED or unknown → `NOT_FOUND`.
 */
export function requireActiveStatus(
  status: string | undefined,
  openReasons: readonly RestrictionReason[],
): void {
  switch (status) {
    case 'ACTIVE':
      return;
    case 'RESTRICTED':
      throw new DomainError('ACCOUNT_RESTRICTED', { restrictionReasons: [...openReasons] });
    case 'SUSPENDED':
      throw new DomainError('ACCOUNT_SUSPENDED');
    case 'PENDING_DELETION':
      throw new DomainError('FORBIDDEN');
    case 'DELETED':
    case undefined:
      throw new DomainError('NOT_FOUND');
    default:
      throw new Error(`idn_user.status ${status} is not one of ${USER_STATUSES.join(', ')}`);
  }
}

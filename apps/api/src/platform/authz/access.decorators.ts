// Route access decorators (platform spec §7.4). Every route declares exactly one; a route without one is
// refused, so forgetting the decorator can never open an endpoint.
import { SetMetadata } from '@nestjs/common';
import {
  type ActorType,
  STAFF_COMMANDS,
  type StaffCommandName,
  type StaffRole,
} from '@goparcel/contracts';

export type AccessRule =
  | { readonly kind: 'PUBLIC' }
  | {
      readonly kind: 'ACTOR';
      readonly type: Exclude<ActorType, 'STAFF' | 'PROVIDER'>;
      /** RECIPIENT only: an unresolved link reaches the handler with no actor (the generic `GET` page). */
      readonly optional?: boolean;
    }
  | { readonly kind: 'STAFF_SESSION' }
  | {
      readonly kind: 'STAFF';
      readonly command: StaffCommandName;
      readonly roles: readonly StaffRole[];
    };

export const ACCESS_RULE = 'goparcel:access-rule';

const rule = (value: AccessRule): MethodDecorator & ClassDecorator =>
  SetMetadata(ACCESS_RULE, value);

/**
 * No sign-in. Only health, meta and provider-webhook routes (webhooks verify their own signature), and the
 * access auth routes listed in the access specification §11 (platform spec §7.4; access spec OP-1).
 */
export const Public = (): MethodDecorator & ClassDecorator => rule({ kind: 'PUBLIC' });

/** A signed-in user (sender or traveler). */
export const User = (): MethodDecorator & ClassDecorator => rule({ kind: 'ACTOR', type: 'USER' });

/**
 * A recipient holding a valid delivery link (custody spec §10; arch §9.3), resolved by the `RecipientResolver` port
 * when one is installed: an unknown or expired link → `404 NOT_FOUND` (the generic answer), or, with
 * `{ optional: true }`, the handler runs with no actor (`GET /recipient/{token}` answers `UNAVAILABLE`).
 */
export const Recipient = (options: { optional?: boolean } = {}): MethodDecorator & ClassDecorator =>
  rule({
    kind: 'ACTOR',
    type: 'RECIPIENT',
    ...(options.optional === true ? { optional: true } : {}),
  });

/** Internal system calls. */
export const System = (): MethodDecorator & ClassDecorator =>
  rule({ kind: 'ACTOR', type: 'SYSTEM' });

/**
 * A staff command. The permitted roles come from the permission map in contracts (architecture §10.1), so a
 * route names the command and the PRD §3.5 row decides who may run it; a refusal is audited as AUTHZ_DENIED.
 */
export const Staff = (command: StaffCommandName): MethodDecorator & ClassDecorator =>
  rule({ kind: 'STAFF', command, roles: STAFF_COMMANDS[command].roles });

/**
 * Any signed-in, active staff member, with no command, no role check and no audit (platform spec §7.4; access spec
 * OP-2): routes such as `GET /admin/me` and staff logout, and routes whose use case checks roles itself.
 */
export const StaffSession = (): MethodDecorator & ClassDecorator => rule({ kind: 'STAFF_SESSION' });

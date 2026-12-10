// Test stand-in for access (P2): the actor comes from the `x-test-actor` header as
// `<TYPE>:<id>[:ROLE,ROLE]`, e.g. `STAFF:0193…:OPS,FINANCE`. Never used outside tests.
import type { IncomingMessage } from 'node:http';
import {
  ACTOR_TYPES,
  type Actor,
  type ActorType,
  STAFF_ROLES,
  type StaffRole,
} from '@goparcel/contracts';
import { ActorResolver } from '../../src/platform/authz/index.js';

export const TEST_ACTOR_HEADER = 'x-test-actor';

export const actorHeader = (actor: Actor): string =>
  [actor.type, actor.id, ...(actor.roles === undefined ? [] : [actor.roles.join(',')])].join(':');

export class TestActorResolver extends ActorResolver {
  resolve(req: IncomingMessage): Promise<Actor | null> {
    const raw = req.headers[TEST_ACTOR_HEADER];
    if (typeof raw !== 'string') return Promise.resolve(null);
    const [type, id, roles] = raw.split(':');
    if (!ACTOR_TYPES.includes(type as ActorType) || id === undefined) return Promise.resolve(null);
    const parsed = (roles ?? '')
      .split(',')
      .filter((r): r is StaffRole => (STAFF_ROLES as readonly string[]).includes(r));
    return Promise.resolve(
      type === 'STAFF' ? { type, id, roles: parsed } : { type: type as ActorType, id },
    );
  }
}

// Actor types (schema §1.2; platform spec §7.4). Every command and audit row names one actor.
import type { StaffRole } from './permissions.js';

export const ACTOR_TYPES = ['USER', 'STAFF', 'RECIPIENT', 'SYSTEM', 'PROVIDER'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

/** Who is acting: a user, staff member, recipient (id = delivery id), the system or a provider. */
export interface Actor {
  readonly type: ActorType;
  readonly id: string;
  /** STAFF only: active role grants (from the session; re-read on refresh, schema §5.7). */
  readonly roles?: readonly StaffRole[];
}

/** The SYSTEM actor's id (schema §1.3a). */
export const SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000000';

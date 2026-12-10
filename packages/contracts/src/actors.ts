// Actor types (schema §1.2; platform spec §7.4). Every command and audit row names one actor.

export const ACTOR_TYPES = ['USER', 'STAFF', 'RECIPIENT', 'SYSTEM', 'PROVIDER'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

/** Who is acting: a user, staff member, recipient (id = delivery id), the system or a provider. */
export interface Actor {
  readonly type: ActorType;
  readonly id: string;
}

/** The SYSTEM actor's id (schema §1.3a). */
export const SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000000';

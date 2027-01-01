// Port through which the kernel learns who is calling (platform spec §7.4). `access` implements it
// (`AccessActorResolver`, JWT with `jose`, P2-04); kernel tests use a header resolver
// (test/support/test-actor-resolver.ts).
import type { IncomingMessage } from 'node:http';
import type { Actor } from '@goparcel/contracts';

export abstract class ActorResolver {
  /** The authenticated actor, or null when the request carries no valid credentials. */
  abstract resolve(req: IncomingMessage): Promise<Actor | null>;
}

/** Resolves no one: only @Public() routes answer (kernel tests without sign-in). */
export class NoActorResolver extends ActorResolver {
  resolve(): Promise<Actor | null> {
    return Promise.resolve(null);
  }
}

/**
 * Port through which the kernel learns which delivery a recipient request is for (platform spec §7.4; custody spec
 * §10, §10.1; arch §9.3). `custody` implements it (`RecipientLinkResolver`, P6-07): the `{token}` of
 * `/api/v1/recipient/{token}/…` → the RECIPIENT actor (id = the delivery id), or null for an unknown or expired link.
 * Routes with `@Recipient()` use it instead of `ActorResolver`; the recipient session is checked by the route's own
 * guard (custody `RecipientSessionGuard`).
 */
export abstract class RecipientResolver {
  abstract resolve(req: IncomingMessage): Promise<Actor | null>;
}

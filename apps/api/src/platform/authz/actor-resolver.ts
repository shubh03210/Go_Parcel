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

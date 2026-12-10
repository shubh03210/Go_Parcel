// Port through which the kernel learns who is calling (platform spec §7.4). `access` implements it in P2
// (JWT with `jose`); until then the running app resolves no one, so only @Public() routes answer, and tests
// use a header resolver (test/support/test-actor-resolver.ts).
import type { IncomingMessage } from 'node:http';
import type { Actor } from '@goparcel/contracts';

export abstract class ActorResolver {
  /** The authenticated actor, or null when the request carries no valid credentials. */
  abstract resolve(req: IncomingMessage): Promise<Actor | null>;
}

/** The running app's resolver until access provides sessions (P2). */
export class NoActorResolver extends ActorResolver {
  resolve(): Promise<Actor | null> {
    return Promise.resolve(null);
  }
}

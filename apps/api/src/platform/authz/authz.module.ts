import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ActorResolver, NoActorResolver } from './actor-resolver.js';
import { AuthzGuard } from './authz.guard.js';

/**
 * HTTP process only. Installs the global AuthzGuard; needs the global Audit and RateLimiter providers.
 * `resolver` defaults to NoActorResolver until access provides sessions (P2).
 */
@Module({})
export class AuthzModule {
  static forRoot(options: { resolver?: ActorResolver } = {}): DynamicModule {
    return {
      module: AuthzModule,
      providers: [
        { provide: ActorResolver, useValue: options.resolver ?? new NoActorResolver() },
        { provide: APP_GUARD, useClass: AuthzGuard },
      ],
      exports: [ActorResolver],
    };
  }
}

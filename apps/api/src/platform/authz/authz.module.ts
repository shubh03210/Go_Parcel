import { type DynamicModule, Module, type ModuleMetadata, type Type } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ActorResolver, NoActorResolver } from './actor-resolver.js';
import { AuthzGuard } from './authz.guard.js';

export interface AuthzModuleOptions {
  /** A ready resolver instance (tests: the header resolver). */
  readonly resolver?: ActorResolver;
  /**
   * The resolver as an injectable class exported by one of `imports`: access's `AccessActorResolver` in the
   * running app (access spec §5.4). The kernel never imports a module itself; AppModule passes both.
   */
  readonly resolverClass?: Type<ActorResolver>;
  readonly imports?: ModuleMetadata['imports'];
}

/**
 * HTTP process only. Installs the global AuthzGuard; needs the global Audit and RateLimiter providers.
 * Without a resolver it uses NoActorResolver (only @Public() routes answer).
 */
@Module({})
export class AuthzModule {
  static forRoot(options: AuthzModuleOptions = {}): DynamicModule {
    const resolver =
      options.resolverClass !== undefined
        ? { provide: ActorResolver, useExisting: options.resolverClass }
        : { provide: ActorResolver, useValue: options.resolver ?? new NoActorResolver() };
    return {
      module: AuthzModule,
      imports: options.imports ?? [],
      providers: [resolver, { provide: APP_GUARD, useClass: AuthzGuard }],
      exports: [ActorResolver],
    };
  }
}

import { type DynamicModule, Module } from '@nestjs/common';
import { DuesPolicy, DuesPolicyHandler } from './application/dues-policy.js';

export interface DuesPolicyModuleOptions {
  /** The process's one `AccessModule.forRoot(...)` instance (`AccessAccounts.restrict` / `liftRestriction`). */
  readonly access: DynamicModule;
}

/**
 * The dues policy of `money` (money spec §11; P5-07a): `DuesPolicy` and the handler `money.dues-policy` on
 * `money.dues.changed`. A dynamic module beside the static `MoneyModule` (which other modules import as a class),
 * because it needs the access instance of the process. The worker imports it (handlers run there). Needs the global
 * kernel providers Db, Clock, Config and Metrics.
 */
@Module({})
export class DuesPolicyModule {
  static forRoot(options: DuesPolicyModuleOptions): DynamicModule {
    return {
      module: DuesPolicyModule,
      imports: [options.access],
      providers: [DuesPolicy, DuesPolicyHandler],
      exports: [DuesPolicy],
    };
  }
}

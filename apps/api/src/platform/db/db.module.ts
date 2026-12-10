import { type DynamicModule, Module } from '@nestjs/common';
import { Db, type DbConfig } from './db.js';

/** Provides the process-wide `Db` (one pool per process) to every module. */
@Module({})
export class DbModule {
  static forRoot(config: DbConfig): DynamicModule {
    return {
      module: DbModule,
      global: true,
      providers: [{ provide: Db, useFactory: () => new Db(config) }],
      exports: [Db],
    };
  }
}

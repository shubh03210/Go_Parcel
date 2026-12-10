import { type DynamicModule, Module } from '@nestjs/common';
import { Config, CONFIG_OPTIONS, type ConfigOptions } from './config.js';

/** Both processes. The HTTP process refreshes by expiry only; the worker also on the event (spec §5.6). */
@Module({})
export class ConfigModule {
  static forRoot(options: ConfigOptions): DynamicModule {
    return {
      module: ConfigModule,
      global: true,
      providers: [{ provide: CONFIG_OPTIONS, useValue: options }, Config],
      exports: [Config],
    };
  }
}

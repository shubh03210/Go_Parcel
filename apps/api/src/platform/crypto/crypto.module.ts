import { type DynamicModule, Module } from '@nestjs/common';
import { Clock } from '../clock/clock.js';
import { Crypto, type CryptoKeys } from './crypto.js';
import { ReencryptRegistry } from './reencrypt-registry.js';

/** Both processes. Keys come from the environment (see `cryptoKeysFromEnv`). */
@Module({})
export class CryptoModule {
  static forRoot(keys: CryptoKeys): DynamicModule {
    return {
      module: CryptoModule,
      global: true,
      providers: [
        { provide: Crypto, inject: [Clock], useFactory: (clock: Clock) => new Crypto(keys, clock) },
        ReencryptRegistry,
      ],
      exports: [Crypto, ReencryptRegistry],
    };
  }
}

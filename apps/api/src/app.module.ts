import { type DynamicModule, Module } from '@nestjs/common';
import type { AppStage } from '@goparcel/contracts';
import { AuditModule } from './platform/audit/index.js';
import { ClockModule } from './platform/clock/index.js';
import { ConfigModule } from './platform/config/index.js';
import { type CryptoKeys, CryptoModule } from './platform/crypto/index.js';
import { DbModule } from './platform/db/index.js';
import { PlatformHttpModule } from './platform/http/index.js';
import { IdempotencyModule } from './platform/idempotency/index.js';
import { OutboxModule } from './platform/outbox/index.js';
import { SweepModule } from './platform/sweep/index.js';
import { SwitchesModule } from './platform/switches/index.js';

export interface AppModuleConfig {
  /** api_rw connection string (architecture §10.6). */
  readonly databaseUrl: string;
  readonly dbPoolMax: number;
  /** APP_STAGE: in `pilot` the config startup check refuses missing keys (platform spec §6.2). */
  readonly appStage: AppStage;
  /** Key material from CRYPTO_LOCAL_KEKS, BLIND_INDEX_KEYS and OTP_PEPPER (platform spec §7.1). */
  readonly cryptoKeys: CryptoKeys;
}

/**
 * Root module of the HTTP process. Kernel providers (src/platform, architecture §6.4) and the nine
 * domain modules (src/modules, §6.1) are added by their own tasks. This process never imports pg-boss
 * (architecture §7.5, TRD §3.3); a lint rule enforces that from P1-02.
 */
@Module({})
export class AppModule {
  static forRoot(config: AppModuleConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ClockModule,
        PlatformHttpModule,
        DbModule.forRoot({ url: config.databaseUrl, poolMax: config.dbPoolMax }),
        OutboxModule,
        CryptoModule.forRoot(config.cryptoKeys),
        ConfigModule.forRoot({ stage: config.appStage }),
        AuditModule,
        SwitchesModule.forRoot(),
        IdempotencyModule,
        SweepModule,
      ],
    };
  }
}

// HTTP server entry point (architecture §5). Never starts pg-boss.
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { cryptoKeysFromEnv } from './platform/crypto/index.js';
import { filesConfigFromEnv } from './platform/files/index.js';
import { AppModule } from './app.module.js';
import { loadApiEnv } from './env.js';

async function bootstrap(): Promise<void> {
  const env = loadApiEnv();
  // Spike report §4b rule 3: log the pool sizes that count against the connection budget.
  Logger.log(
    `${env.APP_ENV}/${env.APP_STAGE}: db pool ${env.DB_POOL_MAX} + 1 LISTEN, role budget ${env.DB_ROLE_CONNECTION_BUDGET}`,
    'Config',
  );
  const app = await NestFactory.create(
    AppModule.forRoot({
      databaseUrl: env.DATABASE_URL,
      dbPoolMax: env.DB_POOL_MAX,
      appStage: env.APP_STAGE,
      cryptoKeys: cryptoKeysFromEnv(env),
      env: process.env,
      files: filesConfigFromEnv(env),
    }),
  );
  app.enableShutdownHooks();
  await app.listen(env.PORT, '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  // Startup refusals (config check, database unreachable) name what is wrong, never secret values.
  Logger.error(error instanceof Error ? error.message : String(error), 'Startup');
  process.exit(1);
});

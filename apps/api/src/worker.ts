// Worker entry point (architecture §5): outbox relay, sweepers, scheduled jobs, provider polling.
// Runs without an HTTP server. pg-boss starts here only.
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { paymentSettingsOf } from '@goparcel/contracts';
import { NestFactory } from '@nestjs/core';
import { cryptoKeysFromEnv } from './platform/crypto/index.js';
import { filesConfigFromEnv } from './platform/files/index.js';
import { messagingConfigFromEnv } from './platform/messaging/index.js';
import {
  createLogger,
  flushSentry,
  initSentry,
  PinoNestLogger,
  reportError,
} from './platform/logging/index.js';
import { loadWorkerEnv } from './env.js';
import { networkAdaptersFromEnv } from './modules/network/routes/infrastructure/adapters-from-env.js';
import { paymentProviderFromSettings } from './modules/money/payments/infrastructure/provider/provider-from-env.js';
import { WorkerModule } from './worker.module.js';

// JSON logs from the first line (platform spec §9.1); the level follows LOG_LEVEL once the env is read.
const pino = createLogger({ service: 'worker' });
const logger = new PinoNestLogger(pino);
Logger.overrideLogger(logger);

async function bootstrap(): Promise<void> {
  // Refuses to start when DB_POOL_MAX + PGBOSS_POOL_MAX exceeds the role budget (spike report §4b).
  const env = loadWorkerEnv();
  pino.level = env.LOG_LEVEL;
  initSentry({
    dsn: env.SENTRY_DSN,
    environment: env.APP_ENV,
    release: env.SENTRY_RELEASE ?? env.RENDER_GIT_COMMIT,
    service: 'worker',
  });
  Logger.log(
    `${env.APP_ENV}/${env.APP_STAGE}: db pool ${env.DB_POOL_MAX} + pg-boss ${env.PGBOSS_POOL_MAX}, role budget ${env.DB_ROLE_CONNECTION_BUDGET}`,
    'Config',
  );
  const app = await NestFactory.createApplicationContext(
    WorkerModule.forRoot({
      databaseUrl: env.WORKER_DATABASE_URL ?? env.DATABASE_URL,
      dbPoolMax: env.DB_POOL_MAX,
      pgBossPoolMax: env.PGBOSS_POOL_MAX,
      appStage: env.APP_STAGE,
      cryptoKeys: cryptoKeysFromEnv(env),
      env: process.env,
      files: filesConfigFromEnv(env),
      messaging: messagingConfigFromEnv(env),
      network: networkAdaptersFromEnv(env),
      payments: paymentProviderFromSettings(paymentSettingsOf(env)),
    }),
    { logger },
  );
  app.enableShutdownHooks();
  Logger.log('worker started', 'Worker');
  // Stay up until the platform stops the process; Nest closes the context on SIGTERM/SIGINT.
  await new Promise<void>((resolve) => {
    process.once('SIGTERM', resolve);
    process.once('SIGINT', resolve);
  });
}

bootstrap().catch(async (error: unknown) => {
  // Startup refusals (config check, database unreachable) name what is wrong, never secret values.
  Logger.error(error instanceof Error ? error.message : String(error), 'Startup');
  reportError(error, { phase: 'startup' });
  await flushSentry();
  pino.flush();
  process.exit(1);
});

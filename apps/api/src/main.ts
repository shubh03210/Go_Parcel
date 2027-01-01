// HTTP server entry point (architecture §5). Never starts pg-boss.
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { cryptoKeysFromEnv, LocalEd25519Signer } from './platform/crypto/index.js';
import {
  evidenceExportSigningKeyOf,
  jwtSigningKeysOf,
  paymentSettingsOf,
} from '@goparcel/contracts';
import { applyTrustProxy, buildOpenApiDocument, OpenApiDocument } from './platform/http/index.js';
import { filesConfigFromEnv } from './platform/files/index.js';
import { captureWebhookRawBody, messagingConfigFromEnv } from './platform/messaging/index.js';
import {
  createLogger,
  flushSentry,
  initSentry,
  PinoNestLogger,
  reportError,
} from './platform/logging/index.js';
import { AppModule } from './app.module.js';
import { kycProviderFromEnv } from './modules/access/infrastructure/kyc-from-env.js';
import { networkAdaptersFromEnv } from './modules/network/routes/infrastructure/adapters-from-env.js';
import { paymentProviderFromSettings } from './modules/money/payments/infrastructure/provider/provider-from-env.js';
import { SystemClock } from './platform/clock/index.js';
import { loadApiEnv } from './env.js';

// JSON logs from the first line (platform spec §9.1); the level follows LOG_LEVEL once the env is read.
const pino = createLogger({ service: 'api' });
const logger = new PinoNestLogger(pino);
Logger.overrideLogger(logger);

async function bootstrap(): Promise<void> {
  const env = loadApiEnv();
  pino.level = env.LOG_LEVEL;
  initSentry({
    dsn: env.SENTRY_DSN,
    environment: env.APP_ENV,
    release: env.SENTRY_RELEASE ?? env.RENDER_GIT_COMMIT,
    service: 'api',
  });
  // Spike report §4b rule 3: log the pool sizes that count against the connection budget.
  Logger.log(
    `${env.APP_ENV}/${env.APP_STAGE}: db pool ${env.DB_POOL_MAX} + 1 LISTEN, role budget ${env.DB_ROLE_CONNECTION_BUDGET}`,
    'Config',
  );
  const payments = paymentSettingsOf(env);
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.forRoot({
      databaseUrl: env.DATABASE_URL,
      dbPoolMax: env.DB_POOL_MAX,
      appStage: env.APP_STAGE,
      cryptoKeys: {
        ...cryptoKeysFromEnv(env),
        // The evidence-export signing key (custody spec OP-13): the HTTP process runs the export.
        signers: { EVIDENCE_EXPORT: LocalEd25519Signer.fromEnv(evidenceExportSigningKeyOf(env)) },
      },
      env: process.env,
      files: filesConfigFromEnv(env),
      messaging: messagingConfigFromEnv(env),
      jwt: jwtSigningKeysOf(env),
      kyc: kycProviderFromEnv(env, new SystemClock()),
      network: networkAdaptersFromEnv(env),
      payments: paymentProviderFromSettings(payments),
      ...(payments.adapter === 'none' ? {} : { paymentReturnBaseUrl: payments.returnBaseUrl }),
    }),
    { logger },
  );
  // Never reveal the framework or its version (platform spec §9.4).
  app.disable('x-powered-by');
  // The client address behind Render and the web proxy (architecture §9.4).
  applyTrustProxy(app, env.TRUST_PROXY_HOPS);
  app.enableShutdownHooks();
  // Provider webhooks verify signatures over the exact bytes (TRD §3.4; platform spec §14.8).
  captureWebhookRawBody(app);
  // The OpenAPI document, outside production only (TRD §3.4). Public and static: no personal data.
  if (env.APP_ENV !== 'production') app.get(OpenApiDocument).publish(buildOpenApiDocument(app));
  await app.listen(env.PORT, '0.0.0.0');
}

bootstrap().catch(async (error: unknown) => {
  // Startup refusals (config check, database unreachable) name what is wrong, never secret values.
  Logger.error(error instanceof Error ? error.message : String(error), 'Startup');
  reportError(error, { phase: 'startup' });
  await flushSentry();
  pino.flush();
  process.exit(1);
});

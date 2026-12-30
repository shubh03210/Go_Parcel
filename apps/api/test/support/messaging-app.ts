// The HTTP app (AppModule) with a given messaging configuration, a test clock, captured logs and captured
// metrics, for the messaging integration tests (platform spec §14).
import { Global, type INestApplication, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  LOCAL_TEST_WHATSAPP_API_KEY,
  LOCAL_TEST_WHATSAPP_APP_SECRET,
  LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID,
  LOCAL_TEST_WHATSAPP_WEBHOOK_VERIFY_TOKEN,
} from '@goparcel/contracts';
import { AppModule } from '../../src/app.module.js';
import type { KycProvider } from '../../src/modules/access/application/kyc-provider.js';
import type { PaymentProvider } from '../../src/modules/money/payments/infrastructure/provider/port.js';
import type { NetworkAdapterFactories } from '../../src/modules/network/routes/infrastructure/adapters-from-env.js';
import { StubKycAdapter } from '../../src/modules/access/infrastructure/stub-kyc-adapter.js';
import { Clock, type TestClock } from '../../src/platform/clock/index.js';
import { type ObjectStorage, UnconfiguredStorage } from '../../src/platform/files/index.js';
import { createLogger, PinoNestLogger } from '../../src/platform/logging/index.js';
import {
  captureWebhookRawBody,
  type MessagingOptions,
  WhatsAppCloudMessagingAdapter,
} from '../../src/platform/messaging/index.js';
import { METRICS_SINK } from '../../src/platform/metrics/index.js';
import type { CapturedLogs } from './capture-logs';
import type { ProviderOverride } from './worker-app';
import { TEST_CRYPTO_KEYS, TEST_JWT_KEYS } from './fake-crypto';
import { TEST_BUCKETS } from './in-memory-storage';

export const TEST_WEBHOOK_SECRETS = {
  appSecret: LOCAL_TEST_WHATSAPP_APP_SECRET,
  verifyToken: LOCAL_TEST_WHATSAPP_WEBHOOK_VERIFY_TOKEN,
} as const;

/** The WhatsApp adapter against the fake server, with short timeouts. */
export function fakeWhatsApp(graphUrl: string, timeoutMs = 300): WhatsAppCloudMessagingAdapter {
  return new WhatsAppCloudMessagingAdapter({
    graphUrl,
    apiKey: LOCAL_TEST_WHATSAPP_API_KEY,
    phoneNumberId: LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID,
    authTimeoutMs: timeoutMs,
    templateTimeoutMs: timeoutMs,
  });
}

export interface MessagingAppOptions {
  readonly databaseUrl: string;
  readonly messaging: MessagingOptions;
  readonly clock: TestClock;
  readonly logs: CapturedLogs;
  readonly metricLines: string[];
  /** Default: the Stage A stub on the test clock. */
  readonly kyc?: KycProvider;
  /** Default: the fake train-data and routing adapters and the OCR stub (network spec §6.2). */
  readonly network?: NetworkAdapterFactories;
  /** Object storage (tickets); default unconfigured. */
  readonly storage?: ObjectStorage;
  /** Providers replaced by test doubles (e.g. the `money` dues stub, shipments spec §16). */
  readonly overrides?: readonly ProviderOverride[];
  /** The payment port (money spec §5); default none configured. */
  readonly payments?: PaymentProvider;
}

export async function startMessagingApp(options: MessagingAppOptions): Promise<INestApplication> {
  @Global()
  @Module({
    providers: [
      { provide: METRICS_SINK, useValue: (line: string) => options.metricLines.push(line) },
    ],
    exports: [METRICS_SINK],
  })
  class TestMetricsModule {}

  const builder = Test.createTestingModule({
    imports: [
      TestMetricsModule,
      AppModule.forRoot({
        databaseUrl: options.databaseUrl,
        dbPoolMax: 4,
        appStage: 'alpha',
        cryptoKeys: TEST_CRYPTO_KEYS,
        env: {},
        files: {
          storage: options.storage ?? new UnconfiguredStorage(),
          buckets: TEST_BUCKETS,
        },
        messaging: options.messaging,
        jwt: TEST_JWT_KEYS,
        kyc: options.kyc ?? new StubKycAdapter(options.clock),
        ...(options.network === undefined ? {} : { network: options.network }),
        ...(options.payments === undefined ? {} : { payments: options.payments }),
      }),
    ],
  });
  for (const { provide, useValue } of options.overrides ?? []) {
    builder.overrideProvider(provide).useValue(useValue);
  }
  const mod = await builder.overrideProvider(Clock).useValue(options.clock).compile();
  const app = mod.createNestApplication({
    logger: new PinoNestLogger(createLogger({ service: 'api', destination: options.logs.stream })),
  });
  captureWebhookRawBody(app);
  await app.init();
  return app;
}

/** Parsed EMF lines of one metric. */
export const metricsNamed = (lines: readonly string[], name: string): Record<string, unknown>[] =>
  lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((m) => name in m);

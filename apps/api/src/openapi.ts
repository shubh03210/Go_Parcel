// Writes the OpenAPI document to the path given as the only argument (P1-23; `pnpm api:generate`).
// Nest runs in preview mode: modules and routes are registered, but no provider is created, so nothing
// connects to a database or reads keys. The values below only satisfy AppModule.forRoot's types.
import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { StubKycAdapter } from './modules/access/infrastructure/stub-kyc-adapter.js';
import { SystemClock } from './platform/clock/index.js';
import type { CryptoKeys } from './platform/crypto/index.js';
import { objectStorageFromEnv } from './platform/files/index.js';
import { buildOpenApiDocument } from './platform/http/openapi.js';
import { ConsoleMessagingAdapter } from './platform/messaging/index.js';

async function main(): Promise<void> {
  const out = process.argv[2];
  if (out === undefined) throw new Error('usage: node dist/openapi.js <output.json>');
  const unused = 'unused-in-preview';
  const app = await NestFactory.create(
    AppModule.forRoot({
      databaseUrl: `postgresql://${unused}@localhost/${unused}`,
      dbPoolMax: 1,
      appStage: 'alpha',
      cryptoKeys: {
        wrappers: [],
        blindIndexKeys: {},
        otpPepper: Buffer.alloc(0),
      } as unknown as CryptoKeys,
      env: {},
      files: {
        storage: objectStorageFromEnv({
          SUPABASE_URL: undefined,
          SUPABASE_SECRET_KEY: undefined,
          STORAGE_BUCKET_EVIDENCE: unused,
          STORAGE_BUCKET_REPLICA: unused,
        }),
        buckets: {
          evidence: { primary: unused, replica: unused },
          ticket: { primary: unused, replica: unused },
          vehicle_document: { primary: unused, replica: unused },
          evidence_export: { primary: unused, replica: unused },
        },
      },
      messaging: { adapter: new ConsoleMessagingAdapter(false), allowList: [] },
      jwt: { keys: unused, activeKid: unused },
      // The stub in alpha: the document includes the Stage A stub-result route the web stub panel calls.
      kyc: new StubKycAdapter(new SystemClock()),
    }),
    { preview: true, logger: false, abortOnError: false },
  );
  writeFileSync(out, `${JSON.stringify(buildOpenApiDocument(app), null, 2)}\n`);
  await app.close();
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});

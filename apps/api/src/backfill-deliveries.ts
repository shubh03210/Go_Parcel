// `pnpm --filter @goparcel/api backfill:deliveries` — the one-off `marketplace.backfill-deliveries` (custody spec §4.7,
// §16.2, OP-25; marketplace OP-33, money OP-30; Plan P6-02). Run once per environment after the P6-02 deploy, by an
// operator with the worker's environment (WORKER_DATABASE_URL or DATABASE_URL, keys). Bookings CONFIRMED in P4/P5 get
// their delivery; bookings whose pickup departure has passed are listed for ops and get none (alpha data only). Then
// comms queues each new delivery's recipient link (`comms.sendRecipientLink`, OP-24); the running worker sends them.
// Prints booking short codes and ids only (no personal data). Safe to run again: only bookings without a delivery
// are looked at.
import 'reflect-metadata';
import { paymentSettingsOf } from '@goparcel/contracts';
import { NestFactory } from '@nestjs/core';
import { loadWorkerEnv } from './env.js';
import { CommsRecipientLinks } from './modules/comms/contracts/index.js';
import { DeliveryBackfill } from './modules/marketplace/booking/application/backfill.js';
import { paymentProviderFromSettings } from './modules/money/payments/infrastructure/provider/provider-from-env.js';
import { networkAdaptersFromEnv } from './modules/network/routes/infrastructure/adapters-from-env.js';
import { cryptoKeysFromEnv } from './platform/crypto/index.js';
import { filesConfigFromEnv } from './platform/files/index.js';
import { messagingConfigFromEnv } from './platform/messaging/index.js';
import { WorkerModule } from './worker.module.js';

async function main(): Promise<void> {
  const env = loadWorkerEnv();
  const app = await NestFactory.createApplicationContext(
    WorkerModule.forRoot({
      databaseUrl: env.WORKER_DATABASE_URL ?? env.DATABASE_URL,
      dbPoolMax: 2,
      pgBossPoolMax: 0,
      appStage: env.APP_STAGE,
      cryptoKeys: cryptoKeysFromEnv(env),
      env: process.env,
      files: filesConfigFromEnv(env),
      messaging: messagingConfigFromEnv(env),
      network: networkAdaptersFromEnv(env),
      payments: paymentProviderFromSettings(paymentSettingsOf(env)),
      jobs: false,
    }),
    { logger: ['error', 'warn'] },
  );
  try {
    const result = await app.get(DeliveryBackfill, { strict: false }).run();
    const links = app.get(CommsRecipientLinks, { strict: false });
    let queued = 0;
    for (const created of result.created) {
      if ((await links.sendRecipientLink(created.deliveryId)) !== null) queued += 1;
    }
    const out = process.stdout;
    out.write(
      `Deliveries created: ${String(result.created.length)}; recipient links queued: ${String(queued)}\n`,
    );
    for (const c of result.created)
      out.write(`  created  ${c.shortCode}  booking ${c.bookingId}\n`);
    out.write(
      `Pickup already departed (no delivery; ops to resolve): ${String(result.departed.length)}\n`,
    );
    for (const d of result.departed)
      out.write(`  departed ${d.shortCode}  booking ${d.bookingId}\n`);
    if (result.skipped.length > 0) {
      out.write(`No longer CONFIRMED when reached: ${String(result.skipped.length)}\n`);
      for (const s of result.skipped)
        out.write(`  skipped  ${s.shortCode}  booking ${s.bookingId}\n`);
    }
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});

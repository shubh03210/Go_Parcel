// `pnpm --filter api staff:seed` (access spec §6.3, OP-14 (c); Plan P2-05): creates the first senior
// administrators. Run once per environment by an operator with the API's runtime credential and keys
// (DATABASE_URL as api_rw, CRYPTO_LOCAL_KEKS, BLIND_INDEX_KEYS, OTP_PEPPER — the API's environment). Names and
// numbers are typed in at the terminal, never read from a file; at least two people; refused when an active
// senior administrator exists. Each person's otpauth URI is printed once, here only: they add it to an
// authenticator app and confirm it with their first sign-in code within TOTP_ENROLMENT_WINDOW_HOURS.
import 'reflect-metadata';
import { createInterface } from 'node:readline/promises';
import { type DynamicModule, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { TOTP_ENROLMENT_WINDOW_HOURS } from '@goparcel/contracts';
import { loadApiEnv } from './env.js';
import {
  StaffSeed,
  StaffSeedRefused,
  type SeedPerson,
} from './modules/access/application/staff-seed.js';
import { AuditModule } from './platform/audit/index.js';
import { ClockModule } from './platform/clock/index.js';
import { cryptoKeysFromEnv, CryptoModule } from './platform/crypto/index.js';
import { DbModule } from './platform/db/index.js';

@Module({})
class StaffSeedModule {
  static forRoot(env: ReturnType<typeof loadApiEnv>): DynamicModule {
    return {
      module: StaffSeedModule,
      imports: [
        ClockModule,
        DbModule.forRoot({ url: env.DATABASE_URL, poolMax: 1 }),
        CryptoModule.forRoot(cryptoKeysFromEnv(env)),
        AuditModule,
      ],
      providers: [StaffSeed],
    };
  }
}

async function readPeople(): Promise<SeedPerson[]> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    const count = Number.parseInt(
      (await rl.question('How many senior administrators (at least 2)? ')).trim(),
      10,
    );
    if (!Number.isInteger(count) || count < 2 || count > 10) {
      throw new StaffSeedRefused('enter a number from 2 to 10');
    }
    const people: SeedPerson[] = [];
    for (let i = 1; i <= count; i++) {
      const name = await rl.question(`Person ${String(i)} — name: `);
      const phone = await rl.question(`Person ${String(i)} — mobile number (+91…): `);
      people.push({ name, phone });
    }
    return people;
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new StaffSeedRefused('run it in a terminal: names and numbers are typed in, never piped');
  }
  const env = loadApiEnv();
  const people = await readPeople();
  const app = await NestFactory.createApplicationContext(StaffSeedModule.forRoot(env), {
    logger: ['error'],
  });
  try {
    const seeded = await app.get(StaffSeed).seed(people);
    process.stdout.write(
      `\nCreated ${String(seeded.length)} senior administrators. Give each person their URI privately ` +
        `(add it to an authenticator app as a QR code or text). It is shown only now. Each person signs in at ` +
        `the admin host with the WhatsApp code and their first authenticator code within ` +
        `${String(TOTP_ENROLMENT_WINDOW_HOURS)} hours.\n\n`,
    );
    for (const person of seeded) {
      process.stdout.write(
        `${person.name} (…${person.phoneLast4}), staff id ${person.staffUserId}\n  ${person.otpauthUri}\n\n`,
      );
    }
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof StaffSeedRefused
      ? `staff:seed refused: ${error.message}`
      : `staff:seed failed: ${error instanceof Error ? error.message : String(error)}`;
  process.stderr.write(`${message}\n`);
  process.exit(1);
});

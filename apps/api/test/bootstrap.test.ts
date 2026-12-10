// P1-01: both processes boot with Nest decorators and dependency injection (oxc in tests, tsc in builds).
// P1-09: the worker starts pg-boss as worker_rw with migration disabled, supervision and cron on.
import 'reflect-metadata';
import type { Server } from 'node:http';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { Jobs } from '../src/platform/jobs/index.js';
import { WorkerModule } from '../src/worker.module.js';
import { startMigratedDatabase, type MigratedDatabase } from './support/database';
import { TEST_CRYPTO_KEYS } from './support/fake-crypto';

describe('api bootstrap', () => {
  let database: MigratedDatabase;

  beforeAll(async () => {
    database = await startMigratedDatabase();
  }, 240_000);

  afterAll(async () => {
    await database.stop();
  });

  it('the HTTP app starts and answers (no routes yet → 404)', async () => {
    const mod = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          databaseUrl: database.urls.api,
          dbPoolMax: 1,
          appStage: 'alpha',
          cryptoKeys: TEST_CRYPTO_KEYS,
        }),
      ],
    }).compile();
    const app = mod.createNestApplication({ logger: false });
    await app.init();
    try {
      await request(app.getHttpServer() as Server)
        .get('/')
        .expect(404);
    } finally {
      await app.close();
    }
  });

  it('the worker starts pg-boss as worker_rw and stops cleanly', async () => {
    const ctx = await Test.createTestingModule({
      imports: [
        WorkerModule.forRoot({
          databaseUrl: database.urls.worker,
          dbPoolMax: 2,
          pgBossPoolMax: 2,
          appStage: 'alpha',
          cryptoKeys: TEST_CRYPTO_KEYS,
        }),
      ],
    }).compile();
    ctx.useLogger(false);
    await ctx.init();
    try {
      const jobs = ctx.get(Jobs);
      await jobs.ensureQueue({ name: 'platform.bootstrap-check' });
      expect(await jobs.send('platform.bootstrap-check', { ok: true })).not.toBeNull();
    } finally {
      await ctx.close();
    }
  });
});

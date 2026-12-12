// P1-01: both processes boot with Nest decorators and dependency injection (oxc in tests, tsc in builds).
// P1-09: the worker starts pg-boss as worker_rw with migration disabled, supervision and cron on.
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { StubKycAdapter } from '../src/modules/access/infrastructure/stub-kyc-adapter.js';
import { SystemClock } from '../src/platform/clock/index.js';
import { AuditPartitions } from '../src/platform/audit/index.js';
import { UnconfiguredStorage } from '../src/platform/files/index.js';
import { buildOpenApiDocument, OpenApiDocument } from '../src/platform/http/index.js';
import { Jobs } from '../src/platform/jobs/index.js';
import { ConsoleMessagingAdapter } from '../src/platform/messaging/index.js';
import { WorkerModule } from '../src/worker.module.js';
import { startMigratedDatabase, type MigratedDatabase } from './support/database';
import { TEST_CRYPTO_KEYS, TEST_JWT_KEYS } from './support/fake-crypto';

describe('api bootstrap', () => {
  let database: MigratedDatabase;

  beforeAll(async () => {
    database = await startMigratedDatabase();
  }, 240_000);

  afterAll(async () => {
    await database.stop();
  });

  it('the HTTP app starts: unknown routes 404, GET /api/v1/meta answers without sign-in', async () => {
    const mod = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          databaseUrl: database.urls.api,
          dbPoolMax: 1,
          appStage: 'alpha',
          cryptoKeys: TEST_CRYPTO_KEYS,
          env: {},
          files: {
            storage: new UnconfiguredStorage(),
            buckets: { evidence: { primary: 'evidence', replica: 'evidence-replica' } },
          },
          messaging: { adapter: new ConsoleMessagingAdapter(false), allowList: [] },
          jwt: TEST_JWT_KEYS,
          kyc: new StubKycAdapter(new SystemClock()),
        }),
      ],
    }).compile();
    const app = mod.createNestApplication({ logger: false });
    await app.init();
    try {
      await request(app.getHttpServer() as Server)
        .get('/')
        .expect(404);
      const meta = await request(app.getHttpServer() as Server)
        .get('/api/v1/meta')
        .expect(200);
      expect(meta.body).toEqual({ stage: 'alpha', messagingIncident: false });
      expect(meta.headers['cache-control']).toBe('public, max-age=30');

      // OpenAPI (P1-23): 404 until main.ts publishes it (never in production), then the same document as
      // the committed copy the client is generated from.
      const missing = await request(app.getHttpServer() as Server)
        .get('/api/v1/openapi.json')
        .expect(404);
      expect(missing.body).toMatchObject({ code: 'NOT_FOUND' });
      app.get(OpenApiDocument).publish(buildOpenApiDocument(app));
      const served = await request(app.getHttpServer() as Server)
        .get('/api/v1/openapi.json')
        .expect(200);
      const committed: unknown = JSON.parse(
        readFileSync(resolve(__dirname, '../../../packages/api-client/openapi.json'), 'utf8'),
      );
      expect(served.body).toEqual(committed);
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
          env: {},
          files: {
            storage: new UnconfiguredStorage(),
            buckets: { evidence: { primary: 'evidence', replica: 'evidence-replica' } },
          },
          messaging: { adapter: new ConsoleMessagingAdapter(false), allowList: [] },
        }),
      ],
    }).compile();
    ctx.useLogger(false);
    await ctx.init();
    try {
      const jobs = ctx.get(Jobs);
      await jobs.ensureQueue({ name: 'platform.bootstrap-check' });
      expect(await jobs.send('platform.bootstrap-check', { ok: true })).not.toBeNull();
      // platform.partitions already ran at start as worker_rw: nothing left to create.
      expect(await ctx.get(AuditPartitions).run()).toEqual({ created: 0, defaultRows: 0 });
      // platform.messaging-health is scheduled (platform spec §14.9).
      expect(jobs.knownQueues()).toContain('platform.messaging-health');
    } finally {
      await ctx.close();
    }
  });
});

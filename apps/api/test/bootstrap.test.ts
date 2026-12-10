// P1-01: both processes boot with Nest decorators and dependency injection (oxc in tests, tsc in builds).
import 'reflect-metadata';
import type { Server } from 'node:http';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { WorkerModule } from '../src/worker.module.js';

// Nothing connects in these tests: the pool opens a connection only on the first query.
const config = { databaseUrl: 'postgresql://nobody@127.0.0.1:1/none', dbPoolMax: 1 };

describe('api bootstrap', () => {
  it('the HTTP app starts and answers (no routes yet → 404)', async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(config)] }).compile();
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

  it('the worker context starts without an HTTP server', async () => {
    // A compiled TestingModule is itself an application context (no HTTP adapter).
    const ctx = await Test.createTestingModule({
      imports: [WorkerModule.forRoot(config)],
    }).compile();
    await ctx.init();
    expect(ctx.get(WorkerModule)).toBeInstanceOf(WorkerModule);
    await ctx.close();
  });
});

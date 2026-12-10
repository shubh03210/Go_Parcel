// Kernel rate limiter (Plan P1-14; architecture §10.4; platform spec §7.5; test T-RL-01). Runs as api_rw on
// a migrated database, with the test clock driving refills.
import 'reflect-metadata';
import { Test, type TestingModule } from '@nestjs/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { Db, DbModule } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { RateLimiter, RateLimitModule } from '../../src/platform/rate-limit/index.js';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

const limited = (retryAfterSeconds: number) => (e: unknown) =>
  e instanceof DomainError &&
  e.code === 'RATE_LIMITED' &&
  e.extra?.['retryAfterSeconds'] === retryAfterSeconds;

describe('kernel rate limit (P1-14)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: TestingModule;
  let limiter: RateLimiter;
  const clock = new TestClock('2026-12-10T06:00:00.000Z');

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    app = await Test.createTestingModule({
      imports: [
        ClockModule,
        DbModule.forRoot({ url: database.urls.api, poolMax: 10 }),
        RateLimitModule,
      ],
    })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    app.useLogger(false);
    await app.init();
    limiter = app.get(RateLimiter);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  it('T-RL-01: takes up to capacity, then 429 with the time until a token is back', async () => {
    const limit = { capacity: 3, refillPerSecond: 0.5 };
    for (let i = 0; i < 3; i++) await limiter.take('test:capacity', limit);
    // One token needs 2 s at 0.5 per second.
    await expect(limiter.take('test:capacity', limit)).rejects.toSatisfy(limited(2));
  });

  it('T-RL-01: refills over (test) time, never above capacity', async () => {
    const limit = { capacity: 2, refillPerSecond: 1 };
    await limiter.take('test:refill', limit, 2);
    await expect(limiter.take('test:refill', limit)).rejects.toSatisfy(limited(1));
    clock.advance(1_000);
    await limiter.take('test:refill', limit);
    await expect(limiter.take('test:refill', limit)).rejects.toSatisfy(limited(1));
    clock.advance(60_000);
    await limiter.take('test:refill', limit, 2);
    await expect(limiter.take('test:refill', limit)).rejects.toSatisfy(limited(1));
  });

  it('T-RL-01: 50 parallel takes on a 10-token bucket → exactly 10 succeed', async () => {
    const limit = { capacity: 10, refillPerSecond: 0.001 };
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, () => limiter.take('test:parallel', limit)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(40);
    expect(
      rejected.every((r) => r.reason instanceof DomainError && r.reason.code === 'RATE_LIMITED'),
    ).toBe(true);
  });

  it('a refused take still spends nothing, and a bucket is per key', async () => {
    const limit = { capacity: 1, refillPerSecond: 1 };
    await limiter.take('test:a', limit);
    await expect(limiter.take('test:a', limit)).rejects.toSatisfy(limited(1));
    await limiter.take('test:b', limit);
    const { rows } = await owner.query<{ tokens: number }>(
      `SELECT tokens FROM app.plt_rate_limit_bucket WHERE bucket_key = 'test:a'`,
    );
    expect(rows[0]?.tokens).toBe(0);
  });

  it('runs in its own transaction, never inside the command', async () => {
    const db = app.get(Db);
    await expect(
      db.tx(() => limiter.take('test:tx', { capacity: 1, refillPerSecond: 1 })),
    ).rejects.toThrow(/own transaction/);
  });

  it('refuses a limit it can never satisfy', async () => {
    await expect(limiter.take('test:bad', { capacity: 1, refillPerSecond: 0 })).rejects.toThrow(
      /invalid rate limit/,
    );
    await expect(limiter.take('test:bad', { capacity: 1, refillPerSecond: 1 }, 2)).rejects.toThrow(
      /invalid rate limit/,
    );
  });
});

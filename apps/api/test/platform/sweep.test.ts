// Kernel sweep lease helper (Plan P1-10; architecture §7.6, AD-33; schema §1.3a; platform spec §5.5,
// tests T-SWP-01 … T-SWP-03). Runs as worker_rw on a migrated database; "workers" are separate Db pools
// with their own worker ids, so claims really race across connections.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  Injectable,
  type INestApplicationContext,
  Module,
  type OnModuleInit,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { AuditModule } from '../../src/platform/audit/index.js';
import { ConfigModule } from '../../src/platform/config/index.js';
import { SwitchesModule } from '../../src/platform/switches/index.js';
import { Db, DbModule, defineSql } from '../../src/platform/db/index.js';
import { JobsModule } from '../../src/platform/jobs/index.js';
import { OutboxModule } from '../../src/platform/outbox/index.js';
import {
  DEFAULT_LEASE_MS,
  Sweep,
  SweepModule,
  SweeperRegistry,
  type SweeperSpec,
} from '../../src/platform/sweep/index.js';
import { FilesModule } from '../../src/platform/files/index.js';
import { InMemoryObjectStorage, TEST_BUCKETS } from '../support/in-memory-storage';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

const listDueSql = defineSql<[Date, number], { id: string }>(
  `SELECT id::text FROM app.t_due WHERE due_at <= $1::timestamptz AND NOT done ORDER BY due_at, id LIMIT $2`,
);
const recordWork = defineSql<[string, string, string]>(
  `INSERT INTO app.t_work (sweeper, id, worker) VALUES ($1, $2::uuid, $3)`,
);

describe('kernel sweep (P1-10)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  const pools: Db[] = [];
  const clock = new TestClock('2026-12-10T06:00:00.000Z');

  const worker = (id: string): { db: Db; sweep: Sweep } => {
    const db = new Db({ url: database.urls.worker, poolMax: 4 });
    pools.push(db);
    return { db, sweep: new Sweep(db, clock, id) };
  };

  const spec = (
    name: string,
    db: Db,
    workerId: string,
    overrides: Partial<SweeperSpec> = {},
  ): SweeperSpec => ({
    name,
    cron: '* * * * *',
    limit: 500,
    listDue: async (now, limit) => (await db.query(listDueSql, now, limit)).map((r) => r.id),
    work: (id) =>
      db.tx(async () => {
        await db.execute(recordWork, name, id, workerId);
      }),
    ...overrides,
  });

  const seed = async (count: number): Promise<string[]> => {
    const ids = Array.from({ length: count }, () => randomUUID());
    await owner.query(
      `INSERT INTO app.t_due (id, due_at) SELECT unnest($1::uuid[]), $2::timestamptz - interval '1 minute'`,
      [ids, clock.now()],
    );
    return ids;
  };

  const workCounts = async (sweeper: string) =>
    (
      await owner.query<{ id: string; n: number }>(
        'SELECT id::text, count(*)::int AS n FROM app.t_work WHERE sweeper = $1 GROUP BY id',
        [sweeper],
      )
    ).rows;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await owner.query(`
      CREATE TABLE app.t_due (id uuid PRIMARY KEY, due_at timestamptz NOT NULL, done boolean NOT NULL DEFAULT false);
      CREATE TABLE app.t_work (sweeper text NOT NULL, id uuid NOT NULL, worker text NOT NULL);
      GRANT SELECT ON app.t_due TO worker_rw;
      GRANT INSERT ON app.t_work TO worker_rw;
    `);
  });

  afterAll(async () => {
    await Promise.all(pools.map((db) => db.onModuleDestroy()));
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await owner.query('TRUNCATE app.t_due, app.t_work, app.plt_sweep_lease');
  });

  it('T-SWP-01: two workers sweep 200 due ids; every id is worked exactly once', async () => {
    const ids = await seed(200);
    const a = worker('host-a:1');
    const b = worker('host-b:2');
    const [ra, rb] = await Promise.all([
      a.sweep.run(spec('platform.sweep-test', a.db, 'host-a:1')),
      b.sweep.run(spec('platform.sweep-test', b.db, 'host-b:2')),
    ]);

    expect(ra.due).toBe(200);
    expect(rb.due).toBe(200);
    expect(ra.claimed + rb.claimed).toBe(200);
    expect(ra.worked + rb.worked).toBe(200);
    const counts = await workCounts('platform.sweep-test');
    expect(counts).toHaveLength(200);
    expect(counts.every((c) => c.n === 1)).toBe(true);
    expect(new Set(counts.map((c) => c.id))).toEqual(new Set(ids));

    const leases = await owner.query<{ claimed_by: string; claimed_until: Date }>(
      `SELECT claimed_by, claimed_until FROM app.plt_sweep_lease WHERE sweeper = 'platform.sweep-test'`,
    );
    expect(leases.rowCount).toBe(200);
    for (const lease of leases.rows) {
      expect(['host-a:1', 'host-b:2']).toContain(lease.claimed_by);
      expect(lease.claimed_until.getTime()).toBe(clock.now().getTime() + DEFAULT_LEASE_MS);
    }
  });

  it("T-SWP-02: a crashed worker's lease expires and another worker picks the id up", async () => {
    const [id] = await seed(1);
    const crashed = worker('host-a:1');
    const survivor = worker('host-b:2');

    // host-a claims, then dies before its work commits.
    const crash = await crashed.sweep.run(
      spec('platform.sweep-test', crashed.db, 'host-a:1', {
        work: () => Promise.reject(new Error('process killed')),
      }),
    );
    expect(crash).toMatchObject({ claimed: 1, worked: 0, failed: 1 });

    // Within the lease nobody else takes it.
    clock.advance(DEFAULT_LEASE_MS - 1);
    const early = await survivor.sweep.run(spec('platform.sweep-test', survivor.db, 'host-b:2'));
    expect(early).toMatchObject({ due: 1, claimed: 0 });

    // The lease expires; host-b claims and works it.
    clock.advance(2);
    const late = await survivor.sweep.run(spec('platform.sweep-test', survivor.db, 'host-b:2'));
    expect(late).toMatchObject({ due: 1, claimed: 1, worked: 1 });
    expect(await workCounts('platform.sweep-test')).toEqual([{ id, n: 1 }]);
    const lease = await owner.query<{ claimed_by: string }>(
      'SELECT claimed_by FROM app.plt_sweep_lease WHERE entity_id = $1',
      [id],
    );
    expect(lease.rows).toEqual([{ claimed_by: 'host-b:2' }]);
  });

  it('T-SWP-03: sweepers A and B over the same 100 ids each claim and work all 100', async () => {
    await seed(100);
    const w = worker('host-a:1');
    const [ra, rb] = await Promise.all([
      w.sweep.run(spec('platform.sweep-a', w.db, 'host-a:1')),
      w.sweep.run(spec('platform.sweep-b', w.db, 'host-a:1')),
    ]);
    expect(ra).toMatchObject({ due: 100, claimed: 100, worked: 100 });
    expect(rb).toMatchObject({ due: 100, claimed: 100, worked: 100 });
    for (const sweeper of ['platform.sweep-a', 'platform.sweep-b']) {
      const counts = await workCounts(sweeper);
      expect(counts).toHaveLength(100);
      expect(counts.every((c) => c.n === 1)).toBe(true);
    }
  });

  it('one failing id is logged and does not stop the others', async () => {
    const ids = await seed(5);
    const w = worker('host-a:1');
    const bad = ids[2];
    const result = await w.sweep.run(
      spec('platform.sweep-test', w.db, 'host-a:1', {
        work: (id) =>
          id === bad
            ? Promise.reject(new Error('boom'))
            : w.db.tx(async () => {
                await w.db.execute(recordWork, 'platform.sweep-test', id, 'a');
              }),
      }),
    );
    expect(result).toEqual({ due: 5, claimed: 5, worked: 4, failed: 1 });
  });

  it('honours the per-sweeper lease and limit, and refuses bad names or an open transaction', async () => {
    await seed(10);
    const w = worker('host-a:1');
    const result = await w.sweep.run(
      spec('platform.sweep-test', w.db, 'host-a:1', { leaseMs: 30_000, limit: 3 }),
    );
    expect(result).toMatchObject({ due: 3, claimed: 3 });
    const until = await owner.query<{ claimed_until: Date }>(
      'SELECT DISTINCT claimed_until FROM app.plt_sweep_lease',
    );
    expect(until.rows.map((r) => r.claimed_until.getTime())).toEqual([
      clock.now().getTime() + 30_000,
    ]);

    await expect(w.sweep.run(spec('Sweep Test', w.db, 'x'))).rejects.toThrow(/<module>\.<name>/);
    await expect(
      w.db.tx(() => w.sweep.run(spec('platform.sweep-test', w.db, 'x'))),
    ).rejects.toThrow(/outside a transaction/);
  });

  it('the worker schedules each registered sweeper on a stately queue keyed by its name', async () => {
    @Injectable()
    class TestSweeper implements OnModuleInit {
      constructor(
        private readonly registry: SweeperRegistry,
        private readonly db: Db,
      ) {}
      onModuleInit(): void {
        this.registry.register(
          spec('platform.sweep-scheduled', this.db, 'nest', { cron: '*/5 * * * *' }),
        );
      }
    }

    @Module({
      imports: [
        ClockModule,
        DbModule.forRoot({ url: database.urls.worker, poolMax: 4 }),
        ConfigModule.forRoot({ stage: 'alpha' }),
        AuditModule,
        SwitchesModule.forRoot(),
        OutboxModule,
        SweepModule,
        FilesModule.forRoot({ storage: new InMemoryObjectStorage(clock), buckets: TEST_BUCKETS }),
        JobsModule.forRoot({ url: database.urls.worker, poolMax: 4, startRelay: false }),
      ],
      providers: [TestSweeper],
    })
    class TestWorkerModule {}

    const app: INestApplicationContext = await Test.createTestingModule({
      imports: [TestWorkerModule],
    }).compile();
    app.useLogger(false);
    await app.init();
    try {
      expect(app.get(Clock)).toBeDefined();
      const queue = await owner.query<{ policy: string }>(
        `SELECT policy FROM pgboss.queue WHERE name = 'platform.sweep-scheduled'`,
      );
      expect(queue.rows).toEqual([{ policy: 'stately' }]);
      const schedule = await owner.query<{
        cron: string;
        timezone: string;
        options: { singletonKey?: string };
      }>(
        `SELECT cron, timezone, options FROM pgboss.schedule WHERE name = 'platform.sweep-scheduled'`,
      );
      expect(schedule.rows).toHaveLength(1);
      expect(schedule.rows[0]).toMatchObject({
        cron: '*/5 * * * *',
        timezone: 'Asia/Kolkata',
        options: { singletonKey: 'platform.sweep-scheduled' },
      });
      expect(() => {
        app.get(SweeperRegistry).register(spec('platform.sweep-scheduled', worker('x').db, 'x'));
      }).toThrow(/registered twice/);
    } finally {
      await app.close();
    }
  });
});

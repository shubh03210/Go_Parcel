// Architecture §14.1 item 2, Plan P0-05:
// - pg-boss schema installed by the owner role (as CD will do);
// - the worker starts with migration disabled, using only the least-privilege worker role;
// - singleton keys deduplicate;
// - two workers and the §7.6 lease claim on plt_sweep_lease never take the same row.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgBoss } from 'pg-boss';
import pg from 'pg';
import { OWNER_URL, WORKER_URL, newId } from './helpers.js';

const SCHEMA = 'pgboss';

describe('pg-boss', () => {
  it('owner installs the schema; the worker role starts with migrate disabled and works', async () => {
    const owner = new PgBoss({ connectionString: OWNER_URL, schema: SCHEMA });
    owner.on('error', () => {});
    await owner.start();
    await owner.stop({ graceful: false, wait: true });

    const worker = new PgBoss({ connectionString: WORKER_URL, schema: SCHEMA, migrate: false, supervise: false, schedule: false });
    worker.on('error', (e) => { throw e; });
    await worker.start();
    await worker.createQueue('spike-q');
    const id = await worker.send('spike-q', { hello: 1 });
    expect(id).toBeTruthy();
    const [job] = await worker.fetch('spike-q');
    expect(job?.data).toEqual({ hello: 1 });
    await worker.complete('spike-q', job!.id);
    await worker.stop({ graceful: false, wait: true });
  }, 60_000);

  it('the worker role cannot change the pg-boss schema', async () => {
    const c = new pg.Client({ connectionString: WORKER_URL });
    await c.connect();
    await expect(c.query(`CREATE TABLE ${SCHEMA}.not_allowed (id int)`)).rejects.toThrow(/permission denied/);
    await c.end();
  });

  // Spike finding (pg-boss 12): a singletonKey alone deduplicates only on queues created with policy
  // 'short' | 'stately' | 'exclusive'. On 'standard' (the default) it is ignored unless singletonSeconds
  // is also set. The jobs wrapper must therefore create keyed queues (e.g. payout:<personId>) as 'stately'.
  it('singleton keys deduplicate on a stately queue, and are ignored on a standard queue', async () => {
    const boss = new PgBoss({ connectionString: WORKER_URL, schema: SCHEMA, migrate: false, supervise: false, schedule: false });
    boss.on('error', () => {});
    await boss.start();
    const stately = `spike-stately-${newId()}`;
    const standard = `spike-standard-${newId()}`;
    await boss.createQueue(stately, { policy: 'stately' });
    await boss.createQueue(standard);

    expect(await boss.send(stately, {}, { singletonKey: 'payout:p1' })).toBeTruthy();
    expect(await boss.send(stately, {}, { singletonKey: 'payout:p1' })).toBeNull();
    expect(await boss.send(stately, {}, { singletonKey: 'payout:p2' })).toBeTruthy();

    expect(await boss.send(standard, {}, { singletonKey: 'payout:p1' })).toBeTruthy();
    expect(await boss.send(standard, {}, { singletonKey: 'payout:p1' })).toBeTruthy(); // not deduplicated
    await boss.stop({ graceful: false, wait: true });
  });
});

describe('lease sweeper on plt_sweep_lease (architecture §7.6)', () => {
  const pool = new pg.Pool({ connectionString: WORKER_URL, max: 10 });
  afterAll(async () => { await pool.end(); });

  const claim = async (sweeper: string, workerId: string, ids: string[]) => {
    const res = await pool.query<{ entity_id: string }>(
      `INSERT INTO app.plt_sweep_lease (sweeper, entity_id, claimed_by, claimed_until)
       SELECT $1, unnest($3::uuid[]), $2, now() + interval '60 seconds'
       ON CONFLICT (sweeper, entity_id) DO UPDATE
         SET claimed_by = EXCLUDED.claimed_by, claimed_until = EXCLUDED.claimed_until
         WHERE plt_sweep_lease.claimed_until < now()
       RETURNING entity_id`,
      [sweeper, workerId, ids],
    );
    return res.rows.map((r) => r.entity_id);
  };

  let due: string[] = [];
  beforeAll(async () => {
    due = Array.from({ length: 200 }, () => newId());
    await pool.query(
      `INSERT INTO app.spk_due_item (id, due_at, status) SELECT unnest($1::uuid[]), now() - interval '1 minute', 'OPEN'`,
      [due],
    );
  });

  it('two workers running the same sweeper never claim the same row, and together claim all', async () => {
    const [a, b] = await Promise.all([claim('spike.sweep-a', 'w1', due), claim('spike.sweep-a', 'w2', due)]);
    const overlap = a.filter((x) => b.includes(x));
    expect(overlap).toEqual([]);
    expect(new Set([...a, ...b]).size).toBe(due.length);
  });

  it('two different sweepers on the same table each get their own leases', async () => {
    const [a, b] = await Promise.all([claim('spike.sweep-b', 'w1', due), claim('spike.sweep-c', 'w1', due)]);
    expect(a.length).toBe(due.length);
    expect(b.length).toBe(due.length);
  });

  it('an expired lease can be reclaimed, a live one cannot', async () => {
    const id = due[0]!;
    expect(await claim('spike.sweep-a', 'w3', [id])).toEqual([]);
    await pool.query(`UPDATE app.plt_sweep_lease SET claimed_until = now() - interval '1 second' WHERE sweeper = 'spike.sweep-a' AND entity_id = $1`, [id]);
    expect(await claim('spike.sweep-a', 'w3', [id])).toEqual([id]);
  });
});

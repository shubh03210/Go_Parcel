// Kernel `db` (Plan P1-06; architecture §7.2, §11.5; platform spec §3.1, tests T-DB-01, T-DB-02).
// Runs as worker_rw on a migrated Testcontainers database, over two test tables with their own lock order.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DatabaseClockInSqlError,
  Db,
  DbUnavailableError,
  LockOrderViolation,
  NoTransactionError,
  defineSql,
  sqlStateOf,
  type LockOrder,
} from '../../src/platform/db/index.js';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

const TEST_LOCK_ORDER: LockOrder = {
  t_parent: { rank: 1, key: 'id', orderBy: 'id' },
  t_child: { rank: 2, key: 'parent_id', orderBy: 'parent_id, id' },
};

const insertParent = defineSql<[string, number]>(
  'INSERT INTO app.t_parent (id, n) VALUES ($1::uuid, $2)',
);
const lockParent = defineSql<[string], { id: string }>(
  'SELECT id::text FROM app.t_parent WHERE id = $1::uuid FOR UPDATE',
);
const parentIds = defineSql<[], { id: string }>('SELECT id::text FROM app.t_parent ORDER BY id');
const txId = defineSql<[], { id: string }>('SELECT txid_current()::text AS id');
const failWith = (state: string) =>
  defineSql<[]>(`DO $$ BEGIN RAISE EXCEPTION 'test' USING ERRCODE = '${state}'; END $$`);

/** Resolves once `n` callers have arrived. */
function barrier(n: number): () => Promise<void> {
  let arrived = 0;
  let release!: () => void;
  const all = new Promise<void>((resolve) => (release = resolve));
  return async () => {
    arrived += 1;
    if (arrived === n) release();
    await all;
  };
}

describe('kernel db (P1-06)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let db: Db;

  const newParents = async (count: number): Promise<string[]> => {
    const ids = Array.from({ length: count }, () => randomUUID());
    for (const id of ids) await db.execute(insertParent, id, 0);
    return ids;
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await owner.query(`
      CREATE TABLE app.t_parent (id uuid PRIMARY KEY, n integer NOT NULL);
      CREATE TABLE app.t_child (id uuid PRIMARY KEY, parent_id uuid NOT NULL, n integer NOT NULL);
      GRANT SELECT, INSERT, UPDATE ON app.t_parent, app.t_child TO worker_rw;`);
    // Default lock timeout (3 s): longer than Postgres's deadlock_timeout (1 s), as in production.
    db = new Db({ url: database.urls.worker, poolMax: 6, lockOrder: TEST_LOCK_ORDER });
  }, 240_000);

  afterAll(async () => {
    await db.onModuleDestroy();
    await owner.end();
    await database.stop();
  });

  describe('transactions', () => {
    it('commits on success and rolls everything back on an error', async () => {
      const kept = randomUUID();
      const dropped = randomUUID();
      await db.tx(() => db.execute(insertParent, kept, 1));
      await expect(
        db.tx(async () => {
          await db.execute(insertParent, dropped, 1);
          throw new Error('business failure');
        }),
      ).rejects.toThrow('business failure');
      const ids = (await db.query(parentIds)).map((r) => r.id);
      expect(ids).toContain(kept);
      expect(ids).not.toContain(dropped);
    });

    it('a nested tx joins the outer transaction', async () => {
      await db.tx(async () => {
        const [outer] = await db.query(txId);
        const [inner] = await db.tx(() => db.query(txId));
        expect(inner?.id).toBe(outer?.id);
      });
    });

    it('concurrent transactions each see their own context', async () => {
      const ids = await Promise.all(
        [1, 2, 3].map(() => db.tx(async () => (await db.query(txId))[0]?.id)),
      );
      expect(new Set(ids).size).toBe(3);
      expect(db.inTransaction()).toBe(false);
    });

    it('detached work runs outside the open transaction and commits on its own', async () => {
      const inner = randomUUID();
      const outer = randomUUID();
      await expect(
        db.tx(async () => {
          await db.execute(insertParent, outer, 1);
          const [txOuter] = await db.query(txId);
          await db.detached(async () => {
            expect(db.inTransaction()).toBe(false);
            await db.tx(async () => {
              const [txInner] = await db.query(txId);
              expect(txInner?.id).not.toBe(txOuter?.id);
              await db.execute(insertParent, inner, 1);
            });
          });
          expect(db.inTransaction()).toBe(true);
          throw new Error('outer rolls back');
        }),
      ).rejects.toThrow('outer rolls back');
      const ids = (await db.query(parentIds)).map((r) => r.id);
      expect(ids).toContain(inner);
      expect(ids).not.toContain(outer);
    });

    it('outside a transaction, queries run on the pool', async () => {
      expect(await db.query(txId)).toHaveLength(1);
      await expect(db.lockSet([{ table: 't_parent', keys: [randomUUID()] }])).rejects.toThrow(
        NoTransactionError,
      );
    });
  });

  describe('T-DB-01 retry on deadlock and serialization failure (max 3)', () => {
    it('a real deadlock: one side is retried and both commit', async () => {
      const [a, b] = await newParents(2);
      if (a === undefined || b === undefined) throw new Error('setup');
      const meet = barrier(2);
      let attempts = 0;
      const crossLock = (first: string, second: string) => {
        let firstAttempt = true;
        return db.tx(async () => {
          attempts += 1;
          await db.query(lockParent, first);
          if (firstAttempt) {
            firstAttempt = false;
            await meet(); // both hold their first row → each now waits for the other's
          }
          await db.query(lockParent, second);
        });
      };
      await Promise.all([crossLock(a, b), crossLock(b, a)]);
      expect(attempts).toBe(3);
    });

    it('a serialization failure (40001) is retried', async () => {
      let attempts = 0;
      const result = await db.tx(async () => {
        attempts += 1;
        if (attempts === 1) await db.execute(failWith('40001'));
        return 'done';
      });
      expect(result).toBe('done');
      expect(attempts).toBe(2);
    });

    it('gives up after 3 retries and surfaces the original error', async () => {
      let attempts = 0;
      const error = await db
        .tx(async () => {
          attempts += 1;
          await db.execute(failWith('40P01'));
        })
        .catch((e: unknown) => e);
      expect(attempts).toBe(4);
      expect(sqlStateOf(error)).toBe('40P01');
    });

    it('other errors are not retried', async () => {
      let attempts = 0;
      const id = randomUUID();
      await db.execute(insertParent, id, 0);
      const error = await db
        .tx(async () => {
          attempts += 1;
          await db.execute(insertParent, id, 0);
        })
        .catch((e: unknown) => e);
      expect(attempts).toBe(1);
      expect(sqlStateOf(error)).toBe('23505');
    });

    it('a lock timeout becomes DbUnavailableError and is not retried', async () => {
      const [id] = await newParents(1);
      if (id === undefined) throw new Error('setup');
      const holder = await database.connect('worker');
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM app.t_parent WHERE id = $1 FOR UPDATE', [id]);
        const impatient = new Db({ url: database.urls.worker, poolMax: 1, lockTimeoutMs: 300 });
        let attempts = 0;
        const error = await impatient
          .tx(async () => {
            attempts += 1;
            await impatient.query(lockParent, id);
          })
          .catch((e: unknown) => e)
          .finally(() => impatient.onModuleDestroy());
        expect(error).toBeInstanceOf(DbUnavailableError);
        expect((error as DbUnavailableError).sqlState).toBe('55P03');
        expect(attempts).toBe(1);
      } finally {
        await holder.query('ROLLBACK');
        await holder.end();
      }
    });
  });

  describe('T-DB-02 lockSet in the canonical order', () => {
    it('locks lower ranks first whatever order the caller lists them in', async () => {
      const [parent] = await newParents(1);
      if (parent === undefined) throw new Error('setup');
      await owner.query('INSERT INTO app.t_child (id, parent_id, n) VALUES ($1, $2, 0)', [
        randomUUID(),
        parent,
      ]);
      const holder = await database.connect('worker');
      const probe = await database.connect('worker');
      try {
        // Another session holds the child row, so our lockSet waits at rank 2 …
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM app.t_child WHERE parent_id = $1 FOR UPDATE', [parent]);
        const waiting = db.tx(() =>
          db.lockSet([
            { table: 't_child', keys: [parent] },
            { table: 't_parent', keys: [parent] },
          ]),
        );
        await new Promise((resolve) => setTimeout(resolve, 150));
        // … and by then it already holds the parent (rank 1), although the caller listed it second.
        const nowait = await probe
          .query('SELECT 1 FROM app.t_parent WHERE id = $1 FOR UPDATE NOWAIT', [parent])
          .then(
            () => 'ok',
            (e: unknown) => (e as { code?: string }).code,
          );
        expect(nowait).toBe('55P03');
        await holder.query('ROLLBACK');
        const locked = await waiting;
        expect(locked.get('t_parent')).toEqual([parent]);
        expect(locked.get('t_child')).toEqual([parent]);
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        await holder.end();
        await probe.end();
      }
    });

    it('returns keys ascending and only those that exist', async () => {
      const ids = await newParents(3);
      const missing = randomUUID();
      const locked = await db.tx(() =>
        db.lockSet([
          { table: 't_parent', keys: [...ids].reverse().concat(missing), mode: 'share' },
        ]),
      );
      expect(locked.get('t_parent')).toEqual([...ids].sort());
    });

    it('refuses a lower rank after a higher one, and unknown tables', async () => {
      const [parent] = await newParents(1);
      if (parent === undefined) throw new Error('setup');
      await expect(
        db.tx(async () => {
          await db.lockSet([{ table: 't_child', keys: [parent] }]);
          await db.lockSet([{ table: 't_parent', keys: [parent] }]);
        }),
      ).rejects.toThrow(LockOrderViolation);
      await expect(
        db.tx(() => db.lockSet([{ table: 'plt_outbox', keys: [parent] }])),
      ).rejects.toThrow(LockOrderViolation);
    });

    it('after rolling back to a savepoint, lower ranks may be locked again', async () => {
      const [parent] = await newParents(1);
      if (parent === undefined) throw new Error('setup');
      await db.tx(async () => {
        await db.savepoint('idem');
        await db.lockSet([{ table: 't_child', keys: [parent] }]);
        await db.rollbackToSavepoint('idem');
        await db.lockSet([{ table: 't_parent', keys: [parent] }]);
      });
    });
  });

  describe('savepoints and typed SQL', () => {
    it('rolling back to a savepoint undoes only the work after it', async () => {
      const before = randomUUID();
      const after = randomUUID();
      await db.tx(async () => {
        await db.execute(insertParent, before, 1);
        await db.savepoint('idem');
        await db.execute(insertParent, after, 1);
        await db.rollbackToSavepoint('idem');
      });
      const ids = (await db.query(parentIds)).map((r) => r.id);
      expect(ids).toContain(before);
      expect(ids).not.toContain(after);
    });

    it('rejects unsafe savepoint names', async () => {
      await expect(db.tx(() => db.savepoint('x; DROP TABLE app.t_parent'))).rejects.toThrow(
        /invalid SQL identifier/,
      );
    });

    it('statements must take the time as a parameter (platform spec §3.2)', () => {
      expect(() => defineSql('SELECT now()')).toThrow(DatabaseClockInSqlError);
      expect(() => defineSql('UPDATE x SET at = CURRENT_TIMESTAMP')).toThrow(
        DatabaseClockInSqlError,
      );
      expect(() => defineSql('SELECT 1 WHERE $1::timestamptz < $2')).not.toThrow();
    });

    it('execute returns the number of rows changed', async () => {
      const [id] = await newParents(1);
      if (id === undefined) throw new Error('setup');
      const bump = defineSql<[string]>('UPDATE app.t_parent SET n = n + 1 WHERE id = $1::uuid');
      expect(await db.tx(() => db.execute(bump, id))).toBe(1);
    });
  });
});

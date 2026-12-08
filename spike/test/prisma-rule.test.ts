// Architecture §14.1 item 3 (PD-38 decision rule), Plan P0-06.
// (a) ALS-propagated interactive transactions reach typed raw-SQL lock functions
// (b) SELECT … FOR UPDATE and conditional updates with typed results
// (c) savepoints for §7.4 idempotency
// (d) 100-way concurrent accept: no lost update, p95 within NFR-PERF-01 (writes ≤ 1 s)
// (e) is in drift.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeDb, lockTrip, reserveSeat, backendPid, txId, type Db } from '../src/db.js';
import { API_URL, newId, p95 } from './helpers.js';

let db: Db;
beforeAll(() => { db = makeDb(API_URL, 10); });
afterAll(async () => { await db.close(); });

async function newTrip(capacity: number) {
  const id = newId();
  await db.prisma.spkTrip.create({ data: { id, capacity } });
  return id;
}

describe('(a) transaction propagated through AsyncLocalStorage', () => {
  it('raw SQL and Prisma calls inside inTx share one connection and one transaction', async () => {
    const tripId = await newTrip(3);
    const seen = await db.inTx(async () => {
      const pid1 = await backendPid(db);
      const tx1 = await txId(db);
      await lockTrip(db, tripId);
      await db.current().spkBooking.create({ data: { id: newId(), tripId, status: 'ACCEPTED' } });
      // deeper async hop, as a domain service would make
      const nested = await Promise.resolve().then(async () => ({ pid: await backendPid(db), tx: await txId(db) }));
      // a nested inTx joins the outer transaction
      const inner = await db.inTx(async () => txId(db));
      return { pid1, tx1, nested, inner, inTx: db.inTransaction() };
    });
    expect(seen.inTx).toBe(true);
    expect(seen.nested.pid).toBe(seen.pid1);
    expect(seen.nested.tx).toBe(seen.tx1);
    expect(seen.inner).toBe(seen.tx1);
    expect(db.inTransaction()).toBe(false);
  });

  it('an error rolls back both raw SQL and Prisma writes', async () => {
    const tripId = await newTrip(3);
    await expect(db.inTx(async () => {
      await reserveSeat(db, tripId);
      await db.current().spkBooking.create({ data: { id: newId(), tripId, status: 'ACCEPTED' } });
      throw new Error('boom');
    })).rejects.toThrow('boom');
    const trip = await db.prisma.spkTrip.findUniqueOrThrow({ where: { id: tripId } });
    expect(trip.reserved).toBe(0);
    expect(await db.prisma.spkBooking.count({ where: { tripId } })).toBe(0);
  });
});

describe('(b) FOR UPDATE and conditional updates', () => {
  it('returns typed rows and blocks a second locker until commit', async () => {
    const tripId = await newTrip(1);
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const first = db.inTx(async () => {
      const row = await lockTrip(db, tripId);
      expect(typeof row!.capacity).toBe('number');
      order.push('first-locked');
      await gate;
      order.push('first-commit');
    });
    await new Promise((r) => setTimeout(r, 100));
    const second = db.inTx(async () => {
      await lockTrip(db, tripId);
      order.push('second-locked');
    });
    await new Promise((r) => setTimeout(r, 200));
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['first-locked', 'first-commit', 'second-locked']);
  });

  it('conditional update reports success and refusal', async () => {
    const tripId = await newTrip(1);
    expect(await db.inTx(() => reserveSeat(db, tripId))).toBe(1);
    expect(await db.inTx(() => reserveSeat(db, tripId))).toBeUndefined();
  });
});

describe('(c) savepoints for idempotency (architecture §7.4)', () => {
  it('a business error rolls back to the savepoint and the stored 4xx response commits', async () => {
    const tripId = await newTrip(0); // full: business rule will refuse
    const key = newId();
    await db.inTx(async () => {
      const tx = db.current();
      await tx.pltIdempotencyRecord.create({ data: { actor: 'u1', key, requestHash: 'h', status: 'IN_PROGRESS' } });
      await tx.$executeRawUnsafe('SAVEPOINT idem');
      await tx.spkBooking.create({ data: { id: newId(), tripId, status: 'ACCEPTED' } }); // business write
      const ok = await reserveSeat(db, tripId);
      if (ok === undefined) {
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT idem');
        await tx.pltIdempotencyRecord.update({
          where: { actor_key: { actor: 'u1', key } },
          data: { status: 'DONE', response: { status: 409, code: 'TRIP_FULL' } },
        });
      }
    });
    const rec = await db.prisma.pltIdempotencyRecord.findUniqueOrThrow({ where: { actor_key: { actor: 'u1', key } } });
    expect(rec.status).toBe('DONE');
    expect(rec.response).toEqual({ status: 409, code: 'TRIP_FULL' });
    expect(await db.prisma.spkBooking.count({ where: { tripId } })).toBe(0); // rolled back to savepoint
  });

  it('a concurrent duplicate blocks on the unique key, then sees the stored response', async () => {
    const key = newId();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const first = db.inTx(async () => {
      await db.current().pltIdempotencyRecord.create({ data: { actor: 'u2', key, requestHash: 'h', status: 'IN_PROGRESS' } });
      await gate;
      await db.current().pltIdempotencyRecord.update({
        where: { actor_key: { actor: 'u2', key } }, data: { status: 'DONE', response: { status: 201 } },
      });
    });
    await new Promise((r) => setTimeout(r, 100));
    const dup = db.inTx(async () => {
      await db.current().pltIdempotencyRecord.create({ data: { actor: 'u2', key, requestHash: 'h', status: 'IN_PROGRESS' } });
    }).then(() => 'inserted', (e: { code?: string }) => e.code);
    await new Promise((r) => setTimeout(r, 200));
    release();
    await first;
    expect(await dup).toBe('P2002'); // unique violation after the first commits
    const stored = await db.prisma.pltIdempotencyRecord.findUniqueOrThrow({ where: { actor_key: { actor: 'u2', key } } });
    expect(stored.response).toEqual({ status: 201 });
  });
});

describe('(d) 100-way concurrent accept', () => {
  it('never oversells and keeps p95 within 1 s', async () => {
    const capacity = 10;
    const tripId = await newTrip(capacity);
    const latencies: number[] = [];
    const accept = async () => {
      const t0 = performance.now();
      try {
        return await db.inTx(async () => {
          const trip = await lockTrip(db, tripId);
          if (!trip || trip.reserved >= trip.capacity) return 'FULL';
          await db.current().spkBooking.create({ data: { id: newId(), tripId, status: 'ACCEPTED' } });
          const n = await reserveSeat(db, tripId);
          if (n === undefined) throw new Error('lost update');
          return 'OK';
        });
      } finally {
        latencies.push(performance.now() - t0);
      }
    };
    const results = await Promise.all(Array.from({ length: 100 }, accept));
    const ok = results.filter((r) => r === 'OK').length;
    const trip = await db.prisma.spkTrip.findUniqueOrThrow({ where: { id: tripId } });
    const bookings = await db.prisma.spkBooking.count({ where: { tripId } });
    console.log(`[spike] 100 accepts: ok=${ok} full=${100 - ok} p95=${p95(latencies).toFixed(0)}ms max=${Math.max(...latencies).toFixed(0)}ms`);
    expect(ok).toBe(capacity);
    expect(trip.reserved).toBe(capacity);
    expect(bookings).toBe(capacity);
    expect(p95(latencies)).toBeLessThanOrEqual(1000);
  }, 60_000);
});

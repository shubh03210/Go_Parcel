// Spike version of the kernel `db` (architecture §7.2, TRD §3.2):
// - one interactive transaction per business operation,
// - the transaction travels through AsyncLocalStorage, so callers never pass it by hand,
// - typed raw-SQL lock functions read the current transaction from the same store.
import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from './generated/prisma/client.js';

export type Tx = Prisma.TransactionClient;

export interface Db {
  prisma: PrismaClient;
  /** Runs fn inside one transaction; nested calls join the outer one. */
  inTx<T>(fn: () => Promise<T>): Promise<T>;
  /** The current transaction, or the plain client outside one. */
  current(): Tx | PrismaClient;
  /** True when called inside inTx. */
  inTransaction(): boolean;
  close(): Promise<void>;
}

export function makeDb(connectionString: string, poolMax = 10): Db {
  const adapter = new PrismaPg({ connectionString, max: poolMax });
  const prisma = new PrismaClient({ adapter });
  const als = new AsyncLocalStorage<Tx>();
  return {
    prisma,
    inTx(fn) {
      if (als.getStore()) return fn();
      return prisma.$transaction((tx) => als.run(tx, fn), {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 10_000,
        timeout: 15_000,
      });
    },
    current: () => als.getStore() ?? prisma,
    inTransaction: () => als.getStore() !== undefined,
    close: () => prisma.$disconnect(),
  };
}

// ---- typed raw-SQL functions (the "lockSet" style used by the domain) ----

export interface TripRow {
  id: string;
  capacity: number;
  reserved: number;
}

export async function lockTrip(db: Db, tripId: string): Promise<TripRow | undefined> {
  const rows = await db.current().$queryRaw<TripRow[]>`
    SELECT id, capacity, reserved FROM app.spk_trip WHERE id = ${tripId}::uuid FOR UPDATE`;
  return rows[0];
}

/** Conditional update: reserves one seat only if capacity remains. Returns the new count or undefined. */
export async function reserveSeat(db: Db, tripId: string): Promise<number | undefined> {
  const rows = await db.current().$queryRaw<{ reserved: number }[]>`
    UPDATE app.spk_trip SET reserved = reserved + 1
    WHERE id = ${tripId}::uuid AND reserved < capacity
    RETURNING reserved`;
  return rows[0]?.reserved;
}

export async function backendPid(db: Db): Promise<number> {
  const rows = await db.current().$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return rows[0]!.pid;
}

export async function txId(db: Db): Promise<string> {
  const rows = await db.current().$queryRaw<{ txid: bigint }[]>`SELECT txid_current() AS txid`;
  return String(rows[0]!.txid);
}

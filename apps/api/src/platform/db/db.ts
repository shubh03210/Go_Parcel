// Kernel `db` (architecture §6.4, §7.2; TRD §3.2; platform spec §3.1).
//
// - `tx(work)`: one READ COMMITTED transaction; the transaction client lives in AsyncLocalStorage, so code
//   inside never passes it around. A nested `tx` joins the outer one. The outermost call retries the whole
//   transaction on deadlock (40P01) or serialization failure (40001), at most 3 times.
// - `lockSet(entries)`: row locks in the canonical order (LOCK_ORDER), refusing to go back to a lower rank.
// - `query` / `execute`: typed raw SQL on the current transaction (or a pooled connection outside one).
// - Lock and statement timeouts surface as DbUnavailableError (→ 503 in P1-07).
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { DbUnavailableError, LockOrderViolation, NoTransactionError } from './errors.js';
import { Prisma, PrismaClient } from './generated/prisma/client.js';
import { LOCK_ORDER, type LockOrder } from './lock-order.js';
import type { SqlStatement } from './sql.js';
import { RETRYABLE_SQLSTATES, UNAVAILABLE_SQLSTATES, sqlStateOf } from './sql-state.js';

export interface DbConfig {
  /** Connection string of this process's runtime role (api_rw or worker_rw). */
  readonly url: string;
  /** Pool size; counts against the per-role connection budget (spike report §4b). */
  readonly poolMax: number;
  /** Per transaction (`SET LOCAL`). Defaults: 5 s statement, 3 s lock (platform spec §3.1). */
  readonly statementTimeoutMs?: number;
  readonly lockTimeoutMs?: number;
  /** Retries after the first attempt on 40P01 / 40001. Default 3 (architecture §7.2). */
  readonly maxRetries?: number;
  /** Tests only: a lock order over test tables. */
  readonly lockOrder?: LockOrder;
}

export type TxClient = Prisma.TransactionClient;
export type LockMode = 'update' | 'share';

export interface LockEntry {
  /** A table listed in the lock order. */
  readonly table: string;
  /** Values of the table's lock key (`id` for most tables; see LOCK_ORDER). */
  readonly keys: readonly string[];
  /** FOR UPDATE (default) or FOR SHARE, as the flow table in architecture §7.2 says. */
  readonly mode?: LockMode;
}

interface TxContext {
  readonly client: TxClient;
  /** Highest lock rank taken so far in this transaction. */
  highestRank: number;
  /** Highest rank at each open savepoint; rolling back to it releases the locks taken after it. */
  readonly savepoints: Map<string, number>;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const quoteIdent = (name: string): string => {
  if (!IDENTIFIER.test(name)) throw new Error(`invalid SQL identifier: ${name}`);
  return `"${name}"`;
};

export class Db {
  private readonly prisma: PrismaClient;
  /** Our own pool, so its use can be measured (db.pool_in_use, platform spec §9.3) and readiness pinged. */
  private readonly pool: pg.Pool;
  private pendingPing: Promise<boolean> | undefined;
  private readonly context = new AsyncLocalStorage<TxContext>();
  private readonly statementTimeout: string;
  private readonly lockTimeout: string;
  private readonly maxRetries: number;
  private readonly lockOrder: LockOrder;

  constructor(config: DbConfig) {
    // A connection attempt gives up after 10 s instead of waiting for TCP (stalled database, platform spec §9.4).
    this.pool = new pg.Pool({
      connectionString: config.url,
      max: config.poolMax,
      connectionTimeoutMillis: 10_000,
    });
    // An idle client that loses its connection emits 'error'; without a listener that would crash the process.
    this.pool.on('error', () => undefined);
    this.prisma = new PrismaClient({ adapter: new PrismaPg(this.pool) });
    this.statementTimeout = `${String(config.statementTimeoutMs ?? 5_000)}ms`;
    this.lockTimeout = `${String(config.lockTimeoutMs ?? 3_000)}ms`;
    this.maxRetries = config.maxRetries ?? 3;
    this.lockOrder = config.lockOrder ?? LOCK_ORDER;
  }

  /** Runs `work` in a transaction; joins the current one when called inside `tx`. */
  async tx<T>(work: () => Promise<T>): Promise<T> {
    if (this.context.getStore() !== undefined) return work();
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.runOnce(work);
      } catch (error) {
        const state = sqlStateOf(error);
        const retryable =
          (state !== undefined && RETRYABLE_SQLSTATES.has(state)) ||
          (error as { code?: unknown }).code === 'P2034';
        if (retryable && attempt < this.maxRetries) {
          await sleep(10 + Math.random() * 40);
          continue;
        }
        if (state !== undefined && UNAVAILABLE_SQLSTATES.has(state)) {
          throw new DbUnavailableError(
            state === '55P03' ? 'lock timeout' : 'statement timeout',
            state,
            { cause: error },
          );
        }
        throw error;
      }
    }
  }

  /** True inside `tx`. */
  inTransaction(): boolean {
    return this.context.getStore() !== undefined;
  }

  /**
   * Runs `work` outside the current transaction (platform spec §3.1): inside it `inTransaction()` is false and every
   * statement or `tx` uses its own pooled connection, committing on its own. The surrounding transaction stays open
   * and keeps its locks. For a handler that calls a provider port which must not run inside a transaction, such as
   * `messaging` from `comms.send-whatsapp` (comms spec §5.4).
   */
  detached<T>(work: () => Promise<T>): Promise<T> {
    return this.context.exit(work);
  }

  /** The current transaction client, or the pooled client outside a transaction. */
  client(): TxClient {
    return this.context.getStore()?.client ?? this.prisma;
  }

  /** Runs a typed statement and returns its rows. */
  query<Params extends readonly unknown[], Row>(
    statement: SqlStatement<Params, Row>,
    ...params: Params
  ): Promise<Row[]> {
    return this.client().$queryRawUnsafe<Row[]>(statement.text, ...params);
  }

  /** Runs a typed statement and returns the number of rows it changed. */
  execute<Params extends readonly unknown[]>(
    statement: SqlStatement<Params, unknown>,
    ...params: Params
  ): Promise<number> {
    return this.client().$executeRawUnsafe(statement.text, ...params);
  }

  /**
   * Locks rows in the canonical order: entries sorted by rank, keys ascending inside each table. Throws
   * LockOrderViolation if a rank lower than one already locked in this transaction is requested. Returns the
   * keys actually locked per table (missing rows are simply absent); callers re-check what they read.
   */
  async lockSet(entries: readonly LockEntry[]): Promise<Map<string, string[]>> {
    const ctx = this.requireTx('lockSet');
    const planned = entries
      .filter((entry) => entry.keys.length > 0)
      .map((entry) => {
        const target = this.lockOrder[entry.table];
        if (target === undefined) {
          throw new LockOrderViolation(`${entry.table} has no rank in the canonical lock order`);
        }
        return { entry, target };
      })
      .sort((a, b) => a.target.rank - b.target.rank);

    const lowest = planned[0];
    if (lowest !== undefined && lowest.target.rank < ctx.highestRank) {
      throw new LockOrderViolation(
        `cannot lock ${lowest.entry.table} (rank ${String(lowest.target.rank)}) after rank ${String(ctx.highestRank)}`,
      );
    }

    const locked = new Map<string, string[]>();
    for (const { entry, target } of planned) {
      const keys = [...new Set(entry.keys.map((k) => k.toLowerCase()))].sort();
      const rows = await ctx.client.$queryRawUnsafe<{ k: string }[]>(
        `SELECT ${quoteIdent(target.key)}::text AS k FROM app.${quoteIdent(entry.table)}
          WHERE ${quoteIdent(target.key)} = ANY($1::uuid[])
          ORDER BY ${target.orderBy}
          FOR ${entry.mode === 'share' ? 'SHARE' : 'UPDATE'}`,
        keys,
      );
      locked.set(entry.table, [...new Set(rows.map((r) => r.k))]);
      ctx.highestRank = Math.max(ctx.highestRank, target.rank);
    }
    return locked;
  }

  async savepoint(name: string): Promise<void> {
    const ctx = this.requireTx('savepoint');
    await ctx.client.$executeRawUnsafe(`SAVEPOINT ${quoteIdent(name)}`);
    ctx.savepoints.set(name, ctx.highestRank);
  }

  /** Undoes everything since the savepoint, including its row locks; the savepoint stays usable. */
  async rollbackToSavepoint(name: string): Promise<void> {
    const ctx = this.requireTx('rollbackToSavepoint');
    const rank = ctx.savepoints.get(name);
    if (rank === undefined) throw new Error(`no savepoint ${name} in this transaction`);
    await ctx.client.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${quoteIdent(name)}`);
    ctx.highestRank = rank;
  }

  async releaseSavepoint(name: string): Promise<void> {
    const ctx = this.requireTx('releaseSavepoint');
    if (!ctx.savepoints.has(name)) throw new Error(`no savepoint ${name} in this transaction`);
    await ctx.client.$executeRawUnsafe(`RELEASE SAVEPOINT ${quoteIdent(name)}`);
    ctx.savepoints.delete(name);
  }

  /** Connections of this process's pool currently checked out. */
  poolInUse(): number {
    return this.pool.totalCount - this.pool.idleCount;
  }

  /**
   * Readiness (platform spec §9.4): true when `SELECT 1` answers within `timeoutMs`. One probe at a time;
   * a probe that times out destroys its connection, so a stalled database cannot fill the pool.
   */
  ping(timeoutMs: number): Promise<boolean> {
    this.pendingPing ??= this.probe(timeoutMs).finally(() => {
      this.pendingPing = undefined;
    });
    return this.pendingPing;
  }

  private async probe(timeoutMs: number): Promise<boolean> {
    let client: pg.PoolClient | undefined;
    let released = false;
    let expired = false;
    const release = (destroy: boolean): void => {
      if (client === undefined || released) return;
      released = true;
      client.release(destroy);
    };
    const work = this.pool
      .connect()
      .then(async (c) => {
        client = c;
        if (expired) {
          release(true);
          return false;
        }
        await c.query('SELECT 1');
        release(false);
        return true;
      })
      .catch(() => {
        release(true);
        return false;
      });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        expired = true;
        release(true);
        resolve(false);
      }, timeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Closes the pool (Nest calls this on shutdown). */
  async onModuleDestroy(): Promise<void> {
    await this.prisma.$disconnect();
    if (!this.pool.ended) await this.pool.end();
  }

  private runOnce<T>(work: () => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (client) => {
        await client.$queryRawUnsafe(
          `SELECT set_config('statement_timeout', $1, true) AS st, set_config('lock_timeout', $2, true) AS lt`,
          this.statementTimeout,
          this.lockTimeout,
        );
        return this.context.run({ client, highestRank: -Infinity, savepoints: new Map() }, work);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 5_000,
        timeout: 15_000,
      },
    );
  }

  private requireTx(operation: string): TxContext {
    const ctx = this.context.getStore();
    if (ctx === undefined) throw new NoTransactionError(operation);
    return ctx;
  }
}

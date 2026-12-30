// Kernel `idempotency` (architecture §7.4; platform spec §4.2).
//
// One business transaction per request: claim the key, SAVEPOINT idem, run the handler, store the response
// encrypted, COMMIT. A deterministic 4xx rolls back to the savepoint (business writes undone), runs the
// after-rollback hooks, and stores the error. A 5xx (or 429) rolls back everything and stores nothing.
//
// Claiming uses INSERT … ON CONFLICT: a concurrent duplicate blocks on the primary key until the first
// transaction ends. If the first committed, the duplicate claims nothing and replays the stored response
// (same hash) or gets 409 IDEMPOTENCY_KEY_REUSED. If the first rolled back, the duplicate's insert goes
// through and it runs normally. An expired record (≥ 24 h) is taken over in the same statement.
import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, Logger } from '@nestjs/common';
import type { Actor } from '@goparcel/contracts';
import { Clock } from '../clock/clock.js';
import { Crypto } from '../crypto/crypto.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';
import { DomainError } from '../errors/domain-error.js';
import { toProblem } from '../errors/problem.js';
import { StoredResponse } from '../errors/stored-response.js';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const SAVEPOINT = 'idem';

const claim = defineSql<[string, string, string, Buffer, Date, Date], { claimed: number }>(`
  INSERT INTO app.plt_idempotency_record
    (actor_type, actor_id, key, request_hash, status, created_at, expires_at)
  VALUES ($1, $2::uuid, $3::uuid, $4, 'IN_PROGRESS', $5::timestamptz, $6::timestamptz)
  ON CONFLICT (actor_type, actor_id, key) DO UPDATE
    SET request_hash = EXCLUDED.request_hash, status = 'IN_PROGRESS', response_status = NULL,
        response_body_enc = NULL, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at
    WHERE app.plt_idempotency_record.expires_at <= EXCLUDED.created_at
  RETURNING 1 AS claimed`);

const readRecord = defineSql<
  [string, string, string],
  {
    request_hash: Uint8Array;
    status: string;
    response_status: number | null;
    response_body_enc: Uint8Array | null;
  }
>(`
  SELECT request_hash, status, response_status, response_body_enc
    FROM app.plt_idempotency_record
   WHERE actor_type = $1 AND actor_id = $2::uuid AND key = $3::uuid`);

const complete = defineSql<[string, string, string, number, Buffer]>(`
  UPDATE app.plt_idempotency_record
     SET status = 'COMPLETED', response_status = $4::smallint, response_body_enc = $5
   WHERE actor_type = $1 AND actor_id = $2::uuid AND key = $3::uuid`);

export type AfterRollbackHook = () => Promise<void>;

export interface IdempotentRequest {
  readonly actor: Actor;
  /** The `Idempotency-Key` UUID, lower case. */
  readonly key: string;
  /** SHA-256 from requestHash(). */
  readonly hash: Buffer;
  /** Status Nest will send for a normal return (201 for POST unless @HttpCode says otherwise). */
  readonly successStatus: number;
  readonly requestId: string | undefined;
}

type Outcome<T> =
  | { readonly kind: 'ran'; readonly result: T }
  | {
      readonly kind: 'stored';
      readonly status: number;
      readonly body: string;
      readonly replayed: boolean;
    };

const scope = new AsyncLocalStorage<AfterRollbackHook[]>();
/** The success status a use case chose with `respondWith` (e.g. 200 instead of 201 for an existing resource). */
const statusScope = new AsyncLocalStorage<{ status?: number }>();

@Injectable()
export class Idempotency {
  private readonly logger = new Logger('Idempotency');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
  ) {}

  /**
   * Registers work that must survive a 4xx (attempt-counter rule, schema §1.3a): it runs after
   * ROLLBACK TO SAVEPOINT idem, in the same transaction, before the error is stored. Rolling back to the
   * savepoint released every row lock taken by the use case, so a hook must lock again (db.lockSet) the
   * rows it writes. Only valid inside an idempotent request.
   */
  static afterRollback(hook: AfterRollbackHook): void {
    const hooks = scope.getStore();
    if (hooks === undefined)
      throw new Error('Idempotency.afterRollback outside an idempotent request');
    hooks.push(hook);
  }

  /**
   * Sends `status` instead of the route's success status (a POST that finds the resource already there answers 200,
   * not 201; money spec §6.1). The status is stored with the response, so a replay sends it too. Only valid inside
   * an idempotent request.
   */
  static respondWith(status: number): void {
    const box = statusScope.getStore();
    if (box === undefined) throw new Error('Idempotency.respondWith outside an idempotent request');
    box.status = status;
  }

  /** True inside an idempotent request (or `runExempt`), where `afterRollback` may be used. */
  static inRequest(): boolean {
    return scope.getStore() !== undefined;
  }

  /**
   * For an idempotency-exempt route whose use case counts failed attempts (access spec §4.2: "the kernel's
   * savepoint is used the same way"; schema §1.3a). One transaction with `SAVEPOINT idem` and the
   * after-rollback hooks exactly as `run`, but no record is claimed or stored. On a deterministic 4xx the
   * savepoint is rolled back, the hooks run, the transaction commits, and the error is thrown. A 5xx or 429
   * rolls back everything. Inside an idempotent request (hooks already collected), `work` simply joins it.
   */
  async runExempt<T>(work: () => Promise<T>): Promise<T> {
    if (scope.getStore() !== undefined) return work();
    const outcome = await this.db.tx(
      async (): Promise<
        { readonly ok: true; readonly result: T } | { readonly ok: false; readonly error: unknown }
      > => {
        await this.db.savepoint(SAVEPOINT);
        const hooks: AfterRollbackHook[] = [];
        try {
          return { ok: true, result: await scope.run(hooks, work) };
        } catch (error) {
          const problem = toProblem(error, undefined);
          if (problem.status < 400 || problem.status >= 500 || problem.code === 'RATE_LIMITED') {
            throw error;
          }
          await this.db.rollbackToSavepoint(SAVEPOINT);
          for (const hook of hooks) await hook();
          return { ok: false, error };
        }
      },
    );
    if (outcome.ok) return outcome.result;
    throw outcome.error;
  }

  /** Runs `work` once per (actor, key); returns its result or throws a StoredResponse to send instead. */
  async run<T>(request: IdempotentRequest, work: () => Promise<T>): Promise<T> {
    const { type, id } = request.actor;
    const context = `plt_idempotency_record.response_body_enc:${type}:${id}:${request.key}`;

    const outcome = await this.db.tx(async (): Promise<Outcome<T>> => {
      const now = this.clock.now();
      const expires = new Date(now.getTime() + IDEMPOTENCY_TTL_MS);
      const claimed = await this.db.query(claim, type, id, request.key, request.hash, now, expires);
      if (claimed.length === 0) return this.replay(request, context);

      await this.db.savepoint(SAVEPOINT);
      const hooks: AfterRollbackHook[] = [];
      try {
        const box: { status?: number } = {};
        const result = await statusScope.run(box, () => scope.run(hooks, work));
        const body = result === undefined ? '' : JSON.stringify(result);
        const status = box.status ?? request.successStatus;
        await this.store(request, context, status, body);
        if (status !== request.successStatus) {
          // Nest would send the route's status: the filter writes this one byte for byte instead.
          return { kind: 'stored', status, body, replayed: false };
        }
        return { kind: 'ran', result };
      } catch (error) {
        if (error instanceof StoredResponse) throw error;
        const problem = toProblem(error, request.requestId);
        // Not deterministic: nothing is stored and the whole transaction rolls back, so a retry runs again.
        if (problem.status >= 500 || problem.code === 'RATE_LIMITED') throw error;
        if (problem.status >= 400) {
          await this.db.rollbackToSavepoint(SAVEPOINT);
          for (const hook of hooks) await hook();
        }
        const body = JSON.stringify(problem);
        await this.store(request, context, problem.status, body);
        return { kind: 'stored', status: problem.status, body, replayed: false };
      }
    });

    if (outcome.kind === 'ran') return outcome.result;
    throw new StoredResponse(outcome.status, outcome.body, outcome.replayed);
  }

  private async store(
    request: IdempotentRequest,
    context: string,
    status: number,
    body: string,
  ): Promise<void> {
    const sealed = await this.crypto.encrypt(Buffer.from(body, 'utf8'), context);
    const { type, id } = request.actor;
    await this.db.execute(complete, type, id, request.key, status, sealed);
  }

  private async replay(request: IdempotentRequest, context: string): Promise<Outcome<never>> {
    const { type, id } = request.actor;
    const [record] = await this.db.query(readRecord, type, id, request.key);
    if (record === undefined) {
      // The holder's row vanished between the statements (purged): ask the client to retry.
      throw new DomainError('IDEMPOTENCY_KEY_REUSED');
    }
    if (!Buffer.from(record.request_hash).equals(request.hash)) {
      throw new DomainError('IDEMPOTENCY_KEY_REUSED');
    }
    if (record.status !== 'COMPLETED' || record.response_status === null) {
      this.logger.warn(
        `record ${type} key ${request.key} still IN_PROGRESS after its holder ended`,
      );
      throw new DomainError('IDEMPOTENCY_KEY_REUSED');
    }
    const body =
      record.response_body_enc === null
        ? ''
        : (await this.crypto.decrypt(Buffer.from(record.response_body_enc), context)).toString(
            'utf8',
          );
    return { kind: 'stored', status: record.response_status, body, replayed: true };
  }
}

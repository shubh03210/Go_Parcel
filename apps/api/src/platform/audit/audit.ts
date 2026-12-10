// Kernel `audit` (architecture §10.5; platform spec §7.3). Writes plt_audit_log on the current transaction,
// with the actor and request id from the request context. P1-12 adds the writer that switches need;
// P1-14 completes the component (masking of personal fields, AUTHZ_DENIED).
import type { Actor } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { NoTransactionError } from '../db/errors.js';
import { defineSql } from '../db/sql.js';
import { RequestContext } from '../request/request-context.js';

export interface AuditEntry {
  /** What was done, e.g. `SWITCH_PAUSE`. */
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly reasonCode?: string | null;
  readonly note?: string | null;
  /** Non-personal state before and after (masking arrives with P1-14). */
  readonly before?: unknown;
  readonly after?: unknown;
  /** Defaults to the request context's actor. */
  readonly actor?: Actor;
}

const insertAudit = defineSql<
  [
    string,
    Date,
    string,
    string | null,
    string,
    string,
    string | null,
    string | null,
    string | null,
    string | null,
    string | null,
    string | null,
  ]
>(`
  INSERT INTO app.plt_audit_log
    (id, created_at, actor_type, actor_id, action, entity_type, entity_id, reason_code, note, before, after, request_id)
  VALUES ($1::uuid, $2::timestamptz, $3, $4::uuid, $5, $6, $7::uuid, $8, $9, $10::jsonb, $11::jsonb, $12)`);

@Injectable()
export class Audit {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Records one entry on the current transaction; throws outside one or without an actor. */
  async record(entry: AuditEntry): Promise<void> {
    if (!this.db.inTransaction()) throw new NoTransactionError('audit.record');
    const actor = entry.actor ?? RequestContext.actor();
    if (actor === undefined) throw new Error(`audit ${entry.action}: no actor`);
    const now = this.clock.now();
    const json = (value: unknown): string | null =>
      value === undefined ? null : JSON.stringify(value);
    await this.db.execute(
      insertAudit,
      uuidv7({ msecs: now.getTime() }),
      now,
      actor.type,
      actor.type === 'SYSTEM' ? null : actor.id,
      entry.action,
      entry.entityType,
      entry.entityId,
      entry.reasonCode ?? null,
      entry.note ?? null,
      json(entry.before),
      json(entry.after),
      RequestContext.requestId() ?? null,
    );
  }
}

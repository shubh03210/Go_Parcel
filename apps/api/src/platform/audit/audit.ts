// Kernel `audit` (architecture §10.5; platform spec §7.3; PRD ADMIN common AC 1–2, BR-19). Writes
// plt_audit_log on the **current** transaction, with the actor and request id from the request context, so
// an audited command and its audit row commit or roll back together. `before` / `after` are masked first.
// Denied staff commands are recorded in their own short transaction, because the command never runs.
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
  /** State before and after; masked before writing (`Audit.mask`). */
  readonly before?: unknown;
  readonly after?: unknown;
  /** Defaults to the request context's actor. */
  readonly actor?: Actor;
}

export const REDACTED = '[redacted]';

/**
 * Words that mark a field as personal (by whole word of its camelCase or snake_case name). Such a field is
 * written as "[redacted]", unless it is itself a masked form (`…Last4`, `…Masked`, `…_last4`, `…_masked`).
 */
const PERSONAL_WORDS = new Set([
  'phone',
  'mobile',
  'email',
  'name',
  'address',
  'pincode',
  'dob',
  'birth',
  'pnr',
  'seat',
  'otp',
  'code',
  'token',
  'password',
  'secret',
  'document',
  'aadhaar',
  'pan',
  'account',
  'ifsc',
  'upi',
  'vpa',
  'lat',
  'lng',
  'latitude',
  'longitude',
  'location',
  'ip',
]);

/** Non-personal fields that contain a personal word (codes and names the platform itself defines). */
const SAFE_FIELDS = new Set([
  'reasonCode',
  'reason_code',
  'errorCode',
  'error_code',
  'eventName',
  'event_name',
]);

const words = (field: string): string[] =>
  field
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[_\W]+/)
    .filter(Boolean);

const isMaskedForm = (field: string): boolean => /(last4|masked)$/i.test(field);
/** Ciphertext and blind indexes are never written (platform spec §7.3). */
const isSecretMaterial = (field: string): boolean => /(_enc|Enc|_hmac|Hmac)$/.test(field);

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
  private readonly personalFields = new Map<string, ReadonlySet<string>>();

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /**
   * Fields of an entity type that are personal although their names do not say so; each module registers
   * them from its contract schema.
   */
  registerPersonalFields(entityType: string, fields: readonly string[]): void {
    const known = this.personalFields.get(entityType) ?? new Set<string>();
    this.personalFields.set(entityType, new Set([...known, ...fields]));
  }

  /** Masks personal fields and drops ciphertext and blind indexes, through objects and arrays. */
  mask(value: unknown, entityType?: string): unknown {
    const extra = entityType === undefined ? undefined : this.personalFields.get(entityType);
    const walk = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(walk);
      if (v === null || typeof v !== 'object' || v instanceof Date) return v;
      const out: Record<string, unknown> = {};
      for (const [field, child] of Object.entries(v as Record<string, unknown>)) {
        if (isSecretMaterial(field) || child instanceof Uint8Array) continue;
        const personal =
          !SAFE_FIELDS.has(field) &&
          !isMaskedForm(field) &&
          (extra?.has(field) === true || words(field).some((w) => PERSONAL_WORDS.has(w)));
        out[field] = personal && child !== null && child !== undefined ? REDACTED : walk(child);
      }
      return out;
    };
    return walk(value);
  }

  /** Records one entry on the current transaction; throws outside one or without an actor. */
  async record(entry: AuditEntry): Promise<void> {
    if (!this.db.inTransaction()) throw new NoTransactionError('audit.record');
    const actor = entry.actor ?? RequestContext.actor();
    if (actor === undefined) throw new Error(`audit ${entry.action}: no actor`);
    const now = this.clock.now();
    const json = (value: unknown): string | null =>
      value === undefined ? null : JSON.stringify(this.mask(value, entry.entityType));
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

  /**
   * A staff command refused by `authz` (PRD ADMIN common AC 1): `AUTHZ_DENIED` with the attempted command, in
   * its own short transaction (the request fails, so it must not depend on the command's transaction).
   */
  async recordDenied(actor: Actor, command: string): Promise<void> {
    if (this.db.inTransaction()) throw new Error('recordDenied must run outside a transaction');
    await this.db.tx(() => this.record(Audit.deniedEntry(actor, command)));
  }

  /**
   * The `AUTHZ_DENIED` entry for a refused staff command. A refusal found inside a request's transaction (the
   * approver of a two-person command, platform spec §7.2) records it with an after-rollback hook instead.
   */
  static deniedEntry(actor: Actor, command: string): AuditEntry {
    return {
      action: 'AUTHZ_DENIED',
      entityType: 'command',
      entityId: null,
      note: command,
      actor,
      after: { command, roles: actor.roles ?? [] },
    };
  }
}

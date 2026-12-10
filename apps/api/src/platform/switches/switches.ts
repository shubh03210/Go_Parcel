// Kernel `switches` (architecture §7.7, PD-40, BR-44; platform spec §6.4). Reads come from a per-process
// cache (at most 5 s old; the worker also reloads at once on `platform.switch.changed`). Use cases that must
// read inside their transaction (accept, publish, payout run) call requireOnTx, which reads the rows directly
// as a plain read, no lock (arch §7.2). Pause is one senior administrator; resume only through an executed
// approval with two different senior administrators. Who may call these (the senior-admin role) is decided
// by `authz` (P1-14) and the backoffice endpoints, not here.
import {
  type GlobalSwitchKey,
  SCOPED_SWITCH,
  type SwitchKey,
  type SwitchRef,
  type SwitchState,
} from '@goparcel/contracts';
import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Approvals } from '../approvals/approvals.js';
import { Audit } from '../audit/audit.js';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';
import { DomainError } from '../errors/domain-error.js';
import { OnEvent } from '../outbox/on-event.js';
import { Outbox } from '../outbox/outbox.js';

export const SWITCH_CACHE_MS = 5_000;
export const SWITCHES_OPTIONS = Symbol('SWITCHES_OPTIONS');

export interface SwitchesOptions {
  /** Cache lifetime; default 5 s (architecture §7.7). */
  readonly cacheMs?: number;
}

/** An approval that has been executed by a second senior administrator (platform spec §7.2). */
export interface ExecutedApproval {
  readonly approvalId: string;
  readonly proposedBy: string;
  readonly approvedBy: string;
}

interface Row {
  id: string;
  key: string;
  scope_id: string | null;
  state: SwitchState;
}

const readAll = defineSql<[], Row>(
  'SELECT id::text, key, scope_id::text, state FROM app.plt_switch',
);
const readSome = defineSql<[string[], (string | null)[]], Row>(`
  SELECT s.id::text, s.key, s.scope_id::text, s.state
    FROM app.plt_switch s
    JOIN unnest($1::text[], $2::uuid[]) AS r(key, scope_id)
      ON s.key = r.key AND s.scope_id IS NOT DISTINCT FROM r.scope_id`);
const readOne = defineSql<[string, string | null], Row>(`
  SELECT id::text, key, scope_id::text, state FROM app.plt_switch
   WHERE key = $1 AND scope_id IS NOT DISTINCT FROM $2::uuid`);
/** Changes the state only if it is still `from` (concurrent changes: one wins, the other sees no row). */
const setState = defineSql<
  [string, SwitchState, SwitchState, string | null, string, string | null, Date],
  { id: string }
>(`
  UPDATE app.plt_switch
     SET state = $3, reason = $4, changed_by_staff_id = $5::uuid, approval_id = $6::uuid, changed_at = $7
   WHERE id = $1::uuid AND state = $2
  RETURNING id::text`);
/** City-pair switches have no row until first changed; a missing row is ON. */
const insertCityPair = defineSql<
  [string, string, SwitchState, string, string | null, Date],
  { id: string }
>(`
  INSERT INTO app.plt_switch (id, key, scope_id, state, reason, changed_by_staff_id, approval_id, changed_at)
  VALUES ($1::uuid, 'SWITCH-CITY-PAIR', $2::uuid, $3, $4, $5::uuid, NULL, $6)
  ON CONFLICT (key, scope_id) DO NOTHING
  RETURNING id::text`);
const insertChange = defineSql<
  [string, Date, string, string | null, SwitchState, SwitchState, string, string | null, string]
>(`
  INSERT INTO app.plt_switch_change
    (id, created_at, key, scope_id, from_state, to_state, changed_by_staff_id, approval_id, reason)
  VALUES ($1::uuid, $2, $3, $4::uuid, $5, $6, $7::uuid, $8::uuid, $9)`);

const cacheKey = (key: string, scopeId: string | null): string => `${key}|${scopeId ?? ''}`;

function refOf(ref: SwitchRef): { key: SwitchKey; scopeId: string | null } {
  return typeof ref === 'string'
    ? { key: ref, scopeId: null }
    : { key: ref.key, scopeId: ref.scopeId };
}

function checkScope(key: SwitchKey, scopeId: string | null): void {
  if ((key === SCOPED_SWITCH) !== (scopeId !== null)) {
    throw new Error(
      `${key}: ${key === SCOPED_SWITCH ? 'needs a city-pair scope' : 'takes no scope'}`,
    );
  }
}

@Injectable()
export class Switches implements OnModuleInit {
  private readonly logger = new Logger('Switches');
  private states = new Map<string, SwitchState>();
  private loadedAt: number | null = null;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly audit: Audit,
    @Optional() @Inject(SWITCHES_OPTIONS) private readonly options: SwitchesOptions = {},
    @Optional() private readonly approvals?: Approvals,
  ) {}

  async onModuleInit(): Promise<void> {
    // Resume is a two-person command (PRD §3.5 ✋): it runs only as an executed approval.
    this.approvals?.register('SWITCH_RESUME', async (payload, context) => {
      const { key, scopeId, reason } = payload as {
        key: SwitchKey;
        scopeId: string | null;
        reason: string;
      };
      await this.resume(key, scopeId, reason, context);
    });
    await this.reload();
  }

  /** True once the cache has been loaded (readiness, platform spec §9.4). */
  isLoaded(): boolean {
    return this.loadedAt !== null;
  }

  /** Cached read (≤ 5 s). A missing city-pair row counts as ON. */
  async isOn(key: GlobalSwitchKey): Promise<boolean>;
  async isOn(key: typeof SCOPED_SWITCH, scopeId: string): Promise<boolean>;
  async isOn(key: SwitchKey, scopeId?: string): Promise<boolean> {
    const scope = scopeId ?? null;
    checkScope(key, scope);
    await this.fresh();
    return (this.states.get(cacheKey(key, scope)) ?? 'ON') === 'ON';
  }

  /** Throws SERVICE_PAUSED if any switch is PAUSED (cached read). */
  async requireOn(refs: readonly SwitchRef[]): Promise<void> {
    await this.fresh();
    const paused = refs.map(refOf).filter(({ key, scopeId }) => {
      checkScope(key, scopeId);
      return this.states.get(cacheKey(key, scopeId)) === 'PAUSED';
    });
    if (paused.length > 0)
      throw new DomainError('SERVICE_PAUSED', { switches: paused.map((p) => p.key) });
  }

  /** Same check read directly inside the current transaction, without the cache and without a lock. */
  async requireOnTx(refs: readonly SwitchRef[]): Promise<void> {
    if (!this.db.inTransaction()) throw new Error('requireOnTx must run inside db.tx');
    const wanted = refs.map(refOf);
    for (const { key, scopeId } of wanted) checkScope(key, scopeId);
    if (wanted.length === 0) return;
    const rows = await this.db.query(
      readSome,
      wanted.map((w) => w.key),
      wanted.map((w) => w.scopeId),
    );
    const paused = rows.filter((r) => r.state === 'PAUSED');
    if (paused.length > 0)
      throw new DomainError('SERVICE_PAUSED', { switches: paused.map((p) => p.key) });
  }

  /** One senior administrator; takes effect at once. Returns false if it was already PAUSED. */
  async pause(
    key: SwitchKey,
    scopeId: string | null,
    reason: string,
    staffId: string,
  ): Promise<boolean> {
    return await this.change(key, scopeId, 'PAUSED', reason, staffId, null);
  }

  /**
   * Only through an executed approval (the `SWITCH_RESUME` action handler, P1-14): two different senior
   * administrators. Returns false if it was already ON.
   */
  async resume(
    key: SwitchKey,
    scopeId: string | null,
    reason: string,
    approval: ExecutedApproval,
  ): Promise<boolean> {
    if (approval.approvedBy === approval.proposedBy) {
      throw new DomainError('FORBIDDEN', { reason: 'resume needs two different administrators' });
    }
    return await this.change(key, scopeId, 'ON', reason, approval.approvedBy, approval.approvalId);
  }

  /** Reloads every switch now. Concurrent callers share one load. */
  reload(): Promise<void> {
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** Worker: refresh at once when a switch changes (platform spec §5.6). */
  @OnEvent('platform.switch.changed', { handler: 'platform.refresh-switch-cache' })
  async onSwitchChanged(): Promise<void> {
    await this.reload();
  }

  /** Writes plt_switch, plt_switch_change, plt_audit_log and the event in one transaction. */
  private change(
    key: SwitchKey,
    scopeId: string | null,
    to: SwitchState,
    reason: string,
    staffId: string,
    approvalId: string | null,
  ): Promise<boolean> {
    checkScope(key, scopeId);
    if (reason.trim() === '') throw new Error(`${key}: a reason is required`);
    const from: SwitchState = to === 'ON' ? 'PAUSED' : 'ON';
    return this.db.tx(async () => {
      const now = this.clock.now();
      const [row] = await this.db.query(readOne, key, scopeId);
      let id: string | undefined;
      if (row === undefined) {
        if (key !== SCOPED_SWITCH) throw new Error(`${key} has no row (seed missing)`);
        if (to === 'ON') return false; // a missing city-pair row is already ON
        [{ id } = { id: undefined }] = await this.db.query(
          insertCityPair,
          uuidv7({ msecs: now.getTime() }),
          scopeId ?? '',
          to,
          reason,
          staffId,
          now,
        );
      } else {
        [{ id } = { id: undefined }] = await this.db.query(
          setState,
          row.id,
          from,
          to,
          reason,
          staffId,
          approvalId,
          now,
        );
      }
      if (id === undefined) return false; // already in the target state
      await this.db.execute(
        insertChange,
        uuidv7({ msecs: now.getTime() }),
        now,
        key,
        scopeId,
        from,
        to,
        staffId,
        approvalId,
        reason,
      );
      await this.audit.record({
        action: to === 'PAUSED' ? 'SWITCH_PAUSE' : 'SWITCH_RESUME',
        entityType: 'plt_switch',
        entityId: id,
        note: reason,
        before: { key, scopeId, state: from },
        after: { key, scopeId, state: to, approvalId },
        actor: { type: 'STAFF', id: staffId },
      });
      await this.outbox.emit({
        name: 'platform.switch.changed',
        aggregateType: 'switch',
        aggregateId: id,
        payload: { key, scopeId, state: to },
      });
      // Caches (this process included) see the change within the 5 s bound, or at once on the event.
      return true;
    });
  }

  private async fresh(): Promise<void> {
    const cacheMs = this.options.cacheMs ?? SWITCH_CACHE_MS;
    if (this.loadedAt === null || this.clock.now().getTime() - this.loadedAt >= cacheMs) {
      await this.reload();
    }
  }

  private async load(): Promise<void> {
    const rows = await this.db.query(readAll);
    const states = new Map<string, SwitchState>();
    for (const row of rows) states.set(cacheKey(row.key, row.scope_id), row.state);
    this.states = states;
    this.loadedAt = this.clock.now().getTime();
    const paused = rows.filter((r) => r.state === 'PAUSED').length;
    if (paused > 0) this.logger.log(`${String(paused)} switch(es) paused`);
  }
}

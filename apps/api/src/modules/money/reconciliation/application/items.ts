// Reconciliation items (money spec §13.1; architecture §8.6 reconciliation table; P5-09). One OPEN item per
// `(type, provider_ref)`; an item already RESOLVED is never opened again. Items of type MISSING_AT_PROVIDER and
// AMOUNT_MISMATCH place a `RECONCILIATION` hold on their booking (`sourceRef = recon:<itemId>`, §8.2); a
// RETRIES_EXHAUSTED item does when the booking has payable items. Resolving an item (the job for the automatic types,
// FINANCE with `RECONCILIATION_RESOLVE` and a reason code otherwise) releases its holds. Items take no lock rank
// (§2.4); a hold locks items (12) → hold (13).
import {
  type Actor,
  type ReconciliationItemType,
  type ReconciliationTargetType,
  roleMayRun,
  STAFF_REASON_CODE,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Audit } from '../../../../platform/audit/index.js';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { Holds } from '../../payables/application/holds.js';
import { insertPayStateEvent } from '../../payments/infrastructure/attempt.sql.js';
import {
  activeHoldsOfSource,
  bookingHasPayableItems,
  itemById,
  itemsMissingTheirHold,
  openItems,
  type ReconciliationItemRow,
  resolveItem,
  upsertOpenItem,
} from '../infrastructure/reconciliation.sql.js';

export const RECONCILIATION_AGGREGATE = 'pay_reconciliation_item';
export const RECONCILE_ITEMS_METRIC = 'money.reconcile.items_total';
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const HOLDING_TYPES: readonly ReconciliationItemType[] = [
  'MISSING_AT_PROVIDER',
  'AMOUNT_MISMATCH',
  'RETRIES_EXHAUSTED',
];

const IST_OFFSET_MS = 5.5 * 60 * 60_000;
/** The IST calendar day of an instant, `YYYY-MM-DD`. */
export const istDate = (at: Date): string =>
  new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

export interface OpenItemInput {
  readonly type: ReconciliationItemType;
  readonly providerRef: string;
  readonly runDate: string;
  readonly expectedPaise?: number | null;
  readonly actualPaise?: number | null;
  readonly bookingId?: string | null;
  readonly target?: { readonly type: ReconciliationTargetType; readonly id: string } | null;
}

export interface ReconciliationItemView {
  readonly id: string;
  readonly type: ReconciliationItemType;
  readonly runDate: string;
  readonly providerRef: string | null;
  readonly expectedPaise: number | null;
  readonly actualPaise: number | null;
  readonly bookingId: string | null;
  readonly targetType: ReconciliationTargetType | null;
  readonly targetId: string | null;
  readonly createdAt: Date;
}

const toView = (r: ReconciliationItemRow): ReconciliationItemView => ({
  id: r.id,
  type: r.type,
  runDate: r.run_date,
  providerRef: r.provider_ref,
  expectedPaise: r.expected_paise,
  actualPaise: r.actual_paise,
  bookingId: r.booking_id,
  targetType: r.target_type,
  targetId: r.target_id,
  createdAt: r.created_at,
});

@Injectable()
export class ReconciliationItems {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly audit: Audit,
    private readonly metrics: Metrics,
    private readonly holds: Holds,
  ) {}

  /**
   * Opens the item, or updates the open one. Returns undefined when an item of the type and reference was already
   * resolved. A created MISSING_AT_PROVIDER / AMOUNT_MISMATCH item with a booking places its hold in the same
   * transaction (joins the caller's).
   */
  async open(input: OpenItemInput): Promise<{ id: string; created: boolean } | undefined> {
    return this.db.tx(async () => {
      const [row] = await this.db.query(
        upsertOpenItem,
        uuidv7(),
        this.clock.now(),
        input.runDate,
        input.type,
        input.providerRef,
        input.expectedPaise ?? null,
        input.actualPaise ?? null,
        input.bookingId ?? null,
        input.target?.type ?? null,
        input.target?.id ?? null,
      );
      if (row === undefined) return undefined;
      if (row.created) {
        this.metrics.emit(RECONCILE_ITEMS_METRIC, 1, 'Count', { type: input.type });
        if (input.type === 'MISSING_AT_PROVIDER' || input.type === 'AMOUNT_MISMATCH') {
          await this.ensureHold(row.id);
        }
      }
      return row;
    });
  }

  /**
   * The item's `RECONCILIATION` hold on its booking (idempotent on `recon:<itemId>`): MISSING_AT_PROVIDER and
   * AMOUNT_MISMATCH always, RETRIES_EXHAUSTED only when the booking has payable items. False when none applies.
   */
  async ensureHold(itemId: string): Promise<boolean> {
    return this.db.tx(async () => {
      const [item] = await this.db.query(itemById, itemId);
      if (item?.status !== 'OPEN' || item.booking_id === null) return false;
      if (!HOLDING_TYPES.includes(item.type)) return false;
      if (item.type === 'RETRIES_EXHAUSTED') {
        const [has] = await this.db.query(bookingHasPayableItems, item.booking_id);
        if (has?.found !== true) return false;
      }
      await this.holds.place({
        type: 'RECONCILIATION',
        targetType: 'BOOKING',
        targetId: item.booking_id,
        reason: item.type,
        sourceRef: `recon:${item.id}`,
        actor: SYSTEM,
      });
      return true;
    });
  }

  /** Places the missing holds of open items (each in its own transaction); returns how many were placed. */
  async ensureHolds(limit = 500): Promise<number> {
    let placed = 0;
    for (const { id } of await this.db.query(itemsMissingTheirHold, limit)) {
      if (await this.ensureHold(id)) placed += 1;
    }
    return placed;
  }

  /** The job's automatic resolution (SETTLEMENT_PENDING found, ORPHAN_CAPTURE / STATUS_MISMATCH applied). */
  resolveBySystem(itemId: string, resolution: string): Promise<boolean> {
    return this.resolveAs(itemId, SYSTEM, resolution);
  }

  /**
   * Staff command `RECONCILIATION_RESOLVE` ⚠ (§13.1; OP-8, endpoint P9-05): FINANCE with a reason code, audited.
   * Unknown item → `NOT_FOUND`; an item no longer open → `STATE_CONFLICT`.
   */
  async resolveByStaff(itemId: string, staff: Actor, reason: string): Promise<void> {
    if (staff.type !== 'STAFF' || !roleMayRun(staff.roles ?? [], 'RECONCILIATION_RESOLVE')) {
      throw new DomainError('FORBIDDEN');
    }
    if (!STAFF_REASON_CODE.test(reason)) throw new DomainError('VALIDATION_FAILED');
    await this.db.tx(async () => {
      const [item] = await this.db.query(itemById, itemId);
      if (item === undefined) throw new DomainError('NOT_FOUND');
      if (!(await this.resolveAs(itemId, staff, reason))) {
        throw new DomainError('STATE_CONFLICT', { reason: 'NOT_OPEN' });
      }
      await this.audit.record({
        action: 'RECONCILIATION_RESOLVE',
        entityType: RECONCILIATION_AGGREGATE,
        entityId: itemId,
        reasonCode: reason,
        actor: staff,
        after: { type: item.type, status: 'RESOLVED' },
      });
    });
  }

  /** Open items, oldest first (finance console P9-05). */
  async listOpen(limit = 200): Promise<ReconciliationItemView[]> {
    return (await this.db.query(openItems, limit)).map(toView);
  }

  /** OPEN → RESOLVED with its state event, then the item's holds are released (§8.2). */
  private resolveAs(itemId: string, actor: Actor, resolution: string): Promise<boolean> {
    return this.db.tx(async () => {
      const now = this.clock.now();
      const actorId = actor.type === 'SYSTEM' ? null : actor.id;
      const [resolved] = await this.db.query(resolveItem, itemId, now, resolution, actorId);
      if (resolved === undefined) return false;
      await this.db.execute(
        insertPayStateEvent,
        uuidv7(),
        now,
        RECONCILIATION_AGGREGATE,
        itemId,
        'OPEN',
        'RESOLVED',
        resolution,
        actor.type,
        actorId,
        RequestContext.requestId() ?? 'none',
      );
      for (const hold of await this.db.query(activeHoldsOfSource, `recon:${itemId}`)) {
        await this.holds.release(hold.id, SYSTEM, 'RECONCILIATION_RESOLVED');
      }
      return true;
    });
  }
}

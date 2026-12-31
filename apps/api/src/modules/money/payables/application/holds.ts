// Payout holds (money spec §8.2; BR-17; architecture §8.7 "Hold"; P5-06): `DISPUTE`, `RISK`, `RECONCILIATION`,
// `MANUAL`, `EARLY_DELIVERY` on a booking's items, a person's items or one item. An item is ON_HOLD while any active
// hold applies; releasing the last one returns it to ELIGIBLE when `eligible_at` is set, else to PENDING_WINDOW.
// Locks (arch §7.2): affected items (12) → hold (13). Items IN_PAYOUT are not changed (OP-23: re-evaluated if their
// leg fails, P8). Placers: money (RECONCILIATION, P5-09), custody/marketplace (EARLY_DELIVERY, P6), trust (DISPUTE,
// RISK, P8), staff (MANUAL, `PAYOUT_HOLD_PLACE`). Staff release any type with `PAYOUT_HOLD_RELEASE` and a reason
// code; both staff commands are audited (OP-8; endpoints P9-05).
import {
  type Actor,
  type HoldTargetType,
  type HoldType,
  roleMayRun,
  STAFF_REASON_CODE,
  type StaffCommandName,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Audit } from '../../../../platform/audit/index.js';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import {
  activeHoldBySourceRef,
  activeHoldsOnTarget,
  holdById,
  type HoldRow,
  insertHold,
  payableItemsOfTarget,
  releaseHold,
} from '../infrastructure/payable.sql.js';
import { PayableItemStates } from './payables.js';

export const HOLD_AGGREGATE = 'pay_hold';

/** `MoneyHolds.place` input (money spec §8.2). */
export interface HoldInput {
  readonly type: HoldType;
  readonly targetType: HoldTargetType;
  readonly targetId: string;
  /** Why (a reason code for staff holds; the owner's cause otherwise). */
  readonly reason: string;
  /** The owner's reference (`recon:<itemId>`, `dispute:<id>` …): the same active `(type, target, sourceRef)` → same hold. */
  readonly sourceRef?: string;
  readonly actor: Actor;
}

export interface HoldTarget {
  readonly targetType: HoldTargetType;
  readonly targetId: string;
}

export interface HoldView {
  readonly id: string;
  readonly type: HoldType;
  readonly targetType: HoldTargetType;
  readonly targetId: string;
  readonly reason: string;
  readonly sourceRef: string | null;
  readonly placedAt: Date;
}

const toView = (row: HoldRow): HoldView => ({
  id: row.id,
  type: row.type,
  targetType: row.target_type,
  targetId: row.target_id,
  reason: row.reason,
  sourceRef: row.source_ref,
  placedAt: row.created_at,
});

const actorIdOf = (actor: Actor): string | null => (actor.type === 'SYSTEM' ? null : actor.id);

/** Holds are placed and released by the system (owning modules) or by staff holding the command's role. */
function requireMayRun(actor: Actor, command: StaffCommandName): void {
  if (actor.type === 'SYSTEM') return;
  if (actor.type === 'STAFF' && roleMayRun(actor.roles ?? [], command)) return;
  throw new DomainError('FORBIDDEN');
}

@Injectable()
export class Holds {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly audit: Audit,
    private readonly states: PayableItemStates,
  ) {}

  /**
   * §8.2 `place`: items in PENDING_WINDOW or ELIGIBLE → ON_HOLD, then the hold. Staff may place only MANUAL holds,
   * with a reason code. Returns the hold, `created: false` when the same `(type, target, sourceRef)` was active.
   */
  place(input: HoldInput): Promise<{ readonly holdId: string; readonly created: boolean }> {
    requireMayRun(input.actor, 'PAYOUT_HOLD_PLACE');
    if (input.actor.type === 'STAFF') {
      if (input.type !== 'MANUAL') throw new DomainError('FORBIDDEN');
      if (!STAFF_REASON_CODE.test(input.reason)) throw new DomainError('VALIDATION_FAILED');
    }
    if (input.reason.trim() === '') throw new DomainError('VALIDATION_FAILED');
    return this.db.tx(async () => {
      if (input.sourceRef !== undefined) {
        const [existing] = await this.db.query(
          activeHoldBySourceRef,
          input.type,
          input.targetType,
          input.targetId,
          input.sourceRef,
        );
        if (existing !== undefined) return { holdId: existing.id, created: false };
      }
      const seen = await this.db.query(payableItemsOfTarget, input.targetType, input.targetId);
      const items = await this.states.lockItems(seen.map((i) => i.id));
      const id = uuidv7();
      const now = this.clock.now();
      const [inserted] = await this.db.query(
        insertHold,
        id,
        now,
        input.type,
        input.targetType,
        input.targetId,
        input.reason,
        input.sourceRef ?? null,
        input.actor.type,
        actorIdOf(input.actor),
      );
      if (inserted === undefined) {
        // Another transaction placed the same owner reference between the read and the insert.
        const [existing] = await this.db.query(
          activeHoldBySourceRef,
          input.type,
          input.targetType,
          input.targetId,
          input.sourceRef ?? '',
        );
        if (existing === undefined)
          throw new Error('hold insert conflicted but no active hold found');
        return { holdId: existing.id, created: false };
      }
      const held: string[] = [];
      for (const item of items) {
        if (item.status !== 'PENDING_WINDOW' && item.status !== 'ELIGIBLE') continue;
        if (await this.states.transition(item, 'ON_HOLD', `HOLD:${input.type}`, input.actor)) {
          held.push(item.id);
        }
      }
      if (input.actor.type === 'STAFF') {
        await this.audit.record({
          action: 'PAYOUT_HOLD_PLACE',
          entityType: HOLD_AGGREGATE,
          entityId: id,
          reasonCode: input.reason,
          actor: input.actor,
          after: {
            type: input.type,
            targetType: input.targetType,
            targetId: input.targetId,
            heldItemIds: held,
          },
        });
      }
      return { holdId: id, created: true };
    });
  }

  /**
   * §8.2 `release`: `released_at` and `released_by_*`; each affected ON_HOLD item with no other active hold → ELIGIBLE
   * if `eligible_at` is set, else PENDING_WINDOW. Staff need `PAYOUT_HOLD_RELEASE` and a reason code as `note`.
   * Unknown hold → `NOT_FOUND`; already released → `released: false`, nothing changes.
   */
  release(holdId: string, actor: Actor, note: string): Promise<{ readonly released: boolean }> {
    requireMayRun(actor, 'PAYOUT_HOLD_RELEASE');
    if (actor.type === 'STAFF' && !STAFF_REASON_CODE.test(note)) {
      throw new DomainError('VALIDATION_FAILED');
    }
    return this.db.tx(async () => {
      const [hold] = await this.db.query(holdById, holdId);
      if (hold === undefined) throw new DomainError('NOT_FOUND');
      if (hold.released_at !== null) return { released: false };
      const seen = await this.db.query(payableItemsOfTarget, hold.target_type, hold.target_id);
      const items = await this.states.lockItems(seen.map((i) => i.id));
      await this.db.lockSet([{ table: 'pay_hold', keys: [hold.id] }]);
      const now = this.clock.now();
      const released = await this.db.query(releaseHold, hold.id, now, actor.type, actorIdOf(actor));
      if (released.length === 0) return { released: false };
      const freed: string[] = [];
      for (const item of items) {
        if (item.status !== 'ON_HOLD') continue;
        if (await this.states.isHeld(item, hold.id)) continue;
        const to = item.eligible_at === null ? 'PENDING_WINDOW' : 'ELIGIBLE';
        if (await this.states.transition(item, to, `HOLD_RELEASED:${hold.type}`, actor)) {
          freed.push(item.id);
        }
      }
      if (actor.type === 'STAFF') {
        await this.audit.record({
          action: 'PAYOUT_HOLD_RELEASE',
          entityType: HOLD_AGGREGATE,
          entityId: hold.id,
          reasonCode: note,
          actor,
          before: { type: hold.type, targetType: hold.target_type, targetId: hold.target_id },
          after: { released: true, freedItemIds: freed },
        });
      }
      return { released: true };
    });
  }

  /** §8.2 `activeFor(target)` (read; screens, P8 run): the active holds placed on the target, oldest first. */
  async activeFor(target: HoldTarget): Promise<HoldView[]> {
    return (await this.db.query(activeHoldsOnTarget, target.targetType, target.targetId)).map(
      toView,
    );
  }
}

// Payable items (money spec §8.1; PAY-006, BR-17; architecture §8.7; P5-06): one per credit owed to a person. Every
// command runs on the caller's transaction (a nested `db.tx` joins it) and locks items at rank 12 (arch §7.2). Every
// change is a conditional transition with one `pay_state_event` row (money spec §3). First real callers: marketplace
// completion (E3, P7), compensation and dues funding (P5-07, P7), the payout run (P8); P5 tests call the contract.
import {
  type Actor,
  isPayableItemTransition,
  PAYABLE_ITEM_AGGREGATE,
  type PayableItemRole,
  type PayableItemSource,
  type PayableItemStart,
  type PayableItemStatus,
  type PayoutFunding,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { insertPayStateEvent } from '../../payments/infrastructure/attempt.sql.js';
import {
  activeHoldsForItem,
  insertPayableItem,
  payableItemsByIds,
  payableItemsOfPerson,
  type PayableItemRow,
  setEligibleAtOnHold,
  transitionPayableItem,
} from '../infrastructure/payable.sql.js';

/** `MoneyPayables.create` input (money spec §8.1). */
export interface PayableItemInput {
  readonly personId: string;
  readonly personRole: PayableItemRole;
  readonly source: PayableItemSource;
  readonly funding: PayoutFunding;
  readonly bookingId?: string;
  readonly amountPaise: number;
  /** The journal that created the credit (E2/E3, E12, E15, E17, E20, E23R). */
  readonly journalEntryId: string;
  /** DUES_FUNDED items only (schema CHECK). */
  readonly contingentCreditId?: string;
  /** PENDING_WINDOW, or ELIGIBLE for items with no waiting window (arch §8.7 list). */
  readonly start: PayableItemStart;
}

/** A payable item as callers see it (`listForPerson`, P8 earnings screen). */
export interface PayableItemView {
  readonly id: string;
  readonly personId: string;
  readonly personRole: PayableItemRole;
  readonly source: PayableItemSource;
  readonly funding: PayoutFunding;
  readonly bookingId: string | null;
  readonly amountPaise: number;
  readonly eligibleAt: Date | null;
  readonly status: PayableItemStatus;
  readonly createdAt: Date;
}

/** Who changes an item (state-event actor; the system's id is stored as NULL, schema §1.3a). */
export type ItemActor = Pick<Actor, 'type' | 'id'>;

export const SYSTEM_ITEM_ACTOR: ItemActor = {
  type: 'SYSTEM',
  id: '00000000-0000-0000-0000-000000000000',
};

export const toView = (row: PayableItemRow): PayableItemView => ({
  id: row.id,
  personId: row.person_id,
  personRole: row.person_role,
  source: row.source,
  funding: row.funding,
  bookingId: row.booking_id,
  amountPaise: row.amount_paise,
  eligibleAt: row.eligible_at,
  status: row.status,
  createdAt: row.created_at,
});

/** Transitions and state events shared by items and holds. */
@Injectable()
export class PayableItemStates {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** The items locked (rank 12) and re-read under the lock; an unknown id → `NOT_FOUND`. */
  async lockItems(itemIds: readonly string[]): Promise<PayableItemRow[]> {
    const ids = [...new Set(itemIds.map((id) => id.toLowerCase()))];
    if (ids.length === 0) return [];
    await this.db.lockSet([{ table: 'pay_payable_item', keys: ids }]);
    const rows = await this.db.query(payableItemsByIds, ids);
    if (rows.length !== ids.length) throw new DomainError('NOT_FOUND');
    return rows;
  }

  /** True when any active hold (other than `exceptHoldId`) applies to the item (BR-17). */
  async isHeld(item: PayableItemRow, exceptHoldId: string | null = null): Promise<boolean> {
    const holds = await this.db.query(
      activeHoldsForItem,
      item.id,
      item.person_id,
      item.booking_id,
      exceptHoldId,
    );
    return holds.length > 0;
  }

  /** `from → to` if the item is still in `from`; one state event. False = it moved on (lost race). */
  async transition(
    item: PayableItemRow,
    to: PayableItemStatus,
    cause: string,
    actor: ItemActor,
    eligibleAt: Date | null = null,
  ): Promise<boolean> {
    if (!isPayableItemTransition(item.status, to)) {
      throw new Error(`payable item ${item.status} → ${to} is not a money spec §3 transition`);
    }
    const now = this.clock.now();
    const changed = await this.db.query(
      transitionPayableItem,
      item.id,
      item.status,
      to,
      now,
      eligibleAt,
    );
    if (changed.length === 0) return false;
    await this.stateEvent(item.id, item.status, to, cause, actor);
    return true;
  }

  async stateEvent(
    itemId: string,
    from: PayableItemStatus | null,
    to: PayableItemStatus,
    cause: string,
    actor: ItemActor,
  ): Promise<void> {
    await this.db.execute(
      insertPayStateEvent,
      uuidv7(),
      this.clock.now(),
      PAYABLE_ITEM_AGGREGATE,
      itemId,
      from,
      to,
      cause.slice(0, 120),
      actor.type,
      actor.type === 'SYSTEM' ? null : actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }
}

@Injectable()
export class Payables {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly states: PayableItemStates,
  ) {}

  /**
   * §8.1 `create`: PENDING_WINDOW, or ELIGIBLE with `eligible_at = now`; any active hold on the item's booking or
   * person → created ON_HOLD (keeping `eligible_at`, which decides where a release returns it).
   */
  create(
    input: PayableItemInput,
  ): Promise<{ readonly itemId: string; readonly status: PayableItemStatus }> {
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      return Promise.reject(new DomainError('VALIDATION_FAILED'));
    }
    if ((input.source === 'DUES_FUNDED') !== (input.contingentCreditId !== undefined)) {
      return Promise.reject(new DomainError('VALIDATION_FAILED'));
    }
    return this.db.tx(async () => {
      const id = uuidv7();
      const now = this.clock.now();
      const eligibleAt = input.start === 'ELIGIBLE' ? now : null;
      const draft: PayableItemRow = {
        id,
        person_id: input.personId,
        person_role: input.personRole,
        source: input.source,
        funding: input.funding,
        booking_id: input.bookingId ?? null,
        amount_paise: input.amountPaise,
        eligible_at: eligibleAt,
        status: input.start,
        contingent_credit_id: input.contingentCreditId ?? null,
        journal_entry_id: input.journalEntryId,
        created_at: now,
      };
      const status: PayableItemStatus = (await this.states.isHeld(draft)) ? 'ON_HOLD' : input.start;
      await this.db.execute(
        insertPayableItem,
        id,
        now,
        input.personId,
        input.personRole,
        input.source,
        input.funding,
        draft.booking_id,
        input.amountPaise,
        eligibleAt,
        status,
        draft.contingent_credit_id,
        input.journalEntryId,
      );
      await this.states.stateEvent(id, null, status, `CREATE:${input.source}`, SYSTEM_ITEM_ACTOR);
      return { itemId: id, status };
    });
  }

  /**
   * §8.1 `makeEligible`: PENDING_WINDOW → ELIGIBLE (`eligible_at = now`); ON_HOLD stays ON_HOLD with
   * `eligible_at = now` (a release then returns it to ELIGIBLE). Items already ELIGIBLE or past it are left as they
   * are, so a redelivered call changes nothing. Returns the ids it changed.
   */
  makeEligible(
    itemIds: readonly string[],
    actor: ItemActor = SYSTEM_ITEM_ACTOR,
  ): Promise<string[]> {
    return this.db.tx(async () => {
      const items = await this.states.lockItems(itemIds);
      const now = this.clock.now();
      const changed: string[] = [];
      for (const item of items) {
        if (item.status === 'PENDING_WINDOW') {
          if (await this.states.transition(item, 'ELIGIBLE', 'WINDOW_PASSED', actor, now)) {
            changed.push(item.id);
          }
        } else if (item.status === 'ON_HOLD') {
          if ((await this.db.query(setEligibleAtOnHold, item.id, now)).length > 0)
            changed.push(item.id);
        }
      }
      return changed;
    });
  }

  /**
   * §8.1 `void`: PENDING_WINDOW, ON_HOLD or ELIGIBLE → VOID. Any item IN_PAYOUT (or PAID) → `STATE_CONFLICT` and
   * nothing changes (callers defer until the leg's result, AD-34). Items already VOID are left as they are.
   */
  void(
    itemIds: readonly string[],
    cause: string,
    actor: ItemActor = SYSTEM_ITEM_ACTOR,
  ): Promise<string[]> {
    return this.db.tx(async () => {
      const items = await this.states.lockItems(itemIds);
      const blocked = items.find((i) => i.status === 'IN_PAYOUT' || i.status === 'PAID');
      if (blocked !== undefined) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: blocked.status });
      }
      const changed: string[] = [];
      for (const item of items) {
        if (item.status === 'VOID') continue;
        if (await this.states.transition(item, 'VOID', `VOID:${cause}`, actor))
          changed.push(item.id);
      }
      return changed;
    });
  }

  /** §8.1 `listForPerson` (read; P8 earnings screen): newest first. */
  async listForPerson(personId: string): Promise<PayableItemView[]> {
    return (await this.db.query(payableItemsOfPerson, personId)).map(toView);
  }
}

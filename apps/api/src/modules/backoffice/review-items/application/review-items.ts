// Review-item state machine (backoffice spec §3; schema §8.4). Every transition is a conditional UPDATE (zero rows →
// `STATE_CONFLICT` with the current status) and writes one `ops_state_event` in the same transaction. Commands run
// on the caller's transaction (`db.tx` joins) so a queue decision (P3-10a) can lock the item at rank 0, call the
// owning module's command and close the item atomically. Any write that sets a new `sla_due_at` also resets
// `sla_alerted_at` (architecture §7.6).
import {
  type Actor,
  REVIEW_ITEM_OPEN_STATUSES,
  type ReviewItemDecision,
  type ReviewItemStatus,
  type ReviewItemType,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { reviewItemSlaDue } from '../domain/review-item-sources.js';
import {
  closeDecidedReviewItem,
  decideReviewItem,
  insertReviewItem,
  insertReviewItemStateEvent,
  rescheduleReviewItemSla,
  reviewItemById,
  type ReviewItemRow,
  startReviewItem,
} from '../infrastructure/review-items.sql.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OpenReviewItem {
  readonly type: ReviewItemType;
  readonly tripId: string | null;
  /** The traveler of a `RELIABILITY_REVIEW` item (P4-08a); null for the other types. */
  readonly userId: string | null;
  /** The delivery and booking of a custody-raised item (P6-05, custody spec §8.6); absent for the other types. */
  readonly deliveryId?: string | null;
  readonly bookingId?: string | null;
  /** An SLA read from config instead of `REVIEW_ITEM_SLA` (`EARLY_DELIVERY`: `CFG-DISPUTE-SLA-DAYS`, arch §8.9). */
  readonly slaMs?: number;
  /** The publishing module's event (`plt_outbox` id): the dedupe key. */
  readonly sourceEventId: string;
  /** The subject's facts the SLA needs (§5.1). */
  readonly firstDepartureAt: Date | null;
  /** The event name, recorded as the creation's cause. */
  readonly cause: string;
}

const isOpen = (status: ReviewItemStatus): boolean =>
  (REVIEW_ITEM_OPEN_STATUSES as readonly string[]).includes(status);

@Injectable()
export class ReviewItems {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** The item; `NOT_FOUND` when absent. */
  async row(id: string): Promise<ReviewItemRow> {
    const [row] = UUID.test(id) ? await this.db.query(reviewItemById, id) : [];
    if (row === undefined) throw new DomainError('NOT_FOUND');
    return row;
  }

  /** Locks the item FOR UPDATE at rank 0 (§2.3) on the current transaction and reads it again. */
  async lock(id: string): Promise<ReviewItemRow> {
    if (UUID.test(id)) await this.db.lockSet([{ table: 'ops_review_item', keys: [id] }]);
    return this.row(id);
  }

  /**
   * — → OPEN (§3, §4): returns the new item's id, or null when the source event already opened one (replay) or the
   * subject (the trip, §4.2; the traveler for `RELIABILITY_REVIEW`) already has an open item of this type: nothing
   * else is recorded, `sla_due_at` stays as it was.
   */
  async open(input: OpenReviewItem): Promise<string | null> {
    return this.db.tx(async () => {
      const now = this.clock.now();
      const slaDueAt =
        input.slaMs === undefined
          ? reviewItemSlaDue(input.type, now, { firstDepartureAt: input.firstDepartureAt })
          : new Date(now.getTime() + input.slaMs);
      const [inserted] = await this.db.query(
        insertReviewItem,
        uuidv7(),
        now,
        input.type,
        input.tripId,
        input.userId,
        input.sourceEventId,
        slaDueAt,
        input.deliveryId ?? null,
        input.bookingId ?? null,
      );
      if (inserted === undefined) return null;
      await this.stateEvent(inserted.id, null, 'OPEN', input.cause, {
        type: 'SYSTEM',
        id: SYSTEM_ACTOR_ID,
      });
      return inserted.id;
    });
  }

  /** OPEN → IN_PROGRESS (§3 `start`; OP-2: who started it is the state event's actor). */
  async start(id: string, staff: Actor): Promise<void> {
    await this.db.tx(async () => {
      const item = await this.lock(id);
      const [updated] = await this.db.query(startReviewItem, id, this.clock.now());
      if (updated === undefined) this.conflict(item);
      await this.stateEvent(id, item.status, 'IN_PROGRESS', 'start', staff);
    });
  }

  /**
   * OPEN or IN_PROGRESS → DECIDED with `decision`, `decided_by_staff_id`, `decided_at` (§3 `decide`); with `close`
   * (every P3 decision needs no follow-up) also DECIDED → CLOSED in the same transaction.
   */
  async decide(
    id: string,
    decision: ReviewItemDecision,
    staff: Actor,
    options: {
      readonly close: boolean;
      /** The caller already locked the item (rank 0) in this transaction and then took higher ranks (P3-10a). */
      readonly lockHeld?: boolean;
    },
  ): Promise<ReviewItemStatus> {
    return this.db.tx(async () => {
      const item = options.lockHeld === true ? await this.row(id) : await this.lock(id);
      if (!isOpen(item.status)) this.conflict(item);
      const now = this.clock.now();
      const [decided] = await this.db.query(
        decideReviewItem,
        id,
        now,
        'DECIDED',
        decision,
        staff.type === 'STAFF' ? staff.id : null,
      );
      if (decided === undefined) this.conflict(item);
      await this.stateEvent(id, item.status, 'DECIDED', decision, staff);
      if (!options.close) return 'DECIDED';
      const [closed] = await this.db.query(closeDecidedReviewItem, id, now);
      if (closed === undefined)
        throw new DomainError('STATE_CONFLICT', { currentStatus: 'DECIDED' });
      await this.stateEvent(id, 'DECIDED', 'CLOSED', decision, staff);
      return 'CLOSED';
    });
  }

  /**
   * OPEN or IN_PROGRESS → CLOSED with decision `SUBJECT_CLOSED` (§3 `closeMoot`, OP-3): the subject no longer needs a
   * decision. The actor is SYSTEM or staff (`decided_by_staff_id` only for staff).
   */
  async closeMoot(id: string, actor: Actor, cause = 'SUBJECT_CLOSED'): Promise<void> {
    await this.db.tx(async () => {
      const item = await this.lock(id);
      if (!isOpen(item.status)) this.conflict(item);
      const [closed] = await this.db.query(
        decideReviewItem,
        id,
        this.clock.now(),
        'CLOSED',
        'SUBJECT_CLOSED',
        actor.type === 'STAFF' ? actor.id : null,
      );
      if (closed === undefined) this.conflict(item);
      await this.stateEvent(id, item.status, 'CLOSED', cause, actor);
    });
  }

  /**
   * A new SLA period for an open item (architecture §7.6: e.g. a review item reassigned with a new SLA): sets
   * `sla_due_at` and resets `sla_alerted_at` to NULL in the same statement, so the new period alerts once. No status
   * change, so no state event.
   */
  async rescheduleSla(id: string, slaDueAt: Date): Promise<void> {
    await this.db.tx(async () => {
      const item = await this.lock(id);
      const [updated] = await this.db.query(
        rescheduleReviewItemSla,
        id,
        this.clock.now(),
        slaDueAt,
      );
      if (updated === undefined) this.conflict(item);
    });
  }

  private conflict(item: ReviewItemRow): never {
    throw new DomainError('STATE_CONFLICT', { currentStatus: item.status });
  }

  private async stateEvent(
    id: string,
    from: ReviewItemStatus | null,
    to: ReviewItemStatus,
    cause: string,
    actor: Actor,
  ): Promise<void> {
    await this.db.execute(
      insertReviewItemStateEvent,
      uuidv7(),
      this.clock.now(),
      id,
      from,
      to,
      cause,
      actor.type,
      actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }
}

// Seat reveal, approach taps, sync and overdue alerts, packing gap (custody spec §8; arch §8.9, §8.10 step 4;
// HAND-001, HAND-002, HAND-004 last offline rule, HAND-013; P6-05).
// - The three sweepers run through the kernel `sweep` (leases in `plt_sweep_lease`; worker only). Each `work` locks
//   delivery (8) → stage round (9) in the arch §7.2 order, re-checks every condition and sets its NULL marker with a
//   conditional UPDATE; only the transaction that set it writes the outbox row, so a second run, an overlapping worker
//   or a crash-and-retry emits nothing twice. A sweep never changes a status (HAND-013: alerts only).
// - The seat itself is never in an event or a message: `seatFor` calls `trips.revealSeat` (logged `SEAT_REVEAL`) only
//   after `seat_revealed_at`.
import {
  type Actor,
  APPROACH_TRIP_MODES,
  type ApproachKind,
  DELIVERY_AGGREGATE,
  type HandoverStage,
  PACKING_GAP_CAUSE,
  STAGE_LIVE_STATUS,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { validate as isUuid } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import type { SweeperSpec } from '../../../platform/sweep/index.js';
import { NetworkTrips } from '../../network/contracts/index.js';
import {
  dueOverdueIds,
  dueRevealIds,
  dueSyncIds,
  hasDeliveryStateEvent,
  markApproach30,
  markArrived,
  markOverdueAlerted,
  markSeatRevealed,
  markSyncAlerted,
  packingTimes,
  stageMarkers,
  stageWithDelivery,
} from '../infrastructure/alerts.sql.js';
import { deliveryById, latestStageRound } from '../infrastructure/delivery.sql.js';
import { Deliveries } from './deliveries.js';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };

/**
 * Locks delivery (8) → stage round (9) and re-reads both; null when the round is gone or its delivery has left the
 * stage's live status (cancelled, verified onwards): nothing to reveal or alert.
 */
async function lockLiveStage(
  db: Db,
  stageId: string,
): Promise<{ deliveryId: string; bookingId: string; stage: HandoverStage } | null> {
  const [unlocked] = await db.query(stageWithDelivery, stageId);
  if (unlocked === undefined) return null;
  await db.lockSet([
    { table: 'cur_delivery', keys: [unlocked.delivery_id] },
    { table: 'cur_handover_stage', keys: [stageId] },
  ]);
  const [delivery] = await db.query(deliveryById, unlocked.delivery_id);
  if (delivery?.status !== STAGE_LIVE_STATUS[unlocked.stage]) return null;
  return { deliveryId: delivery.id, bookingId: delivery.booking_id, stage: unlocked.stage };
}

/**
 * `custody.sweep-reveal` (§8.1; arch §7.6, 1 min ✓): a stage round past `seat_reveal_at` in a live delivery gets
 * `seat_revealed_at` once and `custody.delivery.seat_revealed { deliveryId, bookingId, stage }` → comms tells the
 * counterparty (`SEAT_REVEALED`). Car trips reveal at confirmation (OP-27), so the first sweep after it.
 */
@Injectable()
export class RevealSweeper implements SweeperSpec {
  readonly name = 'custody.sweep-reveal';
  readonly cron = '* * * * *';

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    return (await this.db.query(dueRevealIds, now, limit)).map((r) => r.id);
  }

  async work(id: string): Promise<void> {
    await this.db.tx(async () => {
      const live = await lockLiveStage(this.db, id);
      if (live === null) return;
      const [set] = await this.db.query(markSeatRevealed, id, this.clock.now());
      if (set === undefined) return; // revealed by another run, or not yet due
      await this.outbox.emit({
        name: 'custody.delivery.seat_revealed',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: live.deliveryId,
        payload: { deliveryId: live.deliveryId, bookingId: live.bookingId, stage: live.stage },
      });
    });
  }
}

/**
 * `custody.sweep-sync` (§8.3, OP-11; 1 min [PROPOSED]): a live stage round past `sync_due_at` with neither a
 * verification nor a pending-sync report gets `sync_alerted_at` once and `custody.delivery.sync_overdue` with cause
 * `DEADLINE_PASSED` → backoffice opens `HANDOVER_SYNC_OVERDUE`. A report that arrives first keeps the round quiet; a
 * report cleared later makes it due again at the next sweep (unless it was verified meanwhile).
 */
@Injectable()
export class SyncSweeper implements SweeperSpec {
  readonly name = 'custody.sweep-sync';
  readonly cron = '* * * * *';

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    return (await this.db.query(dueSyncIds, now, limit)).map((r) => r.id);
  }

  async work(id: string): Promise<void> {
    await this.db.tx(async () => {
      const live = await lockLiveStage(this.db, id);
      if (live === null) return;
      const [set] = await this.db.query(markSyncAlerted, id, this.clock.now());
      if (set === undefined) return; // verified, reported, alerted or moved later meanwhile
      await this.outbox.emit({
        name: 'custody.delivery.sync_overdue',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: live.deliveryId,
        payload: {
          deliveryId: live.deliveryId,
          bookingId: live.bookingId,
          stage: live.stage,
          cause: 'DEADLINE_PASSED',
        },
      });
    });
  }
}

/**
 * `custody.sweep-overdue` (§8.4, HAND-013; 5 min [PROPOSED]): an IN_TRANSIT delivery past `expected_arrival_at +
 * CFG-DELIVERY-OVERDUE-GRACE` gets `overdue_alerted_at` once and `custody.delivery.overdue` → comms tells sender and
 * traveler, backoffice opens `DELIVERY_OVERDUE`. Never a state change. A delay that moves `expected_arrival_at` later
 * before the alert postpones it; after the alert it does not re-arm it (§4.2, one alert per delivery in the pilot).
 */
@Injectable()
export class OverdueSweeper implements SweeperSpec {
  readonly name = 'custody.sweep-overdue';
  readonly cron = '*/5 * * * *';

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly outbox: Outbox,
  ) {}

  private async cutoff(now: Date): Promise<Date> {
    const graceHours = await this.config.get('CFG-DELIVERY-OVERDUE-GRACE');
    return new Date(now.getTime() - graceHours * HOUR_MS);
  }

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    return (await this.db.query(dueOverdueIds, await this.cutoff(now), limit)).map((r) => r.id);
  }

  async work(id: string): Promise<void> {
    await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'cur_delivery', keys: [id] }]);
      const now = this.clock.now();
      const [set] = await this.db.query(markOverdueAlerted, id, now, await this.cutoff(now));
      if (set === undefined) return; // delivered, alerted or re-estimated meanwhile
      await this.outbox.emit({
        name: 'custody.delivery.overdue',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: set.id,
        payload: {
          deliveryId: set.id,
          bookingId: set.booking_id,
          expectedArrivalAt: set.expected_arrival_at.toISOString(),
        },
      });
    });
  }
}

export interface ApproachResult {
  readonly deliveryId: string;
  readonly stage: HandoverStage;
  readonly kind: ApproachKind;
  /** When the tap was first recorded (a repeat returns the first time). */
  readonly reportedAt: Date;
}

/** Approach taps and the seat gate (§8.1, §8.2). */
@Injectable()
export class Approaches {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly trips: NetworkTrips,
  ) {}

  /**
   * `POST /deliveries/{id}/approach` (§8.2, HAND-002): the traveler of a bus or car trip (a train → `STATE_CONFLICT`
   * `TRAIN`: the running status is used instead); anyone else → `NOT_FOUND`. The stage's latest round must be WAITING
   * (unverified, not locked out) in a live delivery, else `STATE_CONFLICT` (`VERIFIED`, `LOCKED`, `NONE` or the delivery
   * status). Sets `approach_30_at` / `arrived_at` once; only the first tap emits `custody.delivery.approach_reported`
   * (comms tells the counterparty); a repeat is a no-op `200` with the first time.
   */
  async report(
    userId: string,
    deliveryId: string,
    body: { stage: HandoverStage; kind: ApproachKind },
  ): Promise<ApproachResult> {
    if (!isUuid(deliveryId)) throw new DomainError('NOT_FOUND');
    const [unlocked] = await this.db.query(deliveryById, deliveryId);
    if (unlocked?.traveler_id.toLowerCase() !== userId.toLowerCase()) {
      throw new DomainError('NOT_FOUND');
    }
    const facts = await this.trips.getFacts(unlocked.trip_id);
    if (!(APPROACH_TRIP_MODES as readonly string[]).includes(facts.mode)) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: facts.mode });
    }
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'cur_delivery', keys: [deliveryId] }]);
      const [delivery] = await this.db.query(deliveryById, deliveryId);
      const [latest] = await this.db.query(latestStageRound, deliveryId, body.stage);
      if (delivery === undefined || latest === undefined) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: 'NONE' });
      }
      await this.db.lockSet([{ table: 'cur_handover_stage', keys: [latest.id] }]);
      const [round] = await this.db.query(latestStageRound, deliveryId, body.stage);
      if (round === undefined || round.id !== latest.id) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: 'NONE' });
      }
      if (round.verified_at !== null) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: 'VERIFIED' });
      }
      if (round.locked_at !== null) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: 'LOCKED' });
      }
      if (delivery.status !== STAGE_LIVE_STATUS[body.stage]) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: delivery.status });
      }
      const now = this.clock.now();
      const mark = body.kind === 'THIRTY_MIN' ? markApproach30 : markArrived;
      const [set] = await this.db.query(mark, round.id, now);
      if (set !== undefined) {
        await this.outbox.emit({
          name: 'custody.delivery.approach_reported',
          aggregateType: DELIVERY_AGGREGATE,
          aggregateId: deliveryId,
          payload: {
            deliveryId,
            bookingId: delivery.booking_id,
            stage: body.stage,
            kind: body.kind,
          },
        });
      }
      const [markers] = await this.db.query(stageMarkers, round.id);
      const reportedAt =
        (body.kind === 'THIRTY_MIN' ? markers?.approach_30_at : markers?.arrived_at) ?? now;
      return { deliveryId, stage: body.stage, kind: body.kind, reportedAt };
    });
  }

  /**
   * §8.1 seat gate (T-CSW-01): the coach, seat and seat position of the trip for `viewer` — only once the stage's
   * latest round has `seat_revealed_at`; before that null and network is not called (nothing decrypted, nothing
   * logged). The caller (the delivery view, the recipient page) has authorised the viewer as the stage's counterparty.
   * Each read writes one `SEAT_REVEAL` row in `rte_sensitive_access` (network spec §11.2). Unknown delivery → null.
   */
  async seatFor(
    deliveryId: string,
    stage: HandoverStage,
    viewer: Actor,
  ): Promise<{ coach: string | null; seat: string | null; seatPosition: string | null } | null> {
    if (!isUuid(deliveryId)) return null;
    const [delivery] = await this.db.query(deliveryById, deliveryId);
    if (delivery === undefined) return null;
    const [round] = await this.db.query(latestStageRound, deliveryId, stage);
    if (round === undefined) return null;
    const [markers] = await this.db.query(stageMarkers, round.id);
    if (markers?.seat_revealed_at === null || markers === undefined) return null;
    return this.trips.revealSeat(delivery.trip_id, delivery.booking_id, viewer);
  }
}

/**
 * The packing-gap check (§8.5; arch §8.10 step 4; OP-32), called at the `complete` of a `PACK_SEALED` photo (the
 * evidence upload, P6-06) on its transaction: gap = server `uploaded_at` of the sealed photo − the earliest STORED
 * `PACK_CONTENTS` photo; more than `CFG-PACKING-MAX-GAP-MINUTES` → `custody.delivery.packing_gap { deliveryId,
 * bookingId, gapSeconds }`, once per delivery (a `PACKING_GAP` state event on the delivery, written with the outbox row
 * under the delivery lock). The sender is never blocked. Device times are kept on the rows for the reviewer.
 */
@Injectable()
export class PackingGap {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly outbox: Outbox,
    private readonly deliveries: Deliveries,
  ) {}

  /** Returns the gap in seconds when it was reported now; null otherwise (no contents photo, small gap, reported). */
  async check(deliveryId: string, sealedEvidenceId: string): Promise<number | null> {
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'cur_delivery', keys: [deliveryId] }]);
      const [delivery] = await this.db.query(deliveryById, deliveryId);
      if (delivery === undefined) return null;
      const [times] = await this.db.query(packingTimes, deliveryId, sealedEvidenceId);
      if (times === undefined || times.sealed_at === null || times.contents_at === null)
        return null;
      const gapMs = times.sealed_at.getTime() - times.contents_at.getTime();
      const maxMinutes = await this.config.get('CFG-PACKING-MAX-GAP-MINUTES');
      if (gapMs <= maxMinutes * MINUTE_MS) return null;
      const [guard] = await this.db.query(hasDeliveryStateEvent, deliveryId, PACKING_GAP_CAUSE);
      if (guard?.found === true) return null;
      await this.deliveries.stateEvent(
        'delivery',
        deliveryId,
        delivery.status,
        delivery.status,
        PACKING_GAP_CAUSE,
        SYSTEM,
      );
      const gapSeconds = Math.floor(gapMs / 1000);
      await this.outbox.emit({
        name: 'custody.delivery.packing_gap',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: deliveryId,
        payload: { deliveryId, bookingId: delivery.booking_id, gapSeconds },
      });
      return gapSeconds;
    });
  }
}

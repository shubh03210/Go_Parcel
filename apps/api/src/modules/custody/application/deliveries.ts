// Delivery creation and reads (custody spec §4; P6-02). `create` runs on the marketplace transaction where a booking
// becomes CONFIRMED (cash accept, online capture, backfill): one delivery PENDING_PICKUP, the PICKUP and DELIVERY stage
// rounds with their times (§4.2), two codes per round (§4.3), the recipient token (§4.4) and the state event. Replays
// return the existing delivery and insert nothing. Codes and the token never reach logs or events.
import { createHash } from 'node:crypto';
import {
  type Actor,
  type DeliveryStatus,
  RECIPIENT_TOKEN_BYTES,
  SYSTEM_ACTOR_ID,
  TRIP_TERMINAL_DELIVERY_STATUSES,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { NetworkTrips } from '../../network/contracts/index.js';
import { expectedArrivalAt, stageTimes } from '../domain/stage-times.js';
import {
  deliveryByBooking,
  deliveryById,
  type DeliveryRow,
  deliveryStatusesOfBookings,
  insertCustodyStateEvent,
  insertDelivery,
  insertSensitiveAccess,
  insertStage,
  recipientTokenOf,
  type StageRow,
  stagesOfDelivery,
} from '../infrastructure/delivery.sql.js';
import { HandoverCodes } from './handover-codes.js';

const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const TERMINAL = new Set<DeliveryStatus>(TRIP_TERMINAL_DELIVERY_STATUSES);

/** What `createDelivery` needs from a CONFIRMED booking (ids and non-personal facts; custody spec §4.1, OP-1). */
export interface DeliveryInput {
  readonly bookingId: string;
  readonly shipmentId: string;
  readonly tripId: string;
  readonly senderId: string;
  readonly travelerId: string;
  readonly pickupStopId: string;
  readonly deliveryStopId: string;
}

/** A delivery as other modules read it (custody spec §19.1 `get`): status, parties, stops, stage rounds, flags. */
export interface DeliveryView {
  readonly id: string;
  readonly bookingId: string;
  readonly shipmentId: string;
  readonly tripId: string;
  readonly senderId: string;
  readonly travelerId: string;
  readonly status: DeliveryStatus;
  readonly pickupStopId: string;
  readonly deliveryStopId: string;
  readonly expectedArrivalAt: Date;
  readonly terminalAt: Date | null;
  readonly earlyDeliveryFlag: boolean;
  readonly stages: readonly {
    readonly id: string;
    readonly stage: StageRow['stage'];
    readonly round: number;
    readonly windowStartsAt: Date;
    readonly seatRevealAt: Date;
    readonly syncDueAt: Date;
    readonly verifiedAt: Date | null;
    readonly lockedAt: Date | null;
    readonly attempts: number;
    readonly regeneratedCount: number;
  }[];
}

/** SHA-256 of a recipient token: the lookup column `recipient_token_hash` (custody spec §4.4). */
export const recipientTokenHash = (token: string): Buffer =>
  createHash('sha256').update(token, 'utf8').digest();

/** The AAD of the token ciphertext. */
export const recipientTokenAad = (deliveryId: string): string =>
  `cur_delivery.recipient_token_enc:${deliveryId}`;

@Injectable()
export class Deliveries {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly metrics: Metrics,
    private readonly trips: NetworkTrips,
    private readonly codes: HandoverCodes,
  ) {}

  /** §4.1 on the caller's transaction (it holds shipment → booking → trip share); returns the delivery id. */
  async create(input: DeliveryInput): Promise<{ deliveryId: string }> {
    return this.db.tx(async () => {
      // 1. Idempotent: one delivery per booking.
      const [existing] = await this.db.query(deliveryByBooking, input.bookingId);
      if (existing !== undefined) return { deliveryId: existing.id };

      // 2. Trip facts (unlocked; the caller holds the trip FOR SHARE).
      const facts = await this.trips.getFacts(input.tripId);
      const [revealLeadHours, syncMinutes] = await Promise.all([
        this.config.get('CFG-SEAT-REVEAL-LEAD'),
        this.config.get('CFG-HANDOVER-SYNC-MINUTES'),
      ]);
      const now = this.clock.now();
      const settings = { revealLeadHours, syncMinutes };
      const pickup = stageTimes(facts.stops, input.pickupStopId, facts.mode, now, settings);
      const delivery = stageTimes(facts.stops, input.deliveryStopId, facts.mode, now, settings);

      // 3. The delivery with its recipient token (hash for lookup, ciphertext for sending).
      const id = uuidv7({ msecs: now.getTime() });
      const token = this.crypto.randomToken(RECIPIENT_TOKEN_BYTES);
      const [inserted] = await this.db.query(
        insertDelivery,
        id,
        now,
        input.bookingId,
        input.shipmentId,
        input.tripId,
        input.senderId,
        input.travelerId,
        input.pickupStopId,
        input.deliveryStopId,
        expectedArrivalAt(facts.stops, input.deliveryStopId),
        recipientTokenHash(token),
        await this.crypto.encrypt(Buffer.from(token, 'utf8'), recipientTokenAad(id)),
      );
      if (inserted === undefined) {
        // A concurrent creation for the same booking won (UNIQUE booking_id): return its delivery.
        const [winner] = await this.db.query(deliveryByBooking, input.bookingId);
        if (winner === undefined) throw new Error('delivery insert conflicted but none found');
        return { deliveryId: winner.id };
      }

      // 4–5. PICKUP and DELIVERY round 1, two codes each.
      for (const [stage, times] of [
        ['PICKUP', pickup],
        ['DELIVERY', delivery],
      ] as const) {
        const stageId = uuidv7({ msecs: now.getTime() });
        await this.db.execute(
          insertStage,
          stageId,
          now,
          id,
          stage,
          1,
          times.seatRevealAt,
          times.windowStartsAt,
          times.syncDueAt,
        );
        await this.codes.create(stageId, now);
      }

      // 6. State event — → PENDING_PICKUP (no custody event: comms learns from `marketplace.booking.confirmed`).
      await this.stateEvent('delivery', id, null, 'PENDING_PICKUP', 'CONFIRMED');
      this.metrics.emit('custody.delivery.created_total', 1, 'Count', { mode: facts.mode });
      return { deliveryId: id };
    });
  }

  /**
   * §4.6 (OP-26): true when every listed booking has a delivery in DELIVERED, RETURNED, LOST, ABANDONED or CANCELLED.
   * A live booking without a delivery, or with one still PENDING_PICKUP … RETURN_IN_TRANSIT, keeps the trip going.
   */
  async tripDeliveriesTerminal(
    _tripId: string,
    liveBookingIds: readonly string[],
  ): Promise<boolean> {
    if (liveBookingIds.length === 0) return true;
    const rows = await this.db.query(deliveryStatusesOfBookings, liveBookingIds);
    const byBooking = new Map(rows.map((r) => [r.booking_id.toLowerCase(), r.status]));
    return liveBookingIds.every((id) => {
      const status = byBooking.get(id.toLowerCase());
      return status !== undefined && TERMINAL.has(status);
    });
  }

  async byBooking(bookingId: string): Promise<DeliveryView | null> {
    if (!isUuid(bookingId)) return null;
    const [row] = await this.db.query(deliveryByBooking, bookingId);
    return row === undefined ? null : this.view(row);
  }

  async get(deliveryId: string): Promise<DeliveryView | null> {
    if (!isUuid(deliveryId)) return null;
    const [row] = await this.db.query(deliveryById, deliveryId);
    return row === undefined ? null : this.view(row);
  }

  /**
   * §4.5: the recipient token for sending, logged as `RECIPIENT_LINK_READ` (viewer SYSTEM, `purpose`) in the same
   * transaction. Null for an unknown delivery or a link past `recipient_link_expires_at`.
   */
  async getRecipientLink(deliveryId: string, purpose: string): Promise<{ token: string } | null> {
    if (!isUuid(deliveryId)) return null;
    return this.db.tx(async () => {
      const [row] = await this.db.query(recipientTokenOf, deliveryId);
      if (row === undefined) return null;
      const now = this.clock.now();
      if (row.recipient_link_expires_at !== null && row.recipient_link_expires_at <= now)
        return null;
      await this.db.execute(
        insertSensitiveAccess,
        uuidv7({ msecs: now.getTime() }),
        now,
        deliveryId,
        'RECIPIENT_LINK_READ',
        'SYSTEM',
        null,
        purpose,
      );
      const token = await this.crypto.decrypt(
        Buffer.from(row.recipient_token_enc),
        recipientTokenAad(deliveryId),
      );
      return { token: token.toString('utf8') };
    });
  }

  /** One `cur_state_event`; the actor is the request's (USER at accept, SYSTEM in handlers and scripts). */
  async stateEvent(
    aggregateType: 'delivery' | 'handover_stage' | 'evidence',
    aggregateId: string,
    from: string | null,
    to: string,
    cause: string,
    actor: Actor = RequestContext.actor() ?? SYSTEM,
  ): Promise<void> {
    const now = this.clock.now();
    await this.db.execute(
      insertCustodyStateEvent,
      uuidv7({ msecs: now.getTime() }),
      now,
      aggregateType,
      aggregateId,
      from,
      to,
      cause,
      actor.type,
      actor.type === 'SYSTEM' ? null : actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }

  private async view(row: DeliveryRow): Promise<DeliveryView> {
    const stages = await this.db.query(stagesOfDelivery, row.id);
    return {
      id: row.id,
      bookingId: row.booking_id,
      shipmentId: row.shipment_id,
      tripId: row.trip_id,
      senderId: row.sender_id,
      travelerId: row.traveler_id,
      status: row.status,
      pickupStopId: row.pickup_stop_id,
      deliveryStopId: row.delivery_stop_id,
      expectedArrivalAt: row.expected_arrival_at,
      terminalAt: row.terminal_at,
      earlyDeliveryFlag: row.early_delivery_flag,
      stages: stages.map((s) => ({
        id: s.id,
        stage: s.stage,
        round: s.round,
        windowStartsAt: s.window_starts_at,
        seatRevealAt: s.seat_reveal_at,
        syncDueAt: s.sync_due_at,
        verifiedAt: s.verified_at,
        lockedAt: s.locked_at,
        attempts: s.attempts,
        regeneratedCount: s.regenerated_count,
      })),
    };
  }
}

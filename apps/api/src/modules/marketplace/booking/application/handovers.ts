// Handover use cases (custody spec §6; HAND-004, HAND-006, HAND-010, HAND-012, PAY-003/004; arch §7.2, §8.9; P6-03).
// Marketplace hosts them (custody OP-15): it owns the booking and calls custody and money through their contracts.
// Each runs on the idempotent request's transaction and locks in the arch §7.2 order:
//   cash-received: booking (4) → delivery (8) → stage (9) → cash confirmation insert (10.1)
//   pickup:   users (share, 1) → shipment (3) → booking (4) → trip (share, 6) → delivery → stage → codes →
//             cash confirmation (lock, 10.1) → [E8: dues item 16] → pay_person_fy_gross (17.5) → party balances (18)
//   delivery: shipment → booking → delivery → stage → codes → cash confirmation (COD) → hold (early, 12 → 13) →
//             payable item (online) → [E2 or E9] → pay_person_fy_gross → party balances
//   return:   shipment → booking → delivery → stage → codes (P7-03 adds the money and the booking outcome)
//   exception report: shipment → booking → delivery
// The delivery is read first without a lock (its booking, parties and stops never change). Postings run only in the
// transaction that wins the stage's verification; a repeat (same key: stored response; new key: ALREADY_VERIFIED)
// returns the original success and posts nothing (custody spec §6.6).
import {
  type Actor,
  type CashConfirmationResponse,
  type CashReceivedRequest,
  type ExceptionReportRequest,
  type ExceptionReportResult,
  type HandoverResult,
  type HandoverStage,
  type HandoverSubmitRequest,
  type HandoverSubmitter,
  STAGE_VERIFIED_STATUS,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import {
  CustodyDeliveries,
  CustodyHandover,
  type DeliveryView,
  type HandoverLock,
  recipientActor,
  type VerifyCodeResult,
} from '../../../custody/contracts/index.js';
import {
  cashCommissionLines,
  MoneyCash,
  MoneyHolds,
  MoneyLedger,
} from '../../../money/contracts/index.js';
import { NetworkTrips } from '../../../network/contracts/index.js';
import { ShipmentCommands } from '../../../shipments/contracts/index.js';
import type { BookingRow } from '../infrastructure/booking.sql.js';
import {
  partyAccountFacts,
  returnPlanDone,
  startDisputeWindow,
} from '../infrastructure/handover.sql.js';
import { bookingFacts, BookingRecords } from './booking-records.js';

const HOUR_MS = 3_600_000;
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const user = (id: string): Actor => ({ type: 'USER', id });
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

@Injectable()
export class HandoverUseCases {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
    private readonly records: BookingRecords,
    private readonly deliveries: CustodyDeliveries,
    private readonly custody: CustodyHandover,
    private readonly cash: MoneyCash,
    private readonly ledger: MoneyLedger,
    private readonly holds: MoneyHolds,
    private readonly trips: NetworkTrips,
    private readonly shipments: ShipmentCommands,
  ) {}

  // --- §6.1 cash confirmation -------------------------------------------------------------------------------------

  /**
   * `POST /deliveries/{id}/cash-received` (OP-3): the traveler of a CASH_PICKUP booking (stage PICKUP, delivery
   * PENDING_PICKUP) or a COD booking (stage DELIVERY, delivery IN_TRANSIT) confirms the price in cash. A repeat
   * returns the first confirmation. `marketplace.cash.confirmed` once; no posting (E8/E9 follow at verification).
   */
  async cashReceived(
    userId: string,
    deliveryId: string,
    body: CashReceivedRequest,
  ): Promise<CashConfirmationResponse> {
    return this.db.tx(async () => {
      const delivery = await this.delivery(deliveryId);
      if (!same(delivery.travelerId, userId)) throw new DomainError('NOT_FOUND');
      const unlocked = await this.records.row(delivery.bookingId);
      const method = body.stage === 'PICKUP' ? 'CASH_PICKUP' : 'COD';
      if (unlocked.payment_method !== method) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: unlocked.payment_method });
      }
      await this.db.lockSet([{ table: 'bkg_booking', keys: [unlocked.id] }]);
      const booking = await this.records.row(unlocked.id);
      const lock = await this.custody.lockForHandover(delivery.id, body.stage);
      const live = body.stage === 'PICKUP' ? 'PENDING_PICKUP' : 'IN_TRANSIT';
      if (lock.status !== live)
        throw new DomainError('STATE_CONFLICT', { currentStatus: lock.status });
      const bookingLive = body.stage === 'PICKUP' ? 'CONFIRMED' : 'IN_FULFILMENT';
      if (booking.status !== bookingLive) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: booking.status });
      }
      const confirmation = await this.cash.recordConfirmation({
        deliveryId: delivery.id,
        stage: body.stage,
        amountPaise: booking.price_paise,
        confirmedBy: userId,
      });
      if (confirmation.created) {
        await this.records.emit('marketplace.cash.confirmed', booking.id, {
          bookingId: booking.id,
          deliveryId: delivery.id,
          stage: body.stage,
          amountPaise: confirmation.amountPaise,
          senderId: booking.sender_id,
          travelerId: booking.traveler_id,
        });
      }
      return {
        deliveryId: delivery.id,
        stage: body.stage,
        amountPaise: confirmation.amountPaise,
        confirmedAt: confirmation.confirmedAt.toISOString(),
      };
    });
  }

  // --- §6.2 pickup ------------------------------------------------------------------------------------------------

  /** `POST /deliveries/{id}/pickup` (HAND-004): the traveler enters the sender's code or the sender the traveler's. */
  async recordPickup(
    userId: string,
    deliveryId: string,
    body: HandoverSubmitRequest,
  ): Promise<HandoverResult> {
    return this.counted('PICKUP', () =>
      this.db.tx(async () => {
        const delivery = await this.delivery(deliveryId);
        const submittedBy = this.submitter(delivery, userId, 'PICKUP');
        const unlocked = await this.records.row(delivery.bookingId);
        await this.db.lockSet([
          { table: 'idn_user', keys: [unlocked.sender_id, unlocked.traveler_id], mode: 'share' },
          { table: 'shp_shipment', keys: [unlocked.shipment_id] },
          { table: 'bkg_booking', keys: [unlocked.id] },
        ]);
        const booking = await this.records.row(unlocked.id);
        await this.trips.lockForShare(booking.trip_id);
        const lock = await this.custody.lockForHandover(delivery.id, 'PICKUP');
        const round = this.requireRound(lock);

        // 4 first when the round is already verified: the original success, nothing else (§5.4 step 2).
        if (round.verifiedAt !== null) {
          return this.replay(
            booking,
            delivery.id,
            'PICKUP',
            await this.verify(lock, submittedBy, user(userId), body),
          );
        }
        // 1
        if (booking.status !== 'CONFIRMED') {
          throw new DomainError('STATE_CONFLICT', { currentStatus: booking.status });
        }
        if (lock.status !== 'PENDING_PICKUP') {
          throw new DomainError('STATE_CONFLICT', { currentStatus: lock.status });
        }
        // 2 PD-26, OP-4
        await this.requirePickupAccounts(booking);
        // 3 OP-3: before the code, so no attempt is used
        if (booking.payment_method === 'CASH_PICKUP') {
          const confirmation = await this.cash.lockConfirmation(delivery.id, 'PICKUP');
          if (confirmation === null) throw new DomainError('CASH_NOT_CONFIRMED');
        }
        // 4
        const result = await this.verify(lock, submittedBy, user(userId), body);
        if (result.outcome === 'ALREADY_VERIFIED')
          return this.replay(booking, delivery.id, 'PICKUP', result);
        // 5
        const actor = user(userId);
        await this.custody.markPickedUp({
          deliveryId: delivery.id,
          verifiedAt: result.verifiedAt,
          claimedAt: result.claimedAt,
          flags: result.flags,
          actor,
        });
        await this.records.transition(booking, 'IN_FULFILMENT', 'PICKED_UP', actor);
        await this.shipments.markPickedUp(booking.shipment_id, actor);
        // 6 E8 with the earning event
        if (booking.payment_method === 'CASH_PICKUP') {
          await this.postCashCommission(booking, delivery.id, 'E8', result.verifiedAt, actor);
        }
        // 7
        await this.records.emit(
          'marketplace.booking.picked_up',
          booking.id,
          bookingFacts(booking, 'IN_FULFILMENT'),
        );
        return this.body(booking, delivery.id, 'PICKUP', result.verifiedAt);
      }),
    );
  }

  // --- §6.3 delivery ----------------------------------------------------------------------------------------------

  /**
   * `POST /deliveries/{id}/deliver` (HAND-006): the traveler enters the recipient's code. No account check (BR-41).
   */
  async recordDelivery(
    userId: string,
    deliveryId: string,
    body: HandoverSubmitRequest,
  ): Promise<HandoverResult> {
    return this.counted('DELIVERY', () =>
      this.db.tx(async () => {
        const delivery = await this.delivery(deliveryId);
        const submittedBy = this.submitter(delivery, userId, 'DELIVERY');
        return this.deliver(delivery, submittedBy, user(userId), body);
      }),
    );
  }

  /**
   * `POST /recipient/{token}/deliver` (custody spec §6.3, §10.1, §14; HAND-006; P6-07): the recipient — session checked
   * by the custody guard — enters the traveler's code; the same use case with submitter COUNTERPARTY and actor
   * RECIPIENT (id = the delivery id).
   */
  async recordDeliveryByRecipient(
    deliveryId: string,
    body: HandoverSubmitRequest,
  ): Promise<HandoverResult> {
    return this.counted('DELIVERY', () =>
      this.db.tx(async () => {
        const delivery = await this.delivery(deliveryId);
        return this.deliver(delivery, 'COUNTERPARTY', recipientActor(delivery.id), body);
      }),
    );
  }

  /** §6.3 steps 1–7 on the request's transaction, for the submitter and actor the route decided. */
  private async deliver(
    delivery: DeliveryView,
    submittedBy: HandoverSubmitter,
    actor: Actor,
    body: HandoverSubmitRequest,
  ): Promise<HandoverResult> {
    const unlocked = await this.records.row(delivery.bookingId);
    await this.db.lockSet([
      { table: 'shp_shipment', keys: [unlocked.shipment_id] },
      { table: 'bkg_booking', keys: [unlocked.id] },
    ]);
    const booking = await this.records.row(unlocked.id);
    const lock = await this.custody.lockForHandover(delivery.id, 'DELIVERY');
    const round = this.requireRound(lock);
    if (round.verifiedAt !== null) {
      return this.replay(
        booking,
        delivery.id,
        'DELIVERY',
        await this.verify(lock, submittedBy, actor, body),
      );
    }
    // 1
    if (booking.status !== 'IN_FULFILMENT') {
      throw new DomainError('STATE_CONFLICT', { currentStatus: booking.status });
    }
    if (lock.status !== 'IN_TRANSIT') {
      throw new DomainError('STATE_CONFLICT', { currentStatus: lock.status });
    }
    // 2
    if (booking.payment_method === 'COD') {
      const confirmation = await this.cash.lockConfirmation(delivery.id, 'DELIVERY');
      if (confirmation === null) throw new DomainError('CASH_NOT_CONFIRMED');
    }
    // 3
    const result = await this.verify(lock, submittedBy, actor, body);
    if (result.outcome === 'ALREADY_VERIFIED')
      return this.replay(booking, delivery.id, 'DELIVERY', result);
    // 4 (and the early-delivery check of 6, done by custody with the transition)
    const { early } = await this.custody.markDelivered({
      deliveryId: delivery.id,
      verifiedAt: result.verifiedAt,
      claimedAt: result.claimedAt,
      flags: result.flags,
      actor,
    });
    await this.shipments.close(booking.shipment_id, 'DELIVERED', actor);
    const windowHours = await this.config.get('CFG-DISPUTE-WINDOW');
    const endsAt = new Date(result.verifiedAt.getTime() + windowHours * HOUR_MS);
    const [started] = await this.db.query(startDisputeWindow, booking.id, endsAt, this.clock.now());
    if (started === undefined) throw new Error(`booking ${booking.id} changed under its lock`);
    await this.records.stateEvent(booking.id, booking.status, booking.status, 'DELIVERED', actor);
    // 6 the hold before the payable item, so the item is created ON_HOLD (ranks 12 → 13 before the ledger)
    if (early) await this.placeEarlyHold(booking, delivery.id);
    // 5
    if (booking.payment_method === 'ONLINE') {
      await this.ledger.postOnlineEarning({
        bookingId: booking.id,
        travelerId: booking.traveler_id,
        pricePaise: booking.price_paise,
        commissionPaise: booking.commission_paise,
        gstPaise: booking.gst_paise,
        earningPaise: booking.earning_paise,
        cause: { type: 'DELIVERY', id: delivery.id },
        actor: { type: actor.type, id: actor.id },
        grossEarningAt: result.verifiedAt,
      });
    } else if (booking.payment_method === 'COD') {
      await this.postCashCommission(booking, delivery.id, 'E9', result.verifiedAt, actor);
    }
    // 7
    await this.records.emit('marketplace.booking.delivered', booking.id, bookingFacts(booking));
    return this.body(booking, delivery.id, 'DELIVERY', result.verifiedAt);
  }

  // --- §6.4 return ------------------------------------------------------------------------------------------------

  /**
   * `POST /deliveries/{id}/return-handover` (HAND-010): the return code of a RETURN stage (created by P7-03). P6 builds
   * the verification part: delivery RETURNED, shipment CLOSED, return plan DONE; P7-03 adds the booking outcome and
   * money. No account check (BR-41).
   */
  async recordReturn(
    userId: string,
    deliveryId: string,
    body: HandoverSubmitRequest,
  ): Promise<HandoverResult> {
    return this.counted('RETURN', () =>
      this.db.tx(async () => {
        const delivery = await this.delivery(deliveryId);
        const submittedBy = this.submitter(delivery, userId, 'RETURN');
        const unlocked = await this.records.row(delivery.bookingId);
        await this.db.lockSet([
          { table: 'shp_shipment', keys: [unlocked.shipment_id] },
          { table: 'bkg_booking', keys: [unlocked.id] },
        ]);
        const booking = await this.records.row(unlocked.id);
        const lock = await this.custody.lockForHandover(delivery.id, 'RETURN');
        const round = this.requireRound(lock);
        if (round.verifiedAt !== null) {
          return this.replay(
            booking,
            delivery.id,
            'RETURN',
            await this.verify(lock, submittedBy, user(userId), body),
          );
        }
        if (lock.status !== 'RETURN_IN_TRANSIT') {
          throw new DomainError('STATE_CONFLICT', { currentStatus: lock.status });
        }
        const result = await this.verify(lock, submittedBy, user(userId), body);
        if (result.outcome === 'ALREADY_VERIFIED')
          return this.replay(booking, delivery.id, 'RETURN', result);
        const actor = user(userId);
        await this.custody.markReturned({
          deliveryId: delivery.id,
          verifiedAt: result.verifiedAt,
          claimedAt: result.claimedAt,
          flags: result.flags,
          actor,
        });
        await this.shipments.close(booking.shipment_id, 'RETURNED', actor);
        await this.db.execute(returnPlanDone, booking.id, this.clock.now());
        await this.records.stateEvent(
          booking.id,
          booking.status,
          booking.status,
          'RETURNED',
          actor,
        );
        return this.body(booking, delivery.id, 'RETURN', result.verifiedAt);
      }),
    );
  }

  // --- §6.5 exception report --------------------------------------------------------------------------------------

  /** `POST /deliveries/{id}/exception-report` (HAND-012, OP-18): the traveler reports loss or damage in transit. */
  async reportException(
    userId: string,
    deliveryId: string,
    body: ExceptionReportRequest,
  ): Promise<ExceptionReportResult> {
    return this.db.tx(async () => {
      const delivery = await this.delivery(deliveryId);
      if (!same(delivery.travelerId, userId)) throw new DomainError('NOT_FOUND');
      const unlocked = await this.records.row(delivery.bookingId);
      await this.db.lockSet([
        { table: 'shp_shipment', keys: [unlocked.shipment_id] },
        { table: 'bkg_booking', keys: [unlocked.id] },
      ]);
      const booking = await this.records.row(unlocked.id);
      if (booking.status !== 'IN_FULFILMENT') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: booking.status });
      }
      const { reportId } = await this.custody.openException({
        deliveryId: delivery.id,
        cause: body.type,
        description: body.description,
        reportedBy: userId,
        ...(body.evidenceIds === undefined ? {} : { evidenceIds: body.evidenceIds }),
      });
      await this.records.stateEvent(
        booking.id,
        booking.status,
        booking.status,
        `EXCEPTION:${body.type}`,
        user(userId),
      );
      return { deliveryId: delivery.id, reportId, status: 'EXCEPTION', cause: body.type };
    });
  }

  // --- helpers ----------------------------------------------------------------------------------------------------

  /** The delivery, unlocked; unknown → `NOT_FOUND`. */
  private async delivery(deliveryId: string): Promise<DeliveryView> {
    const view = await this.deliveries.get(deliveryId);
    if (view === null) throw new DomainError('NOT_FOUND');
    return view;
  }

  /** Who submits (§6 authorisation): the traveler, or the sender for PICKUP and RETURN; anyone else → `NOT_FOUND`. */
  private submitter(
    delivery: DeliveryView,
    userId: string,
    stage: HandoverStage,
  ): HandoverSubmitter {
    if (same(delivery.travelerId, userId)) return 'TRAVELER';
    if (same(delivery.senderId, userId) && stage !== 'DELIVERY') return 'COUNTERPARTY';
    throw new DomainError('NOT_FOUND');
  }

  private requireRound(lock: HandoverLock): NonNullable<HandoverLock['round']> {
    if (lock.round === null)
      throw new DomainError('STATE_CONFLICT', { currentStatus: lock.status });
    return lock.round;
  }

  private verify(
    lock: HandoverLock,
    submittedBy: HandoverSubmitter,
    actor: Actor,
    body: HandoverSubmitRequest,
  ): Promise<VerifyCodeResult> {
    return this.custody.verifyCode({
      deliveryId: lock.deliveryId,
      stage: lock.stage,
      submittedBy,
      code: body.code,
      ...(body.claimedAt === undefined ? {} : { claimedAt: new Date(body.claimedAt) }),
      actor,
    });
  }

  /** The original success body of a verified stage (§5.4 step 2); `verifyCode` already refused a wrong code. */
  private replay(
    booking: BookingRow,
    deliveryId: string,
    stage: HandoverStage,
    result: VerifyCodeResult,
  ): HandoverResult {
    return this.body(booking, deliveryId, stage, result.verifiedAt);
  }

  private body(
    booking: BookingRow,
    deliveryId: string,
    stage: HandoverStage,
    verifiedAt: Date,
  ): HandoverResult {
    return {
      bookingId: booking.id,
      deliveryId,
      stage,
      verifiedAt: verifiedAt.toISOString(),
      status: STAGE_VERIFIED_STATUS[stage],
    };
  }

  /**
   * PD-26 (arch §8.1; custody OP-4): the traveler ACTIVE with KYC VERIFIED — or RESTRICTED only for `DUES` opened after
   * this booking was confirmed — and the sender not SUSPENDED (a RESTRICTED sender may hand over).
   */
  private async requirePickupAccounts(booking: BookingRow): Promise<void> {
    const [traveler] = await this.db.query(partyAccountFacts, booking.traveler_id);
    const [sender] = await this.db.query(partyAccountFacts, booking.sender_id);
    const duesOnlyAfterConfirm =
      traveler?.status === 'RESTRICTED' &&
      traveler.open_reasons.length === 1 &&
      traveler.open_reasons[0] === 'DUES' &&
      traveler.dues_restricted_since !== null &&
      booking.confirmed_at !== null &&
      traveler.dues_restricted_since > booking.confirmed_at;
    const travelerOk =
      traveler !== undefined &&
      (traveler.status === 'ACTIVE' || duesOnlyAfterConfirm) &&
      traveler.kyc_status === 'VERIFIED';
    const senderOk =
      sender !== undefined && (sender.status === 'ACTIVE' || sender.status === 'RESTRICTED');
    if (!travelerOk || !senderOk) throw new DomainError('PICKUP_BLOCKED_ACCOUNT');
  }

  /** E8 / E9 (C + G as traveler dues, `CASH_COMMISSION`) with the traveler's earning event (custody spec §6.2 step 6). */
  private async postCashCommission(
    booking: BookingRow,
    deliveryId: string,
    rule: 'E8' | 'E9',
    verifiedAt: Date,
    actor: Actor,
  ): Promise<void> {
    await this.ledger.postDuesCharge({
      rule,
      personId: booking.traveler_id,
      role: 'TRAVELER',
      source: 'CASH_COMMISSION',
      bookingId: booking.id,
      amountPaise: booking.commission_paise + booking.gst_paise,
      creditLines: cashCommissionLines({
        commissionPaise: booking.commission_paise,
        gstPaise: booking.gst_paise,
      }),
      cause: { type: rule === 'E8' ? 'PICKUP' : 'DELIVERY', id: deliveryId },
      actor: { type: actor.type, id: actor.id },
      grossEarning: { amountPaise: booking.earning_paise, at: verifiedAt },
    });
  }

  /** §6.3 step 6: online → `EARLY_DELIVERY` on the booking; cash or COD → `RISK` on the traveler (P9-02 releases). */
  private async placeEarlyHold(booking: BookingRow, deliveryId: string): Promise<void> {
    const online = booking.payment_method === 'ONLINE';
    await this.holds.place({
      type: online ? 'EARLY_DELIVERY' : 'RISK',
      targetType: online ? 'BOOKING' : 'PERSON',
      targetId: online ? booking.id : booking.traveler_id,
      reason: 'EARLY_DELIVERY',
      sourceRef: `early:${deliveryId}`,
      actor: SYSTEM,
    });
    this.metrics.emit('custody.delivery.early_total', 1, 'Count', {
      payment_method: booking.payment_method,
    });
  }

  /** `marketplace.handover_total{stage,outcome}`. */
  private async counted<T>(stage: HandoverStage, work: () => Promise<T>): Promise<T> {
    try {
      const result = await work();
      this.metrics.emit('marketplace.handover_total', 1, 'Count', { stage, outcome: 'OK' });
      return result;
    } catch (error) {
      this.metrics.emit('marketplace.handover_total', 1, 'Count', {
        stage,
        outcome: error instanceof DomainError ? error.code : 'ERROR',
      });
      throw error;
    }
  }
}

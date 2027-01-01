// Restriction cascade and resume publish (marketplace spec §12; arch §8.1; AUTH-005, KYC-003, PD-26; Plan P4-07).
//   Cascade: `access.user.restricted` / `.suspended` / `access.kyc.reverify_required` (emitted by access only on a
//     change of account or KYC status, so a second open reason never reaches here). The trigger handler enumerates the
//     user's aggregates and emits one `marketplace.cascade.item_due` per aggregate in the order of OP-30 — AAP
//     bookings, PUBLISHED trips, OPEN parcels, CONFIRMED / IN_FULFILMENT bookings — and `marketplace.cascade-item`
//     handles each in its own transaction (OP-29), in the arch §7.2 lock order, re-reading the row first: an item whose
//     state changed meanwhile follows the rule of its new state, or is skipped. Redelivery: the trigger by
//     `plt_processed_event`, each item by its state check.
//   Resume publish: `access.user.reinstated` with status ACTIVE and `access.kyc.verified` → the user's WITHDRAWN trips
//     return to PUBLISHED while the account is ACTIVE, KYC is VERIFIED and the first departure is in the future
//     (`trips.restore` emits `network.trip.published`, so senders are alerted for new pairs only, §11). Parcels moved
//     to DRAFT stay DRAFT: the sender republishes.
// Both sides skip when the user can publish again at the time they run (account ACTIVE and KYC VERIFIED): a cascade
// that arrives after the reinstatement must not withdraw what the reinstatement would have kept.
// Registered in the worker process only (MarketplaceModule `worker`). Ids only in events and logs.
import {
  type Actor,
  type BookingStatus,
  type CascadeKind,
  type CascadeTrigger,
  type EventPayload,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { type EventMeta, OnEvent, Outbox } from '../../../../platform/outbox/index.js';
import { AccessAccounts, AccessKyc } from '../../../access/contracts/index.js';
import { NetworkCapacity, NetworkTrips } from '../../../network/contracts/index.js';
import { ShipmentCommands } from '../../../shipments/contracts/index.js';
import {
  bookingIdsOfParty,
  type BookingRow,
  flagCustodyResolution,
  pendingIdsOfShipment,
  pendingOfTrip,
} from '../infrastructure/booking.sql.js';
import { bookingFacts, BookingRecords } from './booking-records.js';

const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };

const isPending = (status: BookingStatus): boolean =>
  status === 'REQUESTED' || status === 'OFFERED';

/** The outbox aggregate type of each item kind's aggregate. */
const ITEM_AGGREGATE: Record<CascadeKind, string> = {
  AAP_BOOKING: 'booking',
  TRIP: 'rte_trip',
  SHIPMENT: 'shp_shipment',
  LIVE_BOOKING: 'booking',
};

@Injectable()
export class RestrictionCascade {
  private readonly logger = new Logger('RestrictionCascade');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly accounts: AccessAccounts,
    private readonly kyc: AccessKyc,
    private readonly trips: NetworkTrips,
    private readonly capacity: NetworkCapacity,
    private readonly shipments: ShipmentCommands,
    private readonly records: BookingRecords,
  ) {}

  // --- triggers (§12.1) ------------------------------------------------------------------------------------------

  @OnEvent('access.user.restricted', { handler: 'marketplace.cascade-restricted' })
  onRestricted(payload: EventPayload<'access.user.restricted'>, meta: EventMeta): Promise<void> {
    return this.cascade(payload.userId, payload.reason, meta);
  }

  @OnEvent('access.user.suspended', { handler: 'marketplace.cascade-suspended' })
  onSuspended(payload: EventPayload<'access.user.suspended'>, meta: EventMeta): Promise<void> {
    return this.cascade(payload.userId, 'SUSPENDED', meta);
  }

  @OnEvent('access.kyc.reverify_required', { handler: 'marketplace.cascade-reverify' })
  onReverify(
    payload: EventPayload<'access.kyc.reverify_required'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.cascade(payload.userId, 'KYC_REVERIFY', meta);
  }

  @OnEvent('access.user.reinstated', { handler: 'marketplace.resume-reinstated' })
  async onReinstated(payload: EventPayload<'access.user.reinstated'>): Promise<void> {
    if (payload.status !== 'ACTIVE') return; // still RESTRICTED after a suspension ended
    await this.resume(payload.userId);
  }

  @OnEvent('access.kyc.verified', { handler: 'marketplace.resume-kyc-verified' })
  async onKycVerified(payload: EventPayload<'access.kyc.verified'>): Promise<void> {
    await this.resume(payload.userId);
  }

  @OnEvent('marketplace.cascade.item_due', { handler: 'marketplace.cascade-item' })
  async onItemDue(payload: EventPayload<'marketplace.cascade.item_due'>): Promise<void> {
    if (await this.canPublish(payload.userId)) return; // reinstated or re-verified meanwhile
    switch (payload.kind) {
      case 'AAP_BOOKING':
      case 'LIVE_BOOKING':
        await this.bookingItem(payload.aggregateId, payload.userId, payload.trigger);
        break;
      case 'TRIP':
        await this.tripItem(payload.aggregateId, payload.trigger);
        break;
      case 'SHIPMENT':
        await this.shipmentItem(payload.aggregateId, payload.trigger);
        break;
    }
    this.metrics.emit('marketplace.cascade.items_total', 1, 'Count', { kind: payload.kind });
  }

  // --- cascade (§12.2) -------------------------------------------------------------------------------------------

  /** The trigger handler: one `item_due` per aggregate of the user, in the OP-30 order. */
  private async cascade(userId: string, trigger: CascadeTrigger, meta: EventMeta): Promise<void> {
    if (await this.canPublish(userId)) return; // reinstated or re-verified before this ran
    const items: [CascadeKind, readonly string[]][] = [
      ['AAP_BOOKING', await this.bookingsOf(userId, ['ACCEPTED_AWAITING_PAYMENT'])],
      ['TRIP', await this.trips.listIdsByTraveler(userId, ['PUBLISHED'])],
      ['SHIPMENT', await this.shipments.listIdsBySender(userId, ['OPEN'])],
      // Custody OP-4 (P6-03): a `DUES` restriction does not flag live bookings for custody resolution; the parcels
      // already confirmed may still be picked up and delivered (PD-26 exception in `HandoverUseCases`).
      [
        'LIVE_BOOKING',
        trigger === 'DUES' ? [] : await this.bookingsOf(userId, ['CONFIRMED', 'IN_FULFILMENT']),
      ],
    ];
    let count = 0;
    for (const [kind, ids] of items) {
      for (const aggregateId of ids) {
        await this.outbox.emit({
          name: 'marketplace.cascade.item_due',
          aggregateType: ITEM_AGGREGATE[kind],
          aggregateId,
          payload: { userId, trigger, kind, aggregateId },
        });
        count++;
      }
    }
    this.logger.log({
      msg: 'cascade fanned out',
      userId,
      trigger,
      items: count,
      eventId: meta.eventId,
    });
  }

  /**
   * Steps 1 and 4: locks shipment (3) → booking (4). AAP → CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`), capacity
   * released (trip FOR SHARE, then rank 7), parcel unlocked; when the user is the sender the parcel then goes to DRAFT
   * like any OPEN parcel of theirs (it was LOCKED at enumeration, so step 3 did not list it; OP-30). CONFIRMED or
   * IN_FULFILMENT → `ops_attention = CUSTODY_RESOLUTION` once, never cancelled. Any other state: nothing.
   */
  private async bookingItem(
    bookingId: string,
    userId: string,
    trigger: CascadeTrigger,
  ): Promise<void> {
    const unlocked = await this.records.row(bookingId);
    await this.db.lockSet([
      { table: 'shp_shipment', keys: [unlocked.shipment_id] },
      { table: 'bkg_booking', keys: [bookingId] },
    ]);
    const booking = await this.records.row(bookingId);
    switch (booking.status) {
      case 'ACCEPTED_AWAITING_PAYMENT': {
        const parcel = await this.shipments.getFacts(booking.shipment_id);
        await this.cancel(booking);
        await this.trips.lockForShare(booking.trip_id);
        if (parcel.sizeClass === null || parcel.weightG === null) {
          throw new Error(`shipment ${parcel.id} has no size class or weight`);
        }
        await this.capacity.release(booking.trip_id, parcel.sizeClass, parcel.weightG);
        await this.shipments.unlock(booking.shipment_id, 'ACCOUNT_RESTRICTED', SYSTEM);
        if (booking.sender_id.toLowerCase() === userId.toLowerCase()) {
          await this.shipments.unpublish(booking.shipment_id, trigger);
        }
        return;
      }
      case 'CONFIRMED':
      case 'IN_FULFILMENT': {
        const [flagged] = await this.db.query(flagCustodyResolution, bookingId, this.clock.now());
        if (flagged === undefined) return; // already flagged (the other party's cascade, or a redelivery)
        await this.records.stateEvent(
          bookingId,
          booking.status,
          booking.status,
          'OPS_ATTENTION:CUSTODY_RESOLUTION',
          SYSTEM,
        );
        await this.records.emit('marketplace.booking.custody_resolution_required', bookingId, {
          ...bookingFacts(booking),
          userId,
          trigger,
        });
        return;
      }
      default:
        return; // ended meanwhile (paid and completed, cancelled, expired …)
    }
  }

  /**
   * Step 2: locks the parcels (3) and REQUESTED/OFFERED bookings (4) of the trip, then the trip (6). Still PUBLISHED →
   * the pending bookings CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`), then `trips.withdraw` (`WITHDRAWN:<trigger>`).
   */
  private async tripItem(tripId: string, trigger: CascadeTrigger): Promise<void> {
    const pending = await this.db.query(pendingOfTrip, tripId);
    if (pending.length > 0) {
      await this.db.lockSet([
        { table: 'shp_shipment', keys: [...new Set(pending.map((p) => p.shipment_id))] },
        { table: 'bkg_booking', keys: pending.map((p) => p.id) },
      ]);
    }
    await this.trips.lockForUpdate(tripId);
    const trip = await this.trips.getFacts(tripId);
    if (trip.status !== 'PUBLISHED') return; // started, cancelled or already withdrawn
    // Under the trip lock no request can add a booking; one added before it (after the read above) is cancelled
    // by its conditional update too.
    for (const { id } of await this.db.query(pendingOfTrip, tripId)) {
      await this.cancelIfPending(id);
    }
    await this.trips.withdraw(tripId, trigger, SYSTEM);
  }

  /**
   * Step 3: locks the parcel (3), then its REQUESTED/OFFERED bookings (4). Still OPEN → those bookings
   * CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`), then `shipments.unpublish` (OPEN → DRAFT, `UNPUBLISHED:<trigger>`).
   */
  private async shipmentItem(shipmentId: string, trigger: CascadeTrigger): Promise<void> {
    await this.db.lockSet([{ table: 'shp_shipment', keys: [shipmentId] }]);
    const parcel = await this.shipments.getFacts(shipmentId);
    if (parcel.status !== 'OPEN') return; // withdrawn, expired, locked by an accept …
    const pending = (await this.db.query(pendingIdsOfShipment, shipmentId)).map((r) => r.id);
    if (pending.length > 0) await this.db.lockSet([{ table: 'bkg_booking', keys: pending }]);
    for (const id of pending) await this.cancelIfPending(id);
    await this.shipments.unpublish(shipmentId, trigger);
  }

  private async cancelIfPending(bookingId: string): Promise<void> {
    const booking = await this.records.row(bookingId);
    if (isPending(booking.status)) await this.cancel(booking);
  }

  /** → CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`, AUTH-005) with `marketplace.booking.cancelled`. */
  private async cancel(booking: BookingRow): Promise<void> {
    await this.records.transition(
      booking,
      'CANCELLED_BY_SYSTEM',
      'CANCELLED:ACCOUNT_RESTRICTED',
      SYSTEM,
      'ACCOUNT_RESTRICTED',
    );
    await this.records.emit('marketplace.booking.cancelled', booking.id, {
      ...bookingFacts(booking, 'CANCELLED_BY_SYSTEM'),
      fromStatus: booking.status,
      cancelReason: 'ACCOUNT_RESTRICTED',
    });
  }

  // --- resume publish (§12.3) ------------------------------------------------------------------------------------

  /**
   * User FOR SHARE (1); ACTIVE and VERIFIED → each WITHDRAWN trip (6, ascending id) still before its first departure
   * → `trips.restore` (WITHDRAWN → PUBLISHED, `network.trip.published`). A trip already restored is not WITHDRAWN.
   */
  private async resume(userId: string): Promise<void> {
    if (!(await this.canPublish(userId))) return;
    const now = this.clock.now().getTime();
    let restored = 0;
    for (const tripId of await this.trips.listIdsByTraveler(userId, ['WITHDRAWN'])) {
      await this.trips.lockForUpdate(tripId);
      const trip = await this.trips.getFacts(tripId);
      if (
        trip.status !== 'WITHDRAWN' ||
        trip.firstDepartureAt === null ||
        trip.firstDepartureAt.getTime() <= now
      ) {
        continue; // departed: stays WITHDRAWN (the trip-progress sweeper moves it on)
      }
      await this.trips.restore(tripId, SYSTEM);
      restored++;
    }
    if (restored > 0) this.logger.log({ msg: 'trips restored', userId, restored });
  }

  // --- helpers -----------------------------------------------------------------------------------------------------

  private async bookingsOf(userId: string, statuses: BookingStatus[]): Promise<string[]> {
    return (await this.db.query(bookingIdsOfParty, userId, statuses)).map((r) => r.id);
  }

  /**
   * Locks the user FOR SHARE (rank 1) and answers whether they may publish: account ACTIVE and KYC VERIFIED (the
   * publish rules of trips and parcels, AUTH-005).
   */
  private async canPublish(userId: string): Promise<boolean> {
    try {
      await this.accounts.requireActive(userId);
    } catch (error) {
      if (error instanceof DomainError) return false;
      throw error;
    }
    return (await this.kyc.getKycStatus(userId)) === 'VERIFIED';
  }
}

// The accept transaction (marketplace spec §6; BOOK-002, BOOK-008 4, WF-A; arch §7.3; P4-04). One transaction; the
// first failure rolls everything back. The booking is read without a lock, then the checks run in the arch §7.2 lock
// order, which is also the error precedence of §6.2:
//   switches (direct re-read) → users (share): sender dues, accounts, KYC → traveler_profile: cash, custody cap →
//   shipment: OPEN → the parcel's pending bookings: this one live and not expired → trip (share): PUBLISHED →
//   still matches → time guard → short halt → capacity.reserve → AAP | CONFIRMED, the others CANCELLED_BY_SYSTEM
//   (ANOTHER_ACCEPTED), shipment LOCKED → cash: custody.createDelivery (no-op until P6-02) → events.
// The quote is never re-priced (PD-15, PRICE-003): the booking keeps its `quote_id` and copied amounts.
import {
  type Actor,
  type BookingResponse,
  PAYMENT_METHOD_SWITCH,
  type SwitchRef,
  TRAVEL_MODE_SWITCH,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Switches } from '../../../../platform/switches/index.js';
import { AccessAccounts, AccessKyc } from '../../../access/contracts/index.js';
import { CustodyDeliveries } from '../../../custody/contracts/index.js';
import { MoneyDues } from '../../../money/contracts/index.js';
import {
  NetworkCapacity,
  NetworkMatching,
  NetworkTrips,
} from '../../../network/contracts/index.js';
import { ShipmentCommands, type ShipmentFacts } from '../../../shipments/contracts/index.js';
import { MatchFinder } from '../../matching/application/matching.js';
import { requireSwitchesOnTx } from '../../matching/application/switch-guard.js';
import { earliestDeparture, isShortHalt } from '../../matching/domain/match-rules.js';
import { receivingRole } from '../domain/booking-rules.js';
import { type BookingRow, pendingIdsOfShipment } from '../infrastructure/booking.sql.js';
import { bookingFacts, BookingRecords } from './booking-records.js';
import { BookingViews, viewerRoleOf } from './booking-views.js';

const MINUTE_MS = 60_000;

/** Shipment states that mean another booking already holds the parcel (§6.1 step 6). */
const BOOKED_SHIPMENT = new Set(['LOCKED', 'IN_DELIVERY', 'CLOSED']);

const user = (id: string): Actor => ({ type: 'USER', id });

@Injectable()
export class BookingAcceptance {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
    private readonly switches: Switches,
    private readonly accounts: AccessAccounts,
    private readonly kyc: AccessKyc,
    private readonly dues: MoneyDues,
    private readonly shipments: ShipmentCommands,
    private readonly trips: NetworkTrips,
    private readonly capacity: NetworkCapacity,
    private readonly network: NetworkMatching,
    private readonly custody: CustodyDeliveries,
    private readonly matcher: MatchFinder,
    private readonly records: BookingRecords,
    private readonly views: BookingViews,
  ) {}

  /**
   * `POST /bookings/{id}/accept` (§6.1): the traveler accepts a request, the sender an offer. The route serves
   * SUSPENDED accounts so that the sender's dues are reported first (OP-4). Not a party → `NOT_FOUND`; the
   * initiator → `FORBIDDEN`. Counts `marketplace.accept_total{outcome}` (§19).
   */
  async accept(
    userId: string,
    bookingId: string,
    body: { shortHaltAck?: boolean | undefined },
  ): Promise<BookingResponse> {
    try {
      const row = await this.db.tx(() => this.run(userId, bookingId, body.shortHaltAck === true));
      this.count('OK');
      return await this.views.view(row, userId);
    } catch (error) {
      this.count(error instanceof DomainError ? error.code : 'ERROR');
      throw error;
    }
  }

  private async run(userId: string, bookingId: string, shortHaltAck: boolean): Promise<BookingRow> {
    const actor = user(userId);
    // 2: the booking without a lock (parties, method, stops never change); the receiving party only.
    const booking = await this.records.row(bookingId);
    const role = viewerRoleOf(booking, userId);
    if (role === null) throw new DomainError('NOT_FOUND');
    if (role !== receivingRole(booking.initiator)) throw new DomainError('FORBIDDEN');
    const otherId = role === 'TRAVELER' ? booking.sender_id : booking.traveler_id;

    // 3: switches, read directly inside this transaction (arch §7.7; a paused switch the cache has not seen yet).
    const facts = await this.shipments.getFacts(booking.shipment_id);
    const tripFacts = await this.trips.getFacts(booking.trip_id);
    await this.requireSwitches(tripFacts.mode, booking, facts);

    // 4: both users FOR SHARE (rank 1, ascending id); sender dues first, then accounts and KYC, actor first.
    await this.db.lockSet([
      { table: 'idn_user', keys: [booking.sender_id, booking.traveler_id], mode: 'share' },
    ]);
    if (await this.dues.hasUnpaidSenderDues(booking.sender_id)) {
      throw new DomainError('DUES_BLOCKED');
    }
    await this.accounts.requireActive(userId);
    await this.accounts.requireActive(otherId);
    await this.requireKyc(userId, 'SELF');
    await this.requireKyc(otherId, 'OTHER');

    // 5: traveler profile (rank 2; serialises one traveler's accepts): cash rules, then the custody cap.
    await this.db.lockSet([{ table: 'trv_traveler_profile', keys: [booking.traveler_id] }]);
    const eligibility = await this.matcher.checkAcceptEligibility({
      tripId: booking.trip_id,
      travelerId: booking.traveler_id,
      paymentMethod: booking.payment_method,
      declaredValuePaise: booking.declared_value_paise,
    });
    if (eligibility === 'RULE') throw new DomainError('NO_LONGER_MATCHES', { reason: 'RULE' });
    if (eligibility === 'CUSTODY_CAP') throw new DomainError('CUSTODY_CAP_REACHED');

    // 6: shipment (rank 3): OPEN; held by another booking → ALREADY_BOOKED.
    await this.db.lockSet([{ table: 'shp_shipment', keys: [booking.shipment_id] }]);
    const parcel = await this.shipments.getFacts(booking.shipment_id);
    if (parcel.status !== 'OPEN') {
      if (BOOKED_SHIPMENT.has(parcel.status)) throw new DomainError('ALREADY_BOOKED');
      throw new DomainError('STATE_CONFLICT', { currentStatus: parcel.status });
    }

    // 7: every REQUESTED/OFFERED booking of the parcel (rank 4, ascending id), then this one re-read.
    const pending = await this.db.query(pendingIdsOfShipment, booking.shipment_id);
    const lockedIds = [...new Set([booking.id, ...pending.map((p) => p.id)])];
    await this.db.lockSet([{ table: 'bkg_booking', keys: lockedIds }]);
    const current = await this.records.row(booking.id);
    this.requireLive(current);

    // 8: trip FOR SHARE (rank 6): PUBLISHED.
    await this.trips.lockForShare(booking.trip_id);
    const trip = await this.trips.getFacts(booking.trip_id);
    if (trip.status !== 'PUBLISHED') throw new DomainError('NO_LONGER_MATCHES', { reason: 'RULE' });

    // 9: still matches on the locked rows (a delay that moved arrival at B out of the window fails here).
    const leg = await this.matcher.checkAcceptLeg(booking.sender_id, parcel, {
      tripId: booking.trip_id,
      pickupStopId: booking.pickup_stop_id,
      deliveryStopId: booking.delivery_stop_id,
    });
    if (leg === null) throw new DomainError('NO_LONGER_MATCHES', { reason: 'RULE' });

    // 10: time guard (PD-01, BR-26): departure from A, the earlier of schedule and estimate.
    const online = booking.payment_method === 'ONLINE';
    const [cutoffHours, payWindowMinutes, warnMinutes] = await Promise.all([
      this.config.get('CFG-BOOKING-CUTOFF'),
      this.config.get('CFG-PAY-WINDOW'),
      this.config.get('CFG-SHORT-HALT-WARN-MINUTES'),
    ]);
    const now = this.clock.now();
    const earliest = earliestDeparture(now, online, cutoffHours, payWindowMinutes);
    if (leg.departure === null || leg.departure < earliest) {
      throw new DomainError('JOURNEY_TOO_SOON');
    }

    // 11: short halt — the sender acknowledges it when accepting an offer (PD-24; BOOK-008 4).
    const shortHalt = isShortHalt(leg.pickupHaltMinutes, leg.deliveryHaltMinutes, warnMinutes);
    const ackNeeded = current.initiator === 'TRAVELER' && shortHalt;
    if (ackNeeded && !shortHaltAck) {
      throw new DomainError('SHORT_HALT_NOT_ACKNOWLEDGED', {
        errors: [{ path: 'shortHaltAck', code: 'required' }],
      });
    }

    // 12: the booking's quote and amounts stay as they are (PD-15). 13: capacity (rank 7: weight, then slots).
    await this.capacity.reserve(booking.trip_id, sizeClassOf(parcel), weightOf(parcel));

    // 14: this booking → AAP (online) or CONFIRMED (cash); the parcel's other pending bookings → CANCELLED_BY_SYSTEM.
    const to = online ? 'ACCEPTED_AWAITING_PAYMENT' : 'CONFIRMED';
    const paymentDueAt = online ? new Date(now.getTime() + payWindowMinutes * MINUTE_MS) : null;
    await this.records.accept(current, to, paymentDueAt, ackNeeded, actor);
    const others = [];
    for (const id of lockedIds) {
      if (id === current.id) continue;
      const other = await this.records.row(id);
      if (other.status !== 'REQUESTED' && other.status !== 'OFFERED') continue;
      await this.records.transition(
        other,
        'CANCELLED_BY_SYSTEM',
        'CANCELLED:ANOTHER_ACCEPTED',
        actor,
        'ANOTHER_ACCEPTED',
      );
      others.push(other);
    }
    await this.shipments.lock(booking.shipment_id, actor);

    // 15: cash → the delivery record (no-op stub until P6-02; `delivery_id` stays NULL).
    if (!online) {
      await this.custody.createDelivery({
        bookingId: current.id,
        shipmentId: current.shipment_id,
        tripId: current.trip_id,
        senderId: current.sender_id,
        travelerId: current.traveler_id,
        paymentMethod: current.payment_method,
      });
    }

    // 16: events.
    await this.records.emit('marketplace.booking.accepted', current.id, {
      ...bookingFacts(current, to),
      paymentMethod: current.payment_method,
      ...(paymentDueAt === null ? {} : { paymentDueAt: paymentDueAt.toISOString() }),
    });
    if (!online) {
      await this.records.emit('marketplace.booking.confirmed', current.id, {
        ...bookingFacts(current, to),
        paymentMethod: current.payment_method,
      });
    }
    for (const other of others) {
      await this.records.emit('marketplace.booking.cancelled', other.id, {
        ...bookingFacts(other, 'CANCELLED_BY_SYSTEM'),
        fromStatus: other.status,
        cancelReason: 'ANOTHER_ACCEPTED',
      });
    }
    return this.records.row(current.id);
  }

  /**
   * §6.1 step 3 (arch §7.7, BR-44): `SWITCH-NEW-BOOKINGS`, the trip's mode, the booking's payment method and the
   * parcel's city pair (no pair row = ON), read from the rows, not the cache.
   */
  private async requireSwitches(
    mode: keyof typeof TRAVEL_MODE_SWITCH,
    booking: BookingRow,
    parcel: ShipmentFacts,
  ): Promise<void> {
    const refs: SwitchRef[] = [
      'SWITCH-NEW-BOOKINGS',
      TRAVEL_MODE_SWITCH[mode],
      PAYMENT_METHOD_SWITCH[booking.payment_method],
    ];
    if (parcel.originCityId !== null && parcel.destinationCityId !== null) {
      const pair = await this.network.cityPair(parcel.originCityId, parcel.destinationCityId);
      if (pair !== null) refs.push({ key: 'SWITCH-CITY-PAIR', scopeId: pair.id });
    }
    await requireSwitchesOnTx(this.switches, refs);
  }

  /** §6.1 step 4.3: KYC VERIFIED, else `KYC_REQUIRED` with the status and whose it is (OP-24). */
  private async requireKyc(userId: string, party: 'SELF' | 'OTHER'): Promise<void> {
    const kycStatus = await this.kyc.getKycStatus(userId);
    if (kycStatus !== 'VERIFIED') throw new DomainError('KYC_REQUIRED', { kycStatus, party });
  }

  /**
   * §6.1 step 7 on the locked row: taken by another accept → `ALREADY_BOOKED` (BR-07); expired (by the sweeper or
   * past `request_expires_at`) → `REQUEST_EXPIRED`; any other non-pending status → `STATE_CONFLICT`.
   */
  private requireLive(row: BookingRow): void {
    if (row.status === 'CANCELLED_BY_SYSTEM' && row.cancel_reason === 'ANOTHER_ACCEPTED') {
      throw new DomainError('ALREADY_BOOKED');
    }
    if (row.status === 'EXPIRED') throw new DomainError('REQUEST_EXPIRED');
    if (row.status !== 'REQUESTED' && row.status !== 'OFFERED') {
      throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
    }
    if (
      row.request_expires_at !== null &&
      row.request_expires_at.getTime() <= this.clock.now().getTime()
    ) {
      throw new DomainError('REQUEST_EXPIRED');
    }
  }

  private count(outcome: string): void {
    this.metrics.emit('marketplace.accept_total', 1, 'Count', { outcome });
  }
}

/** An OPEN parcel always has its size class and weight (shipments publish rules). */
function sizeClassOf(parcel: ShipmentFacts) {
  if (parcel.sizeClass === null) throw new Error(`shipment ${parcel.id} has no size class`);
  return parcel.sizeClass;
}

function weightOf(parcel: ShipmentFacts): number {
  if (parcel.weightG === null) throw new Error(`shipment ${parcel.id} has no weight`);
  return parcel.weightG;
}

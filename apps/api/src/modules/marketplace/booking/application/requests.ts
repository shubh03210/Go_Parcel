// Requests and offers (marketplace spec §5.1, §5.2; BOOK-001, BOOK-008, PRICE-003; P4-03). One transaction each, the
// first failure wins, locks in the arch §7.2 order (§2.4):
//   request: dues → user(sender, share) → KYC → switches (cached) → shipment → trip(share) → limits → still matches
//            → short halt → quote → REQUESTED + state event + `marketplace.booking.requested`
//   offer:   user(traveler, share) → KYC → switches (cached) → traveler_profile → shipment → trip(share) → limits →
//            eligibility as at accept → quote → OFFERED + state event + `marketplace.booking.offered`
// Capacity is not reserved here (only at accept, BOOK-007), so an unlocked capacity read is enough.
import {
  type Actor,
  type BookingInitiator,
  type BookingRequest,
  type BookingResponse,
  type OfferRequest,
  PAYMENT_METHOD_SWITCH,
  type PaymentMethod,
  type SwitchRef,
  TRAVEL_MODE_SWITCH,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Switches } from '../../../../platform/switches/index.js';
import { AccessAccounts, AccessKyc } from '../../../access/contracts/index.js';
import { MoneyDues } from '../../../money/contracts/index.js';
import { NetworkMatching, NetworkTrips, type TripFacts } from '../../../network/contracts/index.js';
import {
  type Quote,
  ShipmentCommands,
  type ShipmentFacts,
  ShipmentPricing,
} from '../../../shipments/contracts/index.js';
import { type LegVerdict, MatchFinder } from '../../matching/application/matching.js';
import { requireSwitchesOn } from '../../matching/application/switch-guard.js';
import { departureAt, isShortHalt } from '../../matching/domain/match-rules.js';
import { requestExpiry } from '../domain/booking-rules.js';
import {
  bookingById,
  countPendingOfShipment,
  insertBooking,
  pendingOfLeg,
} from '../infrastructure/booking.sql.js';
import { bookingFacts, BookingRecords } from './booking-records.js';
import { BookingViews } from './booking-views.js';

interface Leg {
  readonly shipmentId: string;
  readonly tripId: string;
  readonly pickupStopId: string;
  readonly deliveryStopId: string;
}

const user = (id: string): Actor => ({ type: 'USER', id });

/** Both stops on the trip, pickup before delivery (§5.1 step 6); else `VALIDATION_FAILED` with the field path. */
function legStops(trip: TripFacts, leg: Leg) {
  const pickup = trip.stops.find((s) => s.id === leg.pickupStopId);
  const delivery = trip.stops.find((s) => s.id === leg.deliveryStopId);
  if (pickup === undefined || delivery === undefined || pickup.seq >= delivery.seq) {
    throw new DomainError('VALIDATION_FAILED', {
      errors: [
        { path: pickup === undefined ? 'pickupStopId' : 'deliveryStopId', code: 'not_on_trip' },
      ],
    });
  }
  return { pickup, delivery };
}

/** §5.1 step 8 / §5.2 step 5: a failed rule → `NO_LONGER_MATCHES`, the cap → `CUSTODY_CAP_REACHED`, OP-16 → `JOURNEY_TOO_SOON`. */
function requireMatch(verdict: LegVerdict): void {
  if (verdict === 'RULE') throw new DomainError('NO_LONGER_MATCHES', { reason: 'RULE' });
  if (verdict === 'CUSTODY_CAP') throw new DomainError('CUSTODY_CAP_REACHED');
  if (verdict === 'TOO_SOON') throw new DomainError('JOURNEY_TOO_SOON');
}

@Injectable()
export class BookingRequests {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly switches: Switches,
    private readonly accounts: AccessAccounts,
    private readonly kyc: AccessKyc,
    private readonly dues: MoneyDues,
    private readonly shipments: ShipmentCommands,
    private readonly pricing: ShipmentPricing,
    private readonly trips: NetworkTrips,
    private readonly network: NetworkMatching,
    private readonly matcher: MatchFinder,
    private readonly records: BookingRecords,
    private readonly views: BookingViews,
  ) {}

  /** `POST /bookings` (§5.1): the route serves SUSPENDED accounts so that dues are reported first (OP-4). */
  async request(senderId: string, body: BookingRequest): Promise<BookingResponse> {
    const row = await this.db.tx(async () => {
      // 1–3: dues, account (rank 1, share), KYC.
      if (await this.dues.hasUnpaidSenderDues(senderId)) throw new DomainError('DUES_BLOCKED');
      await this.accounts.requireActive(senderId);
      await this.requireKyc(senderId);
      // 4: switches (cached), from unlocked facts. Another user's parcel → NOT_FOUND before any switch answer.
      const facts = await this.shipments.getFacts(body.shipmentId);
      if (facts.senderId !== senderId) throw new DomainError('NOT_FOUND');
      const tripFacts = await this.trips.getFacts(body.tripId);
      await this.requireSwitches(tripFacts, facts);
      // 5: shipment (rank 3), own and OPEN.
      const parcel = await this.lockShipment(body.shipmentId);
      // 6: trip FOR SHARE (rank 6); both stops on it.
      await this.trips.lockForShare(body.tripId);
      const trip = await this.trips.getFacts(body.tripId);
      const { pickup, delivery } = legStops(trip, body);
      // 7: limits under the shipment lock (offers do not count, BOOK-001), then one live booking per leg (OP-13).
      const max = await this.config.get('CFG-MAX-CONCURRENT-REQUESTS');
      const [live] = await this.db.query(countPendingOfShipment, parcel.id, 'REQUESTED');
      if ((live?.n ?? 0) >= max) throw new DomainError('MAX_REQUESTS_REACHED', { max });
      await this.requireLegFree(body);
      // 8: still matches (incl. "not own trip", rule 7) and the online time guard (OP-16).
      requireMatch(await this.matcher.checkRequestLeg(senderId, parcel, body));
      // 9: short halt (PD-24, BOOK-001 AC 3).
      const warn = await this.config.get('CFG-SHORT-HALT-WARN-MINUTES');
      const shortHalt = isShortHalt(pickup.haltMinutes, delivery.haltMinutes, warn);
      if (shortHalt && body.shortHaltAck !== true) {
        throw new DomainError('SHORT_HALT_NOT_ACKNOWLEDGED', {
          errors: [{ path: 'shortHaltAck', code: 'required' }],
        });
      }
      // 10: the quote the sender saw (PRICE-003, OP-13).
      const method = parcel.paymentMethod as PaymentMethod;
      const quote = await this.quote(body, method);
      if (quote.pricePaise !== body.expectedPricePaise) {
        throw new DomainError('NO_LONGER_MATCHES', { reason: 'PRICE_CHANGED' });
      }
      // 11: REQUESTED.
      return this.insert({
        leg: body,
        parcel,
        travelerId: trip.travelerId,
        initiator: 'SENDER',
        quote,
        shortHaltAck: shortHalt && body.shortHaltAck === true,
        pickupDeparture: departureAt(pickup),
        ttlKey: 'CFG-REQUEST-TTL',
        actor: user(senderId),
      });
    });
    return this.views.view(row, senderId);
  }

  /** `POST /trips/{id}/offers` (§5.2): default SUSPENDED guard (`ACCOUNT_SUSPENDED`); not own trip → `NOT_FOUND`. */
  async offer(travelerId: string, tripId: string, body: OfferRequest): Promise<BookingResponse> {
    const leg: Leg = { ...body, tripId };
    const row = await this.db.tx(async () => {
      // 1: account (rank 1, share), KYC.
      await this.accounts.requireActive(travelerId);
      await this.requireKyc(travelerId);
      // 2: switches (cached), from unlocked facts. Another user's trip → NOT_FOUND first.
      const tripFacts = await this.trips.getFacts(tripId);
      if (tripFacts.travelerId !== travelerId) throw new DomainError('NOT_FOUND');
      const facts = await this.shipments.getFacts(body.shipmentId);
      await this.requireSwitches(tripFacts, facts);
      // 3: traveler profile (rank 2), shipment (rank 3, OPEN), trip FOR SHARE (rank 6, PUBLISHED).
      await this.db.lockSet([{ table: 'trv_traveler_profile', keys: [travelerId] }]);
      const parcel = await this.lockShipment(body.shipmentId);
      await this.trips.lockForShare(tripId);
      const trip = await this.trips.getFacts(tripId);
      if (trip.status !== 'PUBLISHED') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: trip.status });
      }
      const { pickup } = legStops(trip, leg);
      // 4: limits under the shipment lock (arch §8.3), then one live booking per leg (OP-13).
      const max = await this.config.get('CFG-MAX-OPEN-OFFERS-PER-PARCEL');
      const [live] = await this.db.query(countPendingOfShipment, parcel.id, 'OFFERED');
      if ((live?.n ?? 0) >= max) throw new DomainError('OFFER_LIMIT_REACHED', { max });
      await this.requireLegFree(leg);
      // 5: eligibility as at accept (BOOK-008 workflow 1): sender ACTIVE and VERIFIED, rules incl. cash and the cap.
      requireMatch(await this.matcher.checkOfferLeg(trip, parcel.id, leg));
      // 6: the quote ("You earn ₹X"); 7: OFFERED, the sender acknowledges a short halt at accept.
      const quote = await this.quote(leg, parcel.paymentMethod as PaymentMethod);
      return this.insert({
        leg,
        parcel,
        travelerId,
        initiator: 'TRAVELER',
        quote,
        shortHaltAck: false,
        pickupDeparture: departureAt(pickup),
        ttlKey: 'CFG-OFFER-TTL',
        actor: user(travelerId),
      });
    });
    return this.views.view(row, travelerId);
  }

  private async requireKyc(userId: string): Promise<void> {
    const kycStatus = await this.kyc.getKycStatus(userId);
    if (kycStatus !== 'VERIFIED') throw new DomainError('KYC_REQUIRED', { kycStatus });
  }

  /**
   * §5.1 step 4 / §5.2 step 2 (arch §7.7, BR-44): `SWITCH-NEW-BOOKINGS`, the trip's mode, the parcel's payment
   * method and its city pair (no pair row = ON). Existing bookings are not affected.
   */
  private async requireSwitches(trip: TripFacts, parcel: ShipmentFacts): Promise<void> {
    const refs: SwitchRef[] = ['SWITCH-NEW-BOOKINGS', TRAVEL_MODE_SWITCH[trip.mode]];
    if (parcel.paymentMethod !== null) refs.push(PAYMENT_METHOD_SWITCH[parcel.paymentMethod]);
    if (parcel.originCityId !== null && parcel.destinationCityId !== null) {
      const pair = await this.network.cityPair(parcel.originCityId, parcel.destinationCityId);
      if (pair !== null) refs.push({ key: 'SWITCH-CITY-PAIR', scopeId: pair.id });
    }
    await requireSwitchesOn(this.switches, refs);
  }

  /** The shipment FOR UPDATE (rank 3) through the kernel, re-read: OPEN, else `STATE_CONFLICT` (`currentStatus`). */
  private async lockShipment(shipmentId: string): Promise<ShipmentFacts> {
    await this.db.lockSet([{ table: 'shp_shipment', keys: [shipmentId] }]);
    const parcel = await this.shipments.getFacts(shipmentId);
    if (parcel.status !== 'OPEN') {
      throw new DomainError('STATE_CONFLICT', { currentStatus: parcel.status });
    }
    return parcel;
  }

  /** OP-13: a live REQUESTED/OFFERED booking on the same leg → `STATE_CONFLICT` with its status and id. */
  private async requireLegFree(leg: Leg): Promise<void> {
    const [existing] = await this.db.query(
      pendingOfLeg,
      leg.shipmentId,
      leg.tripId,
      leg.pickupStopId,
      leg.deliveryStopId,
    );
    if (existing !== undefined) {
      throw new DomainError('STATE_CONFLICT', {
        currentStatus: existing.status,
        bookingId: existing.id,
      });
    }
  }

  /** `pricing.createQuote` (§5.1 step 10, OP-13): `BELOW_MIN_EARNING` → `NO_LONGER_MATCHES`; other reasons pass. */
  private async quote(leg: Leg, paymentMethod: PaymentMethod): Promise<Quote> {
    try {
      return await this.pricing.createQuote({ ...leg, paymentMethod });
    } catch (error) {
      if (
        error instanceof DomainError &&
        error.code === 'QUOTE_UNAVAILABLE' &&
        error.extra?.['reason'] === 'BELOW_MIN_EARNING'
      ) {
        throw new DomainError('NO_LONGER_MATCHES', { reason: 'RULE' });
      }
      throw error;
    }
  }

  /**
   * The new booking (§5.1 step 11, §5.2 step 7): parties, stops, the quote and its amounts, the config snapshot
   * (§6.4), the parcel's method and declared value (OP-5), the expiry (arch §7.3), a state event and the event.
   */
  private async insert(input: {
    leg: Leg;
    parcel: ShipmentFacts;
    travelerId: string;
    initiator: BookingInitiator;
    quote: Quote;
    shortHaltAck: boolean;
    pickupDeparture: Date | null;
    ttlKey: 'CFG-REQUEST-TTL' | 'CFG-OFFER-TTL';
    actor: Actor;
  }) {
    const { leg, parcel, quote } = input;
    const now = this.clock.now();
    const [ttlHours, cutoffHours, payWindowMinutes, commissionBp, gstBp] = await Promise.all([
      this.config.get(input.ttlKey),
      this.config.get('CFG-BOOKING-CUTOFF'),
      this.config.get('CFG-PAY-WINDOW'),
      this.config.get('CFG-COMMISSION-PCT'),
      this.config.get('CFG-GST-RATE'),
    ]);
    if (input.pickupDeparture === null)
      throw new DomainError('NO_LONGER_MATCHES', { reason: 'RULE' });
    const snapshot = {
      commissionBp,
      gstBp,
      quoteConfigVersion: quote.configVersion,
      payWindowMinutes,
      bookingCutoffHours: cutoffHours,
    };
    const id = this.records.newId();
    const status = input.initiator === 'SENDER' ? 'REQUESTED' : 'OFFERED';
    await this.db.execute(
      insertBooking,
      id,
      now,
      await this.records.newShortCode(),
      leg.shipmentId,
      leg.tripId,
      parcel.senderId,
      input.travelerId,
      input.initiator,
      leg.pickupStopId,
      leg.deliveryStopId,
      quote.id,
      quote.pricePaise,
      quote.commissionPaise,
      quote.gstPaise,
      quote.earningPaise,
      parcel.declaredValuePaise as number,
      JSON.stringify(snapshot),
      quote.paymentMethod,
      input.shortHaltAck,
      status,
      requestExpiry(now, ttlHours, input.pickupDeparture, cutoffHours),
    );
    await this.records.stateEvent(id, null, status, status, input.actor);
    const [row] = await this.db.query(bookingById, id);
    if (row === undefined) throw new Error(`booking ${id} not found after insert`);
    await this.records.emit(
      status === 'REQUESTED' ? 'marketplace.booking.requested' : 'marketplace.booking.offered',
      id,
      bookingFacts(row),
    );
    return row;
  }
}

// The booking body (marketplace spec §13.2): what one party sees. Parcel facts from shipments, the leg from network,
// the other party's public identity from access and its rating from reputation; the timeline from `bkg_state_event`
// without actor ids. Never PNR, coach, seat, phone, full name or recipient data (BR-27, schema §2).
import type { BookingResponse, BookingViewerRole } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { AccessProfiles } from '../../../access/contracts/index.js';
import { MoneyCheckout } from '../../../money/contracts/index.js';
import { NetworkTrips, type TripFacts } from '../../../network/contracts/index.js';
import { ShipmentCommands } from '../../../shipments/contracts/index.js';
import { isShortHalt } from '../../matching/domain/match-rules.js';
import { Reputations } from '../../reputation/application/reputation.js';
import { allowedActions } from '../domain/booking-rules.js';
import { type BookingRow, timelineOfBooking } from '../infrastructure/booking.sql.js';

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

type Stop = TripFacts['stops'][number];

const stopView = (s: Stop) => ({
  stopId: s.id,
  placeId: s.placeId,
  placeName: s.placeName,
  cityId: s.cityId,
  schedArrival: iso(s.schedArrival),
  schedDeparture: iso(s.schedDeparture),
  estArrival: iso(s.estArrival),
  estDeparture: iso(s.estDeparture),
  haltMinutes: s.haltMinutes,
});

/** The viewer's role on the booking; null for a user who is not a party (→ `NOT_FOUND`, arch §9.1). */
export function viewerRoleOf(row: BookingRow, userId: string): BookingViewerRole | null {
  if (row.sender_id === userId) return 'SENDER';
  if (row.traveler_id === userId) return 'TRAVELER';
  return null;
}

@Injectable()
export class BookingViews {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly shipments: ShipmentCommands,
    private readonly trips: NetworkTrips,
    private readonly profiles: AccessProfiles,
    private readonly reputations: Reputations,
    private readonly checkout: MoneyCheckout,
  ) {}

  async view(row: BookingRow, userId: string): Promise<BookingResponse> {
    const role = viewerRoleOf(row, userId);
    if (role === null) throw new DomainError('NOT_FOUND');
    const counterpartId = role === 'SENDER' ? row.traveler_id : row.sender_id;
    const now = this.clock.now();
    const [parcel, trip, identities, reputations, timeline, warnMinutes, payments] =
      await Promise.all([
        this.shipments.getFacts(row.shipment_id),
        this.trips.getFacts(row.trip_id),
        this.profiles.getPublicIdentities([counterpartId]),
        this.reputations.list([counterpartId], now),
        this.db.query(timelineOfBooking, row.id),
        this.config.get('CFG-SHORT-HALT-WARN-MINUTES'),
        this.checkout.summaryForBookings([row.id]),
      ]);
    const payment = payments.get(row.id) ?? { latestAttempt: null, refunds: [] };
    const pickup = trip.stops.find((s) => s.id === row.pickup_stop_id);
    const delivery = trip.stops.find((s) => s.id === row.delivery_stop_id);
    const { sizeClass, weightG, originCityId, destinationCityId, windowStart, windowEnd } = parcel;
    if (
      pickup === undefined ||
      delivery === undefined ||
      sizeClass === null ||
      weightG === null ||
      originCityId === null ||
      destinationCityId === null ||
      windowStart === null ||
      windowEnd === null
    ) {
      throw new Error(`booking ${row.id}: parcel or stops incomplete`);
    }
    const identity = identities.get(counterpartId);
    const reputation = reputations.get(counterpartId);
    const expired =
      row.request_expires_at !== null && row.request_expires_at.getTime() <= now.getTime();
    return {
      id: row.id,
      shortCode: row.short_code,
      status: row.status,
      deliveryId: row.delivery_id,
      cancelReason: row.cancel_reason,
      initiator: row.initiator,
      viewerRole: role,
      paymentMethod: row.payment_method,
      requestExpiresAt: iso(row.request_expires_at),
      paymentDueAt: iso(row.payment_due_at),
      acceptedAt: iso(row.accepted_at),
      confirmedAt: iso(row.confirmed_at),
      opsAttention: row.ops_attention,
      shortHaltAck: row.short_halt_ack,
      parcel: {
        id: parcel.id,
        sizeClass,
        weightG,
        categoryName: parcel.categoryName,
        description: parcel.description,
        fragile: parcel.fragile,
        declaredValuePaise: row.declared_value_paise,
        originCityId,
        destinationCityId,
        windowStart: windowStart.toISOString(),
        windowEnd: windowEnd.toISOString(),
      },
      trip: {
        id: trip.id,
        mode: trip.mode,
        pickupStop: stopView(pickup),
        deliveryStop: stopView(delivery),
        shortHalt: isShortHalt(pickup.haltMinutes, delivery.haltMinutes, warnMinutes),
      },
      ...(role === 'SENDER'
        ? { pricePaise: row.price_paise }
        : { earningPaise: row.earning_paise }),
      counterpart: {
        firstName: identity?.firstName ?? null,
        lastNameInitial: identity?.lastNameInitial ?? null,
        kycVerified: identity?.kycVerified ?? false,
        ratingAvg: reputation?.ratingAvg ?? null,
        ratingCount: reputation?.ratingCount ?? 0,
      },
      timeline: timeline.map((t) => ({
        status: t.to_status,
        cause: t.cause,
        at: t.created_at.toISOString(),
      })),
      allowedActions: allowedActions(row.status, row.initiator, role, expired),
      // OP-15: refund amounts are the sender's money (the traveler never sees the price, BR-27).
      payment: role === 'SENDER' ? payment : { ...payment, refunds: [] },
    };
  }
}

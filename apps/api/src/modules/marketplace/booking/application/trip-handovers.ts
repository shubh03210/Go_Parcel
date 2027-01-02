// The traveler's day of travel, `GET /trips/{id}/handovers` (custody spec §12.2, §14; App Flow §6.6; HAND-001/002;
// P6-09). Marketplace hosts it: the trip's deliveries are found through its bookings. One row per delivery and stage
// (the latest round, `CustodyMonitor.summaries`), by stop and time, with the sender's first name, the booking code, the
// cash to collect and the pending-sync and claim badges. A fixed number of queries per trip, never one per row. Only the
// trip's traveler; anyone else → NOT_FOUND. Never a code, phone, surname, seat or PNR.
import {
  type HandoverStage,
  STAGE_LIVE_STATUS,
  type TripHandoverBadge,
  type TripHandoversResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { AccessProfiles } from '../../../access/contracts/index.js';
import { CustodyMonitor } from '../../../custody/contracts/index.js';
import { NetworkTrips } from '../../../network/contracts/index.js';
import { deliveriesOfTrip } from '../infrastructure/booking.sql.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAGE_ORDER: Readonly<Record<HandoverStage, number>> = { PICKUP: 0, DELIVERY: 1, RETURN: 2 };

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

@Injectable()
export class TripHandovers {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly trips: NetworkTrips,
    private readonly monitor: CustodyMonitor,
    private readonly profiles: AccessProfiles,
  ) {}

  async list(userId: string, tripId: string): Promise<TripHandoversResponse> {
    if (!UUID.test(tripId)) throw new DomainError('NOT_FOUND');
    // An unknown trip is NOT_FOUND (network); another traveler's trip answers the same.
    const trip = await this.trips.getFacts(tripId.toLowerCase());
    if (trip.travelerId.toLowerCase() !== userId.toLowerCase()) {
      throw new DomainError('NOT_FOUND');
    }
    const bookings = await this.db.query(deliveriesOfTrip, trip.id);
    const deliveries = await this.monitor.summaries(bookings.map((b) => b.delivery_id));
    const byDelivery = new Map(deliveries.map((d) => [d.id.toLowerCase(), d]));
    const names = await this.profiles.getPublicIdentities([
      ...new Set(bookings.map((b) => b.sender_id)),
    ]);
    const stops = new Map(trip.stops.map((s) => [s.id, s]));
    const now = this.clock.now().getTime();

    const items: TripHandoversResponse['items'] = [];
    for (const booking of bookings) {
      const delivery = byDelivery.get(booking.delivery_id.toLowerCase());
      if (delivery === undefined || delivery.status === 'CANCELLED') continue;
      const cashStage =
        booking.payment_method === 'CASH_PICKUP'
          ? 'PICKUP'
          : booking.payment_method === 'COD'
            ? 'DELIVERY'
            : null;
      for (const s of delivery.stages) {
        // The RETURN stage meets at the pickup stop (custody spec §3.2; P7-03 sets its own place with the plan).
        const stopId = s.stage === 'DELIVERY' ? booking.delivery_stop_id : booking.pickup_stop_id;
        const stop = stops.get(stopId);
        const badges: TripHandoverBadge[] = [];
        if (s.verifiedAt === null) {
          if (s.syncDueAt.getTime() <= now) badges.push('SYNC_OVERDUE');
          if (s.reportPendingAt !== null) badges.push('REPORT_PENDING');
          if (s.claimedAt !== null) badges.push('CLAIMED');
          if (s.lockedAt !== null) badges.push('LOCKED');
        }
        items.push({
          deliveryId: delivery.id,
          bookingId: booking.id,
          shortCode: booking.short_code,
          deliveryStatus: delivery.status,
          paymentMethod: booking.payment_method,
          cashAmountPaise: cashStage === s.stage ? booking.price_paise : null,
          sender: {
            firstName: names.get(booking.sender_id.toLowerCase())?.firstName ?? null,
          },
          stage: s.stage,
          round: s.round,
          live: STAGE_LIVE_STATUS[s.stage] === delivery.status,
          stopId,
          stopName: stop?.placeName ?? '',
          stopTime: iso(stop?.estArrival ?? stop?.schedArrival ?? stop?.schedDeparture ?? null),
          windowStartsAt: s.windowStartsAt.toISOString(),
          syncDueAt: s.syncDueAt.toISOString(),
          approach30At: iso(s.approach30At),
          arrivedAt: iso(s.arrivedAt),
          verifiedAt: iso(s.verifiedAt),
          claimedAt: iso(s.claimedAt),
          badges,
        });
      }
    }
    const when = (i: (typeof items)[number]): number => Date.parse(i.stopTime ?? i.windowStartsAt);
    items.sort(
      (a, b) =>
        when(a) - when(b) ||
        STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] ||
        a.shortCode.localeCompare(b.shortCode),
    );
    return { tripId: trip.id, tripMode: trip.mode, items };
  }
}

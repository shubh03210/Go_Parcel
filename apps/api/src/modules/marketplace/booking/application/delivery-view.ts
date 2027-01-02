// The delivery as a party sees it, `GET /deliveries/{id}` (custody spec §12.2, §14, OP-15; HAND-001/005; P6-09a for
// the P6-09 screens). Marketplace hosts it because the view needs booking facts (short code, payment method, pending
// reports, cash confirmation). Custody gives the stage times (`CustodyMonitor.summaries`), the evidence counts and the
// seat gate (`CustodyHandover.seatFor`: only for the counterparty of a PICKUP / RETURN stage after its reveal, logged
// `SEAT_REVEAL`). Parties by first name only; never a code, phone, surname or PNR. `clientConfig` publishes the live
// `CFG-PHOTO-MAX-KB` / `CFG-UPLOAD-RETRY-MINUTES` for the camera and the photo queue (the server enforces its own).
import {
  type DeliveryViewResponse,
  type HandoverStage,
  STAGE_LIVE_STATUS,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { AccessProfiles } from '../../../access/contracts/index.js';
import {
  CustodyDeliveries,
  CustodyHandover,
  CustodyMonitor,
} from '../../../custody/contracts/index.js';
import { MoneyCash } from '../../../money/contracts/index.js';
import { NetworkTrips } from '../../../network/contracts/index.js';
import { BookingRecords } from './booking-records.js';
import { MonitorFacts } from './monitor-facts.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Stages whose counterparty is the sender (custody spec §3.2): the traveler holds the seat the sender walks to. */
const SENDER_COUNTERPARTY: readonly HandoverStage[] = ['PICKUP', 'RETURN'];

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

@Injectable()
export class DeliveryViews {
  constructor(
    private readonly config: Config,
    private readonly deliveries: CustodyDeliveries,
    private readonly monitor: CustodyMonitor,
    private readonly handover: CustodyHandover,
    private readonly records: BookingRecords,
    private readonly facts: MonitorFacts,
    private readonly cash: MoneyCash,
    private readonly trips: NetworkTrips,
    private readonly profiles: AccessProfiles,
  ) {}

  async get(userId: string, deliveryId: string): Promise<DeliveryViewResponse> {
    if (!UUID.test(deliveryId)) throw new DomainError('NOT_FOUND');
    const delivery = await this.deliveries.get(deliveryId.toLowerCase());
    const viewer = userId.toLowerCase();
    const role =
      delivery?.senderId.toLowerCase() === viewer
        ? 'SENDER'
        : delivery?.travelerId.toLowerCase() === viewer
          ? 'TRAVELER'
          : null;
    if (delivery === null || role === null) throw new DomainError('NOT_FOUND');

    const [row] = await this.monitor.summaries([delivery.id]);
    if (row === undefined) throw new DomainError('NOT_FOUND');
    const booking = await this.records.row(delivery.bookingId);
    const trip = await this.trips.getFacts(delivery.tripId);
    const reports = await this.facts.pendingReports([delivery.bookingId], true);
    const evidence = await this.monitor.evidenceCounts(delivery.id);
    const identities = await this.profiles.getPublicIdentities([
      delivery.senderId,
      delivery.travelerId,
    ]);
    const maxAttempts = await this.config.get('CFG-HANDOVER-CODE-MAX-ATTEMPTS');
    const regenMax = await this.config.get('CFG-CODE-REGEN-MAX');
    const photoMaxKb = await this.config.get('CFG-PHOTO-MAX-KB');
    const uploadRetryMinutes = await this.config.get('CFG-UPLOAD-RETRY-MINUTES');

    // The seat: for the sender, the live PICKUP / RETURN stage once revealed (a car trip has no seat; the meeting point
    // is the stop). The traveler knows their own seat.
    let seat: DeliveryViewResponse['seat'];
    if (role === 'SENDER' && trip.mode !== 'CAR') {
      const live = row.stages.find(
        (s) =>
          SENDER_COUNTERPARTY.includes(s.stage) &&
          STAGE_LIVE_STATUS[s.stage] === delivery.status &&
          s.seatRevealedAt !== null,
      );
      if (live !== undefined) {
        const found = await this.handover.seatFor(delivery.id, live.stage, {
          type: 'USER',
          id: userId,
        });
        if (found !== null) seat = { stage: live.stage, ...found };
      }
    }

    const method = booking.payment_method;
    const cashStage = method === 'CASH_PICKUP' ? 'PICKUP' : method === 'COD' ? 'DELIVERY' : null;
    const confirmation =
      cashStage === null ? null : await this.cash.getConfirmation(delivery.id, cashStage);

    const stopOf = (stage: HandoverStage) => {
      const id = stage === 'DELIVERY' ? delivery.deliveryStopId : delivery.pickupStopId;
      const stop = trip.stops.find((s) => s.id === id);
      return {
        stopId: id,
        stopName: stop?.placeName ?? '',
        stopTime: iso(stop?.estArrival ?? stop?.schedArrival ?? stop?.schedDeparture ?? null),
      };
    };

    return {
      deliveryId: delivery.id,
      bookingId: delivery.bookingId,
      shortCode: booking.short_code,
      role,
      status: delivery.status,
      paymentMethod: method,
      tripId: delivery.tripId,
      tripMode: trip.mode,
      expectedArrivalAt: delivery.expectedArrivalAt.toISOString(),
      terminalAt: iso(delivery.terminalAt),
      sender: {
        firstName: identities.get(delivery.senderId.toLowerCase())?.firstName ?? null,
      },
      traveler: {
        firstName: identities.get(delivery.travelerId.toLowerCase())?.firstName ?? null,
      },
      stages: row.stages.map((s) => ({
        stage: s.stage,
        round: s.round,
        ...stopOf(s.stage),
        windowStartsAt: s.windowStartsAt.toISOString(),
        syncDueAt: s.syncDueAt.toISOString(),
        revealAt: s.seatRevealAt.toISOString(),
        revealed: s.seatRevealedAt !== null,
        approach30At: iso(s.approach30At),
        arrivedAt: iso(s.arrivedAt),
        verifiedAt: iso(s.verifiedAt),
        claimedAt: iso(s.claimedAt),
        locked: s.lockedAt !== null && s.verifiedAt === null,
        attemptsLeft: Math.max(0, maxAttempts - s.attempts),
        regenerationsLeft: Math.max(0, regenMax - s.regeneratedCount),
        reportPending: s.reportPendingAt !== null,
      })),
      ...(seat === undefined ? {} : { seat }),
      pendingReports: reports.map((r) => ({
        id: r.id,
        stage: r.stage,
        type: r.type,
        status: r.status,
        reportedAt: r.reportedAt.toISOString(),
        applyAt: r.applyAt.toISOString(),
      })),
      cashConfirmation:
        cashStage === null
          ? null
          : {
              stage: cashStage,
              amountPaise: booking.price_paise,
              confirmedAt: iso(confirmation?.confirmedAt ?? null),
            },
      evidence: evidence.map((e) => ({ stage: e.stage, status: e.status, count: e.count })),
      clientConfig: { photoMaxKb, uploadRetryMinutes },
    };
  }
}

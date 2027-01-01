// The recipient page's data (custody spec §10.3, OP-15; HAND-006, PD-12; P6-07): marketplace hosts
// `GET /recipient/{token}` because the view needs booking facts (COD amount, cash confirmation, status). Custody decides
// the link and the session (`RecipientAccess`), reveals the seat (`CustodyHandover.seatFor`, logged) and signs the
// delivery photo. Never the sender's phone or surname, the traveler's name, the PNR or a code.
import {
  type Actor,
  RECIPIENT_PRIVACY_NOTICE_VERSION,
  type RecipientView,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { AccessProfiles } from '../../../access/contracts/index.js';
import {
  CustodyDeliveries,
  CustodyEvidence,
  CustodyHandover,
  RecipientAccess,
  recipientActor,
} from '../../../custody/contracts/index.js';
import { MoneyCash } from '../../../money/contracts/index.js';
import { NetworkTrips } from '../../../network/contracts/index.js';
import { BookingRecords } from './booking-records.js';

const HOUR_MS = 3_600_000;

@Injectable()
export class RecipientViews {
  constructor(
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly access: RecipientAccess,
    private readonly deliveries: CustodyDeliveries,
    private readonly handover: CustodyHandover,
    private readonly evidence: CustodyEvidence,
    private readonly records: BookingRecords,
    private readonly cash: MoneyCash,
    private readonly trips: NetworkTrips,
    private readonly profiles: AccessProfiles,
  ) {}

  /**
   * §10.3: `UNAVAILABLE` without a resolved link (the kernel already refused nothing: the route is optional);
   * `OTP_REQUIRED` without a session on this device; `READY` with the delivery.
   */
  async view(
    actor: Actor | undefined,
    token: string,
    cookie: string | undefined,
  ): Promise<RecipientView> {
    if (actor?.type !== 'RECIPIENT') return { state: 'UNAVAILABLE' };
    const session = await this.access.resolve(token, cookie);
    if (session?.deliveryId !== actor.id) {
      return { state: 'OTP_REQUIRED', privacyNoticeVersion: RECIPIENT_PRIVACY_NOTICE_VERSION };
    }
    const delivery = await this.deliveries.get(session.deliveryId);
    if (delivery === null) return { state: 'UNAVAILABLE' };
    const booking = await this.records.row(delivery.bookingId);
    const trip = await this.trips.getFacts(delivery.tripId);
    const stop = trip.stops.find((s) => s.id === delivery.deliveryStopId);
    const round = delivery.stages
      .filter((s) => s.stage === 'DELIVERY')
      .reduce<(typeof delivery.stages)[number] | undefined>(
        (latest, s) => (latest === undefined || s.round > latest.round ? s : latest),
        undefined,
      );
    const now = this.clock.now();
    const revealed = round !== undefined && now.getTime() >= round.seatRevealAt.getTime();
    const viewer = recipientActor(delivery.id);
    const seat = revealed ? await this.handover.seatFor(delivery.id, 'DELIVERY', viewer) : null;
    const graceHours = await this.config.get('CFG-LOST-CLAIM-GRACE');
    const stopName = stop?.placeName ?? '';
    const cod = booking.payment_method === 'COD';
    const confirmation = cod ? await this.cash.getConfirmation(delivery.id, 'DELIVERY') : null;
    const delivered = delivery.status === 'DELIVERED';
    const photo = delivered ? await this.evidence.recipientDeliveryPhoto(delivery.id) : null;
    const sender = (await this.profiles.getPublicIdentities([delivery.senderId])).get(
      delivery.senderId.toLowerCase(),
    );
    return {
      state: 'READY',
      delivery: {
        status: delivery.status,
        stage: {
          revealed,
          expectedArrivalAt: delivery.expectedArrivalAt.toISOString(),
          stopName,
          stopTime: (stop?.estArrival ?? stop?.schedArrival ?? null)?.toISOString() ?? null,
        },
        ...(seat === null || trip.mode === 'CAR' ? {} : { seat }),
        ...(revealed && trip.mode === 'CAR' ? { meetingPoint: { placeName: stopName } } : {}),
        ...(cod
          ? {
              codAmountPaise: booking.price_paise,
              cashConfirmedAt: confirmation?.confirmedAt.toISOString() ?? null,
            }
          : {}),
        deliveredAt: delivered ? (round?.verifiedAt?.toISOString() ?? null) : null,
        ...(photo === null ? {} : { deliveryPhotoUrl: photo.url }),
        lostClaimFrom: new Date(
          delivery.expectedArrivalAt.getTime() + graceHours * HOUR_MS,
        ).toISOString(),
      },
      sender: { firstName: sender?.firstName ?? null },
    };
  }
}

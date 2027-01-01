// Delivery messages (custody spec §8.1, §8.2, §8.4, §17; App Flow §10; comms spec §5.1, §6.2; P6-05). Each handler runs
// in the kernel handler transaction after custody or marketplace committed. Account holders (sender, traveler) get
// rows through `NotificationConsumer.notify` (preferences, WhatsApp + in-app); the parcel's recipient, who has no
// account, gets one WhatsApp row `recipient:<deliveryId>` whose link is resolved to `r/<token>` at send time (the token
// is never stored; custody logs the read). ON CONFLICT on `(event, template, channel, recipient)` makes a replayed event
// add nothing. No message carries a code, a seat, an amount or a name (BR-42): params are ids and the stage only.
import {
  type EventName,
  type EventPayload,
  type HandoverStage,
  NOTIFICATION_TEMPLATES,
  type NotificationTemplateCode,
} from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Db } from '../../../platform/db/index.js';
import { type EventMeta, OnEvent, Outbox } from '../../../platform/outbox/index.js';
import { CustodyDeliveries, type DeliveryView } from '../../custody/contracts/index.js';
import { insertRecipientNotification } from '../infrastructure/notification.sql.js';
import type { UserRecipient } from '../notifications/catalogue.js';
import { CommsAlerts } from './comms-alerts.js';
import { NotificationConsumer } from './notification-consumer.js';

const user = (userId: string): UserRecipient => ({ type: 'USER', userId });

/** Who hears about one delivery fact: account holders and, optionally, the parcel's recipient. */
interface Audience {
  readonly users: readonly UserRecipient[];
  readonly recipient: boolean;
}

/**
 * The counterparty of a handover stage (custody spec §5.1): the sender at PICKUP and RETURN, the recipient at DELIVERY.
 */
const counterpartyOf = (delivery: DeliveryView, stage: HandoverStage): Audience =>
  stage === 'DELIVERY'
    ? { users: [], recipient: true }
    : { users: [user(delivery.senderId)], recipient: false };

@Injectable()
export class DeliveryNotifications {
  private readonly logger = new Logger('Comms');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly consumer: NotificationConsumer,
    private readonly custody: CustodyDeliveries,
    private readonly alerts: CommsAlerts,
  ) {}

  /** §8.1: "Seat / meeting point revealed" to the stage's counterparty (`SEAT_REVEALED`). */
  @OnEvent('custody.delivery.seat_revealed', { handler: 'comms.notify-seat-revealed' })
  async onSeatRevealed(
    payload: EventPayload<'custody.delivery.seat_revealed'>,
    meta: EventMeta,
  ): Promise<void> {
    const delivery = await this.delivery(payload.deliveryId, meta);
    if (delivery === null) return;
    await this.send(
      'custody.delivery.seat_revealed',
      'SEAT_REVEALED',
      payload,
      meta,
      delivery.id,
      counterpartyOf(delivery, payload.stage),
      {
        deliveryId: delivery.id,
        stage: payload.stage,
      },
    );
  }

  /** §8.2: "30 min away" (`TRAVELER_APPROACHING`) or "Arrived" (`TRAVELER_ARRIVED`) to the counterparty. */
  @OnEvent('custody.delivery.approach_reported', {
    handler: 'comms.notify-traveler-approaching',
  })
  async onApproach(
    payload: EventPayload<'custody.delivery.approach_reported'>,
    meta: EventMeta,
  ): Promise<void> {
    const delivery = await this.delivery(payload.deliveryId, meta);
    if (delivery === null) return;
    const template = payload.kind === 'ARRIVED' ? 'TRAVELER_ARRIVED' : 'TRAVELER_APPROACHING';
    await this.send(
      'custody.delivery.approach_reported',
      template,
      payload,
      meta,
      delivery.id,
      counterpartyOf(delivery, payload.stage),
      {
        deliveryId: delivery.id,
        stage: payload.stage,
      },
    );
  }

  /** §6.1 (P6-03 event): the payer hears that the traveler confirmed the cash — sender (PICKUP), recipient (COD). */
  @OnEvent('marketplace.cash.confirmed', { handler: 'comms.notify-cash-confirmed' })
  async onCashConfirmed(
    payload: EventPayload<'marketplace.cash.confirmed'>,
    meta: EventMeta,
  ): Promise<void> {
    const audience: Audience =
      payload.stage === 'DELIVERY'
        ? { users: [], recipient: true }
        : { users: [user(payload.senderId)], recipient: false };
    await this.send(
      'marketplace.cash.confirmed',
      'CASH_CONFIRMED',
      payload,
      meta,
      payload.deliveryId,
      audience,
      {
        deliveryId: payload.deliveryId,
        stage: payload.stage,
      },
    );
  }

  /** §6.2: picked up — sender, traveler and recipient (`PICKED_UP`). */
  @OnEvent('marketplace.booking.picked_up', { handler: 'comms.notify-picked-up' })
  async onPickedUp(
    payload: EventPayload<'marketplace.booking.picked_up'>,
    meta: EventMeta,
  ): Promise<void> {
    await this.toEveryone('PICKED_UP', payload, meta);
  }

  /** §6.3: delivered — sender, traveler and recipient (`DELIVERED`). */
  @OnEvent('marketplace.booking.delivered', { handler: 'comms.notify-delivered' })
  async onDelivered(
    payload: EventPayload<'marketplace.booking.delivered'>,
    meta: EventMeta,
  ): Promise<void> {
    await this.toEveryone('DELIVERED', payload, meta);
  }

  /** §8.4 (HAND-013): the delivery is overdue — sender and traveler (`DELIVERY_OVERDUE`); never the recipient. */
  @OnEvent('custody.delivery.overdue', { handler: 'comms.notify-delivery-overdue' })
  async onOverdue(
    payload: EventPayload<'custody.delivery.overdue'>,
    meta: EventMeta,
  ): Promise<void> {
    const delivery = await this.delivery(payload.deliveryId, meta);
    if (delivery === null) return;
    await this.send(
      'custody.delivery.overdue',
      'DELIVERY_OVERDUE',
      payload,
      meta,
      delivery.id,
      { users: [user(delivery.senderId), user(delivery.travelerId)], recipient: false },
      { deliveryId: delivery.id },
    );
  }

  private async toEveryone(
    template: 'PICKED_UP' | 'DELIVERED',
    payload: EventPayload<'marketplace.booking.picked_up'>,
    meta: EventMeta,
  ): Promise<void> {
    const delivery = await this.custody.byBooking(payload.bookingId);
    if (delivery === null) {
      this.logger.warn({
        msg: 'booking has no delivery; no delivery message',
        bookingId: payload.bookingId,
        eventId: meta.eventId,
      });
      return;
    }
    await this.send(
      template === 'PICKED_UP' ? 'marketplace.booking.picked_up' : 'marketplace.booking.delivered',
      template,
      payload,
      meta,
      delivery.id,
      { users: [user(payload.senderId), user(payload.travelerId)], recipient: true },
      { deliveryId: delivery.id },
    );
  }

  private async delivery(deliveryId: string, meta: EventMeta): Promise<DeliveryView | null> {
    const delivery = await this.custody.get(deliveryId);
    if (delivery === null) {
      this.logger.warn({ msg: 'unknown delivery; no message', deliveryId, eventId: meta.eventId });
    }
    return delivery;
  }

  /** The users' rows through the consumer, then the recipient's WhatsApp row. */
  private async send<E extends EventName>(
    event: E,
    template: NotificationTemplateCode,
    payload: EventPayload<E>,
    meta: EventMeta,
    deliveryId: string,
    audience: Audience,
    params: Record<string, unknown>,
  ): Promise<void> {
    if (audience.users.length > 0) {
      await this.consumer.notify(
        {
          event,
          handler: `comms.notify-${template.toLowerCase().replaceAll('_', '-')}`,
          template,
          recipients: () => audience.users,
          params: () => params as never,
        },
        payload,
        meta,
      );
    }
    if (audience.recipient) await this.toRecipient(template, deliveryId, meta.eventId, params);
  }

  private async toRecipient(
    template: NotificationTemplateCode,
    deliveryId: string,
    eventId: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const spec = NOTIFICATION_TEMPLATES[template];
    const parsed = spec.params.parse(params);
    const now = this.clock.now();
    const [row] = await this.db.query(
      insertRecipientNotification,
      uuidv7({ msecs: now.getTime() }),
      now,
      deliveryId,
      eventId,
      spec.code,
      JSON.stringify(parsed),
    );
    if (row === undefined) return; // replayed event
    this.alerts.created(spec.code, 'WHATSAPP');
    await this.outbox.emit({
      name: 'comms.notification.queued',
      aggregateType: 'ntf_notification',
      aggregateId: row.id,
      payload: { notificationId: row.id, attempt: 1 },
    });
    this.logger.log({
      msg: 'notification created',
      notificationId: row.id,
      templateCode: spec.code,
      channel: 'WHATSAPP',
    });
  }
}

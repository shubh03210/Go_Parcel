// Recipient links (comms spec §6.2; custody spec §4.5, §17, OP-24; P6-02). When a booking becomes CONFIRMED, comms
// creates one `RECIPIENT` WhatsApp row (template `RECIPIENT_LINK`, `deep_link_path = recipient:<deliveryId>`); the
// token is never stored: `comms.send-whatsapp` reads it from custody at send time. The recipient has no account: no
// in-app row, no preferences, English template (Hindi only from a native speaker). The backfill of P4/P5 bookings
// (custody spec §4.7) calls `sendRecipientLink` directly, without an event.
import { type EventPayload, NOTIFICATION_TEMPLATES } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Db } from '../../../platform/db/index.js';
import { type EventMeta, OnEvent, Outbox } from '../../../platform/outbox/index.js';
import { CustodyDeliveries } from '../../custody/contracts/index.js';
import { insertRecipientNotification } from '../infrastructure/notification.sql.js';
import { CommsAlerts } from './comms-alerts.js';

const TEMPLATE = NOTIFICATION_TEMPLATES.RECIPIENT_LINK;

@Injectable()
export class RecipientLinks {
  private readonly logger = new Logger('Comms');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly custody: CustodyDeliveries,
    private readonly alerts: CommsAlerts,
  ) {}

  /** `comms.notify-recipient-link`: the recipient of a CONFIRMED booking gets the link (custody spec §4.5). */
  @OnEvent('marketplace.booking.confirmed', { handler: 'comms.notify-recipient-link' })
  async onBookingConfirmed(
    payload: EventPayload<'marketplace.booking.confirmed'>,
    meta: EventMeta,
  ): Promise<void> {
    const delivery = await this.custody.byBooking(payload.bookingId);
    if (delivery === null) {
      this.logger.warn({
        msg: 'confirmed booking has no delivery; no recipient link',
        bookingId: payload.bookingId,
        eventId: meta.eventId,
      });
      return;
    }
    await this.create(delivery.id, meta.eventId);
  }

  /**
   * `comms.sendRecipientLink(deliveryId)` (custody spec §4.7, OP-24): a new link message for the delivery's recipient,
   * outside any event (backfill; support resend in P9-03). Returns the notification id, or null for an unknown delivery.
   */
  async sendRecipientLink(deliveryId: string): Promise<string | null> {
    const delivery = await this.custody.get(deliveryId);
    if (delivery === null) return null;
    const now = this.clock.now();
    return this.db.tx(() => this.create(delivery.id, uuidv7({ msecs: now.getTime() })));
  }

  /** One WHATSAPP row for `recipient:<deliveryId>` (ON CONFLICT DO NOTHING: a replayed event adds nothing). */
  private async create(deliveryId: string, eventId: string): Promise<string | null> {
    const now = this.clock.now();
    const id = uuidv7({ msecs: now.getTime() });
    const [row] = await this.db.query(
      insertRecipientNotification,
      id,
      now,
      deliveryId,
      eventId,
      TEMPLATE.code,
      JSON.stringify(TEMPLATE.params.parse({})),
    );
    if (row === undefined) return null;
    this.alerts.created(TEMPLATE.code, 'WHATSAPP');
    await this.outbox.emit({
      name: 'comms.notification.queued',
      aggregateType: 'ntf_notification',
      aggregateId: row.id,
      payload: { notificationId: row.id, attempt: 1 },
    });
    this.logger.log({
      msg: 'notification created',
      notificationId: row.id,
      templateCode: TEMPLATE.code,
      channel: 'WHATSAPP',
    });
    return row.id;
  }
}

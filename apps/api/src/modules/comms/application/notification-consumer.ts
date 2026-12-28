// The notification consumer (comms spec §5.1–§5.3; NOTIF-001, USER-002). Each catalogue event has one handler; it
// runs in the kernel handler transaction after the business transaction committed, so a rolled-back business change
// creates nothing and a notification never touches the business transaction. Per recipient and channel one row is
// inserted (ON CONFLICT DO NOTHING, so a replayed event adds nothing); a new WhatsApp row also emits
// `comms.notification.queued` for its first attempt.
import {
  type EventName,
  type EventPayload,
  NOTIFICATION_TEMPLATES,
  type NotificationTemplateCode,
  type NotificationTemplateSpec,
} from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Db } from '../../../platform/db/index.js';
import { type EventMeta, OnEvent, Outbox } from '../../../platform/outbox/index.js';
import { AccessProfiles } from '../../access/contracts/index.js';
import { insertNotification } from '../infrastructure/notification.sql.js';
import { CATALOGUE, type CatalogueEntry } from '../notifications/catalogue.js';
import { CommsAlerts } from './comms-alerts.js';
import { plannedChannels } from './rules.js';

@Injectable()
export class NotificationConsumer {
  private readonly logger = new Logger('Comms');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly access: AccessProfiles,
    private readonly alerts: CommsAlerts,
  ) {}

  @OnEvent('access.kyc.verified', { handler: 'comms.notify-kyc-verified' })
  onKycVerified(payload: EventPayload<'access.kyc.verified'>, meta: EventMeta): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-kyc-verified'], payload, meta);
  }

  @OnEvent('access.kyc.rejected', { handler: 'comms.notify-kyc-rejected' })
  onKycRejected(payload: EventPayload<'access.kyc.rejected'>, meta: EventMeta): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-kyc-rejected'], payload, meta);
  }

  @OnEvent('access.user.restricted', { handler: 'comms.notify-user-restricted' })
  onUserRestricted(
    payload: EventPayload<'access.user.restricted'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-user-restricted'], payload, meta);
  }

  @OnEvent('access.user.suspended', { handler: 'comms.notify-user-suspended' })
  onUserSuspended(payload: EventPayload<'access.user.suspended'>, meta: EventMeta): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-user-suspended'], payload, meta);
  }

  @OnEvent('access.kyc.reverify_required', { handler: 'comms.notify-kyc-reverify' })
  onKycReverify(
    payload: EventPayload<'access.kyc.reverify_required'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-kyc-reverify'], payload, meta);
  }

  @OnEvent('access.user.reinstated', { handler: 'comms.notify-user-reinstated' })
  onUserReinstated(
    payload: EventPayload<'access.user.reinstated'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-user-reinstated'], payload, meta);
  }

  @OnEvent('network.trip.verified', { handler: 'comms.notify-trip-verified' })
  onTripVerified(payload: EventPayload<'network.trip.verified'>, meta: EventMeta): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-trip-verified'], payload, meta);
  }

  @OnEvent('network.trip.ticket_rejected', { handler: 'comms.notify-ticket-rejected' })
  onTicketRejected(
    payload: EventPayload<'network.trip.ticket_rejected'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-ticket-rejected'], payload, meta);
  }

  /** §5.1 steps 1–3 for one event. Runs in the handler transaction. */
  async notify<E extends EventName, C extends NotificationTemplateCode>(
    entry: CatalogueEntry<E, C>,
    payload: EventPayload<E>,
    meta: EventMeta,
  ): Promise<void> {
    const spec = NOTIFICATION_TEMPLATES[entry.template] as NotificationTemplateSpec;
    // The registry's params schema is the gate: no personal data, nothing outside the schema (§3.2).
    const params = spec.params.parse(entry.params(payload));
    const deepLink = spec.deepLink(params);
    const recipients = entry.recipients(payload);
    const prefs = await this.access.getNotificationPreferences(recipients.map((r) => r.userId));
    const now = this.clock.now();
    for (const recipient of recipients) {
      const pref = prefs.get(recipient.userId.toLowerCase());
      if (pref === undefined) {
        this.logger.warn({
          msg: 'notification recipient unknown; nothing created',
          event: entry.event,
          templateCode: spec.code,
          eventId: meta.eventId,
        });
        continue;
      }
      for (const channel of plannedChannels(spec.category, pref)) {
        const id = uuidv7({ msecs: now.getTime() });
        const inApp = channel === 'IN_APP';
        const [row] = await this.db.query(
          insertNotification,
          id,
          now,
          `user:${recipient.userId}`,
          recipient.userId,
          meta.eventId,
          spec.code,
          JSON.stringify(params),
          channel,
          // OP-8: an in-app row is in the user's list at once.
          inApp ? 'DELIVERED' : 'QUEUED',
          deepLink,
          inApp ? now : null,
        );
        if (row === undefined) continue; // replayed event: the row exists already (§5.3)
        this.alerts.created(spec.code, channel);
        if (channel === 'WHATSAPP') {
          await this.outbox.emit({
            name: 'comms.notification.queued',
            aggregateType: 'ntf_notification',
            aggregateId: row.id,
            payload: { notificationId: row.id, attempt: 1 },
          });
        }
        this.logger.log({
          msg: 'notification created',
          notificationId: row.id,
          templateCode: spec.code,
          channel,
        });
      }
    }
  }
}

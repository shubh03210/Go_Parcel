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

  // P4-06 (marketplace spec §11, §16, OP-31).
  @OnEvent('marketplace.match_alert.created', { handler: 'comms.notify-match-alert-to-sender' })
  onMatchAlertToSender(
    payload: EventPayload<'marketplace.match_alert.created'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-match-alert-to-sender'], payload, meta);
  }

  @OnEvent('marketplace.match_alert.created', { handler: 'comms.notify-match-alert-to-traveler' })
  onMatchAlertToTraveler(
    payload: EventPayload<'marketplace.match_alert.created'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-match-alert-to-traveler'], payload, meta);
  }

  @OnEvent('marketplace.booking.requested', { handler: 'comms.notify-booking-requested' })
  onBookingRequested(
    payload: EventPayload<'marketplace.booking.requested'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-booking-requested'], payload, meta);
  }

  @OnEvent('marketplace.booking.offered', { handler: 'comms.notify-booking-offered' })
  onBookingOffered(
    payload: EventPayload<'marketplace.booking.offered'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-booking-offered'], payload, meta);
  }

  // P5-10 (money spec §18): the sender of an online booking is asked to pay.
  @OnEvent('marketplace.booking.accepted', { handler: 'comms.notify-payment-due' })
  onPaymentDue(
    payload: EventPayload<'marketplace.booking.accepted'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-payment-due'], payload, meta);
  }

  @OnEvent('marketplace.booking.accepted', { handler: 'comms.notify-booking-accepted' })
  onBookingAccepted(
    payload: EventPayload<'marketplace.booking.accepted'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-booking-accepted'], payload, meta);
  }

  @OnEvent('marketplace.booking.rejected', { handler: 'comms.notify-booking-rejected' })
  onBookingRejected(
    payload: EventPayload<'marketplace.booking.rejected'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-booking-rejected'], payload, meta);
  }

  @OnEvent('marketplace.booking.expired', { handler: 'comms.notify-booking-expired' })
  onBookingExpired(
    payload: EventPayload<'marketplace.booking.expired'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-booking-expired'], payload, meta);
  }

  @OnEvent('marketplace.booking.expired', { handler: 'comms.notify-booking-payment-expired' })
  onBookingPaymentExpired(
    payload: EventPayload<'marketplace.booking.expired'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-booking-payment-expired'], payload, meta);
  }

  // P5-04 (money spec §18; PD-31).
  @OnEvent('money.refund.requested', { handler: 'comms.notify-refund-automatic' })
  onRefundAutomatic(
    payload: EventPayload<'money.refund.requested'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-refund-automatic'], payload, meta);
  }

  // P5-05 (money spec §7.3, §7.4, §18).
  @OnEvent('money.refund.succeeded', { handler: 'comms.notify-refund-succeeded' })
  onRefundSucceeded(
    payload: EventPayload<'money.refund.succeeded'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-refund-succeeded'], payload, meta);
  }

  @OnEvent('money.refund.failed', { handler: 'comms.notify-refund-delayed' })
  onRefundDelayed(payload: EventPayload<'money.refund.failed'>, meta: EventMeta): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-refund-delayed'], payload, meta);
  }

  // P5-07 (money spec §10, §18).
  @OnEvent('money.dues.item_created', { handler: 'comms.notify-dues-added' })
  onDuesAdded(payload: EventPayload<'money.dues.item_created'>, meta: EventMeta): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-dues-added'], payload, meta);
  }

  @OnEvent('money.dues.paid', { handler: 'comms.notify-dues-paid' })
  onDuesPaid(payload: EventPayload<'money.dues.paid'>, meta: EventMeta): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-dues-paid'], payload, meta);
  }

  @OnEvent('money.credit.lapsed', { handler: 'comms.notify-credit-lapsed' })
  onCreditLapsed(payload: EventPayload<'money.credit.lapsed'>, meta: EventMeta): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-credit-lapsed'], payload, meta);
  }

  @OnEvent('money.beneficiary.verified', { handler: 'comms.notify-payout-account-changed' })
  onBeneficiaryVerified(
    payload: EventPayload<'money.beneficiary.verified'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-payout-account-changed'], payload, meta);
  }

  @OnEvent('marketplace.booking.confirmed', { handler: 'comms.notify-booking-confirmed' })
  onBookingConfirmed(
    payload: EventPayload<'marketplace.booking.confirmed'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-booking-confirmed'], payload, meta);
  }

  @OnEvent('marketplace.booking.cancelled', { handler: 'comms.notify-booking-cancelled' })
  onBookingCancelled(
    payload: EventPayload<'marketplace.booking.cancelled'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-booking-cancelled'], payload, meta);
  }

  @OnEvent('marketplace.shipment.expired', { handler: 'comms.notify-shipment-expired' })
  onShipmentExpired(
    payload: EventPayload<'marketplace.shipment.expired'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-shipment-expired'], payload, meta);
  }

  // P4-07 (marketplace spec §12.2, §16).
  @OnEvent('marketplace.booking.custody_resolution_required', {
    handler: 'comms.notify-booking-ops-attention',
  })
  onBookingOpsAttention(
    payload: EventPayload<'marketplace.booking.custody_resolution_required'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-booking-ops-attention'], payload, meta);
  }

  // P6-04 (custody spec §7.1, §7.3, §17).
  @OnEvent('marketplace.pending_report.held', { handler: 'comms.notify-report-held' })
  onReportHeld(
    payload: EventPayload<'marketplace.pending_report.held'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-report-held'], payload, meta);
  }

  @OnEvent('marketplace.pending_report.superseded', { handler: 'comms.notify-report-superseded' })
  onReportSuperseded(
    payload: EventPayload<'marketplace.pending_report.superseded'>,
    meta: EventMeta,
  ): Promise<void> {
    return this.notify(CATALOGUE['comms.notify-report-superseded'], payload, meta);
  }

  /** §5.1 steps 1–3 for one event. Runs in the handler transaction. */
  async notify<E extends EventName, C extends NotificationTemplateCode>(
    entry: CatalogueEntry<E, C>,
    payload: EventPayload<E>,
    meta: EventMeta,
  ): Promise<void> {
    const spec = NOTIFICATION_TEMPLATES[entry.template] as NotificationTemplateSpec;
    const recipients = entry.recipients(payload);
    if (recipients.length === 0) return; // e.g. the other direction's match-alert handler
    // The registry's params schema is the gate: no personal data, nothing outside the schema (§3.2).
    const params = spec.params.parse(entry.params(payload));
    const deepLink = spec.deepLink(params);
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

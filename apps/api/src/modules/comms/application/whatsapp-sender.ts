// `comms.send-whatsapp` (comms spec §5.4; NOTIF-001, NOTIF-002; PD-59, AD-38): one WhatsApp attempt for one row.
// Runs in the kernel handler transaction, which holds the row lock, counts the attempt and keeps the decryption log
// row. The messaging port must never run inside a transaction (platform spec §14.2), so the provider call runs
// detached (`db.detached`, platform spec §3.1): messaging writes its dispatch row in its own transactions while this
// transaction waits. Provider problems are results: the handler records them and returns, so the attempt, the status
// and the decryption log always commit; it throws only on unexpected errors (then pg-boss retries the job).
import {
  type Actor,
  type EventPayload,
  isNotificationTemplateCode,
  type Language,
  NOTIFICATION_TEMPLATES,
  type NotificationTemplateSpec,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Db } from '../../../platform/db/index.js';
import { Messaging } from '../../../platform/messaging/index.js';
import { OnEvent } from '../../../platform/outbox/index.js';
import { AccessProfiles } from '../../access/contracts/index.js';
import { CustodyDeliveries, CustodyRecipient } from '../../custody/contracts/index.js';
import { ShipmentCommands } from '../../shipments/contracts/index.js';
import {
  activeTemplates,
  lockNotification,
  markAttemptFailed,
  markSent,
  type NotificationRow,
  startAttempt,
} from '../infrastructure/notification.sql.js';
import { CommsAlerts } from './comms-alerts.js';
import { afterFailure, type AttemptFailure } from './rules.js';

const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
/** `deep_link_path` of a recipient row (schema §8.5): `recipient:<deliveryId>`. */
const RECIPIENT_LINK_PREFIX = 'recipient:';

interface Rendered {
  readonly template: string;
  readonly language: Language;
  readonly bodyParams: string[];
  readonly urlButtonParam: string | undefined;
}

@Injectable()
export class WhatsAppSender {
  private readonly logger = new Logger('Comms');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly messaging: Messaging,
    private readonly access: AccessProfiles,
    private readonly alerts: CommsAlerts,
    private readonly deliveries: CustodyDeliveries,
    private readonly recipient: CustodyRecipient,
    private readonly shipments: ShipmentCommands,
  ) {}

  @OnEvent('comms.notification.queued', { handler: 'comms.send-whatsapp' })
  async send(payload: EventPayload<'comms.notification.queued'>): Promise<void> {
    // 1. Lock; only a QUEUED or FAILED row whose attempts match the job is sent (§5.3).
    const [row] = await this.db.query(lockNotification, payload.notificationId);
    if (
      row === undefined ||
      row.channel !== 'WHATSAPP' ||
      (row.status !== 'QUEUED' && row.status !== 'FAILED') ||
      row.attempts !== payload.attempt - 1
    ) {
      this.logger.debug({
        msg: 'send job is a duplicate or stale; nothing sent',
        notificationId: payload.notificationId,
        attempt: payload.attempt,
      });
      return;
    }
    // 2. Count the attempt before anything can fail.
    const attempts = payload.attempt;
    await this.db.execute(startAttempt, row.id, attempts, this.clock.now());

    // 3. The number, decrypted and logged in this transaction (arch §8.13): access for a user, shipments for the
    // recipient of a delivery (§6.2; a parcel sent to oneself uses the sender's own number, custody OP-14).
    const contact = await this.contactOf(row);
    if (contact === null) {
      await this.failed(row, attempts, 'NO_CONTACT');
      return;
    }

    // 4. Template in the user's language, else English (§3.3); parameters and the URL-button suffix (§6).
    const rendered = await this.render(row, contact.language);
    if (rendered === null) {
      await this.failed(row, attempts, 'TEMPLATE_UNAVAILABLE');
      return;
    }

    // 5. One provider attempt, outside this transaction (platform spec §14.2).
    const result = await this.db.detached(() =>
      this.messaging.sendTemplate({
        to: contact.phoneE164,
        template: rendered.template,
        language: rendered.language,
        bodyParams: rendered.bodyParams,
        urlButtonParam: rendered.urlButtonParam,
        subject: { type: 'ntf_notification', id: row.id },
      }),
    );

    // 6. Record the result.
    if (result.ok) {
      await this.db.execute(markSent, row.id, result.providerMessageId, this.clock.now());
      this.alerts.attempt(row.template_code, 'SENT');
      this.logger.log({
        msg: 'notification sent',
        notificationId: row.id,
        templateCode: row.template_code,
        attempts,
      });
      return;
    }
    await this.failed(row, attempts, result.failure);
  }

  /** The active WhatsApp row in `language`, else `en` with a warning; null if neither exists (§3.3). */
  private async render(row: NotificationRow, language: Language): Promise<Rendered | null> {
    if (!isNotificationTemplateCode(row.template_code)) return null;
    const spec = NOTIFICATION_TEMPLATES[row.template_code] as NotificationTemplateSpec;
    const rows = await this.db.query(activeTemplates, row.template_code, 'WHATSAPP');
    let chosen = rows.find((t) => t.language === language);
    let chosenLanguage: Language = language;
    if (chosen === undefined) {
      chosen = rows.find((t) => t.language === 'en');
      chosenLanguage = 'en';
      if (chosen !== undefined) {
        this.logger.warn({
          msg: 'no active template in the user language; English used',
          templateCode: row.template_code,
          language,
        });
      }
    }
    const providerTemplateId = chosen?.provider_template_id ?? null;
    if (providerTemplateId === null) return null;
    const params: Record<string, unknown> = spec.params.parse(row.params);
    const bodyParams = spec.whatsappParams.map((field) => String(params[field]));
    const link = row.deep_link_path;
    let urlButtonParam: string | undefined;
    if (link === null) {
      urlButtonParam = undefined;
    } else if (link.startsWith('/')) {
      urlButtonParam = link.slice(1);
    } else {
      // §6.2: `recipient:<deliveryId>` → `r/<token>`; custody logs the read (`RECIPIENT_LINK_READ`).
      const deliveryId = link.startsWith(RECIPIENT_LINK_PREFIX)
        ? link.slice(RECIPIENT_LINK_PREFIX.length)
        : null;
      if (deliveryId === null || deliveryId !== row.delivery_id) return null;
      const recipientLink = await this.recipient.getRecipientLink(
        deliveryId,
        `notification:${row.id}`,
      );
      if (recipientLink === null) return null;
      urlButtonParam = `r/${recipientLink.token}`;
    }
    return { template: providerTemplateId, language: chosenLanguage, bodyParams, urlButtonParam };
  }

  /** The number and language to send to, or null (no number, unknown delivery). */
  private async contactOf(
    row: NotificationRow,
  ): Promise<{ phoneE164: string; language: Language } | null> {
    if (row.recipient_type === 'USER' && row.user_id !== null) {
      return this.access.getContactForNotification(row.user_id, row.id);
    }
    if (row.recipient_type === 'RECIPIENT' && row.delivery_id !== null) {
      const delivery = await this.deliveries.get(row.delivery_id);
      if (delivery === null) return null;
      const contact = await this.shipments.getRecipientContact(
        delivery.shipmentId,
        SYSTEM,
        `notification:${row.id}`,
      );
      // The recipient has no account and no language choice: English (Hindi only from a native speaker).
      return contact === null || contact.phoneE164 === null
        ? null
        : { phoneE164: contact.phoneE164, language: 'en' };
    }
    return null;
  }

  /** §5.4 step 6: FAILED (retried by the sweeper) or DEAD, with the alert when ops must see it (§5.6). */
  private async failed(
    row: NotificationRow,
    attempts: number,
    failure: AttemptFailure,
  ): Promise<void> {
    const retries = await this.config.get('CFG-NOTIF-RETRIES');
    const decision = afterFailure(failure, attempts, retries);
    await this.db.execute(markAttemptFailed, row.id, decision.status, this.clock.now());
    this.alerts.attempt(row.template_code, failure);
    this.logger.warn({
      msg: decision.status === 'DEAD' ? 'notification dead' : 'notification attempt failed',
      notificationId: row.id,
      templateCode: row.template_code,
      status: decision.status,
      reason: failure,
      attempts,
    });
    if (decision.alert) {
      this.alerts.dead({
        notificationId: row.id,
        templateCode: row.template_code,
        attempts,
        errorClass: failure,
      });
    }
  }
}

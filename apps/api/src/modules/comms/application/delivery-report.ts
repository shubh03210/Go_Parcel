// `comms.record-delivery-report` (comms spec §5.7, §4; NOTIF-002; P2-12): applies a WhatsApp delivery report to its
// notification row. Only `ntf_notification` subjects; only the latest attempt's message id; never backwards. A
// failure is never re-routed to another channel (AD-38): a retry, if any is left, is again WhatsApp through the
// sweeper (§5.5).
import type { EventPayload } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Db } from '../../../platform/db/index.js';
import { OnEvent } from '../../../platform/outbox/index.js';
import { lockNotification, setStatus } from '../infrastructure/notification.sql.js';
import { CommsAlerts } from './comms-alerts.js';
import { afterFailure } from './rules.js';

@Injectable()
export class RecordDeliveryReport {
  private readonly logger = new Logger('Comms');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly alerts: CommsAlerts,
  ) {}

  @OnEvent('platform.message.delivery_reported', { handler: 'comms.record-delivery-report' })
  async handle(payload: EventPayload<'platform.message.delivery_reported'>): Promise<void> {
    // 1. Other subjects are not comms' (OTP reports belong to access, recipient OTP to custody).
    if (payload.subjectType !== 'ntf_notification') return;
    this.alerts.deliveryReport(payload.status);
    const [row] = await this.db.query(lockNotification, payload.subjectId);
    if (row?.provider_message_id !== payload.providerMessageId) {
      this.logger.log({
        msg: 'delivery report for an older attempt or an unknown row ignored',
        notificationId: payload.subjectId,
        status: payload.status,
      });
      return;
    }
    // 2–3. Forward only: DELIVERED from SENT (or a late one after FAILED); FAILED only from SENT.
    if (payload.status === 'DELIVERED') {
      if (row.status !== 'SENT' && row.status !== 'FAILED') return;
      await this.db.execute(setStatus, row.id, 'DELIVERED', this.clock.now());
      return;
    }
    if (row.status !== 'SENT') {
      this.logger.log({
        msg: 'failed report ignored (row not SENT)',
        notificationId: row.id,
        rowStatus: row.status,
      });
      return;
    }
    const failure = payload.failureClass ?? 'PROVIDER';
    const decision = afterFailure(
      failure,
      row.attempts,
      await this.config.get('CFG-NOTIF-RETRIES'),
    );
    await this.db.execute(setStatus, row.id, decision.status, this.clock.now());
    this.logger.warn({
      msg: 'notification delivery failed',
      notificationId: row.id,
      templateCode: row.template_code,
      status: decision.status,
      reason: failure,
      attempts: row.attempts,
    });
    if (decision.alert) {
      this.alerts.dead({
        notificationId: row.id,
        templateCode: row.template_code,
        attempts: row.attempts,
        errorClass: failure,
      });
    }
  }
}

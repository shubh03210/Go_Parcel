// Comms metrics and alerts (comms spec §5.6, §10; OP-13, OP-14). Interim alert path: an error log line naming the
// alert and a Sentry event grouped by key (platform spec §9.3, TD-21); CDK alarms on the metrics at P10-00a.
// Extras carry ids, codes and counts only — never a phone, a name or a link.
import { NOTIF_FAILURE_RATE_ALERT, type NotificationChannel } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../platform/clock/index.js';
import { reportAlert } from '../../../platform/logging/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { eventsOfTemplate } from '../notifications/catalogue.js';
import { countsAsFailedAttempt } from './rules.js';

export const COMMS_ALERTS = {
  /** One per new DEAD row (§5.6), grouped by template code in Sentry. */
  dead: 'comms.notification-dead',
  /** OP-14: the WhatsApp attempt failure rate crossed its threshold. */
  failureRate: 'comms.notification-failure-rate',
} as const;

/** The failure-rate alert fires at most this often per process (as the messaging alerts, platform spec §14.11). */
export const FAILURE_RATE_ALERT_REPEAT_MS = 15 * 60_000;

export interface DeadNotification {
  readonly notificationId: string;
  readonly templateCode: string;
  readonly attempts: number;
  /** The last error class: the messaging failure or comms' own reason. */
  readonly errorClass: string;
}

@Injectable()
export class CommsAlerts {
  private readonly logger = new Logger('CommsAlert');
  /** This process's recent attempt outcomes (time, failed) for OP-14. */
  private readonly window: { at: number; failed: boolean }[] = [];
  private lastRateAlert: number | null = null;

  constructor(
    private readonly clock: Clock,
    private readonly metrics: Metrics,
  ) {}

  created(templateCode: string, channel: NotificationChannel): void {
    this.metrics.emit('comms.notifications_created', 1, 'Count', { templateCode, channel });
  }

  deliveryReport(status: string): void {
    this.metrics.emit('comms.delivery_reports', 1, 'Count', { status });
  }

  /** `comms.whatsapp_attempts` per attempt (NFR-OBS-01, T-NTF-28) and the failure-rate check (OP-14). */
  attempt(templateCode: string, outcome: string): void {
    this.metrics.emit('comms.whatsapp_attempts', 1, 'Count', { templateCode, outcome });
    if (outcome === 'NO_CONTACT' || outcome === 'SUPPRESSED_ALPHA') return;
    const now = this.clock.now().getTime();
    this.window.push({ at: now, failed: countsAsFailedAttempt(outcome) });
    const from = now - NOTIF_FAILURE_RATE_ALERT.windowMinutes * 60_000;
    while ((this.window[0]?.at ?? now) < from) this.window.shift();
    const total = this.window.length;
    const failed = this.window.filter((a) => a.failed).length;
    if (total < NOTIF_FAILURE_RATE_ALERT.minAttempts) return;
    if (failed / total <= NOTIF_FAILURE_RATE_ALERT.failingShare) return;
    if (this.lastRateAlert !== null && now - this.lastRateAlert < FAILURE_RATE_ALERT_REPEAT_MS)
      return;
    this.lastRateAlert = now;
    const extra = {
      attempts: total,
      failed,
      windowMinutes: NOTIF_FAILURE_RATE_ALERT.windowMinutes,
    };
    this.logger.error({
      msg: `alert ${COMMS_ALERTS.failureRate}: WhatsApp notification failure rate above threshold`,
      alert: COMMS_ALERTS.failureRate,
      ...extra,
    });
    reportAlert(
      COMMS_ALERTS.failureRate,
      'WhatsApp notification failure rate above threshold',
      extra,
    );
  }

  /** A new DEAD row that needs ops (§5.6): one error log line, one Sentry event, the metric. */
  dead(row: DeadNotification): void {
    const extra = {
      notificationId: row.notificationId,
      templateCode: row.templateCode,
      event: eventsOfTemplate(row.templateCode).join(','),
      attempts: row.attempts,
      errorClass: row.errorClass,
    };
    this.logger.error({
      msg: `alert ${COMMS_ALERTS.dead}: notification dead-lettered`,
      alert: COMMS_ALERTS.dead,
      ...extra,
    });
    reportAlert(
      `${COMMS_ALERTS.dead}:${row.templateCode}`,
      `notification ${row.templateCode} dead-lettered`,
      extra,
    );
    this.metrics.emit('comms.notifications_dead', 1, 'Count', { templateCode: row.templateCode });
  }
}

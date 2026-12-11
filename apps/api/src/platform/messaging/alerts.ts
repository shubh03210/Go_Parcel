// Messaging alerts (platform spec §14.11): interim Sentry alerts, each at most every 15 min per process, and an
// error log line naming the alert. Extras carry counts and ids only, never a number or a code.
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../clock/clock.js';
import { reportAlert } from '../logging/sentry.js';

export const MESSAGING_ALERT_REPEAT_MS = 15 * 60_000;

export const MESSAGING_ALERTS = {
  channelFailing: 'messaging.channel-failing',
  channelHealthy: 'messaging.channel-healthy',
  budgetTripped: 'messaging.otp-budget-tripped',
  configuration: 'messaging.configuration',
  webhookSignatures: 'messaging.webhook-signatures',
} as const;
export type MessagingAlertKey = (typeof MESSAGING_ALERTS)[keyof typeof MESSAGING_ALERTS];

@Injectable()
export class MessagingAlerts {
  private readonly logger = new Logger('MessagingAlert');
  private readonly last = new Map<string, number>();

  constructor(private readonly clock: Clock) {}

  /**
   * Raises the alert unless the same key fired less than 15 min ago (`force`: a new fact, e.g. an incident
   * was just opened, always fires); returns whether it fired.
   */
  raise(
    key: MessagingAlertKey,
    message: string,
    extra: Readonly<Record<string, unknown>> = {},
    force = false,
  ): boolean {
    const now = this.clock.now().getTime();
    const last = this.last.get(key);
    if (!force && last !== undefined && now - last < MESSAGING_ALERT_REPEAT_MS) return false;
    this.last.set(key, now);
    this.logger.error({ msg: `alert ${key}: ${message}`, alert: key, ...extra });
    reportAlert(key, message, extra);
    return true;
  }
}

// Notification rules and metrics (comms spec §5.2, §5.4, §5.5, §10, OP-3, OP-4, OP-14; tests T-NTF-17/T-NTF-19 and
// T-NTF-20 (channel rule), T-NTF-28, and the catalogue ↔ handler wiring). Unit tests: no database.
import 'reflect-metadata';
import {
  MESSAGE_FAILURES,
  NOTIF_FAILURE_RATE_ALERT,
  NOTIFICATION_TEMPLATES,
  type UserStatus,
} from '@goparcel/contracts';
import { describe, expect, it } from 'vitest';
import { COMMS_ALERTS, CommsAlerts } from '../../src/modules/comms/application/comms-alerts.js';
import { NotificationConsumer } from '../../src/modules/comms/application/notification-consumer.js';
import {
  afterFailure,
  plannedChannels,
  retryBackoffMs,
} from '../../src/modules/comms/application/rules.js';
import { RecordDeliveryReport } from '../../src/modules/comms/application/delivery-report.js';
import { DeliveryNotifications } from '../../src/modules/comms/application/delivery-notifications.js';
import { WhatsAppSender } from '../../src/modules/comms/application/whatsapp-sender.js';
import { CATALOGUE } from '../../src/modules/comms/notifications/catalogue.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Metrics } from '../../src/platform/metrics/index.js';
import { eventSubscriptions } from '../../src/platform/outbox/index.js';

const prefs = (
  over: Partial<{ status: UserStatus; whatsappOptIn: boolean; marketingOptIn: boolean }>,
) => ({
  status: 'ACTIVE' as UserStatus,
  whatsappOptIn: true,
  marketingOptIn: false,
  ...over,
});

describe('channel rule (§5.2, USER-002)', () => {
  it('transactional + opted in → in-app and WhatsApp; never SMS', () => {
    expect(plannedChannels('TRANSACTIONAL', prefs({}))).toEqual(['IN_APP', 'WHATSAPP']);
  });

  it('T-NTF-17 / T-NTF-19: WhatsApp opt-out → in-app only, which cannot be switched off', () => {
    for (const status of ['ACTIVE', 'RESTRICTED', 'SUSPENDED', 'PENDING_DELETION'] as const) {
      expect(plannedChannels('TRANSACTIONAL', prefs({ status, whatsappOptIn: false }))).toEqual([
        'IN_APP',
      ]);
    }
  });

  it('T-NTF-20: marketing needs the marketing opt-in, and WhatsApp also the WhatsApp opt-in', () => {
    expect(plannedChannels('MARKETING', prefs({ marketingOptIn: false }))).toEqual([]);
    expect(plannedChannels('MARKETING', prefs({ marketingOptIn: true }))).toEqual([
      'IN_APP',
      'WHATSAPP',
    ]);
    expect(
      plannedChannels('MARKETING', prefs({ marketingOptIn: true, whatsappOptIn: false })),
    ).toEqual(['IN_APP']);
  });

  it('a DELETED account gets nothing', () => {
    expect(plannedChannels('TRANSACTIONAL', prefs({ status: 'DELETED' }))).toEqual([]);
  });
});

describe('retries (§5.5, OP-3, OP-4)', () => {
  it('backoff 1, 2, 4 minutes after failures 1, 2, 3', () => {
    expect([1, 2, 3].map(retryBackoffMs)).toEqual([60_000, 120_000, 240_000]);
  });

  it('retryable failures: FAILED until 1 + CFG-NOTIF-RETRIES attempts, then DEAD with the alert', () => {
    for (const failure of [
      'PROVIDER',
      'CIRCUIT_OPEN',
      'CONFIGURATION',
      'TEMPLATE_UNAVAILABLE',
    ] as const) {
      expect(afterFailure(failure, 1, 3)).toEqual({ status: 'FAILED', alert: false });
      expect(afterFailure(failure, 3, 3)).toEqual({ status: 'FAILED', alert: false });
      expect(afterFailure(failure, 4, 3)).toEqual({ status: 'DEAD', alert: true });
      expect(afterFailure(failure, 1, 0)).toEqual({ status: 'DEAD', alert: true });
    }
  });

  it('RECIPIENT → DEAD at once with the alert (OP-3); alpha block and no number → DEAD without (OP-4)', () => {
    expect(afterFailure('RECIPIENT', 1, 3)).toEqual({ status: 'DEAD', alert: true });
    expect(afterFailure('SUPPRESSED_ALPHA', 1, 3)).toEqual({ status: 'DEAD', alert: false });
    expect(afterFailure('NO_CONTACT', 1, 3)).toEqual({ status: 'DEAD', alert: false });
  });
});

describe('metrics and alerts (§10, OP-14)', () => {
  const setup = () => {
    const lines: Record<string, unknown>[] = [];
    const clock = new TestClock('2026-12-12T06:00:00.000Z');
    const metrics = new Metrics(clock, (line) =>
      lines.push(JSON.parse(line) as Record<string, unknown>),
    );
    return { lines, clock, alerts: new CommsAlerts(clock, metrics) };
  };

  it('T-NTF-28: comms.whatsapp_attempts once per attempt, with the outcome', () => {
    const { lines, alerts } = setup();
    for (const outcome of ['SENT', ...MESSAGE_FAILURES, 'TEMPLATE_UNAVAILABLE']) {
      alerts.attempt('KYC_VERIFIED', outcome);
    }
    const attempts = lines.filter((l) => 'comms.whatsapp_attempts' in l);
    expect(attempts).toHaveLength(MESSAGE_FAILURES.length + 2);
    expect(attempts.map((l) => l['outcome'])).toEqual([
      'SENT',
      ...MESSAGE_FAILURES,
      'TEMPLATE_UNAVAILABLE',
    ]);
    expect(attempts.every((l) => l['templateCode'] === 'KYC_VERIFIED')).toBe(true);
  });

  it('OP-14: alerts once when more than 20 % of at least 20 attempts in 15 minutes fail', () => {
    const { lines, clock, alerts } = setup();
    const logs: unknown[] = [];
    const logger = (alerts as unknown as { logger: { error: (o: unknown) => void } }).logger;
    logger.error = (o: unknown) => logs.push(o);
    // 19 attempts with many failures: below the minimum count.
    for (let i = 0; i < 19; i++) alerts.attempt('KYC_VERIFIED', i % 2 === 0 ? 'PROVIDER' : 'SENT');
    expect(logs).toHaveLength(0);
    alerts.attempt('KYC_VERIFIED', 'PROVIDER');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ alert: COMMS_ALERTS.failureRate, attempts: 20, failed: 11 });
    // Repeats are held back for 15 minutes; old attempts leave the window.
    alerts.attempt('KYC_VERIFIED', 'PROVIDER');
    expect(logs).toHaveLength(1);
    clock.advance((NOTIF_FAILURE_RATE_ALERT.windowMinutes + 1) * 60_000);
    for (let i = 0; i < 20; i++) alerts.attempt('KYC_VERIFIED', i < 4 ? 'PROVIDER' : 'SENT');
    expect(logs).toHaveLength(1); // exactly 20 % is not above the threshold
    expect(lines.some((l) => 'comms.whatsapp_attempts' in l)).toBe(true);
  });

  it('alpha blocks and missing numbers do not count towards the failure rate', () => {
    const { alerts } = setup();
    const logs: unknown[] = [];
    (alerts as unknown as { logger: { error: (o: unknown) => void } }).logger.error = (
      o: unknown,
    ) => logs.push(o);
    for (let i = 0; i < 40; i++) alerts.attempt('KYC_VERIFIED', 'SUPPRESSED_ALPHA');
    for (let i = 0; i < 40; i++) alerts.attempt('KYC_VERIFIED', 'NO_CONTACT');
    expect(logs).toHaveLength(0);
  });
});

describe('catalogue (§3.4, §7.1)', () => {
  // Loading the handler classes registers their subscriptions.
  expect([NotificationConsumer, WhatsAppSender, RecordDeliveryReport]).toHaveLength(3);
  const comms = eventSubscriptions().filter((s) => s.module === 'comms');

  it('every catalogue entry has exactly its own handler, on its event', () => {
    for (const entry of Object.values(CATALOGUE)) {
      const subs = comms.filter((s) => s.handler === entry.handler);
      expect(subs, entry.handler).toHaveLength(1);
      expect(subs[0]?.event).toBe(entry.event);
      expect(subs[0]?.target).toBe(NotificationConsumer);
      expect(Object.keys(NOTIFICATION_TEMPLATES)).toContain(entry.template);
    }
  });

  it('comms handlers are exactly the names of comms spec §12, the P3-10a ticket-review handlers (backoffice spec §11.1) the P4-06 / P4-07 marketplace handlers (marketplace spec §16), the P5-04 payment handlers (money spec §18) and the P6-04 report handlers and the P6-05 delivery handlers (custody spec §17)', () => {
    expect(DeliveryNotifications.name).toBe('DeliveryNotifications'); // registers its handlers
    expect(comms.map((s) => s.handler).sort()).toEqual(
      [
        'comms.notify-kyc-verified',
        'comms.notify-kyc-rejected',
        'comms.notify-user-restricted',
        'comms.notify-user-suspended',
        'comms.notify-kyc-reverify',
        'comms.notify-user-reinstated',
        'comms.notify-trip-verified',
        'comms.notify-ticket-rejected',
        'comms.notify-match-alert-to-sender',
        'comms.notify-match-alert-to-traveler',
        'comms.notify-booking-requested',
        'comms.notify-booking-offered',
        'comms.notify-booking-accepted',
        'comms.notify-booking-rejected',
        'comms.notify-booking-expired',
        'comms.notify-booking-confirmed',
        'comms.notify-booking-cancelled',
        'comms.notify-shipment-expired',
        'comms.notify-booking-ops-attention',
        'comms.notify-booking-payment-expired',
        'comms.notify-refund-automatic',
        'comms.notify-refund-succeeded',
        'comms.notify-refund-delayed',
        'comms.notify-dues-added',
        'comms.notify-dues-paid',
        'comms.notify-credit-lapsed',
        'comms.notify-payout-account-changed',
        'comms.notify-payment-due',
        // P6-04 (custody spec §17): pending-sync reports held / superseded.
        'comms.notify-report-held',
        'comms.notify-report-superseded',
        // P6-05 (custody spec §17): delivery messages to the parties and the recipient.
        'comms.notify-seat-revealed',
        'comms.notify-traveler-approaching',
        'comms.notify-cash-confirmed',
        'comms.notify-picked-up',
        'comms.notify-delivered',
        'comms.notify-delivery-overdue',
        'comms.send-whatsapp',
        'comms.record-delivery-report',
      ].sort(),
    );
  });

  it('T-NTF-02 / T-NTF-18: the catalogue sends no OTP and names no SMS', () => {
    for (const entry of Object.values(CATALOGUE)) {
      expect(entry.event).not.toMatch(/otp/i);
      expect(entry.template).not.toMatch(/OTP|SMS/);
    }
  });
});

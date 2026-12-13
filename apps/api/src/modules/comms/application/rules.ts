// Pure rules of the notification core (comms spec §5.2, §5.4 step 6, §5.5, §5.7): channels per preference, retry
// backoff, and what a failed attempt becomes. No I/O, so they are unit-tested directly.
import {
  type MessageFailure,
  NOTIF_RETRY_BASE_MINUTES,
  type NotificationChannel,
  type NotificationStatus,
  type TemplateCategory,
  type UserStatus,
} from '@goparcel/contracts';

export interface ChannelPreferences {
  readonly status: UserStatus;
  readonly whatsappOptIn: boolean;
  readonly marketingOptIn: boolean;
}

/**
 * §5.2 (USER-002): transactional → always in-app, WhatsApp only with the opt-in (opt-out = on-screen only);
 * marketing → nothing without the marketing opt-in; a DELETED account gets nothing. Never SMS (PD-59).
 */
export function plannedChannels(
  category: TemplateCategory,
  prefs: ChannelPreferences,
): NotificationChannel[] {
  if (prefs.status === 'DELETED') return [];
  if (category === 'MARKETING' && !prefs.marketingOptIn) return [];
  return prefs.whatsappOptIn ? ['IN_APP', 'WHATSAPP'] : ['IN_APP'];
}

/** §5.5: retry n (n = attempts made so far, ≥ 1) is due `base × 2^(n−1)` minutes after the failure. */
export function retryBackoffMs(attempts: number): number {
  return NOTIF_RETRY_BASE_MINUTES * 2 ** Math.max(attempts - 1, 0) * 60_000;
}

/** Why an attempt did not end SENT: the messaging failure or comms' own reason (§3.3, §5.4 step 3). */
export type AttemptFailure = MessageFailure | 'TEMPLATE_UNAVAILABLE' | 'NO_CONTACT';

export interface FailureDecision {
  readonly status: Extract<NotificationStatus, 'FAILED' | 'DEAD'>;
  /** A new DEAD row that ops must see (§5.6); never for NO_CONTACT or the alpha block (OP-4). */
  readonly alert: boolean;
}

/**
 * §5.4 step 6, §5.7 step 2: RECIPIENT is permanent → DEAD at once with the alert (OP-3); SUPPRESSED_ALPHA → DEAD
 * without alert (OP-4); NO_CONTACT → DEAD without alert; anything else is retried until `attempts` reaches
 * `1 + retries` (CFG-NOTIF-RETRIES), then DEAD with the alert.
 */
export function afterFailure(
  failure: AttemptFailure,
  attempts: number,
  retries: number,
): FailureDecision {
  if (failure === 'SUPPRESSED_ALPHA' || failure === 'NO_CONTACT') {
    return { status: 'DEAD', alert: false };
  }
  if (failure === 'RECIPIENT') return { status: 'DEAD', alert: true };
  return attempts >= 1 + retries
    ? { status: 'DEAD', alert: true }
    : { status: 'FAILED', alert: false };
}

/** Outcomes that count as failed WhatsApp attempts for the failure-rate alert (OP-14). */
export function countsAsFailedAttempt(outcome: string): boolean {
  return outcome !== 'SENT' && outcome !== 'SUPPRESSED_ALPHA' && outcome !== 'NO_CONTACT';
}

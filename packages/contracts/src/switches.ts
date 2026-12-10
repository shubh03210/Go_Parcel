// Emergency switches (architecture §7.7, PD-40; platform spec §6.4) and messaging-incident causes (§6.5).
// Switches are not configuration: each is ON (normal) or PAUSED. For SWITCH-OTP-FORCE-SMS, PAUSED means
// "engaged": WhatsApp OTP is paused and every OTP goes by SMS.
// SWITCH_STATES (ON, PAUSED) is defined with the switch event in events.ts.

export const SWITCH_KEYS = [
  'SWITCH-NEW-BOOKINGS',
  'SWITCH-MODE-TRAIN',
  'SWITCH-MODE-BUS',
  'SWITCH-MODE-CAR',
  'SWITCH-PAY-ONLINE',
  'SWITCH-PAY-CASH-PICKUP',
  'SWITCH-PAY-COD',
  'SWITCH-CITY-PAIR',
  'SWITCH-PAYOUTS',
  'SWITCH-TRAVELER-ONBOARDING',
  'SWITCH-OTP-FORCE-SMS',
] as const;
export type SwitchKey = (typeof SWITCH_KEYS)[number];

/** The only scoped switch: its scope is a city-pair id, and a missing row counts as ON. */
export const SCOPED_SWITCH = 'SWITCH-CITY-PAIR' satisfies SwitchKey;
export type GlobalSwitchKey = Exclude<SwitchKey, typeof SCOPED_SWITCH>;

/** A switch to check: a global key, or the city-pair switch with its scope. */
export type SwitchRef =
  GlobalSwitchKey | { readonly key: typeof SCOPED_SWITCH; readonly scopeId: string };

export function isSwitchKey(value: string): value is SwitchKey {
  return (SWITCH_KEYS as readonly string[]).includes(value);
}

export const MESSAGING_INCIDENT_CAUSES = ['BOTH_CHANNELS_FAILING'] as const;
export type MessagingIncidentCause = (typeof MESSAGING_INCIDENT_CAUSES)[number];

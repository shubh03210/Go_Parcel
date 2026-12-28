// The comms catalogue (comms spec §3.4 step 4, §7): which event creates which notification, for whom, with which
// params. Each entry has exactly one `@OnEvent` handler in `NotificationConsumer` (checked by a test). Later phases
// add their rows here with their templates.
import type {
  EventName,
  EventPayload,
  NotificationParams,
  NotificationTemplateCode,
} from '@goparcel/contracts';

/** A recipient of a notification. P2: accounts only (`RECIPIENT` from P6, `STAFF` when a template needs it). */
export interface UserRecipient {
  readonly type: 'USER';
  readonly userId: string;
}

export interface CatalogueEntry<E extends EventName, C extends NotificationTemplateCode> {
  readonly event: E;
  /** `comms.notify-<event>` (platform spec §5.3); also the queue name. */
  readonly handler: string;
  readonly template: C;
  readonly recipients: (payload: EventPayload<E>) => readonly UserRecipient[];
  readonly params: (payload: EventPayload<E>) => NotificationParams<C>;
}

const entry = <E extends EventName, C extends NotificationTemplateCode>(e: CatalogueEntry<E, C>) =>
  e;
const theUser = (payload: { userId: string }): readonly UserRecipient[] => [
  { type: 'USER', userId: payload.userId },
];

/** §7.1: the access events of P2 and the ticket-review events of P3-10a (TRANSACTIONAL; recipient = the user). */
export const CATALOGUE = {
  'comms.notify-kyc-verified': entry({
    event: 'access.kyc.verified',
    handler: 'comms.notify-kyc-verified',
    template: 'KYC_VERIFIED',
    recipients: theUser,
    params: () => ({}),
  }),
  'comms.notify-kyc-rejected': entry({
    event: 'access.kyc.rejected',
    handler: 'comms.notify-kyc-rejected',
    template: 'KYC_REJECTED',
    recipients: theUser,
    params: () => ({}),
  }),
  'comms.notify-user-restricted': entry({
    event: 'access.user.restricted',
    handler: 'comms.notify-user-restricted',
    template: 'ACCOUNT_RESTRICTED',
    recipients: theUser,
    params: (payload) => ({ reason: payload.reason }),
  }),
  'comms.notify-user-suspended': entry({
    event: 'access.user.suspended',
    handler: 'comms.notify-user-suspended',
    template: 'ACCOUNT_SUSPENDED',
    recipients: theUser,
    params: () => ({}),
  }),
  'comms.notify-kyc-reverify': entry({
    event: 'access.kyc.reverify_required',
    handler: 'comms.notify-kyc-reverify',
    template: 'KYC_REVERIFY_REQUIRED',
    recipients: theUser,
    params: () => ({}),
  }),
  'comms.notify-user-reinstated': entry({
    event: 'access.user.reinstated',
    handler: 'comms.notify-user-reinstated',
    template: 'ACCOUNT_REINSTATED',
    recipients: theUser,
    params: () => ({}),
  }),
  // P3-10a (network spec §13.1, §13.3, OP-15; TRIP-002): the traveler of the trip.
  'comms.notify-trip-verified': entry({
    event: 'network.trip.verified',
    handler: 'comms.notify-trip-verified',
    template: 'TRIP_VERIFIED',
    recipients: (payload) => [{ type: 'USER', userId: payload.travelerId }],
    params: (payload) => ({ tripId: payload.tripId }),
  }),
  'comms.notify-ticket-rejected': entry({
    event: 'network.trip.ticket_rejected',
    handler: 'comms.notify-ticket-rejected',
    template: 'TICKET_REJECTED',
    recipients: (payload) => [{ type: 'USER', userId: payload.travelerId }],
    params: (payload) => ({
      tripId: payload.tripId,
      reason: payload.reason,
      reuploadAllowed: payload.reuploadAllowed,
    }),
  }),
} as const;

export type CatalogueHandler = keyof typeof CATALOGUE;

/** The events that create notifications of a template (for the dead-letter alert, §5.6). */
export function eventsOfTemplate(code: string): string[] {
  return Object.values(CATALOGUE)
    .filter((e) => e.template === code)
    .map((e) => e.event);
}

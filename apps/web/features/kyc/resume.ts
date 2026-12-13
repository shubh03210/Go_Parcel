// `resume` of the KYC gate (App Flow §3.3 `/kyc?returnTo=<page>&resume=<action>`; access spec §8.2
// KYC_RESUME_ACTIONS): the action and the entity it applies to, sent with the KYC session so the owning module
// resumes it on VERIFIED (§8.4). Read on the server from the query; anything invalid is dropped.
import type { components } from '@goparcel/api-client';

export type KycResume = NonNullable<components['schemas']['KycSessionRequest']['resume']>;

const ACTIONS: readonly KycResume['action'][] = [
  'PUBLISH_PARCEL',
  'PUBLISH_TRIP',
  'REQUEST',
  'SEND_OFFER',
  'ACCEPT',
  'ACCEPT_OFFER',
];

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resumeOf(
  action: string | undefined,
  entityId: string | undefined,
): KycResume | undefined {
  const known = ACTIONS.find((a) => a === action);
  if (known === undefined || entityId === undefined || !UUID.test(entityId)) return undefined;
  return { action: known, entityId };
}

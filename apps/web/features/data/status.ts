// Status badge tones (Design Brief §10.1) for trips (network spec §3.1) and parcels (shipments spec §3). The words
// come from the copy file (`network.tripStatus`, `network.parcelStatus`), never the raw state name.
import type { BadgeTone } from '@goparcel/ui';
import type { Schemas } from '../auth/client';

export type TripStatus = Schemas['Trip']['status'];
export type ParcelStatus = Schemas['Shipment']['status'];

export const TRIP_TONE: Readonly<Record<TripStatus, BadgeTone>> = {
  DRAFT: 'neutral',
  PENDING_VERIFICATION: 'attention',
  PUBLISHED: 'active',
  WITHDRAWN: 'attention',
  IN_PROGRESS: 'active',
  COMPLETED: 'success',
  CANCELLED: 'problem',
  EXPIRED: 'neutral',
};

export const PARCEL_TONE: Readonly<Record<ParcelStatus, BadgeTone>> = {
  DRAFT: 'neutral',
  OPEN: 'active',
  LOCKED: 'active',
  IN_DELIVERY: 'active',
  CLOSED: 'success',
  EXPIRED: 'neutral',
  CANCELLED: 'problem',
};

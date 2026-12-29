// /trips/:id/open-parcels* (P4-09): the trip copy plus the marketplace copy (`market`) and the parcel size and
// payment words, only on these screens (TRD §4.2, TD-13).
import type { ReactNode } from 'react';
import { ScopedMessages, USER_GROUPS } from '../../../../../features/shell/scoped-messages';

const GROUPS = [
  ...USER_GROUPS,
  'network',
  'trips',
  'market',
  'parcels.size',
  'parcels.payment',
] as const;

export default function Layout({ children }: { children: ReactNode }) {
  return <ScopedMessages groups={GROUPS}>{children}</ScopedMessages>;
}

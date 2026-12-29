// /bookings* (P4-09): the marketplace copy (`market`), the mode and status words (`network`) and the parcel size and
// payment words (TRD §4.2, TD-13).
import type { ReactNode } from 'react';
import { ScopedMessages, USER_GROUPS } from '../../../features/shell/scoped-messages';

const GROUPS = [...USER_GROUPS, 'network', 'market', 'parcels.size', 'parcels.payment'] as const;

export default function Layout({ children }: { children: ReactNode }) {
  return <ScopedMessages groups={GROUPS}>{children}</ScopedMessages>;
}

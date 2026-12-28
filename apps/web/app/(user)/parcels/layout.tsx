// /parcels* screens (P3-09): the shared trip and parcel copy (`network`) and this section's copy on top of the user
// app's message groups (TRD §4.2: each page gets only the groups it uses, TD-13).
import type { ReactNode } from 'react';
import { ScopedMessages, USER_GROUPS } from '../../../features/shell/scoped-messages';

const GROUPS = [...USER_GROUPS, 'network', 'parcels'] as const;

export default function Layout({ children }: { children: ReactNode }) {
  return <ScopedMessages groups={GROUPS}>{children}</ScopedMessages>;
}

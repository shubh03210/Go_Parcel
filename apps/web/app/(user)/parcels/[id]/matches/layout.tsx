// /parcels/:id/matches* (P4-09): the parcel copy plus the marketplace copy (`market`), only on these screens (TRD
// §4.2, TD-13: each page gets only the groups it uses).
import type { ReactNode } from 'react';
import { ScopedMessages, USER_GROUPS } from '../../../../../features/shell/scoped-messages';

const GROUPS = [...USER_GROUPS, 'network', 'parcels', 'market'] as const;

export default function Layout({ children }: { children: ReactNode }) {
  return <ScopedMessages groups={GROUPS}>{children}</ScopedMessages>;
}

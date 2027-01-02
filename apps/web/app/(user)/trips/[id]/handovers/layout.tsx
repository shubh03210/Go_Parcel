// /trips/:id/handovers (P6-09; App Flow §6.6): the user app's groups and the handover copy only (TRD §4.2, TD-13).
// The proxy gives these pages their own CSP (camera for this origin, the object store for photos).
import type { ReactNode } from 'react';
import { ScopedMessages, USER_GROUPS } from '../../../../../features/shell/scoped-messages';

const GROUPS = [...USER_GROUPS, 'handover'] as const;

export default function Layout({ children }: { children: ReactNode }) {
  return <ScopedMessages groups={GROUPS}>{children}</ScopedMessages>;
}

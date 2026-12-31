// /bookings/:id/pay* (P5-10; money spec §14): the user app's groups and the money copy only (TRD §4.2, TD-13).
import type { ReactNode } from 'react';
import { ScopedMessages, USER_GROUPS } from '../../../../../features/shell/scoped-messages';

const GROUPS = [...USER_GROUPS, 'money'] as const;

export default function Layout({ children }: { children: ReactNode }) {
  return <ScopedMessages groups={GROUPS}>{children}</ScopedMessages>;
}

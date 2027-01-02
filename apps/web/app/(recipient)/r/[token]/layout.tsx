// /r/:token — the recipient page (App Flow §7; custody spec §10.7; TD-12; P6-09). Outside the signed-in app: no user
// session, no shell, no error-reporting SDK and no third-party script, font or image. The proxy sends its strict CSP,
// `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex`; the root layout's metadata is generic (no Open Graph),
// so a link preview shows nothing about the delivery. Only the copy this page needs reaches the browser.
import type { ReactNode } from 'react';
import { ScopedMessages } from '../../../../features/shell/scoped-messages';

const GROUPS = [
  'apiErrors',
  'recipient',
  'handover.common',
  'handover.codes',
  'handover.errors',
] as const;

export default function Layout({ children }: { children: ReactNode }) {
  return <ScopedMessages groups={GROUPS}>{children}</ScopedMessages>;
}

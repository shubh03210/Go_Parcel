import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'GoParcel',
};

// Root layout. The real shell (tokens, header, bottom nav, banners incl. SIMULATION, next-intl) is P1-20.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

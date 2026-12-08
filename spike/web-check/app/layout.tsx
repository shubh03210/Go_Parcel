import { SerwistProvider } from '@serwist/turbopack/react';
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (<html lang="en"><body><SerwistProvider swUrl="/serwist/sw.js">{children}</SerwistProvider></body></html>);
}

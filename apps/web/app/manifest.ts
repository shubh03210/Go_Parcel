// PWA manifest (architecture §13.1, Design Brief §3.1): mark-only icons, theme colour #00605B.
import type { MetadataRoute } from 'next';
import { colors } from '@goparcel/ui';
import en from '../messages/en.json';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: en.brand.name,
    short_name: en.brand.name,
    description: en.brand.promise,
    start_url: '/home',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: colors.bg,
    theme_color: colors.primary,
    lang: 'en-IN',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: '/icons/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      { src: '/brand/goparcel-mark.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  };
}

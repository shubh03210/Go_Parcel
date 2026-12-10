// Serves the service worker built from app/sw.ts (TRD §4.4, spike-confirmed with Next 16).
import { createSerwistRoute } from '@serwist/turbopack';

export const { dynamic, dynamicParams, revalidate, generateStaticParams, GET } = createSerwistRoute(
  {
    swSrc: 'app/sw.ts',
    // Explicit: Serwist would otherwise pick esbuild-wasm on some platforms (spike report).
    useNativeEsbuild: true,
  },
);

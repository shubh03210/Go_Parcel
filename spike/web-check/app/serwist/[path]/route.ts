import { createSerwistRoute } from '@serwist/turbopack';
export const { dynamic, dynamicParams, revalidate, generateStaticParams, GET } = createSerwistRoute({
  swSrc: 'app/sw.ts',
  useNativeEsbuild: true, // explicit: Serwist defaults to esbuild-wasm off Windows
});

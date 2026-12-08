import { defineConfig } from 'vitest/config';

// Oxc (Vite's built-in transformer) compiles TypeScript with legacy decorators and
// decorator metadata, as Nest needs. SWC's native binary is blocked by Windows
// Smart App Control on the product owner's machine, so it is not used.
export default defineConfig({
  oxc: {
    decorator: { legacy: true, emitDecoratorMetadata: true },
  },
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    fileParallelism: false,
  },
});

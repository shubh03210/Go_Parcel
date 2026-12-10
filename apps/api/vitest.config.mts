import { defineConfig } from 'vitest/config';

// Nest needs legacy decorators with design-time metadata. Vitest's built-in oxc transform emits both,
// so no SWC plugin is needed (spike report §5; SWC is also blocked by Smart App Control on Windows).
export default defineConfig({
  oxc: { decorator: { legacy: true, emitDecoratorMetadata: true } },
  test: {
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    testTimeout: 30_000,
    // Several test files start a Postgres container at once; under that load a setup hook can take minutes.
    hookTimeout: 240_000,
  },
});

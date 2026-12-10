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
    // Each test file starts its own Postgres container. More than two at once exhausted WSL's memory on a
    // 6 GB laptop and froze it (P1-13, P1-14), so files run two at a time.
    maxWorkers: 2,
  },
});

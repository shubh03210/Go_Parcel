import { defineConfig } from 'vitest/config';

// The boundary tests change the working directory, which worker threads do not allow. The CLI tests start
// dependency-cruiser in a child process; under a full `pnpm check` (Testcontainers running in parallel) that
// can take longer than vitest's 5 s default, so they get the same 30 s as apps/api.
export default defineConfig({
  test: { pool: 'forks', include: ['test/**/*.test.js'], testTimeout: 30_000 },
});

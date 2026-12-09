import { defineConfig } from 'vitest/config';

// The boundary tests change the working directory, which worker threads do not allow.
export default defineConfig({ test: { pool: 'forks', include: ['test/**/*.test.js'] } });

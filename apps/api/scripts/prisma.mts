// Runs the Prisma CLI with the current environment (the package scripts load the root .env first).
// Usage: pnpm --filter @goparcel/api prisma <command> …
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const result = spawnSync(
  process.execPath,
  [require.resolve('prisma/build/index.js'), ...process.argv.slice(2)],
  { stdio: 'inherit' },
);
process.exitCode = result.status ?? 1;

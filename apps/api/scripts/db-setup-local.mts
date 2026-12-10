// Prepares the local Docker database (docker-compose.yml) for development: roles, extensions, migrations.
// Run by `pnpm db:setup` (and `pnpm dev`). Safe to re-run. Local-only credentials; they are not secrets and
// match .env.example.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { applyConfig } from './config-apply.mts';
import { bootstrapDatabase } from './db-bootstrap.mts';
import { installPgBoss } from './pgboss-install.mts';

const require = createRequire(import.meta.url);

const HOST = '127.0.0.1:54322';
export const LOCAL_PASSWORDS = {
  owner: 'owner-local-only',
  api: 'api-local-only',
  worker: 'worker-local-only',
};
const ADMIN_URL = `postgresql://postgres:local-dev-only@${HOST}/postgres`;
const OWNER_URL = `postgresql://owner:${LOCAL_PASSWORDS.owner}@${HOST}/postgres`;

async function main(): Promise<void> {
  await bootstrapDatabase(ADMIN_URL, LOCAL_PASSWORDS);
  execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
    env: { ...process.env, DIRECT_URL: OWNER_URL },
    stdio: 'inherit',
  });
  await installPgBoss(OWNER_URL);
  const { changed } = await applyConfig(OWNER_URL);
  process.stdout.write(
    `[db-setup] local database ready (roles, extensions, migrations, pg-boss; ${String(changed.length)} config value(s) applied)\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(
    `[db-setup] failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});

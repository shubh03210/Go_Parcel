// A throwaway database prepared exactly as an environment is: roles and extensions (scripts/db-bootstrap.mts),
// then `prisma migrate deploy` as `owner` (platform spec §2.1).
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { bootstrapDatabase } from '../../scripts/db-bootstrap.mts';
import { installPgBoss } from '../../scripts/pgboss-install.mts';
import { startPostgres, type TestPostgres } from './postgres';

export type DbRole = 'admin' | 'owner' | 'api' | 'worker';

const PASSWORDS = { owner: 'owner-test-only', api: 'api-test-only', worker: 'worker-test-only' };
const USERS: Record<Exclude<DbRole, 'admin'>, string> = {
  owner: 'owner',
  api: 'api_rw',
  worker: 'worker_rw',
};

const API_DIR = resolve(__dirname, '../..');
const PRISMA_CLI = require.resolve('prisma/build/index.js');

export interface MigratedDatabase {
  postgres: TestPostgres;
  urls: Record<DbRole, string>;
  /** Opens a connected client for a role; close it with `end()`. */
  connect(role: DbRole): Promise<pg.Client>;
  /** Runs the Prisma CLI in apps/api with the owner's URL; returns stdout. */
  prisma(args: string[]): string;
  /** Re-runs the role bootstrap (it must be idempotent). */
  bootstrap(): Promise<void>;
  stop(): Promise<void>;
}

export async function startMigratedDatabase(): Promise<MigratedDatabase> {
  const postgres = await startPostgres();
  const base = new URL(postgres.url);
  const urlFor = (user: string, password: string): string => {
    const u = new URL(base);
    u.username = user;
    u.password = password;
    return u.toString();
  };
  const urls: Record<DbRole, string> = {
    admin: postgres.url,
    owner: urlFor(USERS.owner, PASSWORDS.owner),
    api: urlFor(USERS.api, PASSWORDS.api),
    worker: urlFor(USERS.worker, PASSWORDS.worker),
  };

  const prisma = (args: string[]): string =>
    execFileSync(process.execPath, [PRISMA_CLI, ...args], {
      cwd: API_DIR,
      env: { ...process.env, DIRECT_URL: urls.owner, DATABASE_URL: urls.owner },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  await bootstrapDatabase(urls.admin, PASSWORDS);
  prisma(['migrate', 'deploy']);
  await installPgBoss(urls.owner);

  return {
    postgres,
    urls,
    prisma,
    bootstrap: () => bootstrapDatabase(urls.admin, PASSWORDS),
    async connect(role) {
      const client = new pg.Client({ connectionString: urls[role] });
      await client.connect();
      return client;
    },
    async stop() {
      await postgres.container.stop();
    },
  };
}

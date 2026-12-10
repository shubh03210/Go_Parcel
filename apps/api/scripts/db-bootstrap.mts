// Creates the database roles and extensions (prisma/bootstrap/roles.sql; platform spec §2.1).
//
// Usage (an operator, once per environment; values from the secret store, never committed):
//   DB_ADMIN_URL=… DB_OWNER_PASSWORD=… DB_API_PASSWORD=… DB_WORKER_PASSWORD=… node scripts/db-bootstrap.mts
// Local development uses scripts/db-setup-local.mts instead, which calls this with local-only values.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

export interface RolePasswords {
  owner: string;
  api: string;
  worker: string;
}

const ROLES_SQL = resolve(import.meta.dirname, '../prisma/bootstrap/roles.sql');

export async function bootstrapDatabase(adminUrl: string, passwords: RolePasswords): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    // Session settings, read by roles.sql with current_setting(); never interpolated into SQL text here.
    await client.query(
      `SELECT set_config('goparcel.owner_password', $1, false),
              set_config('goparcel.api_password', $2, false),
              set_config('goparcel.worker_password', $3, false)`,
      [passwords.owner, passwords.api, passwords.worker],
    );
    await client.query(readFileSync(ROLES_SQL, 'utf8'));
  } finally {
    await client.end();
  }
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const passwords: RolePasswords = {
    owner: required('DB_OWNER_PASSWORD'),
    api: required('DB_API_PASSWORD'),
    worker: required('DB_WORKER_PASSWORD'),
  };
  for (const role of ['owner', 'api', 'worker'] as const) {
    if (passwords[role].length < 24) {
      throw new Error(`the ${role} password must have at least 24 characters`);
    }
  }
  bootstrapDatabase(required('DB_ADMIN_URL'), passwords).then(
    () => {
      process.stdout.write(
        '[db-bootstrap] roles owner, api_rw, worker_rw and extensions are in place\n',
      );
    },
    (error: unknown) => {
      process.stderr.write(
        `[db-bootstrap] failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );
}

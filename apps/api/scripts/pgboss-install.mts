// Installs or upgrades the pg-boss schema as the `owner` role, then grants the worker role what it needs
// at runtime (TRD §3.3: the worker starts with migration disabled; spike report §3). Idempotent: run by
// `pnpm db:setup` locally, by the test database helper, and by CD after `prisma migrate deploy`.
// Usage (CD): DIRECT_URL=<owner url> node scripts/pgboss-install.mts
import pg from 'pg';
import { PgBoss } from 'pg-boss';

export const PGBOSS_SCHEMA = 'pgboss';

export async function installPgBoss(ownerUrl: string): Promise<void> {
  const boss = new PgBoss({
    connectionString: ownerUrl,
    schema: PGBOSS_SCHEMA,
    max: 2,
    supervise: false,
    schedule: false,
  });
  boss.on('error', () => {});
  await boss.start();
  await boss.stop({ graceful: false });

  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query(`
      GRANT USAGE ON SCHEMA ${PGBOSS_SCHEMA} TO worker_rw;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${PGBOSS_SCHEMA} TO worker_rw;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${PGBOSS_SCHEMA} TO worker_rw;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${PGBOSS_SCHEMA} TO worker_rw;
    `);
  } finally {
    await client.end();
  }
}

if (process.argv[1] === import.meta.filename) {
  const url = process.env.DIRECT_URL;
  if (url === undefined || url === '') {
    process.stderr.write('[pgboss-install] DIRECT_URL (owner) is required\n');
    process.exitCode = 1;
  } else {
    installPgBoss(url)
      .then(() => process.stdout.write('[pgboss-install] pg-boss schema ready\n'))
      .catch((error: unknown) => {
        process.stderr.write(
          `[pgboss-install] failed: ${error instanceof Error ? error.message : String(error)}\n`,
        );
        process.exitCode = 1;
      });
  }
}

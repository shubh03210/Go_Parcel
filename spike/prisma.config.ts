import { defineConfig } from 'prisma/config';

// Spike: the database URL comes from the environment (Prisma 7 no longer reads .env by itself).
// Default = the local-only Docker database (password from sql/roles.sql, not a secret), so `prisma generate`
// works without any environment set.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.SPIKE_OWNER_URL ?? 'postgresql://spike_owner:owner-local-only@localhost:54329/postgres' },
});

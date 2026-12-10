import { defineConfig } from 'prisma/config';

// Prisma CLI configuration (P1-05). Migrations run with the `owner` role only (architecture §10.6): its URL is
// DIRECT_URL, falling back to DATABASE_URL when empty (packages/contracts env schema). Prisma 7 does not read
// .env by itself; the package scripts pass the root .env with --env-file-if-exists.
// The last fallback lets `prisma validate` run with no environment at all; nothing connects to it.
const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value === '' ? undefined : value;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url:
      nonEmpty(process.env['DIRECT_URL']) ??
      nonEmpty(process.env['DATABASE_URL']) ??
      'postgresql://unset@127.0.0.1:1/unset',
  },
});

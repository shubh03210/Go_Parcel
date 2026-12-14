# Database changes

Rules: architecture §11.5, Database Schema §1 and §12, and `docs/approved/modules/<module>.md`. Tables appear
here only once their module specification is approved.

| File                      | What                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------- |
| `schema.prisma`           | Tables, columns, keys and plain indexes. Mark append-only models with `/// append-only`     |
| `migrations/<ts>_<name>/` | Committed SQL, applied in order by `prisma migrate deploy` with the `owner` role            |
| `raw-objects.yaml`        | Every object Prisma cannot model (CHECKs, partial indexes, triggers, functions, partitions) |
| `bootstrap/roles.sql`     | Roles, schemas and extensions; run once per environment by an administrator                 |
| `seeds/network/*.csv`     | Reviewed network master data; `pnpm --filter @goparcel/api seed:network <name>` generates   |
|                           | the seed migration from them (never edit a generated migration; generate a new one)         |

## Adding a migration

1. Change `schema.prisma`, then generate the SQL for the modelled part against your local database:
   ```bash
   pnpm db:setup
   pnpm --filter @goparcel/api prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script
   ```
2. Create `migrations/<UTC yyyymmddhhmmss>_<name>/migration.sql` with that SQL, then add by hand:
   - every CHECK, partial index, trigger, function or partition, each also added to `raw-objects.yaml`;
   - the grants for each new table (platform spec §2.2): mutable → `SELECT, INSERT, UPDATE` to `api_rw` and
     `worker_rw`; append-only → `SELECT, INSERT` plus the trigger `app.plt_reject_change()`. Never `DELETE`
     except for tables purged by `platform.cleanup`.
3. `pnpm db:setup` applies it locally. `pnpm --filter @goparcel/api test` runs `test/db/database.test.ts`,
   which fails on Prisma drift, an unregistered or missing raw object, or a grant that breaks the rule.

Migrations must stay backward-compatible with the previous release (expand → migrate → contract). Never edit a
migration that has been merged; add a new one.

## Environments

- **Local:** `pnpm db:setup` (also run by `pnpm dev`) bootstraps the Docker database and applies migrations.
- **Tests:** `test/support/database.ts` does the same on a Testcontainers database.
- **Supabase (dev, staging, production):** once per project an operator runs
  `DB_ADMIN_URL=… DB_OWNER_PASSWORD=… DB_API_PASSWORD=… DB_WORKER_PASSWORD=… pnpm --filter @goparcel/api db:bootstrap`
  with values from the secret store (`postgres` as administrator; passwords of 24+ characters). CD then runs
  `prisma migrate deploy` with `DIRECT_URL` = the `owner` connection (P1-18, P1-19).

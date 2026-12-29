---
name: new-migration
description: Use when adding or changing GoParcel database tables, columns, CHECKs, indexes, views, triggers, grants or seed rows (Prisma migration in apps/api/prisma). Recipe used by P2-01, P3-01, P4-01.
---

# New database migration (apps/api)

Read `apps/api/prisma/README.md` first; it is the authoritative recipe. This adds what agents otherwise rediscover.

## Source of truth

- Columns, types and rules: Database Schema (`docs/approved/architecture/GOPARCEL_DATABASE_SCHEMA.md`) plus the module spec's "Database" section and its accepted open points. Copy exactly; any difference is listed in the PR body with a reason.
- Find the sections fast: `pnpm docs:task <task id>`.

## Steps

1. `schema.prisma`: model, `@@map`, FKs, plain indexes (every FK column gets an index). Append-only models carry `/// append-only`.
2. `pnpm db:setup`, then `pnpm --filter @goparcel/api prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`.
3. `migrations/<UTC yyyymmddhhmmss>_<name>/migration.sql` = that SQL plus, by hand:
   - every CHECK, partial index, unique-nulls-not-distinct, exclusion, trigger, function, view;
   - grants: mutable → `SELECT, INSERT, UPDATE` to `api_rw` and `worker_rw`; append-only → `SELECT, INSERT` + trigger `app.plt_reject_change()`; views → `SELECT`. Never `DELETE` unless the spec says so.
4. Add each hand-written object to `raw-objects.yaml` under a `# <migration name>` comment (`kind`, `name`, `migration`). `test/db/database.test.ts` (T-DB-05) fails on any unlisted object.
5. Value lists (statuses, causes, types) live in `packages/contracts/src/<module>.ts`; the CHECK lists must equal them (a test asserts it).
6. Config keys: `packages/contracts/src/config.ts` + `apps/api/prisma/config/config.yaml`; values not final are `alphaDraft: true` (Stage P refuses them). Update the seed-key count in the config tests.
7. Never edit a generated or merged migration; add a new one.

## Tests (`apps/api/test/db/<module>-tables.test.ts`)

- Use `startMigratedDatabase` (`test/support/database.ts`) and `insertRow`, `rows`, `sqlState`, `CHECK` (`test/support/rows.ts`).
- One test per rule: each CHECK rejects a bad row, uniqueness, FKs, append-only triggers, view rows and columns, grants, value lists equal contracts.
- Name tests with the spec ids (`T-DB-XXX-nn`). Move the ids off the "not yet" list in `test/traceability.test.ts`.
- If a table is append-only, add it to the append-only list in `test/db/database.test.ts`.

## Checks

`pnpm db:setup` applies cleanly and Prisma drift is empty; then the API tests (`pnpm --filter @goparcel/api test`). Testcontainers "port not bound" is a known flake: re-run that file once.

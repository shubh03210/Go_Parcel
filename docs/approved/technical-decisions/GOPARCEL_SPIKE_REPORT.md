# GoParcel — Foundation Spike Report (P0)

| | |
|---|---|
| Version | **1.0 — APPROVED** by the product owner on 9 December 2026 (together with Architecture v1.4, TRD v1.3 and Implementation Plan v1.3) |
| Status | P0-02..P0-08 and P0-09a done. P0-09 moved to a gate before P3 (vendor sandbox pending, OQ-19). P0-01: `main` protection pending (§9) |
| Date | 9 Dec 2026 (spike run 8–9 Dec 2026) |
| Covers | Plan v1.2 P0-03..P0-09a; Architecture v1.3 §14.1; TRD v1.2 [VERIFY] items |
| Code | `spike/` on branch `spike/P0-foundation` (throwaway; not product code). `pnpm exec vitest run` → 32/32 pass locally (27 + 5 Storage tests against the dev project) |

## 1. Summary

| Exit criterion (arch §14.1) | Result |
|---|---|
| 1. Supabase connectivity (interim, from Render) | **Pass** — dev project in **Mumbai (ap-south-1)**; session pooler (IPv4) with verified TLS from the developer machine (§4a) and from Render Singapore (§4b); connection budget measured (15 per role on Nano). The ECS check repeats in P10-00a |
| 2. pg-boss | **Pass** — with one rule: keyed queues must use policy `stately` (§3) |
| 3. Prisma decision rule (a)–(e) | **Pass — keep Prisma** (PD-38). No move to Kysely |
| 4. Storage | **Pass (interim part)** — signed uploads, no overwrite, private reads, replica copy, files not in DB backups (§4c). S3 + Object Lock in P10-00a |
| 5. KMS | Interim: local adapter designed and tested (§6). KMS latency stays in P10-00a |
| 6. Routing and train data | **Moved to a gate before P3** — needs a vendor sandbox (OQ-19); nothing in P1–P2 uses it |
| TRD [VERIFY] items (P0-09a) | Node 26, CJS + Prisma 7, nestjs-zod, TS 7, Serwist, image tag: **all pass** (with notes) |

## 2. Versions pinned by the spike

| Package | Version | Note |
|---|---|---|
| Node.js | 26.13.1 | No fallback to Node 24 needed |
| pnpm | 12.26.0 | Installed globally (no Corepack in Node 26) |
| NestJS (`common`, `core`, `platform-express`, `testing`) | 12.6.3 | |
| Prisma (`prisma`, `@prisma/client`, `@prisma/adapter-pg`) | **7.10.1** | npm `latest` currently points at **8.0.0-rc** — pin 7.x explicitly; Renovate must not follow `latest` blindly |
| pg | 8.23.1 | |
| pg-boss | 12.41.0 | ESM-only package |
| Zod | 4.6.7 | |
| nestjs-zod | 5.6.0 | Peer range says Nest ^10/^11 — warning only, works on Nest 12 (§5) |
| TypeScript | 7.0.2 | Decorator metadata emitted correctly |
| Vitest | 5.1.2 | Decorators via its built-in oxc transform (no SWC) |
| Next.js | 16.5.1 | |
| Serwist (`serwist`, `@serwist/turbopack`) | 9.6.0 | |
| Local DB image | `supabase/postgres:17.12.0.006` (PG 17.12, PostGIS 3.3.7) | **Confirmed** — the Supabase dev project runs PG 17.12 with PostGIS 3.3.7 available |

## 3. pg-boss (P0-05) — pass

Proven (`test/pgboss.test.ts`):

- The owner role installs the `pgboss` schema; the worker role (`worker_rw`) starts with `migrate: false, supervise: false, schedule: false`, then creates a queue and sends, fetches and completes a job.
- The worker role cannot create objects in the `pgboss` schema.
- Lease sweeper (§7.6) on `plt_sweep_lease` with `INSERT … ON CONFLICT … DO UPDATE … WHERE claimed_until < now() RETURNING`: two workers never claim the same row and together claim all rows. Different sweepers get their own leases. Expired leases can be reclaimed; live ones cannot.
- pg-boss 12 is ESM-only, but loads from the CommonJS build with a plain `require()` (Node 26 `require(esm)`, named export `PgBoss`).

**Finding — singleton keys.** In pg-boss 12 a `singletonKey` on its own deduplicates only on queues created with policy `short`, `stately` or `exclusive`. On the default `standard` queue it is ignored unless `singletonSeconds` is also set. Measured:

| Policy | Same key twice | Same key + `singletonSeconds` twice |
|---|---|---|
| `standard` (default), `singleton`, `key_strict_fifo` | both accepted | second rejected |
| `short`, `stately`, `exclusive` | second rejected | second rejected |

**Rule for the `jobs` wrapper (P1):** every queue that relies on a singleton key (e.g. `payout:<personId>`, arch §8.7) is created with policy `stately`. The wrapper sets the policy itself, so callers cannot forget. No document change is needed: the architecture only says "singleton keys", and the database guarantee (partial unique index) stays the real protection.

## 4. Prisma decision rule (P0-06, PD-38) — pass, keep Prisma

`test/prisma-rule.test.ts` and `test/drift.test.ts`, against the local `supabase/postgres` image with the runtime role `api_rw`:

| Check | Result |
|---|---|
| (a) Interactive transaction propagated through AsyncLocalStorage to typed raw-SQL functions (same backend PID and transaction ID; nested calls join) | Pass |
| (b) `SELECT … FOR UPDATE` and conditional `UPDATE … RETURNING` with typed results | Pass |
| (c) Savepoint for the §7.4 idempotency pattern (4xx rolls back to the savepoint; the idempotency record survives) | Pass |
| (d) 100 concurrent accepts on a 10-seat trip | Pass — exactly 10 accepted, no lost update; **p95 196–292 ms** across warm runs on Windows and WSL2 (540 ms on the first, cold run after a restart; target ≤ 1 s, NFR-PERF-01). Against Supabase from the developer machine: correct, p95 network-bound (§4a) |
| (e) Drift check with the raw-SQL registry | Pass — mechanism below |

**Finding — drift mechanism (resolves the arch §11.5 [VERIFY]).** `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` sees modelled objects (tables, columns, plain indexes, FKs). It does **not** see partial indexes or `CHECK` constraints at all: not when they exist, not when they are dropped, not when they are added by hand. There is therefore nothing to "filter out", and the drift check alone cannot detect a missing raw object. The CI step is two checks:

1. the Prisma diff on a freshly migrated database must be **empty**;
2. every entry of `prisma/raw-objects.yaml` (name, kind, table) must exist in `pg_catalog` (`pg_indexes`, `pg_constraint`, later `pg_trigger`, `pg_policy`, grants).

This is what arch §11.5 already describes ("CI migrates a fresh database and asserts each object exists"). The test proves that dropping both registered objects is invisible to Prisma and caught by check 2.

**Other Prisma 7 notes for P1:**

- Generator `prisma-client` with `moduleFormat = "cjs"`, `importFileExtension = "js"`, `generatedFileExtension = "ts"` gives a client that works in the CJS build. The driver adapter is `@prisma/adapter-pg`.
- `prisma migrate dev` needs a shadow database, which the least-privilege owner role cannot create (P3014). The workflow is: author `migration.sql` with `prisma migrate diff --from-empty|--from-migrations … --script`, then apply with `prisma migrate deploy`. In P1, local dev can give the owner `CREATEDB` (local only) or use a separate shadow URL.
- Runtime roles need `ALTER ROLE … SET search_path = app`, otherwise Prisma touches `public` and fails with "permission denied for schema public".

## 4a. Against the Supabase dev project (P0-04, first half)

- **Project:** recreated in **Mumbai (ap-south-1)** on 8 Dec 2026, matching AD-09. The first project was in Seoul and a second attempt was placed in Singapore by the region picker. Both were deleted, because a project cannot change region. Lesson for staging and production: pick the region explicitly and check the Primary Database card before continuing.
- **Connection:** session pooler `aws-0-ap-south-1.pooler.supabase.com:5432` (IPv4), TLS verified against the Supabase Root 2021 CA (`NODE_EXTRA_CA_CERTS` + `sslmode=verify-full`; Prisma CLI and `pg` both accept it). Custom roles log in through the pooler as `<role>.<project-ref>`. `max_connections` = 60 on Nano.
- **Roles:** `spike_owner`, `api_rw` and `worker_rw` were created by `postgres` with random passwords (`spike/remote-roles.cjs`; URLs only in the git-ignored `spike/.env.remote`). The owner created the schemas and default privileges itself; `postgres` did not need superuser.
- **Suite:** 26/27 pass from the developer machine. Prisma (a)–(c), drift (e) including the registry check, pg-boss with the owner-installed schema and `migrate: false`, lease sweeper, crypto bytea round trip.
- **(d) latency is network-bound.** The 100-way accept stays correct (exactly 10 accepted, no lost update), but p95 = **6.0 s** from the developer machine. Measured: round trip **≈ 50 ms** (home internet, India → Mumbai); one 5-statement accept transaction ≈ 258 ms with plain `pg`. All 100 requests queue on one row lock, so the round trips inside the lock add up. Prisma adds no round trips here; Kysely would behave the same. **The p95 part of (d) is decided from the production topology**: the API in ap-south-1 next to the database (≈ 1–2 ms round trip), in P10-00a. Locally it is 196–292 ms. The Render (Singapore) → Mumbai round trip will also be measured in the Render half of P0-04. It will make interim staging slow under contention, which is acceptable without real users.
- **Design note for P1:** keep the lock-holding part of hot transactions to as few statements as possible (lock → conditional update → insert → commit). Each statement inside the lock costs one round trip for every waiter.

## 4b. From Render, and the connection budget (P0-04, second half)

The spike API (`spike/src/http`) runs as a free Render web service in **Singapore**: `goparcel-spike-api`, branch `spike/P0-foundation`, root `spike`, build `npm run render:build`, start `npm start`, `NODE_VERSION=26.13.1`. Node 26 works on Render, and TLS to Supabase verifies against the bundled CA. `GET /db/probe` is protected by the `x-spike-token` header (401 without it).

| Render (Singapore) → Supabase (Mumbai), 3 runs | Result |
|---|---|
| Round trip `SELECT 1` | 63 / 82 / 63 ms |
| One 5-statement accept transaction | 317–410 ms |
| 100 concurrent accepts on a 10-seat trip | exactly **10** accepted every run; p95 1.8–2.3 s (network-bound, as in §4a) |

**Supabase limits measured on the Nano dev project:**

| Limit | Value | Consequence |
|---|---|---|
| Postgres `max_connections` | 60 (about 5 used by Supabase's own services at idle) | Ceiling for all roles together, including migrations and the dashboard |
| Session pooler `pool_size` | **15 per database role** (`EMAXCONNSESSION` on the 16th; `api_rw` and `worker_rw` each got their own 15) | Each runtime role's total across all its instances must stay ≤ 15 |
| Direct connection `db.<ref>.supabase.co` | **IPv6 only** (no A record) | Not reachable from Render; the session pooler is the interim path. Direct over IPv4 needs Supabase's IPv4 add-on — decide in P10-00a for ECS |

**Connection budget** (arch §14.1 item 1: `api × (pool + 1 LISTEN) + workers × (Prisma + pg-boss pools) + migrations ≤ limit`):

| Topology | api_rw (≤ 15) | worker_rw (≤ 15) | Owner (migrations) | Total (≤ ~55) |
|---|---|---|---|---|
| Interim: 1 api on Render, 1 worker (local or paid Render) | 1 × (8 + 1) = **9** | 1 × (5 Prisma + 5 pg-boss) = **10** | 1 | 20 ✅ |
| Pilot steady state: api ×2, worker ×2 | 2 × (6 + 1) = 14 | 2 × (4 + 3) = 14 | 1 | 29 ✅ (tight per role) |
| Pilot **during a rolling deploy** (old + new tasks overlap: api ×4, worker ×4) | 4 × (6 + 1) = **28 ❌** | 4 × 7 = **28 ❌** | 1 | 57 ❌ |

**Rules for P1 and P10-00a:**

1. Pool sizes come from config (`DB_POOL_MAX`, `PGBOSS_POOL_MAX`), never hard-coded. Interim defaults: api 8, worker Prisma 5, pg-boss 5.
2. **The budget must hold during deploys, not only at steady state.** For the pilot on ECS: deploy with `maximumPercent` = 100 / `minimumHealthyPercent` = 50 (replace one task at a time, no overlap), **or** move off the Nano session pooler (bigger compute raises `pool_size` and `max_connections`, or the direct connection via the IPv4 add-on). Decided and proven in **P10-00a**, before Stage A.
3. Startup check (P1): the api and worker log their pool sizes. The worker refuses to start if `DB_POOL_MAX + PGBOSS_POOL_MAX` exceeds the configured per-role budget.

## 4c. Storage (P0-07) — pass, interim part

`spike/test/storage.test.ts`, against the Mumbai dev project with a dedicated secret key (`spike-storage`, deleted after the test). Buckets are created private, JPEG-only, 1 MB limit, and removed after each run.

| Check | Result |
|---|---|
| Server issues a signed upload URL; the client uploads with a plain `PUT` and **no API key** | Pass (200) |
| Replaying the same upload URL | Refused: **409 "already exists"** |
| New signed upload URL for a path that already has a file | **Not issued** ("already exists") — evidence cannot be overwritten without the server deliberately allowing it (`upsert`) |
| Wrong type to a JPEG-only bucket | Refused: **415 invalid_mime_type** |
| Public URL of a private object | Refused |
| Signed download URL (60 s) | Exact bytes (SHA-256 match) |
| Replica copy to a second private bucket (`copy` with `destinationBucket`) | Byte-identical (SHA-256 match) |
| Are files in database backups? | **No.** `storage.objects` has no `bytea` column; the row for a 150 KB file is 549 bytes (metadata only). The file bytes live in Supabase's object store |

**Consequences:**

- Database backups and PITR do **not** protect photos and evidence. The replica is their only backup, as arch §9.4 already assumes. In the interim, the replica bucket sits in the same Supabase project, so it does not survive deleting the project. That is acceptable only because there is no real data until P10-00a, when the replica moves to S3 with Object Lock.
- Use the bucket-level `allowedMimeTypes` and `fileSizeLimit` as a second line behind the API's own checks (`CFG-PHOTO-MAX-KB`).
- Never pass `upsert: true` for evidence paths. Storage then guarantees write-once per path.

## 5. TRD [VERIFY] items (P0-09a)

| Item | Result |
|---|---|
| Node 26 compatibility (TD-01) | Pass — every spike dependency runs on Node 26.13.1 |
| CommonJS build with the Prisma major (TRD §3.1) | Pass — `tsc` (TS 7.0.2) builds CJS; the compiled Nest app runs under plain Node and serves 201/400. ESM-only packages (pg-boss) load through plain `require()` (Node 26), so **no dynamic import is needed** |
| TS 7 decorators | Pass — `experimentalDecorators` + `emitDecoratorMetadata` emit `design:paramtypes`; constructor injection without `@Inject()` works |
| `nestjs-zod` with Zod 4 (TD-04) | Pass on Nest 12 (peer warning only). `ZodValidationPipe` as `APP_PIPE` and `createZodDto`: valid body → 201 with unknown keys stripped; invalid → 400 with issues |
| Serwist with Next 16 (TD-11) | Pass — `@serwist/turbopack` (route-handler approach, `withSerwist` in `next.config.ts`) builds `sw.js` natively with Turbopack in WSL2. Set `useNativeEsbuild: true` explicitly: Serwist defaults to `esbuild-wasm` everywhere except Windows, which then fails on Linux (CI, Render) |
| `supabase/postgres` tag (TD-16) | Pass — `17.12.0.006` matches the dev project (PG 17.12, PostGIS 3.3.7) |

**Notes for P1:**

- **API error envelope.** nestjs-zod's default 400 body includes Zod internals (e.g. the full UUID regex). The API's exception filter must map `ZodValidationException` to our own error envelope and never pass the raw issues through.
- **Vitest and decorators.** Vitest 5 compiles decorators with its built-in oxc transform (`oxc.decorator.legacy` + `emitDecoratorMetadata`), so `unplugin-swc` is not needed.
- **`@serwist/turbopack`** brings in `@swc/core` and `esbuild` as dependencies. Both need `allowBuilds` entries in `pnpm-workspace.yaml`.

## 6. Kernel `crypto` local adapter (P0-08) — design

`spike/src/crypto.ts`, `test/crypto.test.ts` (8 tests pass). It fits the schema as is (`<name>_enc bytea`, `<name>_hmac bytea`), with **no key table and no schema change**.

**Envelope v1** (self-contained, in each `_enc` value):

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | Format version `0x01` |
| 1 | 1 | KEK provider: `0x01` local (env key), `0x02` AWS KMS |
| 2 | 2 | KEK version (uint16) |
| 4 | 2 | Wrapped-DEK length L |
| 6 | L | Wrapped DEK (local: AES-256-GCM under the KEK, 60 bytes; KMS: `CiphertextBlob`) |
| 6+L | 12 | IV |
| … | n | AES-256-GCM ciphertext |
| end−16 | 16 | GCM tag |

- **AAD** = format byte + context `"<table>.<column>:<rowId>"`. A value copied to another row or column fails to decrypt (tested).
- **Data key** is random, reused by a process for at most 1 hour (arch §10.2), and stored wrapped inside every envelope. 50 encryptions cost one wrap call (tested).
- **Interim keys:** `CRYPTO_LOCAL_KEKS="1:<base64 32 bytes>,2:…"` per environment. The newest version wraps; older versions still unwrap.
- **Rotation and the KMS migration (P10-00a)** use the same operation, `rewrap`. It unwraps the DEK with the old KEK, wraps it with the new one (local v2, or KMS), and replaces only the header. **The data is never decrypted** and the IV, body and tag are unchanged (tested). `platform.kms-reencrypt` runs it in batches through each module's re-encryption command (arch §10.2). During the migration the API runs with `[kmsWrapper, localWrapper]`: KMS for writes, local for reads until the rewrap finishes.
- **Blind indexes:** HMAC-SHA256 with keys separate from the KEKs (one shared phone key, schema §2). Constant-time comparison.

**Still for P10-00a:** the KMS adapter (`GenerateDataKey`/`Decrypt`), latency from ECS, and cache behaviour under load.

## 7. Database roles in the local image (P0-03)

- In the `supabase/postgres` image, `postgres` is **not** a superuser; `supabase_admin` is. Local role setup (`spike/sql/roles.sql`) runs as `supabase_admin`, and `psql` inside the container must connect over TCP (`127.0.0.1`) because the socket uses peer authentication.
- Roles as in arch §10.6: `spike_owner` (DDL; owns schemas `app` and `pgboss`), `api_rw` and `worker_rw` (runtime DML only), each with `search_path = app`.

## 8. Developer machine finding — Windows Smart App Control

The product owner's Windows 11 machine has **Smart App Control** on. It blocks unsigned native Node add-ons (`.node` files):

| Tool | Effect | Workaround |
|---|---|---|
| `@swc/core` (SWC) | Blocked | Not needed: Vitest uses oxc; `tsc` builds the API |
| Next.js SWC / **Turbopack** | Blocked → `next build` fails | Next's WASM SWC + `next build --webpack` works, but only through an unstable env var (`NEXT_TEST_WASM_DIR`), because Next's automatic WASM download fails on Windows when `pnpm` is the package manager. **Not acceptable for daily work** |
| Prisma engines, esbuild, Postgres in Docker | Work | — |

Linux (CI, Render, Docker, WSL2) is not affected.

**Decision (product owner, 8 Dec 2026): develop inside WSL2.** Smart App Control stays on. Set up the same day:

| Item | Setting |
|---|---|
| Distribution | Ubuntu 26.04 LTS (WSL2, systemd on); Linux user `kkshu`, default user |
| Repo | `~/Go_Parcel` on the Linux filesystem (not `/mnt/c`), `origin` = GitHub; pushes use the Windows Git Credential Manager |
| Node / pnpm | Node 26.13.1 from the official tarball (checksum verified), pnpm 12.26.0 global |
| Windows PATH | Not appended (`appendWindowsPath=false`), so Windows Node/pnpm never shadow the Linux ones; only the VS Code launcher is added |
| Editor | VS Code with the WSL extension (`code .` from the repo) |
| Docker | Docker Desktop with WSL integration for the distribution |

Verified in WSL: the Next 16 build runs natively with Turbopack (no WASM, no `--webpack`), and the API builds with `tsc`. Windows-only workarounds (`@next/swc-wasm-nodejs`) were removed. → TRD §9 in the next draft.

## 9. Pending items

| Item | Blocked on | Next step |
|---|---|---|
| P0 clean-up | End of P0 | Delete the Render service `goparcel-spike-api`; remove the spike roles and schemas from the dev project (`node remote-roles.cjs teardown`) |
| P0-09 Routing and train data | Vendor sandbox (OQ-19) | Gate before P3 (Plan v1.3): one vendor returns segment distances + a schedule with cumulative km |
| P0-01 | Product owner, GitHub settings | Actions and merge settings done (9 Dec 2026); the `protect-main` ruleset is still to be created |

## 10. Document changes this spike proposes

Nothing in the approved documents is contradicted. The edits below were made in **Architecture v1.4, TRD v1.3 and Implementation Plan v1.3**, approved together with this report on 9 Dec 2026:

| Document | Change |
|---|---|
| Architecture §11.5 | Replace "[VERIFY mechanism in spike]" with the two-step check of §4 (empty Prisma diff + registry existence check); record the PD-38 outcome "keep Prisma" in §20 |
| TRD §3.1 | Module format: ESM-only packages load through `require()` on Node 26 (dynamic import not needed) |
| TRD §2/§6 | Pin the majors found here (Prisma 7 — not the 8.0 RC, Nest 12, TS 7, Next 16, Serwist 9, pg-boss 12) |
| TRD §9 | WSL2 development environment (§8, decided 8 Dec 2026) |
| Architecture §14.1 item 1 / §14.2 | Connection budget per role (session pooler `pool_size` 15 per role on Nano) and the rule that the budget holds during rolling deploys (§4b); pool sizes from config |
| Implementation Plan | P0 exit met; P0-09 moved to a gate before P3; prerequisites updated (Mumbai dev project, Docker, Render, Storage keys) |
| Architecture §4, §7, §14.2, §14.2a | pg-boss [VERIFY] tags resolved; the dev database is in Mumbai |

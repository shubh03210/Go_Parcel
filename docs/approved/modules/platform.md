# GoParcel — Module Specification: `platform` (kernel)

| | |
|---|---|
| Version | **1.4 — APPROVED** by the product owner on 11 December 2026: PD-59 WhatsApp-only messaging (architecture AD-38). v1.3 archived unchanged at `docs/archive/modules/platform_v1.3.md` |
| Status | Approved for building P1-05 … P1-17. OP-1 … OP-4 and OP-7 are applied to the approved documents in the pull requests of the tasks that need them (§12) |
| Date | 10 Dec 2026 |
| Covers | Implementation Plan v1.3 tasks **P1-05 … P1-17** (the kernel part of P1) |
| Sources | Architecture v1.4 §6.4, §7.2, §7.4–§7.7, §9.1–§9.2, §10, §11.4–§11.5, §12, §14.4–§14.5, §15; Database Schema v1.1 §1, §8.6, §9.2, §10–§12; TRD v1.3 §3; Spike Report v1.0 §3–§7; PRD v2.4 ADMIN-007, ADMIN-008, BR-16, BR-19, BR-44, §6 NFRs |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents (architecture §19 step 1). Where the approved documents already say something, this spec cites them and does not repeat the rule.
- Anything that would **change** an approved document is not decided here. It is listed in **§12 Open points**, each with a recommendation, for the product owner to accept or reject at approval. Accepted open points are applied to the approved documents through the normal change process, in the same pull request as the code that needs them (architecture §19 steps 3–4).
- "Kernel" = `apps/api/src/platform/`. It is layer 0: it may not import any module (enforced by the `platform-calls-no-module` lint rule from P1-02).
- Names in `code` that are states, errors, events, config keys or switch keys are defined **only** in `packages/contracts` (architecture §19 step 4).

---

## 1. Scope

### 1.1 In scope (P1)

| Component (arch §6.4) | Plan task | Delivered in P1 |
|---|---|---|
| Database foundation (schema, roles, raw-SQL registry) | P1-05 | Full |
| `db` | P1-06 | Full |
| `clock`, `errors`, request ID | P1-07 | Full |
| `idempotency` | P1-08 | Full |
| `outbox`, `jobs` (pg-boss wrapper, worker only) | P1-09 | Full |
| `sweep` | P1-10 | Full (sweepers themselves arrive with their modules) |
| `config` | P1-11 | Full: registry of every PRD Appendix A key, storage, history, Stage P startup check |
| `switches` (+ `plt_messaging_incident`) | P1-12 | Full: storage, reads, pause/resume commands. The admin screens and endpoints are backoffice (§13.4) |
| `crypto` | P1-13 | Full with the local KEK adapter (spike §6). The AWS KMS adapter is P10-00a |
| `audit`, `approvals` (mechanism), `authz`, `rate-limit`, `stage` | P1-14 | Full mechanisms. `adm_pending_approval` arrives in P2-05 (backoffice); token verification arrives in P2 (access) |
| `files` | P1-15 | Full; `files.integrity-sweep` as a skeleton (M2) |
| Logging, Sentry, metrics, `/healthz`, `/readyz` | P1-16 | Full |
| Jobs `platform.orphan-check`, `platform.cleanup`, `platform.partitions` | P1-14, P1-17 | Full |

### 1.2 Out of scope here

| Item | Where it is built |
|---|---|
| `messaging` adapters (WhatsApp, masked calling; no SMS, PD-59) and the WhatsApp-channel alert that opens a messaging incident | P2-02 (its own section is added to this spec before P2-02, as v0.x of this document) |
| `platform.kms-reencrypt` batch logic | Registry only in P1-13; the job runs in P10-00a with the KMS migration (spike §6) |
| Admin endpoints for switches, messaging incidents, audit viewer | backoffice specification (ADMIN-007, ADMIN-008; architecture §13.4) |
| Token issuing and verification | access specification (P2) |
| CI pipeline and Render deployment | P1-18, P1-19 (operations; not module code) |

---

## 2. Database (P1-05)

### 2.1 Schemas, extensions, roles

| Object | Detail |
|---|---|
| Schema `app` | All application tables (schema §0). Owned by `owner` |
| Schema `pgboss` | pg-boss tables. Installed and migrated by CD with the `owner` role; the worker starts pg-boss with `migrate: false` (spike §3) |
| Extensions | `postgis`, `btree_gist`, `pgcrypto`, installed by the first migration (schema §12). Supabase installs them into schema `extensions`; the migration uses `CREATE EXTENSION IF NOT EXISTS … WITH SCHEMA extensions` |
| Role `owner` | DDL only: owns `app` and `pgboss`, runs migrations and the config seed (§6.3). Never used at runtime (arch §10.6). Its credential exists only in the CD migration step |
| Role `api_rw` | Runtime role of the API. `search_path = app`. No access to `pgboss` at all (the API never uses pg-boss, arch §7.6) |
| Role `worker_rw` | Runtime role of the worker. `search_path = app, pgboss`; DML on `pgboss` tables as pg-boss needs; never DDL |

**Role creation.** Roles are cluster-level and carry passwords, so they are **not** created by migrations. A bootstrap script `apps/api/prisma/bootstrap/roles.sql` creates them once per environment with an administrator (Supabase: `postgres`; local image: `supabase_admin`, spike §7), with passwords passed as psql variables from the secret store. Local development and Testcontainers run it automatically with generated passwords. Migrations then only `GRANT`.

### 2.2 Grant rule

Every migration that creates a table ends with its grants, following this rule (schema §12, arch §10.6):

| Table type | `api_rw` | `worker_rw` |
|---|---|---|
| Mutable (`std` or `—`) | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |
| Append-only (`append`) | SELECT, INSERT | SELECT, INSERT |
| Purged kernel tables (`plt_idempotency_record`, `plt_sweep_lease`, `plt_outbox`, `plt_processed_event`, `plt_rate_limit_bucket`) | as mutable | as mutable **+ DELETE** (only `platform.cleanup` deletes) — see **OP-2** |

Nobody gets `TRUNCATE`, `REFERENCES` or `TRIGGER`. `DELETE` is granted on no other table.

A CI test (**T-DB-03**) reads `information_schema.role_table_grants` for every table in `app` and fails if a grant breaks this rule, so later migrations cannot forget it.

### 2.3 Append-only enforcement

Every `append` table gets the shared trigger function `app.plt_reject_change()` (BEFORE UPDATE OR DELETE → `RAISE EXCEPTION 'append-only table %', TG_TABLE_NAME USING ERRCODE = 'P0001'`). Together with the grants, this blocks changes from every role except `owner` running DDL. The trigger and each attachment are registry entries (§2.4).

### 2.4 Raw-SQL registry and drift check

- `apps/api/prisma/raw-objects.yaml` lists every object Prisma does not model (arch §11.5). Entry shape:
  ```yaml
  - kind: partial_index        # partial_index | check | trigger | function | exclusion | gist_index | grant_rule | partition | extension
    name: plt_outbox_unrelayed_idx
    table: plt_outbox
    migration: 20261211000000_platform_kernel   # where it is created
  ```
- CI (P1-18) migrates a fresh database and runs both checks of arch §11.5. The registry check queries `pg_catalog` by `kind` and fails if an entry is missing **or** if a partial index, `CHECK` or trigger exists in `app` that the registry does not list (so hand-written objects cannot slip in unlisted).

### 2.5 Kernel tables

Columns and constraints are exactly schema §8.6. This section adds **types, defaults and indexes** only. "std" and "append" columns are as schema §1.2.

| Table | Columns with types (beyond std/append) | Indexes and constraints added here |
|---|---|---|
| `plt_outbox` | `id uuid PK` (UUIDv7 = event id), `event_name text NOT NULL`, `aggregate_type text NOT NULL`, `aggregate_id uuid NOT NULL`, `payload jsonb NOT NULL`, `created_at timestamptz NOT NULL`, `relayed_at timestamptz NULL`, `attempts integer NOT NULL DEFAULT 0` | `plt_outbox_unrelayed_idx (created_at) WHERE relayed_at IS NULL` (schema); `plt_outbox_relayed_idx (relayed_at) WHERE relayed_at IS NOT NULL` for the purge |
| `plt_processed_event` | `event_id uuid`, `handler text`, `processed_at timestamptz NOT NULL` | PK `(event_id, handler)` (schema); index `(processed_at)` for the purge |
| `plt_idempotency_record` | `actor_type text NOT NULL` CHECK in actor types (schema §1.2), `actor_id uuid NOT NULL`, `key uuid NOT NULL`, `request_hash bytea NOT NULL` (SHA-256, §4.2), `status text NOT NULL` CHECK `IN_PROGRESS, COMPLETED`, `response_status smallint NULL`, `response_body_enc bytea NULL`, `created_at timestamptz NOT NULL`, `expires_at timestamptz NOT NULL` | PK `(actor_type, actor_id, key)` (schema); index `(expires_at)` for the purge; `CHECK (status = 'IN_PROGRESS' OR response_status IS NOT NULL)` |
| `plt_rate_limit_bucket` | `bucket_key text PK`, `tokens real NOT NULL`, `refilled_at timestamptz NOT NULL` | index `(refilled_at)` for the purge |
| `plt_config_value` | `key text PK`, `value jsonb NOT NULL`, `version integer NOT NULL`, `updated_at timestamptz NOT NULL`, `updated_by text NOT NULL` | — |
| `plt_config_change` (append) | `key text NOT NULL`, `old_value jsonb NULL`, `new_value jsonb NOT NULL`, `changed_by text NOT NULL`, `approved_by text NOT NULL`, `reason text NOT NULL` | index `(key, created_at)`; `CHECK (changed_by <> approved_by)` (ADMIN-007 two approvers) |
| `plt_switch` | `id uuid PK`, `key text NOT NULL`, `scope_id uuid NULL`, `state text NOT NULL` CHECK `ON, PAUSED`, `reason text NULL`, `changed_by_staff_id uuid NULL`, `approval_id uuid NULL`, `changed_at timestamptz NOT NULL` | UNIQUE `(key, scope_id)` NULLS NOT DISTINCT (schema); `CHECK ((key = 'SWITCH-CITY-PAIR') = (scope_id IS NOT NULL))` |
| `plt_switch_change` (append) | `key text NOT NULL`, `scope_id uuid NULL`, `from_state text NOT NULL`, `to_state text NOT NULL`, `changed_by_staff_id uuid NOT NULL`, `approval_id uuid NULL`, `reason text NOT NULL` | index `(key, scope_id, created_at)`; `CHECK (to_state <> 'ON' OR approval_id IS NOT NULL)` (resume always needs the second approver, arch §7.7) |
| `plt_messaging_incident` (std) | `cause text NOT NULL` CHECK `BOTH_CHANNELS_FAILING`, `opened_at timestamptz NOT NULL`, `opened_by text NOT NULL` (`SYSTEM` or a staff id as text), `closed_at timestamptz NULL`, `closed_by uuid NULL` | partial UNIQUE `(cause) WHERE closed_at IS NULL` (schema) |
| `plt_sweep_lease` | `sweeper text`, `entity_id uuid`, `claimed_by text NOT NULL`, `claimed_until timestamptz NOT NULL` | PK `(sweeper, entity_id)` (schema); index `(claimed_until)` for the purge |
| `plt_audit_log` (append, partitioned) | `actor_type text NOT NULL`, `actor_id uuid NULL`, `action text NOT NULL`, `entity_type text NOT NULL`, `entity_id uuid NULL`, `reason_code text NULL`, `note text NULL`, `before jsonb NULL`, `after jsonb NULL`, `request_id text NULL` | PK `(id, created_at)`, `PARTITION BY RANGE (created_at)` (schema); index `(entity_type, entity_id, created_at)`, `(actor_type, actor_id, created_at)`, `(action, created_at)` — the ADMIN-008 filters; partitions `plt_audit_log_yYYYYmMM` + `plt_audit_log_default` |

Seeds in the same migration set: every `SWITCH-*` key except `SWITCH-CITY-PAIR` as one row with `state = ON` (P1-12). City-pair rows are created ON when the city pair is seeded (ADMIN-010 seed data).

---

## 3. `db`, `clock`, `errors`, request ID (P1-06, P1-07)

### 3.1 `db`

| API | Behaviour |
|---|---|
| `db.tx(fn, opts?)` | Runs `fn` in one interactive Prisma transaction at `READ COMMITTED` (arch §7.2). The transaction client lives in AsyncLocalStorage (TRD §3.2), so repositories call `db.client()` and never take a transaction argument. A nested `db.tx` **joins** the outer transaction; it never opens a second one |
| Retry | The outermost `db.tx` retries the whole `fn` on SQLSTATE `40P01` (deadlock) and `40001` (serialization) **up to 3 times** (arch §7.2), with a random 10–50 ms pause. Any other error is not retried. After the third failure the error surfaces as `500 INTERNAL_ERROR` and is reported to Sentry with the SQLSTATE |
| `db.lockSet(entries)` | Takes `[{ table, ids, mode }]`, sorts the entries by the **canonical rank** of arch §7.2 (rank table encoded once in `platform/db/lock-order.ts`) and the ids ascending inside each entry, then issues one `SELECT id FROM … WHERE id = ANY($1) ORDER BY id FOR UPDATE | FOR SHARE` per table. Returns the ids actually locked. Throws `LockOrderViolation` (a programming error, 500) if called after a lock of a **higher** rank was already taken in the same transaction (tracked in the ALS context) |
| `db.savepoint(name)` / `db.rollbackTo(name)` | Thin wrappers over `SAVEPOINT` / `ROLLBACK TO SAVEPOINT` on the current transaction (spike §4, rule (c)) |
| Typed raw SQL | `defineSql<Params, Row>(sqlText)` returns a function that runs on the current transaction client with positional parameters. Every raw-SQL function has an integration test (arch §11.5) |
| Timeouts | `statement_timeout = 5 s` and `lock_timeout = 3 s` set per transaction (`SET LOCAL`); a lock timeout (`55P03`) is not retried and returns `503 SERVICE_UNAVAILABLE` (**OP-1**) |

Pools: API `DB_POOL_MAX` (default 8); worker `DB_POOL_MAX` (5) + `PGBOSS_POOL_MAX` (5), checked against `DB_ROLE_CONNECTION_BUDGET` at startup (done in P1-04; spike §4b rules 1–3).

### 3.2 `clock`

- `Clock` is injected everywhere; `clock.now()` returns a `Date` in UTC. Production uses the system clock; tests use `TestClock` (`set`, `advance`).
- **Every SQL statement that compares or writes a time receives `now` as a parameter** (arch §15). `now()` in SQL is allowed only in column defaults (`created_at`). A lint rule (`no-restricted-syntax` on `now()` / `CURRENT_TIMESTAMP` inside `defineSql` template strings) enforces this.

### 3.3 Request ID

- Header `X-Request-Id`: accepted from the caller only if it is a UUID; otherwise a UUIDv7 is generated. Echoed on every response.
- Stored in the ALS context; written to every log line, Sentry event, `plt_audit_log.request_id`, and carried with each outbox event to its jobs (see **OP-3** for where it is stored).

### 3.4 `errors` — problem+json (arch §9.1, TRD §3.4)

Every error response has `Content-Type: application/problem+json` and this body:

```json
{
  "type": "urn:goparcel:problem:SERVICE_PAUSED",
  "title": "This service is paused",
  "status": 409,
  "code": "SERVICE_PAUSED",
  "requestId": "0193…",
  "errors": [{ "path": "seats", "code": "too_big" }]
}
```

- `code` is a stable name from `packages/contracts`; `title` is a fixed English sentence per code (the web app shows its own translated text, keyed by `code`); `errors` appears only for `VALIDATION_FAILED` and carries **path and Zod issue code only — never the input value or the regex** (spike §5 finding).
- Domain errors are thrown as `DomainError(code, extra?)`. `extra` may carry only safe, non-personal fields listed with the code in contracts (e.g. `restrictionReasons[]`).
- Unknown exceptions → `500 INTERNAL_ERROR`, reported to Sentry; no stack or message in the body.

**Kernel error codes** (HTTP status in brackets). Codes already named in the approved documents are marked ✓; the others are new names, see **OP-1**.

| Code | Status | Raised by |
|---|---|---|
| `VALIDATION_FAILED` | 400 | the validation pipe (nestjs-zod) |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | missing or non-UUID `Idempotency-Key` on a mutation |
| `UNAUTHENTICATED` | 401 | `authz` when no valid actor is resolved |
| `FORBIDDEN` ✓ | 403 | `authz` role or ownership check |
| `NOT_FOUND` | 404 | unknown route, or an entity the actor may not see (never reveals existence) |
| `IDEMPOTENCY_KEY_REUSED` ✓ | 409 | same key, different request (arch §7.4) |
| `SERVICE_PAUSED` ✓ | 409 | `switches` guard |
| `APPROVAL_REQUIRED` ✓ | 202 | `approvals` when a ✋ action was proposed and waits for the second approver |
| `RATE_LIMITED` ✓ | 429 | `rate-limit`; with `Retry-After` header |
| `INTERNAL_ERROR` | 500 | anything unexpected |
| `SERVICE_UNAVAILABLE` | 503 | database unreachable, lock timeout, `/readyz` failing |

---

## 4. `idempotency` (P1-08)

### 4.1 Which requests

- Every `POST`, `PUT`, `PATCH` and `DELETE` under `/api/v1` requires `Idempotency-Key` (arch §9.1).
- Exemptions are declared on the route with `@IdempotencyExempt(reason)` and are allowed only for: provider webhooks (deduplicated by `(provider, event_id)`, arch §7.4) and routes a module specification lists explicitly. The exemption list is printed by a test so review sees every new one.

### 4.2 Algorithm (exactly arch §7.4, with these details)

| Step | Detail |
|---|---|
| Actor | `(actor_type, actor_id)` from `authz`; RECIPIENT uses the delivery id; SYSTEM uses the all-zero UUID (schema §1.3a) |
| `request_hash` | SHA-256 over `METHOD \n route template \n canonical JSON of path params, query and body` (keys sorted, no whitespace). Headers are not hashed |
| Insert | First statement of the business transaction: `INSERT … status='IN_PROGRESS', expires_at = :now + 24 h`; then `SAVEPOINT idem` |
| 2xx | Update the record: `status = COMPLETED`, `response_status`, `response_body_enc` = `crypto.encrypt(body, context "plt_idempotency_record.response_body_enc:<actor_type>:<actor_id>:<key>")`; COMMIT |
| 4xx (`DomainError`) | `ROLLBACK TO SAVEPOINT idem`; run the **after-rollback hooks** (below); store the 4xx response the same way; COMMIT |
| 5xx | Full ROLLBACK; nothing stored |
| Duplicate after commit | Unique violation on insert → new transaction reads the record: same hash → replay stored status and body with header `Idempotent-Replayed: true`; different hash → `409 IDEMPOTENCY_KEY_REUSED` |
| Record still `IN_PROGRESS` when read | Cannot happen after the blocking insert, except across expiry; treated as `409 IDEMPOTENCY_KEY_REUSED` and logged as a warning |
| Expired record (> 24 h) | Treated as absent and purged by `platform.cleanup` |

**After-rollback hooks (attempt-counter rule, schema §1.3a).** A use case can register `idempotency.afterRollback(fn)`. On a 4xx the kernel runs these hooks **after** `ROLLBACK TO SAVEPOINT idem` and before storing the response, in the same outer transaction. Access and custody use it so that wrong OTP or code guesses are counted even when the request fails. The rollback to the savepoint also releases the row locks taken after it, so a hook first locks again (canonical order, arch §7.2) the rows it writes; it writes only rows the use case had locked.

---

## 5. Events and jobs (P1-09, P1-10)

### 5.1 `outbox.emit`

`outbox.emit({ name, aggregateType, aggregateId, payload })` inserts into `plt_outbox` on the **current** transaction (throws if there is none). `name` must be a contracts event name; `payload` is validated against that event's Zod schema in contracts. A CI check (P1-02 boundaries) already fails if a module emits an event it does not publish or subscribes outside §6.3.

**Payload rule (arch §7.5):** ids and non-personal facts only. Each event schema in contracts is reviewed against this; a test runs every event schema against a list of forbidden field names (`phone`, `name`, `token`, `code`, `otp`, `pnr`, `seat`, `email`, `address`).

### 5.2 Relay (worker)

| Step | Detail |
|---|---|
| Trigger | Poll every **1 s** while idle; immediately again while a batch was full. No LISTEN connection (keeps the worker inside its connection budget, spike §4b) |
| Claim | `SELECT … FROM plt_outbox WHERE relayed_at IS NULL ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED` — two workers never relay the same row |
| Fan-out | For each row, one pg-boss job **per subscribing handler** (subscriptions come from the event registry built from §6.3, P1-02). Queue name = handler name (`<module>.<handler>`) |
| Same transaction | The jobs are inserted through pg-boss on the **same** database transaction as `UPDATE plt_outbox SET relayed_at = :now`, so a row is relayed exactly once (pg-boss `send` with the transaction executor; proven by test **T-OUT-02** in P1-09 — if pg-boss cannot join the transaction, fall back to job id = UUIDv5(event id, handler) so a re-relay is a no-op) |
| Failure | Error → `attempts = attempts + 1`, row stays unrelayed, error logged; the lag alert (§9.3) covers a stuck relay |

### 5.3 Handlers

- A handler is declared with `@OnEvent('<event name>', { handler: '<module>.<name>' })` in the subscribing module.
- The kernel runs each handler in `db.tx`, first inserting `plt_processed_event(event_id, handler)`. A unique violation means "already processed" → the job completes without calling the handler (arch §7.5, NFR-REL-02).
- Retries: pg-boss `retryLimit 5`, `retryBackoff true`, `retryDelay 30 s` by default; after the last retry the job goes to the dead-letter queue `<queue>.dead` and an alert fires (§9.3).

### 5.4 `jobs` (worker only)

- `jobs` wraps pg-boss. It is imported only by `worker.ts`; the `http-process-never-loads-pg-boss` lint rule (P1-02) already enforces this.
- Queues that use `singletonKey` are created with policy **`stately`** (spike §3 finding: other policies ignore the key).
- Cron schedules use time zone `Asia/Kolkata` (business days, PRD) and are registered at worker start.
- **Two worker instances run every queue** (arch §7.6); nothing in the kernel assumes a single worker.

### 5.5 `sweep` (P1-10)

`sweep.run({ sweeper, listDue, lease, work })`:
1. `listDue(now, limit = 100)` — the owning module's read contract (arch §7.6 step 1).
2. For each id, claim in its own short transaction with the exact SQL of arch §7.6 step 2 / schema §1.3a; `claimed_by` = worker instance id (`<hostname>:<pid>`), `claimed_until = now + lease` (default lease 2 min, per sweeper).
3. For each claimed id, call `work(id)`; `work` runs the owning module's command in its own `db.tx` (step 4). An error in one id is logged and does not stop the others; the lease simply expires.
4. Each sweeper is a pg-boss cron job with a `stately` singleton key = sweeper name, so one run per sweeper is active per queue at a time — the lease still guards the case of two workers overlapping.

### 5.6 Platform events

| Event | Payload | Emitted by | Subscribers |
|---|---|---|---|
| `platform.config.changed` ✓ | `{ key, version }` | `config` when a value changes (§6.3) | worker: `platform.refresh-config-cache` |
| `platform.switch.changed` ✓ | `{ key, scopeId, state }` | `switches.pause` / `switches.resume` | worker: `platform.refresh-switch-cache` |
| `platform.file.verified` ✓ | `{ purpose, objectKey, sha256 }` | `files.scheduleReplication`, called by the owning module after `files.verifyUpload` (§8) | worker: `platform.files-replicate` |

The API never consumes pg-boss jobs (arch §7.6), so **the API refreshes by expiry only**: config cache ≤ 30 s, switch cache ≤ 5 s — the same bounds as arch §7.7 and §12. The worker refreshes at once on the event and otherwise by the same expiry.

### 5.7 Platform jobs

| Job | Schedule | What it does |
|---|---|---|
| `platform.partitions` | Monthly, 1st 02:00 IST, and once at worker start | Ensures monthly partitions for the next 12 months for `plt_audit_log` (and `trk_analytics_event` once comms adds it) through `app.plt_ensure_partitions(table, months)` — see **OP-4**. Alerts if the DEFAULT partition has any row, counted through `app.plt_default_partition_rows(table)` (same table allow-list), because runtime roles never read a partition directly (§2.2) |
| `platform.cleanup` | Daily 03:00 IST | Deletes: `plt_idempotency_record` with `expires_at < now`; `plt_sweep_lease` with `claimed_until < now − 1 day` [PROPOSED, schema §11]; `plt_outbox` with `relayed_at < now − 30 days`; `plt_processed_event` with `processed_at < now − 30 days`; `plt_rate_limit_bucket` rows not touched for 1 day (a bucket idle that long is full again, so deleting it changes nothing). Batches of 5 000 rows per transaction; unrelayed outbox rows are never purged |
| `platform.orphan-check` | Nightly 02:30 IST | Runs every check in the **orphan-check registry**: each module that owns an FK-less reference (schema §9.2) registers `{ name, sql }` returning orphan ids; the kernel runs each in its own `READ ONLY` transaction and raises one alert per failing check (P2 alert, arch §11.3): an error log line with the count and up to 5 row ids, and a Sentry alert grouped by check. A check that errors is reported the same way and does not stop the others. The kernel's own FK-less references (`plt_switch.approval_id`, `plt_switch.scope_id`, staff ids in `plt_switch_change` and `plt_messaging_incident`) all point at tables that later modules create; their checks are registered with the tasks that create those tables (P2-05 onwards). P1 ships the registry, the job and its test |
| `platform.kms-reencrypt` | On demand | Registry of each module's re-encryption command; batch logic in P10-00a (§1.2) |
| `files.replicate`, `files.integrity-sweep` | Event-driven / daily | §8 |

---

## 6. `config` and `switches` (P1-11, P1-12)

### 6.1 Config registry

- `packages/contracts/src/config.ts` defines every key of **PRD Appendix A**, each with: Zod schema, unit, owning module, PRD status (`CONFIRMED`, `PROPOSED`, `TBD`), and the default value where the PRD gives one.
- **T-CFG-01** parses PRD Appendix A from `docs/approved/product/GOPARCEL_MASTER_PRD.md` and fails if any key is missing from the registry or the registry has a key the PRD does not (arch §12: "CI fails if a PRD key is missing").
- Reads: `config.get('CFG-…')` returns the typed value from a per-process cache (≤ 30 s). Money-affecting values are **copied** onto quotes, bookings and journals by their modules (arch §12 snapshots); the kernel offers `config.snapshot(keys[])` returning `{ key, version, value }[]` for that.

### 6.2 Stage P startup check

At API and worker start, after the database is reachable: if `APP_STAGE = pilot`, every key listed in arch §12 and every key whose PRD status is `TBD` must have a row in `plt_config_value`; otherwise the process logs the missing **key names** and exits 1. In `alpha` the check only logs a warning.

### 6.3 Changing config (pilot)

- Values live in `apps/api/prisma/config/config.yaml` (versioned). Each change in a PR carries `changedBy`, `approvedBy`, `reason`; the PR is approved by the product owner (ADMIN-007).
- CD applies it after migrations with `pnpm --filter api config:apply` (same `owner` credential as migrations — see **OP-5**): for each key whose value differs, upsert `plt_config_value` (`version + 1`), insert `plt_config_change`, emit `platform.config.changed`. Unchanged keys are left alone, so re-running is a no-op.

### 6.4 Switches

| API | Behaviour |
|---|---|
| `switches.isOn(key, scopeId?)` | Cached read (≤ 5 s). For `SWITCH-CITY-PAIR` a missing row counts as ON |
| `switches.requireOn(keys[])` | Throws `SERVICE_PAUSED` if any is PAUSED. Use cases that must read inside their transaction (accept, publish, payout run — arch §7.7) call `switches.requireOnTx(keys[])`, which reads the rows directly, without the cache and without a lock (arch §7.2 "plain read") |
| `switches.pause(key, scopeId, reason, staff)` | One senior administrator; writes `plt_switch`, `plt_switch_change`, `plt_audit_log`, emits `platform.switch.changed`, all in one transaction |
| `switches.resume(key, scopeId, reason, approval)` | Only through an executed approval (§7.2) with two different senior administrators; same writes |

`SWITCH-OTP-FORCE-SMS` was removed by PD-59 (WhatsApp-only messaging); its seed row and key are deleted in Plan P2-02.

### 6.5 Messaging incidents

- `messagingIncidents.open(cause, openedBy)` (no-op if one is open — partial unique index), `.close(staff)`, `.isOpen()` (direct read, no cache; custody calls it inside its transaction, arch §7.2).
- In P1 only the storage and these functions exist; the alert that opens an incident and the ops endpoints come with P2-02 and backoffice.

---

## 7. `crypto`, `audit`, `approvals`, `authz`, `rate-limit`, `stage` (P1-13, P1-14)

### 7.1 `crypto`

Exactly the spike design (Spike Report §6): envelope v1, AES-256-GCM, AAD `"<table>.<column>:<rowId>"`, data key reused ≤ 1 h, local KEKs from `CRYPTO_LOCAL_KEKS`, `rewrap` for rotation.

| API | Detail |
|---|---|
| `crypto.encrypt(plaintext, context)` / `decrypt(bytes, context)` | `Buffer` ↔ envelope; `context` is the AAD string |
| `crypto.blindIndex(kind, value)` | HMAC-SHA256; `kind` ∈ `PHONE` (one shared key, schema §1.3a), `EMAIL`, `REGISTRATION`, `DOCUMENT`, `PSEUDONYM` (analytics actor ids), `RATE_LIMIT` (IP and other rate-limit subjects). Phone values are normalised to E.164 before hashing |
| `crypto.otpHash(code, challengeId)` | HMAC-SHA256 with the OTP pepper |
| `crypto.randomCode(digits)` / `randomToken(bytes)` | CSPRNG (`crypto.randomInt`, `randomBytes`); tokens base64url |
| `crypto.safeEqual(a, b)` | Constant-time comparison |

New environment variables (all secrets, never committed; added to the P1-04 env schema and `.env.example` with local-only values): `CRYPTO_LOCAL_KEKS`, `BLIND_INDEX_KEYS` (`PHONE:<b64>,EMAIL:<b64>,…`), `OTP_PEPPER`. In `production` and `staging` the env check requires all of them; in `local` and `ci` `.env.example` provides fixed test keys.

### 7.2 `approvals` (mechanism only)

- Port `ApprovalStore` (implemented by backoffice on `adm_pending_approval` in P2-05; an in-memory fake until then for kernel tests).
- `approvals.propose({ action, targetType, targetId, payload, reasonCode, proposer, expiresAt })` → returns `202 APPROVAL_REQUIRED` with the approval id.
- `approvals.approve(id, approver)`: rejects with `FORBIDDEN` if `approver = proposer` or the approver lacks the action's role, with `NOT_FOUND` if expired; otherwise **executes the registered action handler in the same transaction** and audits both proposer and approver.
- Action handlers are registered by name (`approvals.register('SWITCH_RESUME', handler)`); the action names live in contracts with the permission map.

### 7.3 `audit`

- `audit.record({ action, entityType, entityId, reasonCode, note, before, after })` writes `plt_audit_log` on the **current** transaction (arch §10.5); actor and request id come from the ALS context. Throws if there is no transaction.
- `before` / `after` pass through `audit.mask()`: fields marked personal in the entity's contract schema are replaced with their masked form (`*_last4`, `*_masked`) or `"[redacted]"`. Ciphertext and blind indexes are never written.
- **Denied staff commands** (PRD ADMIN common AC 1): `authz` records `action = AUTHZ_DENIED` with the attempted command name, in **its own** short transaction, because the command itself never runs.

### 7.4 `authz`

- Actor types: `USER`, `RECIPIENT`, `STAFF`, `SYSTEM` (schema §1.2). Guards: `@User()`, `@Recipient()`, `@Staff(command)`, `@System()`; `@Public()` only for health and webhook routes.
- The kernel resolves the actor through the port `ActorResolver`; access implements it in P2 (JWT with `jose`). In P1 a test resolver is used.
- A route without one of these decorators is refused (`403`), so a forgotten decorator never opens an endpoint. `@Staff(command)` names the staff command; the permitted roles come from the permission map in contracts (arch §10.1), and a refusal records that command name in `AUTHZ_DENIED`.
- Staff roles and permitted commands come from the permission map in contracts (arch §10.1); the authorisation-matrix test is generated from it once the first staff command exists (P2).

### 7.5 `rate-limit`

- `rateLimit.take(bucketKey, { capacity, refillPerSecond }, cost = 1)` — one upsert per check (arch §10.4):
  ```sql
  INSERT INTO plt_rate_limit_bucket (bucket_key, tokens, refilled_at)
  VALUES ($1, $2 - $4, $5)
  ON CONFLICT (bucket_key) DO UPDATE
    SET tokens = LEAST($2, plt_rate_limit_bucket.tokens
                 + EXTRACT(EPOCH FROM ($5 - plt_rate_limit_bucket.refilled_at)) * $3) - $4,
        refilled_at = $5
    WHERE LEAST($2, plt_rate_limit_bucket.tokens
          + EXTRACT(EPOCH FROM ($5 - plt_rate_limit_bucket.refilled_at)) * $3) >= $4
  RETURNING tokens;
  ```
  (`$2` capacity, `$3` refill per second, `$4` cost, `$5` now.) No row returned → `429 RATE_LIMITED` with `Retry-After` computed from the refill rate.
- It runs in its **own** short transaction before the command, so a rejected command still consumes the token.
- Bucket keys are built only from ids and `crypto.blindIndex(RATE_LIMIT, …)` values (schema §8.6). Each module specification sets its own buckets (OTP, code entry, recipient token).
- **Generic write limit** for every authenticated mutation (NFR-SEC-05): bucket `write:<actor_type>:<actor_id>`, capacity 30, refill 1 per second [PROPOSED] — see **OP-6**.

### 7.6 `stage` (arch §14.4)

- Each provider adapter declares `isLiveCredential(env): boolean` (e.g. a live key prefix). At start, when `APP_STAGE = alpha`, the kernel asks every registered adapter and **exits 1** if any reports live credentials, naming the adapter (not the value).
- `stage.current()` is exposed for the SIMULATION banner (web, P1-20) through `GET /api/v1/meta` → `{ stage }` (public, cacheable, no personal data).
- Recipient allow-listing in alpha is part of messaging (P2-02).

---

## 8. `files` (P1-15)

Supabase Storage in the interim (Spike §4c); the S3 replica with Object Lock in P10-00a.

| API | Detail |
|---|---|
| `files.createUploadUrl({ purpose, objectKey, contentType, maxBytes })` | Signed upload URL for a **private** bucket chosen by `purpose`. Keys are generated by the owning module (`<purpose>/<entity id>/<uuidv7>.<ext>`), never from user input. Upload URLs are write-once (spike: re-upload → 409) |
| `files.verifyUpload(objectKey, expectedSha256, { maxBytes? })` | Server downloads the object, computes SHA-256, checks size (purpose limit, or the module's smaller `maxBytes`), the real type from the file's first bytes (the bucket allow-list already refuses other declared types, spike: 415) and checksum. Returns `{ ok: true, sha256, bytes }`; otherwise the object is deleted and `{ ok: false, reason }` (`MISSING`, `TOO_LARGE`, `WRONG_TYPE`, `CHECKSUM_MISMATCH`) is returned for the module to record |
| `files.createDownloadUrl(objectKey, ttlSeconds = 60)` | Signed GET URL |
| Job `files.replicate` (handler queue `platform.files-replicate`: handler names start with their module, and the kernel's is `platform`) | The owning module calls `files.scheduleReplication(objectKey, sha256)` in the transaction that records the verified upload; it emits `platform.file.verified` (payload: purpose, key, sha256 — no personal data; the purpose names the bucket pair, so environment-specific bucket names stay out of events). The worker handler copies to the replica bucket and re-verifies the checksum; a redelivery re-verifies the existing copy, a bad copy is deleted and retried |
| Job `files.integrity-sweep` (skeleton, daily 04:00 IST) | Each module that stores files registers a source of verified references (key + recorded SHA-256); the sweep samples them, re-hashes primary and replica, alerts on mismatch or missing copy. No sources exist before P2 |

Buckets (interim): `evidence` (JPEG/WebP, 10 MB) and `evidence-replica`, both private; created or updated by `storage:setup` (`apps/api/scripts/storage-setup.mts`), idempotent, run by CD. Database backups do not include objects (spike §4c), so the replica is the only copy of record.

New environment variables: `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (server only; optional in local and ci, where files are then unavailable; required elsewhere), `STORAGE_BUCKET_EVIDENCE`, `STORAGE_BUCKET_REPLICA` (defaults `evidence`, `evidence-replica`; they must differ).

---

## 9. Logging, errors, metrics, health (P1-16)

### 9.1 Logs

- `pino`, JSON to stdout, behind a small Nest `LoggerService` adapter in `platform/logging` (not `nestjs-pino`: its per-request child logger would duplicate the request context the kernel already carries). Level from `LOG_LEVEL` (default `info`). Every line written inside a request or job has `requestId`, `actorType`, and a **pseudonymous** actor id (`actor`: the first 16 hex characters of `crypto.blindIndex(PSEUDONYM, id)`), never the raw id with a name or phone. Event-handler jobs run under the request id of the request that raised the event, so logs, audit rows and further events keep it.
- One line per HTTP request from kernel middleware: method, route **pattern** (`unmatched` for unknown routes), status and duration; never the body, query string or headers.
- Redaction list (arch §10.3) in `platform/logging/redact.ts`: `req.headers.authorization`, `req.headers.cookie`, `res.headers["set-cookie"]`, `*.phone*`, `*.pnr`, `*.seat`, `*.coach`, `*.token`, `*.code`, `*.otp`, `*.document*`, `*.pan`, `*.recipientName`, `*.email`, and also any field ending in `token`, `secret` or `password`; matched by field name at any depth; and URL paths matching `/recipient/<token>` rewritten to `/recipient/[redacted]`.
- **T-LOG-01** logs an object containing every listed field and a recipient URL, captures the output and asserts none of the values appear.

### 9.2 Sentry

- `@sentry/nestjs` in API and worker; every `dataCollection` category off (Sentry 11 replaced `sendDefaultPii` with per-category settings: user, cookies, headers, bodies, query strings, local variables), request bodies never sent, the same redaction applied in `beforeSend`; `release` = git SHA (NFR-OBS-02); environment = `APP_ENV`. `release` comes from `SENTRY_RELEASE`, set by the deploy. Disabled when `SENTRY_DSN` is empty (local, ci). Reported: 5xx responses, failed jobs, failed sweep items, startup refusals and the interim alerts of §9.3.

### 9.3 Metrics (EMF on stdout)

Kernel metrics, namespace `GoParcel`, one EMF JSON line per value on stdout (separate from the pino lines): `http.latency_ms` and `http.errors` (dimensions route pattern, status class; `http.errors` counts responses ≥ 400); `outbox.lag_seconds` (age of the oldest unrelayed row, every 30 s); `jobs.queue_age_seconds`, `jobs.queue_depth`, `jobs.dead_letters` (per queue, every 60 s); `sweep.backlog` (per sweeper); `db.pool_in_use` (per process, every 60 s; the kernel `db` owns its `pg` pool for this); `switch.state` (per global switch, every 60 s, 1 = ON). Alarms from arch §14.5 are defined in CDK at P10-00a; in the interim the same thresholds are Sentry alerts (TD-21), starting with **outbox lag > 2 min**, **queue age > 5 min** and **any dead letter**, each repeated at most every 15 min per worker.

### 9.4 Endpoints

| Endpoint | Auth | Rate limit | Response | Errors |
|---|---|---|---|---|
| `GET /healthz` | none | none at app level (WAF / host) | `200 {"status":"ok"}` while the process runs; no dependency checks | — |
| `GET /readyz` | none | none at app level | `200 {"status":"ready"}` when the database answers `SELECT 1` within 2 s **and** the config and switch caches are loaded | `503 SERVICE_UNAVAILABLE` (problem+json, no detail) |
| `GET /api/v1/meta` | none | WAF | `200 {"stage":"alpha"}` | — |

Health paths are outside `/api/v1` (arch §9.2), are excluded from request logging and HTTP metrics, answer with `Cache-Control: no-store`, and never reveal versions or dependency names (the `X-Powered-By` header is removed on every response). A readiness probe that times out destroys its connection, so a stalled database cannot fill the pool; one probe runs at a time. The worker has no HTTP port; its liveness is the queue-age and dead-letter metrics.

---

## 10. Stubs, fakes and test doubles

| Dependency | In P1 tests and local development |
|---|---|
| Postgres + PostGIS | Testcontainers with the same `supabase/postgres` image as `docker-compose.yml` (P1-03) |
| KMS | Local KEK adapter (spike §6); the AWS adapter is P10-00a |
| Storage | Supabase Storage dev project for the integration test **T-FILE-01** (skipped with a visible notice when `SUPABASE_SECRET_KEY` is absent, e.g. in fork PRs); an in-memory fake for unit tests |
| Messaging, payments, KYC, routing | `apps/fake-providers` (P1-03); not used by the kernel in P1 |
| `ApprovalStore`, `ActorResolver` | In-memory fakes until P2 |
| Time | `TestClock` |

---

## 11. Requirement-to-test map

Every test runs in CI (P1-18). "Int" = integration test against Testcontainers Postgres.

| Requirement | Test | Type |
|---|---|---|
| **P1 exit:** concurrent idempotency duplicates (BR-16, arch §7.4, §15) | **T-IDEM-01** 20 parallel requests, same key → one execution, 19 identical replays; **T-IDEM-02** same key, different body → `409 IDEMPOTENCY_KEY_REUSED`; **T-IDEM-03** 4xx stored and replayed, business writes rolled back; **T-IDEM-04** 5xx stores nothing, retry runs again; **T-IDEM-05** after-rollback hook write survives a 4xx; **T-IDEM-06** stored body is ciphertext in the table | Int |
| **P1 exit:** outbox relay (NFR-REL-02, arch §7.5) | **T-OUT-01** emit inside a rolled-back tx leaves no row; **T-OUT-02** two relays in parallel → each row relayed once, one job per handler; **T-OUT-03** handler runs twice for the same event → effect once (`plt_processed_event`); **T-OUT-04** handler failing past retries → dead letter + metric | Int |
| **P1 exit:** two-worker lease sweeper (arch §7.6, §15) | **T-SWP-01** two workers sweep 200 due ids → every id worked exactly once; **T-SWP-02** crashed worker's lease expires and another picks the id up | Int |
| **P1 exit:** two sweepers on the same owning table never hide rows from each other | **T-SWP-03** sweepers A and B over the same 100 ids → each claims and works all 100 | Int |
| **P1 exit:** deadlock retry (arch §7.2) | **T-DB-01** two transactions locking in opposite order → one gets `40P01`, is retried and both commit; **T-DB-02** `lockSet` sorts by rank and id and refuses a lower rank after a higher one | Int |
| **P1 exit:** signed uploads (P1-15) | **T-FILE-01** upload URL works once; wrong MIME → rejected; checksum verified; replica byte-identical; download URL expires | Int (Storage) |
| **P1 exit:** runtime roles cannot modify append-only tables (NFR-DATA-02, arch §10.5) | **T-DB-04** as `api_rw` and `worker_rw`: UPDATE and DELETE on `plt_audit_log`, `plt_config_change`, `plt_switch_change` fail (grant **and** trigger, tested separately as `owner`) | Int |
| Grant rule for every table | **T-DB-03** (§2.2) | Int |
| Raw-SQL registry and drift (arch §11.5) | **T-DB-05** fresh migrate → `migrate diff` empty and every registry entry present; dropping one entry's object fails the check | Int |
| **P1 exit:** Data API off | **T-OPS-01** in P1-19: the Supabase REST endpoint of the deployed project answers 404/disabled (checked by CI against the dev project) | Ops |
| ADMIN-007 config with history, two approvers | **T-CFG-01** registry ⇔ PRD Appendix A; **T-CFG-02** `config:apply` writes value, version and change row once, second run no-op; **T-CFG-03** `changed_by = approved_by` rejected by CHECK; **T-CFG-04** Stage P start with a missing TBD key exits 1 and names the key | Unit / Int |
| ADMIN-007 switches; BR-44; PD-40 | **T-SW-01** pause → `SERVICE_PAUSED` from `requireOn` within 5 s (cache) and at once from `requireOnTx`; **T-SW-02** resume without an approval is impossible (CHECK and API); **T-SW-03** every change writes `plt_switch_change` + audit + event; **T-SW-04** all switches seeded ON | Int |
| PRD admin common AC 1: 403 and logged | **T-AUTHZ-01** staff without the role → `403 FORBIDDEN` and one `AUTHZ_DENIED` audit row | Int |
| PRD admin common AC 2; BR-19: audit with actor, reason, before/after | **T-AUD-01** audited command writes actor, reason code, masked before and after, request id, in the command's transaction (rolled back with it); **T-AUD-02** personal fields are masked | Int |
| Audit partitions | **T-AUD-03** `platform.partitions` creates 12 months ahead, is idempotent, DEFAULT partition row raises the alert | Int |
| Approvals (✋ actions) | **T-APR-01** proposer ≠ approver; expired → rejected; approve executes the action once in the same tx | Unit (fake store) |
| NFR-SEC-02 field encryption | **T-CRY-01..08** port of the spike suite (round trip, AAD binding, DEK reuse ≤ 1 h, rewrap without decrypting, older KEK still decrypts, tamper detection) | Unit |
| Shared phone blind index (schema §1.3a) | **T-CRY-09** same number in different formats → same HMAC; different kinds → different HMACs | Unit |
| NFR-SEC-05 rate limiting | **T-RL-01** capacity then `429` with `Retry-After`; refill over (test) time; 50 parallel takes on a 10-token bucket → exactly 10 succeed | Int |
| Stage A guard (arch §14.4, G-8) | **T-STG-01** alpha + an adapter reporting live credentials → process exits 1 naming the adapter | Unit |
| NFR-PRIV-02 no personal data in logs | **T-LOG-01** (§9.1); **T-ERR-01** validation errors carry no input values | Unit |
| NFR-OBS-01 request id | **T-LOG-02** request id from header (UUID) or generated, echoed, present in logs, audit and job data | Int |
| NFR-REL-01 all-or-nothing commands | Covered by T-IDEM-03/04 and T-OUT-01 | Int |
| Event payloads without personal data (arch §7.5) | **T-EVT-01** every event schema against the forbidden-field list | Unit |
| Health endpoints | **T-HLT-01** `/healthz` 200 without database; `/readyz` 503 with database stopped, 200 when back | Int |
| Cleanup and orphan check | **T-JOB-01** cleanup deletes only rows past their retention; **T-JOB-02** an orphan registered by a test check raises the alert | Int |

The PRD Section 4 features this module serves directly are ADMIN-007 and ADMIN-008 (storage and mechanisms; screens are backoffice). Their remaining acceptance criteria are mapped in the backoffice specification.

---

## 12. Open points for approval

Each point needs an answer at approval. "Accept" means the recommendation is applied; items marked **doc change** are then written into the named approved document in the same pull request as the code (architecture §19 steps 3–4).

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | The approved documents name only domain error codes. The kernel needs generic ones: `VALIDATION_FAILED`, `IDEMPOTENCY_KEY_REQUIRED`, `UNAUTHENTICATED`, `NOT_FOUND`, `INTERNAL_ERROR`, `SERVICE_UNAVAILABLE` (§3.4). Also: HTTP 409 for `SERVICE_PAUSED` (no status is given in the documents) | Accept. **Doc change:** list them with their statuses in architecture §9.1 (new names, §19 step 4) |
| **OP-2** | Schema §12 grants only SELECT/INSERT/UPDATE, but schema §11 says five kernel tables are **purged** | Accept: `DELETE` on those five tables for `worker_rw` only (§2.2). **Doc change:** one sentence in schema §12 |
| **OP-3** | TRD §3.7 says the request id is propagated to outbox events, but `plt_outbox` has no column for it | Accept: add `request_id text NULL` to `plt_outbox`. **Doc change:** schema §8.6 (one column) |
| **OP-4** | `platform.partitions` runs in the worker, but `worker_rw` may not run DDL | Accept: a `SECURITY DEFINER` function `app.plt_ensure_partitions(table, months)` owned by `owner`, `EXECUTE` granted to `worker_rw` only, accepting only the two partitioned table names. **Doc change:** one line in schema §12 |
| **OP-5** | Config values change through a reviewed PR (arch §12), but no document says which credential applies them | Accept: CD applies `config.yaml` with the `owner` credential right after migrations (it is versioned data, like seed migrations, arch §11.5). No doc change (detail) |
| **OP-6** | NFR-SEC-05 asks for rate limits on all write endpoints, but no number exists | Accept: 30 burst, 1 per second per actor [PROPOSED], as a constant in contracts until real traffic data. No new config key. Tune before Stage P |
| **OP-7** | Notes for the next revision of the approved documents, from P1-02 and P1-03 (no behaviour change): the lint toolchain uses TypeScript 6.0.3 because typescript-eslint does not support TypeScript 7 yet (TRD §0.3); the fake-provider server lives in `apps/fake-providers` (architecture §5 layout); `pnpm dev` recreates the fake-provider container on every start (Docker Desktop bind-mount issue) | Accept: add with OP-1..OP-4 in one doc revision (Architecture v1.5, Schema v1.2, TRD v1.4) |

---

## 13. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 10 Dec 2026 | First draft for product-owner review |
| 1.0 | 10 Dec 2026 | **Approved by the product owner**; OP-1 … OP-7 accepted as recommended |
| 1.1 | 10 Dec 2026 | **Approved with the P1-15 pull request.** Details found while building: after-rollback hooks re-lock the rows they write (§4.2, P1-08); `@Staff(command)` and refusal of undecorated routes (§7.4, P1-14); `app.plt_default_partition_rows` for the DEFAULT-partition alert (§5.7, P1-14); `platform.file.verified`, the `verifyUpload` result and `storage:setup` (§5.6, §8, P1-15) |
| 1.2 | 10 Dec 2026 | **Approved with the P1-16 pull request.** Observability details found while building P1-16 (§9): pino behind a kernel Nest logger adapter instead of `nestjs-pino`; Sentry 11 `dataCollection` instead of `sendDefaultPii`; `LOG_LEVEL`, `SENTRY_RELEASE`; redaction also of `…token` / `…secret` / `…password` fields; request log line and metric dimensions; jobs run under their event's request id; `X-Powered-By` removed; readiness probe limits |
| **1.3** | 10 Dec 2026 | **Approved with the P1-17 pull request.** `platform.orphan-check` (§5.7): checks run in `READ ONLY` transactions, alert content, a failing check does not stop the others; the kernel's own references are registered with the tasks that create their target tables. `platform.cleanup`: unrelayed outbox rows are never purged |
| 1.4 Draft | 11 Dec 2026 | PD-59 / architecture AD-38 (`docs/approved/technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0): `messaging` adapters are WhatsApp and masked calling, and the incident opens when the WhatsApp channel fails; `SWITCH-OTP-FORCE-SMS` removed; its code removal is in Plan P2-02 |
| **1.4** | 11 Dec 2026 | **Approved by the product owner** (together with PRD v2.5, Architecture v1.6, Schema v1.3, App Flow v1.2, Implementation Plan v1.4 and platform specification v1.4: WhatsApp-only messaging, PD-59) |

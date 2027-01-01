# GoParcel — Module Specification: `platform` (kernel)

| | |
|---|---|
| Version | **1.15 — APPROVED** by the product owner with the P6-07 pull request (custody specification §10): §7.4 the port `RecipientResolver` and `@Recipient({ optional })`; §7.1 the blind-index kind `RECIPIENT_SESSION`. v1.14 archived unchanged at `docs/archive/modules/platform_v1.14.md`; v1.14 was approved with the P6-06 pull request |
| Status | Approved. §0–§11 built in P1-05 … P1-17; §14 is built in P2-02. OP-1 … OP-17 accepted as recommended; their changes to other approved documents are made in the pull requests of the tasks that need them (§15) |
| Date | 1 Jan 2027 |
| Covers | Implementation Plan v1.3 tasks **P1-05 … P1-17** (the kernel part of P1); Implementation Plan v1.4 task **P2-02** (`platform/messaging`, §14) |
| Sources | Architecture v1.4 §6.4, §7.2, §7.4–§7.7, §9.1–§9.2, §10, §11.4–§11.5, §12, §14.4–§14.5, §15; Database Schema v1.1 §1, §8.6, §9.2, §10–§12; TRD v1.3 §3; Spike Report v1.0 §3–§7; PRD v2.4 ADMIN-007, ADMIN-008, BR-16, BR-19, BR-44, §6 NFRs. **For §14:** Decision record `GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0 (PD-59, AD-38) §1, §3, §5, §6; Architecture v1.6 §3, §6.3, §6.4, §7.7, §8.1, §8.9, §8.13, §9.2, §9.3, §10.3, §10.4, §14.2, §14.4, §14.5, AD-38; PRD v2.5 AUTH-001, NOTIF-001, NOTIF-002, NOTIF-003, PD-29, PD-59, INT-01, INT-02, INT-05, R-08, NFR-PERF-04, Appendix A `CFG-OTP-*`, `CFG-NOTIF-RETRIES`; Database Schema v1.3 §3.1, §5.5, §8.1, §8.5, §8.6; Implementation Plan v1.4 P2-02, P2-09, P2-12, P6-07, P7-06, P9-03; TRD v1.5 §3.4, §3.6, §6; code read for exact names: `packages/contracts/src/{env,switches,config,events,errors,rate-limits}.ts`, `apps/api/src/platform/{stage,switches,rate-limit}/`, `apps/fake-providers/src/server.ts`, `apps/api/prisma/migrations/20261210130000_seed_switches/` |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents (architecture §19 step 1). Where the approved documents already say something, this spec cites them and does not repeat the rule.
- Anything that would **change** an approved document is not decided here. It is listed in **§15 Open points**, each with a recommendation, for the product owner to accept or reject at approval. Accepted open points are applied to the approved documents through the normal change process, in the same pull request as the code that needs them (architecture §19 steps 3–4).
- "Kernel" = `apps/api/src/platform/`. It is layer 0: it may not import any module (enforced by the `platform-calls-no-module` lint rule from P1-02).
- Names in `code` that are states, errors, events, config keys or switch keys are defined **only** in `packages/contracts` (architecture §19 step 4).
- Numbering: from v1.5 the Open points are §15 and the Change log §16 (they were §12 and §13 up to v1.4). Numbers 12 and 13 are left unused, so an older reference such as "platform spec §12 OP-1" cannot point at different content; the OP numbers themselves never change.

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
| `messaging` adapters (WhatsApp, masked calling; no SMS, PD-59) and the WhatsApp-channel alert that opens a messaging incident | P2-02, specified in **§14** (added in v1.5). Masked calling is not part of P2-02: it is built in P7-06 and its section is added to this spec before then |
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
| Purged kernel tables (`plt_idempotency_record`, `plt_sweep_lease`, `plt_outbox`, `plt_processed_event`, `plt_rate_limit_bucket`; from P2-02 also `plt_message_dispatch`, §14.4) | as mutable | as mutable **+ DELETE** (only `platform.cleanup` deletes) — see **OP-2** |
| `usr_saved_recipient` (from P2-06; access specification OP-7) | as mutable **+ DELETE** (PD-42 reset, deletion) | as mutable |
| `ntf_notification` (from P2-09; comms specification OP-15) | as mutable | as mutable **+ DELETE** (only comms `purgeExpired`, called by `backoffice.retention`) |
| `rte_trip_stop` (from P3-01; network specification OP-7) | as mutable **+ DELETE** (only to shorten a DRAFT trip's stop list; the command checks the status) | as mutable |
| `shp_shipment` (from P3-01; shipments specification OP-11) | as mutable **+ DELETE** (PD-42 reset of never-published drafts) | as mutable **+ DELETE** (draft-retention sweeper; never-published drafts only) |

Nobody gets `TRUNCATE`, `REFERENCES` or `TRIGGER`. `DELETE` is granted on no table outside this list.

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
| `db.detached(fn)` (v1.8) | Runs `fn` outside the current transaction (the ALS context is left): inside it `inTransaction()` is false and every statement or `db.tx` uses its own pooled connection and commits on its own; the surrounding transaction stays open with its locks. Used by `comms.send-whatsapp` to call `messaging` (§14.2: never inside a transaction) while its handler transaction holds the notification row (comms specification §5.4). Needs a second connection while the first is held, within the worker pool budget |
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

**After-rollback hooks (attempt-counter rule, schema §1.3a).** A use case can register `idempotency.afterRollback(fn)`. On a 4xx the kernel runs these hooks **after** `ROLLBACK TO SAVEPOINT idem` and before storing the response, in the same outer transaction. Access and custody use it so that wrong OTP or code guesses are counted even when the request fails. The rollback to the savepoint also releases the row locks taken after it, so a hook first locks again (canonical order, arch §7.2) the rows it writes; it writes only rows the use case had locked. An idempotency-exempt route whose use case counts attempts (the public OTP verify routes, access specification §4.2) wraps it in `idempotency.runExempt(work)`: the same transaction, `SAVEPOINT idem` and after-rollback hooks, but no record is claimed or stored; on a 4xx the hooks run, the transaction commits and the error is returned. Inside an idempotent request `runExempt` simply joins it.

**Chosen success status (v1.13, P5-04).** A use case may call `Idempotency.respondWith(status)` (e.g. `200` from a POST that found the resource already there, money specification §6.1); the status is stored with the response and the stored response is sent instead of the route's default, so a replay sends the same status.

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
5. `sweep.release(sweeper, id)` (v1.13, P5-04) ends this worker's own claim early (`claimed_until = now − 1 ms`, its own short transaction), so the next run may claim the id at once — for work that decided to retry on the next run (money specification §6.4 defer).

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
| `platform.orphan-check` | Nightly 02:30 IST | Runs every check in the **orphan-check registry**: each module that owns an FK-less reference (schema §9.2) registers `{ name, sql }` returning orphan ids; the kernel runs each in its own `READ ONLY` transaction and raises one alert per failing check (P2 alert, arch §11.3): an error log line with the count and up to 5 row ids, and a Sentry alert grouped by check. A check that errors is reported the same way and does not stop the others. The kernel's own FK-less references (`plt_switch.approval_id`, `plt_switch.scope_id`, staff ids in `plt_switch_change` and `plt_messaging_incident`) all point at tables that later modules create; their checks are registered with the tasks that create those tables (P2-05 onwards). P1 ships the registry, the job and its test. P2-05 registers `backoffice.switch-approval` and `backoffice.switch-change-approval` (approval ids → `adm_pending_approval`) and `access.switch-staff`, `access.switch-change-staff`, `access.messaging-incident-staff` (staff ids → `idn_staff_user`) |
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
| `crypto.sign(keyName, bytes)` / `publicKey(keyName)` (v1.14, custody OP-13) | Signing port: `{ algorithm: 'Ed25519', keyId, signature }` over the exact bytes / `{ algorithm, keyId, publicKeyPem }` (SubjectPublicKeyInfo PEM). Key names in `SIGNING_KEY_NAMES` (`EVIDENCE_EXPORT`). Each name has a `Signer` (adapter interface: `algorithm`, `keyId`, `sign(bytes)`, `publicKeyPem()`). The local adapter `LocalEd25519Signer` holds the key from the environment; a managed key service can implement the same interface, so the private key never leaves it. A process without a signer for a name refuses `sign`. Key material never appears in logs, errors or JSON (`toJSON` gives the key id only). `verifyEd25519(pem, bytes, signature)` checks a signature and never throws |

New environment variables (all secrets, never committed; added to the P1-04 env schema and `.env.example` with local-only values): `CRYPTO_LOCAL_KEKS`, `BLIND_INDEX_KEYS` (`PHONE:<b64>,EMAIL:<b64>,…`; access adds the kind `SESSION` for refresh-token HMACs in P2-04, access specification OP-8; custody adds `HANDOVER_CODE` in P6-02 and `RECIPIENT_SESSION` for recipient session cookies in P6-07, custody specification §10), `OTP_PEPPER`. In `production` and `staging` the env check requires all of them; in `local` and `ci` `.env.example` provides fixed test keys.

(v1.14) `EVIDENCE_EXPORT_SIGNING_KEY` (API process only): one Ed25519 private JWK `{ kty: 'OKP', crv: 'Ed25519', kid, x, d }`, in the same format as `JWT_SIGNING_KEYS` entries. It is required outside local and ci, where the published local test key is refused. In local and ci an empty value falls back to the test key. At startup `x` must be the public half of `d`. Generate it with `keys:generate --evidence-export` (prints the public key PEM as a comment). Rotation: a new `kid`; keep the old public keys to verify older signatures.

### 7.2 `approvals` (mechanism only)

- Port `ApprovalStore` (implemented by backoffice on `adm_pending_approval` in P2-05; the in-memory fake stays for kernel tests). Methods: `insert(approval)`; `getForUpdate(id, now)` takes `FOR UPDATE` on the row (rank 0) and returns an expired PENDING row as `EXPIRED`, recording that status (inside a request whose transaction rolls back, through an after-rollback hook, so the expiry is kept); `markExecuted(id, approver, at)` and `markRejected(id, rejecter, at)` change only a PENDING, unexpired row. `ApprovalsModule.forRoot({ storeClass })` binds the implementation (the HTTP app and the worker pass backoffice's `PendingApprovalStore`).
- `approvals.propose({ action, targetType, targetId, payload, reasonCode, proposer, expiresAt })` → returns `202 APPROVAL_REQUIRED` with the approval id.
- `approvals.approve(id, approver)`: rejects with `FORBIDDEN` if `approver = proposer` or the approver lacks the action's role (and records `AUTHZ_DENIED` with the action name, through an after-rollback hook when inside a request), with `NOT_FOUND` if unknown, expired or already decided; otherwise **executes the registered action handler in the same transaction** and audits both proposer and approver.
- `approvals.reject(id, rejecter)`: the same refusals as `approve`; marks the row REJECTED, runs nothing, and is audited as `APPROVAL_REJECTED:<action>`.
- Action handlers are registered by name (`approvals.register('SWITCH_RESUME', handler)`); the action names live in contracts with the permission map.

### 7.3 `audit`

- `audit.record({ action, entityType, entityId, reasonCode, note, before, after })` writes `plt_audit_log` on the **current** transaction (arch §10.5); actor and request id come from the ALS context. Throws if there is no transaction.
- `before` / `after` pass through `audit.mask()`: fields marked personal in the entity's contract schema are replaced with their masked form (`*_last4`, `*_masked`) or `"[redacted]"`. Ciphertext and blind indexes are never written.
- **Denied staff commands** (PRD ADMIN common AC 1): `authz` records `action = AUTHZ_DENIED` with the attempted command name, in **its own** short transaction, because the command itself never runs.

### 7.4 `authz`

- Actor types: `USER`, `RECIPIENT`, `STAFF`, `SYSTEM` (schema §1.2). Guards: `@User()`, `@Recipient()`, `@Staff(command)`, `@StaffSession()`, `@System()`; `@Public()` only for health, meta and webhook routes and for the access auth routes listed in the access specification §11 (its OP-1), which are idempotency-exempt as listed there.
- `@StaffSession()` (from P2-05; access specification OP-2): any active staff member, no command and no audit, for routes such as `GET /admin/me` and staff logout.
- The kernel resolves the actor through the port `ActorResolver`; access implements it in P2 (JWT with `jose`). In P1 a test resolver is used.
- `@Recipient()` routes (v1.15, P6-07; architecture §9.3 step 8): the kernel resolves the recipient actor through the port `RecipientResolver` (`resolve(request) → Actor | null`), implemented by custody from the link token in the path (`AuthzModule.forRoot({ recipientResolverClass })`). No actor → the generic `404 NOT_FOUND`, except `@Recipient({ optional: true })` (the recipient page view), which lets the request through without an actor so the route can answer a generic `200`. The recipient session (cookie) is checked by custody's own route guard, not by the kernel. A resolved recipient takes the kernel write limit like any actor.
- A route without one of these decorators is refused (`403`), so a forgotten decorator never opens an endpoint. `@Staff(command)` names the staff command; the permitted roles come from the permission map in contracts (arch §10.1), and a refusal records that command name in `AUTHZ_DENIED`.
- Staff roles and permitted commands come from the permission map in contracts (arch §10.1); the authorisation-matrix test is generated from it once the first staff command exists (P2).
- `@Staff(command)` on a read route (a queue list or detail) checks the roles only: the read writes no audit row of its own (only the sensitive-access rows of the module it reads), and a refusal records `AUTHZ_DENIED` as on any staff route (v1.12, backoffice specification OP-13).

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
| `files.verifyUpload(…, { refuseMetadata: true })` (v1.14, custody §9.2) | Also deletes and refuses (`reason: 'METADATA'`) an image with embedded metadata that can hold a location: a JPEG APP1 (EXIF/XMP) segment or a WebP `EXIF` / `XMP ` chunk. Off by default (ticket and vehicle uploads are unchanged). The kernel never rewrites a stored original |
| `files.createDownloadUrl(objectKey, ttlSeconds = 60, copy = 'primary')` | Signed GET URL; (v1.14) `copy: 'replica'` signs the replica (a module serves a copy whose primary failed the integrity check) |
| `files.read(objectKey, sha256, copy = 'primary')` (v1.14) | The bytes of one copy, only when they hash to the SHA-256 the module recorded; else `null` (missing or changed) |
| `files.putObject(objectKey, bytes)` (v1.14) | Server-side write-once write to the primary bucket, only for a **server-written** purpose (`FilePurposeSpec.serverWritten`). Checks the size limit and the real type. An existing key → `ObjectExistsError`. `createUploadUrl` refuses server-written purposes |
| `files.discardUnverified(objectKey)` (v1.14) | Deletes the primary object at a key the module has **not** recorded as verified (a retried upload); verified objects are never removed through it |
| Job `files.replicate` (handler queue `platform.files-replicate`: handler names start with their module, and the kernel's is `platform`) | The owning module calls `files.scheduleReplication(objectKey, sha256)` in the transaction that records the verified upload; it emits `platform.file.verified` (payload: purpose, key, sha256 — no personal data; the purpose names the bucket pair, so environment-specific bucket names stay out of events). The worker handler copies to the replica bucket and re-verifies the checksum; a redelivery re-verifies the existing copy, a bad copy is deleted and retried |
| Job `files.integrity-sweep` (skeleton, daily 04:00 IST) | Each module that stores files registers a source of verified references (key + recorded SHA-256); the sweep samples them, re-hashes primary and replica, alerts on mismatch or missing copy. No sources exist before P2. (v1.14) `sample(limit)`: `limit` is the kernel's sample size and a source may return more (a custody source adds held and open-case files). A source may offer `onProblem(reference, problem)`, called after the alert so the owner can record it (custody marks INTEGRITY_FAILED). Its failure is logged and does not stop the sweep |

Buckets (interim): `evidence` (JPEG/WebP, 10 MB) and `evidence-replica`; `ticket` (JPEG/WebP/PDF, 10 MB; v1.10, network specification OP-3) and `ticket-replica`; `vehicle_document` (JPEG/WebP/PDF, 10 MB; v1.11, network specification OP-3; kept for the life of the vehicle) in `vehicle-document` and `vehicle-document-replica`; `evidence_export` (ZIP, 100 MiB, server-written; v1.14, custody specification §9.6, OP-13) in `evidence-export` and `evidence-export-replica`; the purposes after `evidence` use fixed names with no environment variable (object keys `<purpose>/…` allow `_` in the purpose); all private; created or updated by `storage:setup` (`apps/api/scripts/storage-setup.mts`), idempotent, run by CD. Database backups do not include objects (spike §4c), so the replica is the only copy of record.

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
| **P2-02** port and adapters (§14.2, §14.3; PD-59, AD-38) | **T-MSG-01** `whatsapp-cloud` against the fake server: request URL, bearer token, `to` without `+`, authentication template with the code in body and button, `en` and `hi`; result carries the wamid; recorded Graph errors map to `RECIPIENT` / `PROVIDER` / `CONFIGURATION`; `console` refused by the env check outside `local` and `ci`, records the code in `sent()` and marks the row DELIVERED | Unit / Int |
| Dispatch record (§14.4) | **T-MSG-02** a send writes `REQUESTED` before the provider call and `SENT` after; a provider timeout leaves `FAILED / PROVIDER`; the row holds no number, code or parameters | Int |
| Alpha allow-list (arch §14.4, Plan P2-02) | **T-MSG-03** alpha: a listed number is sent, an unlisted one is `SUPPRESSED` with no request reaching the fake server (OTP and template); pilot with a non-empty `MESSAGING_ALPHA_ALLOWLIST` refuses to start | Int |
| Stage A live-credential guard (arch §14.4, §7.6) | **T-MSG-04** alpha + `whatsapp-cloud` + empty allow-list → process exits 1 naming `messaging.whatsapp-cloud`; with an allow-list it starts | Unit |
| OTP budgets (arch §8.1, AUTH-001 AC 3) | **T-MSG-05** per-number budget follows `CFG-OTP-RATE-LIMIT`; IP, device, prefix budgets refuse at their size; global budget refuses inside `sendAuthCode` with `BUDGET_EXHAUSTED` and raises "OTP budget tripped" once per 15 min; 50 parallel takes on a 10-token budget → exactly 10 pass | Int |
| Circuit breaker (§14.7) | **T-MSG-06** 5 consecutive `PROVIDER` failures → OPEN, no provider call for 30 s (`TestClock`), `FAILED / CIRCUIT_OPEN` rows; HALF_OPEN lets one probe through; success closes; `RECIPIENT` failures never open it | Unit |
| Webhook handshake and signature (§14.8, arch §9.2) | **T-MSG-07** `GET` with the right verify token echoes `hub.challenge`, wrong token → 403; `POST` with a valid `X-Hub-Signature-256` → 200; missing or wrong signature → 401, nothing stored, `webhook.failures` counted | Int |
| **P2-12:** delivery report → failure recorded, no re-route (AUTH-001 AC 2, NOTIF-002) | **T-MSG-08** `failed` status → row `FAILED` with class, one `platform.message.delivery_reported` event, and the fake server saw exactly one send (nothing re-sent); the same status twice → one event; `read` before `delivered` → one DELIVERED event; `failed` after `delivered` ignored | Int |
| Webhook edge cases (§14.8; arch §15 "webhook with database down") | **T-MSG-09** unknown wamid < 2 min old → 503, then accepted after the send commits; older → 200 and dropped; database stopped → 503 | Int |
| Messaging incident on channel failure (arch §14.5, PD-29) | **T-MSG-10** failing send and delivery thresholds each open exactly one incident (`opened_by = SYSTEM`) and alert; a second run opens none; recovery alerts but does not close; below the minimum volume nothing opens; `GET /api/v1/meta` shows `messagingIncident` | Int |
| `SWITCH-OTP-FORCE-SMS` removed (Plan P2-02, PD-59) | **T-MSG-11** migration deletes the row; `SWITCH_KEYS` equals the architecture §7.7 list (test ignores the removal note); T-SW-04 still passes | Unit / Int |
| **P2-12:** OTP send-to-delivery time (NFR-PERF-04 input) | **T-MSG-12** a `delivered` report for an `AUTH` row emits `messaging.otp_delivery_seconds` = `delivered_at − requested_at`; none for notifications | Int |
| NFR-PRIV-02 no phone or code in logs (arch §10.3) | **T-MSG-13** a full send, a provider error and a webhook, with log capture: neither the number, its last 10 digits nor the code appear (except the `console` stdout line in `local`); T-LOG-01 covers `wa_id` and `recipient_id` | Unit |

The PRD Section 4 features this module serves directly are ADMIN-007 and ADMIN-008 (storage and mechanisms; screens are backoffice). Their remaining acceptance criteria are mapped in the backoffice specification.

---

## 14. `messaging` (P2-02)

**Draft in v1.5.** Everything in this section adds detail to the decision record (PD-59, AD-38) and Plan P2-02. Where it needs something the approved documents do not have, it says so and points at an open point (§15).

### 14.1 Scope and boundary

`platform/messaging` owns the **transport** only: it puts a message on WhatsApp and reports what happened to it. It does not decide who gets which message, when, or what happens to a business record when a message fails.

| Owned here (P2-02) | Owned elsewhere |
|---|---|
| The port and its result types (§14.2) | OTP challenge: code generation, hashing, expiry, attempts, supersede, the constant response, resend cooldown, what the screen shows — **access specification** (P2-03); recipient OTP — custody (P6-07) |
| Adapters `console` and `whatsapp-cloud`; the `whatsapp` routes of `apps/fake-providers` (§14.3) | Notification templates (`ntf_template`), what to send per event, opt-in (USER-002), retries `CFG-NOTIF-RETRIES`, dead letters, `ntf_notification` status — **comms specification** (P2-09, NOTIF-001, NOTIF-002) |
| The dispatch record of every message and its delivery status (§14.4) | Recording a failed OTP on the challenge (AUTH-001 acceptance criterion) — access, from the event of §14.8 (see **OP-10**) |
| Alpha allow-list and the live-credential check (§14.5) | |
| OTP budgets and the circuit breaker (§14.6, §14.7) | Per-endpoint rate limits of access and custody (their specifications; kernel `rate-limit`, §7.5) |
| Delivery-report webhook (§14.8) | |
| Channel health, the automatic opening of a messaging incident and its alert (§14.9) | Ops open and close commands and screens — backoffice (P9-03, P9-07); the ops-issued delivery code — custody (arch §8.9) |
| Removal of `SWITCH-OTP-FORCE-SMS` (§14.10) | |

Callers: access (OTP), custody (recipient OTP) and comms (notifications), as arch §6.4 says. comms is a consumer and may call `platform (messaging)` (arch §6.3).

**Not in P2-02:** masked calling. Architecture §6.4 puts its port in `messaging`, but the Plan builds it in **P7-06** after the masked-calling sandbox gate (Plan P7 "Gate", PRD NOTIF-003, INT-05). Its section is added to this spec before P7-06. No SMS adapter (PD-59, AD-38); the port stays channel-neutral so one can be added later by a new PD (decision record Q2).

### 14.2 The port

One injectable service, `Messaging`, used by every caller. Adapters sit behind it and only do transport; the service does everything else (allow-list, breaker, global budget, dispatch record, metrics), so a future SMS adapter gets the same guards without any change to callers.

```ts
type MessageSubject = { type: MessageSubjectType; id: string };   // e.g. { type: 'idn_otp_challenge', id }
type Language = 'en' | 'hi';                                      // PRD NOTIF-001: English and Hindi

interface Messaging {
  /** One-time code by the WhatsApp authentication template (copy-code button). */
  sendAuthCode(input: { to: E164; code: string; language: Language; subject: MessageSubject }): Promise<SendResult>;
  /** Any other approved template (comms). `template` is the provider template name from ntf_template. */
  sendTemplate(input: {
    to: E164; template: string; language: Language;
    bodyParams: readonly string[]; urlButtonParam?: string;   // e.g. the recipient-link path suffix
    subject: MessageSubject;
  }): Promise<SendResult>;
}

type SendResult =
  | { ok: true; messageId: string; providerMessageId: string }          // accepted by the provider (SENT)
  | { ok: false; messageId: string | null; failure: MessageFailure };   // nothing was delivered
```

| Rule | Detail |
|---|---|
| `to` | E.164 string, already normalised by the caller (`packages/contracts/src/phone.ts`). The service never stores it (§14.4) |
| `subject` | Which business record the message is for. Comes back on the delivery event (§14.8), so the caller can update its own row. Types: `idn_otp_challenge`, `cur_recipient_otp`, `ntf_notification` |
| `messageId` | Id of the dispatch row (§14.4). `null` only when no row was written (global budget refused) |
| `providerMessageId` | WhatsApp message id (`wamid…`) from Graph API; `console:<uuid>` from the console adapter. comms stores it in `ntf_notification.provider_message_id` (schema §8.5) |
| Failures (`MessageFailure`) | `SUPPRESSED_ALPHA` (not on the alpha allow-list, §14.5), `BUDGET_EXHAUSTED` (global OTP budget, §14.6), `CIRCUIT_OPEN` (§14.7), `RECIPIENT` (provider refused this number), `PROVIDER` (timeout, 5xx, throttling), `CONFIGURATION` (bad token, unknown template, permission) |
| No exceptions for provider problems | Every provider outcome is a result. Exceptions are only programming errors (invalid input) |
| Transactions | Never called inside a business transaction: OTP after commit (schema §3.1 "send code (after commit, via platform messaging)"), notifications from comms jobs (NOTIF-001 "after the business transaction commits"). The service writes its own rows in its own short transactions (§14.4) |
| No retry inside the call | One provider attempt per call. Timeout 5 s for `sendAuthCode`, 10 s for `sendTemplate` [PROPOSED]. The user resends after `CFG-OTP-RESEND-COOLDOWN` (AUTH-001); comms retries through its jobs (`CFG-NOTIF-RETRIES`, NOTIF-002) |
| No re-routing | A failure is returned or reported; the service never tries another channel (AD-38) |
| Content | The service never stores or logs `code`, `bodyParams` or `urlButtonParam`. BR-42 (no handover codes in messages) is the caller's rule; comms enforces it |

The decision record §5 names `ConsoleOtpAdapter` and `WhatsAppCloudOtpAdapter`. Because one adapter carries both OTP and notifications, the classes are `ConsoleMessagingAdapter` and `WhatsAppCloudMessagingAdapter`; behaviour is as the record says.

### 14.3 Adapters and the fake-provider server

Adapter interface (internal to the kernel): `deliverAuthCode(to, code, language)` and `deliverTemplate(to, template, language, params)` → `{ accepted: true, providerMessageId } | { accepted: false, failure, providerErrorCode? }`, plus a `LiveCredentialCheck` (§7.6). Chosen at start by `MESSAGING_ADAPTER` (§14.12).

| Adapter | Where | Behaviour |
|---|---|---|
| `console` | `APP_ENV` `local` and `ci` only. The env check refuses it anywhere else, so it can never run in dev, staging or production (decision record §5: "local/test") | Sends nothing. Keeps the last 100 messages in memory (`sent()`, for tests). In `local` it writes one line per message straight to stdout, **outside pino** (the redaction of §9.1 would hide the code): `[console-messaging] ****1234 LOGIN code 123456`. In `ci` it prints nothing. It marks the dispatch row SENT and then DELIVERED at once and emits the delivery event (§14.8), so local flows behave like production |
| `whatsapp-cloud` | dev, staging and production; also `ci` integration tests against the fake-provider server | `POST {WHATSAPP_GRAPH_URL}/{version}/{WHATSAPP_PHONE_NUMBER_ID}/messages` with `Authorization: Bearer {WHATSAPP_API_KEY}`, native `fetch` with the timeout of §14.2 (TRD §3.6: thin HTTP client, no vendor SDK). Body `{ messaging_product: "whatsapp", to: <E.164 without "+">, type: "template", template: { name, language: { code }, components } }`. Graph API version is a constant in the adapter, changed only by a reviewed PR |
| — authentication template | | Category AUTHENTICATION with copy-code button, `en` and `hi` (decision record §5). Components: one body parameter (the code) and one `button` component (`sub_type: "url"`, `index: "0"`) with the code. Template names: **OP-16** |
| — other templates | | Name and language from the caller; body parameters in order; optional URL-button parameter |
| — result | | 200 with `messages[0].id` → accepted. Otherwise classified from the HTTP status and the Graph error code: network error, timeout, 5xx, 429 or throttling codes (e.g. `130429`) → `PROVIDER`; 401/403, expired or invalid token (`190`), unknown or unapproved template → `CONFIGURATION`; a refused recipient → `RECIPIENT`. The full code map lives in the adapter, covered by recorded-response contract tests (TRD §3.6). A number without WhatsApp is usually accepted first and reported `failed` later on the webhook (§14.8) |

**Fake-provider server (`apps/fake-providers`, P1-03).** It already records every `/<provider>/…` request and answers a canned success, and its header comment says each adapter task adds realistic responses there. P2-02 adds, for provider `whatsapp`:

- `POST /whatsapp/<version>/<phone-number-id>/messages` → a Graph-shaped 200 (`messaging_product`, `contacts`, `messages: [{ id: "wamid.fake_<seq>" }]`). The request is still recorded, so tests and local E2E read the code from `GET /__requests?provider=whatsapp`.
- `POST /__whatsapp/next-responses` → queue the next responses (HTTP status + Graph error body), for breaker and classification tests.
- Tests build signed delivery webhooks with one shared test helper (Meta's body shape, `X-Hub-Signature-256` with the test `WHATSAPP_APP_SECRET`).

The fake server never runs outside local and ci (its own header comment; arch §14.2 "local → fakes"). Dev and staging use the Meta test number (Plan prerequisites; decision record §5 "Meta test number with up to 5 verified recipient phones in staging").

### 14.4 Dispatch record (`plt_message_dispatch`, see **OP-9**)

The approved schema has a place for the provider message id of notifications (`ntf_notification.provider_message_id`, status `QUEUED, SENT, DELIVERED, FAILED, DEAD`, schema §8.5) but none for OTP messages (`idn_otp_challenge`, schema §5.5; `cur_recipient_otp`, schema §8.1), and no kernel table that maps a WhatsApp message id back to the record it was sent for. Plan P2-02 asks the webhook to "store + outbox", and P2-12 asks for the OTP send-to-delivery time. This needs one new kernel table (**OP-9**). Proposed shape (std columns as schema §1.2):

| Column | Type | Notes |
|---|---|---|
| `kind` | `text NOT NULL` | CHECK `AUTH, NOTIFICATION` |
| `subject_type` | `text NOT NULL` | CHECK `idn_otp_challenge, cur_recipient_otp, ntf_notification` |
| `subject_id` | `uuid NOT NULL` | No FK (kernel, arch §11.3) |
| `channel` | `text NOT NULL` | CHECK `WHATSAPP` (same rule as `idn_otp_challenge.channel`: the column stays so a channel can be added later) |
| `adapter` | `text NOT NULL` | CHECK `console, whatsapp-cloud` |
| `template` | `text NOT NULL` | Provider template name. Never the parameters |
| `language` | `text NOT NULL` | CHECK `en, hi` |
| `status` | `text NOT NULL` | CHECK `REQUESTED, SENT, DELIVERED, READ, FAILED, SUPPRESSED` |
| `failure_class` | `text NULL` | CHECK `RECIPIENT, PROVIDER, CONFIGURATION, CIRCUIT_OPEN`; set only with `FAILED` |
| `provider_error_code` | `integer NULL` | Graph error code, when given |
| `provider_message_id` | `text NULL` | UNIQUE |
| `requested_at` | `timestamptz NOT NULL` | When the service was called |
| `sent_at`, `delivered_at`, `read_at`, `failed_at` | `timestamptz NULL` | Webhook times are the provider's `timestamp` |

Indexes: UNIQUE `(provider_message_id)`; `(requested_at)` for channel health and the purge; `(subject_type, subject_id)`. `CHECK ((status = 'FAILED') = (failure_class IS NOT NULL))`.

**Not stored:** the phone number (no `to`, no HMAC), the code, parameters, message body, webhook bodies. The row says only that a message of a template was sent for a record.

| Step | Transaction |
|---|---|
| 1 | Allow-list check (§14.5). Not listed → insert the row as `SUPPRESSED`, return `SUPPRESSED_ALPHA` |
| 2 | `sendAuthCode` only: take the global OTP budget (§14.6). Refused → return `BUDGET_EXHAUSTED`, no row |
| 3 | Breaker open (§14.7) → insert the row as `FAILED / CIRCUIT_OPEN`, return `CIRCUIT_OPEN` |
| 4 | Insert the row as `REQUESTED` and **commit** before calling the provider, so a crash during the call leaves a trace |
| 5 | Provider call (no transaction open) |
| 6 | Update to `SENT` with `provider_message_id`, or to `FAILED` with the class, in one statement guarded by `status = 'REQUESTED'` (a fast webhook may already have moved the row, §14.8) |

Grants (§2.2): `api_rw` and `worker_rw` SELECT, INSERT, UPDATE; `worker_rw` also DELETE, because `platform.cleanup` purges rows with `requested_at` older than **30 days** [PROPOSED; same as `idn_otp_challenge`, schema §10]. Rows are written only in their own short transactions that lock nothing else, so the table takes no rank in the canonical lock order (as `plt_sweep_lease`, arch §7.2).

### 14.5 Alpha allow-list and live credentials (arch §14.4, G-8)

**Allow-list.** Architecture §14.4: "Recipient messages go only to allow-listed staff numbers"; Plan P2-02: "in `APP_STAGE=alpha` messages go only to allow-listed staff numbers". No document says where the list lives (**OP-14**). Proposed:

- Environment variable `MESSAGING_ALPHA_ALLOWLIST`: comma-separated E.164 numbers, a secret like the other variables (TRD §3.5). At start each number is normalised and turned into `crypto.blindIndex(PHONE, …)`; the plain list is not kept.
- When `APP_STAGE = alpha`, every send (OTP and notification, every caller) to a number whose HMAC is not in the list is **not sent**: the row is `SUPPRESSED`, the result is `SUPPRESSED_ALPHA`, one info log line with the dispatch id. Callers treat it like a sent message; for OTP the response is unchanged anyway (AUTH-001 constant response).
- It applies to `whatsapp-cloud`. The `console` adapter delivers to nobody, so it is not filtered (local and ci tests can use any number).
- In `APP_STAGE = pilot` the variable must be empty; the env check refuses to start otherwise, so a leftover list can never silence production.

**Live credentials.** The kernel already refuses to start in alpha when any adapter's `isLiveCredential` is true (§7.6, `apps/api/src/platform/stage/stage.ts`; a check that throws counts as live). Meta access tokens carry no test or live marker, and the Meta test number uses an ordinary token, so "live" cannot be read from the key (**OP-15**). Proposed rule for `messaging.whatsapp-cloud`: `isLiveCredential` is **true when `APP_STAGE = alpha` and `MESSAGING_ALPHA_ALLOWLIST` is empty**. With a non-empty allow-list nothing can reach a number outside the staff list, which is what the guard protects. `console` never reports live. Startup in alpha with `whatsapp-cloud` and no allow-list therefore exits 1 naming `messaging.whatsapp-cloud` (test T-STG-01 pattern).

### 14.6 OTP budgets (arch §8.1, §10.4; schema §3.1)

Architecture §8.1: budgets "per number, per IP, per device, per number prefix per day, and a global daily budget"; "an exhausted budget stops sending (circuit breaker), shows the generic message, and alerts ops". Schema §3.1 takes them **before** the challenge is created. All use the kernel token bucket (§7.5): one upsert each, in its own short transaction, keys built only from HMACs (schema §8.6, `otp:phone:<hmac>`).

| Budget | Bucket key | Size | Taken by |
|---|---|---|---|
| Per number | `otp:phone:<blindIndex(PHONE)>` | `CFG-OTP-RATE-LIMIT` (`{ max: 5, windowMinutes: 60 }`, PROPOSED in PRD Appendix A): capacity `max`, refill `max / (windowMinutes × 60)` per second | `messaging.otpBudget.take()` |
| Per IP | `otp:ip:<blindIndex(RATE_LIMIT, ip)>` | 60 per hour [PROPOSED, **OP-11**; mobile carriers put many users behind one IP, and the WAF is the first line] | `messaging.otpBudget.take()` |
| Per device | `otp:device:<device hash>` (access computes it from its `gp_did` cookie, access spec §4.6; schema §5.5 `device_hash`) | 10 per hour [PROPOSED, **OP-11**] | `messaging.otpBudget.take()` |
| Per number prefix per day | `otp:prefix:<blindIndex(RATE_LIMIT, first 5 digits of the national number)>` | 200 per day [PROPOSED, **OP-11**] | `messaging.otpBudget.take()` |
| Global per day | `otp:global` | 3 000 per day in pilot, 300 in alpha [PROPOSED, **OP-11**] | inside `sendAuthCode` (step 2 of §14.4), so no caller can bypass it |

- `messaging.otpBudget.take({ phone, ipHmac?, deviceHash? })` takes the buckets in the table's order and stops at the first refusal; it returns `{ ok: true }` or `{ ok: false, scope, retryAfterSeconds }`. Tokens taken before a refusal stay taken (fail-safe). Callers (access P2-03, custody P6-07) call it before they create a challenge and map a refusal to their own generic response (AUTH-001: "no code is sent and the same generic message is shown"); the response itself is the access specification's.
- Budgets apply to `sendAuthCode` only. Notifications have no OTP budget (comms has its own caps, e.g. `CFG-MATCH-ALERT-MAX-PER-DAY`).
- **Budget tripped** = the global bucket refuses. That is the circuit breaker of arch §8.1: every OTP send stops until the bucket refills, `sendAuthCode` returns `BUDGET_EXHAUSTED`, and the alert "OTP budget tripped" (arch §14.5) fires, at most every 15 min. Refusals of the other budgets are counted in a metric and do not alert.

### 14.7 Circuit breaker on provider failures

PRD Section 8 (integrations, "Security for all integrations") asks for "circuit breaking on repeated failure"; Plan P2-02 lists a circuit breaker. This is separate from the budget stop of §14.6.

| State | Rule [numbers PROPOSED, **OP-12**] |
|---|---|
| CLOSED | Normal. **5 consecutive** results of class `PROVIDER` or `CONFIGURATION` → OPEN. A success resets the count. `RECIPIENT` failures neither count nor reset it (one person without WhatsApp must not stop everyone) |
| OPEN | For **30 s** no provider call is made: each send records `FAILED / CIRCUIT_OPEN` and returns `CIRCUIT_OPEN`. Then HALF_OPEN |
| HALF_OPEN | One send is let through; others still get `CIRCUIT_OPEN`. Accepted → CLOSED; failed → OPEN again |

- State is **per process and per adapter**, in memory. Every API and worker instance finds a broken provider on its own within a few calls; no shared state or extra table is needed.
- When open, callers behave as for any failure: access shows "We could not send a code right now" and the user may resend after the cooldown (AUTH-001); comms retries through its jobs and dead-letters after `CFG-NOTIF-RETRIES` (NOTIF-002). Nothing is re-routed.
- The breaker does not open a messaging incident by itself; channel health does (§14.9), and `CIRCUIT_OPEN` rows count there as channel failures.

### 14.8 Delivery-report webhook

| Item | Detail |
|---|---|
| Path | `api.<domain>/api/v1/webhooks/whatsapp`. Architecture §9.2 puts provider callbacks at `api.<domain>/api/v1/webhooks/{provider}` and TRD §3.4 captures the raw body on `/api/v1/webhooks/*`; the decision record §5 writes `/webhooks/whatsapp` and Plan P2-02 `POST /webhooks/{provider}`. This spec uses the architecture path (**OP-8**) |
| Auth | `@Public()` (§7.4: allowed for webhook routes, which verify their own signature); `@IdempotencyExempt('provider webhook')` (§4.1). No `Idempotency-Key`; duplicates are handled as below |
| `GET` (subscription handshake) | Query `hub.mode`, `hub.verify_token`, `hub.challenge`. If `hub.mode = subscribe` and `hub.verify_token` equals `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (`crypto.safeEqual`) → `200 text/plain` with `hub.challenge` echoed (at most 100 characters). Otherwise `403 FORBIDDEN` |
| `POST` signature | Header `X-Hub-Signature-256: sha256=<hex>` = HMAC-SHA256 of the **raw body** with `WHATSAPP_APP_SECRET`, compared with `crypto.safeEqual`. Missing or wrong → `401 UNAUTHENTICATED`, nothing parsed or stored, warn log without the body, `webhook.failures` metric (`reason = signature`) |
| `POST` body | Zod-parsed. Only `entry[].changes[].value.statuses[]` is used: `id` (wamid), `status`, `timestamp`, `errors[].code`. Inbound user messages (`value.messages`) and every other field (`recipient_id`, pricing, conversation) are ignored and never stored or logged. A body that fails the schema after a valid signature → `200` (Meta must not retry it), `webhook.failures` (`reason = parse`) |
| Status mapping | `sent` → `SENT`, `delivered` → `DELIVERED`, `read` → `READ` (also sets `delivered_at` if still empty), `failed` → `FAILED` with the class from the error code (§14.3). Other values are ignored |
| What is stored | One conditional `UPDATE plt_message_dispatch … WHERE provider_message_id = $1` per status, in one `db.tx` with its outbox event. Order: `REQUESTED < SENT < DELIVERED < READ`; a status is applied only if it moves the row forward. `FAILED` is applied only from `REQUESTED` or `SENT`; a `failed` after `DELIVERED` is ignored and logged |
| Idempotency | The conditional update **is** the deduplication: a repeated or late status changes no row and emits nothing. Out-of-order statuses (`read` before `delivered`) end in the same row |
| Event | When a row **first** reaches `DELIVERED` (directly or through `READ`) or `FAILED`, emit `platform.message.delivery_reported` `{ messageId, providerMessageId, subjectType, subjectId, status, failureClass }` (status `DELIVERED` or `FAILED`; `failureClass` null unless failed; `providerMessageId` lets a caller that sends several attempts for one subject, such as comms, ignore a report for an older attempt). Ids and facts only (§5.1 payload rule, T-EVT-01). Subscribers: access (failed OTP on the challenge, **OP-10**), custody (recipient OTP, P6-07), comms (`ntf_notification.status`, P2-09) — their handlers are in their specifications. Layer rule: modules may subscribe to the kernel's events (arch §6.3) |
| Failure handling | A failed delivery is recorded and reported, never re-sent on another channel (AD-38; PRD AUTH-001 AC "no SMS is sent"). The user-facing text ("couldn't deliver — check WhatsApp on this number", decision record §5) belongs to access and the web app |
| Unknown message id | The provider can report before step 6 of §14.4 commits. If no row matches and the status `timestamp` is less than 2 min old → `503` so Meta delivers it again; older → `200` and dropped (debug log with the wamid only) |
| Database down | `503 SERVICE_UNAVAILABLE`; Meta delivers again (arch §15 "webhook with database down (503)") |
| Response | `200` with an empty body after the transaction commits. Body limit 1 MB. No app-level rate limit (WAF, as §9.4) |

### 14.9 Channel health and the messaging incident (arch §8.9, §14.5; PRD PD-29)

Architecture §14.5 alerts on "the WhatsApp channel failing (also opens the PD-29 messaging incident)"; §8.9 says it is opened "when health checks or delivery reports show WhatsApp failing, or by ops; closed by ops". The documents give no measure, so this spec defines it (**OP-12**).

Worker cron job **`platform.messaging-health`**, every minute, `stately` singleton (§5.4). It reads `plt_message_dispatch` rows of adapter `whatsapp-cloud`, excluding `SUPPRESSED`:

| Signal | Failing when [PROPOSED, **OP-12**] |
|---|---|
| Send failures | In the last 10 min at least **10** messages were requested and **≥ 50 %** of them are `FAILED` with class `PROVIDER`, `CONFIGURATION` or `CIRCUIT_OPEN` |
| Delivery reports | Of the messages sent 5–15 min ago, at least **10**, and **< 20 %** reached `DELIVERED` or `READ` |

`RECIPIENT` failures never count. With less traffic than these minimums the job decides nothing; ops can still open an incident by hand.

| Event | Action |
|---|---|
| Failing, no incident open | `messagingIncidents.open(cause, 'SYSTEM')` (§6.5; no-op if one is open) and the alert "WhatsApp channel failing — messaging incident opened" (Sentry in the interim, §9.3; SNS later, arch §14.5) |
| Still failing | Alert repeated at most every 15 min |
| No longer failing while an incident is open | One alert "WhatsApp channel looks healthy again — close the incident when confirmed". The job **never closes** an incident: closing is an ops command (arch §6.4, §8.9; backoffice P9-03) |
| `CONFIGURATION` failure (token, template) | Alert at once, whatever the counts: nothing will be delivered until someone fixes it |

The incident's `cause` value is `BOTH_CHANNELS_FAILING` in schema §8.6 and contracts, a name from before PD-59 (**OP-13**).

**Status message on login** (PRD R-08, decision record R3: "status message on login"). `GET /api/v1/meta` (§7.6, §9.4) adds `messagingIncident: boolean`, read through a cache of at most 30 s. The web login page shows the message from it; the copy is the access/web specification's.

### 14.10 Removal of `SWITCH-OTP-FORCE-SMS` (Plan P2-02)

| Where | Change |
|---|---|
| `packages/contracts/src/switches.ts` | Remove `'SWITCH-OTP-FORCE-SMS'` from `SWITCH_KEYS` and the header comment about it. `switch.state` metrics (`apps/api/src/platform/jobs/job-metrics.ts`) follow `SWITCH_KEYS` and need no change |
| New migration `…_remove_switch_otp_force_sms` | `DELETE FROM app.plt_switch WHERE key = 'SWITCH-OTP-FORCE-SMS' AND scope_id IS NULL;` (runs as `owner`, §2.1). The seed migration `20261210130000_seed_switches` is **not** edited: applied migrations never change. `plt_switch_change` rows for the key, if any, stay as history (append-only, §2.3) |
| `packages/contracts/test/switches.test.ts` | It compares `SWITCH_KEYS` with every backticked `SWITCH-*` on the architecture §7.7 line "- Keys (in `packages/contracts`)…". That line also carries "(`SWITCH-OTP-FORCE-SMS` was removed by PD-59.)", so after the removal the test would fail. P2-02 makes the test read only the list before that note. Contracts and architecture §7.7 then agree without a document change |
| `apps/api/test/platform/switches.test.ts` (T-SW-04 "all switches seeded ON") | Reads `SWITCH_KEYS`; still passes, and now also proves the row is gone |
| Web messages | No web message names the switch. `apps/web/messages/en.json` `codeHint` still says "SMS code"; P2-02 changes it to WhatsApp (PD-59) |
| `.env.example` | The comment "Added by the tasks that use them: … `SMS_*` …" drops `SMS_*`. `SMS_API_KEY` and `SMS_DLT_ENTITY_ID` (decision record §5 "remove") were never added to `packages/contracts/src/env.ts`, so there is no code to remove |

### 14.11 Logging, privacy and metrics

**Logs (arch §10.3; §9.1).**
- No phone number and no code in any log line, Sentry event or metric. Lines name the dispatch id, `subjectType`/`subjectId`, adapter, template and outcome. The only exception is the `console` adapter's stdout line in `local` (§14.3).
- The adapter never logs Graph request or response bodies: requests hold the number and the code, responses hold `contacts[].input` and `wa_id`. Errors are logged with HTTP status, Graph error code and class only.
- The webhook never logs its body (it holds `recipient_id`, the number).
- The redaction list (§9.1) also gets `*.wa_id` and `*.recipient_id`; T-LOG-01 is extended with them.
- `MESSAGING_ALPHA_ALLOWLIST`, `WHATSAPP_API_KEY`, `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN` are never logged; env errors name the variable, not the value (`parseEnv`).

**Metrics** (EMF, §9.3; the arch §14.5 list names "provider errors per adapter; webhook failures; OTP budget use; notification failure rate"):

| Metric | Dimensions | Source |
|---|---|---|
| `messaging.sends` | adapter, kind, outcome (`SENT`, `SUPPRESSED`, failure) | every call |
| `messaging.provider_errors` | adapter, failure class | every provider failure |
| `messaging.delivery_reports` | status | webhook |
| `messaging.otp_delivery_seconds` | adapter | when an `AUTH` row first reaches `DELIVERED`: `delivered_at − requested_at`. Input to NFR-PERF-04 ("OTP delivered within 30 s for 95 %"), recorded from P2 (Plan P2-12), checked in P10-03 and on live WhatsApp in P11-02 |
| `messaging.otp_budget_refusals` | scope (`phone`, `ip`, `device`, `prefix`, `global`) | §14.6 |
| `messaging.circuit_open` | adapter | 1 while a process's breaker is OPEN (every 60 s) |
| `messaging.incident_open` | — | 1 while a `plt_messaging_incident` row is open (every 60 s) |
| `webhook.failures` | provider, reason (`signature`, `parse`) | §14.8 |

**Alerts** (interim Sentry, §9.3; each at most every 15 min): WhatsApp channel failing / incident opened (§14.9); OTP budget tripped (§14.6); `CONFIGURATION` failure (§14.9); more than 10 webhook signature failures in 15 min [PROPOSED].

### 14.12 Environment variables

Added to the env schema and `.env.example` (P1-04 rules: Zod at start, names not values in errors). In `local` and `ci`, `.env.example` gives fixed fake values, which the env check refuses anywhere else (as for the crypto keys, §7.1).

| Variable | Processes | Rule |
|---|---|---|
| `MESSAGING_ADAPTER` | api, worker | `console` or `whatsapp-cloud`. Default `console` in `local` and `ci`; must be `whatsapp-cloud` in dev, staging and production |
| `WHATSAPP_API_KEY` | api, worker | System-user permanent token (decision record §5). Required when the adapter is `whatsapp-cloud` |
| `WHATSAPP_PHONE_NUMBER_ID` | api, worker | Required with `whatsapp-cloud` |
| `WHATSAPP_WABA_ID` | api, worker | Required with `whatsapp-cloud` (decision record §5). Not used for sending; kept for template management |
| `WHATSAPP_APP_SECRET` | api | Webhook signature (§14.8). Required with `whatsapp-cloud` |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | api | Subscription handshake (§14.8). Required with `whatsapp-cloud`; at least 32 characters |
| `WHATSAPP_GRAPH_URL` | api, worker | Optional; default `https://graph.facebook.com`. In `local` and `ci` it points at the fake server (`http://127.0.0.1:4010/whatsapp`); outside them it must be the default |
| `MESSAGING_ALPHA_ALLOWLIST` | api, worker | §14.5 (**OP-14**). Must be empty in `pilot` |

Removed by PD-59 (decision record §5): `SMS_API_KEY`, `SMS_DLT_ENTITY_ID` — never added (§14.10).

### 14.13 New names for `packages/contracts`

| Kind | Name |
|---|---|
| Event | `platform.message.delivery_reported` (§14.8) |
| States and values | `MESSAGE_KINDS` (`AUTH`, `NOTIFICATION`); `MESSAGE_SUBJECT_TYPES` (`idn_otp_challenge`, `cur_recipient_otp`, `ntf_notification`); `MESSAGE_STATUSES` (`REQUESTED`, `SENT`, `DELIVERED`, `READ`, `FAILED`, `SUPPRESSED`); `MESSAGE_FAILURES` (`SUPPRESSED_ALPHA`, `BUDGET_EXHAUSTED`, `CIRCUIT_OPEN`, `RECIPIENT`, `PROVIDER`, `CONFIGURATION`); `MESSAGING_ADAPTERS` (`console`, `whatsapp-cloud`) |
| Rate limits (`rate-limits.ts`) | `OTP_BUDGETS` for IP, device, prefix and global (**OP-11**); the per-number budget reads `CFG-OTP-RATE-LIMIT` |
| Constants | Authentication template names per language (**OP-16**); breaker and channel-health thresholds (**OP-12**) |
| Messaging-incident cause | `WHATSAPP_FAILING` replacing `BOTH_CHANNELS_FAILING` if **OP-13** is accepted |
| Environment variables | as §14.12 |
| Removed | `SWITCH-OTP-FORCE-SMS` (§14.10) |
| Error codes | None. No new HTTP error code: the webhook uses `UNAUTHENTICATED`, `FORBIDDEN` and `SERVICE_UNAVAILABLE` (§3.4); send failures are results, not HTTP errors |
| Config keys | None (see **OP-11**) |

---

## 15. Open points for approval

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
| **OP-8** | Webhook path differs between documents: architecture §9.2 `api.<domain>/api/v1/webhooks/{provider}` and TRD §3.4 raw body on `/api/v1/webhooks/*`; decision record §5 `/webhooks/whatsapp`; Plan P2-02 `POST /webhooks/{provider}` (and the handshake needs a `GET`) | Accept: `GET` and `POST` `api.<domain>/api/v1/webhooks/whatsapp` (§14.8), the architecture form. **Doc change:** Plan P2-02 wording to `GET`/`POST /api/v1/webhooks/whatsapp`; decision-record §5 note in its next revision |
| **OP-9** | No table maps a WhatsApp message id to the OTP or notification it was sent for, or keeps OTP delivery status and times; Plan P2-02 asks the webhook to "store + outbox" and P2-12 needs send-to-delivery time | Accept: new kernel table `plt_message_dispatch` (std) as §14.4, no personal data, purged after 30 days by `platform.cleanup` with `DELETE` for `worker_rw`. **Doc change:** schema §8.6 (table), §10 (retention), §12 (grant); architecture §6.1 L0 table list |
| **OP-10** | PRD AUTH-001 AC: "the failure is recorded on the challenge", but `idn_otp_challenge` (schema §5.5) and `cur_recipient_otp` (schema §8.1) have no column for it | Accept: access (and custody in P6-07) record it from `platform.message.delivery_reported`; column `delivery_failed_at timestamptz NULL` on both tables (access specification OP-5 agrees; delivery times stay in `plt_message_dispatch`, and the OTP delivery-time metric is emitted here, §14.11). **Doc change:** schema §5.5 and §8.1 (one column each) |
| **OP-11** | Architecture §8.1 names budgets per IP, per device, per number prefix per day and a global daily budget; only the per-number one has a value (`CFG-OTP-RATE-LIMIT`) | Accept: constants in `packages/contracts` (`OTP_BUDGETS`), [PROPOSED]: IP 60/h, device 10/h, prefix (first 5 national digits) 200/day, global 3 000/day in pilot and 300/day in alpha. No new `CFG-*` key (same approach as OP-6); tune before Stage P. If ops must change them without a release, add `CFG-*` keys to PRD Appendix A instead |
| **OP-12** | No document defines when "the WhatsApp channel is failing" (arch §8.9, §14.5) or the breaker numbers (PRD Section 8 "circuit breaking on repeated failure") | Accept the [PROPOSED] values of §14.7 and §14.9 as contracts constants: breaker opens after 5 consecutive provider/configuration failures for 30 s; channel failing at ≥ 10 sends in 10 min with ≥ 50 % channel failures, or ≥ 10 sends 5–15 min old with < 20 % delivered. No doc change (detail); review after Stage A |
| **OP-13** | `plt_messaging_incident.cause` CHECK `BOTH_CHANNELS_FAILING` (schema §8.6; contracts `MESSAGING_INCIDENT_CAUSES`) still names two channels after PD-59 | Accept: rename to `WHATSAPP_FAILING` in P2-02 (migration replaces the CHECK and updates any row; contracts and `messaging-incidents.ts` defaults follow). **Doc change:** schema §8.6, this spec §2.5 |
| **OP-14** | Architecture §14.4 and Plan P2-02 allow-list "staff numbers" in alpha, but no document says where the list lives; the kernel may not read access tables (`idn_staff_user`) | Accept: secret environment variable `MESSAGING_ALPHA_ALLOWLIST` (E.164 list, held as phone HMACs at start), applied to `whatsapp-cloud`, refused non-empty in pilot (§14.5). No doc change (detail) |
| **OP-15** | Architecture §14.4 / §7.6 refuse "live credentials" in alpha, but Meta tokens have no test or live marker (the test number uses an ordinary token) | Accept: `messaging.whatsapp-cloud` reports live in alpha exactly when `MESSAGING_ALPHA_ALLOWLIST` is empty (§14.5). **Doc change:** one sentence in architecture §14.4 ("for WhatsApp, the allow-list is the guard") |
| **OP-16** | The decision record fixes the authentication template (copy-code button, `en` + `hi`) but no document names it | Accept: one constant per language in contracts, equal to the Meta-approved template name, set when the templates are submitted (Plan: templates approved by P11; test number from P2). No doc change |
| **OP-17** | Wording from before PD-59 is left in approved documents: "dual messaging outage" / "both OTP channels" in architecture §9.3 step 7, §14.7 drills, §15 failure paths, §0.3 and §1 rows for PD-29; PRD §3.5 permission row, SUP-002 and §12.5 item 6 (review history in Appendix F stays as written); App Flow §11.2 ("when both OTP channels fail"); Plan P9-03 test ("both OTP channels down"), P10-05, P11-04 | Accept: wording-only fix ("WhatsApp messaging outage", "WhatsApp channel down") in the next revision of each document; behaviour unchanged. P9-03's test then reads "WhatsApp channel down → incident open → …" |

---

## 16. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 10 Dec 2026 | First draft for product-owner review |
| 1.0 | 10 Dec 2026 | **Approved by the product owner**; OP-1 … OP-7 accepted as recommended |
| 1.1 | 10 Dec 2026 | **Approved with the P1-15 pull request.** Details found while building: after-rollback hooks re-lock the rows they write (§4.2, P1-08); `@Staff(command)` and refusal of undecorated routes (§7.4, P1-14); `app.plt_default_partition_rows` for the DEFAULT-partition alert (§5.7, P1-14); `platform.file.verified`, the `verifyUpload` result and `storage:setup` (§5.6, §8, P1-15) |
| 1.2 | 10 Dec 2026 | **Approved with the P1-16 pull request.** Observability details found while building P1-16 (§9): pino behind a kernel Nest logger adapter instead of `nestjs-pino`; Sentry 11 `dataCollection` instead of `sendDefaultPii`; `LOG_LEVEL`, `SENTRY_RELEASE`; redaction also of `…token` / `…secret` / `…password` fields; request log line and metric dimensions; jobs run under their event's request id; `X-Powered-By` removed; readiness probe limits |
| **1.3** | 10 Dec 2026 | **Approved with the P1-17 pull request.** `platform.orphan-check` (§5.7): checks run in `READ ONLY` transactions, alert content, a failing check does not stop the others; the kernel's own references are registered with the tasks that create their target tables. `platform.cleanup`: unrelayed outbox rows are never purged |
| 1.4 Draft | 11 Dec 2026 | PD-59 / architecture AD-38 (`docs/approved/technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0): `messaging` adapters are WhatsApp and masked calling, and the incident opens when the WhatsApp channel fails; `SWITCH-OTP-FORCE-SMS` removed; its code removal is in Plan P2-02 |
| **1.4** | 11 Dec 2026 | **Approved by the product owner** (together with PRD v2.5, Architecture v1.6, Schema v1.3, App Flow v1.2, Implementation Plan v1.4 and platform specification v1.4: WhatsApp-only messaging, PD-59) |
| 1.5 Draft | 11 Dec 2026 | For Plan P2-02: new §14 `messaging` (port, `console` and `whatsapp-cloud` adapters, fake-provider routes, dispatch record, alpha allow-list and live-credential rule, OTP budgets, circuit breaker, delivery webhook, channel health and automatic messaging incident, `SWITCH-OTP-FORCE-SMS` removal, logging and metrics, environment variables, new contracts names); tests T-MSG-01 … T-MSG-13 (§11); open points OP-8 … OP-17. Open points and Change log renumbered §15 and §16 (§12, §13 left unused); §1.2 points to §14. §0–§11 unchanged |
| **1.5** | 11 Dec 2026 | **Approved by the product owner** together with the `access` 1.0 and `comms` 1.0 specifications; OP-8 … OP-17 accepted as recommended. Folded in from the accepted points of those specifications: grant rule rows for `plt_message_dispatch`, `usr_saved_recipient` and `ntf_notification` (§2.2); blind-index kind `SESSION` (§7.1); `@StaffSession()` and public access auth routes (§7.4); IP budget 60/h and `providerMessageId` on the delivery event (§14.6, §14.8) |
| **1.6** | 12 Dec 2026 | **Approved with the P2-03 pull request.** `idempotency.runExempt` (§4.2): the after-rollback hooks for idempotency-exempt routes that count attempts, as access specification §4.2 requires ("the kernel's savepoint is used the same way") |
| **1.7** | 12 Dec 2026 | **Approved with the P2-05 pull request** (access specification §6.5, OP-15): §7.2 the `ApprovalStore` methods (`getForUpdate(id, now)` with EXPIRED on read, `markExecuted`, `markRejected`), `ApprovalsModule.forRoot({ storeClass })`, `approvals.reject`, `AUTHZ_DENIED` for a refused approver; §5.7 the orphan checks registered in P2-05 |
| **1.8** | 12 Dec 2026 | **Approved with the P2-09 pull request** (comms specification §5.4): §3.1 `db.detached(fn)` |
| **1.9** | 13 Dec 2026 | **Approved with the P3-01 pull request** (network specification OP-7, shipments specification OP-11): §2.2 grant rule rows for `rte_trip_stop` and `shp_shipment` |
| **1.10** | 14 Dec 2026 | **Approved with the P3-04 pull request** (network specification OP-3): §8 file purpose `ticket` (JPEG/WebP/PDF, 10 MB; PDF recognised from its first bytes) in the private buckets `ticket` and `ticket-replica`, fixed names created by `storage:setup` (no new environment variables); `vehicle_document` follows with P3-05 |
| **1.11** | 28 Dec 2026 | **Approved with the P3-05 pull request** (network specification OP-3): §8 file purpose `vehicle_document` (JPEG/WebP/PDF, 10 MB) in the private buckets `vehicle-document` and `vehicle-document-replica`, fixed names created by `storage:setup` (no new environment variables) |
| **1.12** | 28 Dec 2026 | **APPROVED by the product owner with the P3-10a pull request** (backoffice specification OP-13): §7.4 `@Staff(command)` on a read route checks the roles only — no audit row for the read; a refusal records `AUTHZ_DENIED` |
| **1.13** | 30 Dec 2026 | **APPROVED by the product owner with the P5-04 pull request** (money specification §6.1, §6.4): §4.1 — `Idempotency.respondWith(status)` stores and sends a chosen success status (200/201 of checkout); §5.5 — `sweep.release(sweeper, id)` ends a claim early (payment-due defer) |
| **1.14** | 1 Jan 2027 | **APPROVED by the product owner with the P6-06 pull request** (custody specification §9, OP-13): §7.1 signing port `crypto.sign` / `publicKey`, `Signer` interface, local Ed25519 adapter, `verifyEd25519`, env `EVIDENCE_EXPORT_SIGNING_KEY` (API only; required outside local and ci; test key refused there); §8 `verifyUpload` option `refuseMetadata` (reason `METADATA`), download `copy`, `read`, `putObject` for server-written purposes, `discardUnverified`, integrity-source `onProblem` and the sample-size note, purpose `evidence_export` and its buckets |
| **1.15** | 1 Jan 2027 | **APPROVED by the product owner with the P6-07 pull request** (custody specification §10): §7.4 the port `RecipientResolver` (implemented by custody; unknown/expired/malformed link → generic `404`) and `@Recipient({ optional: true })` for the page view; §7.1 blind-index kinds `HANDOVER_CODE` (P6-02) and `RECIPIENT_SESSION` (P6-07) noted |

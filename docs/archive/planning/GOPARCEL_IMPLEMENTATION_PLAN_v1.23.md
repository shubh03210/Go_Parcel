# GoParcel — Implementation Plan

| Item | Value |
|---|---|
| Document | GoParcel Implementation Plan (exact build sequence, tasks, gates, definition of done) |
| Version | **1.23 — APPROVED** by the product owner with the P6-07 pull request (custody specification OP-8, OP-18, OP-29): P6-07 also opens a support case for the traveler's exception report and builds the read-only staff support-case list and detail; P8-03 skips only claim-type reports inside the DISP-001 windows. v1.22 archived unchanged at `docs/archive/planning/GOPARCEL_IMPLEMENTATION_PLAN_v1.22.md`; v1.22 was approved with the P6-06 pull request |
| Date | 1 January 2027 |
| Product owner | Shubham |
| Builds on | PRD v2.4 · Architecture v1.4 (§14.1 spike and its outcome, §14.2a interim hosting, §16 build sequence, §19 change control) · TRD v1.3 · Spike Report v1.0 · App Flow v1.1 (§12 phase mapping) · UI/UX Design Brief v1.1 · Database Schema v1.1 |
| Status | Approved. In force from `docs/approved/planning/` (see `docs/README.md`). |

## 0. Scope and precedence

This plan fixes **the order in which GoParcel is built and what "done" means at every step**. It changes no product rule, design, table or endpoint — those come from the approved documents. If a task needs something the approved documents do not say, it stops and a draft change is raised (architecture §19).

- Team: 1–2 engineers (PD-04). Tags: **[BE]** backend, **[FE]** frontend, **[OPS]** infrastructure/ops, **[ALL]**.
- Effort figures are **rough engineer-day estimates** for planning, not commitments; each phase estimate **includes** writing its module specification. The PRD sets no timeline.
- Task IDs (`P3-07`) are used in branch names, commits and pull requests.
- **Every database table is created in the phase that first needs it** (to write it, or to back a view or a later-phase handler built in that phase); no phase relies on a table, kernel component, endpoint or event that does not exist yet.
- **Forward foreign keys:** when a table's foreign key points to a table created in a later phase (e.g. `bkg_booking.delivery_id` → `cur_delivery`), the column is created nullable without the constraint, and the **phase that creates the target table adds the FK constraint** in its migration.
- **Module ownership:** every task runs inside the module that owns the flow (architecture §6.3, §7.2). Multi-aggregate flows are marketplace use cases; higher modules (trust, backoffice) learn of lower-module facts only through events. Where a phase must call something built later, the task names a **stub** and the later task that **completes** it (§4, "Stub →").

---

## 1. The sequence at a glance

The order follows architecture §16, including step 10: **Stage A → fixes → real adapters → STRIDE, pen test, drills → pilot readiness gate**. A few pieces are deliberately built in a different phase from their original §16 step (mostly earlier, because earlier phases need them); they are listed in §10 and recorded in architecture v1.2 §16.

```mermaid
flowchart LR
  P0[P0 Setup + spike] --> P1[P1 Monorepo + kernel]
  P1 --> P2[P2 access + notification core]
  P2 --> P3[P3 network + shipments]
  P3 --> P4[P4 marketplace 1]
  P4 --> P5[P5 money: payments, ledger, dues, payable items, holds]
  P5 --> P6[P6 custody]
  P6 --> P7[P7 marketplace 2 + comms]
  P7 --> P8[P8 payouts + trust]
  P8 --> P9[P9 backoffice]
  P9 --> P10[P10 pre-Stage-A: E2E, load, copy]
  P10 --> SA[Stage A ~2 weeks + fixes]
  SA --> P11[P11 pre-pilot: live adapters, STRIDE, pen test, drills, production]
  P11 --> GATE{Pilot readiness gate PRD §12.5}
  GATE --> PILOT[Controlled pilot]
```

| Phase | Architecture §16 step | What exists at the end | Effort (engineer-days, incl. spec) |
|---|---|---|---|
| P0 | 1 (spike) | Proven platform choices (architecture §14.1 and TRD [VERIFY] items); repo pushed; local stack | 4–5 |
| P1 | 1 (kernel) | Production-shaped empty system on the interim Render staging; database roles and grants; app and staff shells | 14–17 |
| P2 | 2 | Login, sessions, staff, profile, KYC stub, recovery, account restrictions; notification core; home | 11–13 |
| P3 | 3 | Trips with route distance; parcels; pricing; publish-time switches; review-item core | 12–14 |
| P4 | 4 | Matching, requests, offers, alerts, safe acceptance, reliability threshold | 12–14 |
| P5 | 5 | Payments (sandbox), refunds, ledger, dues and dues policy, payable items, holds, release instructions, beneficiaries | 18–21 |
| P6 | 6 | Deliveries, handover codes, offline, evidence and export, recipient page, support-case core | 15–18 |
| P7 | 7 | All cancellations and outcomes, returns, ratings, calls, messages, timeline, analytics | 16–19 |
| P8 | 8 | Payout run with legs and netting; disputes, appeals, fraud and risk actions | 16–18 |
| P9 | 9 | Full staff console, switches UI, approvals UI, finance, privacy, retention, key rotation | 11–13 |
| P10 | 10 (before Stage A) | AWS migration (ECS, KMS, S3, CDK; Mumbai staging); E2E, load and first-paint checks green on AWS; copy and mock-ups applied; runbooks drafted | 11–14 |
| Stage A | 10 | Staff alpha (~2 weeks) + fixes | 15–20 |
| P11 | 10 (after Stage A) | Live adapters proven end to end; STRIDE, ASVS L2, pen test, drills; production | 9–11 |
| **Total** | | | **≈ 164–197 engineer-days** (v1.1: 161–193; v1.2 adds the AWS migration in P10 and replaces the P1 CDK work with the interim Render setup) — about **5–6 months with 2 engineers** (some phases do not split perfectly), about **7.5–9.5 months with 1** |

---

## 2. Working rules for every phase

### 2.1 Phase entry and exit

1. **Spec gate.** Write `docs/drafts/modules/<module>.md` (architecture §19): endpoints with rate limits and errors, events, the exact tables from the Database Schema, stubs used, and the map from each PRD acceptance criterion to a test. Approve → `docs/approved/modules/`. Specifications only add detail.
2. **Build** the tasks in order.
3. **Exit criteria** green.
4. **Demo** to the product owner on staging (alpha mode).

### 2.2 Branches, commits, pull requests (TRD §6)

- `main` protected; one short-lived branch per task (`feat/P3-07-trip-wizard`); Conventional Commits with the task ID; squash merge.
- Pull request checklist (architecture §19): PRD IDs · tests mapped · layer rules · lock order · no personal data in logs/events · App Flow and Design Brief followed.
- Review: CI green + automated Claude code review while there is one engineer; a human review from the second engineer (TD-14).
- **Exception — config pull requests:** a pull request that changes config seed values (Appendix A keys, switch seeds) needs the **product owner as second approver** in addition to the review above (PRD ADMIN-007, architecture §12).

### 2.3 Definition of done (every task)

- Follows the approved documents; anything not covered raised as a draft change.
- **Test gates (TRD §7):** unit tests for every rule and transition touched; ≥ 90 % line coverage on `domain/` folders; **every posting rule** used has a unit test (100 % of E1–E29, E4f, E6d, E23R, E25R by the end of P9); integration test for every typed SQL function; **HTTP tests for every endpoint touched** (happy path + authorisation + idempotency); contract tests for every adapter touched (recorded sandbox responses); the module spec's acceptance-criteria tests.
- Lint, types, layer rules, migration and raw-SQL registry checks pass; generated client in sync.
- Screens: strings only through `next-intl` keys with English text (Hindi filled from the copy file DD-6 — complete before Stage A); axe checks pass; works at 320 px; JavaScript budget ≤ 170 KB on handover and recipient pages (TD-13).
- No new state name, error code, event name, config or switch key outside `packages/contracts`.
- Deployed to staging and smoke-tested.

---

## 3. Prerequisites and external gates

| Item | Needed before | Owner | Status (27 Nov 2026) |
|---|---|---|---|
| Docker Desktop running and on PATH | P0 | Product owner | ✅ (WSL integration on) |
| Git identity | P0 | Product owner | ✅ |
| Docs branch pushed and merged to `main` | P0 | Engineer | ✅ |
| Dev Supabase project | P0 | Product owner | ✅ recreated in **Mumbai (ap-south-1)** on 8 Dec 2026 (the Seoul project was deleted) |
| New dev database password | P0 | Product owner | ✅ (new project) |
| Supabase Storage keys (dev) | **P0** (spike P0-07) | Product owner | ✅ used in P0-07; a new key is created for P1 |
| Render account (free tier for `web` and `api`; region Singapore; optional paid `worker`) | **P0** (spike P0-04) | Product owner | ✅ |
| AWS account (ap-south-1), billing alerts, deploy access | **P10** (migration P10-00a) | Product owner | Account and zero-spend budget created (8 Dec 2026); CLI sign-in pending |
| Train schedule/status + routing vendor sandbox | Follow-up task after P3 (P0-09 check, then the sandbox adapters; P3 runs on the fakes, network specification OP-23) | Product owner | Pending (OQ-19) |
| Staging Supabase project in **Mumbai** | **P10** (migration P10-00a; the interim staging uses the Mumbai dev project) | Product owner | Pending |
| Domain + DNS access | P1 | Product owner | Pending |
| Sentry projects (api, web) | P1 | Engineer | CLI signed in |
| Design DD-1 (logo SVG, favicon/PWA icons) and DD-2 (tokens) | **P1** (shell, PWA manifest) | Designer / engineer | Pending |
| Design DD-4 / DD-5 mock-ups for each phase's screens (schedule in §6); DD-6 copy file (English first) | **Before the phase that builds the screen** | Designer / product owner | Pending |
| WhatsApp Cloud API test number (Meta developer app) | P2 (real OTP to staff phones) | Product owner | Pending (Meta business verification is long-lead) |
| Pilot cities, places, city-pair distances | P3 | Product owner / ops | Pending (OQ-13) |
| Draft values: sizes, weight caps, bands, price table, minimum commission, fees | P3 (draft values enough for Stage A) | Product owner | Pending (OQ-12, OQ-16) |
| **Payment vendor sandbox** meeting architecture §8.5.2 | **P5** | Product owner | Pending (OQ-19) |
| Masked-calling vendor sandbox | P7 | Product owner | Pending |
| Hindi copy (DD-6 complete) | P10 | Product owner | Pending |
| Support and on-call hours and channels (architecture §18 X-7, OQ-14) | P10 (runbooks and alert routing) | Product owner | Pending |
| KYC and OCR vendor sandboxes (architecture §18 X-2) | P10 (before Stage A) | Product owner | Pending |
| **Live** accounts for all vendors | P11 | Product owner | Pending |
| Business entity, GST, current account, website policies, Meta business verification | Pilot gate | Product owner | Pending — start now (2–4 weeks lead) |
| Counsel (funds flow PD-36, car R-01, railway rules, retention) and CA (GST/TDS, postings) | Pilot gate | Product owner | Pending |
| All Stage P config values (Appendix A); reserve funded | Pilot gate | Product owner | Pending |

---

## 4. Phase details

### P0 — Setup and foundation spike (≈ 4–5 days)

| ID | Task | Tag |
|---|---|---|
| P0-01 | Push the docs branch, merge to `main`, protect `main`, enable GitHub Actions | [ALL] |
| P0-02 | Local tools: Node 26 LTS, pnpm installed globally (Corepack is no longer bundled from Node 25), Docker running, VS Code extensions (TRD §9) | [ALL] |
| P0-03 | Throwaway `spike/` folder: minimal Nest + Prisma + pg-boss + the **`supabase/postgres`** Docker image (tag matching the project's Postgres 17 minor, PostGIS 3.x as shipped; TRD §2, TD-16) | [BE] |
| P0-04 | Supabase connectivity **from a Render service** (interim, architecture §14.2a) to the dev project: session pooler (IPv4) or direct connection, per the spike outcome (TRD §3.2, architecture §14.1 item 1); Prisma through it; connection budget incl. pg-boss and the AD-30 LISTEN connection. The ECS check from ap-south-1 repeats in **P10-00a** | [OPS] |
| P0-05 | pg-boss: worker-only start, schema installed by owner role, singleton keys, two workers + lease sweeper | [BE] |
| P0-06 | Prisma decision rule (PD-38): ALS transactions, typed `FOR UPDATE`, savepoint, 100-way concurrent accept, drift check → keep Prisma or move runtime to Kysely | [BE] |
| P0-07 | Storage: signed upload URLs; replica copy to a second private Supabase bucket (interim target); confirm Storage objects are not in DB backups. The S3 replica with Object Lock is proven in **P10-00a** | [BE] |
| P0-08 | Kernel `crypto` local adapter design (envelope format with key version, so data encrypted in the interim can be re-encrypted under KMS at migration). KMS wrap/unwrap latency from ECS and the data-key cache are proven in **P10-00a** | [BE] |
| P0-09 | Routing and train data: one vendor returns segment distances and a schedule with km. **Moved to a gate before P3** (vendor sandbox pending, OQ-19); nothing in P1–P2 uses it | [BE] |
| P0-09a | **TRD [VERIFY] items** (TRD §0): Node 26 dependency compatibility, fallback Node 24 (TD-01); CommonJS build output for the API with the Prisma major (TRD §3.1); `nestjs-zod` with the Zod major, fallback `zod-openapi` + custom pipe (TD-04); Serwist with the Next major, fallback manifest only (TD-11); the **`supabase/postgres` image tag** matching the Supabase project's Postgres 17 minor and its **PostGIS 3.x minor**, used by Docker Compose and Testcontainers (TRD §2, §6, §7, TD-16) | [ALL] |
| P0-10 | Spike report → `docs/drafts/technical-decisions/GOPARCEL_SPIKE_REPORT.md` (covers P0-03..P0-09a); any architecture change → the next Architecture draft; any TRD change → the next TRD draft | [ALL] |

**Exit:** every [VERIFY] in architecture §14.1 **and every TRD [VERIFY] item** proven or replaced by its fallback, except the AWS-only checks (ECS connectivity, S3 Object Lock, KMS), which are carried to P10-00a by AD-37, and P0-09, which is a gate before P3; decisions approved. **Met on 9 Dec 2026** (spike report v1.0, approved with this version).

### P1 — Monorepo, kernel, CI, shells (≈ 15–18 days)

| ID | Task | Tag |
|---|---|---|
| P1-01 | Monorepo with pnpm workspaces + **Turborepo**: `apps/api` (with `main.ts` + `worker.ts`), `apps/web`, `packages/{contracts,api-client,ui,config-eslint,config-ts}`, `infra/` | [ALL] |
| P1-02 | TS strict, ESLint, Prettier, lefthook, **dependency-cruiser layer rules** + event-subscription registry test | [ALL] |
| P1-03 | Docker Compose local stack (the **`supabase/postgres`** image at the tag pinned in P0-09a — Postgres 17 + PostGIS 3.x; the same image in Testcontainers; fake-provider stub server); `pnpm dev` | [OPS] |
| P1-04 | Env validation (Zod); `.env.example` sync check | [BE] |
| P1-05 | Prisma: schema `app`, extensions migration, `raw-objects.yaml` + CI test; **database hardening (architecture §10.6)** in migrations: runtime roles `api_rw` and `worker_rw` with least-privilege grants (insert-only on append-only tables such as `plt_audit_log` and the `*_state_event` tables; every later migration grants its own tables by the same rule), the `owner` role used only by CD for migrations and the pg-boss schema; CI test that the runtime roles cannot UPDATE/DELETE append-only tables | [BE] |
| P1-06 | Kernel `db`: ALS transactions, `lockSet()`, typed SQL, retry wrapper | [BE] |
| P1-07 | Kernel `clock`, `errors`, request ID | [BE] |
| P1-08 | Kernel `idempotency` (savepoint, encrypted stored response, attempt-counter rule) — `plt_idempotency_record` | [BE] |
| P1-09 | Kernel `outbox` + relay + `plt_outbox`, `plt_processed_event`; pg-boss wrapper (worker only) | [BE] |
| P1-10 | Kernel `sweep` lease helper on the platform table **`plt_sweep_lease`** (`sweeper`, `entity_id`, `claimed_by`, `claimed_until`, PK `(sweeper, entity_id)`): claims with `INSERT … ON CONFLICT (sweeper, entity_id) DO UPDATE … WHERE plt_sweep_lease.claimed_until < now()`; each sweeper reads due rows through the owning module's `listDue…` read contract and changes them only through the owning module's command, inside the normal lock order (no lease columns on owning tables) | [BE] |
| P1-11 | Kernel `config` registry (all Appendix A keys, incl. `CFG-TRAVELER-CLAIM-TOTAL`) — `plt_config_value`, `plt_config_change` — + Stage P startup check (incl. `CFG-PRIVACY-REQUEST-SLA-DAYS` and `CFG-TRAVELER-CLAIM-TOTAL`) | [BE] |
| P1-12 | Kernel `switches` — `plt_switch`, `plt_switch_change`, `plt_messaging_incident`; seed all switches ON | [BE] |
| P1-13 | Kernel `crypto` (KMS adapter + local fake, blind-index keys incl. the shared phone key, CSPRNG) | [BE] |
| P1-14 | Kernel `audit` (`plt_audit_log`, partitioned) + `platform.partitions` job; `approvals` mechanism code (the kernel provides only the two-person approval mechanism; its table `adm_pending_approval` is backoffice-owned and arrives with the staff tables in P2-05); `authz` guards; `rate-limit` (`plt_rate_limit_bucket`); `stage` guard (**startup fails if live credentials are present in alpha**, architecture §14.4) | [BE] |
| P1-15 | **Kernel `files`**: signed upload/download URLs, checksum verification, replica copy job `files.replicate`, `files.integrity-sweep` skeleton (M2) | [BE] |
| P1-16 | Logging (pino + redaction test), Sentry, EMF metrics; `/healthz`, `/readyz` | [BE] |
| P1-17 | Jobs: `platform.orphan-check`, `platform.cleanup` (incl. purging `plt_sweep_lease` rows 1 day after `claimed_until` [PROPOSED]) | [BE] |
| P1-18 | CI pipeline: lint, types, unit, integration, migration + registry, build, **deploy to the interim Render staging through its deploy hook, E2E smoke** (architecture §14.3 stages 1–8, §14.2a), gitleaks, `pnpm audit`, **JS bundle budget check**; stages 9–10 (manual approval, rolling production deploy, rollback) are wired in P10-00a and first used in P11; Renovate for dependency updates (TD-18) | [OPS] |
| P1-19 | **Interim hosting on Render (architecture §14.2a, AD-37; TRD TD-21):** `render.yaml` with `web` and `api` as free web services from the same Docker images (region Singapore); the `worker` runs locally against the dev database (optional paid Render background worker when deployed jobs are wanted; CI runs it in tests); secret environment variables; second private Supabase bucket as the replica target; Sentry alerts; Supabase **Data API disabled** (no anon or authenticated keys used); runtime secrets hold only the `api_rw` / `worker_rw` credentials, the `owner` credential only in the CD migration step (architecture §10.6) | [OPS] |
| P1-20 | Web shell: app/admin host middleware, `/api/v1` proxy, tokens (Design Brief §4–§9), layout, header, bottom nav, banners incl. SIMULATION, error pages, skeletons, next-intl, PWA manifest + icons (DD-1) | [FE] |
| P1-21 | `packages/ui` base components (Design Brief §10, DD-3) + preview page | [FE] |
| P1-22 | **Staff console shell** on `admin.<domain>` (layout, sidebar, empty dashboard) | [FE] |
| P1-23 | Generated API client pipeline + drift check | [ALL] |

**Exit:** the interim Render staging deploys from `main`; SIMULATION banner; kernel integration tests pass (concurrent idempotency duplicates, outbox relay, two-worker lease sweeper on `plt_sweep_lease`, **two sweepers on the same owning table each claim their own lease rows and never hide rows from each other** (architecture §7.6, §15), deadlock retry, signed uploads); layer lint enforced; runtime roles cannot modify append-only tables and the Data API is off.

### P2 — access + notification core + home (≈ 11–13 days)

| ID | Task | Tag |
|---|---|---|
| P2-01 | Tables: `idn_user`, `idn_otp_challenge`, `idn_session`, `idn_staff_user`, `idn_staff_role_grant`, `idn_sensitive_access`, `usr_profile`, `usr_consent`, `usr_saved_recipient`, `kyc_record`, `kyc_attempt`, `kyc_face_reference`, `kyc_dedup_signal`, `idn_state_event`, `idn_restriction`, `kyc_state_event`; views `idn_v_user_status`, `kyc_v_kyc_status` | [BE] |
| P2-02 | `platform/messaging`: WhatsApp adapter (Meta Cloud API direct; fake + test number), OTP budgets, circuit breaker; no SMS adapter (PD-59, architecture AD-38); **alpha allow-list** — in `APP_STAGE=alpha` messages go only to allow-listed staff numbers (architecture §14.4); opens a `plt_messaging_incident` when the WhatsApp channel fails (architecture §14.5); **messaging webhook** on `POST /webhooks/{provider}` for WhatsApp delivery reports (signature checked; store + outbox), which record failed OTPs and notifications (NOTIF-002); **remove `SWITCH-OTP-FORCE-SMS`** seeded in P1: `packages/contracts` switch keys, web messages, and a new migration deleting its row | [BE] |
| P2-03 | OTP request/verify (constant response, atomic consume, attempts after rollback) | [BE] |
| P2-04 | Sessions: EdDSA JWT, rotating refresh, reuse detection, logout, logout-all, revocation guard | [BE] |
| P2-05 | Staff login (OTP + TOTP); **`adm_pending_approval`** table (**backoffice-owned**, rank 0, created early here — §10) + seed of the first senior administrators; staff account creation (`STAFF_CREATE`, ⚠, no roles; access specification OP-13); role grants and removals through two-person approvals using the kernel approval mechanism; the backoffice-owned approval endpoints `GET /admin/approvals`, `POST /admin/approvals/{id}/approve` and `/reject` (access specification OP-15; their screens stay in P9-07) | [BE] |
| P2-06 | Profile, preferences, consents, re-consent | [BE] |
| P2-07 | KYC stub adapter, KYC states, resume-after-KYC (`returnTo`, `resume`); **`access.requireReverify(userId, reason, actor)`** (VERIFIED → REVERIFY_REQUIRED, emits `access.kyc.reverify_required`; KYC-003) and `access.kyc.verified` on (re-)verification | [BE] |
| P2-08 | Recovery and recycled numbers (selfie re-match stub, no-KYC reset, phone release; a failed re-match emits `access.recovery.rematch_failed`), phone change, suspend command + events | [BE] |
| P2-08a | **Account restriction model (architecture §8.1):** `access.restrict(userId, reason, actor)` opens an `idn_restriction` row (reasons `DUES`, `RELIABILITY`, `RISK`, `STAFF`; actor `SYSTEM` or `STAFF`; idempotent per open `(user_id, reason)`) and, if the user was ACTIVE, sets RESTRICTED and emits `access.user.restricted` (payload includes `reason`); `access.liftRestriction(userId, reason, actor)` closes the row and, when none remains open, sets ACTIVE and emits `access.user.reinstated`; `idn_user.status_reason` = oldest open reason; staff **lift a restriction** closes a `STAFF`, `RISK` or `RELIABILITY` row (Ops and Senior admin ⚠, one person, with reason) and **reinstate a suspended account** is a separate Senior-admin ✋ command (PRD v2.4 §3.5; screens and console wiring in P9-07b) — **`DUES` is lifted only by the system**; RESTRICTED never overrides SUSPENDED, PENDING_DELETION or DELETED. **`GET /me` returns `restrictionReasons[]`** (every open reason). Tests: two reasons open → lifting one keeps RESTRICTED; staff lift of `DUES` rejected; `restrictionReasons[]` lists all open reasons | [BE] |
| P2-09 | **Notification core (M4):** comms consumer, `ntf_template`, `ntf_notification` (incl. in-app rows), WhatsApp sending with retries and dead letters (no SMS, PD-59), deep-link rule; templates added by each later phase | [BE] |
| P2-10 | Screens: `/`, `/login*`, `/recover`, `/onboarding/profile`, **`/home` (Send/Travel tabs, USER-003)**, **`/more`**, `/settings*` (except `/settings/travel`, see stubs), `/account/status`, `/kyc*`, **`/legal/*` (PRIV-001)**, `/admin/login` (M9); restriction banner names the reason (App Flow v1.1: dues → `/money/dues`, reliability "under review", other reasons "contact support"); with several open reasons, the banner and `/account/status` order them from `GET /me` `restrictionReasons[]`: **`DUES` first, then `RELIABILITY`, then the others** | [FE] |
| P2-11 | OTP/code input component | [FE] |
| P2-12 | Tests: AUTH-001..005, concurrent OTP verify, refresh reuse, enumeration-safe timing, admin host isolation, CSRF; restriction open/lift (P2-08a); banner order with `DUES` + `RISK` open (DUES shown first); messaging delivery-report webhook → failure recorded, no re-route; OTP send-to-delivery time recorded (input to NFR-PERF-04, checked in P10-03) | [ALL] |

**Stubs →** account-status "Pay dues" shows no dues until **P5-07**; the account-status **Appeal** button is hidden until **P8-03**; `/settings/privacy` **Download my data**, **Delete account** and **Cancel deletion** are hidden until **P9-06** (AUTH-006 and PRIV-002 are tested there); **`/settings/travel` is hidden** until **P3-05** builds `PATCH /me/travel-settings` and `trv_traveler_profile`.

**Exit:** a staff tester logs in with a real sandbox OTP, completes stub KYC, sees the KYC notification, logs out of all devices; staff logs in with TOTP.

### P3 — network + shipments + review-item core (≈ 12–14 days)

**Gate:** none to start. P3 is built and merged against the fake train-data and routing adapters (network specification OP-23); the sandbox adapters, their contract tests and the P3 exit demo on real schedule data are a follow-up task when the vendor is chosen (OQ-19, P0-09 check). P4 may start on the fakes.

| ID | Task | Tag |
|---|---|---|
| P3-01 | Tables: `rte_city`, `rte_place`, `rte_city_pair_distance`, `rte_segment_distance`, `rte_trip`, `rte_trip_stop`, `rte_trip_capacity`, `rte_trip_weight`, `rte_ticket_proof`, `rte_sensitive_access`, `rte_trip_delay`, `rte_state_event`, `trv_traveler_profile`, `trv_vehicle`, `trv_vehicle_document`, `trv_state_event`, `shp_category`, `shp_shipment`, `shp_declaration`, `shp_sensitive_access`, `shp_state_event`, `prc_distance_band`, `prc_price_table`, `prc_quote`; views `rte_v_matchable_stop`, `trv_v_cash_eligibility` | [BE] |
| P3-02 | Seeds: pilot cities, places, city-pair distances, categories; config values (alpha-draft) for `CFG-DISTANCE-BANDS` and `PRICE_TABLE` — the config keys are the source and `prc_distance_band` / `prc_price_table` are filled from them by `shipments.sync-price-config` (P3-07; shipments specification OP-10) | [BE] |
| P3-03 | Train data + routing ports (fake + sandbox); route distance and segment cache; fallback flag; job **`network.train-status`** | [BE] |
| P3-04 | Trips (network commands; from P4 the multi-aggregate versions run through P4-11): draft/autosave, publish, ticket upload (P1 files) + OCR stub, edit rules (`TRIP_LOCKED`), cancel with reason, delay with reason, overlap exclusion; **publish-time switch checks (architecture §7.7):** `SWITCH-MODE-<mode>`, and `SWITCH-TRAVELER-ONBOARDING` for a traveler who has never had a PUBLISHED trip — either off → `SERVICE_PAUSED`; **account guard on publish** (architecture §8.1, §9.5): a RESTRICTED traveler → `ACCOUNT_RESTRICTED` (response lists the open reasons), a SUSPENDED traveler → `ACCOUNT_SUSPENDED` | [BE] |
| P3-05 | Travel Partner profile (cash opt-in), vehicles and documents (KYC-005), `PATCH /me/travel-settings` (un-hides `/settings/travel`); **`SWITCH-TRAVELER-ONBOARDING` off** rejects creating a traveler profile, adding a vehicle and a first-time cash opt-in with `SERVICE_PAUSED` (existing travelers unaffected) | [BE] |
| P3-06 | Shipments (shipments commands; from P4 withdraw/cancel/expiry run through P4-11): draft/autosave, declaration, publish (KYC gate, **`SWITCH-NEW-BOOKINGS` and `SWITCH-CITY-PAIR` → `SERVICE_PAUSED`**, **dues check through `money` contract — any unpaid sender dues → `DUES_BLOCKED`; stub returns "no dues" until P5-07**; then the account guard: RESTRICTED → `ACCOUNT_RESTRICTED` with the open reasons, SUSPENDED → `ACCOUNT_SUSPENDED`; `DUES_BLOCKED` is checked first), withdraw, cancel | [BE] |
| P3-07 | Pricing function, quotes, draft estimate; handler `shipments.sync-price-config` (OP-10), which also projects the current config values into the empty tables once when first deployed | [BE] |
| P3-08 | **Review-item core (backoffice):** `ops_review_item` (`booking_id`, `delivery_id` FKs added in P4-01 and P6-01), `ops_state_event`, event subscriber (first: `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK`), SLA sweeper `backoffice.sweep-review-item-sla` on `ops_review_item.sla_due_at` (architecture v1.2 §7.6) — sets the new column **`ops_review_item.sla_alerted_at`** and its due index filters `sla_alerted_at IS NULL` and open states only, so each item alerts once per SLA period; any change of `sla_due_at` resets `sla_alerted_at` to NULL in the same transaction; first type `ROUTE_DISTANCE_FALLBACK` (later phases add types) | [BE] |
| P3-09 | Screens: `/travel/*`, `/trips`, `/trips/new`, `/trips/:id*`, `/parcels`, `/parcels/new`, `/parcels/:id`, `/parcels/:id/edit`, `/parcels/:id/declaration` | [FE] |
| P3-10 | Admin: `/admin/kyc` (with the Vehicles tab, KYC-005), `/admin/tickets`, `/admin/routes` | [FE] |
| P3-10a | Backend for those queues: KYC-002 approve / reject / ask to resubmit; TRIP-002 ticket decision (PENDING_VERIFICATION → PUBLISHED, or → DRAFT with reason); route-distance accept fallback / override segment distance (App Flow §11.2); vehicle-document approve / reject (KYC-005, `VEHICLE_REVIEW_DECIDE`) | [BE] |
| P3-11 | Tests: TRIP-001..006, SHIP-001..006, PRICE-001..003, distance and rounding properties; publish-time switches (`SWITCH-MODE-<mode>`, `SWITCH-TRAVELER-ONBOARDING` for a first trip vs an existing traveler, profile / vehicle / first cash opt-in, `SWITCH-NEW-BOOKINGS`, `SWITCH-CITY-PAIR`) → `SERVICE_PAUSED`; trip and parcel publish by a RESTRICTED actor → `ACCOUNT_RESTRICTED` with the open reasons, by a SUSPENDED actor → `ACCOUNT_SUSPENDED`, parcel publish with unpaid sender dues → `DUES_BLOCKED` first (stubbed dues until P5-07); `backoffice.sweep-review-item-sla` alerts once per overdue item (`sla_alerted_at`), never for a closed item, and again after `sla_due_at` changes | [ALL] |

**Exit:** a Travel Partner publishes a train trip with prefilled stops and route distance; a sender publishes a parcel and sees an estimate.

### P4 — marketplace part 1 (≈ 12–14 days)

| ID | Task | Tag |
|---|---|---|
| P4-01 | Tables: `bkg_booking` (`delivery_id` FK added in P6-01; adds the `ops_review_item.booking_id` FK), `bkg_pending_report`, `bkg_state_event`, `mtc_alert_log`, `rep_rating`, `rep_reliability_mark`; views `bkg_v_traveler_exposure`, `rep_v_reputation` | [BE] |
| P4-02 | Matching query (all filters, short-halt flag, price per result, sort arrival/rating/price) + reverse query; **emergency switches (architecture §7.7, BR-44):** results in a paused mode (`SWITCH-MODE-<mode>`), city pair (`SWITCH-CITY-PAIR`) or with `SWITCH-NEW-BOOKINGS` paused are hidden. Stub → `money.dues.cashThrottled` (empty set until P5-07; marketplace specification OP-10) | [BE] |
| P4-03 | Requests (limit 3), offers (limit 5), quotes attached, withdraw/reject/decline; new requests and offers in a paused mode or city pair, or with `SWITCH-NEW-BOOKINGS` paused → `SERVICE_PAUSED` (existing bookings continue) | [BE] |
| P4-04 | Accept transaction (architecture §7.3), incl. the **re-check that the sender's KYC is VERIFIED** (`KYC_REQUIRED`) and the **direct re-read of the switch rows** (paused mode, city pair, `SWITCH-NEW-BOOKINGS`, or the chosen payment method's `SWITCH-PAY-ONLINE` / `SWITCH-PAY-CASH-PICKUP` / `SWITCH-PAY-COD` → `SERVICE_PAUSED`). **Stub →** a cash acceptance sets CONFIRMED and calls `custody.createDelivery`, which is a no-op until **P6-02**; dues read through the P3 stub until **P5-07** | [BE] |
| P4-05 | Sweepers: `sweep-requests`, `sweep-shipment-expiry`, `sweep-trip-progress` (which also expires a trip still PENDING_VERIFICATION at its first departure, network specification OP-9). **Stub →** the IN_PROGRESS → COMPLETED step of `sweep-trip-progress` re-checks deliveries through custody's read contract, which is a stub until **P6-02** (it reports every CONFIRMED booking as not yet delivered, so such trips stay IN_PROGRESS; trips with no CONFIRMED bookings complete on schedule) | [BE] |
| P4-06 | Match alerts both ways with daily cap (sent through the P2 notification core). **Booking notifications (marketplace specification §16, OP-31):** templates, `ntf_template` seeds and comms catalogue entries for request, offer, accept, reject, expiry, confirmation, cancellation, parcel expiry and booking ops attention (the last sent from P4-07, with its event); the Meta WhatsApp templates are submitted by the product owner | [BE] |
| P4-07 | Restriction cascade handler (architecture §8.1) on **`access.user.restricted`** (any reason), **`access.user.suspended`** and **`access.kyc.reverify_required`** — runs on the change of account or KYC status, not again for a second open reason (trips WITHDRAWN, parcels to DRAFT, requests and AAP cancelled, CONFIRMED flagged). **Resume publish** (AUTH-005, architecture §7.1 Trip, §7.5): on **`access.user.reinstated`** and **`access.kyc.verified`**, trips WITHDRAWN by the cascade return to PUBLISHED when the account is ACTIVE, KYC is VERIFIED and first departure is still in the future (otherwise they stay WITHDRAWN); parcels moved to DRAFT stay DRAFT for the sender to republish. Tests: each of the three events runs the cascade once; a second open reason does not re-run it; redelivery is idempotent; reinstatement or re-verification before departure republishes the trip once, after departure it does not; a `DUES` auto-lift (P5-07a) republishes like any reinstatement | [BE] |
| P4-08 | Cancel while ACCEPTED_AWAITING_PAYMENT (`POST /bookings/{id}/cancel`): the traveler's withdrawal with its reliability mark (PD-17), and **the sender's cancel (marketplace specification OP-14)** — same endpoint, capacity released, parcel OPEN again, no money effect before P5; CONFIRMED → `CANCEL_NOT_ALLOWED` until P7-02 | [BE] |
| P4-08a | **Reliability threshold (architecture §8.3):** after inserting any `rep_reliability_mark` (here and in P7), marketplace counts the traveler's non-voided marks within `CFG-RELIABILITY-WINDOW-DAYS`; at ≥ `CFG-RELIABILITY-SUSPEND-THRESHOLD` it calls `access.restrict(travelerId, 'RELIABILITY', SYSTEM)` and emits `marketplace.reliability.threshold_reached`; a **backoffice subscriber** opens an `ops_review_item` of type **`RELIABILITY_REVIEW`** keyed by the new column `ops_review_item.user_id` (FK NULL → `idn_user`, added by this task's migration together with the type) (decision command in **P9-02**). Tests: threshold reached → restricted + one review item (idempotent on redelivery); voided and out-of-window marks not counted | [BE] |
| P4-09 | Screens: `/parcels/:id/matches*`, `/parcels/:id/offers`, `/trips/:id/open-parcels*`, `/bookings`, `/bookings/:id` (request, offer, accept states) | [FE] |
| P4-11 | **Marketplace use cases for trip and parcel changes** (architecture §7.2): trip edit (material change), trip cancel and trip withdraw; parcel withdraw, cancel and expiry — each locks in canonical order and moves REQUESTED/OFFERED bookings to CANCELLED_BY_SYSTEM (`TRIP_CHANGED`, `TRIP_CANCELLED`, `PARCEL_WITHDRAWN`, `PARCEL_CANCELLED`, `PARCEL_EXPIRED`), calling the network/shipments commands from P3-04/P3-06 inside. **Until P7-02 (marketplace OP-15):** a trip edit with an ACCEPTED_AWAITING_PAYMENT or CONFIRMED booking allows only a capacity increase (`TRIP_LOCKED`), a trip cancel with one → `CANCEL_NOT_ALLOWED` (the traveler withdraws AAP bookings first; CONFIRMED needs support), a parcel with one is LOCKED (`STATE_CONFLICT` / `CANCEL_NOT_ALLOWED`). Parcel expiry is the P4-05 sweeper and trip withdraw the P4-07 cascade (no new code). The routes `PATCH /trips/{id}`, `POST /trips/{id}/cancel`, `POST /shipments/{id}/withdraw`, `/cancel` move to marketplace with unchanged paths and bodies (OP-27). **Extended to AAP and CONFIRMED bookings in P7-02.** | [BE] |
| P4-10 | Concurrency suite: same parcel via request and offer, capacity race, custody cap incl. AAP, accept vs withdraw/cancel/restriction; accept rejected with `KYC_REQUIRED` when the sender's KYC is no longer VERIFIED; request/offer/accept by a RESTRICTED party → `ACCOUNT_RESTRICTED` with the open reasons, by a SUSPENDED party → `ACCOUNT_SUSPENDED`, sender with unpaid dues → `DUES_BLOCKED` (checked first); **switches (BR-44):** paused mode / city pair / `SWITCH-NEW-BOOKINGS` hide matching results and reject request, offer and accept with `SERVICE_PAUSED`, a paused payment method rejects an accept with that method; a switch paused between request and accept is caught by the accept's direct re-read; existing CONFIRMED bookings unaffected | [BE] |

**Exit:** two staff testers race to accept one parcel — exactly one wins.

### P5 — money: payments, ledger, dues, payable items, holds (≈ 18–21 days)

**Gate:** payment vendor sandbox.

| ID | Task | Tag |
|---|---|---|
| P5-01 | Tables: `pay_payment_attempt`, `pay_provider_event`, `pay_provider_call`, `pay_refund`, `pay_cash_confirmation`, `pay_dues_payment_link`, `pay_beneficiary`, **`pay_payable_item`, `pay_hold`** (H2), `pay_release_instruction` (`payout_id` FK added in P8-01), `pay_reconciliation_item`, **`pay_person_fy_gross`** (architecture §8.15; written from P6-03 and the P7 outcome tasks), `pay_state_event`, `ldg_account`, `ldg_journal_entry`, `ldg_posting`, `ldg_party_balance`, `ldg_dues_item`, `ldg_dues_allocation`, `ldg_contingent_credit`, `ldg_state_event`; view `ldg_v_party_dues` | [BE] |
| P5-02 | Ledger core: chart-of-accounts seed, posting API, append-only and deferred-balance triggers, sub-ledger rules, party balance, job **`ledger.balance-proof`** | [BE] |
| P5-03 | Payment port + sandbox adapter (all architecture §8.6 operations); provider truth, amount/order check, webhooks (store + outbox, 503 on DB down) | [BE] |
| P5-04 | **[money]** Checkout, capture (E1), automatic refund rule, job **`money.poll-pending`**. **[marketplace]** the capture-confirmation handler (AAP → CONFIRMED) and `marketplace.sweep-payment-due` with check-before-expire and 15-minute defer (PD-31) — both are marketplace use cases that call money's contract, never the reverse. **Switches (architecture §7.7):** `SWITCH-PAY-ONLINE` / `-CASH-PICKUP` / `-COD` are checked at accept (P4-04), now tested with the real payment paths; a booking already ACCEPTED_AWAITING_PAYMENT can still complete checkout when `SWITCH-PAY-ONLINE` is paused afterwards (new actions only, BR-44). **Stub →** the marketplace confirmation handler calls `custody.createDelivery` (no-op until **P6-02**) | [BE] |
| P5-05 | Refunds (E10, E11) with UNKNOWN resolution (`money.resolve-unknown`) and retry references | [BE] |
| P5-06 | Payable items and holds: create/transition items (incl. `[*] → ELIGIBLE` for items with no waiting window, and `ELIGIBLE → VOID`; PRD v2.4 §6.3), **place/release hold commands** for every hold type, platform-share release instructions (E4, E4f via reconciliation) | [BE] |
| P5-06a | **Release-instruction state machine (architecture §7.1):** `pay_release_instruction` `PLANNED → SUBMITTED → DONE \| FAILED \| UNKNOWN`, `UNKNOWN → DONE \| FAILED` resolved by `fetchTransferByRef`, `FAILED → SUBMITTED` as a new attempt with ref `…:<attempt_no>` **up to `CFG-REFUND-RETRIES`**; after that the row stays FAILED and a `pay_reconciliation_item` goes to finance; sweeper **`money.sweep-release-instructions`** (on `plt_sweep_lease`; due index `status IN ('UNKNOWN','FAILED')`); lock rank next to `pay_payout_leg` (architecture §7.2) | [BE] |
| P5-07 | Dues: items, allocations oldest-first, one open link, overpayment refund (E14, E15 — DUES_FUNDED items funded by a LINK payment are ELIGIBLE at once), contingent credits, **`money.dues-age`** (daily; also emits `money.dues.changed` for the age trigger), **`money.writeoff-candidates`**, write-off commands (E21, E26; the `MoneyDues` contract and the two-person `DUES_WRITE_OFF` approval handler, tested through the contract — endpoints and screen in P9-05, money specification OP-8) and revival (E27). **Written-off dues of either role** — sender (E26) and traveler (E21) — are recovered by a link payment as **E27** (cash in to `provider_merchant_balance`); for written-off traveler dues the revived share is **s = 0**, and they are **never** posted through E14 against the receivable already cleared (the netting form of E27 is in **P8-02c**). Any unpaid sender dues → `DUES_BLOCKED` on parcel publish, request and accept (PAY-010). **Completes** the P3/P4 dues stubs. | [BE] |
| P5-07a | **Dues policy (PD-58, architecture §8.6):** every posting that changes a person's outstanding dues (new dues item, allocation, reversal, E7 restore) emits **`money.dues.changed`**; the money-owned handler **`money.dues-policy`** computes total outstanding dues across **both roles**, incl. written-off dues of **either role** that are still unpaid (a write-off is not a payment); if total ≥ `CFG-DUES-BLOCK` or any unpaid item is older than `CFG-DUES-MAX-AGE-DAYS` it calls `access.restrict(userId, 'DUES', SYSTEM)`, otherwise `access.liftRestriction(userId, 'DUES', SYSTEM)` (no-op without an open row). `money.dues.paid` keeps its consumers (re-enable cash, comms); `CFG-DUES-THROTTLE` unchanged | [BE] |
| P5-08 | Beneficiaries for senders and Travel Partners (validation, payee registration, WhatsApp OTP + selfie, hold only on replacement) | [BE] |
| P5-09 | Reconciliation job **`money.reconcile`** (item types, reconciliation holds, E24, E4f, E22 reserve commands; the commands are the `MoneyReconciliation` contract with the audited `RECONCILIATION_RESOLVE` and the `MoneyReserve` contract with the two-person `RESERVE_FUND` / `RESERVE_TOP_UP` approval handlers, tested through the contracts — endpoints and screens in P9-05, money specification OP-8; `ESCROW_RESIDUAL` waits for P7, OP-9) | [BE] |
| P5-10 | Screens: `/bookings/:id/pay*`, `/money/dues`, `/money/payout-account` | [FE] |
| P5-11 | Ledger property tests; failure paths (timeouts → UNKNOWN, duplicate and out-of-order webhooks, FAILED-then-SUCCEEDED, capture after expiry, webhook with DB down, provider unreachable at the payment deadline — PD-31; **release instruction UNKNOWN → resolved by `fetchTransferByRef`, FAILED → SUBMITTED with a new attempt ref, and after `CFG-REFUND-RETRIES` attempts stays FAILED with one reconciliation item**); written-off traveler dues paid by link post E27 with s = 0 and no E14; concurrency: capture vs expiry. **Dues policy (P5-07a):** restriction by the amount trigger and by the age trigger (both roles); written-off dues still unpaid keep counting (e.g. written-off traveler recovery dues keep the `DUES` restriction open); **auto-lift** when both conditions clear by payment, by reversal (seeded through the posting API here; end to end with E23R/E25R in P7-09) and (from P8) by netting; staff cannot lift `DUES` (`access.liftRestriction(…, 'DUES', STAFF)` rejected); handler idempotent on redelivery. (Dues payment vs netting is tested in **P8-07**.) | [BE] |

**Exit:** a sandbox payment confirms a booking; a late capture is refunded automatically; ledger proof passes on random sequences; in the integration suite, dues above `CFG-DUES-BLOCK` restrict the account and paying them lifts it (dues items seeded through money's posting API, because the first flows that create dues, E8/E9, arrive in P6; the P6 exit repeats it with a real cash booking).

### P6 — custody + support-case core (≈ 15–18 days)

| ID | Task | Tag |
|---|---|---|
| P6-01 | Tables: `cur_delivery`, `cur_handover_stage`, `cur_handover_code`, `cur_handover_claim`, `cur_custody_event`, `cur_evidence`, `cur_evidence_access`, `cur_recipient_otp`, `cur_recipient_session`, `cur_sensitive_access`, `cur_state_event`; adds FKs `bkg_booking.delivery_id` and `ops_review_item.delivery_id`; **`ops_support_case`, `ops_support_message`** (backoffice support-case core, first used by the recipient report) | [BE] |
| P6-02 | Delivery creation on confirm (**completes** the P4/P5 stubs, incl. the custody read contract used by `sweep-trip-progress` from P4-05); codes per stage round; recipient token; recipient link sent through the notification core; **counterparty regenerate** `POST /deliveries/{id}/codes/{stage}/regenerate` (CODE_REGEN OTP, at most `CFG-CODE-REGEN-MAX` per stage, `REGEN_LIMIT_REACHED`) — allowed **only after that stage is locked out** (HAND-004), otherwise **`REGENERATE_NOT_ALLOWED`** | [BE] |
| P6-03 | **Marketplace use cases** `recordPickup` / `recordDelivery` / `recordReturn` (architecture §7.2): call `custody.verifyCode` (attempts per stage, idempotent success), pickup account check, `money.recordCashConfirmation` and the postings E8, E9, E2; at every earning event (online delivery, cash pickup, COD delivery) marketplace calls money to update **`pay_person_fy_gross`** (architecture §8.15); the traveler's cash-received tap `POST /deliveries/{id}/cash-received` (required before code entry for cash and COD, custody OP-3) and code display `GET /deliveries/{id}/codes/{stage}`; the traveler's exception report `POST /deliveries/{id}/exception-report` (IN_TRANSIT → EXCEPTION, `LOSS_REPORTED` / `DAMAGE_REPORTED`, no money; description kept in `cur_exception_report` for the `CUSTODY` support case opened by backoffice in P6-07) (custody OP-18) | [BE] |
| P6-04 | Pending-sync reports and handover claims; `marketplace.sweep-pending-reports` holds reports until the deadline. **Stub →** applying a report calls the cancellation flows completed in **P7-02** (until then reports stay PENDING) | [BE] |
| P6-05 | Seat reveal per stage (`custody.sweep-reveal`), approach taps, sync alerts (`custody.sweep-sync`), overdue alerts (`custody.sweep-overdue`), plausibility (early delivery: the marketplace delivery use case places the EARLY_DELIVERY/RISK hold via `money.placeHold`; custody emits an event and backoffice opens the review item). **Review-item types added here** (this task's migration adds them to `ops_review_item.type`, as P4-08a does for `RELIABILITY_REVIEW`): **`EARLY_DELIVERY`** (from `custody.delivery.early_delivered`), **`DELIVERY_OVERDUE`** (from `custody.delivery.overdue`, HAND-013), **`PHOTO_MISSING`** (from `custody.delivery.photo_missing`, raised by `custody.sweep-photos` in P6-06), **`HANDOVER_SYNC_OVERDUE`** (from `custody.delivery.sync_overdue`, raised by `custody.sweep-sync`), **`PACKING_GAP`** (from `custody.delivery.packing_gap`, packing-gap check, `CFG-PACKING-MAX-GAP-MINUTES`) — mapping as architecture §6.3 row 15; each has a **backoffice subscriber** that opens one item per source event (`source_event_id` UNIQUE). The decision commands for these types are in **P9-02**. **Also (v1.21):** the custody §17 delivery messages — `SEAT_REVEALED`, `TRAVELER_APPROACHING` / `TRAVELER_ARRIVED` (approach taps), `DELIVERY_OVERDUE`, and the P6-03 events' `CASH_CONFIRMED`, `PICKED_UP`, `DELIVERED` (recipient messages WhatsApp-only with the `/r/:token` link; no code in any message, BR-42); the packing-gap check as a step the P6-06 evidence `complete` calls | [BE] |
| P6-06 | Evidence: uploads through P1 files, checksum, replica, `custody.sweep-photos`, `files.integrity-sweep`, staff access log; **evidence export** (architecture §8.10 item 7): originals, metadata and a manifest signed with an asymmetric key through the kernel signing port — a local Ed25519 key now, a managed key service later (custody specification OP-13; v1.22) — (ZIP + JSON manifest + detached signature), with a signature-verification test | [BE] |
| P6-07 | Recipient access: link, OTP (supersede pattern), session, codes after tap, regenerate (`POST /recipient/{token}/codes/regenerate`: same rule as P6-02 — only after the stage is locked out, otherwise **`REGENERATE_NOT_ALLOWED`**; cap → `REGEN_LIMIT_REACHED`), report (`POST /recipient/{token}/report`: a `NOT_DELIVERED` claim before the delivery deadline + `CFG-LOST-CLAIM-GRACE` → **`LOST_CLAIM_TOO_EARLY`**, architecture §8.11, §9.5) — custody emits `custody.recipient.report_submitted`; a **backoffice subscriber** opens the support case; claim-type reports are routed to disputes by a **trust subscriber added in P8-03**. The same backoffice subscriber module also handles **`access.recovery.rematch_failed`** (from P2-08) and opens a support case for it (schema §3.5), and **`custody.delivery.exception_opened`** (the traveler's exception report, custody OP-18); the read-only staff reads `GET /admin/support-cases[/{id}]` (S, O, SA; custody OP-29) are built here with their subscribers (v1.23) | [BE] |
| P6-08 | Camera pipeline and offline queue (IndexedDB + Background Sync) in `packages/ui` | [FE] |
| P6-09 | Screens: `/deliveries/:id/pack`, `/pickup`, `/deliver`, `/return`, `/report`, `/evidence`, `/trips/:id/handovers`, `/r/:token`, `/admin/deliveries`; **`@sentry/nextjs` disabled on `/r/*`** and no third-party scripts on the recipient page (TD-12) | [FE] |
| P6-09a | Backend for `/admin/deliveries`: delivery monitor queries (today, overdue, pending sync, handover claims, exceptions, early deliveries) | [BE] |
| P6-10 | Tests: HAND-001..007, HAND-013; both sides submit at once; offline entry after a pending report; **pickup vs sender cancel inside the sync window**; brute-force limits; recipient scope; **codes never in outbound messages**; counterparty regenerate before lockout → `REGENERATE_NOT_ALLOWED`, after lockout → new codes, over the cap → `REGEN_LIMIT_REACHED`; recipient-page regenerate before lockout → `REGENERATE_NOT_ALLOWED`, after lockout → new codes; recipient `NOT_DELIVERED` report before deadline + grace → `LOST_CLAIM_TOO_EARLY`, accepted after; each of `EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP` opens exactly one review item (idempotent on redelivery); `rematch_failed` opens one support case; `pay_person_fy_gross` updated once per earning event (idempotent retry); **`/r/*` check:** CSP and the served HTML load no third-party script and no Sentry SDK | [ALL] |

**Exit:** a full simulated journey from packing to delivered works on two phones, including offline code entry; a cash booking whose commission dues (E8) take the traveler above `CFG-DUES-BLOCK` restricts the account (`DUES`), and paying the dues link lifts it.

### P7 — marketplace part 2 + comms (≈ 16–19 days)

**Gate:** masked-calling sandbox.

| ID | Task | Tag |
|---|---|---|
| P7-01 | Tables: `bkg_cancellation_review`, `bkg_address_meeting`, `ntf_masked_call_session`, `ntf_call_record`, `ntf_quick_message`, `trk_timeline_event`, `trk_analytics_event` (partitioned; added to the **`platform.partitions`** job so its future partitions are created like `plt_audit_log`'s) | [BE] |
| P7-02 | Every cancellation row of architecture §8.8 (extends the P4-11 trip and parcel use cases to AAP and CONFIRMED bookings, incl. trip cancel → `ACCEPTED_AWAITING_PAYMENT → CANCELLED_BY_SYSTEM (TRIP_CANCELLED)` and the matching REQUESTED/OFFERED rows, PD-48; trip `PUBLISHED → WITHDRAWN` on "re-verification required") incl. mismatch decline with provisional refund and review (`marketplace.sweep-review-sla`); postings E10–E13; **completes** the P6-04 stub. Staff commands exposed as API now (screens in **P9-07**): **ops trip cancel** (PD-48) and **support cancel before pickup** (reason `SUPPORT`) | [BE] |
| P7-03 | Missed delivery (recipient or sender choice, first wins), traveler-caused miss (PD-52), return plan (collection or return trip, `marketplace.sweep-missed-collection`, `marketplace.sweep-return-plan`), outcomes by fault (C.8.1); postings E20, E23, E23R, E25, E25R, E28; outcomes that earn update **`pay_person_fy_gross`** through money (architecture §8.15). **Review-item type `RETURN_NEEDED`** added here (raised by `sweep-missed-collection` and the refusal flows; decision calls `marketplace.startReturnPlan`). **COD outbound on return (architecture §8.5–§8.8):** a return or ABANDONED outcome for a **COD** booking decided with sender or recipient fault, for any exception cause, posts **E25 for the outbound price** with idempotency key **`e25:outbound:<bookingId>`** (shared with the COD-refusal posting, so it is posted at most once, also enforced by the partial UNIQUE `ldg_dues_item(booking_id) WHERE source = 'COD_OUTBOUND'`; dues source `COD_OUTBOUND`; traveler outbound earning per BR-38). Ops commands exposed as API now, console screens in **P9-07**: start-return, set-fault, **change delivery stop**, **extend final-destination window (PD-05)**, **correct return fault** | [BE] |
| P7-04 | Completion sweep `marketplace.sweep-completion` (E3 + platform-share release), custody reopen (PD-28, marketplace half; the trust command `trust.reopenCustody(disputeId)` that drives it is in **P8-03**), car address meeting | [BE] |
| P7-05 | Ratings (write) and reputation; the reliability marks written by P7 outcomes run the **P4-08a** threshold check | [BE] |
| P7-06 | Masked calling, quick messages, live-location relay (LISTEN/NOTIFY; Travel Partner bus/car only; **PD-57:** shared only while the handover page is open and only in the final window; nothing stored) | [BE] |
| P7-07 | Timeline and analytics consumers; in-app notification endpoints `GET /notifications`, `POST /notifications/read` | [BE] |
| P7-08 | Screens: cancellation and outcome states on `/bookings/:id`, `/deliveries/:id/missed`, `/deliveries/:id` timeline, `/bookings/:id/rate`, `/bookings/:id/receipt`, `/notifications`, call/message/location UI | [FE] |
| P7-09 | Tests: every row of architecture §8.8 and every PRD table C.8.1 row **not decided through a dispute** end to end in alpha mode (LOST and damage rows, and E28 triggered by them, are tested in **P8-07**); ops trip cancel (PD-48) moves REQUESTED/OFFERED/AAP bookings to CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`) and handles CONFIRMED per §8.8; support cancel before pickup; **COD return with sender/recipient fault for a non-refusal cause posts E25 outbound once; COD refusal followed by a return decision does not post it twice** (`e25:outbound:<bookingId>`; a direct second `COD_OUTBOUND` dues insert for the booking is rejected by the partial UNIQUE index); `RETURN_NEEDED` raised by `sweep-missed-collection`; change delivery stop, extend final-destination window, correct return fault | [ALL] |

**Exit:** every cancellation and non-dispute outcome produces the right refund, fee, credit and reliability mark; notifications open the right screens.

### P8 — payouts + trust (≈ 16–18 days)

| ID | Task | Tag |
|---|---|---|
| P8-01 | Tables: `pay_payout`, `pay_payout_leg`, `pay_payout_item`; adds the FK `pay_release_instruction.payout_id`; `dsp_dispute`, `dsp_compensation_decision`, `dsp_appeal`, `dsp_custody_resolution_case`, `dsp_state_event`, `frd_risk_rule`, `frd_risk_flag` (`pay_person_fy_gross` already exists from P5-01) | [BE] |
| P8-02 | Daily payout run per person (`money.payout-run`): netting across roles, withholding hook (reads `pay_person_fy_gross`), **`SWITCH-PAYOUTS` re-read directly by the run** (paused → no new payouts; legs already submitted are still resolved, architecture §7.7), legs, zero-net legs, deduction release (E5, E6, E6d, E7), failure classes, UNKNOWN resolution. Netting allocations emit `money.dues.changed` (P5-07a) | [BE] |
| P8-02a | **E15 funded by netting (architecture §8.5–§8.8):** a DUES_FUNDED payable item funded by a **payout-leg netting allocation** is created PENDING_WINDOW and becomes ELIGIBLE only when that leg is PAID or SETTLED_INTERNALLY; **E7 (failed leg)** reverses that leg's E5 lines **and** the E15 lines it funded, VOIDs those DUES_FUNDED items and returns the credits to their earlier funding state (and the dues to unpaid, re-running `money.dues-policy`) | [BE] |
| P8-02b | **E23R on an IN_PAYOUT item:** E23R voids the funded share's item when PENDING_WINDOW, ON_HOLD or ELIGIBLE; when IN_PAYOUT it waits for the leg result — FAILED → item back to ELIGIBLE, then VOID; PAID or SETTLED_INTERNALLY → the amount becomes traveler dues with source `PAID_SHARE_RECOVERY`. **E23R while a netting leg is open (fix-spec S12):** when a dues item covered by E23R has an active `PAYOUT_LEG` allocation whose leg is not yet final (not PAID, SETTLED_INTERNALLY or FAILED), the traveler-fault finding is recorded at once (fee no longer owed: `ldg_dues_item.reversal_decided_at` set, so the item stops counting for allocation, netting, dues age, `DUES_BLOCKED` and PD-58; reliability mark and notifications now), and the **E23R posting (and E25R, same rule) is deferred until that leg is final**, re-checked and posted by the marketplace subscriber on `money.payout.leg_paid` / `.leg_failed` (and when trust calls `marketplace.recheckDeferredReversals(bookingId)` after a dispute becomes FINAL or an appeal reverses it, P8-03a) only when no deferral condition holds — (a) an open `PAYOUT_LEG` allocation, (b) an IN_PAYOUT funded share, (c) a `COMPENSATION_NETTING` allocation whose dispute is not FINAL (architecture §8.5.4); setting `reversal_decided_at` is the money command `money.markReversalDecided` and emits **`money.dues.changed`** (so a PD-58 `DUES` restriction can lift at once); test: sender not blocked meanwhile; if the leg FAILED, E7 runs first and E23R is computed on the restored state (smaller A_net). Nothing is reversed twice and the sender is never refunded money not collected. The same deferral covers the IN_PAYOUT funded-share case above | [BE] |
| P8-02c | **E27 in its netting form (fix-spec S12):** when a payout run nets written-off dues (sender E26 or traveler E21), the recovery posts as **E27 netting form** — no cash in; the debit is the person's payable/payout clearing through the leg, not `provider_merchant_balance`; written-off traveler dues revive **s = 0** and are never posted through E14. Traveler credits it revives become DUES_FUNDED items **PENDING_WINDOW until that leg is PAID or SETTLED_INTERNALLY**; **E7 (failed leg) also reverses these E27 lines**, VOIDs those items and lapses the credits again (and emits `money.dues.changed`) | [BE] |
| P8-03 | Disputes: raise (windows; a `NOT_DELIVERED` dispute only after the delivery deadline + `CFG-LOST-CLAIM-GRACE`, otherwise **`LOST_CLAIM_TOO_EARLY`**), decide (fault, compensation E17), appeals (one per party; the **appeal decision is ✋ by a senior administrator who is not the original decider**, App Flow §11.2, schema `dsp_appeal`; account actions — an `ACCOUNT_ACTION` appeal points at the `idn_restriction` id, or the `idn_state_event` id of a suspension), custody resolution; **`trust.reopenCustody(disputeId)`** (✋ two-person approval, PD-28; drives the P7-04 marketplace reopen); dispute SLA sweeper `trust.sweep-dispute-sla` on `dsp_dispute.sla_due_at` (architecture v1.2 §7.6), which sets the new column **`dsp_dispute.sla_alerted_at`** (due index filters `sla_alerted_at IS NULL` and the open states OPEN, IN_REVIEW, APPEALED, so each dispute alerts once per SLA period; any change of `sla_due_at`, e.g. on appeal, resets `sla_alerted_at` to NULL in the same transaction); adds the trust subscriber that routes claim-type recipient reports (from P6-07) to disputes — from then on the P6-07 backoffice subscriber **skips claim-type reports inside the DISP-001 windows** (the event's `withinClaimWindow`; custody OP-8, v1.23), so one report never creates both a case and a dispute; staff "open dispute on behalf" (App Flow §11.2) | [BE] |
| P8-03a | **E15 funded by `COMPENSATION_NETTING` (fix-spec S12):** when a compensation decision nets the paying party's dues, the DUES_FUNDED item is created **PENDING_WINDOW** and becomes ELIGIBLE only when the decision is FINAL (`dsp_dispute.status = FINAL`); an appeal that reverses the decision VOIDs the item and unfunds the credit, as E7 does for a failed leg (reversal journal with the rule code of the entry it reverses and `reverses_entry_id`; emits `money.dues.changed`). **E27 netting form through compensation netting:** written-off dues netted by a compensation decision post as E27 netting form; revived credits' items are PENDING_WINDOW until the decision is FINAL, and an appeal reversal reverses those E27 lines, VOIDs the items and the credits lapse again. trust emits **`trust.dispute.final`** when a dispute becomes FINAL and **`trust.dispute.reversed`** when an appeal reverses a decision; trust's own handler on these calls **`marketplace.recheckDeferredReversals(bookingId)`** (downward; architecture §6.3 row 6), which re-checks any E23R / E25R deferred on that compensation netting (P8-02b). **Dispute finality (architecture §8.11):** `dsp_dispute.appeal_window_ends_at` set at the first decision; sweeper **`trust.sweep-dispute-final`** moves DECIDED → FINAL once the window has passed with no appeal pending, calling `money.finaliseCompensationNetting(disputeId)` (compensation-netting items → ELIGIBLE) | [BE] |
| P8-04 | Fraud rules (event handlers + nightly), flags, seed risk rules, incl. **`TRAVELER_CLAIM_TOTAL`**: an `frd_risk_flag` (subject `USER`, the traveler) when the sum of `claim_amount_paise` of disputes raised against the traveler within `CFG-RELIABILITY-WINDOW-DAYS` is ≥ `CFG-TRAVELER-CLAIM-TOTAL` (the existing pair rule stays). **High-severity flag → automatic action** (FRAUD-001, architecture §8.11): `access.restrict(userId, 'RISK', SYSTEM)` and `money.placeHold(RISK, PERSON)` in the flag's transaction, idempotent on redelivery; the `RISK` restriction stays until a staff lift restriction (P9-07b) and the person hold until a staff release hold (App Flow §11.2 Finance; P5-06 command); dismissing the flag (P8-04a) changes neither | [BE] |
| P8-04a | **Risk actions backend (FRAUD-002; App Flow §11.2, architecture §13.4)** for the `/admin/risk` queue (O, SA ⚠, reason required): **dismiss** (flag → DISMISSED); **restrict** (`access.restrict(userId, 'RISK', STAFF)`); **suspend** (`access.suspend`); **require re-KYC** (`access.requireReverify`); **hold payouts** (`money.placeHold(RISK, PERSON)`); every action sets the flag ACTIONED with `action`, `decided_by_staff_id`, `decided_at` and writes the audit log. Trust calls access and money downward only. Tests: each action's effect and audit row; restrict and suspend run the P4-07 cascade; a `RISK` restriction is lifted only through the P9-07b lift command | [BE] |
| P8-05 | **Support cases for users (SUP-001):** `POST/GET /support/cases`, `GET /support/cases/{id}`, `POST /support/cases/{id}/messages`, categories incl. privacy correction; **money reads** `GET /me/earnings`, `GET /me/payouts`, `GET /me/payouts/{id}` | [BE] |
| P8-05a | Screens: `/money`, `/money/payouts/:id`, `/disputes*`, `/help*` | [FE] |
| P8-06 | Admin: `/admin/disputes`, `/admin/cancellation-reviews`, `/admin/custody`, `/admin/risk` | [FE] |
| P8-07 | Tests: partial leg failure never double-pays; dues payment vs payout run (and vs netting); dispute vs completion sweep; escrow sub-ledgers reach zero; posting-rule coverage 100 % except E29 (P9). **Property test: contingent credits funded ≤ dues paid at all times**, across random sequences of netting, leg PAID/SETTLED_INTERNALLY/FAILED (E7 reversing E15 **and the E27 netting lines**), **revival of written-off dues by link and by netting (E27, incl. traveler s = 0)**, compensation netting with appeal reversal, link payments and refunds; netting-funded items (E15 and E27-revived) never ELIGIBLE before their leg is PAID or SETTLED_INTERNALLY; compensation-netting items never ELIGIBLE before the dispute is FINAL. **E23R** on PENDING_WINDOW / ON_HOLD / ELIGIBLE / IN_PAYOUT (leg FAILED and leg PAID → `PAID_SHARE_RECOVERY` dues); **E23R while a netting leg is open** is deferred — leg PAID → E23R posts once on the paid state, leg FAILED → E7 then E23R on the restored state; nothing reversed twice, sender refund never exceeds what was collected. **`SWITCH-PAYOUTS` paused** → the run creates no payouts, submitted legs still resolve. **E25R deferred** while a netting leg is open, posted once like E23R; **E23R deferred on a compensation netting** until the dispute is FINAL (settled state) or the appeal reversal (restored state); a dues item netted across both legs posts only after the last leg is final; `money.markReversalDecided` emits `money.dues.changed`. **E27 netting form through compensation netting**, reversed by an appeal (credits LAPSED again). **`trust.sweep-dispute-sla`** alerts once per overdue dispute (`sla_alerted_at`), not for a FINAL dispute, and again after an appeal sets a new `sla_due_at`. **High-severity flag** places the `RISK` restriction and the person hold once (redelivery idempotent), runs the cascade; the restriction is released only by a lift and the hold only by a release hold (a dismiss releases neither). **Dispute finality:** DECIDED → FINAL only after `appeal_window_ends_at` with no appeal pending; an appeal pending at the window end keeps it open until decided; two parties' appeals pending at once keep the dispute APPEALED until both are decided, and FINAL comes only after that; compensation-netting items become ELIGIBLE only at FINAL. **Risk actions** (P8-04a). **Appeal decided by the original decider rejected.** **Dues auto-lift by netting** (P5-07a). **PRD C.8.1 LOST and damage rows end to end** (moved from P7-09), incl. E28. `LOST_CLAIM_TOO_EARLY` before the deadline + grace, accepted after; `TRAVELER_CLAIM_TOTAL` raises one flag at the threshold; `trust.reopenCustody` needs a second approver. **Failure path (architecture §15):** worker outage with payments due and a payout run pending — on restart the sweeps and the run catch up with no double action | [ALL] |

**Exit:** a daily run pays sandbox payouts with correct netting; a failed leg leaves funded credits ≤ dues paid; a dispute decision moves money correctly and can be appealed.

### P9 — backoffice (≈ 11–13 days)

| ID | Task | Tag |
|---|---|---|
| P9-01 | Tables: `prv_privacy_request`, `prv_legal_hold`, `prv_incident` | [BE] |
| P9-02 | Review-item decisions (all types are added earlier: `ROUTE_DISTANCE_FALLBACK` in P3-08, `EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE` and `PACKING_GAP` are added in P6-05, `RETURN_NEEDED` in P7-03, `RELIABILITY_REVIEW` in P4-08a and `BENEFICIARY_NAME_REVIEW` in P5-08) and the decision commands for all types, incl. the items opened since P6-05, the **`RELIABILITY_REVIEW` decision**: lift (`access.liftRestriction(…, 'RELIABILITY', STAFF)`), keep, or suspend, and the **`BENEFICIARY_NAME_REVIEW` decision** (money specification OP-14): approve → the pending account is activated as at money §12.1 step 3 (payee registration, REPLACED/VERIFIED, `markBeneficiaryChanged` only on replacement), reject → FAILED | [BE] |
| P9-03 | Support interventions (resend/rotate link, extend payment window, ops code during an incident, regenerate codes); staff **open and close a messaging incident** (`plt_messaging_incident`, through the kernel `switches` contract); console wiring for **ops trip cancel** (PD-48) and **support cancel before pickup** (`SUPPORT`) from P7-02. **Failure-path test (architecture §15): dual messaging outage** — both OTP channels down → incident open → ops-issued delivery code completes a handover → incident closed, codes never in outbound messages | [BE] |
| P9-04 | Switches UI (pause one, resume two) and approvals UI | [BE/FE] |
| P9-05 | Finance console: holds, legs, UNKNOWN items (incl. release instructions), reconciliation, refunds outside rules, adjustments, write-offs (endpoints and screen over the P5-07 `DUES_WRITE_OFF` contract, money specification OP-8), reconciliation resolve and compensation reserve balance view, fund and top-up (endpoints and screens over the P5-09 `MoneyReconciliation` / `MoneyReserve` contracts, OP-8; ADMIN-006), tax remittance (E29) | [BE/FE] |
| P9-05a | **Key rotation (architecture §10.2):** new data-key version for new writes and the background re-encryption job `platform.kms-reencrypt` for older rows; KEK yearly rotation procedure; JWT signing-key rotation with `kid` tested (old tokens verify until expiry). The rotation is rehearsed in **P11-04** | [BE] |
| P9-06 | Privacy: export (`GET /me/export`), correction, deletion (`POST /me/deletion`) with blockers and anonymisation; **cancel deletion `DELETE /me/deletion`** (only while PENDING_DELETION and before `deletion_due_at`; back to ACTIVE, or RESTRICTED if `idn_restriction` rows are open; otherwise **`DELETION_NOT_PENDING`**); a session while PENDING_DELETION is limited to `/settings/privacy`, cancel deletion and log-out — **completes** the P2 `/settings/privacy` stubs, with AUTH-006 and PRIV-002 tests (incl. cancel with and without an open restriction, `DELETION_NOT_PENDING`, and the limited session); job **`backoffice.retention`**; legal holds; incidents | [BE] |
| P9-07 | Screens: remaining `/admin/*` (users, trips, parcels, finance, support, switches, approvals, staff) incl. the App Flow §11.2 commands built earlier: start-return, set-fault, change delivery stop, extend final-destination window (PD-05), correct return fault (P7-03); ops trip cancel and support cancel before pickup (P7-02); open/close messaging incident (P9-03); reliability review decision (P9-02); beneficiary name review decision (P9-02, money specification OP-14); reopen custody ✋ (P8-03) | [FE] |
| P9-07b | Backend for `/admin/users`: ADMIN-003 user search, masked fields, reveal with reason (each reveal goes through the **owning module's contract**, which writes its own `*_sensitive_access` table, plus the audit log), restrict (`STAFF`) / suspend / **lift a restriction** (`RELIABILITY`, `RISK`, `STAFF`; never `DUES`; Ops and Senior admin ⚠, one person, with reason, per PRD v2.4 §3.5) / **reinstate a suspended account** (Senior admin only, ✋ two-person approval) — two separate commands (fix-spec S12) | [BE] |
| P9-07a | **ADMIN-002** dashboard contents (queue counts and ageing); **ADMIN-005 / TRACK-002** `/admin/bookings/:id` with full event history; **ADMIN-008** read-only audit views for the senior administrator; **ADMIN-009** CSV exports and KPI report views (PRD §11) | [BE/FE] |
| P9-08 | Authorisation-matrix tests generated from the permission map, incl. lift a restriction (O, SA ⚠; `DUES` rejected) vs reinstate a suspended account (SA ✋ only; Ops rejected) | [ALL] |

**Exit:** ops can run a day of the pilot entirely from the console without database access.

### P10 — before Stage A (≈ 11–14 days)

| ID | Task | Tag |
|---|---|---|
| P10-00a | **AWS migration (architecture AD-37, §14.2a; before any real person uses the system):** AWS CDK (TypeScript) in `infra/`: VPC, ECS Fargate (`web`, `api`, `worker` from the same images), ALB, CloudFront + WAF, KMS, Secrets Manager, S3 evidence replica with versioning and Object Lock, CloudWatch logs, EMF metrics and alarms, SNS; GitHub OIDC deploy; CI stages 9–10 wired. Supabase **Mumbai** staging project (Data API off, roles as P1-05). Re-run the AWS-only spike checks: connectivity from ECS in ap-south-1 (architecture §14.1 item 1), S3 replica with Object Lock (item 4), KMS wrap/unwrap latency and data-key cache (item 5); switch the `crypto` adapter to KMS and `files.replicate` to S3; SES adapter. Render services stopped after the AWS staging passes the E2E smoke. Any failed check → architecture draft change before Stage A | [OPS] |
| P10-00 | KYC and OCR sandbox adapters wired (stub replaced for Stage A), incl. **KYC callbacks** on `POST /webhooks/{provider}` (store + outbox, contract tests) | [BE] |
| P10-01 | E2E (Playwright, mobile Chrome + WebKit, axe) for every PRD §5 journey and every C.8.1 outcome | [ALL] |
| P10-02 | **E2E proof that nothing real can be paid, paid out or messaged in alpha** (architecture §14.4) | [ALL] |
| P10-03 | Load test (k6) at pilot sizing: NFR-PERF-01/02; **NFR-PERF-03** first contentful paint ≤ 2.5 s (Lighthouse CI on a mid-range Android profile over 4G, key screens incl. handover and `/r/:token`); **NFR-PERF-04** OTP delivered within 30 s for 95 % of requests (measured on sandbox in Stage A and re-checked on live channels in P11-02) | [BE] |
| P10-04 | Hindi copy complete (DD-6); mock-ups (DD-4, DD-5) verified on every screen; accessibility report (DD-7) | [FE] |
| P10-05 | Ops runbooks drafted (missed handover, pending-sync conflicts, custody resolution, **dual messaging outage (PD-29)**, disputes, emergency switches, incidents — PRD §12.5 item 6), with support and on-call hours per X-7 / OQ-14 | [OPS] |

### Stage A — staff alpha (~2 weeks + fixes)

- `APP_STAGE=alpha` on staging: sandbox adapters only, messages to allow-listed staff numbers, SIMULATION banner.
- Script: every journey and outcome by staff on real phones on the pilot routes (simulated parcels); daily triage; fixes with tests; final regression.
- **Exit:** no open High defects; ledger proof and reconciliation clean for the whole period.

### P11 — pre-pilot (≈ 9–11 days, architecture §16 step 10)

| ID | Task | Tag |
|---|---|---|
| P11-01 | Live adapters behind config: payment, KYC, WhatsApp, masked calling, train data, routing, OCR | [BE] |
| P11-02 | **Live payment provider end-to-end test**: orders, refunds, payout legs, netting, UNKNOWN resolution, release instructions, reconciliation (PRD §12.5 item 2); NFR-PERF-04 OTP timing on live WhatsApp | [ALL] |
| P11-03 | Full STRIDE threat model; **OWASP ASVS Level 2 checklist (NFR-SEC-03)** completed with evidence per requirement; penetration test; fix high findings (§12.5 item 5) | [ALL] |
| P11-04 | Drills: PITR restore + provider replay; worker outage with payments due (§12.5 item 7); dual messaging outage (PD-29; its runbook is §12.5 item 6); data-key rotation with re-encryption (P9-05a). (The automated versions of these failure paths run in P5-11, P8-07 and P9-03.) | [OPS] |
| P11-05 | Production: Supabase **Mumbai** production, AWS production stack, secrets, alarms, on-call routing; runbooks final (§12.5 item 6) | [OPS] |
| P11-06 | Seed production: templates, risk rules (incl. `TRAVELER_CLAIM_TOTAL`), switches (ON), Stage P config values (startup check green, incl. `CFG-PRIVACY-REQUEST-SLA-DAYS` and `CFG-TRAVELER-CLAIM-TOTAL`) | [BE] |

### Pilot readiness gate (PRD §12.5)

All ten items signed off — including counsel's funds-flow approval and car clearance, Meta business verification and WhatsApp templates, pen test fixed, drills passed, reserve funded, Stage P config set, and the product owner's written approval. Then `APP_STAGE=pilot` in production.

---

## 5. Scheduled jobs and sweepers (architecture §7.6) — where each is built

| Job / sweeper | Phase |
|---|---|
| `platform.partitions` (covers `plt_audit_log` from P1 and `trk_analytics_event` from P7-01), `platform.orphan-check`, `platform.cleanup` (incl. `plt_sweep_lease` purge), `files.replicate`; all sweepers lease through `plt_sweep_lease` | P1 |
| `comms.sweep-retry` (notification retries, architecture v1.14 §7.6; comms specification OP-1) | P2 |
| `network.train-status`; `backoffice.sweep-review-item-sla` (architecture v1.2 §7.6); `shipments.sweep-draft-retention` (never-published drafts after `CFG-DRAFT-RETENTION-DAYS`; shipments specification OP-11, v1.11) | P3 |
| `marketplace.sweep-requests`, `sweep-shipment-expiry`, `sweep-trip-progress` | P4 |
| `marketplace.sweep-payment-due`, `money.poll-pending`, `money.resolve-unknown`, `money.dues-age`, `money.writeoff-candidates`, `money.reconcile`, `ledger.balance-proof`, **`money.sweep-release-instructions`** (the handler `money.dues-policy` on `money.dues.changed` is event-driven, not scheduled) | P5 |
| `custody.sweep-reveal`, `sweep-sync`, `sweep-overdue`, `sweep-photos`, `files.integrity-sweep`, `marketplace.sweep-pending-reports` | P6 |
| `marketplace.sweep-review-sla`, `sweep-missed-collection`, `sweep-return-plan`, `sweep-completion` | P7 |
| `money.payout-run`; `trust.sweep-dispute-sla`, `trust.sweep-dispute-final` (architecture v1.2 §7.6) | P8 |
| `backoffice.retention`; `platform.kms-reencrypt` (architecture §10.2) | P9 |

## 6. Parallel tracks

| Track | Starts | Delivers by |
|---|---|---|
| Business setup (entity, GST, bank, website policies) | Now | Pilot gate |
| Meta business verification (WhatsApp) | Now | Test number by P2; templates approved by P11 |
| Vendor selection (payments first) | Now | Sandboxes per §3; live by P11 |
| Counsel and CA reviews | Now | Pilot gate |
| Design pass: DD-1, DD-2 → before P1; DD-3 component library → with P1-21; DD-4 login, home, settings → before P2; trips, parcels → before P3; matches, offers, booking → before P4; payment, dues, payout account → before P5; pack, handover, recipient page → before P6; outcomes, tracking, notifications → before P7; money, claims, help → before P8. DD-5 console: queue/detail pattern → before P3; full console → before P9. DD-7 → P10 | P0 | As listed |
| Copy file DD-6: English with each phase; Hindi complete by P10 | P2 | P10 |
| Pilot data (cities, places, distances, prices, fees) | P0 | Draft values P3; final at the pilot gate |
| Ops runbooks and support staffing | P7 | Drafts P10, final P11 |

## 7. Two-engineer split

| Engineer | Focus |
|---|---|
| **A (backend)** | Kernel, modules, ledger, payments, concurrency and failure tests, infrastructure |
| **B (frontend + integration)** | Web shell, `packages/ui`, all screens per App Flow, camera and offline, staff console, E2E, accessibility, i18n |

With one engineer, run each phase's backend tasks before its screens; the order of phases is unchanged.

## 8. Traceability

| Phase | PRD features | App Flow screens | Database Schema |
|---|---|---|---|
| P1 | NFRs, ADMIN-007 (switches), stage guards | Shell, banners, errors, staff shell | §8.6 platform |
| P2 | AUTH-001..005, USER-001..003, KYC-001..003 (stub; KYC-002 manual review backend in P3-10a), NOTIF-001 core, NOTIF-002 (incl. delivery-report webhooks), PRIV-001, ADMIN-001; account restriction model (architecture §8.1) incl. `GET /me` `restrictionReasons[]` and banner order; ADMIN-007 `SWITCH-OTP-FORCE-SMS` removed (PD-59) | Step 2 + `/`, `/home`, `/more`, `/legal/*` (`/settings/travel` from P3-05) | §5 access incl. `idn_restriction`; `adm_pending_approval` (backoffice); `ntf_template`, `ntf_notification` |
| P3 | TRIP-001..006 (TRIP-006 completion finished in P4-05 and P6-02), ROUTE-001/002, KYC-005, SHIP-001..006 (SHIP-005 expiry sweep in P4-05), PRICE-001..003, KYC-002 (manual review backend, P3-10a), ADMIN-007 publish-time switches, `ACCOUNT_RESTRICTED` / `ACCOUNT_SUSPENDED` on publish | Step 3 + `/parcels`, `/trips`, `/settings/travel` | §7; `ops_review_item` |
| P4 | MATCH-001..006, BOOK-001..003, BOOK-007, BOOK-008, RATE-002 (marks) and the reliability threshold; SHIP-005 expiry and TRIP-006 progress sweeps; ADMIN-007 switches at matching, request, offer and accept (BR-44); restriction cascade on restrict, suspend and re-verify, and resume publish on reinstatement or re-verification | Step 4 | §8.2 bookings, reputation |
| P5 | PAY-001..005, PAY-008..010, LEDGER-001, BOOK-004, **KYC-004**, PD-58 dues restriction | Step 5 | §6 (all money tables except payouts; incl. `pay_person_fy_gross`) |
| P6 | HAND-001..007, HAND-013 (incl. review-item types `EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP`), TRIP-006 (completion check) | Step 6 | §8.1; support-case tables |
| P7 | BOOK-005, BOOK-006, HAND-008..012, NOTIF-003, NOTIF-004, TRACK-001/002, RATE-001, **PAY-007 (receipt)** | Step 7 | §8.2 (reviews, address meeting), §8.5 |
| P8 | PAY-006, DISP-001..005 (incl. `LOST_CLAIM_TOO_EARLY`), FRAUD-001/002 (incl. `TRAVELER_CLAIM_TOTAL`, PD-10; FRAUD-002 risk-action backend P8-04a, screen P8-06), SUP-001, ADMIN-007 `SWITCH-PAYOUTS` | Step 8 | Payout tables, §8.3 |
| P9 | ADMIN-002..010, SUP-002, PRIV-002 (incl. cancel deletion), PRIV-003, INC-001, AUTH-006 | Step 9 | §8.4 privacy |
| P10–P11 | NFRs (incl. NFR-PERF-03, NFR-PERF-04, NFR-SEC-03), PRD §12 | Step 10 | §10, §12 |

Posting rules by phase: E1, E4, E4f, E10, E11, E14, E15, E21, E22, E24, E26, E27 (link payment) → P5; E2, E8, E9 → P6; E3, E12, E13, E20, E23, E23R, E25 (incl. COD outbound on return), E25R, E28 → P7 (E28 end to end through disputes in P8-07); E5, E6, E6d, E7, E17 → P8 (plus E15 funded by netting, E23R on IN_PAYOUT items and its deferral while a netting leg is open, and E27 in its netting form, P8-02a/b/c; E15 funded by compensation netting, P8-03a); E29 → P9.

## 9. Risks to the plan

| Risk | Effect | Mitigation |
|---|---|---|
| Payment vendor cannot meet architecture §8.5.2 | P5 blocked or money design changes | Vendor talks now; P5 on the sandbox adapter; decision before P5 |
| Meta verification delay | No real OTP for staff tests | Fake adapters until approved; start now |
| Spike changes a platform choice | P1 rework | Spike first; decisions before P1 |
| Stubs left in place | Features silently incomplete | Every stub named with its completing task (§4); stub list reviewed at each phase demo |
| Scope creep | Delays | Changes only through draft documents (architecture §19) |
| One engineer only | ~2× calendar time | Same order; backend before screens per phase |
| Legal answer changes the funds flow (PD-36) | Money rework before pilot | Funds flow isolated behind the payment port and posting rules |

## 10. Notes for the next revision of approved documents

- App Flow v1.1 §12.2 now lists `/`, `/home`, `/parcels`, `/trips`, `/more` and `/legal/*` (assigned to P2/P3 here); no change needed.
- Placements that differ from the original architecture §16 steps (ownership unchanged; fix-spec S8, S12):
  - Earlier, because earlier phases need them: notification core (comms) in P2; **`adm_pending_approval` (backoffice-owned, rank 0) created early in P2-05** with the staff tables, while the kernel provides only the two-person approval mechanism (P1-14); account restriction model (`idn_restriction`) in P2; review-item core (backoffice) in P3, with `RELIABILITY_REVIEW` in P4, the custody-raised types (`EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP`) in P6 and `RETURN_NEEDED` in P7; support-case core (backoffice) in P6; payable items and holds (money) in P5 instead of with payouts; `plt_sweep_lease` with the kernel sweep helper in P1.
  - **Reliability threshold** (marketplace) in **P4-08a**, with the first reliability marks, instead of marketplace part 2 (step 7).
  - **Release instructions** (money) in **P5-06a**, because E3/E12 platform-share releases start in P5–P7, instead of with payouts (step 8).
  - **`pay_person_fy_gross`** (money) in **P5-01**, written from P6-03 and P7, read by the payout run in P8.
  - **Deletion and cancel deletion** (`POST`/`DELETE /me/deletion`, access commands driven by the backoffice privacy flow) in **P9-06**, later than access (step 2), because deletion needs every module's `deletionBlockers` and the backoffice privacy tables; the P2 `/settings/privacy` controls stay hidden until then.
- Architecture v1.2 §16 records these placements (fix-spec S8, S12); if its wording differs, the Architecture wins.

## 11. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 27 Nov 2026 | First draft from all approved documents |
| 0.2 | 27 Nov 2026 | Independent review fixes: approvals table in P1 (H1); payable items and holds in P5 (H2); Stage A before live adapters, STRIDE, pen test and drills — new P11 (H3); every table created in the phase that first writes it (M1); kernel `files` (M2); named stubs with completing tasks (M3); notification core in P2 (M4); every job and sweeper placed (§5, M5); test gates and Stage A proofs (M6); prerequisites moved to P0/P1 (M7); design and Hindi timing (M8); missing screens (M9); live payment end-to-end test (M10); estimates include specs and widen P5/P7 (M11); totals, traceability, posting rules by phase, staff shell, CI stages 7–8 and bundle budget (Lows) |
| 0.3 | 27 Nov 2026 | Re-review fixes: forward-FK rule and approvals with staff tables in P2 (1); module ownership of P6 flows (2); named stubs, SUP-001 backend task, AUTH-006 tests moved to P9 (3); ADMIN-002/005/008/009 tasks (4); design mock-ups due before each phase (5); cross-references (6); posting-coverage target (7); PD-29 runbook (8); early placements listed (9); KYC/OCR sandboxes before Stage A, alpha allow-list, Turborepo, spike on the Mumbai staging project (10); table-creation rule reworded (11) |
| 0.4 | 27 Nov 2026 | Final review fixes: backend tasks for admin queues, delivery monitor and user search (N-1); marketplace use cases for trip and parcel changes in P4-11 (N-2); early-delivery review timing (N-3); release-instruction FK and FY-gross table timing (N-4); traceability rows (N-5); read endpoints named (N-6); one recipient report never creates both a case and a dispute (N-7); CI stages 9–10, Renovate, messaging incident, dispute on behalf, PD-31 and duplicate-webhook tests (N-8) |
| **1.0** | 27 Nov 2026 | **Approved by the product owner** (from v0.4) |
| 1.1 | 30 Nov 2026 | **Draft** — cross-document audit fixes (`docs/archive/reviews/cross-document/2026-11-30_fix-spec.md`; audit-4 H1–H6, M1–M10, L1–L4; audit-5 items 1, 5, 6, 7), citing PRD v2.4, Architecture v1.2, Schema v1.1, TRD v1.1, App Flow v1.1, Design Brief v1.1. `pay_person_fy_gross` in P5-01, updated from P6-03 and P7-03 (H1); App Flow §11.2 staff commands in P7-02/P7-03/P9-03/P9-07 (H2, L2); `trust.reopenCustody` in P8-03 (H3); `RETURN_NEEDED` in P7-03 (H4); `rematch_failed` subscriber in P6-07 (H5); TRD [VERIFY] spike task P0-09a and exit criterion (H6); trip-progress stub (M1); netting test moved to P8-07 (M2); `/settings/travel` hidden until P3-05 (M3); DB roles, grants, Data API off (M4); counterparty regenerate in P6-02 (M5); messaging and KYC webhooks (M6); LOST/damage E2E in P8-07 (M7); failure-path tests (M8); P5-04 ownership labels (M9); evidence export and key rotation P6-06, P9-05a (M10); traceability, partitions, X-7, TD-12, NFR checks, reveal and approvals ownership (L1–L4); DD-n deliverable IDs; config PRs need the product owner (§2.2). New mechanisms: P1-10 `plt_sweep_lease`; P2-08a restriction model (`idn_restriction`); P3-04/05/06 publish-time switches; P4-04 sender KYC re-check; P4-08a reliability threshold + `RELIABILITY_REVIEW`; P5-06a release-instruction state machine; P5-07a `money.dues-policy` (PD-58); P6-02 `REGENERATE_NOT_ALLOWED`; P7-02 ops trip cancel rows (PD-48); P7-03 COD outbound E25; P8-02a E15 netting funding; P8-02b E23R on IN_PAYOUT; P8-03 `LOST_CLAIM_TOO_EARLY`; P8-04 `TRAVELER_CLAIM_TOTAL`; P9-06 `DELETE /me/deletion`. Effort 145–177 → 159–191 engineer-days. **Round 2 (re-audit, fix-spec S11–S12; r2-audit-4 N-M1..N-M7, N-L1..N-L8; r2-audit-5 L1, L2, L4):** §10 lists every placement that differs from architecture §16 (reliability threshold P4-08a, release instructions P5-06a, `pay_person_fy_gross` P5-01, deletion and cancel deletion P9-06), recorded in Architecture v1.2 §16 (N-M1); `ACCOUNT_RESTRICTED` / `ACCOUNT_SUSPENDED` on trip and parcel publish, P3-04/P3-06/P3-11 (N-M2); switches beyond publish — matching, request, offer, accept, payment methods, `SWITCH-PAYOUTS`, `SWITCH-OTP-FORCE-SMS` — P2-02, P4-02..04, P4-10, P5-04, P8-02, P8-07 (N-M3); cascade on `.suspended` and `.reverify_required`, P4-07 (N-M4); new **P8-04a** FRAUD-002 risk actions (N-M5); review-item types `EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP` and their subscribers in P6-05 (N-M6); `supabase/postgres` image tag and PostGIS minor in P0-03, P0-09a, P1-03 (N-M7, L1); `restrictionReasons[]` and banner order (N-L1); recipient-page `REGENERATE_NOT_ALLOWED` and `LOST_CLAIM_TOO_EARLY` (N-L2); P5 exit seeded, real-flow check in P6 exit (N-L3); §10 App Flow note (N-L4); pooler "or direct connection" (N-L5, L2); appeal ✋ not the original decider (N-L6); two sweepers on one table (N-L7); KYC-002 / FRAUD-002 traceability (N-L8); P11-04 cites §12.5 item 6 for the dual messaging outage (L4). S12 mechanisms: E23R deferred while a netting leg is open (P8-02b); new **P8-02c** E27 netting form reversed by E7; new **P8-03a** E15 from `COMPENSATION_NETTING` waits for FINAL; release-instruction retry up to `CFG-REFUND-RETRIES` (P5-06a); `sla_alerted_at` on both SLA sweepers (P3-08, P8-03); lift restriction (O, SA ⚠) vs reinstate suspended (SA ✋) (P2-08a, P9-07b, P9-08); written-off traveler dues recovered as E27 with s = 0 (P5-07, P8-02c); property test extended (P8-07). Effort P8 14–16 → 16–18; total 161–193 engineer-days |
| 1.1 (round 3) | 1 Dec 2026 | **Draft** — round-3 final verification fixes (`2026-12-01_r3-audit-*`): automatic high-severity fraud action (P8-04); resume publish on reinstatement or re-verification (P4-07); SLA alert reset and open states (P3-08, P8-03); E23R/E25R deferral on compensation netting, `money.markReversalDecided`, `trust.dispute.final` / `.reversed`, E27 netting form through compensation netting (P8-02b, P8-03a, P8-07); `access.requireReverify` named in P2-07; dues auto-lift by reversal seeded in P5-11; review-item type `VERIFY_DELAY` dropped (no source); then the final check of these edits: compensation-outcome re-check as trust's downward call `marketplace.recheckDeferredReversals`, dispute finality (`trust.sweep-dispute-final`), fraud hold released only by release hold |
| **1.1** | 1 Dec 2026 | **Approved by the product owner** (together with the other six cross-document audit-fix documents; final verification rounds 1–3 in `docs/archive/reviews/cross-document/`) |
| 1.2 Draft | 8 Dec 2026 | Interim Render hosting (architecture v1.3 AD-37, §14.2a; TRD v1.2 TD-21): P0-04, P0-07, P0-08 run against Render and the dev project, AWS-only checks moved to the new **P10-00a** AWS migration; P1-18, P1-19 deploy to Render; prerequisites re-timed (Render at P0, AWS and Mumbai staging at P10); P0-02 pnpm without Corepack; effort P1 14–17, P10 11–14, total 164–197 |
| **1.2** | 8 Dec 2026 | **Approved by the product owner** (together with Architecture v1.3, TRD v1.2 and Implementation Plan v1.2: interim Render hosting) |
| 1.3 Draft | 9 Dec 2026 | Foundation-spike outcomes (`docs/approved/technical-decisions/GOPARCEL_SPIKE_REPORT.md` v1.0): P0 exit met; P0-09 (routing and train data) moved to a gate before P3; prerequisites updated (Mumbai dev project, Docker, Render, Storage keys) |
| **1.3** | 9 Dec 2026 | **Approved by the product owner** (together with Spike Report v1.0, Architecture v1.4, TRD v1.3 and Implementation Plan v1.3: foundation-spike outcomes) |
| 1.4 Draft | 11 Dec 2026 | PD-59 / architecture AD-38 WhatsApp-only messaging (`docs/approved/technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0): prerequisites (Meta test number and business verification instead of SMS sandbox and DLT); P2-02 WhatsApp adapter only, plus removing `SWITCH-OTP-FORCE-SMS` from code seeded in P1; P2-09, P2-12, P5-08, P11-01, P11-02, Stage P gate, long-lead table, P2 phase map, risks |
| **1.4** | 11 Dec 2026 | **Approved by the product owner** (together with PRD v2.5, Architecture v1.6, Schema v1.3, App Flow v1.2, Implementation Plan v1.4 and platform specification v1.4: WhatsApp-only messaging, PD-59) |
| **1.5** | 12 Dec 2026 | **Approved with the P2-05 pull request** (access specification OP-13, OP-15): P2-05 names staff account creation and the backoffice approval endpoints built in P2; the approval screens stay in P9-07 |
| **1.6** | 12 Dec 2026 | **Approved with the P2-09 pull request** (comms specification OP-1): §5 row `comms.sweep-retry` in P2 |
| **1.7** | 13 Dec 2026 | **Approved with the P3-01 pull request** (network specification OP-6): P3-01 table list adds `rte_trip_delay` |
| **1.8** | 14 Dec 2026 | **Approved with the P3-02 pull request** (shipments specification OP-10): P3-02 wording — seeds the config values of `CFG-DISTANCE-BANDS` and `PRICE_TABLE` (alpha-draft), not the tables; P3-07 adds the handler `shipments.sync-price-config`, which also projects the current values once when first deployed |
| **1.9** | 14 Dec 2026 | **Approved with the P3-03 pull request** (network specification OP-23): P3 gate — built and merged on the fake train-data and routing adapters; the vendor sandbox, its contract tests and the exit demo on real schedule data are a follow-up task; prerequisites row updated |
| **1.10** | 14 Dec 2026 | **Approved with the P3-04 pull request** (network specification OP-9): P4-05 — `sweep-trip-progress` also moves a trip still PENDING_VERIFICATION at `first_departure_at` to EXPIRED (network command `trips.expire`) |
| **1.11** | 28 Dec 2026 | **Approved with the P3-06 pull request** (shipments specification OP-11): §5 lists the P3 sweeper `shipments.sweep-draft-retention` (built with P3-06, with the PD-42 handler `shipments.delete-reset-drafts`) |
| **1.12** | 28 Dec 2026 | **Approved with the P3-10a pull request** (backoffice specification OP-6, network specification OP-14): P3-10 adds the Vehicles tab of `/admin/kyc`; P3-10a adds the vehicle-document decisions (`VEHICLE_REVIEW_DECIDE`) |
| **1.13** | 29 Dec 2026 | **APPROVED by the product owner with the P4-02 pull request** (marketplace specification OP-10): the P4-02 row names its stub — `money.dues.cashThrottled` returns an empty set until P5-07. No other change |
| **1.14** | 29 Dec 2026 | **APPROVED by the product owner with the P4-06 pull request** (marketplace specification OP-31): the P4-06 row adds the booking notifications of marketplace specification §16 (templates, seeds, catalogue; Meta submission by the product owner). No other change |
| **1.15** | 29 Dec 2026 | **APPROVED by the product owner with the P4-08 pull request** (marketplace specification OP-14): the P4-08 row adds the sender's cancel while awaiting payment (same endpoint, no money effect before P5). No other change |
| **1.16** | 29 Dec 2026 | **APPROVED by the product owner with the P4-11 pull request** (marketplace specification OP-15, OP-27): the P4-11 row adds the behaviour with ACCEPTED_AWAITING_PAYMENT / CONFIRMED bookings until P7-02, names expiry (P4-05) and trip withdraw (P4-07) as already built, and moves the four routes to marketplace. No other change |
| **1.17** | 31 Dec 2026 | **APPROVED by the product owner with the P5-07 pull request** (money specification OP-8, part): P5-07 — write-off commands are the `MoneyDues` contract and the `DUES_WRITE_OFF` approval handler; P9-05 — adds the write-off endpoints and screen. The P5-09 clause comes with P5-09 |
| **1.18** | 31 Dec 2026 | **APPROVED by the product owner with the P5-08 pull request** (money specification OP-14): P9-02 lists `BENEFICIARY_NAME_REVIEW` (added in P5-08) and its approve/reject decision command; P9-07 its screen |
| **1.19** | 31 Dec 2026 | **APPROVED by the product owner with the P5-09 pull request** (money specification OP-8, last part): P5-09 — reconciliation and reserve commands are the `MoneyReconciliation` / `MoneyReserve` contracts and the `RESERVE_FUND` / `RESERVE_TOP_UP` approval handlers (`RECONCILIATION_RESOLVE` audited); P9-05 — adds their endpoints and screens |
| **1.20** | 1 Jan 2027 | **APPROVED by the product owner with the P6-03 pull request** (custody specification OP-3, OP-18): P6-03 — adds the cash-received tap `POST /deliveries/{id}/cash-received` (OP-3), code display `GET /deliveries/{id}/codes/{stage}`, and the traveler's exception report `POST /deliveries/{id}/exception-report` (IN_TRANSIT → EXCEPTION, no money; description in `cur_exception_report`; `CUSTODY` support case by backoffice in P6-07) (OP-18) |
| **1.21** | 1 Jan 2027 | **APPROVED by the product owner with the P6-05 pull request** (custody specification v1.3 §17): P6-05 also builds the custody §17 delivery messages no task owned (`SEAT_REVEALED`, `TRAVELER_APPROACHING` / `TRAVELER_ARRIVED`, `DELIVERY_OVERDUE`, and the P6-03 events' `CASH_CONFIRMED`, `PICKED_UP`, `DELIVERED`) and the packing-gap check that P6-06 wires into the evidence upload |
| **1.22** | 1 Jan 2027 | **APPROVED by the product owner with the P6-06 pull request** (custody specification OP-13): P6-06 row — the export is signed through the kernel signing port with a local Ed25519 key (a managed key service can replace it later), not a KMS key in P6 |
| **1.23** | 1 Jan 2027 | **APPROVED by the product owner with the P6-07 pull request** (custody specification OP-8, OP-18, OP-29): P6-07 — the backoffice subscriber also opens a support case for `custody.delivery.exception_opened`; the read-only staff support-case list and detail (moved from the P6-09a monitor work, OP-29) are built with the subscribers; P8-03 — the backoffice subscriber skips only claim-type reports inside the DISP-001 windows (`withinClaimWindow`) |

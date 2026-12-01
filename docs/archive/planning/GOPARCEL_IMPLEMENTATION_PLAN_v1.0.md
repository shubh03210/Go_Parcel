# GoParcel — Implementation Plan

| Item | Value |
|---|---|
| Document | GoParcel Implementation Plan (exact build sequence, tasks, gates, definition of done) |
| Version | **1.0 — APPROVED** by the product owner on 27 November 2026 (from draft v0.4) |
| Date | 27 November 2026 |
| Product owner | Shubham |
| Builds on | All approved documents: PRD v2.3 · Architecture v1.1 (§14.1 spike, §16 build sequence, §19 change control) · TRD v1.0 · App Flow v1.0 (§12 phase mapping) · UI/UX Design Brief v1.0 · Database Schema v1.0 |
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

The order follows architecture §16, including step 10: **Stage A → fixes → real adapters → STRIDE, pen test, drills → pilot readiness gate**. A few foundations are deliberately built earlier than their §16 step because earlier phases need them; they are listed in §10.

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
| P0 | 1 (spike) | Proven platform choices; repo pushed; local stack | 3–4 |
| P1 | 1 (kernel) | Production-shaped empty system on staging; app and staff shells | 14–17 |
| P2 | 2 | Login, sessions, staff, profile, KYC stub, recovery; notification core; home | 10–12 |
| P3 | 3 | Trips with route distance; parcels; pricing; review-item core | 11–13 |
| P4 | 4 | Matching, requests, offers, alerts, safe acceptance | 11–13 |
| P5 | 5 | Payments (sandbox), refunds, ledger, dues, payable items, holds, beneficiaries | 16–19 |
| P6 | 6 | Deliveries, handover codes, offline, evidence, recipient page, support-case core | 14–17 |
| P7 | 7 | All cancellations and outcomes, returns, ratings, calls, messages, timeline, analytics | 15–18 |
| P8 | 8 | Payout run with legs and netting; disputes, appeals, fraud | 12–14 |
| P9 | 9 | Full staff console, switches UI, approvals UI, finance, privacy, retention | 10–12 |
| P10 | 10 (before Stage A) | E2E and load green; copy and mock-ups applied; runbooks drafted | 6–8 |
| Stage A | 10 | Staff alpha (~2 weeks) + fixes | 15–20 |
| P11 | 10 (after Stage A) | Live adapters proven end to end; STRIDE, pen test, drills; production | 8–10 |
| **Total** | | | **≈ 145–177 engineer-days** — about **4.5–5.5 months with 2 engineers** (some phases do not split perfectly), about **7–8.5 months with 1** |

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

### 2.3 Definition of done (every task)

- Follows the approved documents; anything not covered raised as a draft change.
- **Test gates (TRD §7):** unit tests for every rule and transition touched; ≥ 90 % line coverage on `domain/` folders; **every posting rule** used has a unit test (100 % of E1–E29, E4f, E6d, E23R, E25R by the end of P9); integration test for every typed SQL function; **HTTP tests for every endpoint touched** (happy path + authorisation + idempotency); contract tests for every adapter touched (recorded sandbox responses); the module spec's acceptance-criteria tests.
- Lint, types, layer rules, migration and raw-SQL registry checks pass; generated client in sync.
- Screens: strings only through `next-intl` keys with English text (Hindi filled from the copy file D-6 — complete before Stage A); axe checks pass; works at 320 px; JavaScript budget ≤ 170 KB on handover and recipient pages (TD-13).
- No new state name, error code, event name, config or switch key outside `packages/contracts`.
- Deployed to staging and smoke-tested.

---

## 3. Prerequisites and external gates

| Item | Needed before | Owner | Status (27 Nov 2026) |
|---|---|---|---|
| Docker Desktop running and on PATH | P0 | Product owner | Installed, not running |
| Git identity | P0 | Product owner | ✅ |
| Docs branch pushed and merged to `main` | P0 | Engineer | Local commits, not pushed |
| Dev Supabase project | P0 | Product owner | ✅ (Seoul; fine for development) |
| New dev database password | P0 | Product owner | Pending |
| Supabase Storage keys (dev) | **P0** (spike P0-07) | Product owner | Pending |
| AWS account (ap-south-1), billing alerts, deploy access | **P0** (spike P0-04, P0-08) | Product owner | Pending |
| Train schedule/status + routing vendor sandbox | **P0** (spike P0-09) | Product owner | Pending (OQ-19) |
| Staging Supabase project in **Mumbai** | **P0** (the spike's connectivity test P0-04 runs against it; the Seoul dev project is not representative) | Product owner | Pending |
| Domain + DNS access | P1 | Product owner | Pending |
| Sentry projects (api, web) | P1 | Engineer | CLI signed in |
| Design D-1 (logo SVG, favicon/PWA icons) and D-2 (tokens) | **P1** (shell, PWA manifest) | Designer / engineer | Pending |
| Design D-4 / D-5 mock-ups for each phase's screens (schedule in §6); D-6 copy file (English first) | **Before the phase that builds the screen** | Designer / product owner | Pending |
| SMS + WhatsApp **sandbox** accounts | P2 (real OTP to staff phones) | Product owner | Pending (DLT and Meta verification are long-lead) |
| Pilot cities, places, city-pair distances | P3 | Product owner / ops | Pending (OQ-13) |
| Draft values: sizes, weight caps, bands, price table, minimum commission, fees | P3 (draft values enough for Stage A) | Product owner | Pending (OQ-12, OQ-16) |
| **Payment vendor sandbox** meeting architecture §8.5.2 | **P5** | Product owner | Pending (OQ-19) |
| Masked-calling vendor sandbox | P7 | Product owner | Pending |
| Hindi copy (D-6 complete) | P10 | Product owner | Pending |
| KYC and OCR vendor sandboxes (architecture §18 X-2) | P10 (before Stage A) | Product owner | Pending |
| **Live** accounts for all vendors | P11 | Product owner | Pending |
| Business entity, GST, current account, website policies, DLT, Meta verification | Pilot gate | Product owner | Pending — start now (2–4 weeks lead) |
| Counsel (funds flow PD-36, car R-01, railway rules, retention) and CA (GST/TDS, postings) | Pilot gate | Product owner | Pending |
| All Stage P config values (Appendix A); reserve funded | Pilot gate | Product owner | Pending |

---

## 4. Phase details

### P0 — Setup and foundation spike (≈ 3–4 days)

| ID | Task | Tag |
|---|---|---|
| P0-01 | Push the docs branch, merge to `main`, protect `main`, enable GitHub Actions | [ALL] |
| P0-02 | Local tools: Node 26 LTS, Corepack + pnpm, Docker running, VS Code extensions (TRD §9) | [ALL] |
| P0-03 | Throwaway `spike/` folder: minimal Nest + Prisma + pg-boss + Postgres 17/PostGIS in Docker | [BE] |
| P0-04 | Supabase connectivity from ECS in ap-south-1 (session pooler/IPv4, Prisma through it, connection budget incl. pg-boss and the AD-30 LISTEN connection) | [OPS] |
| P0-05 | pg-boss: worker-only start, schema installed by owner role, singleton keys, two workers + lease sweeper | [BE] |
| P0-06 | Prisma decision rule (PD-38): ALS transactions, typed `FOR UPDATE`, savepoint, 100-way concurrent accept, drift check → keep Prisma or move runtime to Kysely | [BE] |
| P0-07 | Storage: signed upload URLs, S3 replica with Object Lock, confirm Storage objects are not in DB backups | [BE] |
| P0-08 | KMS wrap/unwrap latency from ECS; data-key cache | [OPS] |
| P0-09 | Routing and train data: one vendor returns segment distances and a schedule with km | [BE] |
| P0-10 | Spike report → `docs/drafts/technical-decisions/GOPARCEL_SPIKE_REPORT.md`; any architecture change → Architecture draft v1.2 | [ALL] |

**Exit:** every [VERIFY] in architecture §14.1 proven or replaced by its fallback; decisions approved.

### P1 — Monorepo, kernel, CI, shells (≈ 14–17 days)

| ID | Task | Tag |
|---|---|---|
| P1-01 | Monorepo with pnpm workspaces + **Turborepo**: `apps/api` (with `main.ts` + `worker.ts`), `apps/web`, `packages/{contracts,api-client,ui,config-eslint,config-ts}`, `infra/` | [ALL] |
| P1-02 | TS strict, ESLint, Prettier, lefthook, **dependency-cruiser layer rules** + event-subscription registry test | [ALL] |
| P1-03 | Docker Compose local stack (Postgres 17 + PostGIS, fake-provider stub server); `pnpm dev` | [OPS] |
| P1-04 | Env validation (Zod); `.env.example` sync check | [BE] |
| P1-05 | Prisma: schema `app`, extensions migration, `raw-objects.yaml` + CI test | [BE] |
| P1-06 | Kernel `db`: ALS transactions, `lockSet()`, typed SQL, retry wrapper | [BE] |
| P1-07 | Kernel `clock`, `errors`, request ID | [BE] |
| P1-08 | Kernel `idempotency` (savepoint, encrypted stored response, attempt-counter rule) — `plt_idempotency_record` | [BE] |
| P1-09 | Kernel `outbox` + relay + `plt_outbox`, `plt_processed_event`; pg-boss wrapper (worker only) | [BE] |
| P1-10 | Kernel `sweep` lease helper | [BE] |
| P1-11 | Kernel `config` registry (all Appendix A keys) — `plt_config_value`, `plt_config_change` — + Stage P startup check | [BE] |
| P1-12 | Kernel `switches` — `plt_switch`, `plt_switch_change`, `plt_messaging_incident`; seed all switches ON | [BE] |
| P1-13 | Kernel `crypto` (KMS adapter + local fake, blind-index keys incl. the shared phone key, CSPRNG) | [BE] |
| P1-14 | Kernel `audit` (`plt_audit_log`, partitioned) + `platform.partitions` job; `approvals` mechanism code (its table arrives with the staff tables in P2-05); `authz` guards; `rate-limit` (`plt_rate_limit_bucket`); `stage` guard (**startup fails if live credentials are present in alpha**, architecture §14.4) | [BE] |
| P1-15 | **Kernel `files`**: signed upload/download URLs, checksum verification, replica copy job `files.replicate`, `files.integrity-sweep` skeleton (M2) | [BE] |
| P1-16 | Logging (pino + redaction test), Sentry, EMF metrics; `/healthz`, `/readyz` | [BE] |
| P1-17 | Jobs: `platform.orphan-check`, `platform.cleanup` | [BE] |
| P1-18 | CI pipeline: lint, types, unit, integration, migration + registry, build, **deploy to staging, E2E smoke** (architecture §14.3 stages 1–8), gitleaks, `pnpm audit`, **JS bundle budget check**; stages 9–10 (manual approval, rolling production deploy, rollback to the previous task definition) wired now and first used in P11; Renovate for dependency updates (TD-18) | [OPS] |
| P1-19 | AWS CDK: VPC, ECS (web, api, worker), ALB, CloudFront + WAF, KMS, Secrets Manager, S3 replica, CloudWatch alarms, SNS; GitHub OIDC deploy to staging | [OPS] |
| P1-20 | Web shell: app/admin host middleware, `/api/v1` proxy, tokens (Design Brief §4–§9), layout, header, bottom nav, banners incl. SIMULATION, error pages, skeletons, next-intl, PWA manifest + icons (D-1) | [FE] |
| P1-21 | `packages/ui` base components (Design Brief §10) + preview page | [FE] |
| P1-22 | **Staff console shell** on `admin.<domain>` (layout, sidebar, empty dashboard) | [FE] |
| P1-23 | Generated API client pipeline + drift check | [ALL] |

**Exit:** staging deploys from `main`; SIMULATION banner; kernel integration tests pass (concurrent idempotency duplicates, outbox relay, two-worker lease sweeper, deadlock retry, signed uploads); layer lint enforced.

### P2 — access + notification core + home (≈ 10–12 days)

| ID | Task | Tag |
|---|---|---|
| P2-01 | Tables: `idn_user`, `idn_otp_challenge`, `idn_session`, `idn_staff_user`, `idn_staff_role_grant`, `idn_sensitive_access`, `usr_profile`, `usr_consent`, `usr_saved_recipient`, `kyc_record`, `kyc_attempt`, `kyc_face_reference`, `kyc_dedup_signal`, `idn_state_event`, `kyc_state_event`; views `idn_v_user_status`, `kyc_v_kyc_status` | [BE] |
| P2-02 | `platform/messaging`: WhatsApp + SMS adapters (fake + sandbox), fallback, OTP budgets, circuit breaker; **alpha allow-list** — in `APP_STAGE=alpha` messages go only to allow-listed staff numbers (architecture §14.4); opens a `plt_messaging_incident` when both OTP channels fail (architecture §14.5) | [BE] |
| P2-03 | OTP request/verify (constant response, atomic consume, attempts after rollback) | [BE] |
| P2-04 | Sessions: EdDSA JWT, rotating refresh, reuse detection, logout, logout-all, revocation guard | [BE] |
| P2-05 | Staff login (OTP + TOTP); **`adm_pending_approval`** table + seed of the first senior administrators; role grants through two-person approvals | [BE] |
| P2-06 | Profile, preferences, consents, re-consent | [BE] |
| P2-07 | KYC stub adapter, KYC states, resume-after-KYC (`returnTo`, `resume`) | [BE] |
| P2-08 | Recovery and recycled numbers (selfie re-match stub, no-KYC reset, phone release), phone change, restrict/suspend commands + events | [BE] |
| P2-09 | **Notification core (M4):** comms consumer, `ntf_template`, `ntf_notification` (incl. in-app rows), WhatsApp/SMS sending with fallback and dead letters, deep-link rule; templates added by each later phase | [BE] |
| P2-10 | Screens: `/`, `/login*`, `/recover`, `/onboarding/profile`, **`/home` (Send/Travel tabs, USER-003)**, **`/more`**, `/settings*`, `/account/status`, `/kyc*`, **`/legal/*` (PRIV-001)**, `/admin/login` (M9) | [FE] |
| P2-11 | OTP/code input component | [FE] |
| P2-12 | Tests: AUTH-001..005, concurrent OTP verify, refresh reuse, enumeration-safe timing, admin host isolation, CSRF | [ALL] |

**Stubs →** account-status "Pay dues" shows no dues until **P5-07**; the account-status **Appeal** button is hidden until **P8-03**; `/settings/privacy` **Download my data** and **Delete account** are hidden until **P9-06** (AUTH-006 and PRIV-002 are tested there).

**Exit:** a staff tester logs in with a real sandbox OTP, completes stub KYC, sees the KYC notification, logs out of all devices; staff logs in with TOTP.

### P3 — network + shipments + review-item core (≈ 11–13 days)

| ID | Task | Tag |
|---|---|---|
| P3-01 | Tables: `rte_city`, `rte_place`, `rte_city_pair_distance`, `rte_segment_distance`, `rte_trip`, `rte_trip_stop`, `rte_trip_capacity`, `rte_trip_weight`, `rte_ticket_proof`, `rte_sensitive_access`, `rte_state_event`, `trv_traveler_profile`, `trv_vehicle`, `trv_vehicle_document`, `trv_state_event`, `shp_category`, `shp_shipment`, `shp_declaration`, `shp_sensitive_access`, `shp_state_event`, `prc_distance_band`, `prc_price_table`, `prc_quote`; views `rte_v_matchable_stop`, `trv_v_cash_eligibility` | [BE] |
| P3-02 | Seeds: pilot cities, places, city-pair distances, distance bands, draft price table, categories | [BE] |
| P3-03 | Train data + routing ports (fake + sandbox); route distance and segment cache; fallback flag; job **`network.train-status`** | [BE] |
| P3-04 | Trips (network commands; from P4 the multi-aggregate versions run through P4-11): draft/autosave, publish, ticket upload (P1 files) + OCR stub, edit rules (`TRIP_LOCKED`), cancel with reason, delay with reason, overlap exclusion | [BE] |
| P3-05 | Travel Partner profile (cash opt-in), vehicles and documents (KYC-005) | [BE] |
| P3-06 | Shipments (shipments commands; from P4 withdraw/cancel/expiry run through P4-11): draft/autosave, declaration, publish (KYC gate, switches, **dues check through `money` contract — stub returns "no dues" until P5-07**), withdraw, cancel | [BE] |
| P3-07 | Pricing function, quotes, draft estimate | [BE] |
| P3-08 | **Review-item core (backoffice):** `ops_review_item` (`booking_id`, `delivery_id` FKs added in P4-01 and P6-01), `ops_state_event`, event subscriber; first type `ROUTE_DISTANCE_FALLBACK` (later phases add types) | [BE] |
| P3-09 | Screens: `/travel/*`, `/trips`, `/trips/new`, `/trips/:id*`, `/parcels`, `/parcels/new`, `/parcels/:id`, `/parcels/:id/edit`, `/parcels/:id/declaration` | [FE] |
| P3-10 | Admin: `/admin/kyc`, `/admin/tickets`, `/admin/routes` | [FE] |
| P3-10a | Backend for those queues: KYC-002 approve / reject / ask to resubmit; TRIP-002 ticket decision (PENDING_VERIFICATION → PUBLISHED, or → DRAFT with reason); route-distance accept fallback / override segment distance (App Flow §11.2) | [BE] |
| P3-11 | Tests: TRIP-001..006, SHIP-001..006, PRICE-001..003, distance and rounding properties | [ALL] |

**Exit:** a Travel Partner publishes a train trip with prefilled stops and route distance; a sender publishes a parcel and sees an estimate.

### P4 — marketplace part 1 (≈ 11–13 days)

| ID | Task | Tag |
|---|---|---|
| P4-01 | Tables: `bkg_booking` (`delivery_id` FK added in P6-01; adds the `ops_review_item.booking_id` FK), `bkg_pending_report`, `bkg_state_event`, `mtc_alert_log`, `rep_rating`, `rep_reliability_mark`; views `bkg_v_traveler_exposure`, `rep_v_reputation` | [BE] |
| P4-02 | Matching query (all filters, short-halt flag, price per result, sort arrival/rating/price) + reverse query | [BE] |
| P4-03 | Requests (limit 3), offers (limit 5), quotes attached, withdraw/reject/decline | [BE] |
| P4-04 | Accept transaction (architecture §7.3). **Stub →** a cash acceptance sets CONFIRMED and calls `custody.createDelivery`, which is a no-op until **P6-02**; dues read through the P3 stub until **P5-07** | [BE] |
| P4-05 | Sweepers: `sweep-requests`, `sweep-shipment-expiry`, `sweep-trip-progress` | [BE] |
| P4-06 | Match alerts both ways with daily cap (sent through the P2 notification core) | [BE] |
| P4-07 | Restriction cascade handler (trips WITHDRAWN, parcels to DRAFT, requests and AAP cancelled, CONFIRMED flagged) | [BE] |
| P4-08 | Reliability marks for withdrawals while awaiting payment (PD-17) | [BE] |
| P4-09 | Screens: `/parcels/:id/matches*`, `/parcels/:id/offers`, `/trips/:id/open-parcels*`, `/bookings`, `/bookings/:id` (request, offer, accept states) | [FE] |
| P4-11 | **Marketplace use cases for trip and parcel changes** (architecture §7.2): trip edit (material change), trip cancel and trip withdraw; parcel withdraw, cancel and expiry — each locks in canonical order and moves REQUESTED/OFFERED bookings to CANCELLED_BY_SYSTEM (`TRIP_CHANGED`, `TRIP_CANCELLED`, `PARCEL_WITHDRAWN`, `PARCEL_CANCELLED`, `PARCEL_EXPIRED`), calling the network/shipments commands from P3-04/P3-06 inside. **Extended to AAP and CONFIRMED bookings in P7-02.** | [BE] |
| P4-10 | Concurrency suite: same parcel via request and offer, capacity race, custody cap incl. AAP, accept vs withdraw/cancel/restriction | [BE] |

**Exit:** two staff testers race to accept one parcel — exactly one wins.

### P5 — money: payments, ledger, dues, payable items, holds (≈ 16–19 days)

**Gate:** payment vendor sandbox.

| ID | Task | Tag |
|---|---|---|
| P5-01 | Tables: `pay_payment_attempt`, `pay_provider_event`, `pay_provider_call`, `pay_refund`, `pay_cash_confirmation`, `pay_dues_payment_link`, `pay_beneficiary`, **`pay_payable_item`, `pay_hold`** (H2), `pay_release_instruction` (`payout_id` FK added in P8-01), `pay_reconciliation_item`, `pay_state_event`, `ldg_account`, `ldg_journal_entry`, `ldg_posting`, `ldg_party_balance`, `ldg_dues_item`, `ldg_dues_allocation`, `ldg_contingent_credit`, `ldg_state_event`; view `ldg_v_party_dues` | [BE] |
| P5-02 | Ledger core: chart-of-accounts seed, posting API, append-only and deferred-balance triggers, sub-ledger rules, party balance, job **`ledger.balance-proof`** | [BE] |
| P5-03 | Payment port + sandbox adapter (all architecture §8.6 operations); provider truth, amount/order check, webhooks (store + outbox, 503 on DB down) | [BE] |
| P5-04 | Checkout, capture (E1), automatic refund rule, `marketplace.sweep-payment-due` with check-before-expire and 15-minute defer (PD-31), job **`money.poll-pending`**. **Stub →** confirmation calls `custody.createDelivery` (no-op until **P6-02**) | [BE] |
| P5-05 | Refunds (E10, E11) with UNKNOWN resolution (`money.resolve-unknown`) and retry references | [BE] |
| P5-06 | Payable items and holds: create/transition items, **place/release hold commands** for every hold type, platform-share release instructions (E4, E4f via reconciliation) | [BE] |
| P5-07 | Dues: items, allocations oldest-first, one open link, overpayment refund (E14, E15), contingent credits, **`money.dues-age`** hard block, **`money.writeoff-candidates`**, write-off commands (E21, E26) and revival (E27). **Completes** the P3/P4 dues stubs. | [BE] |
| P5-08 | Beneficiaries for senders and Travel Partners (validation, payee registration, SMS OTP + selfie, hold only on replacement) | [BE] |
| P5-09 | Reconciliation job **`money.reconcile`** (item types, reconciliation holds, E24, E22 reserve commands) | [BE] |
| P5-10 | Screens: `/bookings/:id/pay*`, `/money/dues`, `/money/payout-account` | [FE] |
| P5-11 | Ledger property tests; failure paths (timeouts → UNKNOWN, duplicate and out-of-order webhooks, FAILED-then-SUCCEEDED, capture after expiry, webhook with DB down, provider unreachable at the payment deadline — PD-31); concurrency: capture vs expiry, dues payment vs netting | [BE] |

**Exit:** a sandbox payment confirms a booking; a late capture is refunded automatically; ledger proof passes on random sequences.

### P6 — custody + support-case core (≈ 14–17 days)

| ID | Task | Tag |
|---|---|---|
| P6-01 | Tables: `cur_delivery`, `cur_handover_stage`, `cur_handover_code`, `cur_handover_claim`, `cur_custody_event`, `cur_evidence`, `cur_evidence_access`, `cur_recipient_otp`, `cur_recipient_session`, `cur_sensitive_access`, `cur_state_event`; adds FKs `bkg_booking.delivery_id` and `ops_review_item.delivery_id`; **`ops_support_case`, `ops_support_message`** (backoffice support-case core, first used by the recipient report) | [BE] |
| P6-02 | Delivery creation on confirm (**completes** the P4/P5 stubs); codes per stage round; recipient token; recipient link sent through the notification core | [BE] |
| P6-03 | **Marketplace use cases** `recordPickup` / `recordDelivery` / `recordReturn` (architecture §7.2): call `custody.verifyCode` (attempts per stage, idempotent success), pickup account check, `money.recordCashConfirmation` and the postings E8, E9, E2 | [BE] |
| P6-04 | Pending-sync reports and handover claims; `marketplace.sweep-pending-reports` holds reports until the deadline. **Stub →** applying a report calls the cancellation flows completed in **P7-02** (until then reports stay PENDING) | [BE] |
| P6-05 | Seat reveal per stage (`custody.sweep-reveal`), approach taps, sync alerts (`custody.sweep-sync`), overdue alerts (`custody.sweep-overdue`), plausibility (early delivery: the marketplace delivery use case places the EARLY_DELIVERY/RISK hold via `money.placeHold`; custody emits an event and backoffice opens the review item) | [BE] |
| P6-06 | Evidence: uploads through P1 files, checksum, replica, `custody.sweep-photos`, `files.integrity-sweep`, staff access log | [BE] |
| P6-07 | Recipient access: link, OTP (supersede pattern), session, codes after tap, regenerate, report — custody emits `custody.recipient.report_submitted`; a **backoffice subscriber** opens the support case; claim-type reports are routed to disputes by a **trust subscriber added in P8-03** | [BE] |
| P6-08 | Camera pipeline and offline queue (IndexedDB + Background Sync) in `packages/ui` | [FE] |
| P6-09 | Screens: `/deliveries/:id/pack`, `/pickup`, `/deliver`, `/return`, `/report`, `/evidence`, `/trips/:id/handovers`, `/r/:token`, `/admin/deliveries` | [FE] |
| P6-09a | Backend for `/admin/deliveries`: delivery monitor queries (today, overdue, pending sync, handover claims, exceptions, early deliveries) | [BE] |
| P6-10 | Tests: HAND-001..007, HAND-013; both sides submit at once; offline entry after a pending report; **pickup vs sender cancel inside the sync window**; brute-force limits; recipient scope; **codes never in outbound messages** | [ALL] |

**Exit:** a full simulated journey from packing to delivered works on two phones, including offline code entry.

### P7 — marketplace part 2 + comms (≈ 15–18 days)

**Gate:** masked-calling sandbox.

| ID | Task | Tag |
|---|---|---|
| P7-01 | Tables: `bkg_cancellation_review`, `bkg_address_meeting`, `ntf_masked_call_session`, `ntf_call_record`, `ntf_quick_message`, `trk_timeline_event`, `trk_analytics_event` (partitioned) | [BE] |
| P7-02 | Every cancellation row of architecture §8.8 (extends the P4-11 trip and parcel use cases to AAP and CONFIRMED bookings) incl. mismatch decline with provisional refund and review (`marketplace.sweep-review-sla`); postings E10–E13; **completes** the P6-04 stub | [BE] |
| P7-03 | Missed delivery (recipient or sender choice, first wins), traveler-caused miss (PD-52), return plan (collection or return trip, `marketplace.sweep-missed-collection`, `marketplace.sweep-return-plan`), outcomes by fault (C.8.1); postings E20, E23, E23R, E25, E25R, E28. Ops commands for start-return and set-fault exposed as API now; their console screens in **P9-07** | [BE] |
| P7-04 | Completion sweep `marketplace.sweep-completion` (E3 + platform-share release), custody reopen (PD-28), car address meeting | [BE] |
| P7-05 | Ratings (write) and reputation | [BE] |
| P7-06 | Masked calling, quick messages, live-location relay (LISTEN/NOTIFY; Travel Partner bus/car only) | [BE] |
| P7-07 | Timeline and analytics consumers; in-app notification endpoints `GET /notifications`, `POST /notifications/read` | [BE] |
| P7-08 | Screens: cancellation and outcome states on `/bookings/:id`, `/deliveries/:id/missed`, `/deliveries/:id` timeline, `/bookings/:id/rate`, `/bookings/:id/receipt`, `/notifications`, call/message/location UI | [FE] |
| P7-09 | Tests: every row of architecture §8.8 and PRD table C.8.1 end to end in alpha mode | [ALL] |

**Exit:** every cancellation and outcome produces the right refund, fee, credit and reliability mark; notifications open the right screens.

### P8 — payouts + trust (≈ 12–14 days)

| ID | Task | Tag |
|---|---|---|
| P8-01 | Tables: `pay_payout`, `pay_payout_leg`, `pay_payout_item`, `pay_person_fy_gross` (withholding hook); adds the FK `pay_release_instruction.payout_id`; `dsp_dispute`, `dsp_compensation_decision`, `dsp_appeal`, `dsp_custody_resolution_case`, `dsp_state_event`, `frd_risk_rule`, `frd_risk_flag` | [BE] |
| P8-02 | Daily payout run per person (`money.payout-run`): netting across roles, withholding hook, legs, zero-net legs, deduction release (E5, E6, E6d, E7), failure classes, UNKNOWN resolution | [BE] |
| P8-03 | Disputes: raise (windows), decide (fault, compensation E17), appeals (one per party; account actions), custody resolution; adds the trust subscriber that routes claim-type recipient reports (from P6-07) to disputes — from then on the P6-07 backoffice subscriber **skips claim-type reports**, so one report never creates both a case and a dispute; staff "open dispute on behalf" (App Flow §11.2) | [BE] |
| P8-04 | Fraud rules (event handlers + nightly), flags, seed risk rules | [BE] |
| P8-05 | **Support cases for users (SUP-001):** `POST/GET /support/cases`, `GET /support/cases/{id}`, `POST /support/cases/{id}/messages`, categories incl. privacy correction; **money reads** `GET /me/earnings`, `GET /me/payouts`, `GET /me/payouts/{id}` | [BE] |
| P8-05a | Screens: `/money`, `/money/payouts/:id`, `/disputes*`, `/help*` | [FE] |
| P8-06 | Admin: `/admin/disputes`, `/admin/cancellation-reviews`, `/admin/custody`, `/admin/risk` | [FE] |
| P8-07 | Tests: partial leg failure never double-pays; dues payment vs payout run; dispute vs completion sweep; escrow sub-ledgers reach zero; posting-rule coverage 100 % except E29 (P9) | [ALL] |

**Exit:** a daily run pays sandbox payouts with correct netting; a dispute decision moves money correctly and can be appealed.

### P9 — backoffice (≈ 10–12 days)

| ID | Task | Tag |
|---|---|---|
| P9-01 | Tables: `prv_privacy_request`, `prv_legal_hold`, `prv_incident` | [BE] |
| P9-02 | Remaining review-item types (return needed, photo missing, sync overdue, delivery overdue, packing gap, verify delay) and the decision commands for all types, incl. the early-delivery items opened since P6-05 | [BE] |
| P9-03 | Support interventions (resend/rotate link, extend payment window, ops code during an incident, regenerate codes) | [BE] |
| P9-04 | Switches UI (pause one, resume two) and approvals UI | [BE/FE] |
| P9-05 | Finance console: holds, legs, UNKNOWN items, reconciliation, refunds outside rules, adjustments, write-offs, reserve, tax remittance (E29) | [BE/FE] |
| P9-06 | Privacy: export (`GET /me/export`), correction, deletion (`POST /me/deletion`) with blockers and anonymisation — **completes** the P2 `/settings/privacy` stubs, with AUTH-006 and PRIV-002 tests; job **`backoffice.retention`**; legal holds; incidents | [BE] |
| P9-07 | Screens: remaining `/admin/*` (users, trips, parcels, finance, support, switches, approvals, staff) incl. start-return and set-fault commands | [FE] |
| P9-07b | Backend for `/admin/users`: ADMIN-003 user search, masked fields, reveal with reason (logged in the `*_sensitive_access` tables and the audit log), restrict / suspend / reinstate | [BE] |
| P9-07a | **ADMIN-002** dashboard contents (queue counts and ageing); **ADMIN-005 / TRACK-002** `/admin/bookings/:id` with full event history; **ADMIN-008** read-only audit views for the senior administrator; **ADMIN-009** CSV exports and KPI report views (PRD §11) | [BE/FE] |
| P9-08 | Authorisation-matrix tests generated from the permission map | [ALL] |

**Exit:** ops can run a day of the pilot entirely from the console without database access.

### P10 — before Stage A (≈ 6–8 days)

| ID | Task | Tag |
|---|---|---|
| P10-00 | KYC and OCR sandbox adapters wired (stub replaced for Stage A) | [BE] |
| P10-01 | E2E (Playwright, mobile Chrome + WebKit, axe) for every PRD §5 journey and every C.8.1 outcome | [ALL] |
| P10-02 | **E2E proof that nothing real can be paid, paid out or messaged in alpha** (architecture §14.4) | [ALL] |
| P10-03 | Load test (k6) at pilot sizing: NFR-PERF-01/02 | [BE] |
| P10-04 | Hindi copy complete (D-6); mock-ups (D-4, D-5) verified on every screen; accessibility report (D-7) | [FE] |
| P10-05 | Ops runbooks drafted (missed handover, pending-sync conflicts, custody resolution, **dual messaging outage (PD-29)**, disputes, emergency switches, incidents — PRD §12.5 item 6) | [OPS] |

### Stage A — staff alpha (~2 weeks + fixes)

- `APP_STAGE=alpha` on staging: sandbox adapters only, messages to allow-listed staff numbers, SIMULATION banner.
- Script: every journey and outcome by staff on real phones on the pilot routes (simulated parcels); daily triage; fixes with tests; final regression.
- **Exit:** no open High defects; ledger proof and reconciliation clean for the whole period.

### P11 — pre-pilot (≈ 8–10 days, architecture §16 step 10)

| ID | Task | Tag |
|---|---|---|
| P11-01 | Live adapters behind config: payment, KYC, WhatsApp, SMS, masked calling, train data, routing, OCR | [BE] |
| P11-02 | **Live payment provider end-to-end test**: orders, refunds, payout legs, netting, UNKNOWN resolution, reconciliation (PRD §12.5 item 2) | [ALL] |
| P11-03 | Full STRIDE threat model; penetration test; fix high findings (§12.5 item 5) | [ALL] |
| P11-04 | Drills: PITR restore + provider replay; worker outage with payments due; dual messaging outage (§12.5 item 7) | [OPS] |
| P11-05 | Production: Supabase **Mumbai** production, AWS production stack, secrets, alarms, on-call routing; runbooks final (§12.5 item 6) | [OPS] |
| P11-06 | Seed production: templates, risk rules, switches (ON), Stage P config values (startup check green) | [BE] |

### Pilot readiness gate (PRD §12.5)

All ten items signed off — including counsel's funds-flow approval and car clearance, DLT and WhatsApp templates, pen test fixed, drills passed, reserve funded, Stage P config set, and the product owner's written approval. Then `APP_STAGE=pilot` in production.

---

## 5. Scheduled jobs and sweepers (architecture §7.6) — where each is built

| Job / sweeper | Phase |
|---|---|
| `platform.partitions`, `platform.orphan-check`, `platform.cleanup`, `files.replicate` | P1 |
| `network.train-status` | P3 |
| `marketplace.sweep-requests`, `sweep-shipment-expiry`, `sweep-trip-progress` | P4 |
| `marketplace.sweep-payment-due`, `money.poll-pending`, `money.resolve-unknown`, `money.dues-age`, `money.writeoff-candidates`, `money.reconcile`, `ledger.balance-proof` | P5 |
| `custody.sweep-reveal`, `sweep-sync`, `sweep-overdue`, `sweep-photos`, `files.integrity-sweep`, `marketplace.sweep-pending-reports` | P6 |
| `marketplace.sweep-review-sla`, `sweep-missed-collection`, `sweep-return-plan`, `sweep-completion` | P7 |
| `money.payout-run` | P8 |
| `backoffice.retention` | P9 |

## 6. Parallel tracks

| Track | Starts | Delivers by |
|---|---|---|
| Business setup (entity, GST, bank, website policies) | Now | Pilot gate |
| DLT registration and WhatsApp/Meta verification | Now | Sandbox by P2; templates approved by P11 |
| Vendor selection (payments first) | Now | Sandboxes per §3; live by P11 |
| Counsel and CA reviews | Now | Pilot gate |
| Design pass: D-1, D-2 → before P1; D-4 login, home, settings → before P2; trips, parcels → before P3; matches, offers, booking → before P4; payment, dues, payout account → before P5; pack, handover, recipient page → before P6; outcomes, tracking, notifications → before P7; money, claims, help → before P8. D-5 console: queue/detail pattern → before P3; full console → before P9. D-7 → P10 | P0 | As listed |
| Copy file D-6: English with each phase; Hindi complete by P10 | P2 | P10 |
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
| P2 | AUTH-001..005, USER-001..003, KYC-001..003 (stub), NOTIF-001 core, NOTIF-002, PRIV-001, ADMIN-001 | Step 2 + `/`, `/home`, `/more`, `/legal/*` | §5 access; `adm_pending_approval`; `ntf_template`, `ntf_notification` |
| P3 | TRIP-001..006, ROUTE-001/002, KYC-005, SHIP-001..006, PRICE-001..003 | Step 3 + `/parcels`, `/trips` | §7; `ops_review_item` |
| P4 | MATCH-001..006, BOOK-001..003, BOOK-007, BOOK-008, RATE-002 (marks) | Step 4 | §8.2 bookings, reputation |
| P5 | PAY-001..005, PAY-008..010, LEDGER-001, BOOK-004, **KYC-004** | Step 5 | §6 (all money tables except payouts) |
| P6 | HAND-001..007, HAND-013 | Step 6 | §8.1; support-case tables |
| P7 | BOOK-005, BOOK-006, HAND-008..012, NOTIF-003, NOTIF-004, TRACK-001/002, RATE-001, **PAY-007 (receipt)** | Step 7 | §8.2 (reviews, address meeting), §8.5 |
| P8 | PAY-006, DISP-001..005, FRAUD-001/002, SUP-001 | Step 8 | Payout tables, §8.3 |
| P9 | ADMIN-002..010, SUP-002, PRIV-002, PRIV-003, INC-001, AUTH-006 | Step 9 | §8.4 privacy |
| P10–P11 | NFRs, PRD §12 | Step 10 | §10, §12 |

Posting rules by phase: E1, E4, E4f, E10, E11, E14, E15, E21, E22, E24, E26, E27 → P5; E2, E8, E9 → P6; E3, E12, E13, E20, E23, E23R, E25, E25R, E28 → P7; E5, E6, E6d, E7, E17 → P8; E29 → P9.

## 9. Risks to the plan

| Risk | Effect | Mitigation |
|---|---|---|
| Payment vendor cannot meet architecture §8.5.2 | P5 blocked or money design changes | Vendor talks now; P5 on the sandbox adapter; decision before P5 |
| DLT / Meta verification delay | No real OTP for staff tests | Fake adapters until approved; start now |
| Spike changes a platform choice | P1 rework | Spike first; decisions before P1 |
| Stubs left in place | Features silently incomplete | Every stub named with its completing task (§4); stub list reviewed at each phase demo |
| Scope creep | Delays | Changes only through draft documents (architecture §19) |
| One engineer only | ~2× calendar time | Same order; backend before screens per phase |
| Legal answer changes the funds flow (PD-36) | Money rework before pilot | Funds flow isolated behind the payment port and posting rules |

## 10. Notes for the next revision of approved documents

- App Flow §12.2 omits `/`, `/home`, `/parcels`, `/trips`, `/more` and `/legal/*`; this plan assigns them to P2/P3. Add them to App Flow §12.2 at its next version.
- Deliberately earlier than architecture §16 (needed by earlier phases; ownership unchanged): notification core (comms) in P2; approvals table with the staff tables in P2; review-item core (backoffice) in P3; support-case core (backoffice) in P6; payable items and holds (money) in P5 instead of with payouts. Record these in architecture §16 at its next version.

## 11. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 27 Nov 2026 | First draft from all approved documents |
| 0.2 | 27 Nov 2026 | Independent review fixes: approvals table in P1 (H1); payable items and holds in P5 (H2); Stage A before live adapters, STRIDE, pen test and drills — new P11 (H3); every table created in the phase that first writes it (M1); kernel `files` (M2); named stubs with completing tasks (M3); notification core in P2 (M4); every job and sweeper placed (§5, M5); test gates and Stage A proofs (M6); prerequisites moved to P0/P1 (M7); design and Hindi timing (M8); missing screens (M9); live payment end-to-end test (M10); estimates include specs and widen P5/P7 (M11); totals, traceability, posting rules by phase, staff shell, CI stages 7–8 and bundle budget (Lows) |
| 0.3 | 27 Nov 2026 | Re-review fixes: forward-FK rule and approvals with staff tables in P2 (1); module ownership of P6 flows (2); named stubs, SUP-001 backend task, AUTH-006 tests moved to P9 (3); ADMIN-002/005/008/009 tasks (4); design mock-ups due before each phase (5); cross-references (6); posting-coverage target (7); PD-29 runbook (8); early placements listed (9); KYC/OCR sandboxes before Stage A, alpha allow-list, Turborepo, spike on the Mumbai staging project (10); table-creation rule reworded (11) |
| 0.4 | 27 Nov 2026 | Final review fixes: backend tasks for admin queues, delivery monitor and user search (N-1); marketplace use cases for trip and parcel changes in P4-11 (N-2); early-delivery review timing (N-3); release-instruction FK and FY-gross table timing (N-4); traceability rows (N-5); read endpoints named (N-6); one recipient report never creates both a case and a dispute (N-7); CI stages 9–10, Renovate, messaging incident, dispute on behalf, PD-31 and duplicate-webhook tests (N-8) |
| **1.0** | 27 Nov 2026 | **Approved by the product owner** (from v0.4) |

# GoParcel — Architecture and Technical Design

| Item | Value |
|---|---|
| Document | GoParcel Architecture and Technical Design |
| Version | **1.1 — APPROVED** by the product owner on 27 November 2026 |
| Date | 26 November 2026 |
| Product owner | Shubham |
| Inputs | `docs/approved/product/GOPARCEL_MASTER_PRD.md` v2.3 (decisions PD-01..PD-56 in Appendix C); round-1 audit (AUD-001..049) and round-2 audit (AUD2-001..025) in `docs/archive/reviews/architecture-audits/`; App Flow reviews recorded in `docs/approved/ux/GOPARCEL_APP_FLOW.md` §14 |
| Previous versions | v0.1, v0.2 and v1.0, archived unchanged in `docs/archive/architecture/` |
| Development status | **No development is authorised by this document.** Development starts only when the product owner says "START DEVELOPMENT". The foundation spike (§14.1) may start once the product owner approves this version. |

This document says **how** GoParcel is built. The PRD says **what** is built.

---

## 0. How to read this document

### 0.1 Precedence (no-conflict rule)

1. **PRD Appendix C** (decision register, PD-01..PD-56 and earlier decisions)
2. **PRD body** (Sections 0–14, Appendix A)
3. **This document**
4. Module specifications written during the build (§19)
5. Code

A lower item may add detail but may never contradict a higher one. If two of them disagree, the higher one wins **and the lower one is a defect that must be fixed in the same change**. Nobody resolves a conflict silently in code.

### 0.2 Status labels

| Label | Meaning |
|---|---|
| **[CONFIRMED]** | An approved product decision (D-xx, PD-xx, ARCH-xx, DEC-xxx, BR-xx). Applied here, not changed. |
| **[ACCEPTED]** | An architecture decision (`AD-xx`, §17), accepted with this version under the product owner's delegation of 26 November 2026 (PD-38..PD-44 context). |
| **[VERIFY]** | A claim about a library, vendor or platform that the foundation spike (§14.1) must prove. Every [VERIFY] has a named fallback that keeps the same guarantee. |
| **[EXTERNAL]** | Waits on a vendor, counsel, the CA or a product-owner number. The **structure** is final; only a value or a vendor name is pending. |

There is no "PROPOSED" or "TBD design" left in this version. Anything not yet known is an [EXTERNAL] value behind a final structure.

### 0.3 Changes from v0.2 (made in v1.0; v1.1 changes are listed in §20)

| Finding / decision | Change | Section |
|---|---|---|
| PD-39, AUD2-004 | 19 fine-grained modules regrouped into **nine enforced modules** that contain the ARCH-10 domains. New layer list where every described flow is a downward call or a downward-to-upward event. Each AUD2-004 row resolved explicitly. | §6 |
| AUD2-005 | Booking (Marketplace) owns completion and the dispute window for online, cash and COD alike | §7.1, §7.6, §8.8 |
| AUD2-006, PD-26 | Restriction cascade is one Marketplace handler using the normal flows; trip state WITHDRAWN; AAP → CANCELLED_BY_SYSTEM; pickup blocked for a restricted traveler | §8.1, §7.1 |
| AUD2-001, PD-25 | Custody cap counts AAP + CONFIRMED + IN_FULFILMENT; exposure view owned by Marketplace | §7.3, §8.3 |
| AUD2-002, PD-32 | Payout = one statement per person per run, with one **leg** per funding source, each with its own reference, state and UNKNOWN handling | §8.7 |
| AUD2-003, PD-27 | Pending-sync rule for reports during a handover window; device queue persisted in IndexedDB; server-side handover claims; sync deadline for every stage | §8.9 |
| AUD2-007, 008, 009, 015, PD-33, PD-34, PD-35 | Posting table completed: contingent earnings as a ledger account, COD refusal, return legs, platform-share and deduction releases from held funds, overpayment, zero-net legs, write-off and revival, outcome-by-fault postings | §8.5 |
| AUD2-010, PD-31 | Expiry transaction locks attempts and confirms an on-time capture; 15-minute defer approved by PD-31; amount/order check stated | §8.6 |
| AUD2-011 | Lease-based sweeper claim, committed before work | §7.6 |
| AUD2-012 | Recipient token stored hashed (lookup) and encrypted (sending) | §9.3 |
| AUD2-013, PD-28 | DELIVERED → EXCEPTION (custody disputed) by two-person ops command; early-delivery control covers cash and COD | §8.9 |
| AUD2-014 | UNKNOWN resolution rules, order-creation idempotency as a hard vendor criterion, payout-failure classification | §8.6, §8.7 |
| AUD2-016 | Idempotency with a savepoint; stored business errors | §7.4 |
| AUD2-017 | Complete per-flow lock table; contingent credits and dues items in the canonical order | §7.2 |
| AUD2-018, PD-29 | Ops-issued one-time delivery code during a dual messaging outage | §8.9 |
| AUD2-019, PD-30 | CancellationReview lifecycle with provisional refund and SLA auto-close | §8.8 |
| AUD2-020, PD-34 | Netting per person across both roles; one payout run key per person | §8.7 |
| AUD2-021, PD-42 | Recycled number without KYC | §8.1 |
| AUD2-022 | List of cross-module references without foreign keys, plus a nightly orphan check | §11.3 |
| AUD2-023 | All nine minor gaps closed | §7.1, §7.3, §8.1, §8.6, §8.9, §9.4, §11.4 |
| PD-23 | Offers (OFFERED bookings), match alerts both ways, traveler view of matching parcels | §7.1, §7.3, §8.3 |
| PD-24 | Every scheduled stop is usable; halt shown; short-halt acknowledgement | §8.2, §8.3 |
| PD-37 | Price from distance along the traveler's route; segment distance cache; per-trip quotes | §8.2, §8.4 |
| PD-38 | Prisma for schema and migrations; typed raw SQL for locks; spike decision rule with Kysely fallback | §4, §14.1 |
| PD-40 | Emergency switches in the kernel | §7.7, §12 |
| PD-41 | Sender-first tie-break built into outcomes and refunds | §2, §8.8 |
| AD-09, AD-16 | Hosting and KMS fixed: AWS Mumbai (ap-south-1), next to Supabase Mumbai | §4, §14.2 |
| T-4 | Analytics events stored in Postgres, pseudonymous | §8.13 |

---

## 1. Product decisions applied

Every PD is applied. This table says where.

| PD | Decision (short) | Section |
|---|---|---|
| PD-01 | DEC-051 time guard: online needs pay window + booking cutoff; cash needs booking cutoff | §7.3 |
| PD-02 | OTP-only users; staff OTP + TOTP | §8.1 |
| PD-03, PD-12 | Recipient has no account; link + recipient OTP | §9.3 |
| PD-04 | 1–2 engineers; essential admin console; Stage A about 2 weeks | §13.4, §16 |
| PD-05 | Missed-handover fallback, 12 h final-destination window | §8.8 |
| PD-06 | RV-01..04, BR-38 | §8.5, §8.8 |
| PD-07 | Reserve-funded compensation and cash refunds to a validated sender account | §8.5 |
| PD-08 + PD-31 | Check provider before expiring; 15-minute defer; late capture refunded | §8.6 |
| PD-09 + PD-32 | Daily payout run; up to two transfers (legs) per person | §8.7 |
| PD-10 + PD-25 | Custody-value cap incl. AAP; pair-claim review; write-off | §7.3, §8.11 |
| PD-11 + PD-27 | Either phone completes a handover; offline queue persisted; pending-sync reports | §8.9 |
| PD-13 + PD-42 | Recycled number 90 days; selfie re-match on payout-account change; no-KYC accounts | §8.1 |
| PD-14 | City-level search; trip gives the exact stop | §8.3 |
| PD-15 | Quote honoured until the request or offer ends | §8.4 |
| PD-16 | Material trip edits system-cancel pending requests and offers | §8.8 |
| PD-17 | Explicit end states; EXCEPTION → DELIVERED with claim; traveler withdraw while AAP | §7.1 |
| PD-18 | Whole-trip capacity | §8.2 |
| PD-19 | Cash: traveler opt-in + per-trip switch | §8.2, §8.3 |
| PD-20 | PRD is the single product document | §0.1 |
| PD-21, PD-22 | Cash, COD and car stay in the pilot | throughout; §7.7 switches |
| PD-23 | Offers and two-way match alerts | §7.1, §8.3 |
| PD-24 | Every scheduled stop usable; short-halt warning | §8.2, §8.3 |
| PD-26 | Restricted traveler cannot pick up; delivery/return never blocked | §8.1, §8.9 |
| PD-28 | Reopen custody under dispute, two-person | §8.9 |
| PD-29 | Ops-issued delivery code in a dual messaging outage | §8.9 |
| PD-30 | Provisional refund on mismatch decline; SLA auto-close | §8.8 |
| PD-33 | Outcomes by fault (PRD table C.8.1) | §8.5, §8.8 |
| PD-34 | Netting across roles; online refunds never netted | §8.7 |
| PD-35 | Sender-dues write-off; lapsed credits revive on later payment | §8.5 |
| PD-36 | Money modules built for Stage A pending counsel | §16 |
| PD-37 | Route-distance pricing | §8.2, §8.4 |
| PD-38 | Prisma + typed raw SQL; spike decision rule | §4, §14.1 |
| PD-39 | Nine modules, domains kept, one schema with prefixes | §6, §11 |
| PD-40 | Emergency switches | §7.7 |
| PD-41 | Sender-first; "Travel Partner" in UI | §2, §13 |
| PD-43 | DEC-052 and DEC-057 adopted as modelled; Courier = custody | §7.1, §8.11 |
| PD-44 | Sender cancellation fee is a fixed configured amount | §8.8 |
| PD-45 | Phone change with selfie re-match counts as re-verification | §8.1 |
| PD-46 | COD delivered damaged, traveler fault: COD cash paid back to the sender | §8.8 |
| PD-47 | Cash late-cancel fee = online retained amount | §8.8 |
| PD-48 | Ops-cancelled trip: system cancellation, full refund, mark only on traveler fault | §7.1, §8.8 |
| PD-49 | Written-off sender dues recoverable by netting | §8.7 |
| PD-50 | Senders may sort matches by price | §8.3 |
| PD-51 | Missed-delivery choice by recipient or sender; first valid choice wins | §8.8, §9.5 |
| PD-52 | Traveler-caused miss: self-report or ops finding; fee reversed; mark | §8.8, §9.5, §13.4 |
| PD-53 | Return arrangement: collection at destination or the traveler's own return trip on the same booking | §8.8, §9.5, §11.6 |
| PD-54 | In-person declines apply immediately | §9.5 |
| PD-55 | Recipient claims appealed by the sender | §9.5 |
| PD-56 | No payout hold on a first payout account | §8.1 |

---

## 2. Architecture goals and constraints

| # | Goal / constraint | Source |
|---|---|---|
| G-1 | Correct state and money above everything else: no lost transitions, no double booking, refund or payout; every rupee traceable | BR-04..07, BR-16, BR-32, NFR-REL-01, NFR-DATA-01/02 |
| G-2 | Server-authoritative: the client never confirms payment, custody or delivery | BR-06, BR-09, BR-11 |
| G-3 | Low cost and low operational load for 1–2 engineers | PD-04, NFR-COST-01, ARCH-09 |
| G-4 | Modular monolith, extraction-ready | ARCH-03, ARCH-06, ARCH-08 |
| G-5 | Every external vendor replaceable behind a port | ARCH-07, NFR-EXT-01 |
| G-6 | Privacy by default: encrypted, masked, never in logs, URLs or messages | NFR-SEC-02, NFR-PRIV-01/02, BR-27 |
| G-7 | Every staff action auditable and run through the same guards as user actions | BR-18, BR-19 |
| G-8 | Stage A makes real handovers and real payments impossible | PRD §12.1 |
| G-9 | **Sender first** (PD-41): when a design choice is otherwise neutral, protect the sender's money and parcel first, then pay the partner fairly for work done, and never pay out money not collected (BR-38) | PD-41 |

Not in the pilot: microservices, Kafka, Kubernetes, Redis, a separate message broker, multi-region, GraphQL, a native app. The documented trigger for each is in §14.2.

---

## 3. System context

```mermaid
flowchart LR
  subgraph Users
    S[Sender / Travel Partner<br/>mobile browser]
    R[Recipient<br/>link + OTP, no account]
    O[Staff<br/>admin.domain]
  end
  subgraph AWS["AWS ap-south-1 (Mumbai)"]
    CF[CloudFront + WAF]
    WEB[web: Next.js<br/>app.domain + admin.domain]
    API[api: NestJS modular monolith]
    WRK[worker x2<br/>same codebase]
    KMS[KMS]
    SM[Secrets Manager]
    S3[(S3 evidence replica<br/>versioned, object lock)]
    CW[CloudWatch logs, metrics, alarms]
  end
  subgraph Supabase["Supabase (Mumbai)"]
    DB[(Postgres + PostGIS)]
    ST[(Storage, private buckets)]
  end
  subgraph Providers["External providers (behind ports)"]
    WA[WhatsApp BSP]
    SMS[SMS + DLT]
    KYC[KYC]
    PAY[Payment provider]
    MC[Masked calling]
    TR[Train schedule + running status]
    RT[Routing / distance]
    OCR[OCR]
    SEN[Sentry]
  end
  S & R & O --> CF --> WEB
  WEB -->|/api/v1 proxied| API
  API --> DB
  WRK --> DB
  API --> ST
  WEB -.->|signed upload / download URLs| ST
  WRK --> S3
  API & WRK --> KMS & SM & CW & SEN
  API --> WA & SMS & KYC & PAY & MC
  WRK --> WA & SMS & PAY & TR & RT & OCR & KYC & MC
  PAY -->|webhooks| API
  WA -->|delivery status| API
  KYC -->|callbacks| API
```

Webhooks reach the API on `api.<domain>` (CloudFront → ALB → api), never through Next.js.

---

## 4. Technology stack

All choices are [ACCEPTED]. Exact versions are pinned in the lockfile during the spike at the **current stable major** of each item; upgrades follow §19.

| Concern | Choice |
|---|---|
| Repository | Monorepo, pnpm workspaces + Turborepo [CONFIRMED ARCH-01] |
| Runtime and language | Node.js (current LTS), TypeScript `strict` everywhere (AD-01) |
| API | NestJS modular monolith, REST under `/api/v1` [CONFIRMED ARCH-03, ARCH-05]; OpenAPI generated from Zod contracts via `nestjs-zod` [CONFIRMED ARCH-11] |
| Database | Supabase Postgres + PostGIS [CONFIRMED ARCH-04]; Prisma for schema, migrations and simple reads/writes; **typed raw SQL** for locks and conditional updates inside Prisma interactive transactions (PD-38) [VERIFY; fallback Kysely for runtime queries, §14.1] |
| Jobs | pg-boss on Postgres, used **only by the worker**; no Redis (AD-03) [VERIFY] |
| Web | Next.js (App Router) + React; one codebase on `app.<domain>` and `admin.<domain>` (AD-04); Tailwind CSS with Radix primitives; `next-intl` (English, Hindi); TanStack Query; react-hook-form + Zod |
| Contracts and client | Zod schemas, enums, state names, error codes and the permission map in `packages/contracts`; typed client generated with `openapi-typescript` + `openapi-fetch` in `packages/api-client` (AD-05) |
| Auth | Own OTP and session implementation; Supabase Auth and Data API **not used** (AD-06). JWTs signed EdDSA with `jose`; keys in Secrets Manager with `kid` rotation |
| Hosting | AWS ap-south-1: ECS Fargate services `api`, `worker`, `web`; ALB; CloudFront + AWS WAF; infrastructure as code with AWS CDK (TypeScript) in `infra/` (AD-09) |
| Keys and secrets | AWS KMS (envelope encryption), AWS Secrets Manager (AD-16) |
| Object storage | Supabase Storage private buckets (primary); S3 bucket with versioning and Object Lock (governance mode) as the evidence replica (AD-02) |
| Email | AWS SES (receipts only, PRD NOTIF-001) |
| Logs, metrics, alerts | pino (with redaction) → CloudWatch Logs; metrics as CloudWatch Embedded Metric Format; CloudWatch alarms → SNS → on-call (AD-07) |
| Errors | Sentry (PII scrubbing on, no request bodies) (AD-07) |
| Product analytics | Pseudonymous events in Postgres (`trk_analytics_event`), reported with SQL and CSV (AD-23) |
| Testing and CI | Vitest (unit and integration), Testcontainers PostGIS, concurrency, failure-path and property suites (fast-check), Playwright (E2E + axe); GitHub Actions with OIDC deploy to AWS (AD-08) |

**Why not Supabase Auth or the Data API (AD-06):** the PRD needs WhatsApp-first OTP with SMS fallback, identical responses for known and unknown numbers, refresh-token reuse detection, SMS-only recovery with a selfie re-match, and staff TOTP with role grants. Keeping all of that in one module keeps the rules in one place. The Data API stays disabled and the browser never reaches the database.

---

## 5. Repository layout

```
Go_Parcel/
├─ apps/
│  ├─ api/
│  │  ├─ src/main.ts              HTTP server (never starts pg-boss)
│  │  ├─ src/worker.ts            worker: outbox relay, sweepers, scheduled jobs, provider polling
│  │  ├─ src/modules/<module>/    nine modules (§6); domains as sub-folders
│  │  ├─ src/platform/            technical kernel (§6.4)
│  │  └─ prisma/                  schema.prisma, SQL migrations, raw-objects.yaml, seeds
│  └─ web/
│     ├─ app/(user)/              sender and Travel Partner screens (app host)
│     ├─ app/r/[token]/           recipient page (app host)
│     ├─ app/(admin)/             staff console (admin host only; middleware enforces)
│     └─ features/
├─ packages/
│  ├─ contracts/                  Zod schemas, enums, state names, error codes, event names, permission map, CFG and SWITCH keys
│  ├─ api-client/                 generated client
│  ├─ ui/                         design system, handover widgets, camera pipeline
│  ├─ config-eslint/              lint rules incl. the dependency rules of §6.3
│  └─ config-ts/
├─ infra/                         AWS CDK app
└─ docs/                         lifecycle rules in docs/README.md
   ├─ approved/                   ONLY source for implementation (PRD, this document, approved module specs)
   ├─ drafts/                     documents being written or revised
   └─ archive/                    superseded versions and review reports
```

`packages/contracts` is the **only** place where a state name, error code, event name, permission, config key or switch key is defined. Code, tests and the web app import them; nothing redefines them.

---

## 6. Module design

### 6.1 Modules and domains (PD-39)

The 18 ARCH-10 domains plus Privacy are kept as **named domains** (sub-folders, table prefixes). They are grouped into **nine enforced modules**. Lint and CI enforce boundaries at module level. Inside a module, domains may call each other directly.

| Layer | Module | Domains (table prefix) | Owns | PRD features |
|---|---|---|---|---|
| L1 | **access** | Identity (`idn_`), Users — profile part (`usr_`), KYC (`kyc_`) | User account and status, OTP challenges, sessions, staff users and role grants, profile, consents, KYC records and attempts, face reference, duplicate-identity signals, PAN (if collected) | AUTH-001..006, USER-001/002, KYC-001..004, ADMIN-001 |
| L2 | **money** | Payments (`pay_`), Ledger (`ldg_`) | Payment attempts, provider events, refunds, payable items, payouts and legs, holds, beneficiaries and payee registrations, cash confirmations, dues payment links, reconciliation items, traveler gross by financial year; ledger accounts, journals, postings, party balances, dues items, contingent credits | PAY-001..010, LEDGER-001, KYC-004 (validation), DISP-003 (holds) |
| L3 | **network** | Routes (`rte_`), Travelers (`trv_`) | Cities, stations, bus stands, meeting points, city-pair distances, segment-distance cache, trips, trip stops, capacity, weight, ticket proofs; traveler profile (cash opt-in), vehicles, car documents | TRIP-001..006, ROUTE-001/002, KYC-005 |
| L4 | **shipments** | Shipments (`shp_`), Pricing (`prc_`) | Shipments, declarations, prohibited categories, price table, distance bands, quotes | SHIP-001..006, PRICE-001..003 |
| L5 | **custody** | Courier (`cur_`) | Deliveries, handover codes, handover claims, custody events, evidence, evidence access log, recipient access | HAND-001..013 |
| L6 | **marketplace** | Booking (`bkg_`), Matching (`mtc_`), Users — reputation part (`rep_`) | Bookings (requests and offers), cancellation reviews, pending reports, exposure and completion views, match-alert log, ratings, reliability marks. **Orchestrates every flow that changes more than one aggregate.** | BOOK-001..008, MATCH-001..006, RATE-001/002, WF-A..F |
| L7 | **trust** | Disputes (`dsp_`), Fraud (`frd_`) | Disputes, appeals, compensation decisions, custody-resolution cases, risk rules and flags | DISP-001, 002, 004, 005, FRAUD-001/002 |
| L8 | **backoffice** | Operations (`ops_`), Admin (`adm_`), Privacy (`prv_`) | Support cases, ops queue views, pending approvals, master-data commands, reports, privacy requests, legal holds, incidents | SUP-001/002, ADMIN-002..010, PRIV-001..003, INC-001 |
| C | **comms** (consumer) | Notifications (`ntf_`), Tracking (`trk_`) | Notifications, templates, masked-call sessions, call records, timeline events, analytics events | NOTIF-001..004, TRACK-001, NFR-OBS-03 |
| L0 | **platform** kernel | (`plt_`) | Outbox, processed events, idempotency records, rate-limit buckets, config values and history, emergency switches, audit log | §6.4 |

Placement notes:
- **Ratings and reliability** (Users domain) sit in marketplace because they are written from booking outcomes and read by ranking.
- **Holds** belong to money because a hold exists only to block a payout.
- **Custody exposure** (cap headroom, completed count) is a marketplace view: only marketplace knows bookings.
- **City-pair distances** belong to network (geography master data) and are read by shipments for the draft estimate.

### 6.2 Inside a module

```
modules/marketplace/
├─ contracts/        PUBLIC: service interfaces, DTOs, read views, event types (re-exported from packages/contracts)
├─ booking/          domain folder: domain/, application/, infrastructure/, http/
├─ matching/
├─ reputation/
└─ marketplace.module.ts   exports only the contracts providers
```

Rules [CONFIRMED ARCH-06, NFR-MAINT-01]:
1. Another module imports only `modules/<x>/contracts`.
2. A module reads and writes only its own tables. The only exceptions are **read views** a module publishes in its contract (named `<prefix>_v_*`).
3. Business rules live in `domain/` (pure) and `application/` (use cases, transactions).
4. Controllers are thin: parse with the Zod contract, call one use case, map errors.

### 6.3 Layers, calls and events (AD-11)

**Calls.** A module may call the contracts of any module in a **lower** layer. Same-layer and upward calls are forbidden. Consumer modules (C) may call **read contracts** of every module and nothing else.

| Module | May call |
|---|---|
| access | platform |
| money | platform, access |
| network | platform, access |
| shipments | platform, access, money, network |
| custody | platform, access, network, shipments |
| marketplace | platform, access, money, network, shipments, custody |
| trust | platform, access, money, network, shipments, custody, marketplace |
| backoffice | platform and every module L1–L7 |
| comms (C) | platform (messaging) and the read contracts of every module |

**Events.** A module publishes integration events through the outbox (§7.5). A module may subscribe only to events published by a **lower** layer. Consumers may subscribe to every event. **No module ever needs to learn about a higher module's action**: when a higher module changes something a lower module owns, it calls the lower module's command.

The rule is checked by:
- `config-eslint` (dependency-cruiser rules generated from the table above): imports
- a registry test: every event handler's module must be above the publisher's module, or a consumer

**How each previously conflicting flow fits (AUD2-004):**

| # | Flow | Resolution |
|---|---|---|
| 1 | Recovery / phone change needs the KYC face re-match | Identity and KYC are both in **access**: internal call |
| 2 | Dues hard block | `money.dues-age` job calls `access.restrict` (downward) |
| 3 | Missed collection → return | `marketplace.sweep-missed-collection` reads custody deadlines and runs the return flow |
| 4 | Shipment expiry cancels pending requests and offers | `marketplace.sweep-shipment-expiry` |
| 5 | Trip progress, completion, expiry | `marketplace.sweep-trip-progress` calls network commands |
| 6 | Booking learns dispute open/close | trust calls `marketplace.markDisputeOpened/Closed` in the dispute transaction |
| 7 | Fraud rules need disputes, routes, shipments | Fraud is in **trust** with Disputes (same module) and calls network, shipments, marketplace read contracts (downward) |
| 8 | Custody headroom, completed count | Marketplace view `bkg_v_traveler_exposure` |
| 9 | Ratings need delivery facts | Ratings live in marketplace |
| 10 | Deletion blockers | backoffice/privacy calls each module's `deletionBlockers()` (downward) |
| 11 | Early-delivery hold | marketplace places it in the delivery transaction |
| 12 | Custody resolution after restriction | marketplace emits `marketplace.booking.custody_resolution_required`; trust (higher) subscribes and opens the case |

### 6.4 Platform kernel (`src/platform`)

| Component | Purpose |
|---|---|
| `db` | Prisma client; transaction context in AsyncLocalStorage; `lockSet()` using the canonical order (§7.2); typed raw-SQL helpers; deadlock/serialization retry wrapper (max 3) |
| `outbox` | `emit(event)` writes `plt_outbox` inside the business transaction; relay in the worker |
| `jobs` | Worker-only pg-boss wrapper: relay, sweepers, cron, retries, dead letters, singleton keys |
| `sweep` | Lease-based claim helper (§7.6) |
| `idempotency` | `Idempotency-Key` handling with savepoint (§7.4) |
| `config` | Typed `CFG-*` registry, storage, history, snapshots (§12) |
| `switches` | Emergency switches (§7.7) |
| `crypto` | KMS envelope encryption, HMAC blind indexes, code and token generation (CSPRNG) |
| `messaging` | Ports and adapters for WhatsApp, SMS and masked calling; used by access (OTP), custody (recipient OTP) and comms |
| `files` | Signed URLs, checksum verification, replica copy |
| `audit` | Append-only audit writer (in the staff command's transaction) |
| `authz` | Guards: user, recipient, staff role, system |
| `rate-limit` | Postgres token bucket and OTP budgets (§10.4) |
| `errors` | problem+json with stable codes from `packages/contracts` |
| `clock` | Injectable clock; every SQL statement receives `now` as a parameter |
| `stage` | Stage A/P guards (§14.4) |
| `approvals` | `PendingApproval` two-person mechanism used by every ✋ action |

---

## 7. Core runtime patterns

### 7.1 State machines [CONFIRMED BR-04, BR-18]

- Each aggregate has a transition table and guard functions in `domain/`. The table in `packages/contracts` is the only definition.
- A transition is a conditional update: `UPDATE … SET status=:to, version=version+1 WHERE id=:id AND status=:from`. Zero rows → typed error, nothing changes.
- Each transition inserts a row in its domain's `<prefix>_state_event` table (actor, from, to, cause, request ID) in the same transaction and emits an outbox event.
- Staff commands use the same use cases with a staff actor and a mandatory reason code.
- `CHECK` constraints restrict status values; partial unique indexes enforce §11.4.

#### Booking (`bkg_booking`) — owner: marketplace

A booking has an `initiator`: `SENDER` (request) or `TRAVELER` (offer, PD-23).

| From | To | Trigger |
|---|---|---|
| — | REQUESTED | sender requests a trip (BOOK-001) |
| — | OFFERED | traveler offers to carry a parcel (BOOK-008) |
| REQUESTED | REJECTED | traveler rejects |
| OFFERED | REJECTED | sender declines |
| REQUESTED / OFFERED | EXPIRED | `request_expires_at` passed |
| REQUESTED | CANCELLED_BY_SENDER | sender withdraws the request |
| OFFERED | CANCELLED_BY_TRAVELER (`OFFER_WITHDRAWN`) | traveler withdraws the offer (no reliability mark) |
| REQUESTED / OFFERED | CANCELLED_BY_SYSTEM | another booking accepted; parcel withdrawn, expired or cancelled (`PARCEL_CANCELLED`); trip changed (PD-16) or cancelled; account restricted |
| REQUESTED (traveler accepts) / OFFERED (sender accepts) | ACCEPTED_AWAITING_PAYMENT (online) / CONFIRMED (cash) | accept transaction (§7.3) |
| ACCEPTED_AWAITING_PAYMENT | CONFIRMED | on-time verified capture (§8.6) |
| ACCEPTED_AWAITING_PAYMENT | PAYMENT_EXPIRED | due time passed with no capture (PD-31) |
| ACCEPTED_AWAITING_PAYMENT | CANCELLED_BY_SENDER | sender cancels before paying |
| ACCEPTED_AWAITING_PAYMENT | CANCELLED_BY_TRAVELER | traveler withdraws (PD-17; reliability mark) |
| ACCEPTED_AWAITING_PAYMENT | CANCELLED_BY_SYSTEM | account restricted (`ACCOUNT_RESTRICTED`); support (`SUPPORT`) |
| CONFIRMED | CANCELLED_BY_SENDER / CANCELLED_BY_TRAVELER | before pickup (§8.8), subject to pending-sync (PD-27) |
| CONFIRMED | CANCELLED_BY_SYSTEM | support command with reason (SUP-002); trip cancelled by ops (PD-48). Never by restriction (AUTH-005). |
| CONFIRMED | CANCELLED_AT_PICKUP | mismatch decline (RV-03). Terminal. The fault decision is recorded on the CancellationReview; the booking state does not change again. |
| CONFIRMED | IN_FULFILMENT | pickup verified |
| IN_FULFILMENT | COMPLETED | delivery DELIVERED, `dispute_window_ends_at` passed, no open dispute (online, cash and COD alike) |
| IN_FULFILMENT | CLOSED_RETURNED / CLOSED_LOST / CLOSED_ABANDONED | delivery reaches RETURNED / LOST / ABANDONED and the outcome is decided (§8.8) |

`cancel_reason` values: `SENDER_WITHDREW`, `LATE`, `EARLY`, `SENDER_NO_SHOW`, `INSPECTION_REFUSED`, `TRAVELER_CANCELLED`, `TRAVELER_NO_SHOW`, `OFFER_WITHDRAWN`, `TRIP_CANCELLED`, `TRIP_CHANGED`, `DELAY_OUTSIDE_WINDOW`, `ANOTHER_ACCEPTED`, `PARCEL_WITHDRAWN`, `PARCEL_EXPIRED`, `PARCEL_CANCELLED`, `ACCOUNT_RESTRICTED`, `SUPPORT`, `MISMATCH`.

#### Delivery (`cur_delivery`) — owner: custody (transitions are run by marketplace use cases)

| From | To | Trigger |
|---|---|---|
| — | PENDING_PICKUP | booking CONFIRMED |
| PENDING_PICKUP | CANCELLED | booking cancelled before pickup |
| PENDING_PICKUP | IN_TRANSIT | pickup verified |
| IN_TRANSIT | DELIVERED | delivery verified |
| IN_TRANSIT | EXCEPTION | cause recorded: `RECIPIENT_MISSED`, `RECIPIENT_REFUSED`, `COD_REFUSED`, `DAMAGE_REPORTED`, `LOSS_REPORTED`, `TRAVELER_MISSED`, `CUSTODY_RESOLUTION` |
| EXCEPTION | IN_TRANSIT | resume (later stop or final-destination collection; DEC-052 adopted, PD-43) |
| EXCEPTION | DELIVERED | delivered with a claim attached (PD-17) |
| EXCEPTION | RETURN_IN_TRANSIT | return started (HAND-010) |
| EXCEPTION | LOST | investigation concludes lost |
| EXCEPTION | ABANDONED | unclaimed after the limit |
| RETURN_IN_TRANSIT | RETURNED | return code verified |
| RETURN_IN_TRANSIT | ABANDONED / LOST | sender never collects / lost on the way back |
| DELIVERED | EXCEPTION (`CUSTODY_DISPUTED`) | ops command under an open dispute, reason + two-person approval (PD-28) |
| EXCEPTION | EXCEPTION (cause corrected) | traveler self-report or ops command sets `TRAVELER_MISSED` (PD-52); ops corrects a return fault |

Overdue is never a state change; it raises an alert and an ops item (HAND-013).

#### Shipment (`shp_shipment`) — owner: shipments (multi-aggregate transitions run by marketplace)

`DRAFT → OPEN → LOCKED → IN_DELIVERY → CLOSED`; `OPEN → DRAFT` (withdraw, restriction); `OPEN → EXPIRED`; `DRAFT/OPEN → CANCELLED`; `LOCKED → OPEN` (booking ended before pickup); `CLOSED → IN_DELIVERY` (custody reopened, PD-28). The shipment becomes CLOSED in the same transaction in which the delivery reaches DELIVERED, RETURNED, LOST or ABANDONED.

#### Trip (`rte_trip`) — owner: network (multi-aggregate transitions run by marketplace)

`DRAFT → PENDING_VERIFICATION → PUBLISHED`; `PENDING_VERIFICATION → DRAFT` (ticket rejected); `PUBLISHED → WITHDRAWN` (traveler restricted or suspended: no new requests or offers, live bookings continue under ops); `WITHDRAWN → PUBLISHED` (reinstated before first departure); `PUBLISHED/WITHDRAWN → IN_PROGRESS` (first departure passed with at least one live booking or an accepted return leg, PD-53); `PUBLISHED/WITHDRAWN → EXPIRED` (first departure passed with neither); `IN_PROGRESS → COMPLETED` (every linked delivery terminal, including deliveries linked through `return_trip_id`; never by timer, BR-11); `DRAFT/PENDING_VERIFICATION/PUBLISHED → CANCELLED` (TRIP-004).

#### Other state machines

| Aggregate | States | Section |
|---|---|---|
| Account (`idn_user.status`) | ACTIVE, RESTRICTED, SUSPENDED, PENDING_DELETION, DELETED | §8.1 |
| KYC (`kyc_record.status`) | NOT_STARTED, PENDING, IN_REVIEW, VERIFIED, REJECTED, REVERIFY_REQUIRED | §8.12 |
| Payment attempt | CREATED, PENDING, SUCCEEDED, FAILED, EXPIRED (+ FAILED→SUCCEEDED, EXPIRED→SUCCEEDED) | §8.6 |
| Refund | REQUESTED, SUBMITTED, SUCCEEDED, FAILED, UNKNOWN | §8.6 |
| Payable item | PENDING_WINDOW, ON_HOLD, ELIGIBLE, IN_PAYOUT, PAID, VOID | §8.7 |
| Payout leg | PLANNED, SUBMITTED, PAID, FAILED, UNKNOWN, SETTLED_INTERNALLY | §8.7 |
| Payout (statement) | OPEN, COMPLETED, PARTIALLY_FAILED | §8.7 |
| Cancellation review | OPEN, DECIDED (decision SENDER_FAULT / NO_FAULT; `auto_closed` flag) | §8.8 |
| Pending report | PENDING, APPLIED, SUPERSEDED | §8.9 |
| Dispute | OPEN, IN_REVIEW, DECIDED, APPEALED, FINAL | §8.11 |
| Dues payment link | OPEN, PAID, EXPIRED, CANCELLED | §8.6 |
| Contingent credit | OPEN, PARTIALLY_FUNDED, FUNDED, LAPSED | §8.5 |

### 7.2 Transactions and the canonical lock order (AD-12)

All flows run at `READ COMMITTED` with explicit row locks and conditional updates. Every multi-row command uses `platform/db.lockSet()`, which locks in the order below (ascending ID within a type) and then requires the caller to re-check what it read before locking.

**Canonical lock order:**

| Rank | Rows | Mode |
|---|---|---|
| 0 | The case row of a higher module that starts the flow: `dsp_dispute`, `dsp_custody_resolution_case`, `bkg_cancellation_review` (when the flow starts from it), `ops_support_case`, `adm_pending_approval` | FOR UPDATE |
| 1 | `idn_user` | FOR SHARE for eligibility; FOR UPDATE only in status changes |
| 2 | `trv_traveler_profile` | FOR UPDATE (serialises one traveler's accepts) |
| 3 | `shp_shipment` | FOR UPDATE |
| 4 | `bkg_booking` | FOR UPDATE |
| 5 | `bkg_pending_report` | FOR UPDATE |
| 6 | `rte_trip` | FOR SHARE in request, offer, accept, pickup, confirm; FOR UPDATE in trip edit, cancel, withdraw |
| 7 | `rte_trip_weight`, then `rte_trip_capacity` (S, M, L) | FOR UPDATE |
| 8 | `cur_delivery` | FOR UPDATE |
| 9 | `cur_handover_code` (stage, side) | FOR UPDATE |
| 10 | `pay_payment_attempt` | FOR UPDATE |
| 11 | `pay_refund` | FOR UPDATE |
| 12 | `pay_payable_item` | FOR UPDATE |
| 13 | `pay_hold` | FOR UPDATE |
| 14 | `pay_payout`, then `pay_payout_leg` | FOR UPDATE |
| 15 | `pay_dues_payment_link` | FOR UPDATE |
| 16 | `ldg_dues_item` | FOR UPDATE |
| 17 | `ldg_contingent_credit` | FOR UPDATE |
| 18 | `ldg_party_balance` (ascending account ID) | FOR UPDATE, always last |

Inserts of new rows are not locks, but a unique-index wait follows the same order because inserts happen at their rank.

**Flows that start from a lower-ranked row** (a delivery, a payout leg, a provider event): read the related IDs without locking → lock in canonical order → re-read and verify the relationships did not change; if they did, roll back and retry (max 3).

**Deadlock (`40P01`) and serialization (`40001`)** errors are retried up to 3 times by one wrapper. Retrying is safe because the outbox row, idempotency record and state events are inside the transaction.

**Locks by flow (complete).** All flows are marketplace use cases unless another owner is named. `[ledger]` = dues items → contingent credits → party balances, as needed.

| Flow | Locks, in order |
|---|---|
| Request (BOOK-001) | user(sender, share) → shipment → trip(share) |
| Offer (BOOK-008) | user(traveler, share) → traveler_profile → shipment → trip(share) |
| Accept request / accept offer (BOOK-002) | users(share) → traveler_profile → shipment → bookings(of shipment) → trip(share) → trip_weight → trip_capacity → [cash: delivery insert, handover_code inserts] |
| Reject / decline / withdraw request or offer | shipment → booking |
| Withdraw parcel (SHIP-004), parcel expiry sweep | shipment → bookings |
| Cancel parcel (SHIP-006; REQUESTED/OFFERED → CANCELLED_BY_SYSTEM `PARCEL_CANCELLED`) | shipment → bookings |
| Payment captured (money then marketplace, two transactions) | money: payment_attempt → [ledger]. marketplace: shipment → booking → trip(share) → delivery insert → handover_code inserts → payment_attempt |
| Payment-window expiry (§8.6) | shipment → booking → trip_weight → trip_capacity → payment_attempt |
| Sender / traveler cancel before pickup, no-show (§8.8) | shipment → booking → pending_report → trip_weight → trip_capacity → delivery → payment_attempt → refund insert → payable_item insert → [ledger] |
| Apply pending report at sync deadline | shipment → booking → pending_report → … as the cancel flow |
| Trip edit, cancel, withdraw (TRIP-003/004, cascade) | shipments(all affected) → bookings → trip(update) → trip_weight → trip_capacity → deliveries → payment_attempts → refunds → [ledger] |
| Trip progress / completion / expiry sweep | trip(update) only; completion re-checks deliveries through the custody read contract |
| Pickup (HAND-004) | users(traveler and sender, share) → shipment → booking → pending_report → trip(share) → delivery → handover_code → cash confirmation insert → [ledger: E8] |
| Mismatch decline | shipment → booking → trip_weight → trip_capacity → delivery → payment_attempt → refund insert → review insert |
| Cancellation review decision / SLA auto-close | review(0) → shipment → booking → [ledger: E13] |
| Delivery (HAND-006) | shipment → booking → delivery → handover_code → payable_item insert → hold insert (early delivery) → [ledger: E2 or E9] |
| Missed delivery, choice, resume | shipment → booking → delivery → [ledger: E23] |
| Recipient refused, exception report | shipment → booking → delivery |
| Address meeting propose / agree / decline / withdraw | booking |
| Return plan start and acceptance (PD-53) / return verified | shipment → booking → return trip(share) → trip_weight → trip_capacity → delivery → handover_code → payable_item insert → [ledger: E25] |
| Traveler-missed (self-report or ops, PD-52) | case(0, ops only) → shipment → booking → delivery → [ledger: E23 reversal] |
| Outcome (LOST, RETURNED, ABANDONED, damage) | case(0) → shipment → booking → delivery → payment_attempt → refund insert → payable_item → hold → [ledger] |
| Reopen custody (PD-28) | dispute(0) → approval(0) → shipment → booking → delivery |
| Completion sweep | shipment → booking → payable_item → hold(read) → [ledger: E3] |
| Dispute raised (trust) | dispute insert → booking → payable_item → hold insert |
| Dispute decision / appeal reversal (trust) | dispute(0) → shipment → booking → delivery → refund insert → payable_item → hold → [ledger] |
| Code regeneration (user or ops) | delivery → handover_code |
| Payout run, per person (money) | payable_items → holds(read) → payout insert → payout_leg inserts → dues_payment_link (cancel open link) → [ledger] |
| Payout leg status (webhook, poll) (money) | read leg → payable_items(of leg) → payout → payout_leg → [ledger] |
| Dues payment captured (money) | dues_payment_link → dues_items → contingent_credits → party_balances |
| Write-off (traveler or sender) (money) | approval(0) → dues_items → contingent_credits → party_balances |
| Restrict / suspend / reverify (access) | user(update) only; the cascade runs afterwards (§8.1) |
| Payout-hold placement (trust, ops) | payable_items → hold insert |

### 7.3 The accept transaction (BOOK-002, WF-A)

The same use case accepts a request (actor = traveler) or an offer (actor = sender).

```mermaid
sequenceDiagram
  participant A as Actor (traveler for a request, sender for an offer)
  participant B as Marketplace.acceptBooking
  participant DB as Postgres (one transaction)
  A->>B: POST /api/v1/bookings/{id}/accept (Idempotency-Key)
  B->>DB: BEGIN; idempotency insert + SAVEPOINT (§7.4)
  B->>DB: switches: NEW_BOOKINGS, MODE, PAY method, CITY_PAIR all ON
  B->>DB: lock users FOR SHARE → both ACTIVE; traveler KYC VERIFIED; sender not dues-blocked
  B->>DB: lock traveler_profile → cash: opt-in + trip cash switch + dues < throttle; custody cap
  B->>DB: lock shipment → OPEN
  B->>DB: lock bookings of shipment → this one REQUESTED (actor traveler) or OFFERED (actor sender), not expired
  B->>DB: lock trip FOR SHARE → PUBLISHED
  B->>DB: assertStillMatches(booking) on locked rows (§8.3)
  B->>DB: time guard (PD-01)
  B->>DB: short-halt acknowledgement present if required (PD-24)
  B->>DB: quote = booking.quote (PD-15; never re-priced)
  B->>DB: lock trip_weight, trip_capacity → reserve
  B->>DB: booking → ACCEPTED_AWAITING_PAYMENT (payment_due_at = now + CFG-PAY-WINDOW) | CONFIRMED
  B->>DB: other REQUESTED/OFFERED of the shipment → CANCELLED_BY_SYSTEM (ANOTHER_ACCEPTED); shipment → LOCKED
  alt cash
    B->>DB: Custody.createDelivery (codes, recipient token)
  end
  B->>DB: state events + outbox; COMMIT
  B-->>A: 200 booking
```

- **Time guard (PD-01; AUD2-023.1).** `departure` = the **earlier** of the scheduled and the latest estimated departure from the pickup stop (the conservative choice). Online: `departure − now ≥ CFG-PAY-WINDOW + CFG-BOOKING-CUTOFF`. Cash: `departure − now ≥ CFG-BOOKING-CUTOFF`.
- **Custody cap (PD-10, PD-25).** Sum of declared values of the traveler's bookings in ACCEPTED_AWAITING_PAYMENT, CONFIRMED and IN_FULFILMENT, plus this booking, ≤ the traveler's tier of `CFG-TRAVELER-CUSTODY-VALUE-CAP` (tier from completed deliveries). Computed from `bkg_v_traveler_exposure`; the `traveler_profile` lock serialises concurrent accepts by one traveler. Because AAP counts, payment confirmation never needs a re-check.
- **Request/offer expiry.** `request_expires_at = min(created + CFG-REQUEST-TTL (requests) or CFG-OFFER-TTL (offers), departure − CFG-BOOKING-CUTOFF)`. Accept checks it directly.
- **Failure codes** (whole transaction rolls back): `JOURNEY_TOO_SOON`, `CAPACITY_UNAVAILABLE`, `ALREADY_BOOKED`, `ACCOUNT_SUSPENDED`, `NO_LONGER_MATCHES`, `CUSTODY_CAP_REACHED`, `REQUEST_EXPIRED`, `SHORT_HALT_NOT_ACKNOWLEDGED`, `SERVICE_PAUSED`.

### 7.4 Idempotency [CONFIRMED BR-16] (AUD2-016)

- Every state-changing endpoint requires an `Idempotency-Key` (UUID per user intent, reused on retries).
- In the business transaction, the first statement inserts `plt_idempotency_record(actor, key, request_hash, status=IN_PROGRESS)`, then sets `SAVEPOINT idem`.
- **Success:** the record is updated with the 2xx response; COMMIT.
- **Deterministic business error (4xx):** `ROLLBACK TO SAVEPOINT idem`; the record is updated with the 4xx response; COMMIT. A retry gets the same error.
- **Infrastructure error (5xx):** full ROLLBACK; nothing is stored, so a retry runs again.
- **Concurrent duplicate:** it blocks on the unique index. If the first commits, the duplicate gets a unique violation, opens a new transaction, reads the stored response and replays it. If the first rolled back fully, the duplicate's insert succeeds and it runs normally.
- Same key with a different request hash → `409 IDEMPOTENCY_KEY_REUSED`. Records expire after 24 h.
- Provider events are deduplicated by `(provider, event_id)`; payment effects are also protected at business level (§8.6).

### 7.5 Integration events and the outbox (AD-13)

- One kind of event: the integration event, written to `plt_outbox` in the business transaction. The worker relay turns each row into a pg-boss job; pg-boss provides retries with backoff and dead letters (ops alert).
- Handlers are idempotent: `plt_processed_event(event_id, handler)` is inserted in the handler's transaction.
- Payloads carry IDs and non-personal facts only. **Never** a token, code, phone number or name.
- Event names are defined in `packages/contracts` as `<module>.<aggregate>.<fact>`. Core catalogue:

| Event | Publisher | Main subscribers |
|---|---|---|
| `access.user.restricted` / `.suspended` / `.reinstated`; `access.kyc.verified` / `.reverify_required` | access | marketplace (cascade, resume publish), comms |
| `money.attempt.captured` | money | marketplace (confirm or auto-refund) |
| `money.refund.succeeded` / `.failed`; `money.payout.leg_paid` / `.leg_failed` | money | comms, backoffice |
| `money.dues.paid` | money | marketplace (re-enable cash), comms |
| `network.trip.published` / `.capacity_increased` / `.delay_reported` | network | marketplace (alerts to senders, re-estimates), comms |
| `shipments.shipment.published` | shipments | marketplace (alerts to travelers) |
| `custody.delivery.seat_revealed` / `.overdue` / `.photo_missing` / `.handover_claimed` | custody | comms, backoffice, trust (fraud rules) |
| `marketplace.booking.*` (requested, offered, accepted, confirmed, cancelled, picked_up, delivered, completed, closed) | marketplace | trust (fraud), comms, backoffice |
| `marketplace.booking.custody_resolution_required` | marketplace | trust (opens case) |
| `marketplace.match_alert.created` | marketplace | comms |
| `trust.dispute.*`, `trust.flag.raised` | trust | comms, backoffice |
| `platform.config.changed`, `platform.switch.changed` | platform | all processes (cache refresh) |

### 7.6 Deadlines, sweepers and the worker (AD-03; AUD2-011)

**Deadlines live on the aggregate** as columns. pg-boss timers are only an optimisation; the columns are the truth.

| Column | Owner | Swept by (module) |
|---|---|---|
| `bkg_booking.request_expires_at` | marketplace | `marketplace.sweep-requests` (1 min) |
| `bkg_booking.payment_due_at` | marketplace | `marketplace.sweep-payment-due` (1 min; §8.6) |
| `bkg_booking.dispute_window_ends_at` | marketplace | `marketplace.sweep-completion` (5 min) |
| `bkg_pending_report.apply_at` (= sync deadline) | marketplace | `marketplace.sweep-pending-reports` (1 min) |
| `bkg_cancellation_review.sla_ends_at` | marketplace | `marketplace.sweep-review-sla` (15 min) |
| `cur_delivery.collection_deadline_at` | custody (read by marketplace) | `marketplace.sweep-missed-collection` (5 min) — raises a "return needed" ops item; does not start a return (PD-53) |
| `bkg_booking.return_plan_response_due_at` | marketplace | `marketplace.sweep-return-plan` (5 min) — a proposed return trip not accepted in time goes back to ops |
| `shp_shipment.expires_at` | shipments (read by marketplace) | `marketplace.sweep-shipment-expiry` (5 min) |
| `rte_trip.first_departure_at`, `last_arrival_at` | network (read by marketplace) | `marketplace.sweep-trip-progress` (5 min) |
| `cur_delivery.seat_reveal_at` | custody | `custody.sweep-reveal` (1 min) |
| `cur_evidence.due_at` | custody | `custody.sweep-photos` (flag only) |
| `cur_delivery.expected_arrival_at` + grace | custody | `custody.sweep-overdue` (alert only) |
| `cur_handover_stage.sync_due_at` | custody | `custody.sweep-sync` (alert only; reports are applied by marketplace) |
| `pay_refund`, `pay_payout_leg` in UNKNOWN | money | `money.resolve-unknown` (2 min) |

Scheduled jobs: `money.poll-pending` (`CFG-PAY-POLL-INTERVAL`), `money.payout-run` (daily, `CFG-PAYOUT-RUN-SCHEDULE`), `money.reconcile` (daily), `money.dues-age` (daily), `money.writeoff-candidates` (daily, report only), `ledger.balance-proof` (nightly), `platform.orphan-check` (nightly, §11.3), `backoffice.retention` (daily), `files.integrity-sweep` (daily), `files.replicate` (event-driven), `network.train-status` (§8.14), `platform.cleanup` (daily).

**Claim pattern (lease).** Every sweepable table has `sweep_claimed_by text` and `sweep_claimed_until timestamptz`.
1. **Claim** in its own short transaction and commit immediately:
   `UPDATE t SET sweep_claimed_by=:worker, sweep_claimed_until=:now + :lease WHERE id IN (SELECT id FROM t WHERE <deadline> <= :now AND <state condition> AND (sweep_claimed_until IS NULL OR sweep_claimed_until < :now) ORDER BY <deadline> LIMIT :n FOR UPDATE SKIP LOCKED) RETURNING id`.
   The claim locks only rows of that one table and holds them for milliseconds, so it never conflicts with the canonical order.
2. **Outside any transaction:** provider calls if needed (payment status).
3. **Work:** one normal use-case transaction per ID, in canonical lock order, re-checking state. If the state no longer qualifies, it does nothing.
4. A crashed worker's lease expires and another worker picks the row up.

Rules:
- Deadlines are processed in deadline order. Timers never complete fulfilment (BR-11).
- Two worker instances run every queue.
- **The API never uses pg-boss.** It writes only to the outbox. pg-boss starts in the worker with schema migration disabled; CD installs the pg-boss schema with the owner role [VERIFY; fallback: CD runs pg-boss once with the owner role before starting workers].
- Alerts: outbox lag (oldest unrelayed row), job queue age, dead letters, sweeper backlog, money UNKNOWN age (§14.5).

### 7.7 Emergency switches (PD-40)

- Stored in `plt_switch(key, scope_id, state ON|PAUSED, reason, changed_by, approval_id, changed_at)` with history in `plt_switch_change`.
- Keys (in `packages/contracts`): `SWITCH-NEW-BOOKINGS`, `SWITCH-MODE-TRAIN`, `SWITCH-MODE-BUS`, `SWITCH-MODE-CAR`, `SWITCH-PAY-ONLINE`, `SWITCH-PAY-CASH-PICKUP`, `SWITCH-PAY-COD`, `SWITCH-CITY-PAIR` (scope = city-pair ID), `SWITCH-PAYOUTS`, `SWITCH-TRAVELER-ONBOARDING`, `SWITCH-OTP-FORCE-SMS`.
- Each switch is **ON** (normal) or **PAUSED**. For `SWITCH-OTP-FORCE-SMS`, PAUSED ("engaged") means WhatsApp OTP is paused and every OTP goes by SMS.
- **Pause:** one senior administrator, reason required, takes effect at once. **Resume:** `PendingApproval` with two different senior administrators.
- Read through `platform.switches` with a cache of at most 5 s; the accept transaction and the payout run re-read the switch rows directly.
- **New actions only** (BR-44): a paused mode, payment method or city pair hides matching results and rejects new requests, offers and accepts with `SERVICE_PAUSED`. Existing bookings, handovers, refunds and returns continue. `SWITCH-PAYOUTS` stops the payout run from creating new payouts; legs already submitted are still resolved.

---

## 8. Domain design

### 8.1 access: identity, sessions, recovery, restriction (AUTH-001..006, PD-02, PD-13, PD-26, PD-42)

- **OTP.** 6 digits from a CSPRNG, stored as HMAC-SHA256 with a pepper. Verification is one atomic `UPDATE … WHERE consumed_at IS NULL AND attempts < max AND expires_at > :now RETURNING`. Known and unknown numbers get the same response body, padded to a constant minimum duration. Sent through `platform/messaging`: WhatsApp first; SMS on a synchronous failure, a failed-delivery webhook, the user's request, or while `SWITCH-OTP-FORCE-SMS` is engaged (§7.7). Recovery and payout-account changes always use SMS (D-03).
- **OTP budgets.** Per number, per IP, per device, per number prefix per day, and a global daily budget. An exhausted budget stops sending (circuit breaker), shows the generic message, and alerts ops.
- **Sessions.**
  - Access JWT about 10 min, EdDSA-signed, **held in memory** in the browser.
  - Refresh token opaque, rotating, in an `HttpOnly; Secure; SameSite=Strict` cookie scoped to `/api/v1/auth/refresh` on the current host. Stored hashed, grouped by family; reuse revokes the family and raises `REFRESH_TOKEN_REUSE` (FRAUD-001).
  - API calls check `revoked_at` with ≤ 30 s staleness for users and none for staff.
- **Staff (AUD2-023.6).** Separate `idn_staff_user`; OTP + TOTP; **same token transport as users** (access token in memory, refresh cookie) but only on `admin.<domain>`; idle timeout `CFG-STAFF-SESSION-IDLE`; role grants are two-person.
- **Recovery and recycled numbers (PD-13, PD-42).** `last_seen_at` updated at most daily.
  - Login from a number inactive longer than `CFG-RECYCLED-NUMBER-DAYS` (90):
    - **Account with KYC:** OTP plus selfie liveness re-matched against the stored KYC face reference. No match → no access; support case; ops may offer a fresh account.
    - **Account without KYC (PD-42):** OTP login allowed, but first the profile's personal fields, saved recipients and drafts are cleared. Such an account has never had payouts.
  - "I changed my number": SMS OTP to the new number + selfie re-match. On success the phone changes, all sessions are revoked, `phone_changed_at` is set. The successful selfie re-match counts as re-verification: KYC stays VERIFIED and no restriction cascade runs (PD-45).
  - Payout-account change: SMS OTP **and** selfie re-match; sets `beneficiary_changed_at` only when an existing verified account is replaced (a first account starts no hold, PD-56).
  - The payout run refuses to pay a person while `now < phone_changed_at + CFG-PAYOUT-HOLD-AFTER-PHONE-CHANGE` or `beneficiary_changed_at + CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE` (money reads access).
- **Restriction cascade (AUTH-005, KYC-003, PAY-009, PD-26; AUD2-006).** `access.restrict | suspend | requireReverify` locks the user `FOR UPDATE`, changes the account status (or the KYC status for re-verification, AUD2-023.5), and emits an event. One marketplace handler then, per affected aggregate in its own transaction:
  1. Each PUBLISHED trip of the user → WITHDRAWN (trip flow, §7.2), and its REQUESTED/OFFERED bookings → CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`).
  2. Each OPEN shipment of the user → DRAFT (withdraw flow), cancelling its REQUESTED/OFFERED bookings.
  3. Each ACCEPTED_AWAITING_PAYMENT booking where the user is a party → CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`); any later capture is refunded automatically.
  4. Each CONFIRMED or IN_FULFILMENT booking → `ops_attention = CUSTODY_RESOLUTION` and `marketplace.booking.custody_resolution_required`. **Not cancelled.**
  - Each step re-reads the booking. If its state changed since enumeration (for example AAP became CONFIRMED by payment), it is handled by the rule for its new state.
  - Accept and request take the user row `FOR SHARE`, so an accept either commits before the restriction (and the cascade sees it) or fails with `ACCOUNT_SUSPENDED`.
- **Pickup block (PD-26).** Pickup locks both users `FOR SHARE`. It fails with `PICKUP_BLOCKED_ACCOUNT` unless the traveler is ACTIVE with KYC VERIFIED and the sender is not SUSPENDED. Delivery and return handovers never check account status (BR-41).
- **Deletion (AUTH-006).** `backoffice.privacy.requestDeletion` calls every module's `deletionBlockers(userId)` and then `access.markPendingDeletion`.

### 8.2 network: trips, stops, capacity and route distance (TRIP-001..006, PD-18, PD-19, PD-24, PD-37)

- **Stops (PD-24).** A trip has ordered `rte_trip_stop(seq, place_type STATION|BUS_STAND|MEETING_POINT, place_id, sched_arrival, sched_departure, est_arrival, est_departure, halt_minutes, cum_distance_m, distance_source)`.
  - **Every stop has a scheduled departure.** Train: from the schedule. Bus and car: `sched_departure = sched_arrival + halt_minutes`, where the traveler enters the planned halt or wait at that stop (0 allowed for bus; car meeting points require at least `CFG-SHORT-HALT-WARN-MINUTES` so the counterparty can reach the car). The origin stop's arrival equals its departure. This gives every handover a defined sync deadline (§8.9).
  - Train: stops are the stations where the train is **scheduled to stop** (prefilled from the schedule, §8.14); stations passed without stopping are never stops.
  - Bus: stops from the bus-stand master list. Car: public meeting points per stop (D-19).
  - Every stop between origin and destination is usable for pickup and delivery, whatever the halt (no halt filter). `halt_minutes` is stored and shown.
- **Route distance (PD-37).** Computed when the trip is published (and recomputed if stops change before any booking):
  - Train: cumulative distance from the railway schedule (`TrainDataProvider.getSchedule`). `distance_source = SCHEDULE`.
  - Bus and car: road distance between each pair of consecutive stops from `RoutingProvider.distance(a, b, mode)`, cached in `rte_segment_distance(from_place, to_place, mode, distance_m, source, fetched_at)`. `distance_source = ROUTING`.
  - Fallback when a segment cannot be computed: the ops-maintained `rte_city_pair_distance` for the cities involved. `distance_source = CITY_PAIR_FALLBACK`, and the trip goes to the ops review queue (it may still be published).
  - If neither exists (a city pair not set up), publishing fails with `ROUTE_NOT_SUPPORTED`.
  - The distance for a booking is `cum_distance_m[delivery stop] − cum_distance_m[pickup stop]`.
- **Capacity (PD-18).** `rte_trip_capacity(trip, size_class, slots_total, slots_used)` and one `rte_trip_weight(trip, weight_cap_g, weight_used_g)` per trip, counted for the whole trip.
- **Cash (PD-19).** `trv_traveler_profile.cash_opt_in`; `rte_trip.cash_enabled` defaults to the opt-in and can be switched per trip.
- **Edits (TRIP-003, PD-16; AUD2-023.2).** While no booking of the trip is ACCEPTED_AWAITING_PAYMENT, CONFIRMED or IN_FULFILMENT: any field; a material edit (stops, times, seat, capacity below reserved) system-cancels REQUESTED and OFFERED bookings (`TRIP_CHANGED`). Once any booking is in one of those states: only delay updates and capacity increases (`TRIP_LOCKED` otherwise); anything else needs TRIP-004 or support.
- **Overlap.** One traveler cannot have overlapping trips in PENDING_VERIFICATION, PUBLISHED, WITHDRAWN or IN_PROGRESS (exclusion constraint on **scheduled** times; AUD2-023.3).
- **Ticket proof (TRIP-002).** Upload → OCR (port) → name, date, number compared with the trip and the KYC legal name → auto-verify or ops queue.

### 8.3 marketplace/matching: search, offers and alerts (MATCH-001..006, BOOK-001, BOOK-008, PD-14, PD-23, PD-25)

- **City-level search (PD-14).** A parcel has `origin_city_id` and `destination_city_id`. A trip matches when it has a stop A in the origin city and a stop B in the destination city with `A.seq < B.seq`. Each (trip, A, B) pair is a separate result showing the concrete stops, halt times and **its own price** (PD-37).
- **Filters (all must hold):**
  - trip PUBLISHED; switches ON for new bookings, the trip's mode, the parcel's payment method and the city pair
  - arrival at B (latest estimate where one exists, otherwise the schedule) inside the parcel's delivery window
  - departure from A (earlier of schedule and estimate) ≥ now + `CFG-BOOKING-CUTOFF`
  - whole-trip capacity: a free slot of the size class and enough remaining weight
  - the mode allows the size class (`CFG-MODE-SIZE-CLASSES`, `CFG-MODE-WEIGHT-CAP`)
  - traveler ACTIVE, KYC VERIFIED, not the sender. (A traveler whose phone equals the recipient's phone is not excluded; FRAUD-001 raises a risk flag when the request or offer is created.)
  - cash: opt-in **and** trip cash switch **and** dues below `CFG-DUES-THROTTLE`
  - custody-cap headroom ≥ declared value (PD-10, PD-25)
  - traveler earning at this price ≥ `CFG-MIN-TRAVELER-EARNING`
- **Short halt (PD-24).** If the halt at A or B is below `CFG-SHORT-HALT-WARN-MINUTES`, the result carries `short_halt = true`. The request (or the sender's acceptance of an offer) must include `short_halt_ack = true`, otherwise `SHORT_HALT_NOT_ACKNOWLEDGED`.
- **Read views used (each owned by its module):** `rte_v_matchable_stop`, `trv_v_cash_eligibility`, `ldg_v_party_dues`, `idn_v_user_status`, `kyc_v_kyc_status`, `bkg_v_traveler_exposure`, `rep_v_reputation`.
- **Ranking (MATCH-002):** earliest arrival, then reliability, then rating, then earliest published. Sender may re-sort by arrival, rating or price, lowest first (PD-50); `GET /shipments/{id}/matches?sort=arrival|rating|price`.
- **`assertStillMatches`:** the same rules run on locked rows at accept.
- **Traveler view (MATCH-006).** `GET /trips/{id}/open-parcels`: the reverse query (OPEN parcels whose cities match a stop pair of this trip and that pass every filter above). Shown (the same facts a traveler sees on a request, BOOK-002): size, weight, category, contents description, fragile flag, cities, concrete stops on this trip, delivery window, declared-value band, payment method, sender first name + initial + KYC badge + rating, "You earn ₹X". Never: sender full name or phone, recipient data.
- **Offers (BOOK-008, PD-23).** `POST /trips/{id}/offers {shipmentId, pickupStopId, deliveryStopId}` creates a booking with `initiator = TRAVELER`, state OFFERED and a persisted quote (§8.4). Limits: one live request or offer per (shipment, trip, pickup stop, delivery stop); at most `CFG-MAX-OPEN-OFFERS-PER-PARCEL` live offers per parcel (`OFFER_LIMIT_REACHED`), counted under the shipment lock. The sender accepts with the §7.3 transaction (actor = sender) or declines.
- **Requests (BOOK-001).** At most `CFG-MAX-CONCURRENT-REQUESTS` live requests per parcel (`MAX_REQUESTS_REACHED`), counted separately from offers.
- **Match alerts (MATCH-005, PD-23).**
  - On `network.trip.published` / `.capacity_increased`: job `matching.alert-senders(tripId)` finds OPEN parcels the trip matches.
  - On `shipments.shipment.published`: job `matching.alert-travelers(shipmentId)` finds PUBLISHED trips that match.
  - Each alert inserts `mtc_alert_log(user_id, shipment_id, trip_id, direction, sent_on)` with a unique key on (shipment, trip, direction), so a pair is alerted at most once each way. Skipped when the user already received `CFG-MATCH-ALERT-MAX-PER-DAY` alerts today. Emits `marketplace.match_alert.created`; comms sends it.

### 8.4 shipments/pricing (PRICE-001..003, PD-15, PD-37, PD-44)

- **Pure function** `price(size_class, distance_m, payment_method, config_snapshot)` → `{band, P, C, G, E}` in integer paise, rounded half-up; cash methods round P up to ₹10. `C = max(P × CFG-COMMISSION-PCT, CFG-MIN-COMMISSION)`, `G = C × CFG-GST-RATE`, `E = P − C − G`.
- **Band** from `prc_distance_band` (`CFG-DISTANCE-BANDS`); price from `prc_price_table`.
- **Quote** `prc_quote(shipment_id, trip_id, pickup_stop_id, delivery_stop_id, distance_m, distance_source, band, P, C, G, E, payment_method, config_version, valid_until)`. Created by marketplace when a request or offer is created (it reads the distance from network and calls `shipments.pricing.createQuote`). `CFG-QUOTE-TTL` limits only how long a quote may be used to **create** a request or offer. Once attached, it is honoured until the request or offer ends (PD-15). Accept never re-prices.
- **Draft estimate (PD-37).** Shipments computes an **estimate** (not persisted) from `rte_city_pair_distance` and shows "Estimated ₹X"; the exact price is shown on each match result.
- **Snapshots.** The booking copies the quote amounts and a config snapshot: commission %, GST rate, `CFG-SENDER-CANCEL-FEE` (fixed amount, PD-44), `CFG-SENDER-LATE-REFUND-PCT`, `CFG-TRAVELER-COMP-SHARE`, `CFG-MISSED-HANDOVER-FEE`, `CFG-MISSED-FEE-TRAVELER-SHARE`.

### 8.5 money/ledger: funds flow, accounts and posting rules (AD-15; CA review [EXTERNAL])

#### 8.5.1 Where money sits (PD-07, BR-31)

| Holder | What it holds |
|---|---|
| **Customer funds held** at the provider ("escrow" below) | Senders' online payments not yet released (BR-31). Implemented by the vendor's split, route or escrow product [EXTERNAL] |
| **Provider merchant balance** | GoParcel's own money at the provider: platform share released from escrow, dues collected, reserve top-ups |
| Bank: operating | GoParcel operating money; TDS and GST are paid from here |
| Bank: reserve | Funded compensation reserve (OQ-17); topped up to the merchant balance when needed |

#### 8.5.2 Money movements

| # | Movement | From → to | Port operation (reference) |
|---|---|---|---|
| M1 | Online payment | Sender → escrow | `createOrder(order:<attemptId>)` + checkout + webhook |
| M2 | Refund of an online payment | Escrow → sender's original method | `refund(refund:<refundId>)` |
| M3 | Traveler earning or compensation share paid | Escrow → traveler | `transferHeld(payout:<payoutId>:ESCROW)` |
| M4 | Platform share release (C + G; retained fees) | Escrow → merchant | `transferHeld(release:<bookingId>:<kind>)` |
| M5 | Escrow deductions release (dues netted and tax withheld from escrow items) | Escrow → merchant | `transferHeld(release:<payoutId>:DEDUCTIONS)` |
| M6 | Dues payment | Payer → merchant | `createPaymentLink(link:<linkId>)` |
| M7 | Merchant-funded payout (dues-funded credits, sender compensation, cash-booking refunds) | Merchant → person | `payout(payout:<payoutId>:MERCHANT)` |
| M8 | Overpaid dues refund | Merchant → payer | `refund(refund:<refundId>)` on the link payment |
| M9 | Provider fees | Deducted by provider | From settlement reports |
| M10 | Reserve top-up | Bank reserve → merchant | Bank transfer by finance, recorded by command |
| M11 | Tax remittance | Bank operating → government | Finance command |

**Payee registration.** If the vendor requires each payee (traveler, or a sender receiving a payout) to be registered as a linked or vendor account, `registerPayee(person, beneficiary)` runs after beneficiary validation, and the payee reference is stored on `pay_beneficiary`. The onboarding screens include this step when the adapter reports it is required.

**Hard vendor criteria** (a vendor failing any of these cannot be used without changing this section):
1. Customer funds held until GoParcel instructs release, with partial releases to several destinations.
2. Payouts from the merchant balance to validated beneficiaries.
3. Payment links with a fixed amount, expiry and cancellation.
4. **Every** money call (order, refund, transfer, payout, link) is idempotent by GoParcel's reference **or** can be fetched by that reference.
5. Settlement and payout reports that carry those references.
6. Beneficiary validation. Signed webhooks.

Counsel must approve the funds-flow model before Stage P (PD-36) [EXTERNAL].

#### 8.5.3 Chart of accounts

| Account | Type | Sub-ledger |
|---|---|---|
| `provider_escrow`, `provider_merchant_balance`, `bank_operating`, `bank_reserve` | Asset | escrow per booking |
| `traveler_dues_receivable`, `sender_dues_receivable` | Asset | per person, itemised in `ldg_dues_item` |
| `customer_funds_held` | Liability | per booking |
| `traveler_earnings_pending` | Liability | per person (window not passed) |
| `traveler_earnings_contingent` | Liability | per person (funded only when linked dues are paid, BR-38) |
| `traveler_earnings_payable` | Liability | per person |
| `sender_payable` | Liability | per person (compensation, cash-booking refunds) |
| `refunds_in_transit`, `payout_clearing`, `gst_payable`, `tds_payable`, `suspense` | Liability | — |
| `commission_revenue`, `cancellation_fee_revenue`, `missed_handover_fee_revenue`, `bad_debt_recovery` | Revenue | — |
| `gateway_fees`, `compensation_expense`, `bad_debt_expense` | Expense | — |
| `compensation_recovery` | Contra-expense | — |
| `owner_funding` | Equity | — |

#### 8.5.4 Posting rules

`P` = price, `C` = commission, `G` = GST on commission, `E = P − C − G`. Every journal balances to zero and carries cause, actor and provider reference. "Payable item" = a `pay_payable_item` row created in the same transaction (§8.7).

| # | Event | Debit | Credit | When / notes |
|---|---|---|---|---|
| E1 | Online capture | provider_escrow P | customer_funds_held P | Attempt → SUCCEEDED (amount and order matched) |
| E2 | Traveler earns on an online booking | customer_funds_held P | traveler_earnings_pending E; commission_revenue C; gst_payable G | Delivery DELIVERED, or a terminal outcome where the traveler earns (PD-33); creates an ESCROW payable item in PENDING_WINDOW |
| E3 | Window passed | traveler_earnings_pending E | traveler_earnings_payable E | Booking COMPLETED or outcome final; item → ELIGIBLE |
| E4 | Platform share released | provider_merchant_balance (C + G) | provider_escrow (C + G) | M4 instructed at E3; posted when the provider confirms |
| E4f | Provider fee | gateway_fees F | provider_escrow or provider_merchant_balance F (where the provider took it) | Reconciliation, from the settlement report |
| E5 | Payout planned for a person | traveler_earnings_payable Xt; sender_payable Xs | traveler_dues_receivable Dt; sender_dues_receivable Ds; tds_payable W; payout_clearing N | Payout run. `N = Xt + Xs − Dt − Ds − W ≥ 0`. Deductions take dues and tax from MERCHANT-funded items first, then ESCROW items (§8.7) |
| E6 | Leg paid | payout_clearing N_leg | provider_escrow (ESCROW leg) or provider_merchant_balance (MERCHANT leg) | Leg → PAID |
| E6d | Escrow deductions released | provider_merchant_balance (De + We) | provider_escrow (De + We) | M5 confirmed |
| E7 | Leg failed | Exact reversal of that leg's lines of E5 | — | Leg → FAILED; its items → ELIGIBLE; its dues lines restored |
| E8 | Cash collected at pickup | traveler_dues_receivable (C + G) | commission_revenue C; gst_payable G | In the pickup transaction; creates a dues item |
| E9 | COD collected at delivery | traveler_dues_receivable (C + G) | commission_revenue C; gst_payable G | In the delivery transaction; creates a dues item |
| E10 | Online refund requested (full or partial) | customer_funds_held R | refunds_in_transit R | Refund REQUESTED |
| E11 | Refund succeeded | refunds_in_transit R | provider_escrow R (online) or provider_merchant_balance R (dues overpayment) | Refund SUCCEEDED |
| E12 | Online sender cancel with retention: refund R, retained K = P − R, traveler share S | customer_funds_held P | refunds_in_transit R; traveler_earnings_payable S; cancellation_fee_revenue (K − S) | Early cancel: R = P − fee, S = 0. Late, no-show, inspection refused: R = P × `CFG-SENDER-LATE-REFUND-PCT`, S = K × `CFG-TRAVELER-COMP-SHARE`. S is an ESCROW payable item, ELIGIBLE at once. Then M4 releases (K − S): Dr provider_merchant_balance / Cr provider_escrow |
| E13 | Sender fee as dues (cash booking; or sender fault after a provisional refund, PD-30), fee F, traveler share S | sender_dues_receivable F | cancellation_fee_revenue (F − S); traveler_earnings_contingent S | Creates a dues item and an OPEN contingent credit linked to it |
| E14 | Dues paid by link, amount A, owed O | provider_merchant_balance A | dues_receivable min(A, O); refunds_in_transit (A − O) if A > O | Overpayment refunded automatically (M8 → E11) |
| E15 | Contingent credit funded, amount s | traveler_earnings_contingent s | traveler_earnings_payable s | Same transaction as E14 or E5 netting; MERCHANT payable item, ELIGIBLE |
| E17 | Compensation decided, traveler fault, X | compensation_expense X; traveler_dues_receivable X | sender_payable X; compensation_recovery X | Dispute decision; MERCHANT payable item for the sender |
| E20 | Cash-at-pickup price back (traveler fault or no fault) | commission_revenue C; gst_payable G; traveler_dues_receivable (P − C − G) | sender_payable P | Outcome decision. The traveler ends up owing all the cash collected |
| E21 | Traveler dues written off | bad_debt_expense | traveler_dues_receivable | Finance, two approvers, after `CFG-WRITEOFF-AFTER-DAYS` |
| E22 | Reserve: owner funds it / top-up | bank_reserve / provider_merchant_balance | owner_funding / bank_reserve | Finance command |
| E23 | Missed-handover fee F, traveler share S | sender_dues_receivable F | missed_handover_fee_revenue (F − S); traveler_earnings_contingent S | Dues item + contingent credit |
| E24 | Unmatched provider money | provider_escrow or provider_merchant_balance | suspense | Reconciliation; cleared by finance command |
| E25 | Booking value owed by the sender as dues (COD refused outbound, P; return-leg price, P_r) | sender_dues_receivable P | commission_revenue C; gst_payable G; traveler_earnings_contingent E | Carrying traveler's earning is contingent (BR-38) |
| E26 | Sender dues written off (PD-35), F with linked contingent S | bad_debt_expense (F − S); traveler_earnings_contingent S | sender_dues_receivable F | Contingent credits → LAPSED; traveler notified |
| E27 | Payment after write-off, A, reviving lapsed credits s | provider_merchant_balance A | bad_debt_recovery (A − s); traveler_earnings_payable s | Lapsed credits revived oldest first |
| E28 | Online earning reversed (traveler fault after E2) | traveler_earnings_pending E; commission_revenue C; gst_payable G | refunds_in_transit P | Price back to the sender (PD-33); payable item → VOID |
| E29 | Tax remitted | tds_payable or gst_payable | bank_operating | Finance command |
| E23R | Missed-handover fee reversed after a traveler-caused finding (PD-52), per dues item: fee F, traveler share S; paid part A (unpaid U = F − A); funded share s_f, unfunded s_u (S = s_f + s_u) | missed_handover_fee_revenue (F − S); traveler_earnings_contingent s_u; traveler_earnings_payable s_f if the share is not yet paid out (its payable item → VOID) **or** traveler_dues_receivable s_f if it was paid out (recovered as traveler dues) | sender_dues_receivable U; refunds_in_transit A_link (the part paid by link, refunded on that payment, M8); sender_payable A_net (the part settled by payout netting, paid to the sender's account); A = A_link + A_net | Ops command or traveler self-report (PD-52) |
| E25R | Return-leg E25 reversed (fault corrected to the traveler, or parcel lost on the return trip); also the outbound COD E25 when the final fault is the traveler's or no fault (C.8.1) | Exact reverse of the return-leg E25, using the same paid/unpaid split as E23R | — | Ops decision |

**Allocation rule (one rule everywhere; AUD2-007).** Money received against a person's dues (link payment, payout netting, compensation netting) is applied to that person's dues items **oldest first**. A contingent credit is funded **in proportion** to how much of its own linked dues item has been paid (rounded down to the paisa, with the remainder on full payment).

GST on fees and on gateway fees, revenue-recognition timing, TDS and the full table are reviewed by the CA (T-6) [EXTERNAL]. The structure does not change with the answers; rates and extra tax lines do.

#### 8.5.5 Ledger integrity

- `ldg_journal_entry` and `ldg_posting` are append-only: an `UPDATE`/`DELETE` trigger rejects changes; runtime roles have `INSERT`, `SELECT` only. A deferred constraint trigger enforces that each journal sums to zero.
- `ldg_party_balance(account_id, balance_paise, version)` is updated in the same transaction as each posting, locked last. The nightly `ledger.balance-proof` compares it with `SUM(postings)`; a difference is a P1 alert.
- **Property tests (§15):** journals balance; party balance = Σ postings; no payout below zero; contingent credits funded ≤ dues paid; for every terminal booking whose refunds and payouts are final, its `customer_funds_held` and escrow sub-ledgers are zero.

### 8.6 money/payments (PAY-001..005, PAY-008..010, PD-08, PD-31)

**Port `PaymentProvider`:** `createOrder(ref, amount, expiresAt)`, `fetchOrderByRef(ref)`, `fetchPayment(id)`, `refund(ref, paymentId, amount)`, `fetchRefundByRef(ref)`, `transferHeld(ref, destination, amount)`, `fetchTransferByRef(ref)`, `payout(ref, beneficiary, amount)`, `fetchPayoutByRef(ref)`, `createPaymentLink(ref, amount, expiresAt)`, `cancelPaymentLink(ref)`, `fetchPaymentLink(ref)`, `validateBeneficiary(details)`, `registerPayee(person, beneficiary)`, `fetchSettlementReport(date)`, `fetchPayoutReport(date)`, `verifyWebhook(raw, headers)`. Adapters: `sandbox` (Stage A, tests) and the chosen vendor [EXTERNAL OQ-19].

**Provider is the source of truth.** A webhook or poll only says which order to look at. Payments fetches the current status by reference and applies it with a conditional transition. Before marking SUCCEEDED, the **amount and order reference must match** the attempt. A mismatch creates an `AMOUNT_MISMATCH` reconciliation item, posts E24, and never confirms anything.

- One PENDING attempt per booking (partial unique index). Provider order expiry = `payment_due_at`.
- `createOrder` is called with the reference `order:<attemptId>`. On a timeout the adapter calls `fetchOrderByRef` before any retry, so one attempt never has two live orders.

**On SUCCEEDED** (the transaction that wins the conditional update): post E1, emit `money.attempt.captured` with the provider's `captured_at`. Marketplace handles it:
- booking ACCEPTED_AWAITING_PAYMENT and `captured_at ≤ payment_due_at` → CONFIRMED, `custody.createDelivery`
- anything else → `money.createAutomaticRefund(attempt, reason)`; a partial unique index `pay_refund(payment_attempt_id) WHERE kind='AUTOMATIC'` makes a second one impossible

**Payment deadline (PD-08, PD-31; AUD2-010).** `marketplace.sweep-payment-due` per claimed booking:
1. Outside any transaction, fetch the provider status of the booking's attempts and apply any capture (above).
2. Provider unreachable and `now < payment_due_at + CFG-PAY-EXPIRY-MAX-DEFER` → release the lease and retry later. Booking stays reserved.
3. Otherwise run the expiry transaction. It locks the attempts (rank 10) and:
   - if any attempt is SUCCEEDED with `captured_at ≤ payment_due_at` → **confirm instead** (same transaction);
   - else booking → PAYMENT_EXPIRED, capacity released, shipment → OPEN.
4. Any capture applied after expiry → automatic refund and a message to the sender explaining why (PD-31).

**Extension (SUP-002).** Support may extend `payment_due_at` once by up to `CFG-PAY-WINDOW-MAX-EXTENSION`, only if `departure − new_due ≥ CFG-BOOKING-CUTOFF`. If the vendor cannot update an order's expiry, the attempt is expired and a new attempt/order is created (AUD2-023.8).

**Refunds.** `REQUESTED → SUBMITTED → SUCCEEDED | FAILED | UNKNOWN`. The provider call happens after the refund row commits (outbox).
- **UNKNOWN** (timeout or 5xx): resolved only by `fetchRefundByRef`. Found → apply its status. Not found ≥ 10 min after submission → resubmit with the **same** reference (safe under vendor criterion 4).
- **FAILED** (the provider confirms nothing moved): retry with a **new** reference `refund:<id>:<n>` up to `CFG-REFUND-RETRIES`, then finance.
- Any refund or payout leg in UNKNOWN longer than `CFG-UNKNOWN-MONEY-ALERT-MINUTES` raises an alert.

**Webhooks.** Verify the signature → insert `pay_provider_event` and an outbox row in one transaction → 200. Database unavailable → 503 so the provider retries. `/api/v1/webhooks/*` is served on `api.<domain>`.

**Cash confirmation (PAY-003/004).** `pay_cash_confirmation(delivery, stage)` is unique per delivery and stage. It is recorded when the traveler taps "Cash received". E8 or E9 is posted in the pickup or delivery transaction (if pickup never happens, no debit exists). An upheld cash dispute posts a reversal.

**Dues (PAY-009/010, PD-35; AUD2-009).**
- Throttle and hard block use the cached balance plus the age of the oldest unpaid dues item. `money.dues-age` applies the 30-day hard block through `access.restrict` (system actor).
- **One open payment link per person.** Creating a new link, or netting dues in a payout run, first cancels the open link at the provider (`cancelPaymentLink`) under the link lock. A link amount equals the dues owed at creation. If a cancelled or stale link is paid anyway, E14 posts the excess to `refunds_in_transit` and M8 refunds it.
- Sender dues older than `CFG-SENDER-DUES-WRITEOFF-DAYS` are listed daily for finance; write-off is a two-person command (E26). Written-off dues still block the sender until paid (E27 on payment).

**Reconciliation (PAY-008).** Daily, by provider reference:

| Item | Example | Default action |
|---|---|---|
| ORPHAN_CAPTURE | Provider has a capture GoParcel never recorded | Fetch and apply; refund if no booking |
| MISSING_AT_PROVIDER | Ledger says captured or paid; provider has nothing | Hold the related payable items; finance |
| AMOUNT_MISMATCH | Amounts differ | Hold; suspense (E24); finance |
| SETTLEMENT_PENDING | Within `CFG-SETTLEMENT-TOLERANCE-DAYS` | Re-check next run |
| FEE_VARIANCE | Fee differs from expected | E4f; flag above threshold |
| STATUS_MISMATCH | Refund, transfer or payout status differs | Apply provider truth; reverse if needed |
| ESCROW_RESIDUAL | A terminal booking's escrow sub-ledger is not zero | Finance |

Each item places a `RECONCILIATION` hold on the affected payable items.

**After a point-in-time restore:** re-fetch provider events and statuses since the restore point, re-apply them with the normal idempotent handlers, run reconciliation, and keep payouts paused (`SWITCH-PAYOUTS`) until no item is unexplained (§14.7).

### 8.7 money/payouts (PAY-006, PD-09, PD-32, PD-34; AUD2-002, AUD2-020)

- **Payable item** — one per credit owed to a person: online earning (E2/E3), compensation share (E12/E15), dues-funded earning (E15), sender compensation (E17) or cash-booking price back (E20). Fields: person, source, funding (`ESCROW` | `MERCHANT`), booking, amount, `eligible_at`, state, payout leg.
  - States: `PENDING_WINDOW → ELIGIBLE → IN_PAYOUT → PAID`; `ON_HOLD` while any hold applies (BR-17); `VOID` when reversed by an outcome (E28).
  - Online earnings become ELIGIBLE only through marketplace's completion (E3). There is no separate money window.
- **Hold** — `DISPUTE`, `RISK`, `RECONCILIATION`, `MANUAL`, `EARLY_DELIVERY`. Target: a booking's items or a whole person. Placed by marketplace, trust, backoffice or money itself; released only by resolution or an authorised command.
- **Daily run** (`SWITCH-PAYOUTS` must be ON). For each person with ELIGIBLE items, one pg-boss job with singleton key `payout:<personId>` (the payable-item partial unique index is the real guarantee). In one transaction:
  1. Lock ELIGIBLE items, check holds, beneficiary validity and the cooling periods (§8.1) under lock.
  2. Compute per item: dues netted and tax withheld. Order: the person's dues (as sender **and** as traveler, PD-34; written-off sender dues are included and their lines post as E27, reviving lapsed credits, PD-49) and withholding (§8.15) are taken from MERCHANT-funded items first, then ESCROW items. Online refunds are never part of a payout (PD-34).
  3. Create `pay_payout` (statement, state OPEN) and up to two `pay_payout_leg` rows (ESCROW, MERCHANT) with references `payout:<id>:ESCROW` and `payout:<id>:MERCHANT`. Plus, when ESCROW items carried deductions, a release instruction `release:<id>:DEDUCTIONS`.
  4. Items → IN_PAYOUT (linked to their leg). Post E5. Cancel any open dues link (§8.6).
  5. A leg with a net amount of 0 → SETTLED_INTERNALLY at once: no provider call; its items → PAID.
- After commit, legs are submitted through the outbox.
- **Leg states:** `PLANNED → SUBMITTED → PAID | FAILED | UNKNOWN`; `UNKNOWN` resolved by `fetchTransferByRef` / `fetchPayoutByRef` as in §8.6.
  - PAID → E6; its items → PAID.
  - FAILED → E7 for that leg only; its items → ELIGIBLE. The other leg is unaffected, so nothing is paid twice.
  - The statement becomes COMPLETED when all legs are final and paid, PARTIALLY_FAILED otherwise.
- **Failure classification (AUD2-014).** `BENEFICIARY` → the person is asked to re-verify the account. `FUNDING` (insufficient merchant balance) → finance alert, and the person is told the payout is delayed (no action asked of them). `PROVIDER` → automatic retry in the next run.
- **D-18 timing.** An online earning is ELIGIBLE when the booking completes (`CFG-DISPUTE-WINDOW`, 48 h after delivery) and is paid in the next daily run, within 72 h.

### 8.8 marketplace: cancellations, missed handovers and outcomes (BOOK-004..006, HAND-008..012, PD-05, PD-16, PD-17, PD-27, PD-30, PD-33, PD-44)

All rows are marketplace use cases in canonical lock order. Amounts come from the booking's config snapshot. Masked-call teardown, notifications and re-matching are outbox events.

| Trigger | From | Booking → | Delivery / shipment / capacity | Money | Reliability |
|---|---|---|---|---|---|
| Sender withdraws request | REQUESTED | CANCELLED_BY_SENDER | — / OPEN / — | none | — |
| Traveler withdraws offer | OFFERED | CANCELLED_BY_TRAVELER (`OFFER_WITHDRAWN`) | — | none | — |
| Sender cancels before paying | AAP | CANCELLED_BY_SENDER | — / OPEN / release | none; later capture refunded | — |
| Traveler withdraws before payment | AAP | CANCELLED_BY_TRAVELER | — / OPEN / release | none; later capture refunded | Traveler |
| Sender cancels early (> `CFG-SENDER-LATE-CANCEL-HOURS` before pickup) | CONFIRMED | CANCELLED_BY_SENDER (`EARLY`) | CANCELLED / OPEN / release | Online: E10 + E12 (fee, S = 0). Cash: E13 (fee, S = 0) | — |
| Sender cancels late, sender no-show, inspection refused | CONFIRMED | CANCELLED_BY_SENDER (`LATE` / `SENDER_NO_SHOW` / `INSPECTION_REFUSED`) | CANCELLED / OPEN / release | Online: E10 + E12 (late refund %, traveler share). Cash: E13 with F = P − P × `CFG-SENDER-LATE-REFUND-PCT` and S = F × `CFG-TRAVELER-COMP-SHARE` (PD-47) | — |
| Traveler cancels or no-show | CONFIRMED | CANCELLED_BY_TRAVELER | CANCELLED / OPEN / release | Online: full refund (E10). Cash: none | Traveler (not if delay outside control, TRIP-005) |
| Delay breaks window, sender cancels | CONFIRMED | CANCELLED_BY_SENDER (`DELAY_OUTSIDE_WINDOW`) | CANCELLED / OPEN / release | Full refund | None if the traveler's reason is accepted |
| Trip cancelled by ops (PD-48) | REQUESTED, OFFERED, AAP, CONFIRMED | CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`) | CANCELLED / OPEN / release | Online: full refund (E10). Cash: none | Only if ops records traveler fault |
| Trip cancelled by the traveler (TRIP-004) | REQUESTED, OFFERED, AAP, CONFIRMED | CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`) for REQUESTED/OFFERED; CANCELLED_BY_TRAVELER for AAP/CONFIRMED | As above | Per traveler-cancel row | Traveler for AAP/CONFIRMED |
| Material trip edit (PD-16) | REQUESTED, OFFERED | CANCELLED_BY_SYSTEM (`TRIP_CHANGED`) | — | none | — |
| Support cancel (SUP-002) | AAP, CONFIRMED | CANCELLED_BY_SYSTEM (`SUPPORT`) | CANCELLED / OPEN / release | Full refund (no fault) | — |
| Mismatch decline (RV-03, PD-30) | CONFIRMED | CANCELLED_AT_PICKUP | CANCELLED / OPEN / release | **Online: full refund at once (E10).** Cash: none. Review decides later: SENDER_FAULT → E13 with F = the late-cancel retained amount `P − P × CFG-SENDER-LATE-REFUND-PCT` and S = F × `CFG-TRAVELER-COMP-SHARE`; NO_FAULT → nothing more. Not decided by `sla_ends_at` → NO_FAULT, `auto_closed = true` | Per decision |
| Recipient misses delivery (HAND-008, PD-05) | IN_FULFILMENT | stays | IN_TRANSIT → EXCEPTION; `collection_deadline_at` = choice window (`CFG-MISSED-CHOICE-WINDOW`) then 12 h (`CFG-FINAL-DEST-COLLECTION-HOURS`); delivery stop may move to a later stop or a final-destination point; the choice is made by the recipient or the sender, first valid choice wins (PD-51) | Missed fee as sender dues (E23) | — (traveler-caused miss: no fee, traveler mark) |
| Collected later | IN_FULFILMENT | stays | EXCEPTION → IN_TRANSIT → DELIVERED | Normal delivery postings | — |
| Not collected by deadline; recipient refused; COD refused | IN_FULFILMENT | stays | EXCEPTION → RETURN_IN_TRANSIT (new return code pair). **Return plan (PD-53), started by ops:** `COLLECT_AT_DESTINATION` (the sender, in person, collects from the traveler at a public point at the traveler's final destination; no return-leg price) or `TRAVELER_RETURN_TRIP` (ops attaches the traveler's own published trip back; the traveler accepts; return trip capacity reserved; return-leg quote recorded on this booking). Neither possible → custody resolution. Custody stays with the original traveler. | COD refused: E25 for the outbound price. Return-leg price (sender/recipient fault, `TRAVELER_RETURN_TRIP` only): E25 posted **once**, when the traveler accepts the return plan; the outcome table below shows totals, never a second posting | — |
| Traveler caused the miss (PD-52) | IN_FULFILMENT | stays | Cause set to `TRAVELER_MISSED` by the traveler's report or an ops command; delivery continues per HAND-008 (traveler redelivers at own cost) or returns with traveler fault | E23R (reverses the fee, refunding any part the sender already paid and recovering any traveler share already paid); if a return-leg E25 was posted, E25R | Traveler |
| Returned | IN_FULFILMENT | CLOSED_RETURNED | RETURNED / CLOSED | Per outcome table below | Per fault |
| Lost | IN_FULFILMENT | CLOSED_LOST | LOST / CLOSED | Per outcome table below | Traveler if at fault |
| Abandoned (HAND-011) | IN_FULFILMENT | CLOSED_ABANDONED | ABANDONED / CLOSED | As RETURNED, sender fault; disposal per counsel-approved terms [EXTERNAL] | — |
| Delivered with damage claim | IN_FULFILMENT | COMPLETED after the dispute decision | EXCEPTION → DELIVERED, or DELIVERED | Per outcome table | Per decision |
| Delivered, window passed, no dispute | IN_FULFILMENT | COMPLETED | — | Online: E3 (+ M4 release). Cash/COD: nothing further | — |

**Outcome postings by fault (PD-33; PRD table C.8.1).**

| Outcome and fault | Online | Cash at pickup | COD |
|---|---|---|---|
| LOST, traveler fault | E10 full refund + E17 compensation | E20 + E17 | E17 only |
| LOST, no fault established | E10 full refund | E20 | nothing |
| LOST/seized, sender fault | E2 (traveler earns) | nothing more (traveler kept the cash; E8 already posted) | E25 (outbound as sender dues) |
| Damage, traveler fault | E28 (earning reversed, price back) + E17 | E20 + E17 | E20 (the COD cash the recipient paid is paid back to the sender; the traveler owes it, PD-46) + E17 |
| Damage, sender fault or no fault | normal (E3) | normal | normal |
| RETURNED, sender/recipient fault | E2 for outbound (+ return-leg E25 already posted at return-plan acceptance, only for `TRAVELER_RETURN_TRIP`) | (return-leg E25 already posted, only for `TRAVELER_RETURN_TRIP`) | E25 outbound (already posted at COD refusal) (+ return-leg E25 as for online) |
| RETURNED, traveler fault | E10 full refund | E20 | nothing |
| ABANDONED | As RETURNED, sender fault | | |

The fault on LOST and damage is decided in a dispute (§8.11). The fault on RETURNED comes from the EXCEPTION cause (`RECIPIENT_MISSED`, `RECIPIENT_REFUSED` or `COD_REFUSED` = sender/recipient fault; `TRAVELER_MISSED` = traveler fault), and ops may correct it with a reason. Booking `dispute_window_ends_at` for a CLOSED_* booking = terminal time + `CFG-DISPUTE-WINDOW`; **traveler** earnings created by the outcome follow it. Amounts owed to the sender (compensation E17, cash price back E20) are ELIGIBLE as soon as the decision is final (PRD PAY-006, RV-04).

**Return plan (PD-53).** Fields on `bkg_booking`: `return_plan` (`COLLECT_AT_DESTINATION` | `TRAVELER_RETURN_TRIP`), `return_plan_status` (`PROPOSED` | `ACTIVE` | `DECLINED` | `EXPIRED` | `DONE`), `return_point_id` and `return_window_starts_at/ends_at` (collection), `return_trip_id`, `return_pickup_stop_id`, `return_delivery_stop_id`, `return_quote_id`, `return_plan_response_due_at`.
1. A needed return (collection deadline passed, recipient refused, COD refused) raises a "return needed" ops item; the delivery stays in EXCEPTION.
2. `COLLECT_AT_DESTINATION` (not allowed when the traveler is at fault): ops picks a public point and window (≤ `CFG-FINAL-DEST-COLLECTION-HOURS`); the plan is ACTIVE at once; delivery → RETURN_IN_TRANSIT; RETURN-stage codes are created; the sender is notified. Only the sender, in person, collects (no named collector in the pilot).
3. `TRAVELER_RETURN_TRIP`: ops attaches one of the traveler's PUBLISHED or IN_PROGRESS trips with a stop near the traveler's current location and a stop in the sender's city; plan PROPOSED with `return_plan_response_due_at = now + CFG-RETURN-PLAN-RESPONSE-HOURS`; the traveler is notified. **Accept** (`POST /deliveries/{id}/return-plan`) is allowed only while the return trip is PUBLISHED, IN_PROGRESS or WITHDRAWN (a restricted traveler must still bring the parcel back, BR-41) and its return pickup stop has not been departed, otherwise `RETURN_PLAN_EXPIRED`; it locks and reserves that trip's capacity, posts the return-leg E25 (sender/recipient fault only), plan ACTIVE, delivery → RETURN_IN_TRANSIT. **Decline** or timeout → DECLINED/EXPIRED and back to ops.
4. Capacity reserved for a return leg is released when the delivery is RETURNED, LOST or ABANDONED, or when the plan is replaced.
5. Not collected within the window, or nothing workable → custody resolution (DISP-005); ABANDONED rules apply after `CFG-ABANDON-DAYS`.
6. `return_plan_status` → DONE when the delivery becomes RETURNED, LOST or ABANDONED.

**CancellationReview** `(booking_id, raised_by, reason, evidence_ids, status OPEN|DECIDED, decision SENDER_FAULT|NO_FAULT, auto_closed, decided_by, decided_at, sla_ends_at)`. It appears in the ops queue. The booking stays CANCELLED_AT_PICKUP; the decision drives money only.

### 8.9 custody: handover, codes and offline (HAND-001..013, PD-11, PD-26..PD-29; AUD2-003, AUD2-013, AUD2-018)

**Stages and codes.** Each delivery has stages `PICKUP`, `DELIVERY` and, when needed, `RETURN`, in `cur_handover_stage(delivery_id, stage, window_starts_at, sync_due_at, verified_at, claimed_at)`. Each stage has two 6-digit codes in `cur_handover_code(stage, side, code_enc, code_hmac, attempts, locked_at, regenerated_count)`:
- **counterparty code:** shown to the sender (pickup, return) or the recipient (delivery); entered by the traveler
- **traveler code:** shown to the traveler; entered by the counterparty

Codes are stored AES-GCM encrypted (for display) plus HMAC (for verification); never plain text. A code is decrypted only for its authorised viewer through `custody.getCodeForDisplay(deliveryId, stage, viewer)`, and each call is logged. **Codes never appear in WhatsApp or SMS messages** (BR-42). Attempts are counted per stage across both codes; at `CFG-HANDOVER-CODE-MAX-ATTEMPTS` entry locks.

**Verification (either phone; PD-11).** `marketplace.recordPickup | recordDelivery | recordReturn` accepts the traveler submitting the counterparty code, or the counterparty (sender, or recipient via the recipient session) submitting the traveler code. It checks the actor is the booked party and the stage's account rule (PD-26: pickup only), calls `custody.verifyCode` inside the transaction, and makes the transitions. Custody transfers on verification, not on photo upload (BR-29). **A correct submission for a stage that is already verified returns the original success** (idempotent), never `CODE_INVALID`.

**Handover window and sync deadline (PD-27).**
- `window_starts_at` = scheduled arrival at the stop (the handover's scheduled time, PD-27). Reports made before it apply immediately.
- `sync_due_at` = the later of scheduled and estimated departure from the stop + `CFG-HANDOVER-SYNC-MINUTES`, for every stage.
- **Pending-sync reports.** Between `window_starts_at` and `sync_due_at`, any report that would end or change the booking because of this handover (sender cancel, traveler cancel or no-show, sender no-show, recipient missed, trip cancel) is stored as `bkg_pending_report(booking, type, reporter, reported_at, apply_at = sync_due_at, status PENDING)`. The API returns `202 PENDING_SYNC`, and both parties see "We'll confirm after the handover check".
- `marketplace.sweep-pending-reports` at `apply_at`: if the stage is still unverified → apply the report through its normal flow (APPLIED); if it was verified → SUPERSEDED, both parties notified.

**Offline queue.**
1. No network: the web app stores `{deliveryId, stage, code, claimed_at, idempotencyKey}` in **IndexedDB** and shows "Saved — will verify when you're back online". It never says the code is correct; nothing is verified on the device.
2. It retries on reconnect, on app open, and through Background Sync where the browser supports it. The entry is deleted when the server acknowledges it, or after 24 h.
3. The server verifies with the same attempt limits. Custody is recorded at server time; `claimed_at` is kept as evidence. If `verified_at − claimed_at > CFG-HANDOVER-SYNC-MINUTES`, the delivery is flagged for review.
4. **Handover claims.** Either party may tap "Handed over — waiting for network". When that phone (or the other one) reaches the server, `cur_handover_claim(stage, claimed_by, claimed_at)` is recorded. It is not custody; it shows in the ops delivery monitor and in the parties' timelines.
5. A stage still unverified at `sync_due_at` raises an ops alert (`custody.sweep-sync`).

**Code regeneration (AUD-042, AUD2-023.7).** The counterparty can regenerate a stage's codes after re-authenticating by OTP, at most `CFG-CODE-REGEN-MAX` times per stage; ops can with a reason code. Each regeneration resets attempts and is audited; repeated lockouts raise a risk flag.

**Ops-issued delivery code (PD-29).** Only while the platform records a messaging incident, that is, health checks or delivery reports show both WhatsApp and SMS failing (PD-29): `custody.issueOpsDeliveryCode(deliveryId, staff, reason=MESSAGING_OUTAGE)`. Ops verifies the recipient on a masked call, reads them a single-use code valid `CFG-OPS-CODE-TTL-MINUTES`, and the recipient gives it to the traveler. Ops role, reason and audit are required, and it counts toward the stage's attempt budget.

**Plausibility (AUD2-013).**
- Delivery verified earlier than `expected_arrival_at − CFG-DELIVERY-EARLY-TOLERANCE` (train: running-status estimate) → accepted, flagged `EARLY_DELIVERY`, ops review item. Online: an `EARLY_DELIVERY` hold on that booking's payable items. Cash and COD: a `RISK` hold on the traveler's payouts until review. The hold is released only by the ops review decision (no-issue or after the follow-up action); the review has SLA `CFG-DISPUTE-SLA-DAYS` and appears in the delivery monitor.
- Evidence times are server receipt times. Browser location is never evidence.
- Recipient screens say "Never share your code by phone".

**Reopen custody (PD-28).** `trust.reopenCustody(disputeId)` (two-person) → `marketplace.reopenDelivery`: delivery DELIVERED → EXCEPTION (`CUSTODY_DISPUTED`), shipment CLOSED → IN_DELIVERY; the booking must still be IN_FULFILMENT (disputes are only possible inside the window). The parcel then follows the normal exception paths (resume, return, lost).

**Seat reveal and approach (HAND-001/002).** `seat_reveal_at` = stop time − `CFG-SEAT-REVEAL-LEAD`. Coach and seat come from network `getSeatForCounterparty` (logged). Live location (D-14) is relayed to the counterparty only, **never stored**, and stops at handover. **Relay mechanism (AD-30):** `PUT …/location` publishes the coordinates with Postgres `NOTIFY` on a per-delivery channel; every API instance holds one dedicated `LISTEN` connection and keeps only the latest position per delivery and party in memory for at most 2 minutes; `GET …/location` reads that memory. Nothing is written to any table, log or backup; a restarted instance simply waits for the next update (clients send every ~15 s). Accepted only during the final approach of a stage that is not yet verified, and from the Travel Partner only on bus and car trips (HAND-002). `pg_notify` payloads must never appear in statement logs (log level excludes statement text for this channel).

**Overdue (HAND-013).** Alerts only.

### 8.10 custody: evidence (HAND-003, HAND-007)

1. The browser captures with `getUserMedia` (D-16), re-encodes on a canvas to ≤ `CFG-PHOTO-MAX-KB`, and computes SHA-256 with SubtleCrypto.
2. `POST /deliveries/{id}/evidence` checks authorisation and stage, creates `cur_evidence(PENDING, due_at)`, and returns a signed upload URL (`evidence/{deliveryId}/{evidenceId}`).
3. `POST …/evidence/{id}/complete`: the server reads the object, checks checksum and size, records `uploaded_at` (server time), sets STORED, and emits `custody.evidence.stored` → `files.replicate` copies it to the S3 replica (versioned, Object Lock governance mode).
4. The packing-gap check (`CFG-PACKING-MAX-GAP-MINUTES`) uses server times.
5. Reads: authorisation, then a signed URL valid ≤ 5 min. Staff reads need a reason and are logged in `cur_evidence_access` (BR-15).
6. `files.integrity-sweep` re-hashes a daily rolling sample plus every object under dispute or legal hold. A mismatch is recorded as an integrity failure, and the replica copy is used.
7. Export: originals, metadata and a manifest signed with a KMS asymmetric key (format: ZIP + JSON manifest + detached signature).

The in-page camera is a client-side control; photos are user-supplied evidence (§10.7).

### 8.11 trust: disputes, compensation, custody resolution, fraud (DISP-001..005, FRAUD-001/002, PD-10, PD-43)

- **Raise (DISP-001):** in one transaction, insert the dispute, call `marketplace.markDisputeOpened(booking)` (locks the booking) and `money.placeHold(DISPUTE, booking)`.
- **Decide (DISP-002):** `dsp_compensation_decision` records fault (`TRAVELER`, `SENDER`, `NO_FAULT`), outcome, amount (≤ declared value), reason codes and decider. In the same transaction trust calls `marketplace.applyOutcome(booking, decision)`, which applies §8.8, releases or keeps holds, and calls `marketplace.markDisputeClosed`.
- **Appeal (DISP-004, DEC-057 adopted):** one appeal within `CFG-APPEAL-WINDOW-DAYS`, decided by a different senior admin. A reversal posts compensating journals; nothing is edited.
- **Custody resolution (DISP-005):** a case opened from `marketplace.booking.custody_resolution_required` or by ops. Ops acts only through handover commands (regenerate codes, change the delivery stop, start a return). No state is forced without a verified handover.
- **Exposure (PD-10):** the custody cap at accept; a second claim between the same sender–traveler pair within `CFG-PAIR-CLAIM-WINDOW-DAYS` triggers review; recovery dues unpaid `CFG-WRITEOFF-AFTER-DAYS` after the hard block are written off (E21) with the traveler kept suspended.
- **Fraud (FRAUD-001/002):** rules run as event handlers and nightly queries over read contracts. High severity → `access.restrict` and `money.placeHold(RISK, person)`.

### 8.12 access/kyc (KYC-001..005)

- Port `KycProvider`: session (DigiLocker / offline e-KYC / document), liveness, face match, **re-match against a stored reference**, result, callback.
- Stored: legal name, DOB, document type, last 4 digits, provider reference, face score, outcome, and a face reference for re-match (provider template ID, or an encrypted selfie if the vendor has no templates; retention per counsel [EXTERNAL]). The full Aadhaar number is never stored or logged.
- Duplicate identity, from three provider-agnostic signals: a provider identity token if offered; an HMAC of the normalised document number where returned (counsel to confirm for Aadhaar [EXTERNAL]); name + DOB + face similarity. A match → IN_REVIEW + risk flag.
- **PAN** (`kyc_record.pan_enc`, optional): collected in payout onboarding when `CFG-TDS-ENABLED` is true or the CA requires it (§8.15).
- KYC-005 car documents live in network (Travelers domain): licence name match against the KYC legal name; insurance expiry blocks car trips after it.
- Stage A uses a stub adapter.

### 8.13 comms: notifications, masked calling, timeline, analytics (NOTIF-001..004, TRACK-001, NFR-OBS-03)

- Notifications consumes outbox events. It composes messages from read contracts. For phone numbers it calls `getContactForNotification(subject)`, and for the recipient link `custody.getRecipientLink(deliveryId)` (§9.3). Every decryption is logged with the notification ID.
- **Messages never contain handover codes** (BR-42).
- Channels: WhatsApp (opt-in, approved templates) → SMS fallback; on-screen notifications. Retries `CFG-NOTIF-RETRIES`, then channel switch for critical events, then dead letter with an ops alert. Templates in English and Hindi with DLT IDs in config.
- Masked calling: a session opens when a booking is CONFIRMED (sender ↔ traveler, recipient ↔ traveler) and closes `CFG-MASKED-CALL-WINDOW-HOURS` after the delivery is terminal.
- Timeline (TRACK-001): built from events into `trk_timeline_event`, shown to the parties.
- Analytics (NFR-OBS-03): `trk_analytics_event(event, pseudonymous_actor = HMAC(user_id), entity refs, properties without free text, at)`. Reports by SQL views and CSV.

### 8.14 network: train data and routing (INT-06, INT-07)

- `TrainDataProvider`: `getSchedule(trainNo, date)` → stops with scheduled times, halt minutes and cumulative km (prefills TRIP-001); `getRunningStatus(trainNo, date)` → estimates.
- The worker polls running status per (train, date) for trains with a live booking, starting about 3 h before first departure. Updates go to `rte_trip_stop.est_*` and emit `network.trip.delay_reported`. If the provider is down, ETAs are hidden and users rely on traveler taps.
- `RoutingProvider.distance(a, b, mode)`: cached forever per (place pair, mode) in `rte_segment_distance`; ops can override a row with a reason.
- Vendors [EXTERNAL OQ-19].

### 8.15 money: tax withholding hook

- `WithholdingPolicy(person, financial_year, item)` → W in paise. It is a pure function; while `CFG-TDS-ENABLED = false` it returns 0.
- `pay_person_fy_gross(person, fy, gross_paise)` is updated by marketplace calls at every earning event (online delivery, cash pickup, COD delivery, outcomes), so thresholds can be applied without reading marketplace data.
- Rules, rates and PAN requirements come from the CA [EXTERNAL]; the data needed is already captured.

---

## 9. API design

### 9.1 Conventions

- REST under `/api/v1`; OpenAPI generated from the Zod contracts and served in non-production only.
- Commands are explicit actions (`POST /bookings/{id}/accept`), not generic PATCHes of state.
- Errors: problem+json with a stable `code` from `packages/contracts`.
- Cursor pagination on lists.
- No personal data in URLs. The recipient token is the only path secret; URLs carrying it are redacted in logs.
- Every mutation requires `Idempotency-Key` (§7.4). `202 PENDING_SYNC` is returned for reports held under PD-27.

### 9.2 Surfaces

| Surface | Host / path | Auth |
|---|---|---|
| User | `app.<domain>/api/v1/...` (proxied to api) | Access token in `Authorization` + refresh cookie |
| Recipient | `app.<domain>/api/v1/recipient/{token}/...` | Token + recipient OTP session (§9.3) |
| Staff | `admin.<domain>/api/v1/admin/...` (proxied) | Staff access token + refresh cookie on the admin host + role |
| Provider callbacks | `api.<domain>/api/v1/webhooks/{provider}` | Signature (+ IP allow-list where offered) |
| Health | `/healthz`, `/readyz` | None |

### 9.3 Recipient access (BR-14, PD-03, PD-12; AUD2-012)

1. When a booking is confirmed, custody creates a 256-bit token. It stores the **SHA-256 hash** (for lookup) and an **AES-GCM ciphertext** (for sending), scoped to one delivery.
2. Comms reads the link through `custody.getRecipientLink(deliveryId)` (logged) and sends it. Support "resend link" uses the same call. Ops "rotate link" (`custody.rotateRecipientLink`, reason + audit) revokes the old token.
3. When the link is first opened on a device, the page asks for an OTP sent to the recipient phone stored on the shipment. Verifying it sets a recipient session cookie (`HttpOnly; Secure; SameSite=Strict`, path `/api/v1/recipient/{token}`, lifetime until `CFG-RECIPIENT-LINK-TTL`).
4. The page is not server-rendered with sensitive data. Codes are fetched only after a tap, from an endpoint that returns `Cache-Control: no-store`.
5. `/r/*` sends `Referrer-Policy: no-referrer`, a strict CSP and no third-party scripts. Link-preview crawlers see a generic page.
6. Token resolution and recipient OTP requests are rate-limited.
7. During a dual messaging outage, PD-29 (§8.9) replaces steps 2–3 for that delivery.

### 9.4 Web ↔ API and the admin host

- `app.<domain>` and `admin.<domain>` are served by the same Next.js build; middleware serves admin routes **only** on the admin host. Each host has its own cookies; no parent-domain cookies.
- Each host proxies `/api/v1/*` to the API so cookies are first-party. Webhooks go to `api.<domain>`.
- The admin host has a stricter CSP. User-supplied text is rendered as text only.
- **CSRF:** mutations need the access token in the `Authorization` header, so cookies alone cannot authenticate a mutation. Refresh and recipient cookies are `SameSite=Strict` and path-scoped. This applies to users and staff alike.

### 9.5 Core endpoint inventory (pilot)

All mutations require `Idempotency-Key`. "Own" = the use case checks ownership. The per-module specification (§19) adds rate limits and the full error list without changing these paths.

| Method + path | Actor | Feature | Key errors |
|---|---|---|---|
| POST /auth/otp; POST /auth/otp/verify | anyone | AUTH-001/002 | RATE_LIMITED, OTP_INVALID, OTP_EXPIRED |
| POST /auth/refresh; POST /auth/logout; POST /auth/logout-all | user | AUTH-003 | — |
| POST /auth/phone-change; POST /auth/recovery/selfie | user / anyone | AUTH-004 | SELFIE_MISMATCH |
| GET/PATCH /me; GET/PATCH /me/preferences; POST /me/deletion; GET /me/export | user | USER-001/002, AUTH-006, PRIV-002 | DELETION_BLOCKED |
| POST /kyc/sessions; GET /kyc/status | user | KYC-001 | KYC_UNAVAILABLE |
| POST /me/beneficiaries | user | KYC-004 (SMS OTP + selfie) | BENEFICIARY_INVALID |
| POST /vehicles; POST /vehicles/{id}/documents | traveler | KYC-005 | VEHICLE_INSURANCE_EXPIRED |
| POST /trips; PATCH /trips/{id}; POST /trips/{id}/publish \| /cancel \| /delay; POST /trips/{id}/ticket | traveler (own) | TRIP-001..005 | TICKET_REQUIRED, TRIP_TOO_SOON, ROUTE_NOT_SUPPORTED, TRIP_LOCKED, TRIP_OVERLAP, VEHICLE_INSURANCE_EXPIRED |
| GET /trips/{id}/open-parcels; POST /trips/{id}/offers | traveler (own) | MATCH-006, BOOK-008 | OFFER_LIMIT_REACHED, NO_LONGER_MATCHES |
| POST /shipments; PATCH /shipments/{id}; POST /shipments/{id}/publish \| /withdraw; GET /shipments/{id}/estimate | sender (own) | SHIP-001..004, PD-37 | DECLARED_VALUE_ABOVE_CAP, DUES_BLOCKED |
| GET /shipments/{id}/matches | sender (own) | MATCH-001/002 | SERVICE_PAUSED |
| POST /bookings (shipment, trip, stops, short_halt_ack) | sender (own) | BOOK-001 | MAX_REQUESTS_REACHED, SHORT_HALT_NOT_ACKNOWLEDGED |
| POST /bookings/{id}/accept; POST /bookings/{id}/reject | receiving party (own) | BOOK-002, BOOK-008 | §7.3 codes |
| POST /bookings/{id}/withdraw; POST /bookings/{id}/cancel | party (own) | §8.8 | CANCEL_NOT_ALLOWED; 202 PENDING_SYNC |
| POST /bookings/{id}/payments | sender (own) | PAY-001 | PAYMENT_WINDOW_CLOSED |
| GET /bookings/{id}; GET /bookings?role= | party (own) | — | — |
| GET /deliveries/{id}; GET /deliveries/{id}/codes/{stage} | party (own) | HAND-001/004 | — |
| POST /deliveries/{id}/cash-received | traveler (own) | PAY-003/004 | — |
| POST /deliveries/{id}/pickup \| /deliver \| /return-handover (code, claimed_at) | traveler or counterparty (own) | HAND-004/006/010 | CODE_INVALID, CODE_LOCKED, PICKUP_BLOCKED_ACCOUNT |
| POST /deliveries/{id}/handover-claim | party (own) | PD-27 | — |
| POST /deliveries/{id}/decline-pickup (reason `INSPECTION_REFUSED` \| `MISMATCH` \| `CASH_NOT_PAID`) | traveler (own) | HAND-004, PAY-003. Applies immediately (both people are present; no pending sync). `INSPECTION_REFUSED` and `CASH_NOT_PAID` end as sender cancellation (`cancel_reason` `INSPECTION_REFUSED` / `SENDER_NO_SHOW`); `MISMATCH` → CANCELLED_AT_PICKUP | — |
| POST /deliveries/{id}/sender-no-show \| /recipient-missed | traveler (own) | HAND-008/009. Accepted only from the handover's scheduled time and held until the sync deadline (PD-27) | 202 PENDING_SYNC |
| POST /deliveries/{id}/approach | traveler (own) | HAND-002 ("30 min away", "Arrived"; applies immediately) | — |
| POST /deliveries/{id}/traveler-missed | traveler (own) | HAND-008 step 6, PD-52 (self-report of a traveler-caused miss; applies immediately) | — |
| POST /deliveries/{id}/return-plan (accept \| decline) | traveler (own) | HAND-010, PD-53 (accept the return trip ops attached, before `return_plan_response_due_at`) | CAPACITY_UNAVAILABLE, RETURN_PLAN_EXPIRED |
| POST /deliveries/{id}/missed-choice | sender (own) | HAND-008; first valid choice from sender or recipient wins (PD-51) | CHOICE_ALREADY_MADE |
| POST /deliveries/{id}/codes/{stage}/regenerate | counterparty (own, OTP) | §8.9 | REGEN_LIMIT_REACHED |
| POST /deliveries/{id}/evidence; POST …/evidence/{eid}/complete | party (own) | HAND-003 | CHECKSUM_MISMATCH |
| POST /disputes; POST /disputes/{id}/appeal | sender or traveler (own) | DISP-001/004. Recipients raise claims through `POST /recipient/{token}/report`; the sender appeals them (PD-55) | DISPUTE_WINDOW_CLOSED, APPEAL_NOT_ALLOWED |
| POST /bookings/{id}/rating | party (own) | RATE-001 | RATING_WINDOW_CLOSED |
| GET /me/earnings; GET /me/payouts; GET /me/dues; POST /me/dues/payment-link | user | PAY-006/009/010 | — |
| GET/POST /recipient/{token}/otp; GET /recipient/{token}; GET /recipient/{token}/codes; POST /recipient/{token}/codes/regenerate; POST /recipient/{token}/deliver; POST /recipient/{token}/report | recipient | HAND-006, PD-12, §8.9. `/report` with a claim type inside the DISP-001 windows (including a cash dispute within `CFG-CASH-DISPUTE-MINUTES`) creates a DISP-001 dispute with an automatic payout hold; otherwise it creates a support case | REGEN_LIMIT_REACHED |
| POST /support/cases | user | SUP-001 | — |
| GET /shipments; GET /shipments/{id}; GET /trips; GET /trips/{id}; GET /vehicles | owner | SHIP-*, TRIP-*, KYC-005 | — |
| POST /shipments/{id}/cancel | sender (own) | SHIP-006 (DRAFT/OPEN → CANCELLED, no live booking) | CANCEL_NOT_ALLOWED |
| PATCH /me/travel-settings | traveler | PD-19 (cash opt-in) | — |
| POST /me/appeals | user | DISP-004 (appeal an account action) | APPEAL_NOT_ALLOWED |
| GET /notifications; POST /notifications/read | user | NOTIF-001 (on-screen notifications) | — |
| POST /deliveries/{id}/traveler-no-show | sender (own) | BOOK-006, HAND-004. Accepted only from the handover's scheduled time; held until the sync deadline (PD-27) | 202 PENDING_SYNC |
| POST /deliveries/{id}/recipient-refused (reason RECIPIENT_REFUSED \| COD_REFUSED) | traveler (own) | HAND-010, PAY-004 (EXCEPTION → return) | — |
| POST /deliveries/{id}/exception-report (LOSS_REPORTED \| DAMAGE_REPORTED) | traveler (own) | HAND-012 | — |
| GET /deliveries/{id}/evidence | party (own) | HAND-007 (signed view URLs, ≤ 5 min) | — |
| POST /deliveries/{id}/call; POST /recipient/{token}/call | party / recipient | NOTIF-003 (start a masked call; session window per §8.13) | CALLING_UNAVAILABLE |
| GET/POST /deliveries/{id}/messages; GET/POST /recipient/{token}/messages | party / recipient | NOTIF-004 (fixed template messages only; no free text) | — |
| PUT /deliveries/{id}/location; GET /deliveries/{id}/location; PUT/GET /recipient/{token}/location | party / recipient (delivery stage) | D-14, HAND-002 (final approach only; relayed through AD-30, never stored; stops at handover). **The Travel Partner shares location only on bus and car trips;** on train trips no location is taken from the Travel Partner's phone and running status is used instead (HAND-002) | LOCATION_NOT_ACTIVE |
| POST /bookings/{id}/address-meeting (propose \| agree \| decline \| withdraw) | party (car bookings) | HAND-001 (both must agree); allowed only after CONFIRMED and before the stage's reveal time | ADDRESS_MEETING_CLOSED |
| POST /recipient/{token}/missed-choice | recipient | HAND-008; first valid choice wins (PD-51) | CHOICE_ALREADY_MADE |
| GET /disputes; GET /disputes/{id} | party | DISP-001/002 | — |
| GET /support/cases; GET /support/cases/{id}; POST /support/cases/{id}/messages | user | SUP-001 | — |
| GET /me/payouts/{id} | user | PAY-006 (statement with lines and legs) | — |
| /admin/* (queues and commands, §13.4) | staff (role) | ADMIN-001..010 | FORBIDDEN, APPROVAL_REQUIRED |
| POST /webhooks/{provider} | provider | PAY-002, NOTIF-002, KYC | 401 / 503 |

---

## 10. Security and privacy

### 10.1 Authorisation

- Guards resolve the actor (user, recipient, staff role, system); use cases check ownership.
- Staff permissions follow PRD §3.5 and are encoded once in `packages/contracts`. ✋ actions use `PendingApproval` (proposer ≠ approver).
- Authorisation-matrix tests are generated from the permission map.

### 10.2 Encryption and keys (AD-16)

- Transport: TLS 1.2+ and HSTS. At rest: Supabase and S3 encryption.
- **Field level:** AES-256-GCM envelope encryption for phone numbers, PNR, coach/seat, document numbers, vehicle registration, recipient name and phone, beneficiary details, PAN, handover codes, recipient tokens and KYC face-reference images.
- **Keys:** one AWS KMS key-encryption key per environment; data keys wrapped by it and cached in memory ≤ 1 h; ciphertext carries a key version. Blind-index HMAC keys and the OTP pepper are separate secrets in Secrets Manager. Only the `api` and `worker` task roles can call KMS decrypt. Database administrators and Supabase dashboard users never hold KMS access.
- **Rotation:** new data-key version for new writes and a background re-encryption job; the KEK rotates yearly; JWT signing keys rotate with `kid`.
- **Break-glass:** two-person procedure, logged.
- Admin APIs return masked values; a reveal needs a reason and is audited.

### 10.3 Logging and analytics privacy

- pino redaction covers headers, cookies, phone numbers, PNR, tokens, codes, document fields and recipient paths; a test asserts it.
- Sentry: PII scrubbing on, request bodies never sent.
- Analytics use HMAC-pseudonymised IDs and no free text.

### 10.4 Rate limiting and abuse

- AWS WAF rate rules at CloudFront are the primary flood control.
- Application limits use a Postgres token bucket (one upsert per check) for OTP, code entry, recipient token resolution and writes.
- OTP budgets per §8.1.
- **Documented trigger for Redis:** rate-limit writes visible in database metrics (> 5 % of write load).

### 10.5 Audit log

- `plt_audit_log` is append-only (trigger and grants) and written in the staff command's transaction.
- Supabase dashboard and SQL access: named people with 2FA, logged, reviewed monthly.

### 10.6 Supabase hardening

- Data API disabled; no anon or authenticated keys used.
- Runtime roles `api_rw` and `worker_rw` with least privilege. The `owner` role is used only by CD (migrations, pg-boss schema).
- Private buckets; PITR on; restore drill before the pilot (§14.7).

### 10.7 Threat model

A full STRIDE document per trust boundary (browser, recipient link, admin host, webhooks, worker, Supabase dashboard, AWS console, provider consoles) is a Stage P gate item. Starting table:

| Threat (STRIDE) | Mitigation |
|---|---|
| Account takeover via recycled number (S) | 90-day rule, selfie re-match, no-KYC reset, payout cooling periods (§8.1) |
| Payout redirection (T/E) | SMS OTP + selfie for payout-account change, cooling period, name match (KYC-004) |
| Fake traveler or trip (S) | KYC, ticket name match, car documents, custody cap (PD-10/25) |
| False delivery, code phishing (S/R) | Encrypted, attempt-limited codes; never in messages; recipient OTP; plausibility holds incl. cash/COD; reopen custody (§8.9) |
| Forwarded recipient link (I) | Recipient OTP, no-store, no-referrer (§9.3) |
| Payment manipulation (T) | Provider truth, amount/order match, reconciliation (§8.6) |
| Double refund or payout (T) | References, UNKNOWN rules, per-leg states, unique indexes (§8.6, §8.7) |
| Collusive claims (E) | Custody cap incl. AAP, pair-claim review, holds, write-off reporting (§8.11) |
| Multiple identities (S) | Provider-agnostic duplicate signals (§8.12) |
| Contraband (T/R) | Declaration, photos, right to inspect, KYC (§8.10) |
| Insider misuse (I/E) | RBAC, reasons, two-person approvals, KMS separation, dashboard logging |
| OTP pumping (D) | Budgets, circuit breaker, WAF |
| Admin XSS/CSRF (T/E) | Separate host, CSP, header tokens (§9.4) |
| Offer/alert spam (D) | Offer and alert caps (PD-23), rate limits |

---

## 11. Data architecture

### 11.1 Schema and naming (PD-39, AD-17)

- **One Postgres schema `app`** for all module tables; table names are `<domain prefix>_<name>` (prefixes in §6.1). pg-boss uses its own `pgboss` schema; Prisma does not manage it.
- **IDs:** UUIDv7. Humans see short booking codes such as `GP-7K3Q9`.
- **Money:** integer paise (`integer` for single amounts, `bigint` for balances and sums). **Time:** `timestamptz` in UTC, shown in IST. **Geography:** `geography(Point, 4326)` with GiST indexes.
- **Foreign keys:** allowed from a table to a table in the same module or a lower module. Never from lower to higher.

### 11.2 Entity placement

Entities are as in §6.1. Tables added in v1.0: `bkg_pending_report`, `mtc_alert_log`, `rep_rating`, `rep_reliability_mark`, `pay_payout_leg`, `pay_person_fy_gross`, `ldg_dues_item`, `rte_segment_distance`, `rte_city_pair_distance` (moved from pricing), `cur_handover_stage`, `cur_handover_claim`, `plt_switch`, `plt_switch_change`. Per-domain `<prefix>_state_event` tables.

### 11.3 References without foreign keys (AUD2-022)

These reference a higher module, so they have no FK. Integrity is guaranteed by the named creator and checked nightly by `platform.orphan-check` (an orphan is a P2 alert).

| Column | Points to | Guaranteed by |
|---|---|---|
| `cur_delivery.booking_id` (unique) | `bkg_booking` | marketplace creates the booking and the delivery in one transaction |
| `pay_payment_attempt.booking_id` | `bkg_booking` | marketplace starts payment for an existing booking |
| `pay_payable_item.booking_id`, `pay_hold.target_id`, `pay_refund.booking_id` | `bkg_booking` or person | created by marketplace or trust use cases |
| `pay_person_fy_gross.person_id`, `ldg_*` party IDs | `idn_user` | FK allowed (access is lower) — listed for completeness |
| `prc_quote.trip_id`, stop IDs | `rte_*` | FK allowed (network is lower than shipments) |
| `dsp_*.booking_id` | `bkg_booking` | FK allowed (trust is higher than marketplace) |

### 11.4 Database-enforced invariants

| Invariant | Enforcement |
|---|---|
| One live booking per shipment (BOOK-007) | Partial unique index on `bkg_booking(shipment_id)` for ACCEPTED_AWAITING_PAYMENT, CONFIRMED, IN_FULFILMENT |
| One live request or offer per shipment, trip and stop pair | Partial unique index on `(shipment_id, trip_id, pickup_stop_id, delivery_stop_id)` for REQUESTED, OFFERED |
| Max live requests and offers per shipment | Counted under the shipment lock |
| Capacity within limits (PD-18) | `CHECK (slots_used BETWEEN 0 AND slots_total)`; `CHECK (weight_used_g BETWEEN 0 AND weight_cap_g)` |
| One delivery per booking (BR-05) | `UNIQUE (cur_delivery.booking_id)` |
| One code pair per stage | `UNIQUE (delivery_id, stage, side)` |
| One active OTP challenge per phone | Partial unique index |
| No overlapping trips per traveler | Exclusion constraint (`btree_gist`) on `(traveler_id, tstzrange(sched_first_departure, sched_last_arrival))` for PENDING_VERIFICATION, PUBLISHED, WITHDRAWN, IN_PROGRESS |
| One PENDING payment attempt per booking | Partial unique index |
| One automatic refund per attempt | Partial unique index `WHERE kind='AUTOMATIC'` |
| One cash confirmation per delivery and stage | `UNIQUE (delivery_id, stage)` |
| One non-failed payout leg per payable item | Partial unique index on the item–leg link where the leg is not FAILED |
| One open dues payment link per person | Partial unique index `WHERE status='OPEN'` |
| One alert per (shipment, trip, direction) | `UNIQUE` on `mtc_alert_log` |
| Ledger and audit immutability; balanced journals | Triggers, grants, deferred constraint trigger |
| Party balance equals postings | Same-transaction update + nightly proof |
| Unique provider events | `UNIQUE (provider, event_id)` |
| One verified identity per deterministic dedup key | Partial unique index where VERIFIED |
| Declared value cap | `CHECK (≤ 500000 paise)` + application check against config |

### 11.5 Migrations and Prisma (PD-38; AUD-035)

- Prisma Migrate with committed SQL migrations; expand → migrate → contract; every migration backward-compatible with the previous release.
- **Raw-SQL registry** `prisma/raw-objects.yaml` lists every object Prisma does not model (partial indexes, exclusion constraints, `CHECK`s, triggers, grants, PostGIS columns, GiST indexes). CI migrates a fresh database and asserts each object exists.
- **Drift check:** CI diffs a shadow database against the schema and filters out objects listed in the registry; anything else is a failure [VERIFY mechanism in spike].
- **Locks and conditional updates:** typed raw-SQL functions in each domain's `infrastructure/`, called with the transaction client from the kernel. Each has an integration test.
- **Seeds:** pilot cities, stations, bus stands, meeting points, city-pair distances, distance bands, categories, templates. Master data changes in the pilot go through seed migrations (PD-04).

### 11.6 Key fields for money and custody tables

| Table | Key fields beyond id / timestamps / version |
|---|---|
| `bkg_booking` | shipment_id, trip_id, initiator, pickup_stop_id, delivery_stop_id, quote_id, amounts (P, C, G, E), config_snapshot (jsonb), payment_method, short_halt_ack, status, cancel_reason, request_expires_at, payment_due_at, payment_due_extended, dispute_window_ends_at, open_dispute_count, ops_attention, delivery_id (FK), return_plan, return_plan_status, return_point_id, return_window_starts_at/ends_at, return_trip_id, return_pickup_stop_id, return_delivery_stop_id, return_quote_id, return_plan_response_due_at (PD-53, §8.8), sweep_claimed_by/until |
| `bkg_pending_report` | booking_id, stage, type, reporter, reported_at, apply_at, status |
| `bkg_cancellation_review` | booking_id, raised_by, reason, evidence_ids, status, decision, auto_closed, sla_ends_at, decided_by, decided_at |
| `pay_payment_attempt` | booking_id, provider_order_ref, provider_payment_id, amount, status, captured_at (provider time), expires_at |
| `pay_refund` | payment_attempt_id, booking_id, kind (AUTOMATIC / CANCELLATION / OUTCOME / MANUAL / DUES_OVERPAYMENT), amount, reason, ref, attempt_no, status, submitted_at, provider_refund_id |
| `pay_payable_item` | person_id, source (EARNING / COMP_SHARE / DUES_FUNDED / SENDER_COMPENSATION / CASH_REFUND), funding (ESCROW / MERCHANT), booking_id, amount, eligible_at, status, payout_leg_id, netted_dues, withheld, net |
| `pay_payout` | person_id, run_date, gross, dues_netted, withheld, net, status |
| `pay_payout_leg` | payout_id, funding, amount, ref, status, failure_class, provider_ref, submitted_at |
| `pay_hold` | type, target_type, target_id, reason, placed_by, released_at, released_by |
| `pay_beneficiary` | person_id, kind (UPI / BANK), details_enc, masked, provider_ref, payee_ref, verified_at |
| `pay_dues_payment_link` | person_id, amount, ref, status, provider_link_id |
| `ldg_journal_entry` / `ldg_posting` | cause_type, cause_id, actor, provider_ref; posting: account_id, amount_paise (signed) |
| `ldg_dues_item` | person_id, role (SENDER / TRAVELER), source, amount, paid_amount, created_at, written_off_at |
| `ldg_contingent_credit` | traveler_id, dues_item_id, amount, funded_amount, status |
| `cur_delivery` | booking_id, status, exception_cause, pickup_stop_id, delivery_stop_id, expected_arrival_at, seat_reveal_at, collection_deadline_at, recipient_token_hash, recipient_token_enc |
| `cur_handover_stage` | delivery_id, stage, window_starts_at, sync_due_at, verified_at, claimed_at, verified_by_side |
| `cur_handover_code` | delivery_id, stage, side, code_enc, code_hmac, attempts, locked_at, regenerated_count, ops_issued |
| `cur_custody_event` | delivery_id, type, actor, verified_at (server), claimed_at (device, nullable), flags |

### 11.7 Retention and deletion

- `backoffice.retention` calls each module's retention contract (`anonymiseSubject`, `purgeExpired`, `listHeldRecords`), skipping anything under legal hold.
- Account deletion anonymises personal fields (ciphertext nulled, blind indexes removed); financial, ledger, tax and held records stay.
- Recipient personal data has its own retention period (PRIV-003) [EXTERNAL counsel].
- Live location is never persisted. IndexedDB handover entries are deleted on acknowledgement or after 24 h.

---

## 12. Configuration

- **Typed registry** of every `CFG-*` key in `packages/contracts`, covering **every key in PRD Appendix A** (CI fails if a PRD key is missing from the registry): Zod schema, unit, owner, PRD status. Stored in `plt_config_value` with history in `plt_config_change`.
- **Change process for the pilot (PD-04):** values change through a reviewed pull request that updates the versioned config seed; the product owner is the second approver (ADMIN-007 two-approver rule). No config UI in the pilot.
- **Emergency switches are not config.** They live in `plt_switch` and change from the admin console (§7.7).
- Processes cache config ≤ 30 s, refreshed by `platform.config.changed`.
- **Snapshots:** money-affecting values are copied onto the quote, the booking and the journals; a later config change never alters an existing booking.
- **Stage P startup check:** the API and worker refuse to start if any required key is unset: `PRICE_TABLE`, `CFG-DISTANCE-BANDS`, `CFG-MIN-COMMISSION`, `CFG-SIZE-DIMENSIONS`, `CFG-MODE-WEIGHT-CAP`, `CFG-TRAVELER-CUSTODY-VALUE-CAP`, `CFG-SENDER-CANCEL-FEE`, `CFG-SENDER-LATE-REFUND-PCT`, `CFG-TRAVELER-COMP-SHARE`, `CFG-MISSED-HANDOVER-FEE`, `CFG-MISSED-FEE-TRAVELER-SHARE`, `CFG-ABANDON-DAYS`, `CFG-MIN-TRAVELER-EARNING`.
- Keys introduced or confirmed by v1.0/v1.1 (all in PRD Appendix A): `CFG-RETURN-PLAN-RESPONSE-HOURS` (v1.1), `CFG-MATCH-ALERT-MAX-PER-DAY`, `CFG-MAX-OPEN-OFFERS-PER-PARCEL`, `CFG-OFFER-TTL`, `CFG-SHORT-HALT-WARN-MINUTES`, `CFG-SENDER-DUES-WRITEOFF-DAYS`, `CFG-WRITEOFF-AFTER-DAYS`, `CFG-PAY-EXPIRY-MAX-DEFER`, `CFG-CODE-REGEN-MAX`, `CFG-OPS-CODE-TTL-MINUTES`, `CFG-UNKNOWN-MONEY-ALERT-MINUTES`, `CFG-SETTLEMENT-TOLERANCE-DAYS`, `CFG-DELIVERY-EARLY-TOLERANCE`, `CFG-PAIR-CLAIM-WINDOW-DAYS`, `CFG-TDS-ENABLED`. **Removed:** `CFG-MIN-HALT-MINUTES` (PD-24), `CFG-DISTANCE-FACTOR` (PD-37).

---

## 13. Web application

### 13.1 Platform

- Mobile-first Next.js. Server rendering for non-sensitive pages; handover screens are client components with large touch targets, readable in bright light (PRD §5.1).
- Installable as a PWA (manifest, icons). The service worker caches static assets only, never API responses or sensitive pages.
- Generated client + TanStack Query. One `Idempotency-Key` per user intent, kept across retries.
- Shared Zod schemas; the server is authoritative.
- The traveler role is labelled **"Travel Partner"** everywhere in the UI (PD-41).

### 13.2 Handover screens

- Toggle between "Show my code" and "Enter their code" (PD-11).
- Offline queue in IndexedDB with a clear "Saved — waiting to verify" state, plus the "Handed over — waiting for network" button (PD-27).
- In-page camera, compression and checksum pipeline; upload retry for `CFG-UPLOAD-RETRY-MINUTES`.
- Short-halt stops show the halt time prominently and a coach-door handover hint.
- Car trips: no taps required while moving (D-19).

### 13.3 Cross-cutting

- English and Hindi through `next-intl` from day one. WCAG 2.1 AA, checked with axe in Playwright.
- PRD §5.7 states (loading, empty, error, offline, session expiry, pending sync) are shared components.

### 13.4 Admin console for the pilot (PD-04)

| Included | Done another way in the pilot |
|---|---|
| KYC and ticket review queues; route-distance fallback review | Config values → reviewed PR + seed (§12) |
| Dispute, cancellation-review, custody-resolution and fraud-flag queues | Audit viewer → read-only SQL views for the senior admin |
| Delivery monitor: today, overdue, pending sync, handover claims, exceptions | Reports → CSV exports of SQL views |
| User search with masked reveal; restrict / suspend / reinstate | Master-data editing → seed migrations |
| Finance: holds, payout legs and failures, UNKNOWN money items, reconciliation, write-offs, reserve top-up | Rich dashboards |
| Support cases and controlled interventions (resend or rotate link, extend payment window, ops-issued code, regenerate codes) | — |
| **Emergency switches** (§7.7) | — |
| Pending approvals (two-person actions) | — |
| Trips and parcels monitor (ADMIN-005); ops trip cancel (PD-48) | — |
| Risk actions: dismiss, restrict, suspend, require re-KYC, hold payouts (FRAUD-002) | — |
| Finance: refund outside the rules (✋ above `CFG-REFUND-2P-LIMIT`), ledger adjustment ✋ | — |
| Delivery commands: early-delivery review decision, extend final-destination window (PD-05), start return with a return plan (PD-53), set missed-handover fault to the traveler (PD-52), correct return fault | — |
| Staff accounts and role grants ✋ | — |

---

## 14. Deployment and operations

### 14.1 Foundation spike (about 3 days, before any module code)

It must prove or replace every [VERIFY]. **Exit criteria:**

1. **Supabase connectivity from ECS in ap-south-1:** session-mode pooler (IPv4) or direct connection; Prisma behaviour through it; connection budget `api × (pool + 1 LISTEN connection for AD-30) + workers × (Prisma + pg-boss pools) + migrations ≤ limit` for the chosen compute size.
2. **pg-boss:** runs from the worker on a session connection; schema installed by the owner role in CD; worker starts with migration disabled; singleton keys; the lease claim of §7.6 under two workers.
3. **Prisma (PD-38 decision rule).** All of these must pass:
   - (a) interactive transactions propagated through AsyncLocalStorage to typed raw-SQL lock functions
   - (b) `SELECT … FOR UPDATE` and conditional updates with typed results
   - (c) savepoint use for §7.4
   - (d) a 100-way concurrent-accept test with no lost update and p95 within NFR-PERF-01
   - (e) the drift check with the raw-SQL registry

   **Any failure** → runtime queries move to Kysely behind the same kernel `db` interface; Prisma remains for migrations only. The outcome is recorded in §20.
4. **Storage:** signed upload URLs; replica copy to S3 with Object Lock; confirm Storage objects are not in database backups.
5. **KMS:** wrap/unwrap latency from ECS; data-key cache behaviour.
6. **Routing and train data:** one candidate vendor each returns segment distances and a schedule with cumulative km for a pilot route.

### 14.2 Environments and topology

| Env | Purpose | Database | Providers |
|---|---|---|---|
| local | Development | Docker Postgres + PostGIS | Fakes |
| ci | Tests | Testcontainers | Fakes |
| staging | Stage A (~2 weeks, PD-04) and pre-release | Supabase staging | Sandboxes |
| production | Pilot | Supabase production, Mumbai | Live |

Pilot topology (AWS ap-south-1): CloudFront + WAF → ALB → ECS Fargate services: `web` ×2, `api` ×2, `worker` ×2 (small tasks). KMS, Secrets Manager, S3 replica, CloudWatch, SNS on-call. Supabase with PITR.

Scaling path (ARCH-08), each step only when its trigger is measured: bigger tasks → more `api` tasks → split worker queues across services → Redis for rate limits (§10.4 trigger) → extract a module (only with evidence of independent scaling or release needs).

### 14.3 CI/CD (GitHub Actions)

1. Lint, including the module dependency rules and the event-subscription registry test
2. Typecheck
3. Unit tests
4. Integration, concurrency, failure-path and ledger property suites
5. Migration check and raw-SQL registry test
6. Build images
7. Deploy to staging (CDK), migrations and pg-boss schema with the owner role
8. End-to-end smoke tests
9. Manual approval
10. Production deploy (rolling; previous task definition kept for rollback)

Dependency and secret scanning on every PR. Releases are tagged; Sentry release tagging.

### 14.4 Stage A guards (G-8)

- `APP_STAGE=alpha` binds only sandbox or fake adapters; startup fails if live credentials are present.
- Recipient messages go only to allow-listed staff numbers.
- A "SIMULATION" banner on every screen.
- An E2E test proves no real payment, payout or message can be sent.

### 14.5 Observability

- **Logs:** structured, request ID, pseudonymous actor.
- **Metrics:** latency and errors per route; outbox lag; queue age and depth; dead letters; sweeper backlog; provider errors per adapter; webhook failures; OTP budget use; notification failure rate; overdue, pending-sync and unverified-at-sync-deadline handovers; reconciliation items; payout leg failures by class; money items in UNKNOWN by age; ledger balance-proof result; switch states; database connections and CPU.
- **Alerts (minimum), via SNS to on-call:** outbox lag > 2 min; any queue age > 5 min; payment webhook failures; both OTP channels failing (also opens the PD-29 messaging incident); OTP budget tripped; balance-proof mismatch; reconciliation or payout run failed; money UNKNOWN older than `CFG-UNKNOWN-MONEY-ALERT-MINUTES`; orphan check failed; database saturation.
- On-call hours match support hours (OQ-14) [EXTERNAL]; outside them, P1 alerts page the engineer on call.

### 14.6 Cost model

| Fixed monthly | Per booking |
|---|---|
| Supabase plan + compute + PITR | Payment gateway fee (online share) |
| ECS Fargate (2 web, 2 api, 2 worker), ALB, CloudFront, WAF | WhatsApp templates (about 8–12 per booking, plus match alerts) and SMS fallbacks |
| S3 replica, KMS, Secrets Manager, CloudWatch | Masked-call minutes |
| Sentry; domain; SES | KYC check per new user (amortised); routing calls per new segment (cached) |
| — | Payout and transfer fees (up to two legs per person per run) |

Prices come from vendor quotes (OQ-19) [EXTERNAL]. The per-booking total feeds `CFG-MIN-COMMISSION` (OQ-12) and the contribution-margin KPI.

### 14.7 Backup and recovery

- Database: PITR, RPO ≤ 1 h, RTO ≤ 8 h.
- **Restore runbook:**
  1. Pause payouts (`SWITCH-PAYOUTS`) and new bookings.
  2. Restore to the chosen point.
  3. Replay provider events and statuses since then (§8.6).
  4. Run reconciliation.
  5. Resume only when no item is unexplained (two-person resume).
- Evidence: S3 replica (versioned, Object Lock) + integrity sweep.
- Deploy failure: roll back to the previous task definition; migrations are backward-compatible.
- **Drills before the pilot:** restore drill; worker-outage drill (payments due during the outage); dual-messaging-outage drill (PD-29).

---

## 15. Testing strategy

| Layer | What |
|---|---|
| Domain unit | Every transition and guard in §7.1; pricing, bands and rounding; every posting rule E1–E29; dues thresholds; custody cap; allocation rule; withholding hook |
| Integration | Typed raw-SQL functions; raw-SQL registry; outbox and relay; idempotency incl. savepoint 4xx and concurrent duplicates; webhook ingestion; lease claim |
| Concurrency | Concurrent accepts (same parcel via request and via offer; same trip capacity; same traveler over the cap incl. AAP); accept vs trip cancel; accept vs withdraw; accept vs restriction; pickup vs sender cancel inside the sync window; payment capture vs expiry; both sides submitting codes at once (second returns success); double OTP verify; dues payment vs payout run; dispute vs completion sweep; two workers claiming the same deadlines |
| Failure path | Provider timeout → UNKNOWN → fetch (found / not found) for refunds, transfers, payouts; leg-level partial failure; FAILED-then-SUCCEEDED payment; duplicate and out-of-order webhooks; webhook with database down (503); worker outage with payments due; provider unreachable at deadline (PD-31); deadlock retry; PITR restore + replay; offline queued verification after a pending report; dual messaging outage with an ops-issued code |
| Ledger properties | Random event sequences → balanced journals; party balance = Σ postings; payout never negative; contingent funded ≤ dues paid; terminal bookings leave zero held and escrow balances; write-off and revival |
| Contract | Each adapter against recorded sandbox responses |
| End-to-end | PRD §5 journeys in alpha mode: request and offer paths, recipient OTP, two-way codes, offline queue, short-halt acknowledgement, every outcome in table C.8.1 |
| Security | Authorisation matrix from the permission map; log redaction; recipient scope; admin host isolation; CSRF; codes never present in outbound messages |
| Load | NFR-PERF-01/02 at pilot sizing, including matching with per-result pricing |

The injectable clock is passed into SQL, so database time and application time cannot drift in tests. **Every PRD Section 4 acceptance criterion maps to at least one test**; the mapping lives in each module specification (§19).

---

## 16. Build sequence (1–2 engineers; PD-04, PD-36)

No dates; the timeline is not set.

1. **Foundation spike** (§14.1). Then the kernel: db, lockSet, typed SQL, outbox and relay, lease sweeper, idempotency, config, switches, crypto/KMS, audit, approvals, errors, stage guard, CDK, CI.
2. **access:** OTP, sessions, staff login with TOTP, profile, KYC stub, recovery.
3. **network + shipments:** master data and seeds, trips with route distance, ticket review, shipments, pricing and estimates.
4. **marketplace (part 1):** matching, requests, offers, alerts, accept, expiry, with the concurrency suite.
5. **money:** payments (sandbox), ledger posting rules, refunds, webhooks, dues and links, reconciliation skeleton. Built for Stage A on the current funds-flow model while counsel reviews it (PD-36).
6. **custody:** deliveries, two-way codes, offline queue, pending sync, evidence and replica, recipient page with OTP.
7. **marketplace (part 2):** cancellations, missed handovers, returns, outcomes, completion; **comms** (notifications, masked calling, timeline, analytics).
8. **money (payouts) + trust:** payable items, legs, netting, holds; disputes, compensation, appeals, custody resolution, fraud rules.
9. **backoffice:** essential admin console (§13.4) incl. switches and approvals.
10. **Stage A** (~2 weeks) → fixes → real adapters → STRIDE, pen test, drills → PRD §12.5 pilot readiness gate.

---

## 17. Architecture decision log (AD-01..AD-28 accepted with v1.0; AD-29..AD-30 added in v1.1)

Confirmed decisions applied, not changed: ARCH-01..12, D-xx, DEC-051, DEC-052, DEC-057, PD-01..PD-56, BR-01..BR-45.

| ID | Decision |
|---|---|
| AD-01 | TypeScript strict everywhere; Node.js LTS |
| AD-02 | Supabase Storage private buckets + S3 evidence replica with versioning and Object Lock; signed URLs only |
| AD-03 | pg-boss only in the worker; deadlines on aggregates; lease-based sweepers; no Redis |
| AD-04 | Next.js, one build on app and admin hosts; PWA without API caching |
| AD-05 | Zod contracts as the single source for schemas, states, errors, events, permissions, CFG and SWITCH keys; generated client |
| AD-06 | Own OTP and sessions; Supabase Auth and Data API not used |
| AD-07 | pino → CloudWatch; EMF metrics and CloudWatch alarms; Sentry |
| AD-08 | Vitest, Testcontainers, fast-check, Playwright + axe; GitHub Actions with OIDC |
| AD-09 | AWS ap-south-1: ECS Fargate, ALB, CloudFront, WAF; CDK in TypeScript |
| AD-10 | Privacy is a named domain in backoffice; support cases in Operations |
| AD-11 | Nine modules over the ARCH-10 domains; layer list for calls and events (§6.3); enforced in CI |
| AD-12 | Canonical lock order and complete per-flow lock table (§7.2); retry wrapper |
| AD-13 | Outbox integration events only; no in-transaction handlers; event catalogue in contracts |
| AD-14 | *Superseded by PD-37* (route-distance pricing) |
| AD-15 | Funds flow, chart of accounts and posting rules E1–E29 (§8.5) [EXTERNAL CA and counsel review] |
| AD-16 | AWS KMS envelope encryption; separate HMAC keys; Secrets Manager |
| AD-17 | One schema `app` with domain prefixes; FK direction rule; UUIDv7; raw-SQL registry |
| AD-18 | Booking states incl. OFFERED, CANCELLED_AT_PICKUP, CLOSED_*; `cancel_reason`; `initiator` |
| AD-19 | Provider is the source of truth; amount/order match; UNKNOWN rules; references on every money call |
| AD-20 | Payable items, payout statements and per-funding legs; netting per person (PD-32, PD-34) |
| AD-21 | Two-way encrypted handover codes, server-verified offline queue in IndexedDB, pending sync, handover claims, plausibility holds |
| AD-22 | Admin on its own host; tokens in memory; Strict, path-scoped cookies for users and staff |
| AD-23 | Analytics events in Postgres, pseudonymous |
| AD-24 | Lease-based sweeper claims (§7.6) |
| AD-25 | Emergency switches in the kernel with one-to-pause, two-to-resume (§7.7) |
| AD-26 | Idempotency with savepoint and stored business errors (§7.4) |
| AD-27 | Recipient token hashed + encrypted; link read contract; rotation command (§9.3) |
| AD-28 | Prisma for schema and migrations, typed raw SQL for locks; Kysely fallback by spike rule (PD-38) |
| AD-29 | Endpoint inventory §9.5 completed from the App Flow review (v1.1); new error codes `APPEAL_NOT_ALLOWED`, `CALLING_UNAVAILABLE`, `LOCATION_NOT_ACTIVE`, `CHOICE_ALREADY_MADE`, `ADDRESS_MEETING_CLOSED`, `TRIP_OVERLAP`, `RETURN_PLAN_EXPIRED`; `cancel_reason` `PARCEL_CANCELLED` |
| AD-30 | Live-location relay by Postgres LISTEN/NOTIFY with a 2-minute in-memory cache per API instance; never persisted (§8.9) |

There are no separate ADR files for v1.0. This table is the record. Later changes follow §19 and are added here.

---

## 18. External items (structure final; values or approvals pending)

None of these change module boundaries, states or tables. Each changes a value, a vendor adapter or a gate.

| # | Item | Affects | Owner / when |
|---|---|---|---|
| X-1 | Payment vendor meeting the §8.5.2 hard criteria | money adapter | Product owner, OQ-19, before step 5 goes live in staging |
| X-2 | WhatsApp BSP, SMS + DLT, masked calling, KYC (incl. re-match by reference), train data (schedule km + running status), routing, OCR vendors | adapters | OQ-19, before Stage A for sandboxes; before Stage P for live |
| X-3 | Counsel: funds-flow model (PD-36), car carriage (PD-22), railway/bus luggage rules, Aadhaar handling and hashing, face-reference retention, recipient data retention, abandoned-parcel process, call recording | gates, retention values | OQ-20, before Stage P |
| X-4 | CA: GST on fees, revenue timing, TDS/194-O applicability, PAN requirement, review of E1–E29 | tax lines, `CFG-TDS-ENABLED`, rates | OQ-20, before Stage P |
| X-5 | Numbers: price table, bands, sizes, weight caps, minimum commission, fees and shares, reserve, custody cap tiers, all PROPOSED config values | config seed | Product owner, OQ-12/16/17, before Stage P (startup check enforces) |
| X-6 | Pilot city pairs, stations, meeting points, city-pair distances | seeds | OQ-13, before Stage A |
| X-7 | Support and on-call hours | runbooks, alert routing | OQ-14 |
| X-8 | Spike results for each [VERIFY] | §14.1 rule outcomes | Step 1 |
| X-9 | Full STRIDE document; pen test; drills | gate | Before Stage P |

---

## 19. Change control (keeping the documents conflict-free during the build)

1. **Module specification before each module** (drafted in `docs/drafts/modules/<module>.md`, used for building only once approved and copied to `docs/approved/modules/<module>.md`): tables with columns, endpoints with rate limits and errors, events, and the acceptance-criteria-to-test map. It may only add detail. If it needs to change anything in this document or the PRD, stop and use step 2.
2. **Changing a product rule** → a new PD in PRD Appendix C, the body updated in the same commit, and a change-log row in both documents.
3. **Changing an architecture decision** → a row in §17 (new AD or "superseded by") and §20, in the same commit as the code that needs it.
4. **Names** (states, errors, events, permissions, config and switch keys) are added only in `packages/contracts` and in these documents in the same pull request. CI fails if code uses a name that is not in contracts.
5. **Pull request checklist:** PRD requirement IDs touched; tests mapped; no new cross-module import outside §6.3; lock order respected; no personal data in logs or events.
6. **Version upgrades** of runtime dependencies: one per PR, with the full test suite green.

---

## 20. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 22 Nov 2026 | First architecture draft |
| 0.2 | 22 Nov 2026 | Round-1 audit fixes; PD-01..PD-20 applied |
| **1.0** | **26 Nov 2026** | **Final for build.** Round-2 audit findings AUD2-001..023 closed; PD-21..PD-49 applied; nine-module structure; offers and alerts; route-distance pricing; per-leg payouts; complete posting rules; pending-sync handovers; emergency switches; AWS hosting fixed. Independent PRD–architecture conflict review: 16 items resolved (PD-45..PD-49) |
| 1.1 draft | 26–27 Nov 2026 | §9.5 endpoint inventory completed (App Flow review and recheck); price sort (PD-50); missed-choice rule (PD-51); decline-pickup reasons; recipient report → dispute rule; recipient live location; live-location relay (AD-30); lock rows for new flows; Travel Partner location bus/car only; address-meeting decline and closing rule; LISTEN connection in the spike budget; PD-52 traveler-missed; PD-53 return plan on the same booking; PD-54 decline-pickup immediate; PD-55 dispute actors; PD-56 beneficiary hold; `/approach` separated from pending sync; `TRIP_OVERLAP`; return-plan specification and sweep; postings E23R and E25R; return-leg E25 posted once; return-plan accept guard; delivery cause-correction transition; admin console additions in §13.4; AD-29 |
| **1.1** | 27 Nov 2026 | **Approved by the product owner** (together with PRD v2.3 and App Flow v1.0) |

---

**End of GoParcel Architecture and Technical Design v1.1 (Approved, 27 November 2026).**

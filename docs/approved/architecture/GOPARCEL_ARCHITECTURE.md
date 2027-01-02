# GoParcel — Architecture and Technical Design

| Item | Value |
|---|---|
| Document | GoParcel Architecture and Technical Design |
| Version | **1.47 — APPROVED** by the product owner with the P6-09a pull request (custody specification §13, §14, OP-33): §9.5 the delivery monitor routes `GET /admin/deliveries[/{id}]` (`DELIVERY_VIEW`: S, O, F, SA; detail audited) and the party view `GET /deliveries/{id}` with `clientConfig`; v1.46 archived unchanged at `docs/archive/architecture/GOPARCEL_ARCHITECTURE_v1.46.md`. v1.46 was approved by the product owner with the P6-07 pull request (custody specification §10, §11, OP-8, OP-9, OP-29): §8.11 the delivery deadline of a lost-parcel claim; §9.1 `LOST_CLAIM_TOO_EARLY` row; §9.3 recipient-link resolution through the kernel `RecipientResolver` port, the session cookie and its blind-index kind; §9.5 the recipient claim route and the staff support-case reads. v1.45 archived unchanged at `docs/archive/architecture/GOPARCEL_ARCHITECTURE_v1.45.md`; v1.45 was approved with the P6-06 pull request |
| Status | Approved. In force from `docs/approved/architecture/` (see `docs/README.md`). |
| Date | 1 January 2027 |
| Product owner | Shubham |
| Inputs | `docs/approved/product/GOPARCEL_MASTER_PRD.md` v2.4 (decisions PD-01..PD-58 in Appendix C); round-1 audit (AUD-001..049) and round-2 audit (AUD2-001..025) in `docs/archive/reviews/architecture-audits/`; App Flow reviews recorded in `docs/approved/ux/GOPARCEL_APP_FLOW.md` §14; cross-document audit of 30 Nov 2026 (audit-1 F1–F11, audit-2 M1–M4 and L1–L6, audit-3 F3, audit-5 item 10), the round-2 re-audit (r2-audit-1 to r2-audit-5) and its fix specification in `docs/archive/reviews/cross-document/` |
| Previous versions | v0.1, v0.2, v1.0, v1.1, v1.2, v1.3, v1.4, v1.5, v1.6, v1.7, v1.8 archived unchanged in `docs/archive/architecture/` |
| Development status | **No development is authorised by this document.** Development starts only when the product owner says "START DEVELOPMENT". The foundation spike (§14.1) is the first task after "START DEVELOPMENT". |

This document says **how** GoParcel is built. The PRD says **what** is built.

---

## 0. How to read this document

### 0.1 Precedence (no-conflict rule)

1. **PRD Appendix C** (decision register, PD-01..PD-58 and earlier decisions) — `docs/approved/product/GOPARCEL_MASTER_PRD.md` v2.4
2. **PRD body** (Sections 0–14, Appendix A)
3. **This document**
4. **Technical Requirements and Tech Stack** (TRD) — `docs/approved/technical-decisions/GOPARCEL_TECHNICAL_REQUIREMENTS.md` v1.1
5. **App Flow** — `docs/approved/ux/GOPARCEL_APP_FLOW.md` v1.1
6. **UI/UX Design Brief** — `docs/approved/ux/GOPARCEL_DESIGN_BRIEF.md` v1.1
7. Module specifications written during the build (§19)
8. Code

The **Database Schema** (`docs/approved/architecture/GOPARCEL_DATABASE_SCHEMA.md` v1.1) and the **Implementation Plan** (`docs/approved/planning/GOPARCEL_IMPLEMENTATION_PLAN.md` v1.1) add detail to this document only; they never change it. Together with the PRD, this document, the TRD, the App Flow and the Design Brief they make up the seven approved documents (register in `docs/approved/README.md`).

A lower item may add detail but may never contradict a higher one. If two of them disagree, the higher one wins **and the lower one is a defect that must be fixed in the same change**. Nobody resolves a conflict silently in code.

### 0.2 Status labels

| Label | Meaning |
|---|---|
| **[CONFIRMED]** | An approved product decision (D-xx, PD-xx, ARCH-xx, DEC-xxx, BR-xx). Applied here, not changed. |
| **[ACCEPTED]** | An architecture decision (`AD-xx`, §17), accepted with this version under the product owner's delegation of 26 November 2026 (PD-38..PD-44 context). |
| **[VERIFY]** | A claim about a library, vendor or platform that the foundation spike (§14.1) must prove. Every [VERIFY] has a named fallback that keeps the same guarantee. |
| **[EXTERNAL]** | Waits on a vendor, counsel, the CA or a product-owner number. The **structure** is final; only a value or a vendor name is pending. |

There is no "PROPOSED" or "TBD design" left in this version. Anything not yet known is an [EXTERNAL] value behind a final structure.

### 0.3 Changes from v0.2 (made in v1.0; v1.1 changes are listed in §20, v1.2 changes in §0.4)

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

### 0.4 Changes from v1.1 (made in v1.2; cross-document audit of 30 Nov 2026)

| Finding / decision | Change | Section |
|---|---|---|
| audit-1 F1 | COD outbound E25 posted on a return or ABANDONED outcome with sender or recipient fault, whatever the cause, once per booking (`e25:outbound:<bookingId>`) | §8.5.4, §8.8 |
| audit-1 F2 | Payable items may start ELIGIBLE; ELIGIBLE → VOID; E23R on an IN_PAYOUT item waits for the leg result | §7.1, §8.5.4, §8.7 |
| audit-1 F3, PD-58 | Restriction reasons (`idn_restriction`); `money.dues-policy` on `money.dues.changed`: both triggers, both roles, automatic lift | §6.3, §7.5, §8.1, §8.6 |
| audit-1 F4 | Reliability threshold → restriction + `RELIABILITY_REVIEW`; `TRAVELER_CLAIM_TOTAL` fraud rule; `LOST_CLAIM_TOO_EARLY` | §8.3, §8.11, §9.5 |
| audit-1 F5 | Switches at trip and parcel publish; effect of `SWITCH-TRAVELER-ONBOARDING` | §7.7, §9.5 |
| audit-1 F6 | Staff commands added to the console | §13.4 |
| audit-1 F7 | Accept re-checks the sender's KYC | §7.3 |
| audit-1 F8, F9 | Ops trip cancel rows for REQUESTED/OFFERED/AAP; trip WITHDRAWN on re-verification; E20 label | §7.1, §8.5.4 |
| audit-1 F10 | Code regeneration only after a lockout (`REGENERATE_NOT_ALLOWED`) | §8.9, §9.5 |
| audit-1 F11 | Startup check adds `CFG-PRIVACY-REQUEST-SLA-DAYS` and `CFG-TRAVELER-CLAIM-TOTAL` | §12 |
| audit-2 M1 | E15 funded by payout-leg netting waits for the leg; E7 reverses it; "funded ≤ dues paid" holds at all times | §8.5.4, §8.5.5, §8.7 |
| audit-2 M2 | Rule codes for reversal journals | §8.5.4 |
| audit-2 M3 | Release-instruction state machine, UNKNOWN and retry rules, sweeper, lock rank | §7.1, §7.2, §7.6, §8.7 |
| audit-2 M4 | Sweeper leases in `plt_sweep_lease`; sweepers act only through the owning module | §7.6 |
| audit-2 L1–L6 | `FEE_REVERSAL`; complete inventories; lock ranks and flow rows; kernel approvals vs `adm_pending_approval`; naming | §6.1, §6.4, §7.2, §8.2, §8.7, §8.13, §11.2, §11.3, §11.4, §11.6 |
| audit-3 F3 | `DELETE /me/deletion` (cancel deletion), `DELETION_NOT_PENDING`; session limits while PENDING_DELETION | §7.1, §8.1, §9.5 |
| audit-5 item 10 | Precedence and `docs/` tree list all seven documents; `dev` environment | §0.1, §5, §14.2 |
| Schema v1.0 §0 notes; Plan v1.0 §10 | Handover attempts and regeneration on the stage; per-stage seat reveal; payout split on `pay_payout_item`; one open OTP per `(phone_hmac, purpose)`; early placements in the build sequence | §7.2, §7.6, §8.9, §11.4, §11.6, §16 |
| PD-57 | Website-phase live location only while the handover page is open, final window only | §8.9 |
| Round 2: r2-audit-1 M1, r2-audit-3 M2 | "Lift restriction" ⚠ (O, SA; `STAFF`, `RISK`, `RELIABILITY`, never `DUES`) split from "reinstate suspended account" ✋ (SA) | §7.1, §8.1, §13.4 |
| Round 2: r2-audit-1 M3, L3 | E27 netting form; revived credits PENDING_WINDOW until the leg is PAID or SETTLED_INTERNALLY; E7 reverses netting-form E27; written-off traveler dues recovered as E27 with s = 0, never E14 | §7.2, §8.5.4, §8.5.5, §8.6, §8.7, §8.11, AD-34 |
| Round 2: r2-audit-1 L2 | E25R reverses a posted COD outbound E25 when the final fault is the traveler's or no fault, in every row and cell | §7.2, §8.5.4, §8.8 |
| Round 2: r2-audit-2 N-M1, L7 | E23R (and E25R) deferred while a netting leg is open or the funded share is IN_PAYOUT; E15 funded by `COMPENSATION_NETTING` waits for a FINAL decision, appeal reversal VOIDs it | §7.2, §7.5, §8.5.4, §8.7, §8.11, §15, AD-34 |
| Round 2: r2-audit-2 L1, L3, L4, L9 | Release-instruction `FAILED → SUBMITTED` retry, then terminal FAILED to finance; rank-14 release-instruction inserts in two flow rows; SLA sweepers set `sla_alerted_at` (reset on a new `sla_due_at`, open states only); cancel-deletion flow reads `idn_restriction` | §7.1, §7.2, §7.6, §8.7, AD-35 |
| Round 2: r2-audit-5 L3; S12 review-item types | Events `access.recovery.rematch_failed`, `custody.recipient.report_submitted`, `custody.delivery.sync_overdue` / `.early_delivered` / `.packing_gap`; event → review-item type mapping; recipient `LOST_CLAIM_TOO_EARLY` checked by custody | §6.3, §7.5, §8.1, §8.9, §8.10, §8.11, §9.5 |
| Round 3: r3-audit-1 M-1, L-2..L-5 | E23R / E25R deferral case (c) for compensation netting not yet FINAL; re-check of all deferral conditions on every leg result and compensation outcome (`trust.dispute.final` / `.reversed`); `reversal_decided_at` write in the deferred flow row; appeal reversal reverses compensation-netting E27 lines (credits → LAPSED) | §7.2, §7.5, §8.5.4, §8.7, §8.11, AD-34 |
| Round 3: r3-audit-1 M-2 | E5 formula `N = Xt + Xs − Dt − Ds − Awo − W`; E5 and netting-form E27 together debit the payables once | §8.5.4 |
| Round 3: final check of round-3 edits (F1–F5) | Compensation-outcome re-check is trust's downward call `marketplace.recheckDeferredReversals` (no upward subscription); dispute finality (`appeal_window_ends_at`, `trust.sweep-dispute-final`, `money.finaliseCompensationNetting`); deferral wording (a)–(c) everywhere; §15 cases | §6.3, §7.5, §7.6, §8.5.4, §8.11, §15, AD-34 |
| Round 3: r3-audit-3 L1, L6 | §16 steps 6 and 7 record the review-item type placements (Plan §10); `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK`; `VERIFY_DELAY` dropped (schema) | §7.5, §8.2, §16 |
| Round 3: r3-audit-1 L-1, r3-audit-2 L6, L7 | Remaining "reinstate" wording for lifting a restriction changed to "lift restriction" | §9.5 |
| Round 2: r2-audit-4 N-M1 | §16 follows Plan §10: reliability threshold step 4 (P4), release instructions and `pay_person_fy_gross` step 5 (P5), deletion and its cancellation step 9 (P9) | §16 |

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
| PD-10 + PD-25 | Custody-value cap incl. AAP; pair-claim review; per-traveler claim total; write-off | §7.3, §8.11 |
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
| PD-57 | Website phase: Travel Partner location (bus and car) shared only while the handover page is open, final window only; never stored | §8.9, §9.5 |
| PD-58 | Dues across both roles (incl. written-off dues of either role still unpaid) → automatic `DUES` restriction and automatic lift; any unpaid sender dues block publish, request and accept | §8.1, §8.6 |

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
    WA[WhatsApp Cloud API]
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
  API --> WA & KYC & PAY & MC
  WRK --> WA & PAY & TR & RT & OCR & KYC & MC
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
| Jobs | pg-boss on Postgres, used **only by the worker**; no Redis (AD-03); spike-confirmed |
| Web | Next.js (App Router) + React; one codebase on `app.<domain>` and `admin.<domain>` (AD-04); Tailwind CSS with Radix primitives; `next-intl` (English, Hindi); TanStack Query; react-hook-form + Zod |
| Contracts and client | Zod schemas, enums, state names, error codes and the permission map in `packages/contracts`; typed client generated with `openapi-typescript` + `openapi-fetch` in `packages/api-client` (AD-05) |
| Auth | Own OTP and session implementation; Supabase Auth and Data API **not used** (AD-06). JWTs signed EdDSA with `jose`; keys in Secrets Manager with `kid` rotation |
| Hosting | AWS ap-south-1: ECS Fargate services `api`, `worker`, `web`; ALB; CloudFront + AWS WAF; infrastructure as code with AWS CDK (TypeScript) in `infra/` (AD-09). **Interim until P10 (AD-37, §14.2a):** the same Docker images run on Render; this row and the AWS rows below apply from the AWS migration (Plan P10-00a), before Stage A |
| Keys and secrets | AWS KMS (envelope encryption), AWS Secrets Manager (AD-16) |
| Object storage | Supabase Storage private buckets (primary); S3 bucket with versioning and Object Lock (governance mode) as the evidence replica (AD-02) |
| Email | AWS SES (receipts only, PRD NOTIF-001) |
| Logs, metrics, alerts | pino (with redaction) → CloudWatch Logs; metrics as CloudWatch Embedded Metric Format; CloudWatch alarms → SNS → on-call (AD-07) |
| Errors | Sentry (PII scrubbing on, no request bodies) (AD-07) |
| Product analytics | Pseudonymous events in Postgres (`trk_analytics_event`), reported with SQL and CSV (AD-23) |
| Testing and CI | Vitest (unit and integration), Testcontainers PostGIS, concurrency, failure-path and property suites (fast-check), Playwright (E2E + axe); GitHub Actions with OIDC deploy to AWS (AD-08) |

**Why not Supabase Auth or the Data API (AD-06):** the PRD needs WhatsApp OTP for every purpose (PD-59), identical responses for known and unknown numbers, refresh-token reuse detection, recovery with a selfie re-match, and staff TOTP with role grants. Keeping all of that in one module keeps the rules in one place. The Data API stays disabled and the browser never reaches the database.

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
│  └─ fake-providers/            local stand-in for payment, WhatsApp and KYC vendors (development and tests only; never deployed)
├─ packages/
│  ├─ contracts/                  Zod schemas, enums, state names, error codes, event names, permission map, CFG and SWITCH keys
│  ├─ api-client/                 generated client
│  ├─ ui/                         design system, handover widgets, camera pipeline
│  ├─ config-eslint/              lint rules incl. the dependency rules of §6.3
│  └─ config-ts/
├─ infra/                         AWS CDK app (written in the AWS migration, §14.2a)
├─ render.yaml                    interim Render services (AD-37; removed after the migration)
└─ docs/                         lifecycle rules in docs/README.md
   ├─ approved/                   ONLY source for implementation; register in approved/README.md
   │  ├─ product/                 GOPARCEL_MASTER_PRD.md
   │  ├─ architecture/            GOPARCEL_ARCHITECTURE.md (this document), GOPARCEL_DATABASE_SCHEMA.md
   │  ├─ technical-decisions/     GOPARCEL_TECHNICAL_REQUIREMENTS.md
   │  ├─ ux/                      GOPARCEL_APP_FLOW.md, GOPARCEL_DESIGN_BRIEF.md
   │  ├─ planning/                GOPARCEL_IMPLEMENTATION_PLAN.md
   │  └─ modules/                 approved module specifications (§19)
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
| L1 | **access** | Identity (`idn_`), Users — profile part (`usr_`), KYC (`kyc_`) | User account and status (`idn_user`), restriction reasons (`idn_restriction`), OTP challenges (`idn_otp_challenge`), sessions (`idn_session`), staff users and role grants (`idn_staff_user`, `idn_staff_role_grant`), sensitive-field access log (`idn_sensitive_access`), profile (`usr_profile`), consents (`usr_consent`), saved recipients (`usr_saved_recipient`), KYC records and attempts (`kyc_record`, `kyc_attempt`), face reference (`kyc_face_reference`), duplicate-identity signals (`kyc_dedup_signal`), PAN (if collected) | AUTH-001..006, USER-001/002, KYC-001..004, ADMIN-001 |
| L2 | **money** | Payments (`pay_`), Ledger (`ldg_`) | Payment attempts (`pay_payment_attempt`), provider events (`pay_provider_event`), provider call log (`pay_provider_call`), refunds (`pay_refund`), payable items (`pay_payable_item`), payouts, legs and per-payout item splits (`pay_payout`, `pay_payout_leg`, `pay_payout_item`), release instructions (`pay_release_instruction`), holds (`pay_hold`), beneficiaries and payee registrations (`pay_beneficiary`), cash confirmations (`pay_cash_confirmation`), dues payment links (`pay_dues_payment_link`), reconciliation items (`pay_reconciliation_item`), traveler gross by financial year (`pay_person_fy_gross`); ledger accounts, journals, postings, party balances (`ldg_account`, `ldg_journal_entry`, `ldg_posting`, `ldg_party_balance`), dues items and their allocations (`ldg_dues_item`, `ldg_dues_allocation`), contingent credits (`ldg_contingent_credit`) | PAY-001..010, LEDGER-001, KYC-004 (validation), DISP-003 (holds) |
| L3 | **network** | Routes (`rte_`), Travelers (`trv_`) | Cities, stations, bus stands, meeting points (`rte_city`, `rte_place`), city-pair distances (`rte_city_pair_distance`), segment-distance cache (`rte_segment_distance`), trips, trip stops, capacity, weight (`rte_trip`, `rte_trip_stop`, `rte_trip_capacity`, `rte_trip_weight`), ticket proofs (`rte_ticket_proof`), seat and PNR access log (`rte_sensitive_access`); traveler profile with cash opt-in (`trv_traveler_profile`), vehicles and car documents (`trv_vehicle`, `trv_vehicle_document`) | TRIP-001..006, ROUTE-001/002, KYC-005 |
| L4 | **shipments** | Shipments (`shp_`), Pricing (`prc_`) | Shipments (`shp_shipment`), declarations (`shp_declaration`), categories incl. prohibited (`shp_category`), recipient-data access log (`shp_sensitive_access`), price table (`prc_price_table`), distance bands (`prc_distance_band`), quotes (`prc_quote`) | SHIP-001..006, PRICE-001..003 |
| L5 | **custody** | Courier (`cur_`) | Deliveries (`cur_delivery`), handover stages and codes (`cur_handover_stage`, `cur_handover_code`), handover claims (`cur_handover_claim`), custody events (`cur_custody_event`), evidence and its access log (`cur_evidence`, `cur_evidence_access`), recipient access (`cur_recipient_otp`, `cur_recipient_session`), code and link access log (`cur_sensitive_access`) | HAND-001..013 |
| L6 | **marketplace** | Booking (`bkg_`), Matching (`mtc_`), Users — reputation part (`rep_`) | Bookings, requests and offers (`bkg_booking`), address meetings (`bkg_address_meeting`), cancellation reviews (`bkg_cancellation_review`), pending reports (`bkg_pending_report`), exposure and completion views, match-alert log (`mtc_alert_log`), ratings (`rep_rating`), reliability marks (`rep_reliability_mark`). **Orchestrates every flow that changes more than one aggregate.** | BOOK-001..008, MATCH-001..006, RATE-001/002, WF-A..F |
| L7 | **trust** | Disputes (`dsp_`), Fraud (`frd_`) | Disputes (`dsp_dispute`), appeals (`dsp_appeal`), compensation decisions (`dsp_compensation_decision`), custody-resolution cases (`dsp_custody_resolution_case`), risk rules and flags (`frd_risk_rule`, `frd_risk_flag`) | DISP-001, 002, 004, 005, FRAUD-001/002 |
| L8 | **backoffice** | Operations (`ops_`), Admin (`adm_`), Privacy (`prv_`) | Support cases and messages (`ops_support_case`, `ops_support_message`), ops review items (`ops_review_item`), ops queue views, pending approvals (`adm_pending_approval`), master-data commands, reports, privacy requests (`prv_privacy_request`), legal holds (`prv_legal_hold`), incidents (`prv_incident`) | SUP-001/002, ADMIN-002..010, PRIV-001..003, INC-001 |
| C | **comms** (consumer) | Notifications (`ntf_`), Tracking (`trk_`) | Notifications and templates (`ntf_notification`, `ntf_template`), masked-call sessions and call records (`ntf_masked_call_session`, `ntf_call_record`), quick messages (`ntf_quick_message`), timeline events (`trk_timeline_event`), analytics events (`trk_analytics_event`) | NOTIF-001..004, TRACK-001, NFR-OBS-03 |
| L0 | **platform** kernel | (`plt_`) | Outbox (`plt_outbox`), processed events (`plt_processed_event`), idempotency records (`plt_idempotency_record`), rate-limit buckets (`plt_rate_limit_bucket`), config values and history (`plt_config_value`, `plt_config_change`), emergency switches (`plt_switch`, `plt_switch_change`), messaging incidents (`plt_messaging_incident`), sweeper leases (`plt_sweep_lease`), audit log (`plt_audit_log`) | §6.4 |

Every domain with a state machine also has its append-only `<prefix>_state_event` table (§7.1). The Database Schema lists every column.

Placement notes:
- **Ratings and reliability** (Users domain) sit in marketplace because they are written from booking outcomes and read by ranking.
- **Holds** belong to money because a hold exists only to block a payout.
- **Custody exposure** (cap headroom, completed count) is a marketplace view: only marketplace knows bookings.
- **City-pair distances** belong to network (geography master data) and are read by shipments for the draft estimate.
- **Restriction reasons** (`idn_restriction`) belong to access. Money (`DUES`), marketplace (`RELIABILITY`), trust (`RISK`) and backoffice (`STAFF`) open and lift them only through `access.restrict` / `access.liftRestriction` (§8.1).
- **Messaging incidents and sweeper leases** are kernel records: every module may read `plt_messaging_incident`; `plt_sweep_lease` is written only by the kernel `sweep` helper (§7.6).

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

**Events.** A module publishes integration events through the outbox (§7.5). A module may subscribe only to events published by a **lower** layer, or to its **own** events (asynchronous follow-up inside the module, for example `money.dues-policy` on `money.dues.changed`, §8.6). Consumers may subscribe to every event. **No module ever needs to learn about a higher module's action**: when a higher module changes something a lower module owns, it calls the lower module's command.

The rule is checked by:
- `config-eslint` (dependency-cruiser rules generated from the table above): imports
- a registry test: every event handler's module must be above the publisher's module, the publisher itself, or a consumer

**How each previously conflicting flow fits (AUD2-004):**

| # | Flow | Resolution |
|---|---|---|
| 1 | Recovery / phone change needs the KYC face re-match | Identity and KYC are both in **access**: internal call |
| 2 | Dues restriction (PD-58) | `money.dues-policy` (on money's own `money.dues.changed`, and the daily `money.dues-age` job) calls `access.restrict(userId, 'DUES', SYSTEM)` or `access.liftRestriction(userId, 'DUES', SYSTEM)` (downward). v1.42 (custody specification OP-4): a traveler whose **only** open reason is `DUES` may still pick up bookings CONFIRMED before the restriction opened, and a `DUES` trigger does not flag live bookings in cascade step 4 (§8.1) |
| 3 | Missed collection → return | `marketplace.sweep-missed-collection` reads custody deadlines and runs the return flow |
| 4 | Shipment expiry cancels pending requests and offers | `marketplace.sweep-shipment-expiry` |
| 5 | Trip progress, completion, expiry | `marketplace.sweep-trip-progress` calls network commands |
| 6 | Booking learns dispute open/close; deferred fee reversals after a compensation outcome | trust calls `marketplace.markDisputeOpened/Closed` in the dispute transaction. When a decision becomes FINAL or an appeal reverses it, trust's own handler on `trust.dispute.final` / `.reversed` calls `marketplace.recheckDeferredReversals(bookingId)` (downward, in its own transaction after the decision commits), which re-checks and posts any E23R / E25R deferred on that compensation netting (§8.5.4) |
| 7 | Fraud rules need disputes, routes, shipments | Fraud is in **trust** with Disputes (same module) and calls network, shipments, marketplace read contracts (downward) |
| 8 | Custody headroom, completed count | Marketplace view `bkg_v_traveler_exposure` |
| 9 | Ratings need delivery facts | Ratings live in marketplace |
| 10 | Deletion blockers | backoffice/privacy calls each module's `deletionBlockers()` (downward) |
| 11 | Early-delivery hold | marketplace places it in the delivery transaction |
| 12 | Custody resolution after restriction | marketplace emits `marketplace.booking.custody_resolution_required`; trust (higher) subscribes and opens the case |
| 13 | Reliability threshold (RATE-002) | marketplace calls `access.restrict(travelerId, 'RELIABILITY', SYSTEM)` (downward) and emits `marketplace.reliability.threshold_reached`; backoffice (higher) subscribes and opens a `RELIABILITY_REVIEW` item; its decision calls access (downward) |
| 14 | Sweepers over another module's deadlines | the sweeper reads due ids through the owning module's `listDue…` read contract, leases them in the kernel `plt_sweep_lease`, and changes rows only through the owning module's command (§7.6) |
| 15 | Custody facts that need an ops review | custody emits the event; backoffice (higher) subscribes and opens one `ops_review_item` per fact: `custody.delivery.early_delivered` → `EARLY_DELIVERY`; `custody.delivery.overdue` (`custody.sweep-overdue`) → `DELIVERY_OVERDUE`; `custody.delivery.photo_missing` (`custody.sweep-photos`) → `PHOTO_MISSING`; `custody.delivery.sync_overdue` (`custody.sweep-sync`) → `HANDOVER_SYNC_OVERDUE`; `custody.delivery.packing_gap` (packing-gap check, §8.10) → `PACKING_GAP`. The early-delivery hold itself stays with row 11; decisions call the owning modules (downward) |

### 6.4 Platform kernel (`src/platform`)

| Component | Purpose |
|---|---|
| `db` | Prisma client; transaction context in AsyncLocalStorage; `lockSet()` using the canonical order (§7.2); typed raw-SQL helpers; deadlock/serialization retry wrapper (max 3) |
| `outbox` | `emit(event)` writes `plt_outbox` inside the business transaction; relay in the worker |
| `jobs` | Worker-only pg-boss wrapper: relay, sweepers, cron, retries, dead letters, singleton keys |
| `sweep` | Lease-based claim helper over `plt_sweep_lease` (§7.6) |
| `idempotency` | `Idempotency-Key` handling with savepoint (§7.4) |
| `config` | Typed `CFG-*` registry, storage, history, snapshots (§12) |
| `switches` | Emergency switches (§7.7) |
| `crypto` | KMS envelope encryption, HMAC blind indexes, code and token generation (CSPRNG) |
| `messaging` | Ports and adapters for WhatsApp (Meta Cloud API, direct) and masked calling; no SMS adapter (PD-59, AD-38), and the port stays channel-neutral so one can be added later; used by access (OTP), custody (recipient OTP) and comms. Messaging incidents (`plt_messaging_incident`, PD-29): opened by the §14.5 alert or by ops, closed by ops; readable by every module |
| `files` | Signed URLs, checksum verification, replica copy |
| `audit` | Append-only audit writer (in the staff command's transaction) |
| `authz` | Guards: user, recipient, staff role, system |
| `rate-limit` | Postgres token bucket and OTP budgets (§10.4) |
| `errors` | problem+json with stable codes from `packages/contracts` |
| `clock` | Injectable clock; every SQL statement receives `now` as a parameter |
| `stage` | Stage A/P guards (§14.4) |
| `approvals` | The `PendingApproval` two-person **mechanism** (proposer ≠ approver, expiry, execute-on-approve) used by every ✋ action. The kernel owns no table for it: the approvals table `adm_pending_approval` is owned by **backoffice** (rank 0 in §7.2) and is created early, with the staff tables (Plan P2-05) |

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
| REQUESTED / OFFERED | CANCELLED_BY_SYSTEM | another booking accepted; parcel withdrawn, expired or cancelled (`PARCEL_CANCELLED`); trip changed (PD-16); account restricted |
| REQUESTED / OFFERED | CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`) | trip cancelled by the traveler (TRIP-004) or by ops (PD-48) |
| REQUESTED (traveler accepts) / OFFERED (sender accepts) | ACCEPTED_AWAITING_PAYMENT (online) / CONFIRMED (cash) | accept transaction (§7.3) |
| ACCEPTED_AWAITING_PAYMENT | CONFIRMED | on-time verified capture (§8.6) |
| ACCEPTED_AWAITING_PAYMENT | PAYMENT_EXPIRED | due time passed with no capture (PD-31) |
| ACCEPTED_AWAITING_PAYMENT | CANCELLED_BY_SENDER | sender cancels before paying |
| ACCEPTED_AWAITING_PAYMENT | CANCELLED_BY_TRAVELER | traveler withdraws (PD-17; reliability mark) |
| ACCEPTED_AWAITING_PAYMENT | CANCELLED_BY_SYSTEM | account restricted (`ACCOUNT_RESTRICTED`); support (`SUPPORT`) |
| ACCEPTED_AWAITING_PAYMENT | CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`) | trip cancelled by ops (PD-48) |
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

`DRAFT → PENDING_VERIFICATION → PUBLISHED`; `PENDING_VERIFICATION → DRAFT` (ticket rejected); `PUBLISHED → PENDING_VERIFICATION` (v1.17, network specification OP-8: a ticket-related edit with no live booking; a new ticket upload is required and the trip leaves matching meanwhile); `PENDING_VERIFICATION → EXPIRED` (v1.17, OP-9: first departure passed before ops reviewed the ticket; P4-05 expiry sweeper); `PUBLISHED → WITHDRAWN` (traveler restricted, suspended or re-verification required: no new requests or offers, live bookings continue under ops); `WITHDRAWN → PUBLISHED` (reinstated or re-verified before first departure); `PUBLISHED/WITHDRAWN → IN_PROGRESS` (first departure passed with at least one live booking or an accepted return leg, PD-53); `PUBLISHED/WITHDRAWN → EXPIRED` (first departure passed with neither); `IN_PROGRESS → COMPLETED` (every linked delivery terminal, including deliveries linked through `return_trip_id`; never by timer, BR-11); `DRAFT/PENDING_VERIFICATION/PUBLISHED → CANCELLED` (TRIP-004).

#### Account (`idn_user.status`) — owner: access

| From | To | Trigger |
|---|---|---|
| ACTIVE | RESTRICTED | `access.restrict(userId, reason, actor)` opens the first `idn_restriction` row (reasons `DUES`, `RELIABILITY`, `RISK`, `STAFF`; §8.1) |
| RESTRICTED | ACTIVE | `access.liftRestriction(userId, reason, actor)` closes the last open `idn_restriction` row |
| ACTIVE / RESTRICTED | SUSPENDED | `access.suspend` (staff command: risk action FRAUD-002, reliability review decision, or a dispute decision after failed recovery, PD-10) |
| SUSPENDED | ACTIVE / RESTRICTED | reinstate suspended account ✋ (senior admin only, PRD §3.5); RESTRICTED if `idn_restriction` rows are still open |
| ACTIVE / RESTRICTED | PENDING_DELETION | `POST /me/deletion` (OTP; no deletion blockers, AUTH-006) |
| PENDING_DELETION | ACTIVE / RESTRICTED | user cancels within the grace period: `DELETE /me/deletion` before `deletion_due_at`; RESTRICTED if `idn_restriction` rows are open |
| PENDING_DELETION | DELETED | `deletion_due_at` passed, no deletion blockers; anonymised (§11.7) |

`RESTRICTED` holds exactly when the user has at least one open `idn_restriction` row and is not SUSPENDED, PENDING_DELETION or DELETED. Opening or lifting a row while the user is SUSPENDED or PENDING_DELETION changes only the rows; the status is recomputed when the user leaves that state.

#### Other state machines

| Aggregate | States | Section |
|---|---|---|
| KYC (`kyc_record.status`) | NOT_STARTED, PENDING, IN_REVIEW, VERIFIED, REJECTED, REVERIFY_REQUIRED | §8.12 |
| Payment attempt | CREATED, PENDING, SUCCEEDED, FAILED, EXPIRED (+ FAILED→SUCCEEDED, EXPIRED→SUCCEEDED) | §8.6 |
| Refund | REQUESTED, SUBMITTED, SUCCEEDED, FAILED, UNKNOWN | §8.6 |
| Payable item | PENDING_WINDOW, ON_HOLD, ELIGIBLE, IN_PAYOUT, PAID, VOID (created PENDING_WINDOW, or ELIGIBLE when it has no waiting window; VOID from PENDING_WINDOW, ON_HOLD or ELIGIBLE) | §8.7 |
| Payout leg | PLANNED, SUBMITTED, PAID, FAILED, UNKNOWN, SETTLED_INTERNALLY | §8.7 |
| Release instruction (`pay_release_instruction`) | `PLANNED → SUBMITTED → DONE \| FAILED \| UNKNOWN`; `UNKNOWN → DONE \| FAILED` (resolved only by `fetchTransferByRef`); `FAILED → SUBMITTED` (retry as a new attempt with ref `…:<attempt_no>`) up to `CFG-REFUND-RETRIES`; after that the row stays FAILED (terminal) and goes to finance as a reconciliation item | §8.7 |
| Restriction reason (`idn_restriction`) | open (`lifted_at` NULL) → lifted; a row is never reopened | §8.1 |
| Ops review item (`ops_review_item`) | OPEN, IN_PROGRESS, DECIDED, CLOSED | §13.4 |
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
| — | Kernel rows read for a guard: `plt_switch`, `plt_messaging_incident` | Plain read, no lock (the accept transaction, the payout run and `custody.issueOpsDeliveryCode` re-read them directly inside the transaction) |
| 0 | The case row of a higher module that starts the flow: `dsp_dispute`, `dsp_custody_resolution_case`, `bkg_cancellation_review` (when the flow starts from it), `ops_support_case`, `ops_review_item`, `adm_pending_approval` (owned by backoffice) | FOR UPDATE |
| 0.5 | Staff flows only (access specification OP-4): `idn_staff_user`, then its `idn_staff_role_grant` rows | FOR UPDATE in sign-in, TOTP enrolment, role grant and role removal; staff flows never lock user rows. The session revocation that follows a role removal is a plain conditional update |
| 1 | `idn_user`, then its `idn_restriction` rows, then the user's `kyc_record`, `usr_profile` and `usr_saved_recipient` rows (access specification OP-4) | `idn_user` FOR SHARE for eligibility; FOR UPDATE only in status changes (`access.restrict`, `liftRestriction`, `suspend`, deletion and its cancellation); restrict and lift also lock or insert the user's `idn_restriction` rows, and cancel deletion reads them. `kyc_record` FOR SHARE when a flow depends on the KYC state (profile edit), FOR UPDATE when KYC changes it; `usr_profile` FOR UPDATE in profile and preference edits; `usr_saved_recipient` FOR UPDATE in the recycled-number reset (access specification §2.4) |
| 2 | `trv_traveler_profile`, then `trv_vehicle`, then its `trv_vehicle_document` rows (v1.17, network specification OP-2) | FOR UPDATE (the profile serialises one traveler's accepts); vehicle rows FOR SHARE in a car trip publish, FOR UPDATE in vehicle and document commands |
| 3 | `shp_shipment` | FOR UPDATE |
| 4 | `bkg_booking` | FOR UPDATE |
| 5 | `bkg_pending_report` | FOR UPDATE |
| 6 | `rte_trip` | FOR SHARE in request, offer, accept, pickup, confirm; FOR UPDATE in trip edit, publish, cancel, delay, withdraw and ticket commands. `rte_trip_stop` and `rte_ticket_proof` rows are changed only under their trip's lock and are not locked themselves; `rte_segment_distance` is written by upsert, never locked (v1.17, OP-2) |
| 7 | `rte_trip_weight`, then `rte_trip_capacity` (S, M, L) | FOR UPDATE |
| 8 | `cur_delivery` | FOR UPDATE |
| 9 | `cur_handover_stage` (delivery, stage, round), then its `cur_handover_code` rows (side) | FOR UPDATE (attempts, lockout and regeneration live on the stage, §8.9) |
| 10 | `pay_payment_attempt`, then `pay_cash_confirmation` (10.1 in `lock-order.ts`) | FOR UPDATE |
| 11 | `pay_refund` | FOR UPDATE |
| 12 | `pay_payable_item` | FOR UPDATE |
| 13 | `pay_hold` | FOR UPDATE |
| 14 | `pay_payout`, then `pay_payout_leg`, then `pay_payout_item`, then `pay_release_instruction` | FOR UPDATE |
| 15 | `pay_dues_payment_link` | FOR UPDATE |
| 16 | `ldg_dues_item`, then its `ldg_dues_allocation` rows | FOR UPDATE |
| 17 | `ldg_contingent_credit` | FOR UPDATE |
| 17.5 | `pay_person_fy_gross` (v1.42, custody specification OP-6) | FOR UPDATE (upsert of the `(person, fy)` row at an earning event, §8.15) |
| 18 | `ldg_party_balance` (ascending account ID) | FOR UPDATE, always last |

Inserts of new rows are not locks, but a unique-index wait follows the same order because inserts happen at their rank. Sweeper leases (`plt_sweep_lease`) are claimed in their own short transaction before the work transaction (§7.6), so they never take part in this order.

**Flows that start from a lower-ranked row** (a delivery, a payout leg, a provider event): read the related IDs without locking → lock in canonical order → re-read and verify the relationships did not change; if they did, roll back and retry (max 3).

**Deadlock (`40P01`) and serialization (`40001`)** errors are retried up to 3 times by one wrapper. Retrying is safe because the outbox row, idempotency record and state events are inside the transaction.

**Locks by flow (complete).** All flows are marketplace use cases unless another owner is named. `[ledger]` = dues items → contingent credits → party balances, as needed.

| Flow | Locks, in order |
|---|---|
| Request (BOOK-001) | user(sender, share) → shipment → trip(share) |
| Offer (BOOK-008) | user(traveler, share) → traveler_profile → shipment → trip(share) |
| Accept request / accept offer (BOOK-002) | switches(read) → users(share; both KYC re-checked) → traveler_profile → shipment → bookings(of shipment) → trip(share) → trip_weight → trip_capacity → [cash: delivery insert, handover_stage and handover_code inserts] |
| Reject / decline / withdraw request or offer | shipment → booking |
| Withdraw parcel (SHIP-004), parcel expiry sweep | shipment → bookings |
| Cancel parcel (SHIP-006; REQUESTED/OFFERED → CANCELLED_BY_SYSTEM `PARCEL_CANCELLED`) | shipment → bookings |
| Payment captured (money then marketplace, two transactions) | money: payment_attempt → [ledger]. marketplace: shipment → booking → trip(share) → delivery insert → handover_stage and handover_code inserts → payment_attempt |
| Payment-window expiry (§8.6) | shipment → booking → trip_weight → trip_capacity → payment_attempt |
| Sender / traveler cancel before pickup, no-show (§8.8) | shipment → booking → pending_report → trip_weight → trip_capacity → delivery → payment_attempt → refund insert → payable_item insert → release_instruction insert (online sender cancel with retention: `RETAINED`, E12; rank 14) → [ledger] |
| Apply pending report at sync deadline | shipment → booking → pending_report → … as the cancel flow |
| Trip edit, cancel, withdraw (TRIP-003/004, ops trip cancel PD-48, cascade) | shipments(all affected) → bookings → trip(update) → trip_weight → trip_capacity → deliveries → payment_attempts → refunds → [ledger] |
| Trip progress / completion / expiry sweep | trip(update) only; completion re-checks deliveries through the custody read contract |
| Cash received (PAY-003/004; v1.42, custody specification OP-3) | booking → delivery → cash_confirmation insert (its own transaction, before code entry) |
| Pickup (HAND-004) | users(traveler and sender, share) → shipment → booking → pending_report → trip(share) → delivery → handover_stage → handover_code → cash_confirmation (lock; cash at pickup; inserted earlier by `POST /deliveries/{id}/cash-received`, custody specification OP-3) → [ledger: E8] → pay_person_fy_gross (17.5, custody specification OP-6) → party balances |
| Mismatch decline | shipment → booking → trip_weight → trip_capacity → delivery → payment_attempt → refund insert → review insert |
| Cancellation review decision / SLA auto-close | review(0) → shipment → booking → [ledger: E13] |
| Delivery (HAND-006) | shipment → booking → delivery → handover_stage → handover_code → cash_confirmation (lock, COD; custody specification OP-3) → hold insert (early delivery; placed before the ESCROW payable item so the new item is created ON_HOLD — `MoneyHolds.place` locks the booking's items at rank 12 before the ledger locks party balances) → payable_item insert (online) → [ledger: E2 or E9] → pay_person_fy_gross (17.5, custody specification OP-6) → party balances |
| Missed delivery, choice, resume | shipment → booking → delivery → [ledger: E23] |
| Recipient refused, exception report | shipment → booking → delivery |
| Address meeting propose / agree / decline / withdraw | booking |
| Return plan start and acceptance (PD-53) / return verified | case(0, review item when started from RETURN_NEEDED) → shipment → booking → return trip(share) → trip_weight → trip_capacity → delivery → handover_stage (insert or lock) → handover_code → payable_item insert → [ledger: return-leg E25; COD outbound E25 at the return decision, §8.8] |
| Traveler-missed (self-report or ops, PD-52) | case(0, ops only) → shipment → booking → delivery → refund insert (`FEE_REVERSAL`, the part paid by link) → payable_item (VOID the funded share's item; insert the `FEE_REVERSAL` item for the netted part) → [ledger: dues_items → dues_allocations → contingent_credits → party_balances; E23R, and E25R for any E25 already posted: the return-leg E25 and, for COD, the outbound E25]. **Deferred postings (§8.5.4):** while a deferral condition (a)–(c) of the E23R row holds for a dues item to be reversed (an active `PAYOUT_LEG` allocation whose leg is not final, an IN_PAYOUT funded share, or an active `COMPENSATION_NETTING` allocation whose dispute is not FINAL), this flow records only the finding: case(0) → shipment → booking → delivery → [ledger: dues_items (`reversal_decided_at` set by the money command `money.markReversalDecided`; emits `money.dues.changed`)]. The postings above run later in the same order once no condition holds, re-checked on each leg result (`money.payout.leg_paid` / `.leg_failed`, after E7 if the leg FAILED) and each compensation outcome (trust's call to `marketplace.recheckDeferredReversals`, after FINAL or the appeal reversal) |
| Outcome (LOST, RETURNED, ABANDONED, damage) | case(0) → shipment → booking → delivery → payment_attempt → cash_confirmation → refund insert → payable_item → hold → [ledger; COD outbound E25 at most once, §8.8] |
| Reopen custody (PD-28) | dispute(0) → approval(0) → shipment → booking → delivery → handover_stage insert (new DELIVERY round) → handover_code inserts |
| Completion sweep | shipment → booking → payable_item → hold(read) → release_instruction insert (`PLATFORM_SHARE`, M4; rank 14) → [ledger: E3] |
| Dispute raised (trust) | dispute insert → booking → payable_item → hold insert |
| Dispute decision / appeal reversal (trust) | dispute(0) → shipment → booking → delivery → refund insert → payable_item → hold → [ledger] |
| Dispute final (`trust.sweep-dispute-final`) | dispute(0) → payable_item (compensation-netting DUES_FUNDED items → ELIGIBLE, via `money.finaliseCompensationNetting`); then, in its own transaction, `marketplace.recheckDeferredReversals` runs as the traveler-missed flow |
| Code regeneration (user or ops) | delivery → handover_stage → handover_code |
| Ops-issued delivery code (PD-29) | messaging_incident(read) → delivery → handover_stage → handover_code |
| Payout run, per person (money) | payable_items → DUES_FUNDED payable_item inserts (E15 from this run's netting, and credits revived by E27 in its netting form, all PENDING_WINDOW; amounts from an unlocked read of dues items and credits, re-verified after locking) → holds(read) → payout insert → payout_leg inserts → payout_item inserts → release_instruction insert (DEDUCTIONS) → dues_payment_link (cancel open link) → [ledger: dues_items → dues_allocation inserts → contingent_credits → party_balances] |
| Payout leg status (webhook, poll) (money) | read leg → payable_items(of leg, and DUES_FUNDED items funded or revived by its netting) → payout → payout_leg → payout_items (`active = false` on FAILED) → [ledger: dues_items → dues_allocations (reversed on FAILED) → contingent_credits → party_balances; E6 or E7 (incl. the leg's E15 and netting-form E27 lines)]. Any E23R / E25R deferred on this leg is re-checked afterwards and, if no deferral condition remains, runs as the traveler-missed flow in its own transaction (§8.5.4) |
| Release instruction status (money) | release_instruction → [ledger: E4 or E6d] |
| Dues payment captured (money) | read link, dues items and credits unlocked → refund insert (`DUES_OVERPAYMENT`, rank 11; v1.38, money specification OP-10) → payable_item inserts (E15, rank 12) → dues_payment_link → dues_items → dues_allocation inserts → contingent_credits → party_balances; re-verify after locking and retry on change (as for flows that start from a lower-ranked row) |
| Write-off (traveler or sender) (money) | approval(0) → dues_items → contingent_credits → party_balances |
| Restrict / lift / suspend / reverify / reinstate (access) | user(update) → idn_restriction (insert or update) only; the cascade runs afterwards (§8.1) |
| Dues policy (money handler, §8.6) | read dues (no lock) → `access.restrict` / `access.liftRestriction`: user(update) → idn_restriction. Runs in its own transaction, never inside a posting transaction (`idn_user` ranks before every money row) |
| Reliability check (marketplace, §8.3) | in its own transaction after the mark commits: marks(read) → `access.restrict`: user(update) → idn_restriction |
| Review-item decision (backoffice) | review_item(0) → the owning module's command in its own order (e.g. user(update) → idn_restriction for `RELIABILITY_REVIEW`) |
| Request deletion (backoffice / access) | user(update) only (open `idn_restriction` rows are kept, not locked) |
| Cancel deletion (access) | user(update) → idn_restriction (read the open rows, to set ACTIVE or RESTRICTED) |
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
  B->>DB: lock users FOR SHARE → both ACTIVE; traveler and sender KYC VERIFIED; sender has no unpaid dues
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
- **Account, KYC and dues (BOOK-002, PAY-010, PD-58).** For a sender actor, any unpaid sender dues, of any amount → `DUES_BLOCKED` (checked first). A RESTRICTED party → `ACCOUNT_RESTRICTED` (the response lists the open restriction reasons); a SUSPENDED party → `ACCOUNT_SUSPENDED`. Both parties' KYC must be VERIFIED (a sender moved to REVERIFY_REQUIRED cannot accept an offer before the cascade runs) → otherwise `KYC_REQUIRED`. The same account checks apply to publish, request and offer.
- **Failure codes** (whole transaction rolls back): `JOURNEY_TOO_SOON`, `CAPACITY_UNAVAILABLE`, `ALREADY_BOOKED`, `DUES_BLOCKED`, `ACCOUNT_RESTRICTED`, `ACCOUNT_SUSPENDED`, `KYC_REQUIRED`, `NO_LONGER_MATCHES`, `CUSTODY_CAP_REACHED`, `REQUEST_EXPIRED`, `SHORT_HALT_NOT_ACKNOWLEDGED`, `SERVICE_PAUSED`.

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
| `access.user.restricted` (payload includes `reason`), `access.user.suspended`, `access.user.reinstated` (v1.12: named in full); `access.kyc.verified`, `access.kyc.reverify_required` | access | marketplace (cascade, resume publish), comms |
| `access.user.personal_data_reset` (v1.12; access specification §9.2, PD-42) | access | shipments (deletes never-published drafts, P3) |
| `access.kyc.in_review`, `access.kyc.rejected` (v1.11; access specification §8.3, §13) | access | comms ("KYC result"); trust (duplicate-identity flag from `access.kyc.in_review`, P8) |
| `comms.notification.queued` (v1.14; comms specification §7.3, OP-16): a WhatsApp notification row is due for its next attempt | comms | comms (`comms.send-whatsapp`; its own event) |
| `money.attempt.captured` (v1.35 payload `{ attemptId, bookingId, amountPaise, capturedAt }`, money specification §6.2; emitted only by the winning SUCCEEDED transition) | money | marketplace (`marketplace.confirm-on-capture`: confirm or auto-refund) |
| `money.refund.requested` (v1.35, money specification §7.1, §17.1, OP-11): `{ refundId, bookingId?, personId?, kind, reason, amountPaise }` (`personId` = the payer); from P5-04 for AUTOMATIC refunds | money | comms (AUTOMATIC: `REFUND_AUTOMATIC`, PD-31); money (`money.submit-refund`, P5-05) |
| `access.recovery.rematch_failed` | access | backoffice (opens an `ops_support_case`, §8.1) |
| `access.session.reuse_detected` (v1.8; access specification §5.2, §13) | access | trust (FRAUD-001 flag, P8) |
| `money.refund.succeeded` / `money.refund.failed` (v1.36, money specification §7.3, §7.4: `{ refundId, bookingId?, personId?, kind, amountPaise }`, `personId` = the payer; `.failed` only after the last attempt); `money.payout.leg_paid` / `.leg_failed` | money | comms, backoffice; marketplace (re-checks and posts any E23R / E25R deferred on that leg, §8.5.4) |
| `money.release.planned` (v1.37, money specification §8.3, §17.1, OP-11): `{ instructionId }`, emitted once per platform-share or retained-fee release instruction, in the transaction that plans it (P5-06) | money | money (`money.submit-release`, its own event; P5-06a) |
| `money.dues.changed` (v1.33: payload `{ personId }`, money specification §17.1) | money | money (`money.dues-policy`, §8.6) |
| `money.dues.item_created` (v1.33, money specification §4.4, §17.1, OP-11): `{ personId, duesItemId, role, source, amountPaise }`, emitted with every new dues item by `MoneyLedger.postDuesCharge`. The other OP-11 money events are added by the tasks that emit them | money | comms (dues message) |
| `money.dues.paid` (v1.38, money specification §10.5, §17.1, OP-11, OP-12): `{ personId, linkId, amountPaise, outstandingAfterPaise }`, emitted when a link payment is applied to dues (not when the whole payment is refunded as excess) | money | comms (`DUES_PAID`). No marketplace subscriber: the cash throttle is read live by matching (`MoneyDues.cashThrottled`, OP-12) |
| `money.link.cancel_due` (v1.38, money specification §10.3, OP-11): `{ linkId }`, emitted in the transaction that marks an expired or stale dues link CANCELLED | money | money (`money.cancel-link`: `cancelPaymentLink` at the provider; its own event) |
| `money.credit.lapsed` (v1.38, money specification §10.8, OP-11): `{ travelerId, contingentCreditId, bookingId?, amountPaise }` (`amountPaise` = the unfunded part), emitted when a sender write-off lapses a contingent credit | money | comms (`CREDIT_LAPSED`) |
| `money.beneficiary.verified` (v1.39, money specification §12.1, §17.1, OP-11): `{ personId, beneficiaryId, replaced }`, emitted when a payout account becomes VERIFIED; `replaced` = an earlier verified account was replaced (the cooling period started, PD-56) | money | comms (`PAYOUT_ACCOUNT_CHANGED`, only when `replaced`) |
| `money.beneficiary.name_review_needed` (v1.39, money specification §12.1, §17.1, OP-11, OP-14): `{ personId, beneficiaryId }`, emitted when the name at the bank does not match the KYC legal name (the account stays PENDING) | money | backoffice (`backoffice.open-review-item-beneficiary-name-review` opens a `BENEFICIARY_NAME_REVIEW` item; the decision is P9-07) |
| `money.provider_event.received` (v1.34, money specification §5.5, §17.1, OP-11): `{ providerEventId }`, emitted once per stored `(provider, event_id)` by the payment webhook | money | money (`money.apply-provider-event`; its own event) |
| `marketplace.reliability.threshold_reached` (v1.31, marketplace specification §8.2, §8.3, OP-21, OP-23): `{ travelerId, restrictionId, markCount }`, emitted once when the threshold check opens the `RELIABILITY` restriction | marketplace | backoffice (`backoffice.open-review-item-reliability-review` opens a `RELIABILITY_REVIEW` item, P4-08a). Comms does not subscribe: the `access.user.restricted` message already tells the traveler (OP-21) |
| `network.trip.published` / `.capacity_increased` / `.delay_reported` (v1.17: `network.trip.capacity_increased` named in full) | network | marketplace (alerts to senders, re-estimates), comms; custody (v1.41, custody specification §4.2, OP-27: `custody.on-trip-delay` moves `sync_due_at` and `expected_arrival_at` of live deliveries on `network.trip.delay_reported`) |
| `network.trip.verified`, `network.trip.ticket_rejected` (v1.17; network specification §13, OP-15) | network | comms ("trip is live", "ticket rejected") |
| `network.ticket.submitted` (v1.17; network specification §13, OP-15): a completed ticket upload is ready for OCR | network | network (`network.ocr-ticket`; its own event) |
| `network.trip.distance_fallback` | network | backoffice (`ROUTE_DISTANCE_FALLBACK` review item, §8.2) |
| `backoffice.review_item.sla_breached` (v1.21; backoffice specification §5.2, §13, OP-5): `{ reviewItemId, type, overdueSeconds }`, emitted once per SLA period by `backoffice.sweep-review-item-sla` (§7.6) | backoffice | none yet (metric `backoffice.review_item.sla_breached_total` and the ops alert; a staff alert channel can subscribe later) |
| `shipments.shipment.published` (v1.19, shipments specification §13, OP-18): `{ shipmentId, originCityId, destinationCityId, sizeClass }` — ids and non-personal facts only | shipments | marketplace (alerts to travelers) |
| `custody.delivery.seat_revealed` / `.overdue` / `.photo_missing` / `.handover_claimed` / `.sync_overdue` / `.early_delivered` / `.packing_gap` (v1.42, custody specification §16.1, OP-16, OP-23: every payload carries `deliveryId` and `bookingId`; v1.43, custody specification §7.2: `custody.delivery.handover_claimed` is `{ deliveryId, bookingId, stage, party }` with `party` = `SENDER` \| `TRAVELER` \| `RECIPIENT`, emitted once per claim, no subscriber in P6 (monitor, timelines); `.sync_overdue` is `{ deliveryId, bookingId, stage, cause }` with `cause` = `DEADLINE_PASSED` \| `LATE_VERIFICATION`; `.early_delivered` is `{ deliveryId, bookingId, expectedArrivalAt, verifiedAt }`) | custody (`.overdue` by `custody.sweep-overdue`, `.photo_missing` by `custody.sweep-photos`, `.sync_overdue` by `custody.sweep-sync` (`DEADLINE_PASSED`) and by a late offline verification (`LATE_VERIFICATION`, §8.9), `.early_delivered` from the delivery plausibility check §8.9, `.packing_gap` from the packing-gap check §8.10) | comms, backoffice (opens the review item, §6.3 row 15), trust (fraud rules) |
| `custody.delivery.approach_reported` (v1.44, custody specification §8.2, §16.1, OP-16): `{ deliveryId, bookingId, stage, kind }` (`kind` = `THIRTY_MIN` \| `ARRIVED`), emitted once per kind and stage round when the Travel Partner taps "30 min away" / "Arrived" (bus and car trips) | custody | comms (`TRAVELER_APPROACHING` / `TRAVELER_ARRIVED` to the stage's counterparty; `custody.delivery.seat_revealed` → `SEAT_REVEALED`, `custody.delivery.overdue` → `DELIVERY_OVERDUE`, custody specification §17) |
| `custody.handover.codes_regenerated` (v1.41, custody specification §5.3, §16.1, OP-16): `{ deliveryId, stage, round, by }` (`by` = `COUNTERPARTY`; `OPS` from P9-03), emitted in the regenerate transaction | custody | none in P6 (audit trail, monitor) |
| `custody.handover.locked_out` (v1.42, custody specification §5.4, §16.1, OP-16, OP-23): `{ deliveryId, bookingId, stage, round }`, emitted when a stage round reaches `CFG-HANDOVER-CODE-MAX-ATTEMPTS` (written after the 4xx rollback, §8.9) | custody | none in P6 (metric, ops alert, monitor "exceptions"); trust (repeated-lockout flag, P8) |
| `custody.delivery.exception_opened` (v1.42, custody specification §6.5, §16.1, OP-16, OP-18): `{ deliveryId, bookingId, cause, reportId }` (`cause` = `LOSS_REPORTED` \| `DAMAGE_REPORTED`; `reportId` = the `cur_exception_report` row holding the encrypted description), emitted by custody in the marketplace exception-report transaction | custody | backoffice (`backoffice.open-support-case-exception`, from P6-07: opens a `CUSTODY` support case and reads the description through `CustodyReports.getException(reportId)`) |
| `custody.recipient.report_submitted` | custody | backoffice (opens a support case for a report that is not a claim), trust (a claim-type report inside the DISP-001 windows becomes a dispute, §8.11); one report never creates both (§9.5) |
| `marketplace.booking.*` (requested, offered, accepted, confirmed, cancelled, picked_up, delivered, completed, closed; v1.26, marketplace specification OP-23: also rejected and expired). Payload (v1.26): ids and non-personal facts `{ bookingId, shipmentId, tripId, senderId, travelerId, initiator, status }`, plus `{ fromStatus, cancelReason }` for cancelled, `{ paymentMethod, paymentDueAt? }` for accepted (`paymentDueAt` online only) and `{ paymentMethod }` for confirmed; the events built so far are `marketplace.booking.requested`, `marketplace.booking.offered`, `marketplace.booking.rejected` and `marketplace.booking.cancelled` (P4-03), `marketplace.booking.accepted` and `marketplace.booking.confirmed` (P4-04; confirmed from a cash accept, from capture in P5), `marketplace.booking.expired` (P4-05, `marketplace.sweep-requests`; v1.35, money specification OP-11: also `marketplace.sweep-payment-due` with `status: PAYMENT_EXPIRED` and `fromStatus`), `marketplace.booking.picked_up` and `marketplace.booking.delivered` (v1.42, P6-03: the pickup and delivery verification, payload `B`) | marketplace | trust (fraud), comms, backoffice |
| `marketplace.pending_report.held` / `marketplace.pending_report.superseded` (v1.43, custody specification §7.1, §7.3, §16.1, OP-16): `{ pendingReportId, bookingId, type, applyAt, senderId, travelerId }`; `.held` when a report is stored inside the sync window (`202 PENDING_SYNC`, once per report), `.superseded` by `marketplace.sweep-pending-reports` when the stage was verified | marketplace | comms (`REPORT_HELD` / `REPORT_SUPERSEDED` to both parties) |
| `marketplace.cash.confirmed` (v1.42, custody specification §6.1, §16.1, OP-3, OP-16): `{ bookingId, deliveryId, stage, amountPaise, senderId, travelerId }`, emitted by `POST /deliveries/{id}/cash-received` in its own transaction | marketplace | comms (`CASH_CONFIRMED` to the sender at pickup or the recipient for COD; template added with the P6 notification work) |
| `marketplace.shipment.expired` (v1.28, marketplace specification §10.2, OP-23): `{ shipmentId, senderId }`, emitted by `marketplace.sweep-shipment-expiry` when an OPEN parcel expires (SHIP-005 "the sender is notified"; shipments emits no event for expiry) | marketplace | comms (sender's "parcel expired" message, P4-06) |
| `marketplace.booking.custody_resolution_required` (v1.29, marketplace specification §12.2, §15.1): the booking payload `{ bookingId, shipmentId, tripId, senderId, travelerId, initiator, status }` plus `{ userId, trigger }` — the restricted, suspended or re-verifying party and the cascade trigger (restriction reason, `SUSPENDED` or `KYC_REVERIFY`) | marketplace | trust (opens case, P8); comms (tells the other party, `BOOKING_OPS_ATTENTION`) |
| `marketplace.cascade.item_due` (v1.29, marketplace specification §12.2, OP-29): `{ userId, trigger, kind, aggregateId }`, one per aggregate of a restriction cascade, so each is handled in its own transaction | marketplace | marketplace (`marketplace.cascade-item`; its own event) |
| `marketplace.reliability.mark_recorded` (v1.30, marketplace specification §7, §8.1, OP-20): `{ markId, travelerId }`, emitted in the transaction that inserts a `rep_reliability_mark` (P4-08: the traveler's withdrawal while awaiting payment), so the threshold check (§8.3) runs in its own transaction after the mark commits | marketplace | marketplace (`marketplace.check-reliability`, P4-08a; its own event) |
| `marketplace.match_alert.created` | marketplace | comms |
| `trust.dispute.*` (including `trust.dispute.final` when a dispute becomes FINAL and `trust.dispute.reversed` when an appeal reverses a decision), `trust.flag.raised` | trust | comms, backoffice; trust itself (`.final` / `.reversed` → `marketplace.recheckDeferredReversals`, §6.3 row 6) |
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
| `cur_delivery.collection_deadline_at` | custody (due ids through custody's `listDue…` contract) | `marketplace.sweep-missed-collection` (5 min) — raises a "return needed" ops item; does not start a return (PD-53) |
| `bkg_booking.return_plan_response_due_at` | marketplace | `marketplace.sweep-return-plan` (5 min) — a proposed return trip not accepted in time goes back to ops |
| `shp_shipment.expires_at` | shipments (due ids through shipments' `listDue…` contract) | `marketplace.sweep-shipment-expiry` (5 min) |
| `rte_trip.first_departure_at`, `last_arrival_at` | network (due ids through network's `listDue…` contract) | `marketplace.sweep-trip-progress` (5 min) |
| `cur_handover_stage.seat_reveal_at` (per stage: pickup, delivery, return) | custody | `custody.sweep-reveal` (1 min) |
| `cur_evidence.due_at` | custody | `custody.sweep-photos` (flag only) |
| `cur_delivery.expected_arrival_at` + grace | custody | `custody.sweep-overdue` (alert only) |
| `cur_handover_stage.sync_due_at` | custody | `custody.sweep-sync` (alert only; reports are applied by marketplace) |
| `dsp_dispute.sla_due_at` (disputes OPEN, IN_REVIEW or APPEALED, `sla_alerted_at` NULL) | trust | `trust.sweep-dispute-sla` (15 min; alert and escalation in the ops queue only, no state change; sets `sla_alerted_at`, so each SLA period alerts once) |
| `dsp_dispute.appeal_window_ends_at` (disputes DECIDED with no appeal pending) | trust | `trust.sweep-dispute-final` (15 min; DECIDED → FINAL, compensation-netting items → ELIGIBLE, emits `trust.dispute.final`; §8.11) |
| `ops_review_item.sla_due_at` (items OPEN or IN_PROGRESS, `sla_alerted_at` NULL) | backoffice | `backoffice.sweep-review-item-sla` (15 min; alert and escalation only, no state change; sets `sla_alerted_at`, so each SLA period alerts once) |
| `pay_refund` in UNKNOWN, and FAILED with `attempt_no < CFG-REFUND-RETRIES` (v1.36, money specification OP-6); `pay_payout_leg` in UNKNOWN (P8) | money | `money.resolve-unknown` (2 min) |
| `pay_release_instruction` in UNKNOWN, or FAILED with retries left (`attempt_no` below `CFG-REFUND-RETRIES`); due index `status IN ('UNKNOWN','FAILED')` | money | `money.sweep-release-instructions` (2 min; §8.7) |
| `ntf_notification.updated_at` (FAILED rows after their backoff, QUEUED rows untouched for 10 min); due index `status IN ('QUEUED','FAILED')` | comms | `comms.sweep-retry` (1 min; v1.14, comms specification §5.5, OP-1: retries are driven by the row, then dead letter) |

**SLA alerts once per period.** The due indexes of the two SLA sweepers cover only the open states above and filter `sla_alerted_at IS NULL`. Whenever `sla_due_at` is set to a new value (for example a dispute is appealed, or a review item is reassigned with a new SLA), `sla_alerted_at` is reset to NULL in the same transaction, so the new SLA period alerts once.

Scheduled jobs: `money.poll-pending` (`CFG-PAY-POLL-INTERVAL`; v1.35, money specification OP-19: attempts CREATED/PENDING, refunds SUBMITTED and dues links OPEN, leased per row — attempts from P5-04, refunds P5-05, links P5-07), `money.payout-run` (daily, `CFG-PAYOUT-RUN-SCHEDULE`), `money.reconcile` (daily), `money.dues-age` (daily; emits `money.dues.changed` for each person with a dues item that crossed `CFG-DUES-MAX-AGE-DAYS`, §8.6), `money.writeoff-candidates` (daily, report only), `ledger.balance-proof` (nightly), `platform.orphan-check` (nightly, §11.3), `platform.partitions` (monthly partitions ahead), `backoffice.retention` (daily), `files.integrity-sweep` (daily), `files.replicate` (event-driven), `network.train-status` (§8.14), `platform.kms-reencrypt` (after a data-key rotation, §10.2), `platform.cleanup` (daily).

**Claim pattern (lease; AD-33).** Lease rows live in the kernel table `plt_sweep_lease(sweeper text, entity_id uuid, claimed_by text, claimed_until timestamptz, PK (sweeper, entity_id))`. **No owning table carries lease columns**, so a sweeper never writes another module's table, and each sweeper has its own lease rows (sweepers on the same table never hide rows from each other).
1. **Read due ids** through the owning module's read contract (`listDue…(now, limit)`, in deadline order, filtered by the states that are swept; backed by the owning table's due-time partial index).
2. **Claim** each id in its own short transaction and commit immediately:
   `INSERT INTO plt_sweep_lease (sweeper, entity_id, claimed_by, claimed_until) VALUES (:sweeper, :id, :worker, :now + :lease) ON CONFLICT (sweeper, entity_id) DO UPDATE SET claimed_by = EXCLUDED.claimed_by, claimed_until = EXCLUDED.claimed_until WHERE plt_sweep_lease.claimed_until < :now RETURNING entity_id`. No row returned = another worker holds it. The claim touches only the kernel lease row, so it never conflicts with the canonical order.
3. **Outside any transaction:** provider calls if needed (payment status).
4. **Work:** one normal use-case transaction per id, changing the row **only through the owning module's command**, in canonical lock order, re-checking state. If the state no longer qualifies, it does nothing.
5. A crashed worker's lease expires and another worker picks the row up. `platform.cleanup` deletes expired lease rows.

Rules:
- Deadlines are processed in deadline order. Timers never complete fulfilment (BR-11).
- Two worker instances run every queue.
- **The API never uses pg-boss.** It writes only to the outbox. pg-boss starts in the worker with schema migration disabled; CD installs the pg-boss schema with the owner role (spike-confirmed: the least-privilege worker role cannot change that schema).
- Alerts: outbox lag (oldest unrelayed row), job queue age, dead letters, sweeper backlog, money UNKNOWN age (§14.5).

### 7.7 Emergency switches (PD-40)

- Stored in `plt_switch(key, scope_id, state ON|PAUSED, reason, changed_by_staff_id, approval_id, changed_at)` with history in `plt_switch_change`.
- Keys (in `packages/contracts`): `SWITCH-NEW-BOOKINGS`, `SWITCH-MODE-TRAIN`, `SWITCH-MODE-BUS`, `SWITCH-MODE-CAR`, `SWITCH-PAY-ONLINE`, `SWITCH-PAY-CASH-PICKUP`, `SWITCH-PAY-COD`, `SWITCH-CITY-PAIR` (scope = city-pair ID), `SWITCH-PAYOUTS`, `SWITCH-TRAVELER-ONBOARDING`. (`SWITCH-OTP-FORCE-SMS` was removed by PD-59.)
- Each switch is **ON** (normal) or **PAUSED**.
- **Pause:** one senior administrator, reason required, takes effect at once. **Resume:** `PendingApproval` with two different senior administrators.
- Read through `platform.switches` with a cache of at most 5 s; the accept transaction, the publish commands and the payout run re-read the switch rows directly.
- **New actions only** (BR-44): a paused mode, payment method or city pair hides matching results and rejects new requests, offers and accepts with `SERVICE_PAUSED`. Existing bookings, handovers, refunds and returns continue. `SWITCH-PAYOUTS` stops the payout run from creating new payouts; legs already submitted are still resolved.
- **At publish time** (rejected with `SERVICE_PAUSED`; nothing already published is changed):
  - **Trip publish** (TRIP-001): `SWITCH-MODE-<mode>` of the trip's mode; and `SWITCH-TRAVELER-ONBOARDING` when the traveler has never had a PUBLISHED trip.
  - **Parcel publish** (SHIP-003): `SWITCH-NEW-BOOKINGS` and `SWITCH-CITY-PAIR` for the parcel's city pair.
- **`SWITCH-TRAVELER-ONBOARDING` paused** also rejects, with `SERVICE_PAUSED`, creating a traveler profile, adding a vehicle and opting into cash for the first time. Existing travelers are unaffected.

---

## 8. Domain design

### 8.1 access: identity, sessions, recovery, restriction (AUTH-001..006, PD-02, PD-13, PD-26, PD-42, PD-58)

- **OTP.** 6 digits from a CSPRNG, stored as HMAC-SHA256 with a pepper. Verification is one atomic `UPDATE … WHERE consumed_at IS NULL AND attempts < max AND expires_at > :now RETURNING`. Known and unknown numbers get the same response body, padded to a constant minimum duration. Sent through `platform/messaging` by WhatsApp authentication template for every purpose, recovery and payout-account changes included (PD-59, AD-38). There is no fallback channel: a synchronous failure or a failed-delivery webhook is recorded on the challenge and in the provider-error metric, and the user may resend after the cooldown.
- **OTP budgets.** Per number, per IP, per device, per number prefix per day, and a global daily budget. An exhausted budget stops sending (circuit breaker), shows the generic message, and alerts ops.
- **Sessions.**
  - Access JWT about 10 min, EdDSA-signed, **held in memory** in the browser.
  - Refresh token opaque, rotating, in an `HttpOnly; Secure; SameSite=Strict` cookie scoped to `/api/v1/auth/refresh` on the current host. Stored hashed, grouped by family; reuse revokes the family and raises `REFRESH_TOKEN_REUSE` (FRAUD-001).
  - API calls check `revoked_at` with ≤ 30 s staleness for users and none for staff.
- **Staff (AUD2-023.6).** Separate `idn_staff_user`; OTP + TOTP; **same token transport as users** (access token in memory, refresh cookie) but only on `admin.<domain>`; idle timeout `CFG-STAFF-SESSION-IDLE`; role grants are two-person.
- **Recovery and recycled numbers (PD-13, PD-42).** `last_seen_at` updated at most daily.
  - Login from a number inactive longer than `CFG-RECYCLED-NUMBER-DAYS` (90):
    - **Account with KYC:** OTP plus selfie liveness re-matched against the stored KYC face reference. No match → no access; access emits `access.recovery.rematch_failed` and backoffice opens a support case (§7.5); ops may offer a fresh account.
    - **Account without KYC (PD-42):** OTP login allowed, but first the profile's personal fields, saved recipients and drafts are cleared. Such an account has never had payouts.
  - "I changed my number": WhatsApp OTP to the new number + selfie re-match. On success the phone changes, all sessions are revoked, `phone_changed_at` is set. The successful selfie re-match counts as re-verification: KYC stays VERIFIED and no restriction cascade runs (PD-45).
  - Payout-account change: WhatsApp OTP **and** selfie re-match; sets `beneficiary_changed_at` only when an existing verified account is replaced (a first account starts no hold, PD-56). A name at the bank that does not match the KYC legal name leaves the account PENDING and opens a `BENEFICIARY_NAME_REVIEW` item (KYC-004; v1.39, money specification OP-14); its approve/reject decision comes with the console (P9-07).
  - The payout run refuses to pay a person while `now < phone_changed_at + CFG-PAYOUT-HOLD-AFTER-PHONE-CHANGE` or `beneficiary_changed_at + CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE` (money reads access).
- **Restriction reasons (PD-58; AD-31).** Why an account is restricted is kept in `idn_restriction(user_id, reason DUES|RELIABILITY|RISK|STAFF, opened_at, opened_by_actor_type SYSTEM|STAFF, opened_by_actor_id, note, lifted_at, lifted_by_actor_type, lifted_by_actor_id)`, at most one open row per `(user_id, reason)`. A row is never reopened; a new restriction opens a new row.
  - `access.restrict(userId, reason, actor)` opens the row (idempotent: no-op if one is already open for that reason). If the user was ACTIVE it sets RESTRICTED and emits `access.user.restricted` (payload includes `reason`).
  - `access.liftRestriction(userId, reason, actor)` closes the open row (no-op if none). If no open row remains and the user is RESTRICTED, it sets ACTIVE and emits `access.user.reinstated`.
  - `idn_user.status` is RESTRICTED exactly when at least one row is open and the user is not SUSPENDED, PENDING_DELETION or DELETED (§7.1). `idn_user.status_reason` shows the reason of the **oldest** open row.
  - Who opens and lifts: `DUES` — **only the system** (`money.dues-policy`, §8.6); staff can never lift it. `RELIABILITY` — marketplace on the threshold (§8.3), lifted by the `RELIABILITY_REVIEW` decision. `RISK` — trust fraud rules (§8.11) or staff. `STAFF` — staff command.
  - Staff commands (PRD §3.5): **lift restriction** ⚠ (Ops or Senior admin, one person, with reason; audited) lifts a `STAFF`, `RISK` or `RELIABILITY` row, never `DUES`; the `RELIABILITY_REVIEW` decision (O, SA) is the usual way to lift `RELIABILITY`. **Reinstate suspended account** ✋ (Senior admin only) ends a suspension; it lifts no restriction row, so the account returns to RESTRICTED if rows are still open (§7.1).
  - An appeal of a restriction (`POST /me/appeals`, DISP-004) points at the `idn_restriction` id (or, for a suspension, the `idn_state_event` id of the suspension).
- **Restriction cascade (AUTH-005, KYC-003, PAY-009, PD-26; AUD2-006).** `access.restrict | suspend | requireReverify` locks the user `FOR UPDATE`, changes the account status (or the KYC status for re-verification, AUD2-023.5), and emits an event. The cascade runs on the change of status (ACTIVE → RESTRICTED or SUSPENDED) or of KYC status, not again for a second open reason. One marketplace handler then, per affected aggregate in its own transaction:
  1. Each ACCEPTED_AWAITING_PAYMENT booking where the user is a party → CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`); any later capture is refunded automatically. When the user is the sender, the unlocked parcel then goes to DRAFT as in step 3 (v1.29, marketplace specification OP-30: this step runs first).
  2. Each PUBLISHED trip of the user → WITHDRAWN (trip flow, §7.2), and its REQUESTED/OFFERED bookings → CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`).
  3. Each OPEN shipment of the user → DRAFT (withdraw flow), cancelling its REQUESTED/OFFERED bookings.
  4. Each CONFIRMED or IN_FULFILMENT booking → `ops_attention = CUSTODY_RESOLUTION` and `marketplace.booking.custody_resolution_required`. **Not cancelled.** v1.42 (custody specification OP-4): not when the trigger is a `DUES` restriction — live bookings are then left unflagged (steps 1–3 and the blocks on new requests, offers and publish still apply).
  - Each step re-reads the booking. If its state changed since enumeration (for example AAP became CONFIRMED by payment), it is handled by the rule for its new state.
  - Accept and request take the user row `FOR SHARE`, so an accept either commits before the restriction (and the cascade sees it) or fails with `ACCOUNT_RESTRICTED` (restricted; the response lists the open reasons) or `ACCOUNT_SUSPENDED` (suspended).
  - `GET /me` returns `restrictionReasons[]`: every open `idn_restriction` reason.
- **Pickup block (PD-26).** Pickup locks both users `FOR SHARE`. It fails with `PICKUP_BLOCKED_ACCOUNT` unless the traveler is ACTIVE with KYC VERIFIED and the sender is not SUSPENDED (a sender who is only RESTRICTED may still hand over). v1.42 (custody specification OP-4): a traveler whose **only** open restriction reason is `DUES` may still pick up a booking CONFIRMED before that restriction opened (`idn_v_user_status.dues_restricted_since` > `bkg_booking.confirmed_at`). Delivery and return handovers never check account status (BR-41).
- **Deletion (AUTH-006).** `backoffice.privacy.requestDeletion` calls every module's `deletionBlockers(userId)` and then `access.markPendingDeletion` (sets `deletion_requested_at`, `deletion_due_at = now + CFG-DELETION-GRACE-DAYS`). Open `idn_restriction` rows are kept.
  - **While PENDING_DELETION** a logged-in session stays valid but the guard allows only `/settings/privacy` (its reads), cancel deletion and log-out; every other user endpoint is refused with `FORBIDDEN`.
  - **Cancel deletion:** `DELETE /me/deletion`, allowed only while PENDING_DELETION and before `deletion_due_at`; otherwise `DELETION_NOT_PENDING`. It sets the account back to ACTIVE, or to RESTRICTED if `idn_restriction` rows are open, nulls `deletion_requested_at`/`deletion_due_at`, and writes an `idn_state_event` row.

### 8.2 network: trips, stops, capacity and route distance (TRIP-001..006, PD-18, PD-19, PD-24, PD-37)

- **Stops (PD-24).** A trip has ordered `rte_trip_stop(seq, place_id, sched_arrival, sched_departure, est_arrival, est_departure, halt_minutes, cum_distance_m, distance_source)`. The kind of stop comes from the place: `rte_place.type` (STATION | BUS_STAND | MEETING_POINT).
  - **Every stop has a scheduled departure.** Train: from the schedule. Bus and car: `sched_departure = sched_arrival + halt_minutes`, where the traveler enters the planned halt or wait at that stop (0 allowed for bus; car meeting points require at least `CFG-SHORT-HALT-WARN-MINUTES` so the counterparty can reach the car). The origin stop's arrival equals its departure. This gives every handover a defined sync deadline (§8.9).
  - Train: stops are the stations where the train is **scheduled to stop** (prefilled from the schedule, §8.14); stations passed without stopping are never stops.
  - Bus: stops from the bus-stand master list. Car: public meeting points per stop (D-19).
  - Every stop between origin and destination is usable for pickup and delivery, whatever the halt (no halt filter). `halt_minutes` is stored and shown.
- **Route distance (PD-37).** Computed when the trip is published (and recomputed if stops change before any booking):
  - Train: cumulative distance from the railway schedule (`TrainDataProvider.getSchedule`). `distance_source = SCHEDULE`.
  - Bus and car: road distance between each pair of consecutive stops from `RoutingProvider.distance(a, b, mode)`, cached in `rte_segment_distance(from_place, to_place, mode, distance_m, source, fetched_at)`. `distance_source = ROUTING`.
  - Fallback when a segment cannot be computed: the ops-maintained `rte_city_pair_distance` for the cities involved. `distance_source = CITY_PAIR_FALLBACK`, and the trip goes to the ops review queue (it may still be published): network emits `network.trip.distance_fallback` and backoffice opens a `ROUTE_DISTANCE_FALLBACK` review item.
  - Two consecutive stops in the same city have no city pair: the fallback is the geodesic distance between the two places × 1.3, also `CITY_PAIR_FALLBACK` and reviewed (network specification OP-17).
  - If neither exists (a city pair not set up), publishing fails with `ROUTE_NOT_SUPPORTED`.
  - The distance for a booking is `cum_distance_m[delivery stop] − cum_distance_m[pickup stop]`.
- **Capacity (PD-18).** `rte_trip_capacity(trip, size_class, slots_total, slots_used)` and one `rte_trip_weight(trip, weight_cap_g, weight_used_g)` per trip, counted for the whole trip.
- **Cash (PD-19).** `trv_traveler_profile.cash_opt_in`; `rte_trip.cash_enabled` defaults to the opt-in and can be switched per trip.
- **Edits (TRIP-003, PD-16; AUD2-023.2).** While no booking of the trip is ACCEPTED_AWAITING_PAYMENT, CONFIRMED or IN_FULFILMENT: any field; a material edit (stops, times, seat, capacity below reserved) system-cancels REQUESTED and OFFERED bookings (`TRIP_CHANGED`). Once any booking is in one of those states: only delay updates and capacity increases (`TRIP_LOCKED` otherwise); anything else needs TRIP-004 or support.
- **Overlap.** One traveler cannot have overlapping trips in PENDING_VERIFICATION, PUBLISHED, WITHDRAWN or IN_PROGRESS (exclusion constraint on **scheduled** times; AUD2-023.3).
- **Ticket proof (TRIP-002).** Upload → OCR (port) → name, date, number compared with the trip and the KYC legal name → auto-verify or ops queue.
- **Publish and onboarding switches (TRIP-001; §7.7).** Trip publish checks `SWITCH-MODE-<mode>` and, for a traveler who has never had a PUBLISHED trip, `SWITCH-TRAVELER-ONBOARDING`; creating a traveler profile, adding a vehicle and a first cash opt-in also check `SWITCH-TRAVELER-ONBOARDING`. Paused → `SERVICE_PAUSED`.

### 8.3 marketplace/matching: search, offers and alerts (MATCH-001..006, BOOK-001, BOOK-008, PD-14, PD-23, PD-25)

- **City-level search (PD-14).** A parcel has `origin_city_id` and `destination_city_id`. A trip matches when it has a stop A in the origin city and a stop B in the destination city with `A.seq < B.seq`. Each (trip, A, B) pair is a separate result showing the concrete stops, halt times and **its own price** (PD-37).
- **Filters (all must hold):**
  - trip PUBLISHED; switches ON for new bookings, the trip's mode, the parcel's payment method and the city pair
  - arrival at B (latest estimate where one exists, otherwise the schedule) inside the parcel's delivery window
  - departure from A (earlier of schedule and estimate) ≥ now + `CFG-BOOKING-CUTOFF`; for ONLINE parcels ≥ now + `CFG-BOOKING-CUTOFF` + `CFG-PAY-WINDOW` (BR-26; marketplace specification OP-16)
  - whole-trip capacity: a free slot of the size class and enough remaining weight
  - the mode allows the size class (`CFG-MODE-SIZE-CLASSES`, `CFG-MODE-WEIGHT-CAP`)
  - traveler ACTIVE, KYC VERIFIED, not the sender. (A traveler whose phone equals the recipient's phone is not excluded; FRAUD-001 raises a risk flag when the request or offer is created.)
  - cash: opt-in **and** trip cash switch **and** dues below `CFG-DUES-THROTTLE`
  - custody-cap headroom ≥ declared value (PD-10, PD-25)
  - traveler earning at this price ≥ `CFG-MIN-TRAVELER-EARNING`
- **Paused switches (§7.7; marketplace specification OP-17).** A switch that would hide every result of the request (`SWITCH-NEW-BOOKINGS`, the parcel's `SWITCH-PAY-*`, its `SWITCH-CITY-PAIR`; on the traveler view also the trip's `SWITCH-MODE-*`) is answered with `SERVICE_PAUSED` (`details.switchKey`); a switch that hides only some results omits them — a paused mode on the parcel view omits that mode's legs and lists it in `pausedModes[]`.
- **Short halt (PD-24).** If the halt at A or B is below `CFG-SHORT-HALT-WARN-MINUTES`, the result carries `short_halt = true`. The request (or the sender's acceptance of an offer) must include `short_halt_ack = true`, otherwise `SHORT_HALT_NOT_ACKNOWLEDGED`.
- **Read views used (each owned by its module):** `rte_v_matchable_stop`, `trv_v_cash_eligibility`, `ldg_v_party_dues`, `idn_v_user_status`, `kyc_v_kyc_status`, `bkg_v_traveler_exposure`, `rep_v_reputation`, and for the traveler view `shp_v_open_shipment` (marketplace specification OP-6). Cash dues are read through the `money` contract `dues.cashThrottled` (stub until P5-07). Capacity, public identity and windowed reliability come from the owning modules' batch contracts.
- **Ranking (MATCH-002):** earliest arrival, then reliability, then rating, then earliest published. Sender may re-sort by arrival, rating or price, lowest first (PD-50); `GET /shipments/{id}/matches?sort=arrival|rating|price`.
- **`assertStillMatches`:** the same rules run on locked rows at accept.
- **Traveler view (MATCH-006).** `GET /trips/{id}/open-parcels`: the reverse query (OPEN parcels whose cities match a stop pair of this trip and that pass every filter above). Shown (the same facts a traveler sees on a request, BOOK-002): size, weight, category, contents description, fragile flag, cities, concrete stops on this trip, delivery window, declared-value band, payment method, sender first name + initial + KYC badge + rating, "You earn ₹X". Never: sender full name or phone, recipient data.
- **Offers (BOOK-008, PD-23).** `POST /trips/{id}/offers {shipmentId, pickupStopId, deliveryStopId}` creates a booking with `initiator = TRAVELER`, state OFFERED and a persisted quote (§8.4). Limits: one live request or offer per (shipment, trip, pickup stop, delivery stop); at most `CFG-MAX-OPEN-OFFERS-PER-PARCEL` live offers per parcel (`OFFER_LIMIT_REACHED`), counted under the shipment lock. The sender accepts with the §7.3 transaction (actor = sender) or declines.
- **Requests (BOOK-001).** At most `CFG-MAX-CONCURRENT-REQUESTS` live requests per parcel (`MAX_REQUESTS_REACHED`), counted separately from offers.
- **Match alerts (MATCH-005, PD-23).**
  - On `network.trip.published` / `.capacity_increased`: job `matching.alert-senders(tripId)` finds OPEN parcels the trip matches.
  - On `shipments.shipment.published`: job `matching.alert-travelers(shipmentId)` finds PUBLISHED trips that match.
  - Each alert inserts `mtc_alert_log(user_id, shipment_id, trip_id, direction, sent_on)` with a unique key on (shipment, trip, direction), so a pair is alerted at most once each way. Skipped when the user already received `CFG-MATCH-ALERT-MAX-PER-DAY` alerts today. Emits `marketplace.match_alert.created`; comms sends it.
- **Reliability marks and threshold (RATE-002, BOOK-006).** A `rep_reliability_mark` (`TRAVELER_CANCELLED`, `TRAVELER_NO_SHOW`, `TRAVELER_MISSED`, `WITHDREW_AWAITING_PAYMENT`) is inserted in the flow that causes it (§8.8); delay outside the traveler's control creates none, and a mark may be voided (`voided_at`) by an ops correction. After the mark commits, marketplace counts the traveler's non-voided marks within `CFG-RELIABILITY-WINDOW-DAYS` in its own transaction (`idn_user` ranks before the booking, §7.2). If the count is ≥ `CFG-RELIABILITY-SUSPEND-THRESHOLD` and no `RELIABILITY` row is already open, it calls `access.restrict(travelerId, 'RELIABILITY', SYSTEM)` and emits `marketplace.reliability.threshold_reached`. Backoffice opens an `ops_review_item` of type `RELIABILITY_REVIEW` (`user_id` = the traveler). Its decision either lifts the restriction (`access.liftRestriction(travelerId, 'RELIABILITY', STAFF)`), keeps it, or suspends the account (`access.suspend`). Automatic restriction and ops review; only ops suspends.

### 8.4 shipments/pricing (PRICE-001..003, PD-15, PD-37, PD-44)

- **Pure function** `price(size_class, distance_m, payment_method, config_snapshot)` → `{band, P, C, G, E}` in integer paise, rounded half-up; cash methods round P up to ₹10. `C = max(P × CFG-COMMISSION-PCT, CFG-MIN-COMMISSION)`, `G = C × CFG-GST-RATE`, `E = P − C − G`.
- **Band** from `prc_distance_band`, price from `prc_price_table` (their current effective set). The config keys `CFG-DISTANCE-BANDS` and `PRICE_TABLE` are the source; the handler `shipments.sync-price-config` projects each change into a new effective set with its `config_version` (shipments specification OP-10).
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
| E5 | Payout planned for a person | traveler_earnings_payable Xt and sender_payable Xs, less Awo (the part E27 debits) | traveler_dues_receivable Dt; sender_dues_receivable Ds; tds_payable W; payout_clearing N | Payout run. `N = Xt + Xs − Dt − Ds − Awo − W ≥ 0`, where Xt and Xs are the payee's full payables in the run, Dt and Ds are dues not written off, and Awo is written-off dues netted in the run. Deductions take dues and tax from MERCHANT-funded items first, then ESCROW items (§8.7). E5 debits the payables by Xt + Xs − Awo; the remaining Awo is debited by E27 in its netting form against the same payable lines, so E5 and E27 together debit Xt + Xs and nothing is debited twice |
| E6 | Leg paid | payout_clearing N_leg | provider_escrow (ESCROW leg) or provider_merchant_balance (MERCHANT leg) | Leg → PAID |
| E6d | Escrow deductions released | provider_merchant_balance (De + We) | provider_escrow (De + We) | M5 confirmed |
| E7 | Leg failed | Exact reversal of that leg's lines of E5, **and** of the E15 lines funded by that leg's netting, **and** of the E27 lines (netting form) posted through that leg | — | Leg → FAILED; its items → ELIGIBLE; its dues lines restored (the leg's `ldg_dues_allocation` rows marked reversed); the DUES_FUNDED items funded or revived by its netting → VOID (they are still PENDING_WINDOW, never IN_PAYOUT); credits funded by its E15 return to their funding state before that run, and credits revived by its E27 return to LAPSED. Emits `money.dues.changed`. Any E23R / E25R deferred on this leg is re-checked afterwards and posted on the restored state once no deferral condition holds (E23R row) |
| E8 | Cash collected at pickup | traveler_dues_receivable (C + G) | commission_revenue C; gst_payable G | In the pickup transaction; creates a dues item |
| E9 | COD collected at delivery | traveler_dues_receivable (C + G) | commission_revenue C; gst_payable G | In the delivery transaction; creates a dues item |
| E10 | Online refund requested (full or partial) | customer_funds_held R | refunds_in_transit R | Refund REQUESTED |
| E11 | Refund succeeded | refunds_in_transit R | provider_escrow R (online) or provider_merchant_balance R (dues overpayment) | Refund SUCCEEDED |
| E12 | Online sender cancel with retention: refund R, retained K = P − R, traveler share S | customer_funds_held P | refunds_in_transit R; traveler_earnings_payable S; cancellation_fee_revenue (K − S) | Early cancel: R = P − fee, S = 0. Late, no-show, inspection refused: R = P × `CFG-SENDER-LATE-REFUND-PCT`, S = K × `CFG-TRAVELER-COMP-SHARE`. S is an ESCROW payable item, ELIGIBLE at once. Then M4 releases (K − S): Dr provider_merchant_balance / Cr provider_escrow |
| E13 | Sender fee as dues (cash booking; or sender fault after a provisional refund, PD-30), fee F, traveler share S | sender_dues_receivable F | cancellation_fee_revenue (F − S); traveler_earnings_contingent S | Creates a dues item and an OPEN contingent credit linked to it |
| E14 | Dues paid by link, amount A, owed O (dues not written off) | provider_merchant_balance A | dues_receivable min(A, O); refunds_in_transit (A − O) if A > O | Overpayment refunded automatically (M8 → E11). Written-off dues of either role are paid through E27, never E14; a payment covering both kinds is split by dues item (oldest first) |
| E15 | Contingent credit funded, amount s | traveler_earnings_contingent s | traveler_earnings_payable s | Same transaction as E14, E5 netting or compensation netting; MERCHANT payable item (DUES_FUNDED). Funded by a LINK payment (E14) → ELIGIBLE at once. Funded by a payout-leg netting allocation (E5) → PENDING_WINDOW until that leg is PAID or SETTLED_INTERNALLY, then ELIGIBLE; if the leg FAILS, E7 reverses this E15 and the item → VOID. Funded by a `COMPENSATION_NETTING` allocation → PENDING_WINDOW until the compensation decision is FINAL (`dsp_dispute.status = FINAL`), then ELIGIBLE; an appeal that reverses the compensation VOIDs the item and unfunds the credit, as E7 does (§8.11) |
| E17 | Compensation decided, traveler fault, X | compensation_expense X; traveler_dues_receivable X | sender_payable X; compensation_recovery X | Dispute decision; MERCHANT payable item for the sender |
| E20 | Cash price back (cash at pickup or COD, PD-46) (traveler fault or no fault) | commission_revenue C; gst_payable G; traveler_dues_receivable (P − C − G) | sender_payable P | Outcome decision. The traveler ends up owing all the cash collected |
| E21 | Traveler dues written off | bad_debt_expense | traveler_dues_receivable | Finance, two approvers, after `CFG-WRITEOFF-AFTER-DAYS`. Still outstanding until paid (PD-58); a later link payment or netting posts E27 with s = 0, never E14 |
| E22 | Reserve: owner funds it / top-up | bank_reserve / provider_merchant_balance | owner_funding / bank_reserve | Finance command |
| E23 | Missed-handover fee F, traveler share S | sender_dues_receivable F | missed_handover_fee_revenue (F − S); traveler_earnings_contingent S | Dues item + contingent credit |
| E24 | Unmatched provider money | provider_escrow or provider_merchant_balance | suspense | Reconciliation; cleared by finance command |
| E25 | Booking value owed by the sender as dues (COD outbound price, P; return-leg price, P_r) | sender_dues_receivable P | commission_revenue C; gst_payable G; traveler_earnings_contingent E | Carrying traveler's earning is contingent (BR-38). **COD outbound** (dues source `COD_OUTBOUND`): posted at COD refusal, or at the return or ABANDONED decision with sender or recipient fault for any other exception cause; idempotency key `e25:outbound:<bookingId>`, enforced by the partial unique `ldg_dues_item(booking_id) WHERE source = 'COD_OUTBOUND'`, so it is posted at most once per booking (§8.8). Return leg: dues source `RETURN_LEG` |
| E26 | Sender dues written off (PD-35), F with linked contingent S | bad_debt_expense (F − S); traveler_earnings_contingent S | sender_dues_receivable F | Contingent credits → LAPSED; traveler notified |
| E27 | Payment after write-off (written-off dues of either role: sender dues E26, traveler dues E21), A, reviving lapsed credits s (s = 0 for traveler dues, which have no linked credits) | **Link form:** provider_merchant_balance A. **Netting form** (payout run or compensation netting; no cash in): the payee's traveler_earnings_payable or sender_payable A, through the leg (the netted part of the payee's items, in place of part of payout_clearing) | bad_debt_recovery (A − s); traveler_earnings_payable s | Lapsed credits revived oldest first, each as a DUES_FUNDED MERCHANT payable item. Link form → ELIGIBLE at once. Netting form → PENDING_WINDOW until that leg is PAID or SETTLED_INTERNALLY (compensation netting: until the decision is FINAL); if the leg FAILS, E7 reverses these E27 lines (compensation netting: an appeal reversal of the decision does the same, §8.11), the items → VOID and the credits → LAPSED again. Each application is an `ldg_dues_allocation` row. Never posted through E14: the receivable was already cleared by E21 or E26 |
| E28 | Online earning reversed (traveler fault after E2) | traveler_earnings_pending E; commission_revenue C; gst_payable G | refunds_in_transit P | Price back to the sender (PD-33); payable item → VOID |
| E29 | Tax remitted | tds_payable or gst_payable | bank_operating | Finance command |
| E23R | Missed-handover fee reversed after a traveler-caused finding (PD-52), per dues item: fee F, traveler share S; paid part A (unpaid U = F − A); funded share s_f, unfunded s_u (S = s_f + s_u) | missed_handover_fee_revenue (F − S); traveler_earnings_contingent s_u; traveler_earnings_payable s_f if the share's payable item is not paid out (PENDING_WINDOW, ON_HOLD, ELIGIBLE → VOID) **or** traveler_dues_receivable s_f if it was paid out (PAID; a traveler dues item with source `PAID_SHARE_RECOVERY`) | sender_dues_receivable U; refunds_in_transit A_link (the part paid by link, refunded on that payment as a `FEE_REVERSAL` refund, M8); sender_payable A_net (the part settled by payout or compensation netting, paid to the sender's account as a `FEE_REVERSAL` MERCHANT payable item, ELIGIBLE); A = A_link + A_net | Ops command or traveler self-report (PD-52). **Deferred while netting is open:** the traveler-fault finding is recorded at once (the fee is no longer owed; the reliability mark and notifications happen now), but the E23R posting for a dues item is deferred while (a) it has an active `PAYOUT_LEG` allocation whose leg is not final (not PAID, SETTLED_INTERNALLY or FAILED), or (b) the funded share's payable item is IN_PAYOUT, or (c) it has an active `COMPENSATION_NETTING` allocation whose dispute is not FINAL. One dues item can be netted across both legs and a compensation netting, so on each leg result (`money.payout.leg_paid` / `.leg_failed`) and each compensation outcome (trust calls `marketplace.recheckDeferredReversals` when a dispute becomes FINAL or an appeal reverses it, §6.3 row 6) marketplace re-checks (a)–(c) for the deferred items concerned and posts E23R only when none holds (§7.5). Leg FAILED → E7 runs first (allocation reversed, netting-funded item VOID, or the IN_PAYOUT item back to ELIGIBLE), and E23R is computed on the restored state (A_net smaller; an ELIGIBLE share item → VOID). Leg PAID or SETTLED_INTERNALLY → E23R on the settled state (a share paid out → `PAID_SHARE_RECOVERY`). Compensation reversed by appeal → the appeal reversal runs first (allocation reversed, its DUES_FUNDED item VOID), then E23R on the restored state; compensation FINAL unreversed → E23R on the settled state. Nothing is reversed twice, and the sender is never refunded money that was not collected |
| E25R | Return-leg E25 reversed (fault corrected to the traveler, or parcel lost on the return trip); also the outbound COD E25, wherever it has been posted, when the final fault becomes the traveler's or no fault (C.8.1) | Exact reverse of the E25 it reverses (return-leg or COD outbound), using the same paid/unpaid split as E23R and deferred under the same conditions (a)–(c) as E23R | — | Ops decision, outcome decision, or the traveler-missed finding (PD-52) |
**Allocation rule (one rule everywhere; AUD2-007).** Money received against a person's dues (link payment, payout netting, compensation netting) is applied to that person's dues items **oldest first**. A contingent credit is funded **in proportion** to how much of its own linked dues item has been paid (rounded down to the paisa, with the remainder on full payment). Each application is an `ldg_dues_allocation` row (source `LINK`, `PAYOUT_LEG` or `COMPENSATION_NETTING`); an undo (E7) marks the row reversed. A write-off is not an allocation (it only sets `written_off_at`), so written-off dues stay outstanding until paid.

**Outstanding dues and `money.dues.changed`.** Outstanding per dues item = amount − paid − reversed; an item with `reversal_decided_at` set (a decided reversal waiting for a payout leg or a FINAL compensation decision, conditions (a)–(c) of E23R, AD-34) counts as zero for blocking, ageing, allocation and netting. Every posting that changes a person's outstanding dues — a new dues item, an allocation, a reversal (E23R, E25R, an upheld cash dispute, an appeal), an E7 restore — emits `money.dues.changed(personId)` in the same transaction (§8.6).

**Reversal journals (audit-2 M2).** E7, E23R and E25R keep their own rule codes. Any other compensating journal (an upheld cash dispute, an appeal reversal) uses the **rule code of the entry it reverses** and sets `reverses_entry_id` to that entry. There is no separate reversal rule code. A reversal never edits an earlier journal; a dues item's unpaid part cancelled by a reversal is recorded as `reversed_amount_paise`.

GST on fees and on gateway fees, revenue-recognition timing, TDS and the full table are reviewed by the CA (T-6) [EXTERNAL]. The structure does not change with the answers; rates and extra tax lines do.

#### 8.5.5 Ledger integrity

- `ldg_journal_entry` and `ldg_posting` are append-only: an `UPDATE`/`DELETE` trigger rejects changes; runtime roles have `INSERT`, `SELECT` only. A deferred constraint trigger enforces that each journal sums to zero.
- `ldg_party_balance(account_id, balance_paise, version)` is updated in the same transaction as each posting, locked last. The nightly `ledger.balance-proof` compares it with `SUM(postings)`; a difference is a P1 alert.
- **Property tests (§15):** journals balance; party balance = Σ postings; no payout below zero; contingent credits funded ≤ dues paid, **at all times** (items funded by E15 or revived by E27 through netting wait for their leg, or for a FINAL compensation decision, and E7 or the appeal reversal unfunds them, §8.7); for every terminal booking whose refunds and payouts are final, its `customer_funds_held` and escrow sub-ledgers are zero.

### 8.6 money/payments (PAY-001..005, PAY-008..010, PD-08, PD-31)

**Port `PaymentProvider`:** `createOrder(ref, amount, expiresAt)`, `fetchOrderByRef(ref)`, `fetchPayment(id)`, `refund(ref, paymentId, amount)`, `fetchRefundByRef(ref)`, `transferHeld(ref, destination, amount)`, `fetchTransferByRef(ref)`, `payout(ref, beneficiary, amount)`, `fetchPayoutByRef(ref)`, `createPaymentLink(ref, amount, expiresAt)`, `cancelPaymentLink(ref)`, `fetchPaymentLink(ref)`, `validateBeneficiary(details)`, `registerPayee(person, beneficiary)`, `fetchSettlementReport(date)`, `fetchPayoutReport(date)`, `verifyWebhook(raw, headers)`; plus `capabilities()` (`payeeRegistrationRequired`) and the pure `checkoutDescriptor(order, returnUrl)` → `{ kind: 'REDIRECT', url }` (hosted redirect checkout, no third-party script on our pages; v1.34, money specification §5.1, OP-1, OP-16). Adapters (v1.34, money specification OP-1): `fake` (local and CI only, served by `apps/fake-providers`) and the chosen vendor's adapter for sandbox and live [EXTERNAL OQ-19], added by its own task; until then `PAYMENT_ADAPTER` is empty outside local and CI and no payment provider is configured (every call answers unknown, the webhook route 404).

**Provider is the source of truth.** A webhook or poll only says which order to look at. Payments fetches the current status by reference and applies it with a conditional transition. Before marking SUCCEEDED, the **amount and order reference must match** the attempt. A mismatch creates an `AMOUNT_MISMATCH` reconciliation item, posts E24, and never confirms anything.

- One CREATED or PENDING attempt per booking (partial unique index; CREATED is included because the order is created after the attempt row commits, money specification OP-5). Provider order expiry = `payment_due_at`.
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
- A success the provider reports later on an earlier reference of the same refund is applied (FAILED → SUCCEEDED), once; a failure counts only for the current reference (v1.36, money specification §7.6).
- Any refund, payout leg or release instruction (§8.7) in UNKNOWN longer than `CFG-UNKNOWN-MONEY-ALERT-MINUTES` raises an alert.

**Webhooks.** Verify the signature → insert `pay_provider_event` and an outbox row in one transaction → 200. Database unavailable → 503 so the provider retries. `/api/v1/webhooks/*` is served on `api.<domain>`.

**Cash confirmation (PAY-003/004).** `pay_cash_confirmation(delivery, stage)` is unique per delivery and stage. It is recorded when the traveler taps "Cash received". E8 or E9 is posted in the pickup or delivery transaction (if pickup never happens, no debit exists). An upheld cash dispute sets `disputed_at` and posts a reversal journal with the rule code of the E8 or E9 it reverses and `reverses_entry_id` set (§8.5.4).

**Dues (PAY-009/010, PD-35, PD-58; AUD2-009).**
- **Cash throttle** (`CFG-DUES-THROTTLE`, unchanged) uses the traveler's cached dues (`ldg_v_party_dues`).
- **Sender block** (PAY-010): any unpaid sender dues, of any amount, block publishing parcels, requesting and accepting offers (`DUES_BLOCKED`). Written-off sender dues still block until paid (E27 on payment).
- **Account restriction (PD-58; handler `money.dues-policy`, AD-32).** The rule: a person's total outstanding dues across **both roles** (sender and traveler), including written-off dues of either role that are still unpaid, is ≥ `CFG-DUES-BLOCK`, **or** any unpaid dues item is older than `CFG-DUES-MAX-AGE-DAYS`.
  - `money.dues-policy` runs on money's own event `money.dues.changed`, emitted by every posting that changes a person's outstanding dues (new dues item, allocation, reversal, E7 restore; §8.5.4), and by the daily job `money.dues-age` for the age trigger.
  - Rule met → `access.restrict(userId, 'DUES', SYSTEM)` (downward call; idempotent). Rule not met → `access.liftRestriction(userId, 'DUES', SYSTEM)` (no-op when no `DUES` row is open). The `DUES` restriction therefore lifts automatically as soon as both conditions are false again, by payment, netting or reversal. Staff cannot lift it.
  - It runs in its own transaction after the posting commits (§7.2), reading `ldg_v_party_dues`.
  - `money.dues.paid` is consumed by comms only (v1.38, money specification OP-12: matching reads the cash throttle live).
  - A traveler's suspension after failed recovery (PD-10, §8.11) is a separate staff decision in the dispute, not produced by the `DUES` restriction.
- **One open payment link per person.** Creating a new link, or netting dues in a payout run, first cancels the open link at the provider (`cancelPaymentLink`) under the link lock. A link amount equals the dues owed at creation. If a cancelled or stale link is paid anyway, E14 posts the excess to `refunds_in_transit` and M8 refunds it.
- Sender dues older than `CFG-SENDER-DUES-WRITEOFF-DAYS` are listed daily for finance; write-off is a two-person command (E26). Written-off dues still block the sender and count for the account restriction until paid (E27 on payment).
- **Written-off traveler dues** (E21) are recovered the same way as written-off sender dues: by link payment or netting (payout or compensation), posted as E27 with revived share s = 0 (link form or netting form, §8.5.4). They are never posted through E14, because E21 already cleared the receivable. They count for the account restriction until paid.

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
| RETRIES_EXHAUSTED | A refund or release instruction failed on its last attempt (`CFG-REFUND-RETRIES`); created in the transaction that records the last failure, not by the daily run (money specification OP-6) | Hold the booking's payable items; finance |

Each item places a `RECONCILIATION` hold on the affected payable items.

**After a point-in-time restore:** re-fetch provider events and statuses since the restore point, re-apply them with the normal idempotent handlers, run reconciliation, and keep payouts paused (`SWITCH-PAYOUTS`) until no item is unexplained (§14.7).

### 8.7 money/payouts (PAY-006, PD-09, PD-32, PD-34; AUD2-002, AUD2-020)

- **Payable item** — one per credit owed to a person: online earning (E2/E3), compensation share (E12/E15), dues-funded earning (E15), sender compensation (E17), cash price back (E20) or a reversed fee settled by netting (E23R, `FEE_REVERSAL`). Fields: person, person role, source (`EARNING` | `COMP_SHARE` | `DUES_FUNDED` | `SENDER_COMPENSATION` | `CASH_REFUND` | `FEE_REVERSAL`), funding (`ESCROW` | `MERCHANT`), booking, amount, `eligible_at`, state, contingent credit (DUES_FUNDED). The leg link and this payout's split (netted, withheld, net) are on `pay_payout_item`, one row per payout of the item, so past statements never change.
  - States: `[*] → PENDING_WINDOW → ELIGIBLE → IN_PAYOUT → PAID`; `[*] → ELIGIBLE` for items with no waiting window (E12 share, E15 funded by a LINK payment, E23R `FEE_REVERSAL`, sender amounts under §8.8); `ON_HOLD` while any hold applies (BR-17); `VOID` from PENDING_WINDOW, ON_HOLD or ELIGIBLE when reversed (E28 outcome, E23R funded share, E7 for items funded or revived by that leg's netting, an appeal reversal for items funded by compensation netting); `IN_PAYOUT → ELIGIBLE` when its leg FAILS.
  - Online earnings become ELIGIBLE only through marketplace's completion (E3). There is no separate money window.
  - **Netting-funded items (AD-34).** A DUES_FUNDED item funded (E15) or revived (E27, netting form) by a payout-leg netting allocation is created PENDING_WINDOW and becomes ELIGIBLE only when that leg is PAID or SETTLED_INTERNALLY; if the leg FAILS, E7 reverses those E15 and E27 lines and the item → VOID (E15 credits return to their earlier funding state; E27-revived credits → LAPSED). An item funded by `COMPENSATION_NETTING` is PENDING_WINDOW until the compensation decision is FINAL; an appeal that reverses it VOIDs the item and unfunds the credit. So "contingent credits funded ≤ dues paid" holds at all times.
  - **E23R while a leg is open (AD-34).** If a dues item to be reversed by E23R (or E25R) has an active `PAYOUT_LEG` allocation whose leg is not final, or the funded share's item is IN_PAYOUT, or it has an active `COMPENSATION_NETTING` allocation whose dispute is not FINAL, the finding is recorded at once — the dues item gets `reversal_decided_at`, which takes it out of allocation, netting, dues age, `DUES_BLOCKED` and the PD-58 total, so the sender is never blocked for a fee no longer owed (`money.dues.changed` is emitted) — and the posting waits until none of these holds, re-checked on every leg result and compensation outcome: leg FAILED → E7 first, then E23R on the restored state (an ELIGIBLE item → VOID); leg PAID or SETTLED_INTERNALLY → E23R on the settled state (a share paid out becomes traveler dues, `PAID_SHARE_RECOVERY`); compensation reversed by appeal → the reversal first, then E23R on the restored state; compensation FINAL → E23R on the settled state (§8.5.4).
- **Hold** — `DISPUTE`, `RISK`, `RECONCILIATION`, `MANUAL`, `EARLY_DELIVERY`. Target: a booking's items or a whole person. Placed by marketplace, trust, backoffice or money itself; released only by resolution or an authorised command.
- **Daily run** (`SWITCH-PAYOUTS` must be ON). For each person with ELIGIBLE items, one pg-boss job with singleton key `payout:<personId>` (the payable-item partial unique index is the real guarantee). In one transaction:
  1. Lock ELIGIBLE items, check holds, beneficiary validity and the cooling periods (§8.1) under lock.
  2. Compute per item: dues netted and tax withheld. Order: the person's dues (as sender **and** as traveler, PD-34; written-off dues of either role are included and their lines post as E27 in its netting form, reviving the lapsed credits of written-off sender dues as PENDING_WINDOW items, PD-49; s = 0 for traveler dues) and withholding (§8.15) are taken from MERCHANT-funded items first, then ESCROW items. Online refunds are never part of a payout (PD-34).
  3. Create `pay_payout` (statement, state OPEN) and up to two `pay_payout_leg` rows (ESCROW, MERCHANT) with references `payout:<id>:ESCROW` and `payout:<id>:MERCHANT`. Plus, when ESCROW items carried deductions, a release instruction `release:<id>:DEDUCTIONS`.
  4. Items → IN_PAYOUT, each with a `pay_payout_item` row (leg, `active = true`, netted, withheld, net). Post E5 (and E27, netting form, for written-off dues netted), with `ldg_dues_allocation` rows (source `PAYOUT_LEG`) for the dues netted and E15 for the contingent credits they fund (netting-funded and netting-revived DUES_FUNDED items PENDING_WINDOW). Cancel any open dues link (§8.6).
  5. A leg with a net amount of 0 → SETTLED_INTERNALLY at once: no provider call; its items → PAID; the DUES_FUNDED items funded or revived by its netting → ELIGIBLE.
- After commit, legs and release instructions are submitted through the outbox.
- **Leg states:** `PLANNED → SUBMITTED → PAID | FAILED | UNKNOWN`; `UNKNOWN` resolved by `fetchTransferByRef` / `fetchPayoutByRef` as in §8.6.
  - PAID → E6; its items → PAID; the DUES_FUNDED items funded or revived by its netting → ELIGIBLE. Any E23R / E25R deferred on this leg is then re-checked by marketplace on `money.payout.leg_paid` and posted if no other deferral condition holds (§8.5.4).
  - FAILED → E7 for that leg only (its E5 lines, the E15 lines its netting funded and its netting-form E27 lines); its items → ELIGIBLE and their `pay_payout_item` rows `active = false`; the DUES_FUNDED items funded or revived by its netting → VOID (E27-revived credits → LAPSED again); its dues allocations marked reversed (dues restored, `money.dues.changed`). Any E23R / E25R deferred on this leg is then re-checked on `money.payout.leg_failed` and, if no other deferral condition holds, posted on the restored state. The other leg is unaffected, so nothing is paid twice.
  - The statement becomes COMPLETED when all legs are final and paid, PARTIALLY_FAILED otherwise.
- **Release instructions (M4, M5; AD-35).** Each escrow-to-merchant release is a `pay_release_instruction` row: `kind` `PLATFORM_SHARE` or `RETAINED` (ref `release:<bookingId>:<kind>`, from E3 and E12) or `DEDUCTIONS` (ref `release:<payoutId>:DEDUCTIONS`, from the payout run).
  - States: `PLANNED → SUBMITTED → DONE | FAILED | UNKNOWN`; `UNKNOWN → DONE | FAILED`; `FAILED → SUBMITTED` (retry, below).
  - Submitted through the outbox with `transferHeld(ref, …)` after the row commits. DONE posts E4 (platform share, retained fee) or E6d (deductions).
  - **UNKNOWN** (timeout or 5xx): resolved only by `fetchTransferByRef`. Found → apply its status. Not found ≥ 10 min after submission → resubmit with the **same** reference (vendor criterion 4).
  - **FAILED** (the provider confirms nothing moved): `FAILED → SUBMITTED` as a new attempt, `attempt_no + 1`, with ref `…:<attempt_no>`, up to `CFG-REFUND-RETRIES`. After the last retry the row stays FAILED (terminal) and goes to finance as a reconciliation item. Every reference used is kept in `pay_provider_call`.
  - Swept by `money.sweep-release-instructions` (§7.6); lock rank 14 after the payout rows (§7.2). An instruction in UNKNOWN longer than `CFG-UNKNOWN-MONEY-ALERT-MINUTES` raises the money UNKNOWN alert.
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
| Not collected by deadline; recipient refused; COD refused | IN_FULFILMENT | stays | EXCEPTION → RETURN_IN_TRANSIT (new return code pair). **Return plan (PD-53), started by ops:** `COLLECT_AT_DESTINATION` (the sender, in person, collects from the traveler at a public point at the traveler's final destination; no return-leg price) or `TRAVELER_RETURN_TRIP` (ops attaches the traveler's own published trip back; the traveler accepts; return trip capacity reserved; return-leg quote recorded on this booking). Neither possible → custody resolution. Custody stays with the original traveler. | **COD outbound price (COD bookings, sender/recipient fault, any exception cause):** E25 for the outbound price, posted at COD refusal, or at the return decision (ops starts the return plan) for any other cause, or at the ABANDONED outcome if no return was started; key `e25:outbound:<bookingId>`, so at most once per booking. Return-leg price (sender/recipient fault, `TRAVELER_RETURN_TRIP` only): E25 posted **once**, when the traveler accepts the return plan; the outcome table below shows totals, never a second posting | — |
| Traveler caused the miss (PD-52) | IN_FULFILMENT | stays | Cause set to `TRAVELER_MISSED` by the traveler's report or an ops command; delivery continues per HAND-008 (traveler redelivers at own cost) or returns with traveler fault | E23R (reverses the fee, refunding any part the sender already paid and recovering any traveler share already paid); E25R for any E25 already posted (the return-leg E25 and, for COD, the outbound E25). Deferred while a netting leg of the dues is open (§8.5.4) | Traveler |
| Returned | IN_FULFILMENT | CLOSED_RETURNED | RETURNED / CLOSED | Per outcome table below | Per fault |
| Lost | IN_FULFILMENT | CLOSED_LOST | LOST / CLOSED | Per outcome table below | Traveler if at fault |
| Abandoned (HAND-011) | IN_FULFILMENT | CLOSED_ABANDONED | ABANDONED / CLOSED | As RETURNED, sender fault; disposal per counsel-approved terms [EXTERNAL] | — |
| Delivered with damage claim | IN_FULFILMENT | COMPLETED after the dispute decision | EXCEPTION → DELIVERED, or DELIVERED | Per outcome table | Per decision |
| Delivered, window passed, no dispute | IN_FULFILMENT | COMPLETED | — | Online: E3 (+ M4 release). Cash/COD: nothing further | — |

**Outcome postings by fault (PD-33; PRD table C.8.1).**

| Outcome and fault | Online | Cash at pickup | COD |
|---|---|---|---|
| LOST, traveler fault | E10 full refund + E17 compensation | E20 + E17 | E17 (+ E25R if an outbound E25 was posted) |
| LOST, no fault established | E10 full refund | E20 | nothing (E25R if an outbound E25 was posted) |
| LOST/seized, sender fault | E2 (traveler earns) | nothing more (traveler kept the cash; E8 already posted) | E25 outbound as sender dues (key `e25:outbound:<bookingId>`; once) |
| Damage, traveler fault | E28 (earning reversed, price back) + E17 | E20 + E17 | E20 (the COD cash the recipient paid is paid back to the sender; the traveler owes it, PD-46) + E17 |
| Damage, sender fault or no fault | normal (E3) | normal | normal |
| RETURNED, sender/recipient fault | E2 for outbound (+ return-leg E25 already posted at return-plan acceptance, only for `TRAVELER_RETURN_TRIP`) | (return-leg E25 already posted, only for `TRAVELER_RETURN_TRIP`) | E25 outbound (posted at COD refusal, or at the return decision for other causes; once) (+ return-leg E25 as for online) |
| RETURNED, traveler fault | E10 full refund | E20 | nothing (E25R if an outbound E25 was posted) |
| ABANDONED | As RETURNED, sender fault | | |

The fault on LOST and damage is decided in a dispute (§8.11). The fault on RETURNED comes from the EXCEPTION cause (`RECIPIENT_MISSED`, `RECIPIENT_REFUSED` or `COD_REFUSED` = sender/recipient fault; `TRAVELER_MISSED` = traveler fault), and ops may correct it with a reason. Booking `dispute_window_ends_at` for a CLOSED_* booking = terminal time + `CFG-DISPUTE-WINDOW`; **traveler** earnings created by the outcome follow it. Amounts owed to the sender (compensation E17, cash price back E20) are ELIGIBLE as soon as the decision is final (PRD PAY-006, RV-04).

**COD outbound on return or abandonment (audit-1 F1).** For a **COD** booking whose return or ABANDONED outcome is decided with sender or recipient fault, for **any** exception cause (`RECIPIENT_MISSED`, `RECIPIENT_REFUSED`, `COD_REFUSED`), E25 for the outbound price is posted unless it was already posted for that booking (COD refusal posts it at the refusal). Idempotency key `e25:outbound:<bookingId>`, shared with the COD-refusal posting and enforced by the partial unique `ldg_dues_item(booking_id) WHERE source = 'COD_OUTBOUND'`. Dues source `COD_OUTBOUND`. The traveler's outbound earning is contingent on the sender paying (BR-38). Wherever an outbound COD E25 has been posted and the final fault becomes the traveler's or no fault (a fault correction, a traveler-caused miss, or a LOST or RETURNED outcome), E25R reverses it.

**Return plan (PD-53).** Fields on `bkg_booking`: `return_plan` (`COLLECT_AT_DESTINATION` | `TRAVELER_RETURN_TRIP`), `return_plan_status` (`PROPOSED` | `ACTIVE` | `DECLINED` | `EXPIRED` | `DONE`), `return_point_id` and `return_window_starts_at/ends_at` (collection), `return_trip_id`, `return_pickup_stop_id`, `return_delivery_stop_id`, `return_quote_id`, `return_plan_response_due_at`.
1. A needed return (collection deadline passed, recipient refused, COD refused) raises a "return needed" ops item; the delivery stays in EXCEPTION. When ops starts the return plan (the return decision) for a COD booking with sender or recipient fault, the outbound E25 is posted in the same transaction if not yet posted (above).
2. `COLLECT_AT_DESTINATION` (not allowed when the traveler is at fault): ops picks a public point and window (≤ `CFG-FINAL-DEST-COLLECTION-HOURS`); the plan is ACTIVE at once; delivery → RETURN_IN_TRANSIT; RETURN-stage codes are created; the sender is notified. Only the sender, in person, collects (no named collector in the pilot).
3. `TRAVELER_RETURN_TRIP`: ops attaches one of the traveler's PUBLISHED or IN_PROGRESS trips with a stop near the traveler's current location and a stop in the sender's city; plan PROPOSED with `return_plan_response_due_at = now + CFG-RETURN-PLAN-RESPONSE-HOURS`; the traveler is notified. **Accept** (`POST /deliveries/{id}/return-plan`) is allowed only while the return trip is PUBLISHED, IN_PROGRESS or WITHDRAWN (a restricted traveler must still bring the parcel back, BR-41) and its return pickup stop has not been departed, otherwise `RETURN_PLAN_EXPIRED`; it locks and reserves that trip's capacity, posts the return-leg E25 (sender/recipient fault only), plan ACTIVE, delivery → RETURN_IN_TRANSIT. **Decline** or timeout → DECLINED/EXPIRED and back to ops.
4. Capacity reserved for a return leg is released when the delivery is RETURNED, LOST or ABANDONED, or when the plan is replaced.
5. Not collected within the window, or nothing workable → custody resolution (DISP-005); ABANDONED rules apply after `CFG-ABANDON-DAYS`.
6. `return_plan_status` → DONE when the delivery becomes RETURNED, LOST or ABANDONED.

**CancellationReview** `(booking_id, raised_by, reason, evidence_ids, status OPEN|DECIDED, decision SENDER_FAULT|NO_FAULT, auto_closed, decided_by, decided_at, sla_ends_at)`. It appears in the ops queue. The booking stays CANCELLED_AT_PICKUP; the decision drives money only.

### 8.9 custody: handover, codes and offline (HAND-001..013, PD-11, PD-26..PD-29; AUD2-003, AUD2-013, AUD2-018)

**Stages and codes.** Each delivery has stages `PICKUP`, `DELIVERY` and, when needed, `RETURN`, in `cur_handover_stage(delivery_id, stage, round, seat_reveal_at, window_starts_at, sync_due_at, verified_at, claimed_at, attempts, locked_at, regenerated_count)`; a reopened delivery (PD-28) gets a new DELIVERY round. Each stage round has two 6-digit codes in `cur_handover_code(handover_stage_id, side, code_enc, code_hmac, ops_issued)`:
- **counterparty code:** shown to the sender (pickup, return) or the recipient (delivery); entered by the traveler
- **traveler code:** shown to the traveler; entered by the counterparty

Codes are stored AES-GCM encrypted (for display) plus HMAC (for verification); never plain text. A code is decrypted only for its authorised viewer through `custody.getCodeForDisplay(deliveryId, stage, viewer)`, and each call is logged. **Codes never appear in WhatsApp or SMS messages** (BR-42). Attempts are counted per stage across both codes (`cur_handover_stage.attempts`); at `CFG-HANDOVER-CODE-MAX-ATTEMPTS` entry locks (`locked_at`) and custody emits `custody.handover.locked_out` (ops alert, delivery monitor "exceptions"; v1.42, custody specification OP-23). The stage row is locked at rank 9 before its codes (§7.2), and attempt writes survive the 4xx rollback (§7.4).

**Verification (either phone; PD-11).** `marketplace.recordPickup | recordDelivery | recordReturn` accepts the traveler submitting the counterparty code, or the counterparty (sender, or recipient via the recipient session) submitting the traveler code. It checks the actor is the booked party and the stage's account rule (PD-26: pickup only), calls `custody.verifyCode` inside the transaction, and makes the transitions. Custody transfers on verification, not on photo upload (BR-29). **A correct submission for a stage that is already verified returns the original success** (idempotent), never `CODE_INVALID`.

**Handover window and sync deadline (PD-27).**
- `window_starts_at` = scheduled arrival at the stop (the handover's scheduled time, PD-27). Reports made before it apply immediately.
- `sync_due_at` = the later of scheduled and estimated departure from the stop + `CFG-HANDOVER-SYNC-MINUTES`, for every stage.
- **Pending-sync reports.** Between `window_starts_at` and `sync_due_at`, any report that would end or change the booking because of this handover (sender cancel, traveler cancel or no-show, sender no-show, recipient missed, trip cancel) is stored as `bkg_pending_report(booking, type, reporter, reported_at, apply_at = sync_due_at, status PENDING)`. The API returns `202 PENDING_SYNC`, and both parties see "We'll confirm after the handover check".
- `marketplace.sweep-pending-reports` at `apply_at`: if the stage is still unverified → apply the report through its normal flow (APPLIED); if it was verified → SUPERSEDED, both parties notified. Until P7-02/P7-03 build those flows, an unverified report stays PENDING and is re-checked hourly, and reports outside the window answer `CANCEL_NOT_ALLOWED` (v1.43, custody specification §7.1, §7.3, OP-10); `apply_at` follows the stage's `sync_due_at` when a delay moves it later. One PENDING report per booking and type; a repeat returns it.

**Offline queue.**
1. No network: the web app stores `{deliveryId, stage, code, claimed_at, idempotencyKey}` in **IndexedDB** and shows "Saved — will verify when you're back online". It never says the code is correct; nothing is verified on the device.
2. It retries on reconnect, on app open, and through Background Sync where the browser supports it. The entry is deleted when the server acknowledges it, or after 24 h.
3. The server verifies with the same attempt limits. Custody is recorded at server time; `claimed_at` is kept as evidence (a `claimed_at` later than server time is clamped to server time). If `verified_at − claimed_at > CFG-HANDOVER-SYNC-MINUTES`, the verification is flagged `LATE_SYNC` and custody emits `custody.delivery.sync_overdue` with `cause: LATE_VERIFICATION`, which opens the `HANDOVER_SYNC_OVERDUE` review item (v1.42, custody specification OP-23).
4. **Handover claims.** Either party may tap "Handed over — waiting for network". When that phone (or the other one) reaches the server, `cur_handover_claim(stage, claimed_by, claimed_at)` is recorded. It is not custody; it shows in the ops delivery monitor and in the parties' timelines.
5. A stage still unverified at `sync_due_at` raises an ops alert (`custody.sweep-sync`), unless it holds a pending-sync report (`cur_handover_stage.report_pending_at`, set and cleared by marketplace through `custody.noteStageReport` / `clearStageReport` in the report transactions; PRD HAND-004 "neither a verification nor a report"; v1.43, custody specification OP-11).

**Code regeneration (AUD-042, AUD2-023.7, HAND-004).** The counterparty can regenerate a stage's codes **only after that stage is locked out** (`locked_at` set), after re-authenticating by OTP, at most `CFG-CODE-REGEN-MAX` times per stage (`REGEN_LIMIT_REACHED`). Before a lockout the request fails with `REGENERATE_NOT_ALLOWED`. Ops can regenerate with a reason code (custody resolution, expired ops-issued code). Regeneration replaces both codes of the stage round, increments `regenerated_count`, resets attempts and the lock, and is audited; repeated lockouts raise a risk flag.

**Ops-issued delivery code (PD-29).** Only while the platform records a messaging incident (an open `plt_messaging_incident` row, opened by the §14.5 alert when health checks or delivery reports show WhatsApp failing, or by ops; closed by ops): `custody.issueOpsDeliveryCode(deliveryId, staff, reason=MESSAGING_OUTAGE)`. Ops verifies the recipient on a masked call, reads them a single-use code valid `CFG-OPS-CODE-TTL-MINUTES`, and the recipient gives it to the traveler. Ops role, reason and audit are required, and it counts toward the stage's attempt budget.

**Plausibility (AUD2-013).**
- Delivery verified earlier than `expected_arrival_at − CFG-DELIVERY-EARLY-TOLERANCE` (train: running-status estimate) → accepted, flagged `EARLY_DELIVERY`; custody emits `custody.delivery.early_delivered` and backoffice opens an `EARLY_DELIVERY` review item (§6.3 row 15). Online: an `EARLY_DELIVERY` hold on that booking's payable items. Cash and COD: a `RISK` hold on the traveler's payouts until review. The hold is released only by the ops review decision (no-issue or after the follow-up action); the review has SLA `CFG-DISPUTE-SLA-DAYS` and appears in the delivery monitor.
- Evidence times are server receipt times. Browser location is never evidence.
- Recipient screens say "Never share your code by phone".

**Reopen custody (PD-28).** `trust.reopenCustody(disputeId)` (two-person) → `marketplace.reopenDelivery`: delivery DELIVERED → EXCEPTION (`CUSTODY_DISPUTED`), shipment CLOSED → IN_DELIVERY; the booking must still be IN_FULFILMENT (disputes are only possible inside the window). The parcel then follows the normal exception paths (resume, return, lost).

**Seat reveal and approach (HAND-001/002).** `seat_reveal_at` is set **per stage** (`cur_handover_stage.seat_reveal_at` = that stage's stop time − `CFG-SEAT-REVEAL-LEAD`), because pickup, delivery and return each reveal before their own stop. **Car trips** (v1.41, custody specification §4.2, OP-27): `seat_reveal_at` = the confirmation time, because the meeting point is shown after confirmation (HAND-001). A delay never postpones a reveal. Coach and seat come from network `trips.revealSeat` (logged `SEAT_REVEAL` in `rte_sensitive_access`), called by custody only after `custody.sweep-reveal` set the stage's `seat_revealed_at` (v1.44, custody specification §8.1); neither the event nor any message carries them. Approach taps ("30 min away", "Arrived") are recorded once per kind and stage round; the sync and overdue alerts once per stage round and per delivery (`sync_alerted_at`, `overdue_alerted_at`), so a re-run or a second worker never repeats a message or a review item. Live location (D-14; website phase per PD-57: shared only while the handover page is open and only in the final window; continuous final-stretch sharing starts with the Phase 2 app) is relayed to the counterparty only, **never stored**, and stops at handover. **Relay mechanism (AD-30):** `PUT …/location` publishes the coordinates with Postgres `NOTIFY` on a per-delivery channel; every API instance holds one dedicated `LISTEN` connection and keeps only the latest position per delivery and party in memory for at most 2 minutes; `GET …/location` reads that memory. Nothing is written to any table, log or backup; a restarted instance simply waits for the next update (clients send every ~15 s). Accepted only during the final approach of a stage that is not yet verified, and from the Travel Partner only on bus and car trips (HAND-002). `pg_notify` payloads must never appear in statement logs (log level excludes statement text for this channel).

**Overdue (HAND-013).** Alerts only.

### 8.10 custody: evidence (HAND-003, HAND-007)

1. The browser captures with `getUserMedia` (D-16), re-encodes on a canvas to ≤ `CFG-PHOTO-MAX-KB`, and computes SHA-256 with SubtleCrypto.
2. `POST /deliveries/{id}/evidence` checks authorisation and stage, creates `cur_evidence(PENDING, due_at)`, and returns a signed upload URL (`evidence/{deliveryId}/{evidenceId}`). (v1.45, custody OP-12) A handover stage's slot is opened at verification, due `verified_at + CFG-UPLOAD-RETRY-MINUTES`; the upload request reuses it.
3. `POST …/evidence/{id}/complete`: the server reads the object, checks checksum and size, records `uploaded_at` (server time), sets STORED, and emits `custody.evidence.stored` → `files.replicate` copies it to the S3 replica (versioned, Object Lock governance mode). (v1.45) The replication is triggered by the kernel's `platform.file.verified`, emitted in the same transaction (`files.scheduleReplication`). A photo carrying embedded EXIF/XMP metadata is refused (`CHECKSUM_MISMATCH`, reason `METADATA`): the canvas re-encode writes none, and originals are never rewritten.
4. The packing-gap check (`CFG-PACKING-MAX-GAP-MINUTES`) uses server times; a gap emits `custody.delivery.packing_gap` and backoffice opens a `PACKING_GAP` review item (§6.3 row 15).
5. Reads: authorisation, then a signed URL valid ≤ 5 min. Staff reads need a reason and are logged in `cur_evidence_access` (BR-15).
6. `files.integrity-sweep` re-hashes a daily rolling sample plus every object under dispute or legal hold. A mismatch is recorded as an integrity failure, and the replica copy is used. (v1.45) Until disputes exist (P8), custody uses deliveries in EXCEPTION as its "open case" set (custody specification §9.5).
7. Export: originals, metadata and a manifest signed with an asymmetric key (format: ZIP + JSON manifest + detached signature). (v1.45, custody OP-13) The key is behind the kernel signing port (`crypto.sign`, platform specification §7.1): a local Ed25519 key (`EVIDENCE_EXPORT_SIGNING_KEY`) now, and a managed key service can replace it without changing callers. The ZIP is uncompressed (originals byte-identical), `manifest.json` is canonical JSON, `manifest.sig` a detached Ed25519 signature over its exact bytes, and `PUBLIC_KEY.txt` carries the key id and public key. Verification: `evidence:verify` (custody specification §9.6).

The in-page camera is a client-side control; photos are user-supplied evidence (§10.7).

### 8.11 trust: disputes, compensation, custody resolution, fraud (DISP-001..005, FRAUD-001/002, PD-10, PD-43)

- **Raise (DISP-001):** in one transaction, insert the dispute, call `marketplace.markDisputeOpened(booking)` (locks the booking) and `money.placeHold(DISPUTE, booking)`. Raised by the sender or traveler, by the recipient through `/recipient/{token}/report`, or by support or ops on a user's behalf (`raised_by_type = STAFF`, PRD §3.5).
- **Lost-parcel claims (DISP-001).** A `NOT_DELIVERED` dispute is accepted only after the booking's delivery deadline + `CFG-LOST-CLAIM-GRACE`; earlier → `LOST_CLAIM_TOO_EARLY` (the response carries the time from which it can be reported). For a recipient's `POST /recipient/{token}/report`, custody makes this check synchronously (delivery deadline + `CFG-LOST-CLAIM-GRACE`) before it emits `custody.recipient.report_submitted`. The **delivery deadline** is `cur_delivery.expected_arrival_at` at the time of the report: the latest estimated arrival at the delivery stop, never earlier than the scheduled one (custody specification OP-9, v1.46).
- **Decide (DISP-002):** `dsp_compensation_decision` records fault (`TRAVELER`, `SENDER`, `NO_FAULT`), outcome, amount (≤ declared value), reason codes and decider. In the same transaction trust calls `marketplace.applyOutcome(booking, decision)`, which applies §8.8, releases or keeps holds, and calls `marketplace.markDisputeClosed`.
- **Appeal (DISP-004, DEC-057 adopted):** one appeal per party (sender and traveler) within `CFG-APPEAL-WINDOW-DAYS` of the first decision, each decided by a senior admin who did not make the original decision. A reversal posts compensating journals with the rule code of each entry it reverses and `reverses_entry_id` set (§8.5.4); nothing is edited. DUES_FUNDED items funded by that decision's compensation netting (PENDING_WINDOW until the dispute is FINAL) are VOIDed and their credits unfunded, as E7 does; credits revived by that compensation netting through E27 (netting form) have those E27 lines reversed, their items VOIDed and the credits go back to LAPSED; a decision that becomes FINAL unreversed makes them ELIGIBLE. Any E23R / E25R deferred on that compensation netting is then re-checked through trust's call to `marketplace.recheckDeferredReversals` (§6.3 row 6, §8.5.4).
- **Dispute finality.** OPEN → IN_REVIEW → DECIDED; DECIDED → APPEALED when a party appeals (each party once, within `CFG-APPEAL-WINDOW-DAYS` of the first decision); the appeal decision returns it to DECIDED with the new outcome only when no other appeal on the dispute is OPEN (otherwise it stays APPEALED until that appeal is decided too) (a reversal posts as above and emits `trust.dispute.reversed`). `dsp_dispute.appeal_window_ends_at` = first `decided_at` + `CFG-APPEAL-WINDOW-DAYS`, never restarted. DECIDED → FINAL by `trust.sweep-dispute-final` once `appeal_window_ends_at` has passed and no appeal is pending. In the FINAL transaction trust calls `money.finaliseCompensationNetting(disputeId)` (its PENDING_WINDOW DUES_FUNDED items, E15- or E27-funded, → ELIGIBLE) and emits `trust.dispute.final`; no appeal is possible after FINAL. An appeal of an account action points at the `idn_restriction` id, or the `idn_state_event` id of a suspension (§8.1).
- **Reopen custody (PD-28):** `trust.reopenCustody(disputeId)` ✋ (§8.9).
- **Custody resolution (DISP-005):** a case opened from `marketplace.booking.custody_resolution_required` or by ops. Ops acts only through handover commands (regenerate codes, change the delivery stop, start a return). No state is forced without a verified handover.
- **Exposure (PD-10):** the custody cap at accept; a second claim between the same sender–traveler pair within `CFG-PAIR-CLAIM-WINDOW-DAYS` triggers review; claims above a per-traveler total trigger review (`TRAVELER_CLAIM_TOTAL`, below); traveler recovery dues still unpaid after `CFG-WRITEOFF-AFTER-DAYS` are written off (E21) and stay recoverable by link payment or netting, posted as E27 with s = 0 (§8.6). Suspending the traveler after failed recovery is a separate staff decision in the dispute (not produced by the `DUES` restriction, §8.6); only a senior admin reinstates.
- **Fraud (FRAUD-001/002):** rules run as event handlers and nightly queries over read contracts. High severity → `access.restrict(userId, 'RISK', SYSTEM)` and `money.placeHold(RISK, person)`.
  - **`TRAVELER_CLAIM_TOTAL` (PD-10).** Raises an `frd_risk_flag` (subject `USER`, the traveler) when the sum of `claim_amount_paise` of disputes raised against the traveler within `CFG-RELIABILITY-WINDOW-DAYS` is ≥ `CFG-TRAVELER-CLAIM-TOTAL`. Runs on `trust.dispute.*` (raise). The pair-claim rule stays.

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
- Channels: WhatsApp (opt-in, approved templates) and on-screen notifications; no SMS (PD-59). Retries `CFG-NOTIF-RETRIES`, then dead letter with an ops alert, critical events included. Templates in English and Hindi; their Meta template names are stored in `ntf_template.provider_template_id`, seeded by migration, the same names on each environment's WhatsApp Business Account (v1.14, comms specification OP-6).
- Masked calling: a session opens when a booking is CONFIRMED (sender ↔ traveler, recipient ↔ traveler) and closes `CFG-MASKED-CALL-WINDOW-HOURS` after the delivery is terminal.
- Timeline (TRACK-001): built from events into `trk_timeline_event`, shown to the parties.
- Analytics (NFR-OBS-03): `trk_analytics_event(event_name, actor_pseudo = HMAC(user_id), entity refs, properties without free text, occurred_at)`. Reports by SQL views and CSV.

### 8.14 network: train data and routing (INT-06, INT-07)

- `TrainDataProvider`: `getSchedule(trainNo, date)` → stops with scheduled times, halt minutes and cumulative km (prefills TRIP-001); `getRunningStatus(trainNo, date)` → estimates.
- The worker polls running status per (train, date) for every PUBLISHED, WITHDRAWN or IN_PROGRESS train trip, starting about 3 h before first departure (network cannot read bookings; if the vendor's quota needs it, polling is narrowed later to trips with a live booking — network specification OP-10). Updates go to `rte_trip_stop.est_*` and emit `network.trip.delay_reported`. If the provider is down, ETAs are hidden and users rely on traveler taps.
- `RoutingProvider.distance(a, b, mode)`: cached forever per (place pair, mode) in `rte_segment_distance`; ops can override a row with a reason.
- Vendors [EXTERNAL OQ-19].

### 8.15 money: tax withholding hook

- `WithholdingPolicy(person, financial_year, item)` → W in paise. It is a pure function; while `CFG-TDS-ENABLED = false` it returns 0.
- `pay_person_fy_gross(person, fy, gross_paise)` is updated by marketplace calls at every earning event (online delivery, cash pickup, COD delivery, outcomes), so thresholds can be applied without reading marketplace data. v1.42 (custody specification OP-6): the amount added is the traveler's earning E of the event (the CA confirms before Stage P; if the CA chooses the price P instead, the column is recomputed from the ledger); the FY comes from the server verification time in IST (`2026-27` = 1 Apr 2026–31 Mar 2027); the row is upserted at rank 17.5 inside the posting transaction (after contingent credits, before party balances, §7.2), exactly once, from the winning stage transition. P6-03 writes the cash pickup, online delivery and COD delivery events; outcomes follow in P7.
- Rules, rates and PAN requirements come from the CA [EXTERNAL]; the data needed is already captured.

---

## 9. API design

### 9.1 Conventions

- REST under `/api/v1`; OpenAPI generated from the Zod contracts and served in non-production only.
- Commands are explicit actions (`POST /bookings/{id}/accept`), not generic PATCHes of state.
- Errors: problem+json with a stable `code` from `packages/contracts`. Body: `type` (`urn:goparcel:problem:<CODE>`), `title`, `status`, `code`, `requestId`, and for validation errors `errors[]` with each field's path and rule only (never the submitted value). Domain modules add their own codes; the kernel codes are:

  | Code | Status | When |
  |---|---|---|
  | `VALIDATION_FAILED` | 400 | request body, query or path fails its Zod contract; malformed JSON |
  | `IDEMPOTENCY_KEY_REQUIRED` | 400 | a mutation without a valid `Idempotency-Key` (§7.4) |
  | `UNAUTHENTICATED` | 401 | no valid actor |
  | `FORBIDDEN` | 403 | role or ownership check fails |
  | `NOT_FOUND` | 404 | unknown route, or an entity the actor may not see (existence is never revealed) |
  | `IDEMPOTENCY_KEY_REUSED` | 409 | same key, different request (§7.4) |
  | `SERVICE_PAUSED` | 409 | a kill switch is off (§7.7) |
  | `APPROVAL_REQUIRED` | 202 | a two-person action waits for the second approver |
  | `RATE_LIMITED` | 429 | rate limit hit; `Retry-After` is set |
  | `INTERNAL_ERROR` | 500 | anything unexpected; no detail is returned |
  | `SERVICE_UNAVAILABLE` | 503 | database unreachable or busy (lock or statement timeout), readiness failing |

  Access codes for the one-time codes and sessions (access specification §12, OP-3); further access codes are added with the tasks that raise them:

  | Code | Status | When |
  |---|---|---|
  | `OTP_INVALID` | 401 | wrong code (safe extra `attemptsLeft`), unknown or superseded challenge |
  | `OTP_EXPIRED` | 401 | correct code after the challenge expired |
  | `OTP_LOCKED` | 401 | the challenge reached its attempt limit |
  | `OTP_ALREADY_USED` | 409 | the challenge was already consumed (AUTH-002) |
  | `OTP_NOT_SENT` | 503 | the WhatsApp send failed at once (AUTH-001); safe extra `resendAfterSeconds` |
  | `ACCOUNT_SUSPENDED` | 403 | a SUSPENDED user on a route that does not serve that status (access specification §11.3), and the use-case checks of §7.3 |
  | `TOTP_INVALID` | 401 | staff sign-in or TOTP enrolment: a wrong, missing or replayed authenticator code (access specification §6.1); the one-time code is not consumed, one attempt is counted |
  | `STATE_CONFLICT` | 409 | a staff command that does not fit the current state (safe extra `currentStatus`): a phone number already used by a staff account, a role already held or not held, a disabled staff member, a removal that would leave fewer than two senior administrators; and a KYC command on a record or attempt in the wrong state (`access.requireReverify` from a status other than VERIFIED, a result for a finished attempt, a re-match without a face reference; access specification §8) |
  | `KYC_UNAVAILABLE` | 503 | the KYC provider cannot be reached (KYC-001); nothing changes and the user may retry (access specification §8.2) |
  | `KYC_SESSION_NOT_ALLOWED` | 409 | `POST /kyc/sessions` from a KYC status that does not allow a new session (IN_REVIEW, VERIFIED, REJECTED with no retries left); safe extras `kycStatus`, `retriesLeft` (access specification §8.2) |
  | `SELFIE_MISMATCH` | 403 | the selfie re-match of a recycled number, a recovery or a phone change did not match (AUTH-004, §8.1); nothing changes and `access.recovery.rematch_failed` is emitted (access specification §9) |
  | `PHONE_IN_USE` | 409 | recovery or phone change: the new number belongs to another account; answered after the new number's code, never at the request (access specification §9.3, OP-10) |
  | `ACCOUNT_RESTRICTED` | 403 | `access.requireActive` on a RESTRICTED account (publish, request, offer, accept; AUTH-005, §8.1); safe extra `restrictionReasons` (every open reason, `DUES` first, then `RELIABILITY`, then the others) (access specification §10) |
  | `RESTRICTION_NOT_LIFTABLE` | 409 | a staff lift of a `DUES` restriction: only the system lifts it (PD-58; access specification §3.2, §10) |

  Network codes (network specification OP-1); further network codes are added with the tasks that raise them:

  | Code | Status | When |
  |---|---|---|
  | `ROUTE_NOT_SUPPORTED` | 409 | trip publish: a segment has neither a computed distance nor a city-pair distance (§8.2) |
  | `TICKET_REQUIRED` | 409 | train or bus trip publish without a completed ticket upload (TRIP-001 AC 1) (v1.17) |
  | `TRIP_TOO_SOON` | 409 | trip publish: first departure sooner than `CFG-TRIP-MIN-LEAD` (v1.17) |
  | `TRIP_LOCKED` | 409 | trip edit with a live booking other than a capacity increase or a delay (TRIP-003, §8.2) (v1.17) |
  | `TRIP_OVERLAP` | 409 | trip publish or edit: the scheduled times overlap another submitted trip of the traveler (§11.4) (v1.17) |
  | `VEHICLE_INSURANCE_EXPIRED` | 409 | car trip publish: the vehicle insurance is not valid on every date of the trip (KYC-005, network specification OP-13) (v1.17) |
  | `KYC_REQUIRED` | 403 | publish without KYC VERIFIED (KYC-001 AC 1); safe extra `kycStatus` (v1.17) |
  | `CANCEL_NOT_ALLOWED` | 409 | trip cancel from a status that does not allow it (TRIP-004 step 5) (v1.17) |
  | `TRAVEL_SETUP_REQUIRED` | 409 | trip or vehicle creation before the Travel Partner profile with the rules accepted (network specification OP-24) (v1.17) |

  Shipments codes (shipments specification §10, OP-7; v1.19). Parcel publish also raises `KYC_REQUIRED` (403, `kycStatus`), parcel cancel `CANCEL_NOT_ALLOWED` (409, `currentStatus`) and parcel edits `STATE_CONFLICT`, with the statuses above:

  | Code | Status | When |
  |---|---|---|
  | `DECLARED_VALUE_ABOVE_CAP` | 400 | parcel autosave or publish: the declared value is above `CFG-DECLARED-VALUE-CAP` (SHIP-002 AC 1); safe extra `capPaise` and the field path `declaredValuePaise` in `errors` (v1.19) |
  | `DUES_BLOCKED` | 403 | any unpaid sender dues (PAY-010, PD-58): parcel publish (checked before the account and KYC checks, §7.3), and from P4 request and accept offer (v1.19) |
  | `QUOTE_UNAVAILABLE` | 409 | `shipments.pricing.createQuote` cannot price the leg: no band or price, pricing config not set, or the traveler would earn less than `CFG-MIN-TRAVELER-EARNING` (PRICE-002, §8.4); safe extra `reason`; marketplace maps it for its callers from P4 (v1.20) |

  Marketplace codes (marketplace specification §14, OP-2; v1.26). Request, offer and accept also raise `DUES_BLOCKED`, `KYC_REQUIRED`, `ACCOUNT_RESTRICTED`, `ACCOUNT_SUSPENDED`, `SERVICE_PAUSED` (safe extra `switchKey`), `QUOTE_UNAVAILABLE` (marketplace maps `BELOW_MIN_EARNING` to `NO_LONGER_MATCHES` and passes the other reasons through), `CAPACITY_UNAVAILABLE`, `CANCEL_NOT_ALLOWED` and `STATE_CONFLICT` with the statuses above; a second live request or offer on the same (shipment, trip, pickup stop, delivery stop) is `STATE_CONFLICT` with safe extras `currentStatus` and `bookingId` (OP-13):

  | Code | Status | When |
  |---|---|---|
  | `MAX_REQUESTS_REACHED` | 409 | request: the parcel already has `CFG-MAX-CONCURRENT-REQUESTS` live requests (BOOK-001 AC 1); safe extra `max` (v1.26) |
  | `OFFER_LIMIT_REACHED` | 409 | offer: the parcel already has `CFG-MAX-OPEN-OFFERS-PER-PARCEL` live offers (BOOK-008 AC 1); safe extra `max` (v1.26) |
  | `SHORT_HALT_NOT_ACKNOWLEDGED` | 400 | request, or the sender's accept of an offer, on a short-halt leg without `shortHaltAck: true` (PD-24); field path `shortHaltAck` in `errors` (v1.26) |
  | `NO_LONGER_MATCHES` | 409 | request, offer or accept: the leg fails a matching rule on the locked rows, the traveler would earn less than the minimum, or the quote differs from the price the sender saw; safe extra `reason` (`RULE`, `PRICE_CHANGED`; OP-13) (v1.26) |
  | `ALREADY_BOOKED` | 409 | accept: another booking already holds the parcel (BOOK-002 AC 1, BR-07) (v1.26) |
  | `JOURNEY_TOO_SOON` | 409 | accept (and request and offer of an ONLINE parcel, marketplace specification OP-16): departure from the pickup stop is closer than the time guard of §7.3 (BR-26, PD-01) (v1.26) |
  | `CUSTODY_CAP_REACHED` | 409 | offer or accept: the traveler's custody cap has no headroom for the parcel's declared value (PD-10, PD-25) (v1.26) |
  | `REQUEST_EXPIRED` | 409 | accept or reject after `request_expires_at`, before the sweeper has run (BOOK-004) (v1.26) |
  Money codes (money specification §16, OP-2; v1.35). `BENEFICIARY_INVALID` (409) and `NO_DUES_OWED` (409) join with the tasks that raise them (P5-08, P5-07; `NO_DUES_OWED` joined in v1.38, `BENEFICIARY_INVALID` in v1.39):

  | Code | Status | When |
  |---|---|---|
  | `PAYMENT_WINDOW_CLOSED` | 409 | checkout (`POST /bookings/{id}/payments`) of a booking past `payment_due_at` or PAYMENT_EXPIRED (PAY-001, BOOK-004) (v1.35) |
  | `PAYMENT_UNAVAILABLE` | 503 | checkout (later dues link, beneficiary verify): the payment provider could not be reached and nothing is known to have been created; safe extra `retryAfterSeconds`; the window does not extend (v1.35) |
  | `NO_DUES_OWED` | 409 | dues link (`POST /me/dues/payment-link`): the person's outstanding dues are 0 (PAY-009) (v1.38) |
  | `BENEFICIARY_INVALID` | 409 | beneficiary verify (`POST /me/beneficiaries/{id}/verify`): the provider rejected the payout account, which is FAILED; safe extra `reason` (`ACCOUNT_INVALID`, `ACCOUNT_CLOSED`, `UNSUPPORTED`) (KYC-004) (v1.39) |

  Custody codes (custody specification §15, OP-2; v1.41, v1.42). `CHECKSUM_MISMATCH` (422, P6-06) and `LOST_CLAIM_TOO_EARLY` (409, P6-07/P8) join with the tasks that raise them:

  | Code | Status | When |
  |---|---|---|
  | `REGENERATE_NOT_ALLOWED` | 409 | code regenerate (`POST /deliveries/{id}/codes/{stage}/regenerate`) of a stage round that is not locked out (HAND-004, §8.9); no OTP is sent (v1.41) |
  | `REGEN_LIMIT_REACHED` | 409 | code regenerate of a stage round already regenerated `CFG-CODE-REGEN-MAX` times (v1.41) |
  | `CODE_INVALID` | 422 | handover submissions (`POST /deliveries/{id}/pickup` \| `/deliver` \| `/return-handover`): wrong code; safe extra `attemptsLeft`; the attempt counts after the 4xx rollback (§7.4, §8.9) (v1.42) |
  | `CODE_LOCKED` | 423 | handover submissions for a stage round locked out at `CFG-HANDOVER-CODE-MAX-ATTEMPTS`; safe extra `regenerationsLeft` (v1.42) |
  | `PICKUP_BLOCKED_ACCOUNT` | 403 | pickup: the traveler is not ACTIVE with KYC VERIFIED (except the `DUES`-only case of §8.1, custody specification OP-4) or the sender is SUSPENDED (PD-26); never lists the other party's reasons (v1.42) |
  | `CASH_NOT_CONFIRMED` | 409 | pickup or delivery of a `CASH_PICKUP` / `COD` booking before the traveler's "Cash received" tap (`POST /deliveries/{id}/cash-received`); checked before the code, so no attempt is used (custody specification OP-3) (v1.42) |
  | `LOST_CLAIM_TOO_EARLY` | 409 | recipient report (`POST /recipient/{token}/report`) of type `NOT_DELIVERED` before the delivery deadline + `CFG-LOST-CLAIM-GRACE` (§8.11); nothing is stored; safe extra `reportableFrom` (v1.46, P6-07) |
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
8. Resolution (v1.46, P6-07): `@Recipient()` routes are resolved by the kernel authz guard through the port `RecipientResolver`, implemented by custody (SHA-256 lookup, the per-IP limit taken before the lookup even for a malformed token); an unknown, expired or malformed token is the same `404 NOT_FOUND` (the page view answers `200 { state: 'UNAVAILABLE' }` instead). The actor is `RECIPIENT` with the delivery id. The session cookie is `gp_rs`: a 256-bit secret sent only in `Set-Cookie` (never in a body, so the idempotency store never holds it), stored as `blindIndex('RECIPIENT_SESSION', secret)`; a session counts only while the link is live. Several devices may hold sessions for one delivery. The session check runs before the idempotency interceptor, so a `401` is never stored.
7. During a dual messaging outage, PD-29 (§8.9) replaces steps 2–3 for that delivery.

### 9.4 Web ↔ API and the admin host

- `app.<domain>` and `admin.<domain>` are served by the same Next.js build; middleware serves admin routes **only** on the admin host. Each host has its own cookies; no parent-domain cookies.
- Each host proxies `/api/v1/*` to the API so cookies are first-party. Webhooks go to `api.<domain>`.
- The admin host has a stricter CSP. User-supplied text is rendered as text only.
- **CSRF:** mutations need the access token in the `Authorization` header, so cookies alone cannot authenticate a mutation. Refresh and recipient cookies are `SameSite=Strict` and path-scoped. This applies to users and staff alike.
- **Client address behind proxies (v1.8).** Every request reaches the API through proxies, so the TCP peer is a proxy, not the client. Each proxy records the address it received the request from in `X-Forwarded-For`: the Next.js proxy of `/api/v1/*` (`apps/web`) sets it to the browser's address when absent and otherwise passes the header on unchanged; the platform edge (Render's load balancer now, the ALB later) appends the address it received from. The API trusts exactly the configured number of hops nearest to it, `TRUST_PROXY_HOPS` (environment variable, applied as Express `trust proxy` = hop count): the client address used for rate-limit keys and `ip_hmac` values is the entry that many hops back from the right, and `X-Forwarded-Host` is honoured only from those trusted hops (the refresh `Origin` check compares against it). Values: `0` when the API is called directly (default, tests), `1` locally behind the web proxy, `2` on Render (edge + web proxy). Entries further left are client-supplied and ignored. The hop count is calibrated from the debug log line `forwarded` (the number of `X-Forwarded-For` entries, never the addresses) after each hosting change.
  - **Security caveat.** The count is right only if every request takes the same path. A caller that reaches the API origin directly (the API's own public URL, which also serves webhooks) skips the web proxy, so with `TRUST_PROXY_HOPS=2` it can choose the address the API sees by sending its own `X-Forwarded-For`, and so its per-IP rate-limit bucket. Budgets keyed by number, device, account and globally still apply, and no decision other than rate limiting and stored `ip_hmac` values uses the address. Before Stage A (AWS, §14.2) the API is reachable only through the ALB from the web service and the webhook path, or the edge strips client `X-Forwarded-For`, and the hop count is set for that topology.

### 9.5 Core endpoint inventory (pilot)

All mutations require `Idempotency-Key`. "Own" = the use case checks ownership. The per-module specification (§19) adds rate limits and the full error list without changing these paths.

| Method + path | Actor | Feature | Key errors |
|---|---|---|---|
| POST /auth/otp; POST /auth/otp/verify | anyone | AUTH-001/002 | RATE_LIMITED, OTP_INVALID, OTP_EXPIRED |
| POST /auth/refresh; POST /auth/logout; POST /auth/logout-all | user | AUTH-003 | — |
| POST /auth/phone-change; POST /auth/recovery/selfie | user / anyone | AUTH-004 | `SELFIE_MISMATCH`, `PHONE_IN_USE` |
| GET/PATCH /me; GET/PATCH /me/preferences; POST /me/deletion; GET /me/export | user | USER-001/002, AUTH-006, PRIV-002. `GET /me` returns `restrictionReasons[]` (every open `idn_restriction` reason, §8.1) | DELETION_BLOCKED |
| DELETE /me/deletion | user (PENDING_DELETION) | AUTH-006: cancel deletion before `deletion_due_at`; account → ACTIVE, or RESTRICTED if restriction rows are open (§7.1, §8.1) | DELETION_NOT_PENDING |
| POST /kyc/sessions; GET /kyc/status | user | KYC-001 | KYC_UNAVAILABLE, KYC_SESSION_NOT_ALLOWED |
| GET /me/beneficiaries; POST /me/beneficiaries; POST /me/beneficiaries/{id}/verify (v1.39, money specification §12.1, OP-14) | user (serves SUSPENDED and RESTRICTED) | KYC-004 (WhatsApp OTP + selfie): the start sends the OTP and starts the re-match; the verify checks both, validates the account with the provider and matches the name at the bank with the KYC name (`202 IN_REVIEW` on a mismatch, ops review) | KYC_REQUIRED, SELFIE_MISMATCH, BENEFICIARY_INVALID, PAYMENT_UNAVAILABLE |
| POST /vehicles; POST /vehicles/{id}/documents; POST /vehicles/{id}/documents/{docId}/complete (v1.18, network specification OP-4) | traveler | KYC-005; adding a vehicle checks `SWITCH-TRAVELER-ONBOARDING` (§7.7) | VEHICLE_INSURANCE_EXPIRED, SERVICE_PAUSED, TRAVEL_SETUP_REQUIRED, ACCOUNT_RESTRICTED |
| POST /trips; PATCH /trips/{id}; POST /trips/{id}/publish \| /cancel \| /delay; POST /trips/{id}/ticket; POST /trips/{id}/ticket/{proofId}/complete (v1.17, network specification OP-4) | traveler (own) | TRIP-001..005; publish checks `SWITCH-MODE-<mode>` and, for a first trip, `SWITCH-TRAVELER-ONBOARDING` (§7.7) | TICKET_REQUIRED, TRIP_TOO_SOON, ROUTE_NOT_SUPPORTED, TRIP_LOCKED, TRIP_OVERLAP, VEHICLE_INSURANCE_EXPIRED, KYC_REQUIRED, CANCEL_NOT_ALLOWED, TRAVEL_SETUP_REQUIRED, SERVICE_PAUSED, ACCOUNT_RESTRICTED, ACCOUNT_SUSPENDED |
| GET /trips/{id}/open-parcels (`?cursor`, `?resultKey`); POST /trips/{id}/offers | traveler (own) | MATCH-006, BOOK-008 | OFFER_LIMIT_REACHED, NO_LONGER_MATCHES, ACCOUNT_RESTRICTED, ACCOUNT_SUSPENDED; list: SERVICE_PAUSED, RATE_LIMITED; offer (v1.26): also KYC_REQUIRED, SERVICE_PAUSED, CUSTODY_CAP_REACHED, JOURNEY_TOO_SOON, QUOTE_UNAVAILABLE, STATE_CONFLICT |
| GET /cities; GET /places (v1.23, network specification OP-4) | user | ROUTE-001, ROUTE-002: active pilot cities, and active places by city and type (a meeting point only when public) for the trip and parcel forms | VALIDATION_FAILED |
| GET /trains/{number}/schedule (v1.23, network specification OP-4) | traveler | TRIP-001, INT-06: the train's stopping stations mapped to places, for the trip wizard; `{ available: false }` when the provider cannot answer | VALIDATION_FAILED, RATE_LIMITED |
| GET /shipment-categories (v1.19, shipments specification OP-8) | user | SHIP-001, SHIP-002: selectable categories, the prohibited names for the declaration page and the size classes of `CFG-SIZE-DIMENSIONS` for the parcel form | — |
| POST /shipments; PATCH /shipments/{id}; POST /shipments/{id}/publish \| /withdraw; GET /shipments/{id}/estimate | sender (own) | SHIP-001..004, PD-37; publish checks `SWITCH-NEW-BOOKINGS` and `SWITCH-CITY-PAIR` (§7.7); publish serves SUSPENDED accounts to the use case so that `DUES_BLOCKED` is reported first (v1.19, shipments specification OP-5) | DECLARED_VALUE_ABOVE_CAP, DUES_BLOCKED, KYC_REQUIRED, STATE_CONFLICT, SERVICE_PAUSED, ACCOUNT_RESTRICTED, ACCOUNT_SUSPENDED; the estimate: RATE_LIMITED (per-user estimate limit, shipments specification §9; v1.20) |
| GET /shipments/{id}/matches (`?sort=arrival\|rating\|price`, `?cursor`, `?resultKey`) | sender (own) | MATCH-001/002 | SERVICE_PAUSED, RATE_LIMITED |
| POST /bookings (shipment, trip, stops, short_halt_ack, expected price; v1.26) | sender (own); serves SUSPENDED accounts to the use case so that `DUES_BLOCKED` is reported first (marketplace specification OP-4) | BOOK-001 | MAX_REQUESTS_REACHED, SHORT_HALT_NOT_ACKNOWLEDGED, DUES_BLOCKED, ACCOUNT_RESTRICTED, ACCOUNT_SUSPENDED; v1.26: also KYC_REQUIRED, SERVICE_PAUSED, NO_LONGER_MATCHES, JOURNEY_TOO_SOON, QUOTE_UNAVAILABLE, STATE_CONFLICT |
| POST /bookings/{id}/accept; POST /bookings/{id}/reject | receiving party (own) | BOOK-002, BOOK-008 | §7.3 codes; reject (v1.26): STATE_CONFLICT, REQUEST_EXPIRED, FORBIDDEN (the initiator) |
| POST /bookings/{id}/withdraw; POST /bookings/{id}/cancel | party (own) | §8.8 | CANCEL_NOT_ALLOWED; 202 PENDING_SYNC |
| POST /bookings/{id}/payments | sender (own) | PAY-001 | PAYMENT_WINDOW_CLOSED, PAYMENT_UNAVAILABLE (v1.35), STATE_CONFLICT |
| GET /bookings/{id}; GET /bookings?role= | party (own) | — | — |
| GET /deliveries/{id}; GET /deliveries/{id}/codes/{stage} | party (own) | HAND-001/004; (v1.47, P6-09a) the delivery view carries first names only, the seat only for the counterparty after the reveal, and `clientConfig` (`CFG-PHOTO-MAX-KB`, `CFG-UPLOAD-RETRY-MINUTES`) for the camera and photo queue; never a code | — |
| POST /deliveries/{id}/cash-received | traveler (own) | PAY-003/004. v1.42 (custody specification OP-3): body `{ stage }`; inserts the cash confirmation in its own transaction and notifies the payer (`marketplace.cash.confirmed`); required before code entry for a cash-at-pickup or COD booking (pickup and delivery answer `CASH_NOT_CONFIRMED` until then) | — |
| POST /deliveries/{id}/pickup \| /deliver \| /return-handover (code, claimed_at) | traveler or counterparty (own) | HAND-004/006/010 | CODE_INVALID, CODE_LOCKED, PICKUP_BLOCKED_ACCOUNT, CASH_NOT_CONFIRMED |
| POST /deliveries/{id}/handover-claim | party (own) | PD-27 | — |
| POST /deliveries/{id}/decline-pickup (reason `INSPECTION_REFUSED` \| `MISMATCH` \| `CASH_NOT_PAID`) | traveler (own) | HAND-004, PAY-003. Applies immediately (both people are present; no pending sync). `INSPECTION_REFUSED` and `CASH_NOT_PAID` end as sender cancellation (`cancel_reason` `INSPECTION_REFUSED` / `SENDER_NO_SHOW`); `MISMATCH` → CANCELLED_AT_PICKUP | — |
| POST /deliveries/{id}/sender-no-show \| /recipient-missed | traveler (own) | HAND-008/009. Accepted only from the handover's scheduled time and held until the sync deadline (PD-27) | 202 PENDING_SYNC |
| POST /deliveries/{id}/approach | traveler (own) | HAND-002 ("30 min away", "Arrived"; applies immediately) | — |
| POST /deliveries/{id}/traveler-missed | traveler (own) | HAND-008 step 6, PD-52 (self-report of a traveler-caused miss; applies immediately) | — |
| POST /deliveries/{id}/return-plan (accept \| decline) | traveler (own) | HAND-010, PD-53 (accept the return trip ops attached, before `return_plan_response_due_at`) | CAPACITY_UNAVAILABLE, RETURN_PLAN_EXPIRED |
| POST /deliveries/{id}/missed-choice | sender (own) | HAND-008; first valid choice from sender or recipient wins (PD-51) | CHOICE_ALREADY_MADE |
| POST /deliveries/{id}/codes/{stage}/regenerate | counterparty (own, OTP) | §8.9, HAND-004 (only after that stage is locked out) | REGENERATE_NOT_ALLOWED, REGEN_LIMIT_REACHED |
| POST /deliveries/{id}/evidence; POST …/evidence/{eid}/complete | party (own) | HAND-003 | CHECKSUM_MISMATCH |
| POST /disputes; POST /disputes/{id}/appeal | sender or traveler (own) | DISP-001/004. Recipients raise claims through `POST /recipient/{token}/report`; the sender appeals them (PD-55). A `NOT_DELIVERED` claim only after the delivery deadline + `CFG-LOST-CLAIM-GRACE` (§8.11) | DISPUTE_WINDOW_CLOSED, LOST_CLAIM_TOO_EARLY, APPEAL_NOT_ALLOWED |
| POST /bookings/{id}/rating | party (own) | RATE-001 | RATING_WINDOW_CLOSED |
| GET /me/earnings; GET /me/payouts; GET /me/dues; POST /me/dues/payment-link | user | PAY-006/009/010 | — |
| GET/POST /recipient/{token}/otp; GET /recipient/{token}; GET /recipient/{token}/codes; POST /recipient/{token}/codes/regenerate; POST /recipient/{token}/deliver; POST /recipient/{token}/handover-claim (v1.46); POST /recipient/{token}/report | recipient | HAND-006, PD-12, §8.9. `/report` with a claim type inside the DISP-001 windows (including a cash dispute within `CFG-CASH-DISPUTE-MINUTES`) creates a DISP-001 dispute with an automatic payout hold; otherwise it creates a support case. A `NOT_DELIVERED` report before the delivery deadline + `CFG-LOST-CLAIM-GRACE` is refused by custody with `LOST_CLAIM_TOO_EARLY` (§8.11). Code regeneration only after the stage is locked out (§8.9) | REGENERATE_NOT_ALLOWED, REGEN_LIMIT_REACHED, LOST_CLAIM_TOO_EARLY |
| POST /support/cases | user | SUP-001 | — |
| GET /shipments; GET /shipments/{id}; GET /trips; GET /trips/{id}; GET /vehicles | owner | SHIP-*, TRIP-*, KYC-005 | — |
| POST /shipments/{id}/cancel | sender (own) | SHIP-006 (DRAFT/OPEN → CANCELLED, no live booking) | CANCEL_NOT_ALLOWED |
| GET /me/travel-settings (v1.18, network specification OP-4); PATCH /me/travel-settings | traveler | PD-19 (cash opt-in). Creating the traveler profile and a first cash opt-in check `SWITCH-TRAVELER-ONBOARDING` (§7.7) | SERVICE_PAUSED, ACCOUNT_RESTRICTED |
| POST /me/appeals | user | DISP-004 (appeal an account action: an `idn_restriction` id, or a suspension) | APPEAL_NOT_ALLOWED |
| GET /notifications; POST /notifications/read | user | NOTIF-001 (on-screen notifications) | — |
| POST /deliveries/{id}/traveler-no-show | sender (own) | BOOK-006, HAND-004. Accepted only from the handover's scheduled time; held until the sync deadline (PD-27) | 202 PENDING_SYNC |
| POST /deliveries/{id}/recipient-refused (reason RECIPIENT_REFUSED \| COD_REFUSED) | traveler (own) | HAND-010, PAY-004 (EXCEPTION → return) | — |
| POST /deliveries/{id}/exception-report (LOSS_REPORTED \| DAMAGE_REPORTED) | traveler (own) | HAND-012 | — |
| GET /deliveries/{id}/evidence | party (own) | HAND-007 (signed view URLs, ≤ 5 min) | — |
| POST /admin/deliveries/{id}/evidence/{eid}/view (v1.45) | staff: SUPPORT, OPS, SENIOR_ADMIN (`EVIDENCE_VIEW` ⚠, reason) | HAND-007, BR-15 (logged in `cur_evidence_access` and the audit log) | FORBIDDEN, VALIDATION_FAILED, NOT_FOUND, STATE_CONFLICT |
| POST /admin/deliveries/{id}/evidence-export (v1.45, custody OP-13) | staff: OPS, SENIOR_ADMIN (`EVIDENCE_EXPORT` ⚠, reason) | HAND-007, §8.10 step 7 (ZIP link ≤ 5 min) | FORBIDDEN, VALIDATION_FAILED, NOT_FOUND, STATE_CONFLICT |
| GET /admin/support-cases; GET /admin/support-cases/{id} (v1.46, custody OP-29) | staff: SUPPORT, OPS, SENIOR_ADMIN (`SUPPORT_CASE_VIEW`) | SUP-001 read-only in P6 (list: ids and codes; detail: messages decrypted, each read audited); commands P9-07 | FORBIDDEN, NOT_FOUND, VALIDATION_FAILED |
| GET /admin/deliveries; GET /admin/deliveries/{id} (v1.47, custody §13, OP-33) | staff: SUPPORT, OPS, FINANCE, SENIOR_ADMIN (`DELIVERY_VIEW`) | ADMIN-005, App Flow §11.1 (views today, overdue, pending sync, claims, exceptions, early; keyset pages; rows with ids, statuses, times, flags and counts only; the detail read audited) | FORBIDDEN, NOT_FOUND, VALIDATION_FAILED |
| POST /deliveries/{id}/call; POST /recipient/{token}/call | party / recipient | NOTIF-003 (start a masked call; session window per §8.13) | CALLING_UNAVAILABLE |
| GET/POST /deliveries/{id}/messages; GET/POST /recipient/{token}/messages | party / recipient | NOTIF-004 (fixed template messages only; no free text) | — |
| PUT /deliveries/{id}/location; GET /deliveries/{id}/location; PUT/GET /recipient/{token}/location | party / recipient (delivery stage) | D-14, PD-57, HAND-002 (website phase: only while the handover page is open and only in the final approach window; relayed through AD-30, never stored; stops at handover). **The Travel Partner shares location only on bus and car trips;** on train trips no location is taken from the Travel Partner's phone and running status is used instead (HAND-002) | LOCATION_NOT_ACTIVE |
| POST /bookings/{id}/address-meeting (propose \| agree \| decline \| withdraw) | party (car bookings) | HAND-001 (both must agree); allowed only after CONFIRMED and before the stage's reveal time | ADDRESS_MEETING_CLOSED |
| POST /recipient/{token}/missed-choice | recipient | HAND-008; first valid choice wins (PD-51) | CHOICE_ALREADY_MADE |
| GET /disputes; GET /disputes/{id} | party | DISP-001/002 | — |
| GET /support/cases; GET /support/cases/{id}; POST /support/cases/{id}/messages | user | SUP-001 | — |
| GET /me/payouts/{id} | user | PAY-006 (statement with lines and legs) | — |
| /admin/* (queues and commands, §13.4) | staff (role) | ADMIN-001..010 | FORBIDDEN, APPROVAL_REQUIRED; lifting a `DUES` restriction is refused (system-only, §8.1) |
| GET /admin/review-items; GET /admin/review-items/{id}; POST /admin/review-items/{id}/start \| /route-distance/accept-fallback \| /route-distance/override \| /close | staff: OPS, SENIOR_ADMIN (`ROUTE_DISTANCE_DECIDE`) | ROUTE-002, App Flow §11.2 (route-distance queue; backoffice specification §6, §11) | FORBIDDEN, STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
| GET /admin/tickets; GET /admin/tickets/{proofId}; POST /admin/tickets/{proofId}/approve \| /reject \| /request-reupload | staff: OPS, SENIOR_ADMIN (`TICKET_REVIEW_DECIDE`) | TRIP-002 (the detail read logs `PNR_VIEW`) | FORBIDDEN, STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND; approve also the publish re-check codes |
| GET /admin/kyc/reviews; GET /admin/kyc/reviews/{kycRecordId}; POST /admin/kyc/reviews/{kycRecordId}/approve \| /reject \| /request-resubmission | staff: OPS, SENIOR_ADMIN (`KYC_REVIEW_DECIDE`) | KYC-002 (the detail read logs `STAFF_REVEAL`) | FORBIDDEN, STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
| GET /admin/vehicle-documents; GET /admin/vehicle-documents/{id}; POST /admin/vehicle-documents/{id}/approve \| /reject | staff: OPS, SENIOR_ADMIN (`VEHICLE_REVIEW_DECIDE`) | KYC-005 | FORBIDDEN, STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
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
- **Rotation:** new data-key version for new writes and a background re-encryption job, `platform.kms-reencrypt` (worker; batches each module's encrypted columns through that module's own re-encryption command, §7.6); the KEK rotates yearly; JWT signing keys rotate with `kid`.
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
| Payout redirection (T/E) | WhatsApp OTP + selfie re-match (the main control since PD-59) for payout-account change, cooling period, name match (KYC-004) |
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

Entities are as in §6.1, which names every table of the Database Schema. Tables added in v1.0: `bkg_pending_report`, `mtc_alert_log`, `rep_rating`, `rep_reliability_mark`, `pay_payout_leg`, `pay_person_fy_gross`, `ldg_dues_item`, `rte_segment_distance`, `rte_city_pair_distance` (moved from pricing), `cur_handover_stage`, `cur_handover_claim`, `plt_switch`, `plt_switch_change`. Named in v1.2 (already in the Database Schema v1.0, or added with it in v1.1): `idn_restriction`, `plt_sweep_lease`, `plt_messaging_incident`, `pay_payout_item`, `pay_release_instruction`, `pay_provider_call`, `ldg_dues_allocation`, `ops_review_item`, the `*_sensitive_access` tables (`idn_`, `rte_`, `shp_`, `cur_`), `cur_recipient_otp`, `cur_recipient_session`, `bkg_address_meeting`. Per-domain `<prefix>_state_event` tables (`idn_`, `kyc_`, `pay_`, `ldg_`, `rte_`, `trv_`, `shp_`, `cur_`, `bkg_`, `dsp_`, `ops_`).

### 11.3 References without foreign keys (AUD2-022)

These reference a higher module, so they have no FK. Integrity is guaranteed by the named creator and checked nightly by `platform.orphan-check` (an orphan is a P2 alert).

| Column | Points to | Guaranteed by |
|---|---|---|
| `cur_delivery.booking_id` (unique) | `bkg_booking` | marketplace creates the booking and the delivery in one transaction |
| `pay_payment_attempt.booking_id` | `bkg_booking` | marketplace starts payment for an existing booking |
| `pay_payable_item.booking_id`, `pay_refund.booking_id`, `pay_release_instruction.booking_id`, `pay_reconciliation_item.booking_id` | `bkg_booking` | marketplace or money use cases |
| `pay_hold.target_id` | booking, person or payable item | marketplace, trust, backoffice, money |
| `pay_cash_confirmation.delivery_id` | `cur_delivery` | marketplace pickup or delivery transaction |
| `ldg_account.booking_id`, `ldg_dues_item.booking_id`, `ldg_contingent_credit.booking_id` | `bkg_booking` | marketplace outcome and cancellation transactions |
| `idn_staff_role_grant.approval_id`, `plt_switch.approval_id`, `pay_refund.approval_id`, `dsp_compensation_decision.approval_id` | `adm_pending_approval` | backoffice approvals |
| `pay_provider_call.target_id`, `ldg_dues_allocation.source_id` | refund, leg, link, release instruction, decision … | money use cases |
| `dsp_appeal.subject_id` (account actions) | `idn_restriction`, or the `idn_state_event` of a suspension | trust (FK not used: polymorphic) |
| `rte_sensitive_access.booking_id` | `bkg_booking` | network seat-reveal contract, called by marketplace |
| `plt_switch.scope_id`, `plt_switch.changed_by_staff_id`, `plt_switch_change.*_id`, `plt_messaging_incident.opened_by`/`closed_by`, `plt_sweep_lease.entity_id` | city pair / staff / any swept row | kernel (no FKs) |
| Every `ntf_*`, `trk_*` id column | any | comms consumers (no FKs by design) |
| `plt_outbox.aggregate_id`, `plt_audit_log.entity_id` | any | kernel |
| `pay_person_fy_gross.person_id`, `ldg_*` party IDs | `idn_user` | FK allowed (access is lower) — listed for completeness |
| `prc_quote.trip_id`, stop IDs | `rte_*` | FK allowed (network is lower than shipments) |
| `dsp_*.booking_id` | `bkg_booking` | FK allowed (trust is higher than marketplace) |
| `ops_review_item.user_id` (the traveler, for `RELIABILITY_REVIEW`), `.booking_id`, `.delivery_id`, `.trip_id` | lower modules | FK allowed (backoffice is the highest module) — listed for completeness |

### 11.4 Database-enforced invariants

| Invariant | Enforcement |
|---|---|
| One live booking per shipment (BOOK-007) | Partial unique index on `bkg_booking(shipment_id)` for ACCEPTED_AWAITING_PAYMENT, CONFIRMED, IN_FULFILMENT |
| One live request or offer per shipment, trip and stop pair | Partial unique index on `(shipment_id, trip_id, pickup_stop_id, delivery_stop_id)` for REQUESTED, OFFERED |
| Max live requests and offers per shipment | Counted under the shipment lock |
| Capacity within limits (PD-18) | `CHECK (slots_used BETWEEN 0 AND slots_total)`; `CHECK (weight_used_g BETWEEN 0 AND weight_cap_g)` |
| One delivery per booking (BR-05) | `UNIQUE (cur_delivery.booking_id)` |
| One stage row per delivery, stage and round | `UNIQUE (cur_handover_stage.delivery_id, stage, round)` |
| One code pair per stage round | `UNIQUE (cur_handover_code.handover_stage_id, side)` |
| One active OTP challenge per phone and purpose | Partial unique index on `idn_otp_challenge(phone_hmac, purpose)` for open challenges (a login OTP never cancels a pending payout-account or deletion OTP); one open recipient OTP per `(delivery_id, purpose)` |
| One open restriction per user and reason | Partial unique index on `idn_restriction(user_id, reason) WHERE lifted_at IS NULL` |
| COD outbound E25 at most once per booking | Partial unique index on `ldg_dues_item(booking_id) WHERE source = 'COD_OUTBOUND'` (key `e25:outbound:<bookingId>`, §8.8) |
| One lease per sweeper and row | `PRIMARY KEY (plt_sweep_lease.sweeper, entity_id)` |
| At most one open messaging incident | Partial unique index on `plt_messaging_incident` where `closed_at IS NULL` |
| No overlapping trips per traveler | Exclusion constraint (`btree_gist`) on `(traveler_id, tstzrange(first_departure_at, last_arrival_at))` (scheduled times) for PENDING_VERIFICATION, PUBLISHED, WITHDRAWN, IN_PROGRESS |
| One CREATED or PENDING payment attempt per booking (money specification OP-5) | Partial unique index |
| One automatic refund per attempt | Partial unique index `WHERE kind='AUTOMATIC'` |
| One cash confirmation per delivery and stage | `UNIQUE (delivery_id, stage)` |
| One non-failed payout leg per payable item | Partial unique index `pay_payout_item(payable_item_id) WHERE active` (`active` = false once the leg FAILED) |
| One release instruction per reference | `UNIQUE (pay_release_instruction.ref)` (`…:<attempt_no>` on retry) |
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
- **Drift check** (mechanism proven in the spike): CI migrates a fresh database and runs two checks. (1) `prisma migrate diff --from-config-datasource --to-schema` must be **empty**; it covers every modelled object (tables, columns, plain indexes, foreign keys). (2) Every registry entry must exist in `pg_catalog`. Prisma does not see partial indexes or `CHECK` constraints at all (not when present, dropped or added by hand), so check (2) is the only guard for raw objects and nothing needs filtering from check (1). Anything else is a failure.
- **Locks and conditional updates:** typed raw-SQL functions in each domain's `infrastructure/`, called with the transaction client from the kernel. Each has an integration test.
- **Seeds:** pilot cities, stations, bus stands, meeting points, city-pair distances, distance bands, categories, templates. Master data changes in the pilot go through seed migrations (PD-04).

### 11.6 Key fields for money and custody tables

Aligned in v1.2 with the Database Schema's refinements: attempts, lockout and regeneration count on `cur_handover_stage`; codes keyed by stage round; seat reveal per stage; the per-payout split and leg link on `pay_payout_item`; one open OTP per `(phone_hmac, purpose)` (§11.4). The Database Schema lists every column.

| Table | Key fields beyond id / timestamps / version |
|---|---|
| `bkg_booking` | shipment_id, trip_id, initiator, pickup_stop_id, delivery_stop_id, quote_id, amounts (P, C, G, E), declared_value_paise (the parcel's declared value at request/offer, read by `bkg_v_traveler_exposure`; marketplace specification OP-5), config_snapshot (jsonb), payment_method, short_halt_ack, status, cancel_reason, request_expires_at, payment_due_at, payment_due_extended, dispute_window_ends_at, open_dispute_count, ops_attention, delivery_id (FK), return_plan, return_plan_status, return_point_id, return_window_starts_at/ends_at, return_trip_id, return_pickup_stop_id, return_delivery_stop_id, return_quote_id, return_plan_response_due_at (PD-53, §8.8). No lease columns (leases in `plt_sweep_lease`, §7.6) |
| `bkg_pending_report` | booking_id, stage, type, reporter, reported_at, apply_at, status |
| `bkg_cancellation_review` | booking_id, raised_by, reason, evidence_ids, status, decision, auto_closed, sla_ends_at, decided_by, decided_at |
| `pay_payment_attempt` | booking_id, provider_order_ref, provider_payment_id, amount, status, captured_at (provider time), expires_at |
| `pay_refund` | payment_attempt_id or dues_payment_link_id, booking_id, kind (AUTOMATIC / CANCELLATION / OUTCOME / MANUAL / DUES_OVERPAYMENT / FEE_REVERSAL), amount, reason, ref, attempt_no, status, submitted_at, provider_refund_id |
| `pay_payable_item` | person_id, person_role, source (EARNING / COMP_SHARE / DUES_FUNDED / SENDER_COMPENSATION / CASH_REFUND / FEE_REVERSAL), funding (ESCROW / MERCHANT), booking_id, amount, eligible_at, status, contingent_credit_id (DUES_FUNDED), journal_entry_id |
| `pay_payout` | person_id, run_date, gross, dues_netted, withheld, net, status |
| `pay_payout_leg` | payout_id, funding, amount, ref, status, failure_class, provider_ref, submitted_at, resolved_at |
| `pay_payout_item` | payout_leg_id, payable_item_id, active, netted_dues, withheld, net (this payout's split for the item; a re-payout after a failed leg writes a new row) |
| `pay_release_instruction` | ref, kind (PLATFORM_SHARE / RETAINED / DEDUCTIONS), booking_id, payout_id, amount, attempt_no, status, submitted_at, provider_ref, resolved_at |
| `pay_cash_confirmation` | delivery_id, stage, amount, confirmed_by_user_id, disputed_at |
| `pay_hold` | type, target_type, target_id, reason, placed_by, released_at, released_by |
| `pay_beneficiary` | person_id, kind (UPI / BANK), details_enc, masked, provider_ref, payee_ref, verified_at |
| `pay_dues_payment_link` | person_id, amount, ref, status, provider_link_id |
| `ldg_journal_entry` / `ldg_posting` | rule, cause_type, cause_id, actor, provider_ref, reverses_entry_id (§8.5.4); posting: account_id, amount_paise (signed) |
| `ldg_dues_item` | person_id, role (SENDER / TRAVELER), source (… `COD_OUTBOUND`, `RETURN_LEG`, `PAID_SHARE_RECOVERY` …), booking_id, amount, paid_amount, reversed_amount, created_at, written_off_at |
| `ldg_dues_allocation` | dues_item_id, source_type (LINK / PAYOUT_LEG / COMPENSATION_NETTING), source_id, amount, journal_entry_id, reversed_at |
| `ldg_contingent_credit` | traveler_id, dues_item_id, amount, funded_amount, status, lapsed_at, reversed_at |
| `idn_restriction` | user_id, reason (DUES / RELIABILITY / RISK / STAFF), opened_at, opened_by_actor_type, opened_by_actor_id, note, lifted_at, lifted_by_actor_type, lifted_by_actor_id |
| `cur_delivery` | booking_id, shipment_id, trip_id, sender_id, traveler_id (copied once from the booking at creation; custody specification OP-1, v1.40), status, exception_cause, pickup_stop_id, delivery_stop_id, expected_arrival_at, collection_deadline_at, missed-choice fields (PD-51), terminal_at, recipient_token_hash, recipient_token_enc, recipient_link_expires_at |
| `cur_handover_stage` | delivery_id, stage, round, seat_reveal_at, seat_revealed_at, window_starts_at, sync_due_at, verified_at, claimed_at, verified_by_side, attempts, locked_at, regenerated_count, sync_alerted_at, report_pending_at (custody specification OP-11, v1.40) |
| `cur_handover_code` | handover_stage_id, side, code_enc, code_hmac, ops_issued, ops_expires_at |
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
- **Stage P startup check:** the API and worker refuse to start if any required key is unset: `PRICE_TABLE`, `CFG-DISTANCE-BANDS`, `CFG-MIN-COMMISSION`, `CFG-SIZE-DIMENSIONS`, `CFG-MODE-WEIGHT-CAP`, `CFG-TRAVELER-CUSTODY-VALUE-CAP`, `CFG-SENDER-CANCEL-FEE`, `CFG-SENDER-LATE-REFUND-PCT`, `CFG-TRAVELER-COMP-SHARE`, `CFG-MISSED-HANDOVER-FEE`, `CFG-MISSED-FEE-TRAVELER-SHARE`, `CFG-ABANDON-DAYS`, `CFG-MIN-TRAVELER-EARNING`, `CFG-PRIVACY-REQUEST-SLA-DAYS`, `CFG-TRAVELER-CLAIM-TOTAL` — and every other PRD Appendix A value marked TBD. A stored value equal to the key's Stage A alpha-draft value (PRD Appendix A; registry `alphaDraft`) counts as not set.
- Keys introduced or confirmed by v1.0/v1.1 (all in PRD Appendix A): `CFG-RETURN-PLAN-RESPONSE-HOURS` (v1.1), `CFG-MATCH-ALERT-MAX-PER-DAY`, `CFG-MAX-OPEN-OFFERS-PER-PARCEL`, `CFG-OFFER-TTL`, `CFG-SHORT-HALT-WARN-MINUTES`, `CFG-SENDER-DUES-WRITEOFF-DAYS`, `CFG-WRITEOFF-AFTER-DAYS`, `CFG-PAY-EXPIRY-MAX-DEFER`, `CFG-CODE-REGEN-MAX`, `CFG-OPS-CODE-TTL-MINUTES`, `CFG-UNKNOWN-MONEY-ALERT-MINUTES`, `CFG-SETTLEMENT-TOLERANCE-DAYS`, `CFG-DELIVERY-EARLY-TOLERANCE`, `CFG-PAIR-CLAIM-WINDOW-DAYS`, `CFG-TDS-ENABLED`. Used by v1.2 rules: `CFG-DUES-BLOCK`, `CFG-DUES-MAX-AGE-DAYS` (PD-58, §8.6), `CFG-RELIABILITY-SUSPEND-THRESHOLD`, `CFG-RELIABILITY-WINDOW-DAYS` (§8.3), `CFG-LOST-CLAIM-GRACE` (§8.11), `CFG-TRAVELER-CLAIM-TOTAL` (new in PRD v2.4, §8.11), `CFG-DELETION-GRACE-DAYS` (§8.1). **Removed:** `CFG-MIN-HALT-MINUTES` (PD-24), `CFG-DISTANCE-FACTOR` (PD-37).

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
| User search with masked reveal and open restriction reasons; restrict (`STAFF`); suspend; **lift restriction** ⚠ (`STAFF`, `RISK`, `RELIABILITY`; never `DUES`; O, SA, one person with reason, §8.1); **reinstate suspended account** ✋ (SA) | Master-data editing → seed migrations |
| Finance: holds, payout legs and failures, release instructions, UNKNOWN money items, reconciliation, write-offs, reserve top-up, **compensation reserve balance** view (ADMIN-006) | Rich dashboards |
| Support cases and controlled interventions (resend or rotate link, extend payment window, ops-issued code, regenerate codes) | — |
| Bookings (support): **cancel before pickup** (`SUPPORT`; S, O, SA; SUP-002); **open dispute on behalf** of a user (S, O; PRD §3.5) | — |
| **Emergency switches** (§7.7) | — |
| **Messaging incident:** open and close (`plt_messaging_incident`, PD-29; also opened by the §14.5 alert) | — |
| Pending approvals (two-person actions) | — |
| Trips and parcels monitor (ADMIN-005); **ops trip cancel** (PD-48; O, SA) | — |
| Risk actions: dismiss, restrict (`RISK`), suspend, require re-KYC, hold payouts (FRAUD-002) | — |
| **Reliability review** (`RELIABILITY_REVIEW` items, §8.3): lift the restriction, keep it, or suspend (O, SA) | — |
| Disputes: decide fault and amount; **reopen custody** ✋ (PD-28, `trust.reopenCustody(disputeId)`); decide appeal ✋ (not the original decider) | — |
| Finance: refund outside the rules (✋ above `CFG-REFUND-2P-LIMIT`), ledger adjustment ✋ | — |
| Delivery commands: early-delivery review decision, **change delivery stop**, **extend final-destination window** (PD-05), start return with a return plan (PD-53), set missed-handover fault to the traveler (PD-52), **correct return fault** | — |
| Staff accounts and role grants ✋ | — |

Command names and roles follow App Flow §11.2 (S = support, O = ops, F = finance, SA = senior admin).

---

## 14. Deployment and operations

### 14.1 Foundation spike (about 3 days, before any module code)

It must prove or replace every [VERIFY]. During the interim hosting period (AD-37, §14.2a) items 1, 4 (S3 part) and 5 run in two steps: first from Render against the dev database (items 1–3, 6 and the Storage part of 4), then again from ECS in ap-south-1 in the AWS migration task (Plan P10-00a), which must pass before Stage A. **Exit criteria:**

1. **Supabase connectivity from ECS in ap-south-1:** session-mode pooler (IPv4) or direct connection; Prisma behaviour through it; connection budget `api × (pool + 1 LISTEN connection for AD-30) + workers × (Prisma + pg-boss pools) + migrations ≤ limit` for the chosen compute size. The budget is checked **per database role** against the pooler's per-role pool size as well as against `max_connections`, and it must hold **during a rolling deploy** (old and new tasks overlapping), not only at steady state. Pool sizes come from configuration.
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

**Outcome (8–9 Dec 2026, `docs/approved/technical-decisions/GOPARCEL_SPIKE_REPORT.md` v1.0):** items 2 and 3 pass. **PD-38: keep Prisma**: (a)–(c) and (e) pass, and (d) passes on correctness (exactly 10 of 100 concurrent accepts on a 10-seat trip, no lost update) with p95 196–292 ms next to the database. From outside the region the p95 is network-bound (1.8–2.3 s from Render Singapore, about 63–82 ms per round trip; Kysely would make the same round trips), so the p95 part of (d) is re-measured from ECS in ap-south-1 in Plan P10-00a. Item 1 from Render: session pooler with verified TLS; the Nano pooler allows 15 connections per role and the direct host is IPv6-only. The Storage part of item 4 passes: write-once signed uploads, private reads, replica copy, and files are not in database backups. Item 5 (interim): local `crypto` adapter with a self-describing envelope; KEK change or move to KMS rewraps only the data key. Item 6 is pending a vendor sandbox (OQ-19) and moves to a gate before Plan P3.

### 14.2 Environments and topology

| Env | Purpose | Database | Providers |
|---|---|---|---|
| local | Development | Docker Postgres + PostGIS | Fakes |
| dev | Shared development and early integration (before Stage A) | Supabase dev project in ap-south-1 (Mumbai; recreated there on 8 Dec 2026); **no real personal data** | Fakes and sandboxes |
| ci | Tests | Testcontainers | Fakes |
| staging (interim) | Deployed builds from `main` until the AWS migration (AD-37, §14.2a); **no real personal data** | Supabase dev project | Fakes and sandboxes |
| staging | Stage A (~2 weeks, PD-04) and pre-release, on AWS ap-south-1 | Supabase staging, Mumbai | Sandboxes |
| production | Pilot | Supabase production, Mumbai | Live |

The `dev` project is replaced by the Mumbai staging project for Stage A; it never holds real personal data, so its region does not affect data residency.

### 14.2a Interim hosting on Render (AD-37)

Until the AWS migration (Plan P10-00a, the first task of P10, before Stage A and before any real person uses the system), deployed builds run on Render. The code is the same: the three services are built as the same Docker images that later run on ECS, and every AWS dependency sits behind a kernel adapter, so the migration changes configuration and infrastructure, not application code.

| Target (pilot, AWS) | Interim (Render) | Notes |
|---|---|---|
| ECS Fargate `web`, `api`, `worker`; ALB | Render web services `web` and `api` (free instances) from the same Docker images, region Singapore, defined in `render.yaml`; the `worker` runs on the developer's machine against the dev database, or as a paid Render background worker when deployed jobs are wanted | Free instances sleep when idle (slow first request) and cannot run a background worker; CI runs the worker in its tests either way |
| CloudFront + WAF | Render's TLS endpoint; the app's own rate limits (§10.4) | Acceptable only because no real users exist yet. `TRUST_PROXY_HOPS=2` on the `api` service (Render edge + web proxy, §9.4) |
| KMS (AD-16) | The kernel `crypto` local adapter with a per-environment key from an environment variable | No real personal data in this period; KMS is proven in P10-00a |
| Secrets Manager | Render environment variables (secret) | Same variable names; `.env.example` stays the source of the list |
| S3 evidence replica | A second private Supabase Storage bucket as the `files.replicate` target | Object Lock is proven on S3 in P10-00a |
| CloudWatch logs, EMF metrics, alarms, SNS | Render logs (pino JSON to stdout) and Sentry alerts | EMF lines are still written, so nothing changes at migration |
| SES | Fake email adapter (receipts logged) | |
| GitHub OIDC + CDK deploy | GitHub Actions runs all checks, then triggers the Render deploy hook | CDK in `infra/` is written in P10-00a |
| Database | Supabase dev project (Mumbai) through the session pooler (the direct host is IPv6-only) | Mumbai staging is created in P10-00a |

Rules: no production environment exists on Render; `APP_STAGE=alpha` guards (§14.4) apply; no real personal data is ever entered. Latency from Render (Singapore) to the database (Mumbai), about 63–82 ms per round trip, is not representative, so performance targets (NFR-PERF) are measured only after the migration (Plan P10-03).

Pilot topology (AWS ap-south-1): CloudFront + WAF → ALB → ECS Fargate services: `web` ×2, `api` ×2, `worker` ×2 (small tasks). KMS, Secrets Manager, S3 replica, CloudWatch, SNS on-call. Supabase with PITR.

Scaling path (ARCH-08), each step only when its trigger is measured: bigger tasks → more `api` tasks → split worker queues across services → Redis for rate limits (§10.4 trigger) → extract a module (only with evidence of independent scaling or release needs).

### 14.3 CI/CD (GitHub Actions)

1. Lint, including the module dependency rules and the event-subscription registry test
2. Typecheck
3. Unit tests
4. Integration, concurrency, failure-path and ledger property suites
5. Migration check and raw-SQL registry test
6. Build images
7. Deploy to staging (Render deploy hook in the interim, §14.2a; CDK from the AWS migration), migrations and pg-boss schema with the owner role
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
- **Alerts (minimum), via SNS to on-call:** outbox lag > 2 min; any queue age > 5 min; payment webhook failures; the WhatsApp channel failing (also opens the PD-29 messaging incident); OTP budget tripped; balance-proof mismatch; reconciliation or payout run failed; money UNKNOWN older than `CFG-UNKNOWN-MONEY-ALERT-MINUTES`; each dead-lettered notification (comms specification §5.6); notification failure rate above 20 % of at least 20 WhatsApp attempts in 15 minutes [PROPOSED] (v1.14, comms specification OP-14); orphan check failed; database saturation.
- On-call hours match support hours (OQ-14) [EXTERNAL]; outside them, P1 alerts page the engineer on call.

### 14.6 Cost model

| Fixed monthly | Per booking |
|---|---|
| Supabase plan + compute + PITR | Payment gateway fee (online share) |
| ECS Fargate (2 web, 2 api, 2 worker), ALB, CloudFront, WAF | WhatsApp templates (about 8–12 per booking, plus match alerts), billed per message by Meta; no SMS (PD-59) |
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
| Domain unit | Every transition and guard in §7.1; pricing, bands and rounding; every posting rule E1–E29 incl. E4f, E6d, E23R, E25R and reversal rule codes; dues policy (both triggers, both roles, automatic lift, PD-58); restriction reasons; reliability threshold; claim-total rule; COD outbound E25 at most once; custody cap; allocation rule; withholding hook |
| Integration | Typed raw-SQL functions; raw-SQL registry; outbox and relay; idempotency incl. savepoint 4xx and concurrent duplicates; webhook ingestion; lease claim |
| Concurrency | Concurrent accepts (same parcel via request and via offer; same trip capacity; same traveler over the cap incl. AAP); accept vs trip cancel; accept vs withdraw; accept vs restriction; pickup vs sender cancel inside the sync window; payment capture vs expiry; both sides submitting codes at once (second returns success); double OTP verify; dues payment vs payout run; dispute vs completion sweep; two workers claiming the same deadlines; two sweepers on the same table (`plt_sweep_lease`); payout leg failing after netting-funded E15 and after netting-form E27; E23R deferred while a netting leg is open and on an IN_PAYOUT funded share, with the leg PAID and with it FAILED; compensation-netting E15 with the appeal upheld and reversed; E23R / E25R deferred on a compensation netting (FINAL and appeal-reversed); a dues item netted across both legs posts only after the last leg is final; netting-form E27 through compensation netting reversed by an appeal; DECIDED → FINAL only after the appeal window with no appeal pending |
| Failure path | Provider timeout → UNKNOWN → fetch (found / not found) for refunds, transfers, payouts and release instructions (incl. FAILED → new attempt ref, and terminal FAILED to finance after `CFG-REFUND-RETRIES`); SLA sweepers alert once per SLA period; leg-level partial failure; FAILED-then-SUCCEEDED payment; duplicate and out-of-order webhooks; webhook with database down (503); worker outage with payments due; provider unreachable at deadline (PD-31); deadlock retry; PITR restore + replay; offline queued verification after a pending report; dual messaging outage with an ops-issued code |
| Ledger properties | Random event sequences → balanced journals; party balance = Σ postings; payout never negative; contingent funded ≤ dues paid after every transaction (incl. failed legs, E7); terminal bookings leave zero held and escrow balances; write-off and revival |
| Contract | Each adapter against recorded sandbox responses |
| End-to-end | PRD §5 journeys in alpha mode: request and offer paths, recipient OTP, two-way codes, offline queue, short-halt acknowledgement, every outcome in table C.8.1 |
| Security | Authorisation matrix from the permission map; log redaction; recipient scope; admin host isolation; CSRF; codes never present in outbound messages |
| Load | NFR-PERF-01/02 at pilot sizing, including matching with per-result pricing |

The injectable clock is passed into SQL, so database time and application time cannot drift in tests. **Every PRD Section 4 acceptance criterion maps to at least one test**; the mapping lives in each module specification (§19).

---

## 16. Build sequence (1–2 engineers; PD-04, PD-36)

No dates; the timeline is not set.

1. **Foundation spike** (§14.1). Then the kernel: db, lockSet, typed SQL, outbox and relay, lease sweeper (`plt_sweep_lease`), idempotency, config, switches, crypto/KMS, audit, approvals **mechanism**, errors, stage guard, CI, deployment to the interim Render staging (§14.2a; AWS CDK comes with the migration before Stage A).
2. **access:** OTP, sessions, staff login with TOTP, profile, KYC stub, recovery, restriction reasons (`idn_restriction`). Placed early (Plan P2, ownership unchanged): the backoffice approvals table `adm_pending_approval` with the staff tables; the **comms** notification core.
3. **network + shipments:** master data and seeds, trips with route distance, ticket review, shipments, pricing and estimates, publish-time switches. Placed early (Plan P3): the backoffice review-item core (`ops_review_item`).
4. **marketplace (part 1):** matching, requests, offers, alerts, accept, expiry, with the concurrency suite. Placed early (Plan P4): the **reliability threshold** (`access.restrict(…, 'RELIABILITY', SYSTEM)`, `marketplace.reliability.threshold_reached`, the `RELIABILITY_REVIEW` item type); its decision command comes with the console (step 9).
5. **money:** payments (sandbox), ledger posting rules, refunds, webhooks, dues and links, dues policy (`money.dues-policy`), reconciliation skeleton, and — earlier than payouts (Plan P5) — **payable items and holds**, **release instructions** (state machine and `money.sweep-release-instructions`) and **`pay_person_fy_gross`**. Built for Stage A on the current funds-flow model while counsel reviews it (PD-36).
6. **custody:** deliveries, two-way codes, offline queue, pending sync, evidence and replica, recipient page with OTP. Placed early (Plan P6): the backoffice support-case core and the custody-raised review-item types (`EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP`; Plan P6-05).
7. **marketplace (part 2):** cancellations, missed handovers, returns, outcomes, completion (the marks they write run the step-4 threshold check), with the `RETURN_NEEDED` review-item type (Plan P7-03); **comms** (the rest: masked calling, timeline, analytics).
8. **money (payouts) + trust:** legs, per-payout items, the payout run's deductions release (on the step-5 release instructions), netting; disputes, compensation, appeals, custody resolution, fraud rules.
9. **backoffice:** essential admin console (§13.4) incl. switches, approvals screens and the reliability review decision; privacy, including **deletion and its cancellation** (Plan P9; the access commands `markPendingDeletion` and cancel deletion are built here).
10. **Stage A** (~2 weeks) → fixes → real adapters → STRIDE, pen test, drills → PRD §12.5 pilot readiness gate.

The early and late placements above follow Implementation Plan §10; each piece stays in its owning module.

---

## 17. Architecture decision log (AD-01..AD-28 accepted with v1.0; AD-29..AD-30 added in v1.1; AD-31..AD-36 added in v1.2; AD-37 added in v1.3)

Confirmed decisions applied, not changed: ARCH-01..12, D-xx, DEC-051, DEC-052, DEC-057, PD-01..PD-58, BR-01..BR-45.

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
| AD-09 | AWS ap-south-1: ECS Fargate, ALB, CloudFront, WAF; CDK in TypeScript (in force from the AWS migration before Stage A; interim hosting AD-37) |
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
| AD-24 | Lease-based sweeper claims (§7.6); lease storage refined by AD-33 |
| AD-25 | Emergency switches in the kernel with one-to-pause, two-to-resume (§7.7) |
| AD-26 | Idempotency with savepoint and stored business errors (§7.4) |
| AD-27 | Recipient token hashed + encrypted; link read contract; rotation command (§9.3) |
| AD-28 | Prisma for schema and migrations, typed raw SQL for locks; Kysely fallback by spike rule (PD-38) |
| AD-29 | Endpoint inventory §9.5 completed from the App Flow review (v1.1); new error codes `APPEAL_NOT_ALLOWED`, `CALLING_UNAVAILABLE`, `LOCATION_NOT_ACTIVE`, `CHOICE_ALREADY_MADE`, `ADDRESS_MEETING_CLOSED`, `TRIP_OVERLAP`, `RETURN_PLAN_EXPIRED`; `cancel_reason` `PARCEL_CANCELLED` |
| AD-30 | Live-location relay by Postgres LISTEN/NOTIFY with a 2-minute in-memory cache per API instance; never persisted (§8.9) |
| AD-31 | Restriction reasons in `idn_restriction` (`DUES`, `RELIABILITY`, `RISK`, `STAFF`); RESTRICTED exactly while a row is open; `access.restrict` / `access.liftRestriction`; `DUES` lifted only by the system; new error `ACCOUNT_RESTRICTED`; `GET /me` `restrictionReasons[]` (§7.1, §8.1) |
| AD-32 | Dues policy (PD-58) as the money-owned handler `money.dues-policy` on money's own event `money.dues.changed` (and the daily `money.dues-age`); a module may subscribe to its own events (§6.3, §8.6) |
| AD-33 | Sweeper leases in the kernel table `plt_sweep_lease`; sweepers read due rows through the owner's `listDue…` contract and change them only through the owner's command; no lease columns on owning tables (§7.6). Refines AD-24 |
| AD-34 | Netting-funded E15 items, and credits revived by E27 in its netting form (written-off dues of either role; s = 0 for traveler dues), wait for their payout leg (PAID or SETTLED_INTERNALLY); E7 reverses the E15 and E27 lines that leg's netting posted; items funded by compensation netting wait for the decision to be FINAL and an appeal reversal unfunds them; so "contingent funded ≤ dues paid" holds at all times. E23R (and E25R) is deferred while a netting leg of the dues item is open, the funded share is IN_PAYOUT, or a compensation netting of the item is not FINAL: the finding is recorded at once (`reversal_decided_at`), and the posting runs once none of these holds, re-checked on every leg result (money events) and compensation outcome (trust's downward call `marketplace.recheckDeferredReversals`) (after E7 or the appeal reversal on the restored state; PAID → `PAID_SHARE_RECOVERY` dues), so nothing is reversed twice (§8.5.4, §8.7) |
| AD-35 | Release-instruction state machine with UNKNOWN resolution by `fetchTransferByRef`, retry `FAILED → SUBMITTED` as a new attempt ref up to `CFG-REFUND-RETRIES`, then terminal FAILED to finance, sweeper `money.sweep-release-instructions`, lock rank 14 (§7.1, §8.7) |
| AD-36 | Reversal journals: E7, E23R, E25R keep their codes; every other compensating journal reuses the reversed entry's rule code with `reverses_entry_id`. COD outbound E25 at most once per booking (`e25:outbound:<bookingId>`) (§8.5.4, §8.8) |
| AD-37 | Interim hosting: until the AWS migration (Plan P10-00a, before Stage A and before any real person uses the system) the same Docker images run on Render with the §14.2a substitutes; AD-09 and AD-16 apply from the migration; no production on Render and no real personal data (product-owner decision, 8 Dec 2026) |
| AD-38 | WhatsApp-only messaging (PD-59): `platform/messaging` has one OTP and notification channel, WhatsApp through Meta's Cloud API directly, plus masked calling; no SMS adapter and no DLT; `SWITCH-OTP-FORCE-SMS` removed; failed deliveries are recorded and dead-lettered, never re-routed; the messaging incident opens when the WhatsApp channel fails. The port stays channel-neutral so SMS can return by a new PD (§6, §7.7, §8.1, §8.9, §13, §14.5) |

There are no separate ADR files for v1.0. This table is the record. Later changes follow §19 and are added here.

---

## 18. External items (structure final; values or approvals pending)

None of these change module boundaries, states or tables. Each changes a value, a vendor adapter or a gate.

| # | Item | Affects | Owner / when |
|---|---|---|---|
| X-1 | Payment vendor meeting the §8.5.2 hard criteria | money adapter | Product owner, OQ-19, before step 5 goes live in staging. v1.34 (money specification OP-1): P5 is built and merged on the `fake` adapter; the vendor's adapter, its recorded-response contract tests and the sandbox exit demo are a follow-up task once the vendor is chosen (a Razorpay test-mode account is available for trials only) |
| X-2 | WhatsApp (decided: Meta Cloud API direct, PD-59), masked calling, KYC (incl. re-match by reference), train data (schedule km + running status), routing, OCR vendors | adapters | OQ-19, before Stage A for sandboxes; before Stage P for live |
| X-3 | Counsel: funds-flow model (PD-36), car carriage (PD-22), railway/bus luggage rules, Aadhaar handling and hashing, face-reference retention, recipient data retention, abandoned-parcel process, call recording | gates, retention values | OQ-20, before Stage P |
| X-4 | CA: GST on fees, revenue timing, TDS/194-O applicability, PAN requirement, review of E1–E29 | tax lines, `CFG-TDS-ENABLED`, rates | OQ-20, before Stage P |
| X-5 | Numbers: price table, bands, sizes, weight caps, minimum commission, fees and shares, reserve, custody cap tiers, all PROPOSED config values | config seed | Product owner, OQ-12/16/17, before Stage P (startup check enforces) |
| X-6 | Pilot city pairs, stations, meeting points, city-pair distances | seeds | OQ-13, before Stage A |
| X-7 | Support and on-call hours | runbooks, alert routing | OQ-14 |
| X-8 | Spike results for each [VERIFY] | §14.1 rule outcomes: **resolved** by the spike report v1.0 (9 Dec 2026), except routing and train data (gate before Plan P3) and the AWS-only checks (Plan P10-00a) | Step 1 |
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
| 1.2 draft | 30 Nov 2026 | Cross-document audit fixes (§0.4), against PRD v2.4: COD outbound E25 on return or abandonment, once (`e25:outbound:<bookingId>`); payable items created ELIGIBLE and ELIGIBLE → VOID; E23R on an IN_PAYOUT item; restriction reasons (`idn_restriction`), `ACCOUNT_RESTRICTED`, `restrictionReasons[]`; PD-58 dues policy (`money.dues-policy`, `money.dues.changed`); reliability threshold and `RELIABILITY_REVIEW`; `TRAVELER_CLAIM_TOTAL`; `LOST_CLAIM_TOO_EARLY`; publish-time switches and `SWITCH-TRAVELER-ONBOARDING`; sender KYC at accept; ops trip cancel rows; `REGENERATE_NOT_ALLOWED`; `DELETE /me/deletion` and `DELETION_NOT_PENDING`; netting-funded E15 waits for its leg and E7 reverses it; reversal rule codes; release-instruction state machine and sweeper; `plt_sweep_lease`; `FEE_REVERSAL`; E20 label; lock ranks and flow rows; complete table inventories and references without FK; schema §0 refinements absorbed in §7.2, §7.6, §8.9, §11.4, §11.6; §13.4 staff commands; §12 startup keys; §6.4 approvals ownership; §16 early placements (Plan §10); naming; seven documents in §0.1 and §5; `dev` environment; SLA sweepers `trust.sweep-dispute-sla`, `backoffice.sweep-review-item-sla`; re-encryption job `platform.kms-reencrypt`; PD-57 location note; AD-31..AD-36 |
| 1.2 draft (round 2) | 30 Nov 2026 | Round-2 re-audit fixes (fix-spec S11, S12; §0.4 "Round 2" rows): lift restriction ⚠ (O, SA) split from reinstate suspended account ✋ (SA); E27 netting form, revived items wait for the leg, E7 reverses it; written-off traveler dues as E27 with s = 0; E25R wording for COD outbound; E23R / E25R deferred while a netting leg is open; E15 by compensation netting waits for FINAL; release-instruction retry and terminal FAILED; rank-14 inserts; `sla_alerted_at` on the SLA sweepers; cancel-deletion locks; new catalogue events and review-item mapping; recipient `LOST_CLAIM_TOO_EARLY` in custody; §16 aligned with Plan §10; AD-34, AD-35 updated |
| 1.2 draft (round 3) | 1 Dec 2026 | Round-3 final verification fixes (§0.4 "Round 3" rows): E23R / E25R deferral for compensation netting and re-check on every leg result and compensation outcome; `trust.dispute.final` / `.reversed`; E5 formula with written-off dues netted (Awo); appeal reversal of compensation-netting E27; "lift restriction" wording in §9.5; then the final check of these edits: trust's downward call `marketplace.recheckDeferredReversals` instead of a marketplace subscription to trust events; dispute finality and `trust.sweep-dispute-final` |
| **1.2** | 1 Dec 2026 | **Approved by the product owner** (together with the other six cross-document audit-fix documents; final verification rounds 1–3 in `docs/archive/reviews/cross-document/`) |
| 1.3 draft | 8 Dec 2026 | Interim hosting on Render until the AWS migration before Stage A (AD-37, new §14.2a); §4 hosting row, §14.1 two-step spike, §14.2 environments, §14.3 step 7, §16 step 1 |
| **1.3** | 8 Dec 2026 | **Approved by the product owner** (together with Architecture v1.3, TRD v1.2 and Implementation Plan v1.2: interim Render hosting) |
| 1.4 draft | 9 Dec 2026 | Foundation-spike outcomes (`docs/approved/technical-decisions/GOPARCEL_SPIKE_REPORT.md` v1.0): **PD-38 decision rule → keep Prisma** (runtime stays on Prisma + typed raw SQL; no move to Kysely); §11.5 drift mechanism (empty Prisma diff + registry existence check); §14.1 item 1 connection budget per role and during rolling deploys, pool sizes from configuration; §14.1 outcome paragraph; item 6 (routing and train data) moved to a gate before Plan P3; pg-boss [VERIFY] tags in §4 and §7 resolved; dev database now in Mumbai (§14.2, §14.2a); X-8 resolved |
| **1.4** | 9 Dec 2026 | **Approved by the product owner** (together with Spike Report v1.0, Architecture v1.4, TRD v1.3 and Implementation Plan v1.3: foundation-spike outcomes) |
| 1.6 Draft | 11 Dec 2026 | PD-59 / **AD-38** WhatsApp-only messaging (`docs/approved/technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0): no SMS adapter or DLT; WhatsApp through Meta's Cloud API directly; `SWITCH-OTP-FORCE-SMS` removed (§7.7); OTP for every purpose by WhatsApp (§8.1); messaging incident opens when the WhatsApp channel fails (§8.9, §14.5); notifications without SMS fallback (§13); §3 diagram, §4 AD-06 rationale, §6 `messaging`, §9 API table, §12 threat table, §15 cost, X-2 |
| **1.6** | 11 Dec 2026 | **Approved by the product owner** (together with PRD v2.5, Architecture v1.6, Schema v1.3, App Flow v1.2, Implementation Plan v1.4 and platform specification v1.4: WhatsApp-only messaging, PD-59) |
| **1.7** | 12 Dec 2026 | **Approved with the P2-03 pull request** (access specification 1.0, OP-3): access OTP error codes `OTP_INVALID`, `OTP_EXPIRED`, `OTP_LOCKED`, `OTP_ALREADY_USED`, `OTP_NOT_SENT` with their statuses in §9.1 |
| **1.8** | 12 Dec 2026 | **Approved with the P2-04 pull request** (product-owner decision on the client address; access specification OP-3): §9.4 client address behind proxies (`TRUST_PROXY_HOPS`, Express `trust proxy`, calibration, security caveat); §14.2a hop count on Render; `ACCOUNT_SUSPENDED` with its status in §9.1; `access.session.reuse_detected` in the §7.5 catalogue |
| **1.9** | 12 Dec 2026 | **Approved with the P2-05 pull request** (access specification OP-4 and §12): §7.2 rank 0.5 for the staff rows (`idn_staff_user`, then `idn_staff_role_grant`); `TOTP_INVALID` and `STATE_CONFLICT` with their statuses in §9.1 |
| **1.10** | 12 Dec 2026 | **Approved with the P2-06 pull request** (access specification OP-4): §7.2 rank 1 extended with the user's `kyc_record`, `usr_profile` and `usr_saved_recipient` rows, so a profile edit (user share → KYC record share → profile) and the KYC result (user share → KYC record update → profile) cannot interleave |
| **1.11** | 12 Dec 2026 | **Approved with the P2-07 pull request** (access specification §12, §13, OP-3): §7.5 catalogue names `access.kyc.verified` and `access.kyc.reverify_required` in full and adds `access.kyc.in_review` and `access.kyc.rejected`; §9.1 adds `KYC_UNAVAILABLE` (503) and `KYC_SESSION_NOT_ALLOWED` (409) and extends `STATE_CONFLICT` to KYC commands; §9.5 KYC row lists `KYC_SESSION_NOT_ALLOWED` |
| **1.12** | 12 Dec 2026 | **Approved with the P2-08 pull request** (access specification §9, §12, §13, OP-3, OP-10): §7.5 catalogue names `access.user.restricted`, `access.user.suspended` and `access.user.reinstated` in full and adds `access.user.personal_data_reset` (PD-42 reset → shipments); §9.1 adds `SELFIE_MISMATCH` (403) and `PHONE_IN_USE` (409); §9.5 recovery row lists both |
| **1.13** | 12 Dec 2026 | **Approved with the P2-08a pull request** (access specification §10, §12, OP-3): §9.1 adds `ACCOUNT_RESTRICTED` (403, `restrictionReasons`) and `RESTRICTION_NOT_LIFTABLE` (409) to the access codes |
| **1.14** | 12 Dec 2026 | **Approved with the P2-09 pull request** (comms specification OP-1, OP-6, OP-14, OP-16): §7.5 catalogue row `comms.notification.queued` (publisher and subscriber comms); §7.6 sweeper `comms.sweep-retry` on `ntf_notification`; §8.13 Meta template names in `ntf_template` (seeded), not config; §14.5 alerts for each dead-lettered notification and the notification failure rate |
| **1.15** | 14 Dec 2026 | **Approved with the P3-02 pull request** (shipments specification OP-9, OP-10): §8.4 band and price come from the current effective set in `prc_distance_band` / `prc_price_table`, which the handler `shipments.sync-price-config` projects from the config keys `CFG-DISTANCE-BANDS` and `PRICE_TABLE` (the source, with ADMIN-007 history) on `platform.config.changed`; §12 Stage P startup check: a stored value equal to the key's alpha-draft value counts as not set (shipments specification OP-9, network specification OP-22) |
| **1.16** | 14 Dec 2026 | **Approved with the P3-03 pull request** (network specification OP-1, OP-10, OP-17): §8.2 two consecutive stops in the same city fall back to the geodesic distance × 1.3 (OP-17); §8.14 the worker polls every PUBLISHED/WITHDRAWN/IN_PROGRESS train trip in the window, because network cannot read bookings (OP-10); §9.1 network code `ROUTE_NOT_SUPPORTED` 409 (OP-1; the other OP-1 codes are added with the tasks that raise them) |
| **1.17** | 14 Dec 2026 | **Approved with the P3-04 pull request** (network specification OP-1, OP-2, OP-4, OP-8, OP-9, OP-15): §7.1 trip transitions `PUBLISHED → PENDING_VERIFICATION` (ticket-related edit, OP-8) and `PENDING_VERIFICATION → EXPIRED` (first departure before review, OP-9); §7.2 `trv_vehicle` and `trv_vehicle_document` at rank 2 after the profile, stop and proof rows only under the trip lock (OP-2); §7.5 `network.trip.capacity_increased` named in full, new `network.trip.verified`, `network.trip.ticket_rejected`, `network.ticket.submitted` (OP-15); §9.1 network codes `TICKET_REQUIRED`, `TRIP_TOO_SOON`, `TRIP_LOCKED`, `TRIP_OVERLAP`, `VEHICLE_INSURANCE_EXPIRED`, `CANCEL_NOT_ALLOWED`, `TRAVEL_SETUP_REQUIRED` 409 and `KYC_REQUIRED` 403 (OP-1); §9.5 ticket upload completion route (OP-4) |
| **1.18** | 28 Dec 2026 | **Approved with the P3-05 pull request** (network specification OP-4): §9.5 vehicle-document upload completion route `POST /vehicles/{id}/documents/{docId}/complete` and `GET /me/travel-settings`; the vehicle and travel-settings rows also list `TRAVEL_SETUP_REQUIRED` and `ACCOUNT_RESTRICTED` (network specification §10.1) |
| **1.19** | 28 Dec 2026 | **Approved with the P3-06 pull request** (shipments specification OP-5, OP-7, OP-8, OP-18): §7.5 payload of `shipments.shipment.published` (OP-18); §9.1 shipments codes `DECLARED_VALUE_ABOVE_CAP` 400 and `DUES_BLOCKED` 403 (OP-7; `KYC_REQUIRED`, `CANCEL_NOT_ALLOWED` and `STATE_CONFLICT` also for parcels); §9.5 `GET /shipment-categories` (OP-8) and the parcel publish row's errors and SUSPENDED note (OP-5) |
| **1.20** | 28 Dec 2026 | **Approved with the P3-07 pull request** (shipments specification OP-7): §9.1 shipments code `QUOTE_UNAVAILABLE` 409 with the safe extra `reason`; §9.5 the parcel estimate's `RATE_LIMITED` |
| **1.21** | 28 Dec 2026 | **APPROVED by the product owner with the P3-08 pull request** (backoffice specification OP-5): §7.5 catalogue row `backoffice.review_item.sla_breached` `{ reviewItemId, type, overdueSeconds }` — the alert form of `backoffice.sweep-review-item-sla` (§7.6), with the metric `backoffice.review_item.sla_breached_total{type}` |
| **1.22** | 28 Dec 2026 | **APPROVED by the product owner with the P3-10a pull request** (backoffice specification OP-14, OP-6): §9.5 rows for the staff queues of P3 — review items (route distance), tickets, KYC reviews and vehicle documents — with their roles and errors |
| **1.23** | 28 Dec 2026 | **APPROVED by the product owner with the P3-09 pull request** (network specification OP-4): §9.5 rows for `GET /cities`, `GET /places` (built with P3-09 for the trip and parcel screens) and `GET /trains/{number}/schedule` (built with P3-03), as network specification §10.1 defines them |
| **1.24** | 28 Dec 2026 | **APPROVED by the product owner with the P4-01 pull request** (marketplace specification OP-5): §11.6 `bkg_booking` key fields add `declared_value_paise` — a snapshot of the parcel's declared value taken at request/offer (an OPEN or LOCKED parcel cannot change it), so the custody-cap view `bkg_v_traveler_exposure` reads only marketplace tables (§6.2 rule 2) |
| **1.25** | 29 Dec 2026 | **APPROVED by the product owner with the P4-02 pull request** (marketplace specification OP-6, OP-10, OP-16, OP-17, OP-18): §8.3 — ONLINE parcels need departure ≥ now + `CFG-BOOKING-CUTOFF` + `CFG-PAY-WINDOW`; a switch hiding every result → `SERVICE_PAUSED`, a paused mode omits legs and is listed in `pausedModes[]`; read views add `shp_v_open_shipment`, cash dues via `money.dues.cashThrottled`. §9.5 — the two matching lists take `?cursor` and `?resultKey` (`?sort` on the parcel view) and return `RATE_LIMITED`; the trip list adds `SERVICE_PAUSED` |
| **1.26** | 29 Dec 2026 | **APPROVED by the product owner with the P4-03 pull request** (marketplace specification OP-2, OP-13, OP-23): §9.1 — "Marketplace codes" table: `MAX_REQUESTS_REACHED`, `OFFER_LIMIT_REACHED`, `NO_LONGER_MATCHES`, `ALREADY_BOOKED`, `JOURNEY_TOO_SOON`, `CUSTODY_CAP_REACHED`, `REQUEST_EXPIRED` 409 and `SHORT_HALT_NOT_ACKNOWLEDGED` 400 with their safe extras; `NO_LONGER_MATCHES` `reason` and `STATE_CONFLICT` `bookingId` (OP-13); §7.5 — `marketplace.booking.*` names each event in full, adds `rejected` and `expired`, and gives the common payload (OP-23); §9.5 — the request, offer and reject rows list the codes they raise. No other change |
| **1.27** | 29 Dec 2026 | **APPROVED by the product owner with the P4-04 pull request** (marketplace specification §6, §15.1): §7.5 — `marketplace.booking.accepted` (`B + { paymentMethod, paymentDueAt? }`) and `marketplace.booking.confirmed` (`B + { paymentMethod }`) named as built events with their payloads |
| **1.28** | 29 Dec 2026 | **APPROVED by the product owner with the P4-05 pull request** (marketplace specification §10, §15.1, OP-23): §7.5 — `marketplace.booking.expired` named as a built event (P4-05 `marketplace.sweep-requests`); new row `marketplace.shipment.expired` (`{ shipmentId, senderId }`, from `marketplace.sweep-shipment-expiry`) |
| **1.29** | 29 Dec 2026 | **APPROVED by the product owner with the P4-07 pull request** (marketplace specification §12, §15.1, OP-29, OP-30): §7.5 — `marketplace.booking.custody_resolution_required` payload (booking payload plus `userId`, `trigger`) and comms as subscriber (the other party's `BOOKING_OPS_ATTENTION` message); new own event `marketplace.cascade.item_due` (OP-29). §8.1 — cascade order AAP bookings → trips → parcels → flag CONFIRMED (OP-30); a restricted sender's AAP parcel goes to DRAFT after it is unlocked |
| **1.30** | 29 Dec 2026 | **APPROVED by the product owner with the P4-08 pull request** (marketplace specification §7, §8.1, §15.1, OP-20): §7.5 — new own event `marketplace.reliability.mark_recorded` `{ markId, travelerId }`, emitted with each reliability mark; its subscriber `marketplace.check-reliability` is P4-08a. No other change |
| **1.31** | 29 Dec 2026 | **APPROVED by the product owner with the P4-08a pull request** (marketplace specification §8.2, §8.3, OP-21, OP-23): §7.5 — `marketplace.reliability.threshold_reached` gets its payload `{ travelerId, restrictionId, markCount }` and the handler name of its backoffice subscriber; comms removed from its subscribers (access already sends "account restricted"). No other change |
| **1.32** | 30 Dec 2026 | **APPROVED by the product owner with the P5-01 pull request** (money specification 1.0 OP-5, OP-6): §8.6 — one CREATED or PENDING attempt per booking (was PENDING only); reconciliation table adds `RETRIES_EXHAUSTED` (refund or release instruction failed on its last attempt; created with the last failure); §11.4 invariant row worded the same. Migration `20261230120000_money_tables` |
| **1.33** | 30 Dec 2026 | **APPROVED by the product owner with the P5-02 pull request** (money specification 1.0 OP-11, part): §7.5 — new catalogue row `money.dues.item_created` (emitted by the dues-charge entry point `MoneyLedger.postDuesCharge`, money specification §4.4); `money.dues.changed` payload `{ personId }` named. The remaining OP-11 events come with the tasks that emit them |
| **1.34** | 30 Dec 2026 | **APPROVED by the product owner with the P5-03 pull request** (money specification 1.0 OP-1, OP-11, part): §7.5 — new catalogue row `money.provider_event.received` (money's own event from the payment webhook); §8.6 — port gains `capabilities()` and `checkoutDescriptor` (OP-1, OP-16), adapters `fake` (local and CI) and the vendor's (sandbox and live); empty `PAYMENT_ADAPTER` outside local and CI = no provider configured until the vendor adapter exists; §18 X-1 — P5 on the fake adapter, vendor adapter as a follow-up task |
| **1.35** | 30 Dec 2026 | **APPROVED by the product owner with the P5-04 pull request** (money specification OP-2, OP-11, OP-19, part): §9.1 — "Money codes" table with `PAYMENT_WINDOW_CLOSED` 409 and `PAYMENT_UNAVAILABLE` 503 (`retryAfterSeconds`); §7.5 — `money.attempt.captured` payload and subscriber handler, new row `money.refund.requested`, `marketplace.booking.expired` also for PAYMENT_EXPIRED with `fromStatus`; §7.6 — `money.poll-pending` covers attempts, refunds SUBMITTED and dues links (OP-19). No other change |
| **1.36** | 31 Dec 2026 | **APPROVED by the product owner with the P5-05 pull request** (money specification OP-6, 1.3 §7.6): §7.6 `money.resolve-unknown` row — refunds UNKNOWN and FAILED with `attempt_no < CFG-REFUND-RETRIES`; §7.5 `money.refund.succeeded` / `.failed` payload; §8.6 Refunds — a later success on an earlier reference is applied once, a failure counts only for the current reference |

| **1.37** | 31 Dec 2026 | **APPROVED by the product owner with the P5-06 pull request** (money specification OP-11, part): §7.5 — new catalogue row `money.release.planned` `{ instructionId }` (money's own event, emitted by `MoneyReleases.plan`; subscriber `money.submit-release`, P5-06a) |
| **1.38** | 31 Dec 2026 | **APPROVED by the product owner with the P5-07 pull request** (money specification OP-2, OP-10, OP-11, OP-12, part): §9.1 — `NO_DUES_OWED` 409 row; §7.2 "Dues payment captured" — refund insert (`DUES_OVERPAYMENT`, rank 11) before the payable-item inserts (OP-10); §7.5 — `money.dues.paid` payload, subscribers comms only (OP-12, also §8.5 dues rule); new rows `money.link.cancel_due` (subscriber `money.cancel-link`) and `money.credit.lapsed` (comms) (OP-11) |
| **1.39** | 31 Dec 2026 | **APPROVED by the product owner with the P5-08 pull request** (money specification OP-2, OP-11, OP-14, part): §9.1 — `BENEFICIARY_INVALID` 409 row (safe extra `reason`); §9.5 — the beneficiary row lists `GET /me/beneficiaries` and `POST /me/beneficiaries/{id}/verify` (OTP + selfie need a second step, OP-14); §7.5 — rows `money.beneficiary.verified` (comms `PAYOUT_ACCOUNT_CHANGED` when replaced) and `money.beneficiary.name_review_needed` (backoffice `BENEFICIARY_NAME_REVIEW`); §8.1 — a name mismatch goes to ops review |
| **1.40** | 31 Dec 2026 | **APPROVED by the product owner with the P6-01 pull request** (custody specification OP-1, OP-11): §11.6 — `cur_delivery` adds shipment_id, trip_id, sender_id, traveler_id (copied once from the booking; custody needs the parties, the shipment and the trip without reading `bkg_booking`); `cur_handover_stage` lists sync_alerted_at and report_pending_at. Database Schema v1.19 |
| **1.41** | 1 Jan 2027 | **APPROVED by the product owner with the P6-02 pull request** (custody specification OP-2, OP-16, OP-27): §9.1 — custody code table with `REGENERATE_NOT_ALLOWED` and `REGEN_LIMIT_REACHED` (409; the other custody codes join with P6-03 onwards); §7.5 — row `custody.handover.codes_regenerated` `{ deliveryId, stage, round, by }`; custody (`custody.on-trip-delay`) added as a subscriber of `network.trip.delay_reported`; §8.9 — car trips reveal at confirmation, a delay never postpones a reveal |
| **1.42** | 1 Jan 2027 | **APPROVED by the product owner with the P6-03 pull request** (custody specification OP-2, OP-3, OP-4, OP-6, OP-16, OP-18, OP-23): §7.2 — new rank 17.5 `pay_person_fy_gross` (OP-6); new flow row "Cash received" (booking → delivery → cash_confirmation insert, OP-3); "Pickup" and "Delivery" rows lock the cash confirmation instead of inserting it (OP-3) and end with `pay_person_fy_gross` (17.5) → party balances (OP-6); in "Delivery" the early-delivery hold comes before the ESCROW payable item, which is then created ON_HOLD; §7.5 — rows `custody.handover.locked_out` `{ deliveryId, bookingId, stage, round }` (OP-16, OP-23), `custody.delivery.exception_opened` `{ deliveryId, bookingId, cause, reportId }` (OP-16, OP-18), `marketplace.cash.confirmed` `{ bookingId, deliveryId, stage, amountPaise, senderId, travelerId }` (OP-16); custody delivery payloads carry `bookingId`, `.sync_overdue` adds `cause` (`DEADLINE_PASSED` \| `LATE_VERIFICATION`) (OP-16, OP-23); §6.3 row 2, §8.1 cascade step 4 and pickup block — `DUES`-only exception (OP-4); §8.9 — lockout emits `custody.handover.locked_out`, a late offline verification is flagged `LATE_SYNC` and emits `custody.delivery.sync_overdue` (`LATE_VERIFICATION`), future `claimed_at` clamped (OP-23); §8.15 — amount E, FY in IST, rank 17.5, exactly once (OP-6); §9.1 — custody codes `CODE_INVALID` 422, `CODE_LOCKED` 423, `PICKUP_BLOCKED_ACCOUNT` 403, `CASH_NOT_CONFIRMED` 409 (OP-2, OP-3); §9.5 — `cash-received` row (body `{ stage }`, own transaction, required before code entry; OP-3) and `CASH_NOT_CONFIRMED` on the handover row; §7.5 — `marketplace.booking.picked_up` and `marketplace.booking.delivered` named as built events (P6-03, payload `B`) |
| **1.43** | 1 Jan 2027 | **APPROVED by the product owner with the P6-04 pull request** (custody specification §7, OP-10, OP-11, OP-16): §7.5 — new catalogue row `marketplace.pending_report.held` / `marketplace.pending_report.superseded` `{ pendingReportId, bookingId, type, applyAt, senderId, travelerId }` (comms `REPORT_HELD` / `REPORT_SUPERSEDED`); the custody row gives the `custody.delivery.handover_claimed` payload; §8.9 — pending-sync reports stay PENDING (hourly re-check) and out-of-window reports answer `CANCEL_NOT_ALLOWED` until P7-02/P7-03 (OP-10), `apply_at` follows a later `sync_due_at`, one PENDING report per booking and type; offline step 5 — stages holding a pending report are not alerted (`report_pending_at`, OP-11) |
| **1.44** | 1 Jan 2027 | **APPROVED by the product owner with the P6-05 pull request** (custody specification §8, §17, OP-16): §7.5 — new catalogue row `custody.delivery.approach_reported` `{ deliveryId, bookingId, stage, kind }` with its comms subscriber; §8.9 "Seat reveal and approach" — the seat comes from `trips.revealSeat` (the former name `getSeatForCounterparty` corrected) and only after `seat_revealed_at`; approach taps and the sync/overdue alerts are recorded once per stage round / delivery |
| **1.45** | 1 Jan 2027 | **APPROVED by the product owner with the P6-06 pull request** (custody specification §9, OP-12, OP-13): §8.10 step 2 handover slot at verification; step 3 replication through `platform.file.verified`, embedded-metadata refusal; step 6 EXCEPTION deliveries as the open-case set until P8; step 7 the kernel signing port with a local Ed25519 key instead of a KMS key now, bundle format and verifier; §9.5 rows for the staff evidence view and the signed export |
| **1.46** | 1 Jan 2027 | **APPROVED by the product owner with the P6-07 pull request** (custody specification §10, §11, OP-8, OP-9, OP-29): §8.11 the delivery deadline of a lost-parcel claim = `expected_arrival_at` at report time (OP-9); §9.1 `LOST_CLAIM_TOO_EARLY` (409, `reportableFrom`); §9.3 step 8 — recipient-link resolution through the kernel port `RecipientResolver`, generic 404, the `gp_rs` cookie (secret only in the header, blind-index kind `RECIPIENT_SESSION`), several sessions per delivery, the session check before idempotency; §9.5 `POST /recipient/{token}/handover-claim` (PD-27) and `GET /admin/support-cases[/{id}]` (S, O, SA; the detail read audited; OP-29) |
| **1.47** | 1 Jan 2027 | **APPROVED by the product owner with the P6-09a pull request** (custody specification §13, §14, OP-33): §9.5 rows `GET /admin/deliveries[/{id}]` (`DELIVERY_VIEW`, S, O, F, SA; list ids only, detail audited) and the `GET /deliveries/{id}` note (first names, seat after reveal, `clientConfig`) |
---

**End of GoParcel Architecture and Technical Design v1.4 (Approved, 9 December 2026).**
| **1.5** | 10 Dec 2026 | **Approved by the product owner** with the platform module specification v1.0 (its open points OP-1 and OP-7): kernel error codes and problem+json body in §9.1 (OP-1); `apps/fake-providers` in the §5 repository layout (OP-7) |

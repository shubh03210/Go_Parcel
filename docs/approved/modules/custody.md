# GoParcel — Module Specification: `custody` (deliveries, handover stages and codes, offline handover, evidence, recipient access) and the support-case core

| | |
|---|---|
| Version | **1.8 — APPROVED** by the product owner with the P6-09 pull request (the P6-09 screens as built §12.2: guarded CSP with `STORAGE_ORIGIN` for the handover and recipient pages §10.7, `GET /trips/{id}/handovers` built §14, the booking body's `deliveryId` and the cash amount in the party view; tests T-E2E-CUS-04 … 06, T-TRH-01 §21; v1.7 archived unchanged at `docs/archive/modules/custody_v1.7.md`). v1.7 was approved by the product owner with the P6-09a pull request (delivery monitor backend §13 as built: keyset pages, view rules, `early` driven by backoffice, `CustodyMonitor.summaries`, staff command `DELIVERY_VIEW`, the audited detail, two stage indexes; the party view `GET /deliveries/{id}` built here with `clientConfig` for the §12.1 camera and photo queue; v1.6 archived unchanged at `docs/archive/modules/custody_v1.6.md`). v1.6 was approved by the product owner with the P6-08 pull request (camera pipeline and offline queue details found while building §12.1: entry kinds and send order, answer classes, outcomes without the code, recipient entries keyed by a hash of the link, the service-worker flush, upload cycles and keys; v1.5 archived unchanged at `docs/archive/modules/custody_v1.5.md`). v1.5 was approved with the P6-07 pull request (recipient-access details found while building §10 and §11: kernel link resolution, session cookie handling, OTP and report rules, the recipient view fields, the support-case subscribers and staff reads; v1.4 archived unchanged at `docs/archive/modules/custody_v1.4.md`). v1.4 was approved with the P6-06 pull request, v1.3 with the P6-05 pull request, v1.2 with the P6-04 pull request, v1.1 with the P6-03 pull request; v1.0 on 31 Dec 2026 at the P6 spec gate (pull request #84). |
| Status | Approved; in force from `docs/approved/modules/`. OP-1 … OP-36 (§23) accepted as recommended (incl. OP-3: a separate cash-received tap before code entry; OP-4: a DUES-only restriction does not block pickups of bookings confirmed earlier and does not flag live bookings; OP-13: signed evidence export with a local Ed25519 key). [PROPOSED] values in §22 apply until the product owner changes them. Changes the open points make to other approved documents are written in the pull request of the task that needs them |
| Date | 2 Jan 2027 |
| Covers | Implementation Plan v1.19 tasks **P6-01** (custody tables, FKs `bkg_booking.delivery_id` and `ops_review_item.delivery_id`, `ops_support_case`, `ops_support_message`), **P6-02** (delivery creation on CONFIRMED — completes the P4/P5 stubs — stage times, codes, recipient token and link, counterparty regenerate), **P6-03** (marketplace use cases `recordPickup` / `recordDelivery` / `recordReturn`, `custody.verifyCode`, pickup account check, cash confirmation, E8, E9, E2, `pay_person_fy_gross`), **P6-04** (pending-sync reports, handover claims, `marketplace.sweep-pending-reports`), **P6-05** (seat reveal, approach taps, `custody.sweep-reveal` / `-sync` / `-overdue`, plausibility, early-delivery hold, five review-item types and their backoffice subscribers; v1.3: also the §17 delivery messages `SEAT_REVEALED`, `TRAVELER_APPROACHING` / `TRAVELER_ARRIVED`, `DELIVERY_OVERDUE` and the P6-03 events' `CASH_CONFIRMED`, `PICKED_UP`, `DELIVERED`), **P6-06** (evidence, `custody.sweep-photos`, integrity-sweep source, staff access log, signed evidence export), **P6-07** (recipient access: link, OTP, session, codes, regenerate, report; backoffice support-case subscriber for the recipient report and for `access.recovery.rematch_failed`), **P6-08** (camera pipeline and offline queue in `packages/ui`), **P6-09** (screens), **P6-09a** (delivery monitor backend), **P6-10** (tests and the P6 exit) |
| Sources | PRD v2.17 HAND-001 … HAND-013, PAY-003, PAY-004, DISP-001 (lost-claim timing, claim types), SUP-001, SUP-002, BOOK-005 (pending sync), AUTH-005, PRIV-003, BR-05, BR-11, BR-14, BR-15, BR-29, BR-38, BR-40, BR-41, BR-42, PD-03, PD-11, PD-12, PD-26, PD-27, PD-28, PD-29, PD-51, PD-57, PD-58, PD-59, §3.5 role matrix, Appendix A (`CFG-SEAT-REVEAL-LEAD`, `CFG-HANDOVER-*`, `CFG-CODE-REGEN-MAX`, `CFG-RECIPIENT-LINK-TTL`, `CFG-PHOTO-MAX-KB`, `CFG-UPLOAD-RETRY-MINUTES`, `CFG-PACKING-MAX-GAP-MINUTES`, `CFG-DELIVERY-EARLY-TOLERANCE`, `CFG-DELIVERY-OVERDUE-GRACE`, `CFG-LOST-CLAIM-GRACE`, `CFG-CASH-DISPUTE-MINUTES`, `CFG-OPS-CODE-TTL-MINUTES`, `CFG-DISPUTE-SLA-DAYS`, `CFG-DISPUTE-WINDOW`, `CFG-EVIDENCE-RETENTION-DAYS`, `CFG-OTP-*`, `CFG-DUES-BLOCK`); Architecture v1.39 §6.1, §6.3 (rows 11, 14, 15), §7.1 (delivery, booking, shipment), §7.2 (lock order, pickup, delivery, code regeneration, return rows), §7.4, §7.5, §7.6, §8.1 (PD-26), §8.5.4 (E2, E8, E9), §8.8, §8.9, §8.10, §8.11 (lost claims), §8.15, §9.1, §9.3, §9.5, §10, §11.3, §11.6, §13.2, §13.4; Database Schema v1.18 §1.2, §1.3, §1.3a, §2, §3.4, §6.1 (`pay_cash_confirmation`, `pay_person_fy_gross`), §6.2 (`ldg_dues_item`), §8.1, §8.4, §9, §10; App Flow v1.14 §2.4, §3.3, §4, §5.3–§5.6, §6.6–§6.8, §7, §9, §10, §11.1, §11.2, §12.2; Implementation Plan v1.19 P6 (rows and Exit), P7-02, P7-03, P7-06, P8-03, P8-05, P9-02, P9-03, P9-07; TRD v1.6 (TD-12, Serwist PWA, native `fetch`); platform specification v1.13 (`db`, `outbox`, `jobs`, `sweep`, `idempotency` incl. `afterRollback`, `crypto`, `files`, `messaging`, `config`, `clock`, `rate-limit`, `errors`, `audit`); access specification v1.14 §4, §14 (`otp.issue` / `otp.consume` purpose `CODE_REGEN`, `getUserStatus`, `getKycStatus`, `getPublicIdentities`, `getContactForNotification`); network specification v1.5 §11.3 (`trips.getFacts`, `trips.revealSeat`, `trips.complete`, `network.trip.delay_reported`); shipments specification v1.6 §6.5 (`lock`, `markPickedUp`, `close`), §11.2 (`shipments.getRecipientContact`); marketplace specification v1.2 §2.1, §6.1 step 15, §10.3, §12.2, §18.3, OP-33; money specification v1.8 §4.4, §8, §11, §20 (OP-30); backoffice specification v1.4 §2–§5, §13–§14; comms specification v1.1 §6.2; code read for exact names: `apps/api/src/modules/custody/{CLAUDE.md,contracts/index.ts}`, `apps/api/src/modules/money/contracts/index.ts`, `packages/contracts/src/{config,errors}.ts` |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents (architecture §19 step 1). Where an approved document already fixes a rule (the delivery state machine, the lock order, PD-11/PD-26/PD-27/PD-29, the posting rules E2/E8/E9, the evidence steps of arch §8.10), this spec cites it and does not restate it.
- Anything that would **change** an approved document — including other modules' specifications (marketplace, money, backoffice, access, comms) — is listed in **§23 Open points** with a recommendation; "**Doc change**" names the document. Accepted points are written in the pull request of the task that needs them.
- "custody" = `apps/api/src/modules/custody/`, layer **L5**, owning `cur_` (arch §6.1). It may call `platform`, `access`, `network` and `shipments` (arch §6.3). It **never calls** `money`, `marketplace`, `trust` or `backoffice`, and never reads `bkg_booking`. Every flow that changes a booking, a shipment or money together with custody state — pickup, delivery, return, cash confirmation, reports, the early-delivery hold — is a **marketplace** use case (L6) that locks in arch §7.2 order and calls custody's commands (arch §7.1 "transitions are run by marketplace use cases").
- The **support-case core** (`ops_support_case`, `ops_support_message`) belongs to **backoffice** (L8, schema §8.4). P6 builds it because the recipient report is its first user (Plan P6-01, P6-07); it is specified in §11 of this document and becomes a backoffice specification change at approval (**OP-17**).
- Names in `code` that are states, errors, events, config keys or templates are defined **only** in `packages/contracts`. ✓ = already in an approved document or in code; every other name is **new** and listed in §20.
- Every time comes from the kernel `Clock`. Device times (`claimed_at`, `captured_at`) are stored as evidence only; custody and every deadline use server time (arch §8.9, §8.10; BR-11).
- Codes, recipient tokens, recipient phone numbers and names never appear in logs, events, metrics, error extras or outbound messages (BR-42, arch §7.5, §10.3).
- **Payment vendor not chosen** (money OP-1): every money call of P6 goes through money's contracts; P6 is built and tested on the fake payment adapter. **Messaging** is WhatsApp-only (PD-59); local and CI use the console adapter.
- **Copy:** English copy comes from the team; Hindi only from a native speaker — never machine-translated (CLAUDE.md). Templates added in P6 are seeded in English only.

---

## 1. Scope

### 1.1 In scope (P6)

| Area | Plan task | Delivered in P6 |
|---|---|---|
| Tables `cur_delivery`, `cur_handover_stage`, `cur_handover_code`, `cur_handover_claim`, `cur_custody_event`, `cur_evidence`, `cur_evidence_access`, `cur_recipient_otp`, `cur_recipient_session`, `cur_sensitive_access`, `cur_state_event`; FKs `bkg_booking.delivery_id`, `ops_review_item.delivery_id`; `ops_support_case`, `ops_support_message` (§2) | P6-01 | Full (+ the column and table additions of **OP-1**, **OP-7**, **OP-11** if accepted) |
| Delivery creation on CONFIRMED (cash accept, online capture), stage rows and times, code pairs, recipient token, recipient link through comms, trip-completion read, delay updates, backfill of P4/P5 bookings (§4) | P6-02 | Full; completes `custody.createDelivery` and `custody.tripDeliveriesTerminal` (marketplace §18.3, money §20.3) |
| Code display, verification contract, counterparty regenerate with `CODE_REGEN` OTP (§5) | P6-02, P6-03 | Full for the sender (PICKUP, RETURN); the recipient's regenerate is §10 (P6-07). Ops regenerate, ops-issued code, rotate and resend link are **P9-03** (contracts and commands) |
| Marketplace use cases: cash confirmation, `recordPickup`, `recordDelivery`, `recordReturn`; E8, E9, E2; `pay_person_fy_gross` (§6) | P6-03 | Full. `recordReturn` is reachable only once a RETURN stage exists (return plans are P7-03); P6 tests it on a seeded RETURN stage |
| Pending-sync reports and handover claims; `marketplace.sweep-pending-reports` (§7) | P6-04 | Reports are **stored and superseded**; applying an unverified report is the P7-02/P7-03 cancellation and missed-delivery flows (Plan "Stub →"), **OP-10** |
| Seat reveal, approach taps, sync and overdue alerts, early-delivery plausibility and hold, packing gap; review-item types `EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP` and their backoffice subscribers (§8); the §17 delivery messages (v1.3) | P6-05 | Full; decisions are **P9-02**. The packing-gap check is built as a step the P6-06 evidence `complete` calls; `custody.delivery.photo_missing` is emitted from P6-06 (its review item is built here) |
| Evidence: upload, checksum, replica, missing-photo sweep, integrity-sweep source, staff access log, signed export (§9) | P6-06 | Full (export signing key **OP-13**) |
| Recipient access: token, OTP (supersede pattern), session, codes after a tap, regenerate, report (§10) | P6-07 | Full; claim-type reports go to disputes from **P8-03** (**OP-8**) |
| Support-case core and its two subscribers (recipient report, `access.recovery.rematch_failed`) (§11) | P6-01, P6-07 | Core and subscribers; user endpoints are **P8-05**, the staff queue and commands **P9-07** (**OP-29**) |
| Camera pipeline and offline queue (§12.1) | P6-08 | Full |
| Screens `/deliveries/:id/pack`, `/pickup`, `/deliver`, `/return`, `/report`, `/evidence`, `/trips/:id/handovers`, `/r/:token`, `/admin/deliveries` (§12.2) | P6-09 | Full for the P6 actions; buttons whose backend is P7 are hidden (**OP-19**) |
| Delivery monitor backend (§13) | P6-09a | Full |
| Tests, P6 exit (§21) | P6-10 | Full |

### 1.2 Out of scope here

| Item | Where |
|---|---|
| Applying a pending report at its deadline (cancellation rows, no-show, recipient missed), decline at pickup (`INSPECTION_REFUSED`, `MISMATCH`, `CASH_NOT_PAID`), cancellation review, E10–E13 | P7-02 |
| Missed delivery and choices (`/deliveries/:id/missed`, `missed-choice`), traveler-caused miss, recipient refused / COD refused, return plans, RETURN stage creation, outcomes, E20, E23, E25, E28, `RETURN_NEEDED`, `marketplace.sweep-missed-collection` | P7-03 |
| Completion sweep (E3, platform-share release), reopen custody (marketplace half) | P7-04 |
| Masked calls, quick messages, live-location relay (`/call`, `/messages`, `/location` on `/deliveries` and `/recipient`) | P7-06 |
| Disputes (incl. cash disputes within `CFG-CASH-DISPUTE-MINUTES`, `pay_cash_confirmation.disputed_at`), `trust.reopenCustody`, the trust subscriber for claim-type recipient reports, risk flag for repeated lockouts, recipient evidence uploads with a claim | P8-03, P8-04 |
| Support cases for users (`POST/GET /support/cases`, messages) | P8-05 |
| Review-item decisions (incl. the early-delivery hold release) | P9-02 |
| Staff interventions: resend / rotate recipient link, ops-issued delivery code during a messaging incident, staff regenerate codes; messaging incident open/close; the dual-outage failure-path test | P9-03 |
| Staff support queue `/admin/support`, delivery commands on screens | P9-07 |
| Evidence retention and legal-hold deletion job | P9 (`backoffice.retention`) |
| S3 replica with Object Lock, AWS KMS adapters | P10-00a (no hosting change is made or proposed here) |

### 1.3 Dependencies

| Needs | From | Used for |
|---|---|---|
| `getUserStatus` ✓, `getKycStatus` ✓ (PD-26 pickup check, through marketplace); `otp.issue` / `otp.consume` ✓ purpose `CODE_REGEN` ✓ (contextRef `delivery:<id>:<stage>`); `getPublicIdentities` ✓ (first names); `getContactForNotification` ✓ (comms) | access spec §14 | §5.3, §6, §10, §12 |
| `trips.getFacts(tripId)` ✓ (stops with sched/est times, mode), `trips.revealSeat(tripId, bookingId, viewer)` ✓ (logged `SEAT_REVEAL`), `trips.complete` ✓ (marketplace), `network.trip.delay_reported` ✓ | network spec §11.3, §13 | §4, §8 |
| `shipments.getRecipientContact(id, viewer, purpose)` ✓ (logged) | shipments spec §11.2 | recipient OTP (§10.2), comms recipient link |
| `MoneyLedger.postDuesCharge` ✓ (E8, E9), `MoneyPayables.create` ✓, `MoneyHolds.place` ✓, `money.dues-policy` ✓ (P5-07a); new: cash confirmation, E2 earning, FY gross (**OP-5**) | money spec §4.4, §8, §11 | §6 (called by marketplace only) |
| Kernel `db` (`lockSet` ranks 8, 9 ✓ in `lock-order.ts`), `outbox`, `jobs`, `sweep` (`plt_sweep_lease`), `idempotency` (incl. `afterRollback` for attempt counters, schema §1.3a), `crypto` (envelope encryption, blind index, a signing port **OP-13**), `files` (`createUploadUrl`, `verifyUpload`, `scheduleReplication`, `createDownloadUrl`, integrity-sweep source registry), `messaging` (WhatsApp port, console adapter), `config`, `clock`, `rateLimit`, `audit`, `metrics` | platform spec v1.13 | throughout |
| Review-item framework ✓ (`REVIEW_ITEM_SOURCES`, SLA sweeper) | backoffice spec §4, §5 | §8.6 |
| Comms notification core ✓, `RECIPIENT` rows with `deep_link_path = recipient:<deliveryId>` ✓ | comms spec §6.2 | §4.5, §17 |
| `apps/fake-providers` ✓ (KYC stub for nothing here; the fake payment adapter for the online journeys) | Plan P1-03, P5-03 | E2E |

### 1.4 What exists today (P4/P5 skeleton)

`custody.module.ts` provides only `CustodyDeliveries` (`contracts/index.ts`): `createDelivery(booking: DeliveryRequest): Promise<void>` — a **no-op** called by the cash accept (P4-04) and the capture handler (P5-04), so CONFIRMED bookings have `bkg_booking.delivery_id` NULL — and `tripDeliveriesTerminal(tripId, liveBookingIds)`, which returns `liveBookingIds.length === 0` (read by `marketplace.sweep-trip-progress`, P4-05). `DeliveryRequest` carries `bookingId`, `shipmentId`, `tripId`, `senderId`, `travelerId`, `paymentMethod`. No `cur_*` or `ops_support_*` table exists. Lock ranks 8 (`cur_delivery`) and 9 (`cur_handover_stage`, `cur_handover_code`) and rank 0 (`ops_support_case`) are in `lock-order.ts`. Every custody config key of PRD Appendix A is already in `config.ts` ✓. `bkg_pending_report` exists empty (P4-01); `pay_cash_confirmation` and `pay_person_fy_gross` exist empty (P5-01). The tests in `apps/api/test/marketplace/accept.test.ts` assert the stub behaviour so its replacement is visible.

---

## 2. Database (P6-01)

### 2.1 Tables

Every table and column is as Database Schema §8.1 / §8.4 ✓ with the conventions of schema §1.2 (std, append, sweep). Only the details beyond the schema are written here.

| Table | P6 detail beyond the schema |
|---|---|
| `cur_delivery` (std, sweep) | **Adds** `shipment_id uuid NOT NULL` FK → `shp_shipment`, `trip_id uuid NOT NULL` FK → `rte_trip`, `sender_id uuid NOT NULL`, `traveler_id uuid NOT NULL` (FK → `idn_user`) (**OP-1**: custody cannot read the booking, but needs the parties for authorisation, the shipment for the recipient phone and the trip for stops and seat). `booking_id` stays FK-less (UNIQUE ✓, orphan check). `expected_arrival_at timestamptz NOT NULL` (§4.2). `recipient_token_hash bytea NOT NULL` (SHA-256), `recipient_token_enc bytea NOT NULL` (AAD `cur_delivery.recipient_token_enc:<id>`). `early_delivery_flag boolean NOT NULL DEFAULT false`. Columns of P7 flows (`exception_cause`, missed-choice columns, `collection_deadline_at`, `collection_place_id`) are created now and stay NULL in P6 (except `exception_cause` set by the exception report, **OP-18**). Indexes: due `(expected_arrival_at) WHERE status = 'IN_TRANSIT' AND overdue_alerted_at IS NULL` ✓ (schema §1.3a); `(trip_id)`, `(sender_id)`, `(traveler_id)`, `(status, updated_at)` for the monitor |
| `cur_handover_stage` (std, sweep) | `attempts smallint NOT NULL DEFAULT 0`, `regenerated_count smallint NOT NULL DEFAULT 0`, CHECK `regenerated_count >= 0`. **Adds** `report_pending_at timestamptz NULL` (**OP-11**). Due indexes ✓: `(seat_reveal_at) WHERE seat_revealed_at IS NULL`; `(sync_due_at) WHERE verified_at IS NULL AND sync_alerted_at IS NULL` (adds the `sync_alerted_at` filter so each stage alerts once). (v1.7, P6-09a monitor) `(window_starts_at)` (the `today` view) and `(sync_due_at) WHERE verified_at IS NULL` (pending sync, claims and lockouts scan only unverified rounds; the sweeper index misses alerted rounds) |
| `cur_handover_code` (std) | `code_enc` AAD `cur_handover_code.code_enc:<id>`; `code_hmac = blindIndex(HANDOVER_CODE, <stageId>:<code>)` with its own blind-index key (schema §1.3a "other blind indexes each have their own key"); `ops_issued boolean NOT NULL DEFAULT false`. Regeneration **updates** both rows of the stage round in place (UNIQUE `(handover_stage_id, side)` ✓), so `version` counts regenerations per side |
| `cur_handover_claim` (append) | `claimed_at` = device time (may be NULL when the device sends none: then server time, flag `NO_DEVICE_TIME` in the response only) |
| `cur_custody_event` (append) | `type` CHECK as schema; P6 writes `PICKED_UP`, `DELIVERED`, `RETURNED`, `EXCEPTION_OPENED` (exception report, **OP-18**). `flags text[]` values `LATE_SYNC` (verified − claimed > `CFG-HANDOVER-SYNC-MINUTES`), `EARLY_DELIVERY`, `OPS_CODE`, `OFFLINE` (submission carried a `claimedAt`) |
| `cur_evidence` (std, sweep) | `uploaded_by_actor_type`, `uploaded_by_actor_id` (schema "uploaded_by_actor_*"); `object_key text NULL` until the upload URL is issued, then `evidence/<deliveryId>/<evidenceId>.<ext>` (arch §8.10 step 2); `sha256 bytea NULL`, `size_bytes integer NULL`; `legal_hold boolean NOT NULL DEFAULT false`. Due index `(due_at) WHERE status = 'PENDING' AND flagged_at IS NULL` (adds `flagged_at` so each slot flags once, **OP-12**). Index `(delivery_id, stage)` ✓ |
| `cur_evidence_access` (append) | `reason_code` CHECK `EVIDENCE_ACCESS_REASONS` (`DISPUTE`, `SUPPORT_CASE`, `REVIEW_ITEM`, `CUSTODY_RESOLUTION`, `LEGAL`, `INTEGRITY`, `EXPORT`) (**OP-36**); `note text NULL` (no personal data, UI hint) |
| `cur_recipient_otp` (std) | `code_hmac = otpHash(code, id)` as `idn_otp_challenge` (access spec §4); `max_attempts` = `CFG-OTP-MAX-ATTEMPTS` ✓ at insert; **adds** `delivery_failed_at timestamptz NULL` (as access OP-5 for `idn_otp_challenge`) |
| `cur_recipient_session` (std) | `session_hmac` = HMAC of the 256-bit session secret (kernel blind-index key `RECIPIENT_SESSION`); `device_hash` = HMAC of the user-agent string (support display only); `revoked_at` set by link rotation (P9-03) |
| `cur_sensitive_access` (append) | `kind` ✓; `purpose` = `ui`, `notification:<id>`, `staff:<reason>` |
| `cur_recipient_report` (append) **new** (**OP-7**) | `delivery_id uuid NOT NULL` FK, `session_id uuid NOT NULL` FK → `cur_recipient_session`, `type text NOT NULL` CHECK `RECIPIENT_REPORT_TYPES` (§10.6), `description_enc bytea NOT NULL` (AAD `cur_recipient_report.description_enc:<id>`), `claimed_amount_paise integer NULL`, `created_at` | Index `(delivery_id, created_at)`. Read by backoffice (support case) and trust (P8) through `custody.reports.get` |
| `cur_exception_report` (append) **new** (v1.1, **OP-18**) | `id uuid` PK, `created_at timestamptz NOT NULL`, `delivery_id uuid NOT NULL` FK → `cur_delivery`, `cause text NOT NULL` CHECK IN (`LOSS_REPORTED`, `DAMAGE_REPORTED`), `description_enc bytea NOT NULL` (AAD `cur_exception_report.description_enc:<id>`), `reported_by_user_id uuid NOT NULL` FK → `idn_user` | Indexes `(delivery_id, created_at)`, `(reported_by_user_id)`. Written by `custody.openException` (§6.5); read by backoffice (the `CUSTODY` support case, P6-07) through `CustodyReports.getException(reportId)`, because events may not carry text (arch §7.5). Database Schema v1.20 §8.1 |
| `cur_state_event` (append) | schema §1.3 format; `aggregate_type` `delivery`, `handover_stage` (lockout, regeneration, verification), `evidence` |
| `ops_support_case` (std) | as schema §8.4: `raised_by_type` CHECK ✓, `user_id`, `delivery_id`, `booking_id`, `trip_id` FKs NULL (backoffice → lower ✓), CHECK `user_id IS NOT NULL OR delivery_id IS NOT NULL` ✓, `category text NOT NULL` CHECK `SUPPORT_CASE_CATEGORIES` (§11.1, **OP-17**), `status` CHECK ✓ DEFAULT `'OPEN'`, `assigned_staff_id uuid NULL` FK → `idn_staff_user`, `resolved_at`. **Adds** `source_event_id uuid NULL` UNIQUE (cases opened by a subscriber are replay-safe, as `ops_review_item`, **OP-17**). Index `(status, created_at)` ✓, `(delivery_id)`, `(user_id)` |
| `ops_support_message` (append) | `case_id` FK, `author_type` CHECK ✓, `author_id`, `body_enc` (AAD `ops_support_message.body_enc:<id>`). Index `(case_id, created_at)` |
| FKs added | `bkg_booking.delivery_id` → `cur_delivery` (marketplace → custody ✓); `ops_review_item.delivery_id` → `cur_delivery` (backoffice → custody ✓), index `(delivery_id)`; `ops_review_item` partial UNIQUE `(type, delivery_id) WHERE status IN ('OPEN','IN_PROGRESS') AND delivery_id IS NOT NULL` (one open item per type and delivery, §8.6) |
| `ops_review_item.type` CHECK | already lists the five P6 types in the schema; the P6-05 migration adds them to the code-side `REVIEW_ITEM_TYPES` and the registry (Plan P6-05) |

### 2.2 Integrity objects, grants, orphan checks

| Object | Rule |
|---|---|
| Append tables (`cur_handover_claim`, `cur_custody_event`, `cur_evidence_access`, `cur_sensitive_access`, `cur_recipient_report`, `cur_exception_report` (v1.1), `cur_state_event`, `ops_support_message`) | trigger rejects `UPDATE` / `DELETE`; runtime roles `SELECT, INSERT` |
| Every other custody and support table | platform defaults (`SELECT, INSERT, UPDATE`); no `DELETE` |
| `cur_delivery.booking_id` | orphan check `custody.delivery-booking` (→ `bkg_booking`; schema §9.2) |
| `pay_cash_confirmation.delivery_id` | orphan check `money.cash-delivery` (→ `cur_delivery`; schema §9.2 ✓ row) |
| `raw-objects.yaml` | the append triggers and the partial indexes above, each with its `kind` |

### 2.3 Lock order

Ranks ✓ (arch §7.2, `lock-order.ts`): 0 `ops_support_case` (case flows) → 1 users (share) → 3 `shp_shipment` → 4 `bkg_booking` → 5 `bkg_pending_report` → 6 `rte_trip` (share) → 8 `cur_delivery` → 9 `cur_handover_stage` then its `cur_handover_code` rows → 10 `pay_payment_attempt` → 10.1 `pay_cash_confirmation` → 12 `pay_payable_item` → 13 `pay_hold` → 16 dues items → 17.5 `pay_person_fy_gross` (**OP-6**, new rank) → 18 party balances. Custody-only commands (code display, regenerate, claim, approach, evidence, recipient OTP) lock only rank 8 and/or 9. `cur_evidence`, `cur_recipient_otp` and `cur_recipient_session` are changed by single-row conditional updates and take no rank. Flows that start from a delivery or a recipient token read the booking id unlocked, lock in canonical order, re-read and retry up to 3 times on change (arch §7.2).

---

## 3. State machines (arch §7.1)

### 3.1 Delivery (`cur_delivery.status`) — rows used in P6

| From | To | Trigger (P6) | Run by |
|---|---|---|---|
| — | PENDING_PICKUP | booking CONFIRMED (cash accept, online capture, backfill) | `custody.createDelivery` inside the marketplace transaction |
| PENDING_PICKUP | IN_TRANSIT | pickup verified | `marketplace.recordPickup` |
| IN_TRANSIT | DELIVERED | delivery verified (`terminal_at`, `recipient_link_expires_at = terminal_at + CFG-RECIPIENT-LINK-TTL`) | `marketplace.recordDelivery` |
| IN_TRANSIT | EXCEPTION (`LOSS_REPORTED` / `DAMAGE_REPORTED`) | traveler exception report (HAND-012, **OP-18**) | `marketplace.reportException` |
| RETURN_IN_TRANSIT | RETURNED | return code verified | `marketplace.recordReturn` (reachable from P7-03) |
| PENDING_PICKUP | CANCELLED | booking cancelled before pickup | P7-02 (no P6 path) |

Every other row of arch §7.1 is P7/P8. Overdue never changes state (HAND-013). Each transition: conditional `UPDATE … WHERE id = $1 AND status = $from` (zero rows → `STATE_CONFLICT` with `currentStatus`), `version + 1`, one `cur_state_event`, one `cur_custody_event`.

### 3.2 Handover stage round (`cur_handover_stage`) — derived states

| State | Condition | Allowed |
|---|---|---|
| WAITING | `verified_at IS NULL`, `locked_at IS NULL`, delivery in the stage's live status (PICKUP: PENDING_PICKUP; DELIVERY: IN_TRANSIT; RETURN: RETURN_IN_TRANSIT) | code display (from `seat_reveal_at`, **OP-20**), code entry, claims, approach taps |
| LOCKED | `locked_at` set (`attempts = CFG-HANDOVER-CODE-MAX-ATTEMPTS`) | code entry → `CODE_LOCKED`; counterparty regenerate (§5.3) |
| VERIFIED | `verified_at` set (terminal for the round) | correct re-submission → original success; display → `STATE_CONFLICT` |
| CLOSED | delivery left the stage's live status without verification (cancelled, exception) | nothing (read only) |

Regeneration: LOCKED → WAITING (both codes replaced, `attempts = 0`, `locked_at = NULL`, `regenerated_count + 1`).

### 3.3 Evidence (`cur_evidence.status`)

`PENDING → STORED` (complete with a matching checksum) · `PENDING → PENDING` with `flagged_at` (missing-photo sweep; a later upload still stores it) · `STORED → INTEGRITY_FAILED` (integrity sweep mismatch; the replica becomes the copy of record, arch §8.10 step 6). A failed checksum at complete leaves the row PENDING (the client retries with a new upload URL; the object was deleted by `files.verifyUpload`).

### 3.4 Recipient OTP (`cur_recipient_otp`) — as `idn_otp_challenge` (access spec §4)

OPEN → CONSUMED (`consumed_at`) | LOCKED (`locked_at`, attempts reached `max_attempts`) | SUPERSEDED (`superseded_at`, a newer OTP for the same `(delivery_id, purpose)`) | EXPIRED (derived: `expires_at < now`). One open row per `(delivery_id, purpose)` ✓ (partial unique).

### 3.5 Support case (`ops_support_case.status`; PRD SUP-001)

| From | To | Command (P6 has only the first row; the rest arrive with P8-05 / P9-07) |
|---|---|---|
| — | OPEN | subscriber (§11.2) or user (P8-05) or staff (P9-07) |
| OPEN | IN_PROGRESS | staff `start` (assigns `assigned_staff_id`) |
| IN_PROGRESS | WAITING_ON_USER | staff asks the user or recipient |
| WAITING_ON_USER | IN_PROGRESS | user or recipient replies |
| OPEN, IN_PROGRESS, WAITING_ON_USER | RESOLVED | staff resolves (`resolved_at`) |
| RESOLVED | CLOSED | staff close, or automatic after a period (P9-07) |

Each transition: conditional update + `ops_state_event` (`aggregate_type = 'support_case'`).

---

## 4. Delivery creation (P6-02)

### 4.1 `custody.createDelivery` (completes the P4/P5 stub; on the caller's transaction)

Called by marketplace where the booking becomes CONFIRMED: the cash accept (arch §7.3, marketplace §6.1 step 15) and `marketplace.confirm-on-capture` (money §6.3), and by the backfill (§4.7). Contract change (**OP-1**): `DeliveryRequest` adds `pickupStopId`, `deliveryStopId`; the method returns `{ deliveryId }` and marketplace sets `bkg_booking.delivery_id` in the same transaction.

1. Idempotent: an existing `cur_delivery` for `booking_id` (UNIQUE ✓) → return its id, insert nothing.
2. Read `trips.getFacts(tripId)` (unlocked; the caller holds the trip FOR SHARE) for both stops' scheduled and estimated times and the mode.
3. Insert `cur_delivery` (rank 8; status PENDING_PICKUP; parties, shipment, trip, stops; `expected_arrival_at` §4.2; recipient token §4.4).
4. Insert two `cur_handover_stage` rows (rank 9): `PICKUP` round 1 and `DELIVERY` round 1, times per §4.2.
5. Insert the two `cur_handover_code` rows per stage (§5.1).
6. `cur_state_event` (`— → PENDING_PICKUP`, cause `CONFIRMED`). No custody event of its own: comms learns from `marketplace.booking.confirmed` ✓ (§4.5).

### 4.2 Stage times (arch §8.9, PD-27)

For a stage at stop S (PICKUP: `pickup_stop_id`; DELIVERY: `delivery_stop_id`; RETURN: set by P7-03):

| Column | Value |
|---|---|
| `window_starts_at` | scheduled arrival at S (`schedArrival`; first stop: `schedDeparture`) — the handover's scheduled time ✓ |
| `seat_reveal_at` | `window_starts_at − CFG-SEAT-REVEAL-LEAD` ✓; **car trips: the confirmation time** (the meeting point is shown after confirmation, HAND-001) — the sweep reveals at once (**OP-27**). A delay never postpones the reveal |
| `sync_due_at` | later of scheduled and estimated departure from S + `CFG-HANDOVER-SYNC-MINUTES` ✓ (last stop: arrival) |
| `cur_delivery.expected_arrival_at` | estimated arrival at the delivery stop if known, else scheduled (train: running-status estimate, arch §8.9) |

**Updates.** Handler `custody.on-trip-delay` on `network.trip.delay_reported` ✓ (network is lower ✓; **OP-27**: arch §7.5 lists marketplace and comms only): for each live delivery of the trip (index `(trip_id)`), in one transaction per delivery (delivery → stages), recompute `sync_due_at` of unverified stages and `expected_arrival_at`; when `expected_arrival_at` moves, `overdue_alerted_at` stays as it is (a second overdue alert needs a new period — not in the pilot). `window_starts_at` and `seat_reveal_at` never move.

### 4.3 Codes per stage round

Two 6-digit codes from the kernel CSPRNG, the two different from each other; stored as `code_enc` + `code_hmac` (§2.1); never plain text, never logged (arch §8.9). Created at delivery creation for PICKUP and DELIVERY; RETURN codes with the RETURN stage (P7-03); a new DELIVERY round's codes with reopen (P7-04).

### 4.4 Recipient token (arch §9.3 step 1)

256-bit token from the CSPRNG, base64url (43 characters). Stored as `recipient_token_hash = SHA-256(token)` (lookup) and `recipient_token_enc` (for sending). `recipient_link_expires_at` NULL while live. The token is never logged; URLs carrying it are redacted in request logs (arch §9.1).

### 4.5 Recipient link (comms spec §6.2; **OP-24**)

- comms already handles `marketplace.booking.confirmed` ✓ (sender and traveler, `BOOKING_CONFIRMED`). From P6 it also creates one `RECIPIENT` notification row: template `RECIPIENT_LINK` (new), `deep_link_path = recipient:<deliveryId>` (the delivery id from the new read `custody.deliveries.byBooking(bookingId)`), phone from `shipments.getRecipientContact(shipmentId, SYSTEM, 'notification:<id>')` ✓ (for a parcel sent to oneself, **OP-14**).
- At send time comms calls `custody.getRecipientLink(deliveryId, purpose)` → `{ token }` and writes `r/<token>` as the URL-button suffix; custody logs `cur_sensitive_access(kind RECIPIENT_LINK_READ, viewer SYSTEM, purpose notification:<id>)` ✓. The message never contains a code (BR-42).
- In-app copies for the recipient do not exist (no account).

### 4.6 `custody.tripDeliveriesTerminal(tripId, liveBookingIds)` (completes the stub)

True when every id in `liveBookingIds` has a delivery whose status is DELIVERED, RETURNED, LOST, ABANDONED or CANCELLED. A live booking with **no** delivery (AAP) or with a delivery in PENDING_PICKUP, IN_TRANSIT, EXCEPTION or RETURN_IN_TRANSIT → false (the trip stays IN_PROGRESS; never completed by a timer, BR-11) (**OP-26**). One query over `cur_delivery(booking_id)`.

### 4.7 Backfill of CONFIRMED bookings without a delivery (marketplace OP-33, money OP-30; **OP-25**)

A one-off marketplace command `marketplace.backfill-deliveries` (a script run once after the P6-02 migration in each environment): for each booking CONFIRMED with `delivery_id` NULL, in its own transaction in the accept's order (shipment → booking → trip share → delivery inserts), call `createDelivery` and set `delivery_id`. A booking whose pickup stop's departure has already passed is not backfilled; it is listed in the script output for ops (alpha data only). Then comms sends their recipient links as in §4.5 (the script emits no `booking.confirmed`; it calls the comms command `comms.sendRecipientLink(deliveryId)` — **OP-24**).

---

## 5. Codes: display, verification, regeneration (P6-02, P6-03)

### 5.1 Who sees and who enters which code (arch §8.9, PD-11)

| Stage | Counterparty code (shown to → entered by) | Traveler code (shown to → entered by) |
|---|---|---|
| PICKUP | sender → traveler | traveler → sender |
| DELIVERY | recipient (via the link) → traveler | traveler → recipient (via the link) |
| RETURN | sender → traveler | traveler → sender |

The recipient sees only the counterparty code of the DELIVERY stage (**OP-21**).

### 5.2 Display — `GET /deliveries/{id}/codes/{stage}` (custody) and `GET /recipient/{token}/codes` (§10.4)

`custody.getCodeForDisplay(deliveryId, stage, viewer)`:
- Viewer must hold that code (table §5.1), the stage must be WAITING or LOCKED, and `now ≥ seat_reveal_at` (**OP-20**); otherwise `NOT_FOUND` (not a party) or `STATE_CONFLICT` (`currentStatus`: `NOT_YET`, `VERIFIED`, `CLOSED`).
- Decrypts `code_enc`, writes `cur_sensitive_access(kind CODE_DISPLAY, viewer, purpose ui)` ✓ in the same transaction, returns `{ code, stage, attemptsLeft, locked }` with `Cache-Control: no-store` ✓ (arch §9.3 step 4).
- The web app keeps a displayed code in page memory only — never in `localStorage`, IndexedDB or the service-worker cache — and tells the user to open the code before they lose signal (HAND-004 offline rules).

### 5.3 Counterparty regeneration — `POST /deliveries/{id}/codes/{stage}/regenerate` (arch §8.9, HAND-004)

Stage ∈ {PICKUP, RETURN}; actor = the sender (DELIVERY is regenerated by the recipient, §10.5). Two calls with one route (**OP-22**):

1. `{}` → checks, in this order: party is the sender (`NOT_FOUND`); stage round exists and is not VERIFIED/CLOSED (`STATE_CONFLICT`); `locked_at` set, else **`REGENERATE_NOT_ALLOWED`** ✓; `regenerated_count < CFG-CODE-REGEN-MAX` ✓, else **`REGEN_LIMIT_REACHED`** ✓. Then `access.otp.issue(senderId, 'CODE_REGEN', 'delivery:<id>:<stage>')` ✓ → `202 { otpSent: true, otpId }` (or `OTP_NOT_SENT` ✓ when messaging fails).
2. `{ otpId, otpCode }` → `access.otp.consume(…)` ✓ (`OTP_*` errors ✓, attempts per access rules), then one transaction: delivery (8) → stage (9) → codes (9); re-check locked and the cap; replace both codes (§4.3), `attempts = 0`, `locked_at = NULL`, `regenerated_count + 1`; `cur_state_event` (stage, cause `CODES_REGENERATED`, actor USER); `plt_audit_log` entry; outbox `custody.handover.codes_regenerated { deliveryId, stage, round, by: 'COUNTERPARTY' }` (new). → `200 { regeneratedCount, regenerationsLeft }`; the client then fetches the new code with §5.2.

Lock order: delivery → handover_stage → handover_code ✓ (arch §7.2 "Code regeneration").

### 5.4 Verification contract — `custody.verifyCode` (called by marketplace inside its transaction)

`verifyCode({ deliveryId, stage, submittedBy: 'TRAVELER' | 'COUNTERPARTY', code, claimedAt?, actor })` with the delivery and the stage round already locked by the caller (ranks 8, 9):

1. Stage round = the latest round of `stage`. Delivery not in the stage's live status → `STATE_CONFLICT` (`currentStatus`).
2. **Already VERIFIED** → compare the code with the expected side; match → `{ outcome: 'ALREADY_VERIFIED', verifiedAt }` (the caller returns the original success, arch §8.9); no match → `STATE_CONFLICT`, no attempt counted.
3. `locked_at` set → **`CODE_LOCKED`** ✓.
4. Expected side: the traveler enters the **counterparty** code; the counterparty enters the **traveler** code. `crypto.safeEqual(blindIndex(HANDOVER_CODE, stageId:code), code_hmac)`. For an ops-issued counterparty code (P9-03) also `ops_expires_at > now`.
5. Wrong → throws **`CODE_INVALID`** ✓ (`attemptsLeft`) and registers `idempotency.afterRollback` ✓ that increments `attempts` and, at `CFG-HANDOVER-CODE-MAX-ATTEMPTS` ✓, sets `locked_at` and emits `custody.handover.locked_out { deliveryId, bookingId, stage, round }` (new; ops alert, monitor, **OP-23**) — so the wrong guess counts even after the 4xx rollback (schema §1.3a).
6. Right → `verified_at = now`, `verified_by_side` (`TRAVELER` when the counterparty entered the traveler code, `COUNTERPARTY` when the traveler entered the counterparty code, `OPS_CODE` for an ops-issued code), `claimed_at = claimedAt` (device), `cur_state_event` (stage); flag `LATE_SYNC` when `claimedAt` is given and `verified_at − claimedAt > CFG-HANDOVER-SYNC-MINUTES` (arch §8.9 offline step 3) → custody emits `custody.delivery.sync_overdue { deliveryId, bookingId, stage, cause: 'LATE_VERIFICATION' }` (**OP-23**). Returns `{ outcome: 'VERIFIED', verifiedAt, flags }`.

`claimedAt` later than server time is clamped to server time; older than 24 h (the client queue's limit) is stored as given and flagged `LATE_SYNC`.

---

## 6. Handover use cases (P6-03; marketplace, arch §7.2, §8.9)

All three are **marketplace** use cases. Authorisation: the actor must be the booked traveler, the booked sender (PICKUP, RETURN) or the recipient session of this delivery (DELIVERY) (`NOT_FOUND` otherwise; HAND-004 AC 2). Request body `{ code: string(6 digits), claimedAt?: timestamp }`; `Idempotency-Key` ✓ (recipient: actor id = delivery id ✓, schema §1.3a). Both sides may submit at once: the stage lock serialises them and the second gets the original success (§5.4 step 2).

### 6.1 Cash confirmation — `POST /deliveries/{id}/cash-received` (PAY-003, PAY-004; **OP-3**)

Traveler only; booking `payment_method` = `CASH_PICKUP` (v1.1: the code value, `PAYMENT_METHODS`) (stage PICKUP, delivery PENDING_PICKUP) or `COD` (stage DELIVERY, delivery IN_TRANSIT); otherwise `STATE_CONFLICT`. Locks: booking (4) → delivery (8) → cash confirmation insert (10.1) through `MoneyCash.recordConfirmation({ deliveryId, stage, amountPaise: price_paise, confirmedBy: travelerId })` (new, **OP-5**; UNIQUE `(delivery_id, stage)` ✓ makes a repeat return the existing row). Outbox `marketplace.cash.confirmed { bookingId, deliveryId, stage, amountPaise, senderId, travelerId }` (new) → comms tells the sender (pickup) or the recipient (COD) "{name} confirmed ₹X received" (App Flow §10 ✓). **No posting here**: E8 / E9 are posted when custody transfers (§6.2, §6.3), so a confirmation followed by a decline creates no dues. The cash dispute (`CFG-CASH-DISPUTE-MINUTES`, "That's not right") is P8-03.

### 6.2 `marketplace.recordPickup` — `POST /deliveries/{id}/pickup` (HAND-004)

Locks ✓ (arch §7.2 "Pickup"): users (traveler and sender, share) → shipment → booking → pending reports of the booking (read under lock; left PENDING, §7.3) → trip (share) → delivery → handover_stage → handover_code → cash_confirmation (lock, **OP-3**) → [ledger: E8] → `pay_person_fy_gross` (17.5) → party balances.

1. Booking CONFIRMED, delivery PENDING_PICKUP; else `STATE_CONFLICT` (an already-verified stage is handled by step 4).
2. **Account check (PD-26, arch §8.1):** traveler ACTIVE with KYC VERIFIED, sender not SUSPENDED; else **`PICKUP_BLOCKED_ACCOUNT`** ✓ (a sender who is only RESTRICTED may still hand over). See **OP-4** for a traveler restricted only for `DUES`.
3. Cash booking: a `PICKUP` cash confirmation must exist, else **`CASH_NOT_CONFIRMED`** (new, **OP-2**/**OP-3**) — checked **before** the code, so no attempt is used.
4. `custody.verifyCode(…, stage PICKUP)`. `ALREADY_VERIFIED` → return the stored success body (no second transition, no second posting).
5. Transitions: delivery PENDING_PICKUP → IN_TRANSIT (`custody.markPickedUp`), booking CONFIRMED → IN_FULFILMENT (`bkg_state_event`), shipment LOCKED → IN_DELIVERY (`shipments.markPickedUp` ✓, shipments §6.5), `cur_custody_event PICKED_UP` (`verified_at`, `claimed_at`, flags).
6. Cash at pickup: `MoneyLedger.postDuesCharge({ rule: 'E8', personId: travelerId, role: 'TRAVELER', source: 'CASH_COMMISSION', bookingId, amountPaise: commission_paise + gst_paise, creditLines: [commission_revenue C, gst_payable G], cause: 'PICKUP', actor })` ✓ (money §4.4) — emits `money.dues.changed` ✓ and `money.dues.item_created` ✓; `money.dues-policy` then restricts at `CFG-DUES-BLOCK` (P6 exit, money §11 ✓). Earning event: passed as `grossEarning: { amountPaise: earning_paise, at: verified_at }` so `postDuesCharge` calls `MoneyTax.addGross` at rank 17.5 before the party balances (v1.1, money spec §4.6; **OP-5**, **OP-6**).
7. Outbox `marketplace.booking.picked_up` ✓ (booking payload `B`). Response `200 { bookingId, deliveryId, stage: 'PICKUP', verifiedAt, status: 'IN_TRANSIT' }`.

### 6.3 `marketplace.recordDelivery` — `POST /deliveries/{id}/deliver`, `POST /recipient/{token}/deliver` (HAND-006)

Locks ✓ (arch §7.2 "Delivery"): shipment → booking → delivery → handover_stage → handover_code → cash_confirmation (COD, lock) → hold insert (early delivery) → payable_item insert (online) → [ledger: E2 or E9] → `pay_person_fy_gross` (17.5) → party balances. **No account check** (BR-41). (v1.1) The early-delivery hold is placed **before** the ESCROW payable item, so the new item is created ON_HOLD: `MoneyHolds.place` locks the booking's items at rank 12, which must happen before the ledger locks party balances (arch v1.42 §7.2 "Delivery").

1. Booking IN_FULFILMENT, delivery IN_TRANSIT; else `STATE_CONFLICT`.
2. COD: a `DELIVERY` cash confirmation must exist, else `CASH_NOT_CONFIRMED` (before the code).
3. `custody.verifyCode(…, stage DELIVERY)` (`ALREADY_VERIFIED` → stored success).
4. Transitions: delivery IN_TRANSIT → DELIVERED (`terminal_at`, `recipient_link_expires_at`), shipment IN_DELIVERY → CLOSED (`shipments.close(id, outcome)` ✓, arch §7.1 shipment), booking stays IN_FULFILMENT with `dispute_window_ends_at = verified_at + CFG-DISPUTE-WINDOW` ✓ (the dispute window starts from server verification time, HAND-006 AC 3), `cur_custody_event DELIVERED`.
5. Money by payment method:
   - **Online:** E2 (Dr `customer_funds_held` P; Cr `traveler_earnings_pending` E, `commission_revenue` C, `gst_payable` G) and an ESCROW `EARNING` payable item PENDING_WINDOW through `MoneyLedger.postOnlineEarning({ bookingId, travelerId, pricePaise, commissionPaise, gstPaise, earningPaise, cause, actor, grossEarningAt })` (new, **OP-5**; it posts the journal and calls `MoneyPayables.create` ✓ with that journal entry; money spec §4.6).
   - **COD:** E9 through `postDuesCharge` (rule `E9`, source `CASH_COMMISSION`, as step 6 of §6.2).
   - **Cash at pickup:** nothing more (E8 was posted at pickup).
   - Earning event (online delivery, COD delivery): passed to the posting contract (`grossEarningAt: verified_at` / `grossEarning`), which calls `MoneyTax.addGross(travelerId, earning_paise, verified_at)` at rank 17.5 (v1.1, money spec §4.6).
6. **Plausibility (arch §8.9, HAND-006 "Early-delivery check"):** `verified_at < expected_arrival_at − CFG-DELIVERY-EARLY-TOLERANCE` → `custody.markEarlyDelivery` (sets `early_delivery_flag`, custody event flag, outbox `custody.delivery.early_delivered { deliveryId, bookingId, expectedArrivalAt, verifiedAt }` ✓) and marketplace places the hold in the same transaction (arch §6.3 row 11): online → `MoneyHolds.place({ type: 'EARLY_DELIVERY', targetType: 'BOOKING', targetId: bookingId, sourceRef: 'early:<deliveryId>' })` ✓; cash or COD → `MoneyHolds.place({ type: 'RISK', targetType: 'PERSON', targetId: travelerId, sourceRef: 'early:<deliveryId>' })` ✓. Released only by the review decision (P9-02). The hold runs before step 5's money calls (lock order above). The `EARLY_DELIVERY` review item itself is opened by backoffice from P6-05 (§8.6), so T-HND-10's review-item assertion runs with P6-05 (v1.1).
7. Outbox `marketplace.booking.delivered` ✓. Response `200 { …, stage: 'DELIVERY', status: 'DELIVERED' }`.

### 6.4 `marketplace.recordReturn` — `POST /deliveries/{id}/return-handover` (HAND-010)

Locks ✓ (arch §7.2 "Return plan … / return verified"): shipment → booking → delivery → handover_stage → handover_code → [P7: payable items, ledger, capacity release, booking close]. P6 builds the verification part: delivery RETURN_IN_TRANSIT, `custody.verifyCode(…, stage RETURN)`, delivery → RETURNED, shipment → CLOSED (`shipments.close`), `cur_custody_event RETURNED`, `return_plan_status → DONE`; the booking outcome (CLOSED_RETURNED, money by fault) is completed by P7-03, which owns RETURN-stage creation. No account check (BR-41).

### 6.5 Exception report — `POST /deliveries/{id}/exception-report` (HAND-012; **OP-18**)

Traveler only; delivery IN_TRANSIT. Body `{ type: 'LOSS_REPORTED' | 'DAMAGE_REPORTED', description (10–500), evidenceIds?[] (stage EXCEPTION) }`. Locks: shipment → booking → delivery ✓ (arch §7.2 "Recipient refused, exception report"). Delivery → EXCEPTION with `exception_cause`, `cur_custody_event EXCEPTION_OPENED`. (v1.1) `custody.openException` stores the description encrypted in the new append table `cur_exception_report` (§2.1) and emits `custody.delivery.exception_opened { deliveryId, bookingId, cause, reportId }` (new); backoffice (P6-07) opens the `CUSTODY` support case and reads the description through `CustodyReports.getException(reportId)` (events may not carry text, arch §7.5). Shown in the monitor's "exceptions" list. `evidenceIds` is optional in P6-03 (EXCEPTION evidence uploads arrive with P6-06); ids given must be EXCEPTION-stage evidence of this delivery, else `VALIDATION_FAILED`. No money (outcomes are decided in disputes, P8).

### 6.6 Money calls summary

| Event | Rule | Contract | Earning event (`pay_person_fy_gross`) |
|---|---|---|---|
| Cash pickup verified | E8 (C + G as traveler dues, `CASH_COMMISSION`) | `postDuesCharge` ✓ | yes |
| Online delivery verified | E2 + ESCROW payable item PENDING_WINDOW | `postOnlineEarning` (new) | yes |
| COD delivery verified | E9 (C + G as traveler dues, `CASH_COMMISSION`) | `postDuesCharge` ✓ | yes |
| Early delivery | hold `EARLY_DELIVERY` (online) / `RISK` person (cash, COD) | `MoneyHolds.place` ✓ | — |

Exactly-once: every posting runs inside the transaction that wins the stage's conditional transition; a retry with the same key replays the stored response, a retry with a new key reaches `ALREADY_VERIFIED` and posts nothing (as money OP-27). Defence in depth: partial UNIQUE `ldg_dues_item(booking_id) WHERE source = 'CASH_COMMISSION'` (**OP-31**).

---

## 7. Pending-sync reports and handover claims (P6-04; PD-27, arch §8.9)

### 7.1 Reports that are held

Between `window_starts_at` and `sync_due_at` of the relevant stage, a report that would end or change the booking because of that handover is stored as `bkg_pending_report` ✓ and answered **`202 PENDING_SYNC`** ✓ `{ pendingReportId, applyAt }`:

| Route (marketplace) | Actor | `type` ✓ | Stage |
|---|---|---|---|
| `POST /bookings/{id}/cancel` (booking CONFIRMED) | sender / traveler | `SENDER_CANCEL` / `TRAVELER_CANCEL` | PICKUP |
| `POST /deliveries/{id}/traveler-no-show` | sender | `TRAVELER_NO_SHOW` | PICKUP |
| `POST /deliveries/{id}/sender-no-show` | traveler | `SENDER_NO_SHOW` | PICKUP |
| `POST /deliveries/{id}/recipient-missed` | traveler | `RECIPIENT_MISSED` | DELIVERY |
| trip cancel with a CONFIRMED booking | traveler / ops | `TRIP_CANCEL` | PICKUP | (P7-02 creates these; P6 only stores the type) |

Locks: shipment → booking → pending_report insert (5) → delivery (8, read) → stage (9, `report_pending_at` set through `custody.noteStageReport`, **OP-11**). One PENDING report per `(booking, type)` (partial UNIQUE `bkg_pending_report_pending_key`, v1.2; a repeat returns the existing one with the same `202` body, no second event — checked under the booking lock **before** the checks below, so a retry from a phone that was offline past the deadline still gets its report back). v1.2 checks, in order after the repeat: the booking is in the stage's status (PICKUP reports: CONFIRMED; `RECIPIENT_MISSED`: IN_FULFILMENT), else `STATE_CONFLICT` (`currentStatus`); the stage round is unverified, else `STATE_CONFLICT` (`currentStatus: VERIFIED`), and the delivery is in the stage's live status; then the window. A cancel that arrives after the pickup was verified finds the booking IN_FULFILMENT and answers `CANCEL_NOT_ALLOWED` (`currentStatus: IN_FULFILMENT`) — custody already moved, so nothing is held (T-PND-03). The no-show and recipient-missed routes serve SUSPENDED accounts (a report about the other party is a fact ops needs; the cancel route keeps the P4 guard). Before `window_starts_at` the no-show and recipient-missed routes answer `STATE_CONFLICT` (`currentStatus: NOT_YET`, App Flow "shown only from the handover's scheduled time"); a CONFIRMED cancel before the window, and every report after `sync_due_at`, applies **at once** through its normal flow, which is P7-02/P7-03: until then they answer `CANCEL_NOT_ALLOWED` ✓ (the current P4 behaviour for CONFIRMED) (**OP-10**). Outbox `marketplace.pending_report.held { pendingReportId, bookingId, type, applyAt, senderId, travelerId }` (new; v1.2: the party ids, as `marketplace.cash.confirmed`, so comms needs no read) → comms tells both parties "We'll confirm after the handover check at {time}" (App Flow §10 ✓; the message says "the time shown on the booking" and the page shows `applyAt`, because template params are ids only). State event `REPORT_HELD:<type>` on the booking (status unchanged).

### 7.2 Handover claims — `POST /deliveries/{id}/handover-claim` (custody; PD-27)

Any party (sender, traveler; recipient through `POST /recipient/{token}/handover-claim`, same contract) `{ stage, claimedAt? }`. Stage round must be WAITING or LOCKED (else `STATE_CONFLICT`). Insert `cur_handover_claim` (append) and set `cur_handover_stage.claimed_at` to the earliest claim. v1.2: the traveler may claim any stage, the sender PICKUP and RETURN (the sender is not at the delivery; DELIVERY → `NOT_FOUND`, as §6 submissions), the recipient DELIVERY (route with the recipient session in P6-07; the command `CustodyHandover.claim` is built in P6-04); the delivery must be in the stage's live status (else `STATE_CONFLICT` with the delivery status); `claimedAt` absent → server time, later than server time → clamped; the route serves SUSPENDED accounts and answers `{ claimId, deliveryId, stage, party, claimedAt }`. A verification's `claimedAt` also keeps the earliest (`LEAST`). Not custody (arch §8.9 offline step 4): no transition, no money; shown in the monitor and both timelines. Outbox `custody.delivery.handover_claimed` ✓ `{ deliveryId, stage, party }`.

### 7.3 `marketplace.sweep-pending-reports` (1 min ✓, arch §7.6)

Kernel `sweep.run`; `listDue(now)` = PENDING reports with `apply_at ≤ now` (index ✓). `work(id)`: one transaction in the report's order (shipment → booking → pending_report → delivery → stage, read through `custody.stageStatus`):
- Stage **VERIFIED** → report SUPERSEDED (`bkg_state_event` cause `REPORT_SUPERSEDED:<type>`), `custody.clearStageReport`; outbox `marketplace.pending_report.superseded` (new) → both parties notified (App Flow §10 ✓). This is the PRD HAND-004 AC "report discarded" path.
- Stage **not verified** → **P6 stub (Plan "Stub →")**: the report stays PENDING; the lease is kept for `PENDING_REPORT_RECHECK` [PROPOSED 1 h] so the row is re-checked hourly; metric `marketplace.pending_report.deferred_total{type}`; the monitor lists it under "pending sync, overdue". P7-02/P7-03 replace this branch with "apply through the normal flow (APPLIED)".
- v1.2: stage **not verified and its `sync_due_at` is later than `apply_at`** (a trip delay moved the deadline, §4.2) → `apply_at` follows the stage's deadline and the claim is released, so the report is looked at at the new deadline (the other phone still has until then to sync). A failed run releases its claim too (the next run retries at once instead of after the hour).
- `report_pending_at` is cleared when the stage's last PENDING report is superseded (`clearStageReport`), so two reports on one stage (e.g. a cancel and a no-show) keep the marker until both are resolved.

---

## 8. Reveal, approach, alerts, plausibility, review items (P6-05)

### 8.1 `custody.sweep-reveal` (1 min ✓)

`listDue` from `(seat_reveal_at) WHERE seat_revealed_at IS NULL` for stages in their live status. `work`: stage (9) conditional `SET seat_revealed_at = now WHERE seat_revealed_at IS NULL`; outbox `custody.delivery.seat_revealed` ✓ `{ deliveryId, stage }` → comms tells the counterparty "Seat / meeting point revealed" (App Flow §10 ✓: sender → `/deliveries/:id/pickup`, recipient → `/r/:token`). The seat itself is read on demand by the handover pages through `trips.revealSeat(tripId, bookingId, viewer)` ✓ (logged `SEAT_REVEAL` in `rte_sensitive_access`), only after `seat_revealed_at`; it is never in the event or the message. (v1.3) The gate is `CustodyHandover.seatFor(deliveryId, stage, viewer)`: null before the latest round's `seat_revealed_at` (network is not called: nothing decrypted, nothing logged), else `trips.revealSeat` (one `SEAT_REVEAL` row per read); the caller (the delivery view, the recipient page P6-07) has authorised the viewer as the stage's counterparty. A DELIVERY round whose `seat_reveal_at` passes while the parcel is still PENDING_PICKUP is revealed at the first sweep after the pickup ("live status"). `work` locks delivery (8) → round (9) and re-checks; only the transaction whose conditional UPDATE set the marker writes the outbox row, so overlapping workers and re-runs emit once.

### 8.2 Approach taps — `POST /deliveries/{id}/approach` (custody; HAND-002)

Traveler only; bus and car trips (train → `STATE_CONFLICT`, running status is used instead). `{ stage, kind: 'THIRTY_MIN' | 'ARRIVED' }`; stage WAITING. Sets `approach_30_at` / `arrived_at` once (conditional on NULL; a repeat is a no-op `200`); outbox `custody.delivery.approach_reported { deliveryId, stage, kind }` (new, **OP-16**) → comms tells the counterparty (App Flow §10 "30 min away, arrived" ✓). Car trips: the page never asks for taps while moving (D-19). (v1.3) Serves SUSPENDED (a suspended traveler still carrying a parcel must be able to tell the counterparty, as delivery and claims, BR-41). A LOCKED round (code entry locked out) → `STATE_CONFLICT LOCKED`; no round → `NONE`; the DELIVERY stage before the pickup → the delivery status; a train → `TRAIN`; not the traveler → `NOT_FOUND`. Response `200 { deliveryId, stage, kind, reportedAt }` (`reportedAt` = the first tap's time; a repeat tells nobody again).

### 8.3 `custody.sweep-sync` (1 min [PROPOSED])

`listDue` from `(sync_due_at) WHERE verified_at IS NULL AND sync_alerted_at IS NULL` with `sync_due_at ≤ now`, stage in its live status and **`report_pending_at IS NULL`** (PRD HAND-004 "neither a verification nor a report", **OP-11**). `work`: set `sync_alerted_at`; outbox `custody.delivery.sync_overdue` ✓ `{ deliveryId, stage, cause: 'DEADLINE_PASSED' }`. (v1.3) A report cleared without a verification (`clearStageReport`) makes the round due again: the next sweep alerts, once. A LATE_VERIFICATION alert (§5.4) and a DEADLINE_PASSED alert for the same delivery open one review item (§8.6 one open item per type and delivery).

### 8.4 `custody.sweep-overdue` (5 min [PROPOSED]; HAND-013)

`listDue`: IN_TRANSIT deliveries with `expected_arrival_at + CFG-DELIVERY-OVERDUE-GRACE ≤ now` and `overdue_alerted_at IS NULL` (index ✓). `work`: set `overdue_alerted_at`; outbox `custody.delivery.overdue` ✓ `{ deliveryId, expectedArrivalAt }` → comms tells sender and traveler (App Flow §10 ✓), backoffice opens `DELIVERY_OVERDUE`. **Never a state change** (HAND-013).

### 8.5 Packing gap (arch §8.10 step 4)

At the `complete` of a `PACK_SEALED` photo (§9.2), when the delivery has a STORED `PACK_CONTENTS` photo: gap = `uploaded_at(PACK_SEALED) − uploaded_at(earliest PACK_CONTENTS)` (server times ✓) > `CFG-PACKING-MAX-GAP-MINUTES` → outbox `custody.delivery.packing_gap` ✓ `{ deliveryId, gapSeconds }`, once per delivery (state event guard). The device times are kept for the reviewer (**OP-32**). The sender is not blocked (App Flow §5.3). (v1.3) Built in P6-05 as `PackingGap.check(deliveryId, sealedEvidenceId)` on the caller's transaction (locks the delivery, rank 8; the guard is the delivery's `PACKING_GAP` state event, from = to = the current status); the P6-06 `complete` of a `PACK_SEALED` photo calls it.

### 8.6 Review items opened by backoffice (arch §6.3 row 15; Plan P6-05)

Five rows added to `REVIEW_ITEM_SOURCES` (backoffice §4.1); each handler inserts one item per source event (`source_event_id` UNIQUE ✓, `ON CONFLICT DO NOTHING`), plus at most one open item per `(type, delivery_id)` (§2.1 partial unique; a second event while one is open opens nothing, as backoffice §4.2):

| Event ✓ | Type ✓ | Handler | Keys | SLA [PROPOSED] (**OP-17**) |
|---|---|---|---|---|
| `custody.delivery.early_delivered` | `EARLY_DELIVERY` | `backoffice.open-review-item-early-delivery` | `delivery_id`, `booking_id` | `CFG-DISPUTE-SLA-DAYS` ✓ (arch §8.9) |
| `custody.delivery.overdue` | `DELIVERY_OVERDUE` | `backoffice.open-review-item-delivery-overdue` | `delivery_id`, `booking_id`, `trip_id` | 2 h |
| `custody.delivery.photo_missing` | `PHOTO_MISSING` | `backoffice.open-review-item-photo-missing` | `delivery_id`, `booking_id` | 24 h |
| `custody.delivery.sync_overdue` | `HANDOVER_SYNC_OVERDUE` | `backoffice.open-review-item-handover-sync-overdue` | `delivery_id`, `booking_id` | 1 h |
| `custody.delivery.packing_gap` | `PACKING_GAP` | `backoffice.open-review-item-packing-gap` | `delivery_id`, `booking_id` | 24 h |

Custody events carry `bookingId` (non-personal id; custody stores it) so backoffice needs no extra read; (v1.3) only `DELIVERY_OVERDUE`'s `trip_id` is read through `CustodyDeliveries.get` (the event carries no trip). Each item names its delivery and booking (CHECK `ops_review_item_delivery_chk`, backoffice spec §2.1). Decisions (`EARLY_DELIVERY`: no issue / follow up → `MoneyHolds.release`) are P9-02; until then items are visible in the monitor and the review-item list ✓, and the SLA sweeper ✓ alerts.

---

## 9. Evidence (P6-06; HAND-003, HAND-007, arch §8.10)

### 9.1 Slots and who may upload

| Stage ✓ | Uploader | Created | `due_at` |
|---|---|---|---|
| `PACK_CONTENTS`, `PACK_SEALED` | sender, delivery PENDING_PICKUP | on `POST …/evidence` | `created_at + CFG-UPLOAD-RETRY-MINUTES` |
| `PICKUP`, `DELIVERY`, `RETURN` | traveler (handover photo) | **at verification** by the use case, one PENDING slot (**OP-12**) | `verified_at + CFG-UPLOAD-RETRY-MINUTES` ✓ (HAND-004 AC 4) |
| `MISMATCH` | traveler | P7-02 (decline) | — |
| `EXCEPTION` | traveler | on `POST …/evidence` (exception report, **OP-18**) | `created_at + CFG-UPLOAD-RETRY-MINUTES` |
| `DISPUTE` | parties, recipient | P8-03 | — |

At most `EVIDENCE_PER_STAGE_MAX` [PROPOSED 4] rows per delivery and stage (`VALIDATION_FAILED`). Account status never blocks a handover-photo upload (BR-41).

(v1.4) Built as follows. The handover slot is opened by `custody.verifyCode` in its own transaction, right after the round's VERIFIED state event (`Evidence.openHandoverSlot`; a repeated verification opens nothing). A handover photo is accepted only once the stage's latest round is verified (`STATE_CONFLICT`, `currentStatus` `NOT_VERIFIED` / `NONE`): App Flow "photo after verification", and the due time counts from the verification. Extra photos of a verified round (up to the maximum) get **no `due_at`**, so only the first slot can be flagged missing. `EXCEPTION` photos need the delivery IN_TRANSIT or EXCEPTION. Evidence rows change only under the delivery lock (rank 8 ✓); no new lock rank. Anyone who is not a party gets `NOT_FOUND`.

### 9.2 Upload (arch §8.10 steps 1–3)

1. `POST /deliveries/{id}/evidence { stage, sha256 (hex), sizeBytes (≤ CFG-PHOTO-MAX-KB × 1024), contentType (image/jpeg | image/webp), capturedAt }` (custody): authorisation and stage per §9.1; for handover stages the open PENDING slot is reused. `files.createUploadUrl({ purpose: 'evidence', objectKey: 'evidence/<deliveryId>/<evidenceId>.<ext>', contentType, maxBytes })` ✓; stores `object_key`, `sha256`, `size_bytes`, `captured_at`, `uploaded_by_actor_*`. → `201 { evidenceId, uploadUrl, expiresAt }`.
2. The client uploads directly to storage.
3. `POST …/evidence/{eid}/complete` → `files.verifyUpload(objectKey, sha256, { maxBytes })` ✓; ok → `status = STORED`, `uploaded_at = now` (server receipt time ✓), `files.scheduleReplication(objectKey, sha256)` ✓ in the same transaction (emits `platform.file.verified` ✓ → `files.replicate`), outbox `custody.evidence.stored { evidenceId, deliveryId, stage }` (named in arch §8.10 ✓, catalogue **OP-16**), packing-gap check (§8.5). `CHECKSUM_MISMATCH` ✓ / `TOO_LARGE` / `WRONG_TYPE` / `MISSING` → `422 CHECKSUM_MISMATCH` (`reason`); the row stays PENDING and the client retries with a new URL (step 1 reuses the row) until `CFG-UPLOAD-RETRY-MINUTES` ✓.

(v1.4) Details:
- **Retry.** Step 1 reuses the stage's oldest PENDING row of the caller. The earlier unverified object at that row's key (if any) is deleted (`files.discardUnverified`) before a new write-once URL is issued, so a half-finished upload never blocks the retry and never lingers as an unrecorded file.
- **Embedded metadata.** `complete` calls `files.verifyUpload(…, { maxBytes, refuseMetadata: true })`: a photo with a JPEG APP1 (EXIF/XMP) segment or a WebP `EXIF` / `XMP ` chunk is deleted and refused, `reason: 'METADATA'`. The camera pipeline's canvas re-encode (arch §8.10 step 1) writes none, so such a file did not come through the in-page camera and may carry a location. The server never rewrites an original (that would break the checksum chain); it refuses it.
- **Only the uploader** completes. A `complete` of a row that is already STORED returns the stored photo (idempotent, no second event).
- **Rate limit** `EVIDENCE_RATE_LIMIT` [PROPOSED 20 per delivery per hour] on step 1, checked in a guard before the command's transaction (`429 RATE_LIMITED`).
- On `complete` the delivery gets an `UPLOAD_VERIFIED` state event (aggregate `evidence`), and the metric `custody.evidence.stored_total` is counted.

### 9.3 `custody.sweep-photos` (5 min [PROPOSED])

`listDue` from `(due_at) WHERE status = 'PENDING' AND flagged_at IS NULL`, `due_at ≤ now`, **handover stages only** (PICKUP, DELIVERY, RETURN; a sender who abandons a packing photo is not flagged). `work`: `flagged_at = now`; outbox `custody.delivery.photo_missing` ✓ `{ deliveryId, bookingId, stage }`. Custody is never reversed (BR-29, HAND-004 rules).

### 9.4 Reads (arch §8.10 step 5, BR-15, PRD §3.5 "View evidence photos")

| Who | What | Route |
|---|---|---|
| Sender | every photo of own delivery | `GET /deliveries/{id}/evidence` |
| Traveler | own handover photos (PICKUP, DELIVERY, RETURN, EXCEPTION, MISMATCH) | same |
| Recipient | DELIVERY photo | in `GET /recipient/{token}` (signed URL) |
| Support, ops, senior admin | any, **with a reason** (`EVIDENCE_ACCESS_REASONS`) ⚠; each view writes `cur_evidence_access` | `POST /admin/deliveries/{id}/evidence/{eid}/view` (§13) |
| Finance | none (§3.5) | — |

Responses carry metadata (stage, `captured_at`, `uploaded_at`, status, `integrityFailed`) and a signed URL from `files.createDownloadUrl(key, 300)` ✓ (≤ 5 min). An `INTEGRITY_FAILED` object is served from the replica.

(v1.4) The list is in upload order (`uploaded_at`, PENDING rows last). The staff view writes `cur_evidence_access` and the backoffice audit entry (`EVIDENCE_VIEW`) in one transaction. P6-06 offers `CustodyEvidence.recipientDeliveryPhoto(deliveryId)` for the P6-07 recipient view.

### 9.5 Integrity sweep source (arch §8.10 step 6)

Custody registers a source with the kernel `files.integrity-sweep` ✓ (daily 04:00 IST ✓): a daily rolling sample of STORED evidence (`EVIDENCE_INTEGRITY_SAMPLE` [PROPOSED 2 %, min 20]) plus every object with `legal_hold = true` or under an open review item or support case of the delivery (disputes join in P8). A mismatch → `custody.markIntegrityFailed(evidenceId)` (STORED → INTEGRITY_FAILED, `cur_state_event`) and the kernel alert.

(v1.4) Built as source `custody.evidence`:
- **Rolling sample.** Each day takes the STORED rows whose id hash falls in that day's bucket (`hashtextextended(id) mod ⌈100 / percent⌉` = the day number mod the same value). So 2 % a day covers every photo once in 50 days, instead of a random draw that may never reach some files. If the bucket holds fewer than the minimum, random STORED rows fill up to it.
- **Always checked.** Rows with `legal_hold = true`, and every STORED row of a delivery in **EXCEPTION**. The EXCEPTION status is a custody-owned stand-in for "under an open review item or support case": custody may not read backoffice tables (arch §6.3). The link to review items, support cases and disputes comes with P8 (disputes), through a contract.
- **What marks a row failed.** The kernel tells the source about each problem (`FileReferenceSource.onProblem`, platform spec §8). A primary that mismatches or is missing marks the row INTEGRITY_FAILED (served from the replica from then on, metric `custody.evidence.integrity_failed_total`). A replica problem only alerts: the kernel re-copies it on the next replication.

### 9.6 Evidence export (arch §8.10 step 7; **OP-13**)

`custody.exportEvidence(deliveryId, staff, reason)` behind `POST /admin/deliveries/{id}/evidence-export` (O, SA ⚠, reason required):
1. Reads every STORED evidence row of the delivery (from the replica for INTEGRITY_FAILED rows), verifying each SHA-256 while streaming.
2. Builds `manifest.json`: `{ exportId, deliveryId, bookingId, createdAt, createdByStaffId, reason, files: [{ evidenceId, stage, fileName, sha256, sizeBytes, capturedAt, uploadedAt, uploadedByActorType }], custodyEvents: [{ type, verifiedAt, claimedAt, flags }] }` (ids and times; no names or phones).
3. Signs the canonical JSON bytes with the export signing key through the kernel signing port (`crypto.sign('EVIDENCE_EXPORT', bytes)` → Ed25519 signature + key id) → `manifest.sig` (detached).
4. ZIP = originals + `manifest.json` + `manifest.sig` + `PUBLIC_KEY.txt` (key id and public key); stored at `evidence_export/<deliveryId>/<exportId>.zip` in a private bucket; `cur_evidence_access` row per file (reason `EXPORT`); audit entry. → `201 { exportId, downloadUrl (≤ 5 min) }`.
5. Verification: `pnpm --filter @goparcel/api evidence:verify <zip>` checks the signature against the key id's public key and every file hash (test **T-EVD-07**).

(v1.4) Format and key, as built:
- **`manifest.json`** is canonical JSON (RFC 8785 style: sorted keys, no spaces, UTF-8). It also carries `format: 'goparcel-evidence-export/1'`, `deliveryStatus`, `signing: { algorithm: 'Ed25519', keyId }`, each file's `copy` (`primary` / `replica`) and `status`, and each custody event's `recordedAt`. File names are `files/<evidenceId>.<ext>`.
- **`manifest.sig`** is canonical JSON `{ algorithm, keyId, signedFile: 'manifest.json', signature (base64) }`: a detached signature over the exact bytes of `manifest.json`. Because the manifest names every file's SHA-256, one signature covers the whole bundle (the detached-signature model of JWS / sigstore).
- **`PUBLIC_KEY.txt`** holds the key id, the SubjectPublicKeyInfo PEM and the OpenSSL commands to check the signature without GoParcel software.
- **The ZIP** is STORED (no compression: the photos are already JPEG/WebP, and the originals stay byte-identical). Each entry's time is the export time. The file type is `application/zip`, kernel purpose `evidence_export` (server-written only, no upload URL, platform spec §8), bucket pair `evidence-export` / `evidence-export-replica`.
- **The export file is not replicated.** It can be rebuilt from the replicated originals. The audit entry (`EVIDENCE_EXPORT`, entity `cur_delivery`) records `exportId`, `fileCount`, `keyId` and the SHA-256 of the manifest and of the ZIP, so a copy handed out can be matched later. The access rows (`EXPORT`, note `export:<exportId>`) and the audit entry commit together. The ZIP is written before that transaction; if the transaction fails, an unreferenced ZIP stays in the private bucket and is never linked.
- **Reading the originals.** Each original is read with `files.read(key, sha256)`, which returns the bytes only if they match. A STORED primary that fails is marked INTEGRITY_FAILED and the replica is used. No intact copy → `409 STATE_CONFLICT` (`INTEGRITY_FAILED`), and no export with a missing file. A delivery with no stored photo → `STATE_CONFLICT` (`NO_EVIDENCE`).
- **Key.** `EVIDENCE_EXPORT_SIGNING_KEY` (API process only): one Ed25519 private JWK with a `kid`. It is required outside local and ci, and the published local test key is refused there (startup fails closed, like the JWT keys). Generate it with `pnpm --filter @goparcel/api keys:generate --evidence-export`, which also prints the public key to publish to verifiers. It is behind the kernel signing port (`Signer`, platform spec §7.1), so a managed key service can replace the environment key without changing callers. Rotation = a new key with a new `kid`; keep the old public keys to verify older exports.
- **Trust anchor.** `evidence:verify --public-key <pem>` checks the signature against a key the verifier already trusts. Without it the tool uses the bundle's own `PUBLIC_KEY.txt` and warns that this proves integrity only, not origin.

---

## 10. Recipient access (P6-07; HAND-006, PD-03, PD-12, arch §9.3, schema §3.4)

All routes under `app.<domain>/api/v1/recipient/{token}` ✓. Token lookup: `SHA-256(token)` → `cur_delivery`. Unknown token, or `recipient_link_expires_at < now` → the **generic answer** (`200 { state: 'UNAVAILABLE' }` for `GET`, `404 NOT_FOUND` for others) — never "expired" vs "unknown" (arch §9.3, link-preview crawlers see a generic page). Every route: `Referrer-Policy: no-referrer`, `Cache-Control: no-store`; token resolution rate-limited (`RECIPIENT_TOKEN_RATE_LIMIT` [PROPOSED 30 per IP per minute], bucket `recipient-token:ip:<ipHmac>`).

### 10.1 Controller placement (**OP-15**)

Custody hosts the token, OTP, session, codes, regenerate, claim and report routes and offers the guard contract `RecipientAccess.resolve(token, sessionCookie)` → `{ deliveryId, bookingId, sessionId } | null`. Marketplace hosts `GET /recipient/{token}` (the view needs booking facts: COD amount, cash confirmation, status) and `POST /recipient/{token}/deliver` (§6.3), both through that guard.

### 10.2 OTP — `POST /recipient/{token}/otp` (purpose `VIEW`)

1. `{}` → resend cooldown `CFG-OTP-RESEND-COOLDOWN` ✓ (`429 RATE_LIMITED`, `Retry-After`); rate `CFG-OTP-RATE-LIMIT` ✓ per delivery per hour; one transaction: supersede the open `(delivery_id, 'VIEW')` row, insert a new one (`expires_at = now + CFG-OTP-TTL` ✓, `max_attempts = CFG-OTP-MAX-ATTEMPTS` ✓). After commit: phone from `shipments.getRecipientContact(shipmentId, SYSTEM, 'recipient-otp:<otpId>')` ✓ (sender-as-recipient: **OP-14**), send template `RECIPIENT_OTP` (new, WhatsApp authentication template) through the kernel messaging port (PD-59; console adapter locally). Send failure → `delivery_failed_at`, `503 OTP_NOT_SENT` ✓. → `202 { sent: true, resendAfterSeconds }`. The response never reveals the number (a masked `••••1234` only).
2. `{ code }` → atomic consume (`UPDATE … SET consumed_at = now WHERE id = open row AND code matches AND not expired`); wrong → `OTP_INVALID` ✓ (`attemptsLeft`), attempts and `locked_at` written through `idempotency.afterRollback` ✓; expired → `OTP_EXPIRED` ✓; locked → `OTP_LOCKED` ✓. Right → insert `cur_recipient_session` and `Set-Cookie: gp_rs=<secret>; HttpOnly; Secure; SameSite=Strict; Path=/api/v1/recipient/{token}; Max-Age=<CFG-RECIPIENT-LINK-TTL>` ✓. → `200 { state }`.

`Idempotency-Key` ✓ required on both (actor id = delivery id).

### 10.3 View — `GET /recipient/{token}` (marketplace)

No session → `200 { state: 'OTP_REQUIRED', privacyNoticeVersion }` (App Flow §7 privacy notice + link `/legal/recipient-privacy` ✓). With a session: `{ state, delivery: { status, stage: { revealed, expectedArrivalAt, stopName, stopTime }, seat? (after reveal, `trips.revealSeat(…, viewer RECIPIENT)`), meetingPoint? (car), codAmountPaise? (COD), cashConfirmedAt? (COD), deliveredAt?, deliveryPhotoUrl? (≤ 5 min), lostClaimFrom }, sender: { firstName } }` (`getPublicIdentities` ✓). Never the sender's phone, the traveler's surname, the PNR or a code.

### 10.4 Codes — `GET /recipient/{token}/codes` (custody)

Session required (`401 UNAUTHENTICATED` ✓ → the page shows the OTP gate). Returns the DELIVERY counterparty code per §5.2 (viewer `RECIPIENT`, logged `CODE_DISPLAY`), only after a tap ✓ (the page never pre-fetches).

### 10.5 Regenerate — `POST /recipient/{token}/codes/regenerate` (custody)

Same rule as §5.3 ✓ (Plan P6-07): DELIVERY stage locked, else `REGENERATE_NOT_ALLOWED`; cap → `REGEN_LIMIT_REACHED`. OTP: `cur_recipient_otp` purpose `CODE_REGEN` ✓ to the recipient phone (step 1 `{}` → `202`, step 2 `{ otpId, otpCode }` → regenerate), then the §5.3 transaction with actor `RECIPIENT`.

### 10.6 Report — `POST /recipient/{token}/report` (custody; arch §8.11, §9.5)

Session required. Body `{ type, description (10–1000), claimedAmountPaise? }`. `RECIPIENT_REPORT_TYPES` (new): the DISP-001 claim types `DAMAGED`, `MISSING_CONTENTS`, `NOT_DELIVERED`, `WRONG_PARCEL`, `CASH`, `MISDECLARED`, `BEHAVIOUR_SAFETY`, plus the non-claim types `CANNOT_FIND_TRAVELER`, `OTHER`.
1. **`NOT_DELIVERED`** before `delivery deadline + CFG-LOST-CLAIM-GRACE` ✓ → **`LOST_CLAIM_TOO_EARLY`** ✓ with `reportableFrom` (delivery deadline = `cur_delivery.expected_arrival_at` at the time of the report, **OP-9**), checked synchronously before anything is stored (arch §8.11).
2. Insert `cur_recipient_report` (**OP-7**); outbox `custody.recipient.report_submitted` ✓ `{ reportId, deliveryId, bookingId, type, isClaimType, withinClaimWindow }` (no text).
3. `201 { reportId }`; the page shows "We've received your report".

Claim-type routing (arch §7.5: trust for a claim inside the DISP-001 windows, backoffice otherwise; "one report never creates both"): until P8-03 adds the trust subscriber, backoffice opens a support case for **every** report (**OP-8**). Photos with a report arrive with P8-03 (recipient `DISPUTE` evidence).

### 10.6a Built in P6-07 (v1.5)

- **Resolution.** The kernel authz guard resolves `@Recipient()` routes through the port `RecipientResolver` (platform specification §7.4, v1.15), implemented by custody (`RecipientLinkResolver`): the `recipient-token:ip` limit is taken **before** the lookup, also for a malformed token (no enumeration by cheap misses); the token must be 43 base64url characters; unknown, expired and malformed are the same `404 NOT_FOUND` body. `GET /recipient/{token}` is `@Recipient({ optional: true })` and answers `200 { state: 'UNAVAILABLE' }` without an actor. The actor is `RECIPIENT` with the delivery id (kernel write limit per delivery).
- **Session.** `RecipientSessionGuard` (custody; used by marketplace for `/deliver`) runs after the kernel guard and **before** the idempotency interceptor, so a `401` is never stored. The `gp_rs` secret (32 random bytes, base64url) travels only in `Set-Cookie` — never in a response body, so the idempotency store never holds it; a replayed verify returns `{ state: 'READY' }` without a cookie and the page verifies again. Stored as `session_hmac = blindIndex('RECIPIENT_SESSION', secret)`, `device_hash = blindIndex('RECIPIENT_SESSION', 'device:' + user agent)`. A session counts while it is not revoked, is younger than `CFG-RECIPIENT-LINK-TTL` and its link is live; several devices (family members) may hold sessions for one delivery. `Max-Age` = `CFG-RECIPIENT-LINK-TTL` in seconds.
- **OTP.** The per-delivery rate counts `cur_recipient_otp` rows of every purpose in the `CFG-OTP-RATE-LIMIT` window; the cooldown and the rate answer `429 RATE_LIMITED` with `retryAfterSeconds`. The platform OTP budget (`messaging.otpBudget`) is taken after the insert (the phone is known only after the logged read). `RECIPIENT_OTP` is the single Meta authentication template of the messaging port (`goparcel_auth_code`), in English (the recipient has no account and no language choice; Hindi only from a native speaker). `202` carries `maskedPhone` (`••••` + last four digits). The verify steps (`{ code }`, `{ otpId, otpCode }`) also take the access `otp-verify:ip` limit. `{ code }` consumes the delivery's open `VIEW` OTP (or, when none is open, the latest one, to answer `OTP_EXPIRED` / `OTP_ALREADY_USED` / `OTP_LOCKED` precisely). A send failure logs the OTP id and failure class only. FAILED delivery reports land on the row through `custody.record-recipient-otp-delivery` (subject `cur_recipient_otp`).
- **Sender as recipient (OP-14).** `shipments.getRecipientContact` already returns the sender's own number for an `isSender` parcel through access's logged `getContactForNotification`; custody needs no extra access call (the access log purpose is `notification:recipient-otp:<otpId>`).
- **View (§10.3).** `revealed` = now ≥ the DELIVERY round's `seat_reveal_at`; `seat` only after it and only for train/bus (through `CustodyHandover.seatFor`, logged); `meetingPoint` for a car trip = the delivery stop's place name after the reveal (a pinned point arrives with P7-06); `stopTime` = estimated else scheduled arrival at the delivery stop; `deliveredAt` = the DELIVERY round's verification time; `sender.firstName` null when the sender has no profile name; `privacyNoticeVersion` = `RECIPIENT_PRIVACY_NOTICE_VERSION` (contracts; the notice text is a legal item for the product owner).
- **Deliver (§6.3).** The recipient enters the traveler's code: submitter side `COUNTERPARTY`, actor `RECIPIENT` (state events and `verified_by_side` as for the sender); the same `handover:delivery:<id>` bucket as the traveler's submissions.
- **Report (§10.6).** `withinClaimWindow` = a claim type and (the delivery is not terminal, or now ≤ `terminal_at` + `CFG-CASH-DISPUTE-MINUTES` for `CASH`, else + `CFG-DISPUTE-WINDOW`). The description is stored encrypted (AAD `cur_recipient_report.description_enc:<id>`) with the session id; `claimedAmountPaise` ≤ ₹10,00,000 (validation bound, not policy). `RECIPIENT_REPORT_RATE_LIMIT` is taken before the use case.

### 10.7 Web page `/r/:token` (TD-12)

Static shell with no server-rendered personal data; all data by `fetch` after the OTP. **No `@sentry/nextjs`** on `/r/*` (Plan P6-09) and no third-party script, font or image; CSP `default-src 'self'; script-src 'self' 'nonce-…'; connect-src 'self'; img-src 'self' <storage host for signed URLs>; frame-ancestors 'none'; base-uri 'none'` [PROPOSED]; `Referrer-Policy: no-referrer`; `<meta name="robots" content="noindex">`; a generic `<title>` and no Open Graph tags (link previews show nothing about the delivery). "Never share your code by phone" beside every code ✓.

(v1.8) **As built in P6-09.** The app proxy sends a per-request nonce CSP on `/r/:token` and on the handover pages (§12.2): `default-src 'self'`; `script-src 'self' 'nonce-…' 'strict-dynamic'`; `style-src 'self' 'nonce-…'`; `img-src 'self' data:` plus the object store's origin (the delivery photo is a signed URL); `connect-src 'self'` (the API is same-origin through the proxy); `media-src 'self' blob:`; `frame-src`, `frame-ancestors`, `object-src`, `base-uri` `'none'`; `form-action 'self'`; with `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `nosniff`, `Cross-Origin-Opener-Policy: same-origin`, `Cache-Control: no-store`, `Permissions-Policy` with `camera=()` (and `X-Robots-Tag: noindex, nofollow`, besides the `robots` meta). The object store's origin comes from the web variable **`STORAGE_ORIGIN`** (optional; `https` outside local; unset → same origin only), never a hard-coded provider. The web app loads no error-reporting SDK at all (no `@sentry/nextjs` is installed); T-E2E-CUS-03 fails if the served HTML or any script of `/r/:token` names Sentry or if the page requests another origin. The page uses its own plain API client (no user-session code) and receives only its own message groups.

---

## 11. Support-case core (P6-01, P6-07; backoffice; **OP-17**, **OP-29**)

### 11.1 Model

Tables §2.1; state machine §3.5. `SUPPORT_CASE_CATEGORIES` (new): `RECIPIENT_REPORT`, `ACCOUNT_RECOVERY`, `CUSTODY`, `BOOKING`, `PAYMENT`, `PRIVACY_CORRECTION` ✓ (schema), `OTHER`. Backoffice contract `BackofficeSupport.openCase({ raisedByType, userId?, deliveryId?, bookingId?, tripId?, category, firstMessage: { authorType, authorId, body }, sourceEventId? })` (on the caller's transaction; `body` encrypted). Messages carry personal data only in `body_enc`.

### 11.2 Subscribers (each idempotent: `plt_processed_event` ✓ + `source_event_id` UNIQUE)

| Event | Handler | Case |
|---|---|---|
| `custody.recipient.report_submitted` ✓ | `backoffice.open-support-case-recipient-report` | `raised_by_type RECIPIENT`, `delivery_id`, `booking_id`, category `RECIPIENT_REPORT`; first message = the report description (read through `custody.reports.get(reportId)`, author `RECIPIENT`, author id = delivery id). From P8-03 it skips claim-type reports inside the claim windows (**OP-8**) |
| `access.recovery.rematch_failed` ✓ | `backoffice.open-support-case-rematch-failed` | `raised_by_type USER`, `user_id`, category `ACCOUNT_RECOVERY`; first message author `SYSTEM`: "Selfie re-match failed (`<purpose>`, `<cause>`)" — no personal data (access spec §13 ✓, AUTH-004 AC 1) |
| `custody.delivery.exception_opened` (new, **OP-18**) | `backoffice.open-support-case-exception` | `raised_by_type USER` (the traveler), `delivery_id`, `booking_id`, category `CUSTODY`; first message = the exception description (read through `CustodyReports.getException(reportId)`, v1.1) |

### 11.3 Staff reads in P6

`GET /admin/support-cases?deliveryId=&userId=&status=` and `GET /admin/support-cases/{id}` (S, O, SA; messages decrypted for staff, the detail read audited) — read-only, used by the delivery monitor (§13). (v1.5) Built in **P6-07** with the subscribers (T-SUP-03 needs them; backoffice specification v1.7 §2.4): staff command `SUPPORT_CASE_VIEW` (PRD v2.20 "View support cases" ✅ S, O, SA), keyset cursor, the detail writes one `SUPPORT_CASE_VIEW` audit row (ids and counts only). Commands (start, reply, resolve, close) and `/admin/support` are P9-07; user endpoints P8-05 (**OP-29**).

---

## 12. Web (P6-08, P6-09)

### 12.1 Camera pipeline and offline queue (`packages/ui`; arch §8.10 step 1, §8.9 offline, §13.2)

- **Camera:** `getUserMedia` (D-16; no gallery input), capture to canvas, re-encode JPEG/WebP stepping quality down until ≤ `CFG-PHOTO-MAX-KB` ✓, SHA-256 via SubtleCrypto, `capturedAt` device time. Upload with retry/backoff for `CFG-UPLOAD-RETRY-MINUTES` ✓ (persisted in IndexedDB so a reload continues), then "Photo upload failed" with a manual retry.
- **Offline code queue:** IndexedDB store `handover-queue` `{ deliveryId, stage, route ('pickup' | 'deliver' | 'return-handover' | recipient deliver), code, claimedAt, idempotencyKey, cashTap? }` ✓; "Saved — will verify when you're back online" ✓ — never "correct". Flush on `online`, on app open, and through Background Sync (Serwist ✓) where supported; deleted on a server answer (2xx or a deterministic 4xx, which is shown) or after 24 h ✓. The traveler's queued "Cash ₹X received" tap is submitted before the code entry of the same stage (**OP-3**). The service worker caches static assets only, never API responses (arch §13.1 ✓). The code is the only secret stored, and only until it is acknowledged.
- **"Handed over — waiting for network"** posts `handover-claim` (queued the same way).

(v1.6) Built in **P6-08** as `@goparcel/ui/camera` and `@goparcel/ui/offline` (separate entry points without React, so only the routes that use them load them; the main `@goparcel/ui` entry is unchanged):
- **Outbox.** Every action is written to IndexedDB (database `goparcel-offline`, stores `handover-queue`, `handover-outcomes`, `photo-uploads`) *before* it is sent, also when online; the page shows success only for a server 2xx (`submit` → `ACCEPTED`), else "Saved — will verify when you're back online" (`QUEUED`). `navigator.storage.persist()` is requested (best effort).
- **Entries.** Kinds `code` (routes as above), `cash-received` and `handover-claim` (party or recipient) are separate records rather than a `cashTap?` field, because the cash tap can be made without a code entry on the traveler's phone (the sender may enter the traveler's code). `claimedAt` = device time of the tap. A repeat of a waiting action (same code for the stage, the stage's cash tap or claim) returns the waiting entry with its key.
- **Send order.** Stages in the order of their first action; inside a stage the cash tap, then the claim, then the code (**OP-3**). An entry that is kept for a retry holds back the later entries of its stage; a network failure stops the flush. Flushes from all tabs and the service worker run under one Web Lock (`gp-handover-queue`), so an entry is never sent twice and the order holds across contexts.
- **Answers.** 2xx → deleted. Deterministic 4xx (incl. `CODE_INVALID`, `CODE_LOCKED`, `STATE_CONFLICT`, `NOT_FOUND`, `IDEMPOTENCY_KEY_REUSED`) → deleted, and an outcome `{ deliveryId, stage, kind, status, problemCode, attemptsLeft? }` is kept for the page to show — **never the code**. Kept with the same `Idempotency-Key`: network failure or no answer within 20 s, 401 (sign in again), 408, 425, 429, 5xx, `SERVICE_PAUSED`. After 24 h an unsent entry is deleted with an `EXPIRED` outcome; outcomes are deleted when shown or after 24 h. (24 h is also the server's idempotency window, platform spec §4.)
- **Recipient entries** store SHA-256 of the link token, not the token (the code stays the only secret on the device); only the `/r/:token` page, which holds the token, sends them.
- **Background Sync** (Chromium): the page registers tag `gp-offline-queue`; the service worker flushes the queue and the photo uploads with its own in-memory session (refresh cookie under the shared `gp-refresh` lock, access spec §5.2) and rejects the sync while entries wait, so the browser retries. It stores and caches nothing (arch §13.1). Safari and Firefox have no Background Sync: the page flushes on open, on `online`, on becoming visible and on a backoff timer (5 s doubling to 5 min) while entries wait.
- **Camera.** Rear camera, long edge ≤ 1600 px, JPEG (WebP only if asked and produced by the browser), quality 0.85 → 0.45, then the size by 20 % steps down to a 640 px edge, else "too large"; one canvas, released after use (memory on low-end phones). After encoding, JPEG APP1/APP13/COM segments and WebP `EXIF`/`XMP ` chunks are removed if any engine wrote them (defence in depth for §9.2), and the checksum is taken over exactly the bytes uploaded.
- **Uploads.** Saved as bytes with checksum; create → PUT to the write-once URL (no cookies, no `Authorization`) → complete. A lost create or complete answer is retried with the same key; a new URL (failed PUT, `CHECKSUM_MISMATCH` reason `MISSING`/`CHECKSUM_MISMATCH`) needs a new create with **new keys** (the old key would replay the old URL). Reason `METADATA`/`TOO_LARGE`/`WRONG_TYPE` or another deterministic 4xx → FAILED at once (retake). A handover photo waits while its stage's code is queued and on `STATE_CONFLICT` `NOT_VERIFIED`. Backoff 2 s doubling to 60 s with jitter until `CFG-UPLOAD-RETRY-MINUTES`, then FAILED with a manual retry (a new window); stored photos are deleted at once, failed ones after 24 h. The client uses the approved `CFG-PHOTO-MAX-KB` / `CFG-UPLOAD-RETRY-MINUTES` values ((v1.7) `GET /deliveries/{id}` publishes the live values as `clientConfig { photoMaxKb, uploadRetryMinutes }` and the pages pass them to the camera and the photo queue (the package defaults stay as the fallback before the first read); the server still enforces its own).

### 12.2 Screens (App Flow §5.3–§5.6, §6.6–§6.8, §7, §11.1)

| Route | Calls | Notes |
|---|---|---|
| `/deliveries/:id/pack` | `POST …/evidence`, upload, `…/complete` | App Flow §5.3; booking code from `GET /bookings/{id}` ✓ |
| `/deliveries/:id/pickup` | `GET /deliveries/{id}`, `GET …/codes/PICKUP`, `POST …/pickup`, `POST …/cash-received`, `POST …/handover-claim`, `POST …/traveler-no-show` / `sender-no-show`, `POST …/codes/PICKUP/regenerate`, evidence | Sender and traveler views (§5.4, §6.7); decline buttons hidden until P7-02 (**OP-19**); call, message, location hidden until P7-06 |
| `/deliveries/:id/deliver` | `GET /deliveries/{id}`, `GET …/codes/DELIVERY` (traveler code), `POST …/deliver`, `POST …/cash-received` (COD), `POST …/recipient-missed`, evidence | §6.8; refused / traveler-missed / return-plan buttons hidden until P7-03 |
| `/deliveries/:id/return` | `GET …/codes/RETURN`, `POST …/return-handover`, regenerate | §5.6; reachable once P7-03 creates RETURN stages |
| `/deliveries/:id/report` | evidence (EXCEPTION), `POST …/exception-report` | HAND-012 (**OP-18**) |
| `/deliveries/:id/evidence` | `GET /deliveries/{id}/evidence` | signed URLs, ≤ 5 min |
| `/trips/:id/handovers` | `GET /trips/{id}/handovers` (marketplace), `POST …/approach` | §6.6; pending-sync badges and claims |
| `/r/:token` | §10 | §10.7 rules |
| `/admin/deliveries` | §13 | admin host |

Every route: PRD §5.7 states (loading, empty, error, offline, session expiry, pending sync) ✓; axe clean ✓; JS budget per route as P3-09/P4-09/P5-10 (measured size + ~4 KB where the shell already exceeds 170 KB); SUSPENDED users keep `/deliveries/:id`, `/deliver`, `/return`, `/report` (App Flow §3.3 ✓, BR-41). English copy from the team; Hindi only from a native speaker.

(v1.8) **Built in P6-09** (`apps/web/features/handover`, `features/recipient`, `features/review/delivery-monitor.tsx`):
- **Reaching the screens.** The booking body (`GET /bookings/{id}`, marketplace) carries `deliveryId` (null until the delivery exists); the booking page links to the handover screens of the viewer's role. `/deliveries/:id` itself is P7-08, so the handover screens link back to the booking (party) or the trip's handover list (traveler). `/pack` reads the booking code from `GET /deliveries/{id}` (not `GET /bookings/{id}`).
- **Party view.** `GET /deliveries/{id}` `cashConfirmation` carries `amountPaise` (the booking price: "Cash ₹X received", "Pay ₹X cash to {name}").
- **Nothing claims success before the server.** Codes, cash taps and claims go through the §12.1 outbox: "Saved — will verify when you're back online" until the server answers; when a saved action is answered in the background the page reads the delivery again and shows the server's state (or the late answer, once). A browser without IndexedDB sends once with a fresh key and says so on failure; pages warn that photos then need the page kept open.
- **Cash before code (OP-3).** On a cash or COD stage the traveler's code entry is replaced by "Confirm the cash first, then enter the code." until the cash tap is accepted or saved.
- **Code entry** auto-submits on the 6th digit (large tap targets, one hand); a refused code shows the tries left; a lockout shows "Code entry locked" — the counterparty (sender of PICKUP / RETURN, recipient) gets "Get new codes" with the WhatsApp OTP, the traveler is told to ask for them. A code is read only after the tap and hidden again on request.
- **Photos.** In-page camera only (D-16); the pages pass `clientConfig.photoMaxKb × 1024` and `uploadRetryMinutes × 60 000` to the camera and the photo queue; each job shows "Saved on this phone", "Uploading", "Photo upload failed" (Try again / Retake). Exception-report photos are kept in memory and queued as `EXCEPTION` evidence only after the report is accepted (no orphan uploads for a report that failed). Evidence images load lazily with `referrerPolicy="no-referrer"`; "Refresh photos" reads new signed URLs.
- **Trip handovers** (`/trips/:id/handovers`): rows grouped by stop and time; "Now" / "Later" / "Done ✓", badges, a local "Saved offline" badge from the outbox, the cash to collect, "Send '30 min away'" / "Send 'Arrived'" on bus and car trips, and "Pull over before using the app" on car trips.
- **Recipient page** uses the fixed entry id `recipient` for its outbox entries (the page never learns the delivery id); "That's not right" on a COD confirmation (within 30 min) opens a `CASH` recipient report (§10.6), while the party's cash dispute stays hidden until P8-03. The recipient's "handed over" claim is not offered (App Flow §7 does not list it).
- **Hidden until P7 (OP-19):** decline at pickup, recipient refused, "I missed the handover", the return plan and missed choice, call, quick message and location.
- **Staff monitor** (`/deliveries` on the admin host): the six views as tabs, "Load more" over the keyset pages, the audited detail in the drawer, a photo only with a reason (§9.4) and the signed export (§9.6).
- **Budget.** The handover routes sit in the signed-in shell (over 170 KB alone, §12.2 above): measured size + ~4 KB each (about 178–194 KB); `/r/:token` is held to 170 KB (about 169 KB): its first load is the OTP gate, and the verified part (status, codes, offline queue, report) is fetched after the OTP.

---

## 13. Delivery monitor backend (P6-09a; App Flow §11.1, arch §13.4)

Backoffice controller (admin host), roles S, O, F, SA read (PRD §3.5 "View delivery details" 👁) (**OP-33**). Backoffice composes custody read contracts (`custody.monitor.list`, `custody.monitor.detail`) with marketplace (`pendingReports.listForMonitor`, booking short code and payment method) and its own review items and support cases.

| View (`GET /admin/deliveries?view=`) | Rows |
|---|---|
| `today` | deliveries with a stage whose `window_starts_at` is today (IST) |
| `overdue` | IN_TRANSIT past `expected_arrival_at + CFG-DELIVERY-OVERDUE-GRACE` |
| `pending-sync` | stages past `sync_due_at` unverified; PENDING reports (incl. deferred, §7.3) |
| `claims` | stages with a handover claim and no verification |
| `exceptions` | status EXCEPTION; stages LOCKED (lockouts) |
| `early` | `early_delivery_flag` with an open `EARLY_DELIVERY` item |

Row: booking short code, delivery id, status, stage times, trip mode, flags, open review items and support cases count — no names or phones. Cursor pagination (`REVIEW_PAGE_SIZE_MAX` ✓ 50). `GET /admin/deliveries/{id}`: timeline (state and custody events, claims, reports, evidence metadata), review items, support cases. Evidence view and export: §9.4, §9.6.

(v1.7) **Built in P6-09a** (custody `application/monitor.ts`, backoffice `application/delivery-monitor.ts`, `http/deliveries.controller.ts`):
- **Staff command** `DELIVERY_VIEW` (SUPPORT, OPS, FINANCE, SENIOR_ADMIN; PRD §3.5 "View delivery details" 👁, **OP-33**). A staff member without one of these roles → `FORBIDDEN` (audited `AUTHZ_DENIED`). The list writes no audit row (ids only, like every queue list); each detail read writes one `DELIVERY_VIEW` audit row (ids and counts only) in the read's transaction.
- **Pages.** Keyset over `(sort_at, id)`, oldest first (the longest-waiting problem on top); cursor = base64url of the last key; `limit` 1 … 50 (default 50); an unreadable cursor → `VALIDATION_FAILED`. Each page costs a fixed number of queries (custody: keys, deliveries, latest rounds; backoffice: booking facts, pending reports, trip modes, open review items, support-case counts), never one per row. The response carries `asOf` (server time). A row whose sort key changes between two pages (e.g. a delay moves `expected_arrival_at`) may move; it is never duplicated inside one page.
- **View rules.** Only the latest round of each stage counts, and stage conditions hold only while the delivery is in the stage's live status (§3.2), so stages of cancelled or finished deliveries never appear. `today`: a round whose `window_starts_at` falls in the current IST day, sorted by that window. `overdue`: IN_TRANSIT with `expected_arrival_at ≤ now − CFG-DELIVERY-OVERDUE-GRACE` (alerted or not), by expected arrival. `pending-sync`: unverified rounds past `sync_due_at`, or holding a pending-sync report (`report_pending_at`, OP-11 — this is how deferred reports of §7.3 are listed), by the earliest deadline; the row lists the booking's PENDING reports with `deferred` (still PENDING after `apply_at`). `claims`: unverified rounds with `claimed_at`, by the first claim. `exceptions`: status EXCEPTION (by the time of the state event into it) and lockouts (unverified rounds with `locked_at`, by `locked_at`). `early`: driven by backoffice from its open `EARLY_DELIVERY` items (membership is the open item, which custody cannot read), oldest item first; custody gives the rows through `CustodyMonitor.summaries(ids)`.
- **Row** `{ deliveryId, bookingId, shortCode, bookingStatus, paymentMethod, tripId, tripMode, status, exceptionCause, expectedArrivalAt, overdueAlertedAt, terminalAt, flags, stages (latest rounds: times, attempts, lock, claim, report marker), pendingReports, openReviewItems [{ id, type, status }], supportCases { open, total } }`. Flags `DELIVERY_MONITOR_FLAGS`: `EARLY`, `OVERDUE`, `SYNC_OVERDUE`, `PENDING_REPORT`, `CLAIMED`, `LOCKED`, `EXCEPTION`.
- **Detail** adds every round, claims (party and times), state and custody events (actor types, never actor names), evidence metadata (no object keys, checksums or URLs: photos only through §9.4 with a reason), report ids and types (text only on the support case, `SUPPORT_CASE_VIEW`), every pending-sync report of the booking, all review items and the support-case summaries.
- **Reads** are sequential on one pooled connection (a small pool serves many staff screens). Trip modes come from the new batch read `trips.modesOf(tripIds)` (network); booking facts and reports from `MarketplaceMonitor` (marketplace).

---

## 14. Endpoints (`/api/v1`)

"Idem." = `Idempotency-Key` required ✓. Mutations take the kernel write limit ✓. Not a party → `NOT_FOUND`. "Host" = the module whose controller serves it (**OP-15**).

| Method + path | Host | Actor (status guard) | PRD | Request → response | Rate limit | Idem. | Errors |
|---|---|---|---|---|---|---|---|
| GET /deliveries/{id} | marketplace | party (serves SUSPENDED) | HAND-001/005 | → delivery view (stages, reveal, codes state, claims, pending reports, cash confirmation, evidence summary, seat after reveal). (v1.7) Built in **P6-09a** for the P6-09 screens: role, short code, payment method, trip mode, first names only, per stage stop name and time, window, deadline, reveal time (`revealAt`) and `revealed`, approach taps, verification, earliest claim, `locked`, `attemptsLeft`, `regenerationsLeft`, `reportPending`; `seat` present only for the sender as counterparty of a live PICKUP / RETURN round after its reveal (`CustodyHandover.seatFor`, logged; none on car trips; absent otherwise, so the privacy key scan passes); PENDING reports; cash confirmation of a cash or COD booking; evidence counts by stage and status; `clientConfig { photoMaxKb, uploadRetryMinutes }` (§12.1); no-store | — | — | NOT_FOUND |
| GET /deliveries/{id}/codes/{stage} | custody | holder of the code (serves SUSPENDED) | HAND-004 | → `{ code, attemptsLeft, locked }`, no-store | `CODE_DISPLAY_RATE_LIMIT` | — | NOT_FOUND, STATE_CONFLICT |
| POST /deliveries/{id}/codes/{stage}/regenerate | custody | sender (PICKUP, RETURN) | HAND-004 | §5.3 → `202` / `200` | write + `otp-verify` ✓ | yes | REGENERATE_NOT_ALLOWED, REGEN_LIMIT_REACHED, OTP_*, OTP_NOT_SENT, STATE_CONFLICT, NOT_FOUND |
| POST /deliveries/{id}/cash-received | marketplace | traveler | PAY-003/004 | `{ stage }` → `200` | write | yes | STATE_CONFLICT, NOT_FOUND |
| POST /deliveries/{id}/pickup \| /deliver \| /return-handover | marketplace | traveler or counterparty (deliver/return serve SUSPENDED) | HAND-004/006/010 | `{ code, claimedAt? }` → `200` | write + `HANDOVER_SUBMIT_RATE_LIMIT` | yes | CODE_INVALID, CODE_LOCKED, PICKUP_BLOCKED_ACCOUNT, CASH_NOT_CONFIRMED, STATE_CONFLICT, NOT_FOUND |
| POST /deliveries/{id}/handover-claim | custody | traveler (any stage) or sender (PICKUP, RETURN); serves SUSPENDED (v1.2) | PD-27 | `{ stage, claimedAt? }` → `201 { claimId, deliveryId, stage, party, claimedAt }` | write | yes | STATE_CONFLICT, NOT_FOUND |
| POST /deliveries/{id}/approach | custody | traveler (bus, car); serves SUSPENDED (v1.3) | HAND-002 | `{ stage, kind }` → `200 { deliveryId, stage, kind, reportedAt }` | write | yes | STATE_CONFLICT, NOT_FOUND |
| POST /deliveries/{id}/sender-no-show \| /recipient-missed | marketplace | traveler | HAND-008/009, PD-27 | → `202 PENDING_SYNC` (P6: inside the window only, **OP-10**) | write | yes | STATE_CONFLICT, CANCEL_NOT_ALLOWED |
| POST /deliveries/{id}/traveler-no-show | marketplace | sender | BOOK-006, PD-27 | → `202 PENDING_SYNC` | write | yes | STATE_CONFLICT, CANCEL_NOT_ALLOWED |
| POST /bookings/{id}/cancel (CONFIRMED) | marketplace | party | BOOK-005, PD-27 | → `202 PENDING_SYNC` inside the window; else `CANCEL_NOT_ALLOWED` until P7-02 | write | yes | CANCEL_NOT_ALLOWED |
| POST /deliveries/{id}/exception-report (**OP-18**) | marketplace | traveler (serves SUSPENDED) | HAND-012 | §6.5 → `200` | write | yes | STATE_CONFLICT, VALIDATION_FAILED |
| POST /deliveries/{id}/evidence; POST …/evidence/{eid}/complete | custody | party per §9.1 | HAND-003/004 | §9.2 → `201` / `200` | write + `EVIDENCE_RATE_LIMIT` | yes | CHECKSUM_MISMATCH, VALIDATION_FAILED, STATE_CONFLICT |
| GET /deliveries/{id}/evidence | custody | party per §9.4 | HAND-007 | → list with signed URLs | — | — | NOT_FOUND |
| GET /trips/{id}/handovers | marketplace | traveler (own) | HAND-001/002 | → stages by stop and time, first names, badges. (v1.8) Built in **P6-09**: `{ tripId, tripMode, items }`, one item per delivery and stage (latest round; stages of CANCELLED deliveries left out): delivery and booking ids, short code, delivery status, payment method, `cashAmountPaise` (cash stage only), sender first name, stage, round, `live` (the delivery is in the stage's live status), stop id, name and time, window, sync deadline, approach taps, verification, claim, badges `SYNC_OVERDUE` / `REPORT_PENDING` / `CLAIMED` / `LOCKED` (unverified only); sorted by stop time (else window), stage, short code; serves SUSPENDED; no-store; a sender, a stranger, an unknown or malformed id → `NOT_FOUND` | — | — | NOT_FOUND |
| GET /recipient/{token} | marketplace (custody guard) | recipient | HAND-006, PD-12 | §10.3 | `RECIPIENT_TOKEN_RATE_LIMIT` | — | — (generic) |
| POST /recipient/{token}/otp | custody | recipient | PD-12 | §10.2 | token + `CFG-OTP-RATE-LIMIT`, cooldown | yes | OTP_*, OTP_NOT_SENT, RATE_LIMITED, NOT_FOUND |
| GET /recipient/{token}/codes | custody | recipient session | HAND-006 | §10.4 | `CODE_DISPLAY_RATE_LIMIT` | — | UNAUTHENTICATED, STATE_CONFLICT |
| POST /recipient/{token}/codes/regenerate | custody | recipient session | HAND-006, §8.9 | §10.5 | token + OTP limits | yes | REGENERATE_NOT_ALLOWED, REGEN_LIMIT_REACHED, OTP_* |
| POST /recipient/{token}/deliver (v1.1: arrives with the recipient session in P6-07; the use case §6.3 is shared) | marketplace (custody guard) | recipient session | HAND-006 | `{ code, claimedAt? }` → `200` | `HANDOVER_SUBMIT_RATE_LIMIT` | yes | CODE_INVALID, CODE_LOCKED, CASH_NOT_CONFIRMED, STATE_CONFLICT |
| POST /recipient/{token}/handover-claim | custody | recipient session | PD-27 | `{ claimedAt? }` → `201` | token | yes | STATE_CONFLICT |
| POST /recipient/{token}/report | custody | recipient session | DISP-001, SUP-001 | §10.6 → `201` | token + `RECIPIENT_REPORT_RATE_LIMIT` | yes | LOST_CLAIM_TOO_EARLY, VALIDATION_FAILED |
| GET /admin/deliveries; GET /admin/deliveries/{id} | backoffice | S, O, F, SA | ADMIN-005 | §13 | — | — | FORBIDDEN, NOT_FOUND |
| POST /admin/deliveries/{id}/evidence/{eid}/view | backoffice | S, O, SA ⚠ (reason) | HAND-007, BR-15 | `{ reasonCode, note? }` → `{ url, expiresAt }` | write | yes | FORBIDDEN, VALIDATION_FAILED |
| POST /admin/deliveries/{id}/evidence-export (**OP-13**) | backoffice | O, SA ⚠ (reason) | HAND-007 | `{ reasonCode, note? }` → `201 { exportId, downloadUrl }` | write | yes | FORBIDDEN, STATE_CONFLICT |
| GET /admin/support-cases; GET /admin/support-cases/{id} (**OP-29**) | backoffice | S, O, SA | SUP-001 | §11.3 | — | — | FORBIDDEN, NOT_FOUND |

---

## 15. Error codes

New codes need an architecture §9.1 row and an `errors.ts` entry (**OP-2**). All are named in arch §9.5 / App Flow §9 except `CASH_NOT_CONFIRMED`.

| Code | Status [PROPOSED] | Raised by | `extra` |
|---|---|---|---|
| `CODE_INVALID` | 422 | handover submissions | `attemptsLeft` |
| `CODE_LOCKED` | 423 | handover submissions | `regenerationsLeft` |
| `PICKUP_BLOCKED_ACCOUNT` | 403 | pickup (PD-26) | — (no reasons of the other party) |
| `REGENERATE_NOT_ALLOWED` | 409 | regenerate before lockout | — |
| `REGEN_LIMIT_REACHED` | 409 | regenerate at the cap | — |
| `CHECKSUM_MISMATCH` | 422 | evidence complete | `reason` (`CHECKSUM_MISMATCH`, `TOO_LARGE`, `WRONG_TYPE`, `MISSING`) |
| `LOST_CLAIM_TOO_EARLY` | 409 | recipient report (P8: disputes) | `reportableFrom` |
| `CASH_NOT_CONFIRMED` (new, **OP-3**) | 409 | pickup / delivery of a cash or COD booking without the traveler's confirmation | — |
| `STATE_CONFLICT` ✓, `CANCEL_NOT_ALLOWED` ✓, `NOT_FOUND` ✓, `VALIDATION_FAILED` ✓, `UNAUTHENTICATED` ✓, `FORBIDDEN` ✓, `RATE_LIMITED` ✓, `OTP_INVALID` ✓, `OTP_EXPIRED` ✓, `OTP_LOCKED` ✓, `OTP_ALREADY_USED` ✓, `OTP_NOT_SENT` ✓ | as `errors.ts` | | |

`202 PENDING_SYNC` is a success body `{ status: 'PENDING_SYNC', pendingReportId, bookingId, type, applyAt }` (arch §9.1 ✓; v1.2 adds `bookingId` and `type` so one client handler serves all four routes), not an error code.

---

## 16. Events, handlers, jobs

### 16.1 Emitted (ids and non-personal facts only; arch §7.5)

| Event | Publisher | When | Payload | Subscribers |
|---|---|---|---|---|
| `custody.delivery.seat_revealed` ✓ | custody | §8.1 | `{ deliveryId, bookingId, stage }` | comms |
| `custody.delivery.approach_reported` (new) | custody | §8.2 | `{ deliveryId, bookingId, stage, kind }` | comms (`TRAVELER_APPROACHING` / `TRAVELER_ARRIVED`) |
| `custody.delivery.handover_claimed` ✓ | custody | §7.2 | `{ deliveryId, bookingId, stage, party }` | comms (none in P6), monitor |
| `custody.delivery.sync_overdue` ✓ | custody | §8.3, §5.4 | `{ deliveryId, bookingId, stage, cause }` | backoffice |
| `custody.delivery.overdue` ✓ | custody | §8.4 | `{ deliveryId, bookingId, expectedArrivalAt }` | comms, backoffice |
| `custody.delivery.photo_missing` ✓ | custody | §9.3 | `{ deliveryId, bookingId, stage }` | backoffice |
| `custody.delivery.early_delivered` ✓ | custody (in the marketplace delivery transaction) | §6.3 | `{ deliveryId, bookingId, expectedArrivalAt, verifiedAt }` | backoffice; trust (P8) |
| `custody.delivery.packing_gap` ✓ | custody | §8.5 | `{ deliveryId, bookingId, gapSeconds }` | backoffice |
| `custody.delivery.exception_opened` (new) | custody | §6.5 | `{ deliveryId, bookingId, cause, reportId }` (v1.1: `reportId` = the `cur_exception_report` row) | backoffice |
| `custody.handover.locked_out` (new) | custody | §5.4 | `{ deliveryId, bookingId, stage, round }` | none in P6 (metric, alert, monitor); trust (P8 repeated-lockout flag) |
| `custody.handover.codes_regenerated` (new) | custody | §5.3, §10.5 | `{ deliveryId, stage, round, by }` | none in P6 (audit trail, monitor) |
| `custody.evidence.stored` (new in catalogue) | custody | §9.2 | `{ evidenceId, deliveryId, stage }` | none in P6 |
| `custody.recipient.report_submitted` ✓ | custody | §10.6 | `{ reportId, deliveryId, bookingId, type, isClaimType, withinClaimWindow }` | backoffice; trust (P8-03) |
| `marketplace.booking.picked_up` ✓ / `.delivered` ✓ | marketplace | §6.2 / §6.3 | `B` | comms (sender, traveler, recipient) |
| `marketplace.cash.confirmed` (new) | marketplace | §6.1 | `{ bookingId, deliveryId, stage, amountPaise, senderId, travelerId }` | comms |
| `marketplace.pending_report.held` / `.superseded` (new) | marketplace | §7.1 / §7.3 | `{ pendingReportId, bookingId, type, applyAt, senderId, travelerId }` (v1.2: the party ids for comms) | comms |
| `money.dues.changed` ✓, `money.dues.item_created` ✓ | money | E8 / E9 (§6) | money ✓ | money `dues-policy` ✓, comms ✓ |

### 16.2 Handlers, sweepers, jobs

| Name | Kind | Trigger | Section |
|---|---|---|---|
| `custody.on-trip-delay` | handler (custody) | `network.trip.delay_reported` ✓ | §4.2 |
| `custody.sweep-reveal` (1 min ✓) | sweeper | `cur_handover_stage.seat_reveal_at` | §8.1 |
| `custody.sweep-sync` (1 min [PROPOSED]) | sweeper | `cur_handover_stage.sync_due_at` | §8.3 |
| `custody.sweep-overdue` (5 min [PROPOSED]) | sweeper | `cur_delivery.expected_arrival_at` + grace | §8.4 |
| `custody.sweep-photos` (5 min [PROPOSED]) | sweeper | `cur_evidence.due_at` | §9.3 |
| `marketplace.sweep-pending-reports` (1 min ✓) | sweeper (marketplace) | `bkg_pending_report.apply_at` | §7.3 |
| `files.integrity-sweep` ✓ (daily 04:00 IST) | job (kernel) with the custody source | — | §9.5 |
| `backoffice.open-review-item-{early-delivery, delivery-overdue, photo-missing, handover-sync-overdue, packing-gap}` | handlers (backoffice) | custody events | §8.6 |
| `backoffice.open-support-case-{recipient-report, rematch-failed, exception}` | handlers (backoffice) | §11.2 events | §11.2 |
| comms handlers for §17 | handlers (comms) | §16.1 events | §17 |
| `marketplace.backfill-deliveries` | one-off script | P6-02 deploy | §4.7 |

---

## 17. Notifications (comms templates; comms spec §3.4 procedure, **OP-24**)

Each template needs a registry entry and a seed (`WHATSAPP`, `IN_APP` × `en`; `hi` only from a native speaker). **No message contains a code** (BR-42); recipient messages carry the link only.

| Event | Template (new unless ✓) | To | Deep link (App Flow §10 ✓) |
|---|---|---|---|
| `marketplace.booking.confirmed` | `RECIPIENT_LINK` | recipient (WhatsApp only) | `/r/:token` |
| recipient OTP (custody, not comms) | `RECIPIENT_OTP` (Meta authentication template) | recipient | — |
| `custody.delivery.seat_revealed` | `SEAT_REVEALED` | sender (PICKUP, RETURN), recipient (DELIVERY) | `/deliveries/:id/pickup` (RETURN: `/deliveries/:id/return`, v1.3) / `/r/:token` |
| `custody.delivery.approach_reported` | `TRAVELER_APPROACHING` (30 min) / `TRAVELER_ARRIVED` (arrived) (v1.3: two templates) | counterparty | `/deliveries/:id/pickup` (RETURN: `/deliveries/:id/return`) / `/r/:token` |
| `marketplace.cash.confirmed` | `CASH_CONFIRMED` | sender (pickup), recipient (COD) | `/deliveries/:id/pickup` / `/r/:token` |
| `marketplace.booking.picked_up` | `PICKED_UP` | sender, traveler, recipient | `/deliveries/:id` / `/r/:token` |
| `marketplace.booking.delivered` | `DELIVERED` | sender, traveler, recipient | `/deliveries/:id` / `/r/:token` |
| `marketplace.pending_report.held` | `REPORT_HELD` | both parties | `/bookings/:id` |
| `marketplace.pending_report.superseded` | `REPORT_SUPERSEDED` | both parties | `/bookings/:id` |
| `custody.delivery.overdue` | `DELIVERY_OVERDUE` | sender, traveler | `/deliveries/:id` |

`SEAT_REVEALED` never contains the coach or seat (read on the page, logged). (v1.3) **P6-05 builds every row of this table** that earlier tasks did not (`RECIPIENT_LINK` P6-02, `REPORT_*` P6-04, `RECIPIENT_OTP` P6-07): handlers `comms.notify-seat-revealed`, `-traveler-approaching`, `-cash-confirmed`, `-picked-up`, `-delivered`, `-delivery-overdue` (comms `DeliveryNotifications`). Account holders get their WhatsApp/in-app rows by preference; the recipient one WhatsApp row `recipient:<deliveryId>` resolved to `r/<token>` at send time. Params are `deliveryId` (and `stage`) only — no name, seat, amount or code; the WhatsApp text is shared by every audience and names nobody. "30 min away" and "Arrived" are two templates so that each has one approved Meta text and no enum value is rendered into a message. Template names for Meta: `goparcel_seat_revealed_v1`, `goparcel_traveler_approaching_v1`, `goparcel_traveler_arrived_v1`, `goparcel_cash_confirmed_v1`, `goparcel_picked_up_v1`, `goparcel_delivered_v1`, `goparcel_delivery_overdue_v1` (English; Hindi only from a native speaker). Staging needs Meta approval of every WhatsApp template (`STAGING_DEPLOY` stays `false` until the Meta credentials are set; local and CI use the console adapter).

---

## 18. Privacy and security

- Personal data in custody: recipient tokens (hash + ciphertext), codes (ciphertext + HMAC), recipient report text, traveler exception-report text (`cur_exception_report`, v1.1), support messages (encrypted), evidence photos (private bucket). Recipient phone and name stay in shipments and are decrypted only through `getRecipientContact` (logged). Never in logs, events, metrics, error extras or audit payloads; URLs with a token are redacted in request logs ✓.
- Every code display and recipient-link read writes `cur_sensitive_access` ✓; every staff evidence view writes `cur_evidence_access` with a reason ✓ (BR-15); seat reveals are logged by network ✓.
- Brute force: attempts per stage across both codes ✓ + `HANDOVER_SUBMIT_RATE_LIMIT`; recipient OTP attempts, cooldown and rate ✓; token resolution rate ✓. Attempt writes survive the 4xx rollback (`afterRollback` ✓).
- Recipient scope: the session cookie is bound to one token path and validated against the delivery on every request; a session or token never reaches another delivery (HAND-006 AC 1).
- `/r/*`: §10.7 (no Sentry, no third-party script, strict CSP, no-referrer, noindex).
- Threats (arch §10.7 ✓): false delivery and code phishing → encrypted attempt-limited codes, never in messages, recipient OTP, plausibility holds; forwarded link → recipient OTP, no-store, no-referrer.
- `anonymiseSubject` / retention: evidence after `CFG-EVIDENCE-RETENTION-DAYS` ✓ from delivery terminal unless disputed or under legal hold (job in P9); recipient sessions and OTPs deleted after `recipient_link_expires_at` + 30 days [PROPOSED] (`platform.cleanup` source); recipient report text anonymised with the shipment's recipient data (schema §10).
- `deletionBlockers(userId)` (custody, for backoffice P9): live deliveries (PENDING_PICKUP … RETURN_IN_TRANSIT) where the user is a party.

---

## 19. Contracts

### 19.1 Offered (`modules/custody/contracts`; commands join the caller's transaction)

| Contract | Kind | First caller |
|---|---|---|
| `CustodyDeliveries.createDelivery` ✓ (returns `{ deliveryId }`, **OP-1**), `tripDeliveriesTerminal` ✓ (real), `byBooking(bookingId)`, `get(deliveryId)` (status, stages, parties, flags) | command / read | marketplace P6-02, comms |
| `CustodyHandover.lockForHandover(deliveryId, stage)`, `verifyCode`, `markPickedUp`, `markDelivered`, `markReturned`, `markEarlyDelivery`, `openException`, `stageStatus`, `noteStageReport` / `clearStageReport` (**OP-11**), `createEvidenceSlot` | command / read | marketplace P6-03, P6-04 |
| `CustodyHandover.getCodeForDisplay`, `regenerateByCounterparty` | command | custody controllers |
| `CustodyRecipient.getRecipientLink(deliveryId, purpose)` (logged), `RecipientAccess.resolve(token, cookie)` | read | comms P6-02; marketplace P6-07 |
| `CustodyReports.get(reportId)` | read | backoffice P6-07, trust P8-03 |
| `CustodyReports.getException(reportId)` (v1.1, **OP-18**) → `{ deliveryId, cause, description, reportedByUserId, createdAt }` (decrypted for the support case) | read | backoffice P6-07 |
| `CustodyMonitor.list(view, cursor)`, `detail(deliveryId)`; (v1.7) `summaries(deliveryIds)` (rows of backoffice's `early` view; stage times of the party view), `evidenceCounts(deliveryId)` (party view) | read | backoffice P6-09a; marketplace `GET /deliveries/{id}` (P6-09a) |
| `CustodyEvidence.exportEvidence`, `viewForStaff` | command | backoffice P6-06. (v1.4) Built as `CustodyEvidence.viewForStaff` and `recipientDeliveryPhoto` (P6-07) in every process, and `CustodyEvidenceExport.exportEvidence(deliveryId, staff, reasonCode, record)` in the HTTP process only (the signing key is an API-process secret); `record` runs in the export's transaction so the caller's audit entry commits with the access rows |
| `CustodyDeliveries.listDueCollection` (§7.6 ✓) | read | marketplace P7-03 |
| `CustodyOps.regenerateByStaff`, `issueOpsDeliveryCode`, `rotateRecipientLink` | command | P9-03 (**OP-30**) |
| `deletionBlockers(userId)` | read | backoffice P9 |

### 19.2 Called

| Module | Calls |
|---|---|
| access | `otp.issue`, `otp.consume` (`CODE_REGEN`), `otp.takeVerifyLimit`, `getPublicIdentities`, `getUserStatus` (monitor) ✓ |
| network | `trips.getFacts`, `trips.revealSeat` ✓ |
| shipments | `shipments.getRecipientContact` ✓ |
| platform | kernel services (§1.3) |

Marketplace calls in P6 (not custody's): `MoneyCash.recordConfirmation` / `lockConfirmation`, `MoneyLedger.postOnlineEarning`, `MoneyTax.addGross` (new, **OP-5**; v1.1: reached through the posting contracts' `grossEarning` / `grossEarningAt`, money spec §4.6, so the upsert sits at rank 17.5 before the party balances), `MoneyLedger.postDuesCharge` ✓, `MoneyHolds.place` ✓, `shipments.markPickedUp` / `close` ✓, `access.getUserStatus` / `getKycStatus` ✓.

### 19.3 Stubs used and completed

| Stub | Status after P6 |
|---|---|
| `custody.createDelivery` no-op (P4-04, P5-04) | **completed** (P6-02); backfill §4.7 |
| `custody.tripDeliveriesTerminal` (P4-05) | **completed** (P6-02) |
| `bkg_pending_report` (empty since P4-01) | written from P6-04; applying unverified reports stays a stub until **P7-02/P7-03** |
| `pay_cash_confirmation`, `pay_person_fy_gross` (empty since P5-01) | written from P6-03 |
| Money P5 contracts (`postDuesCharge`, payables, holds, dues policy) | used as built (real; fake payment adapter for online journeys) |
| Claim-type recipient reports → disputes | support case until **P8-03** (**OP-8**) |
| Review-item decisions, early-delivery hold release | items open; decisions **P9-02** |
| Ops interventions (ops code, staff regenerate, rotate/resend link) | **P9-03** |
| Calls, messages, location | **P7-06** |
| Messaging | console adapter locally and in CI; real WhatsApp needs Meta (staging deploy paused) |
| Storage | Supabase Storage test setup as T-FILE-01 ✓ (files are unavailable where `SUPABASE_*` is unset). (v1.4) The evidence tests run on the kernel's in-memory object store (T-EVD-01 … 07); the kernel's own Supabase test (T-FILE-01) covers the real adapter |

---

## 20. Names, config, switches, metrics

**Config keys used** (all exist in `config.ts` ✓): `CFG-SEAT-REVEAL-LEAD`, `CFG-HANDOVER-CODE-MAX-ATTEMPTS`, `CFG-CODE-REGEN-MAX`, `CFG-HANDOVER-SYNC-MINUTES`, `CFG-RECIPIENT-LINK-TTL`, `CFG-PHOTO-MAX-KB`, `CFG-UPLOAD-RETRY-MINUTES`, `CFG-PACKING-MAX-GAP-MINUTES`, `CFG-DELIVERY-EARLY-TOLERANCE`, `CFG-DELIVERY-OVERDUE-GRACE`, `CFG-LOST-CLAIM-GRACE`, `CFG-DISPUTE-WINDOW`, `CFG-DISPUTE-SLA-DAYS`, `CFG-EVIDENCE-RETENTION-DAYS`, `CFG-OTP-TTL`, `CFG-OTP-MAX-ATTEMPTS`, `CFG-OTP-RESEND-COOLDOWN`, `CFG-OTP-RATE-LIMIT` (recipient OTP reuses them, **OP-28**), `CFG-DUES-BLOCK` (through money). Not used in P6: `CFG-OPS-CODE-TTL-MINUTES` (P9-03), `CFG-CASH-DISPUTE-MINUTES` (shown on the pickup page; disputes P8-03).

**Switches:** none new. Handovers are never paused by a switch (BR-41; arch §7.7 switches stop new bookings and payouts only).

**New names for `packages/contracts`:**

| Kind | Names |
|---|---|
| Error codes | `CODE_INVALID`, `CODE_LOCKED`, `PICKUP_BLOCKED_ACCOUNT`, `REGENERATE_NOT_ALLOWED`, `REGEN_LIMIT_REACHED`, `CHECKSUM_MISMATCH`, `LOST_CLAIM_TOO_EARLY` (named, not in code), `CASH_NOT_CONFIRMED` (**OP-2**) |
| Events | §16.1 new rows (**OP-16**); schemas for the ✓ custody events |
| States and enums | `DELIVERY_STATUSES`, `EXCEPTION_CAUSES`, `HANDOVER_STAGES`, `HANDOVER_SIDES`, `VERIFIED_BY_SIDES`, `CUSTODY_EVENT_TYPES`, `CUSTODY_FLAGS`, `EVIDENCE_STAGES`, `EVIDENCE_STATUSES`, `EVIDENCE_ACCESS_REASONS`, `RECIPIENT_OTP_PURPOSES`, `SENSITIVE_ACCESS_KINDS`, `RECIPIENT_REPORT_TYPES`, `CLAIM_REPORT_TYPES`, `APPROACH_KINDS`, `SUPPORT_CASE_STATUSES`, `SUPPORT_CASE_CATEGORIES`, `SUPPORT_AUTHOR_TYPES`; review types ✓ in `REVIEW_ITEM_TYPES` |
| Blind-index keys | `HANDOVER_CODE`, `RECIPIENT_SESSION` (kernel key registry; local/staging keys by `keys:generate`) |
| Constants [PROPOSED] | `HANDOVER_SUBMIT_RATE_LIMIT` (20 per delivery per 10 min), `CODE_DISPLAY_RATE_LIMIT` (30 per viewer per hour), `RECIPIENT_TOKEN_RATE_LIMIT` (30 per IP per minute), `RECIPIENT_REPORT_RATE_LIMIT` (5 per delivery per day), `EVIDENCE_RATE_LIMIT` (20 per delivery per hour), `EVIDENCE_PER_STAGE_MAX` (4), `EVIDENCE_INTEGRITY_SAMPLE` (2 %, min 20), `PENDING_REPORT_RECHECK` (1 h), `EVIDENCE_URL_TTL_SECONDS` (300), `RECIPIENT_TOKEN_BYTES` (32), `HANDOVER_CODE_DIGITS` (6) |
| Staff commands | `EVIDENCE_VIEW` ⚠ (S, O, SA), `EVIDENCE_EXPORT` ⚠ (O, SA), (v1.5) `SUPPORT_CASE_VIEW` (S, O, SA; backoffice), (v1.7) `DELIVERY_VIEW` (S, O, F, SA; backoffice; PRD "View delivery details" 👁) |
| Templates | §17 codes (**OP-24**) |
| Env | `EVIDENCE_EXPORT_SIGNING_KEY` (local adapter; **OP-13**), bucket `evidence_export` (+ `storage:setup`); (v1.4) kernel purpose `evidence_export`, buckets `evidence-export` / `evidence-export-replica` (§9.6) |
| Upload failure reasons (v1.4) | `EVIDENCE_UPLOAD_FAILURES` = the kernel's `CHECKSUM_MISMATCH`, `TOO_LARGE`, `WRONG_TYPE`, `MISSING`, `METADATA` (§9.2) |

**Metrics:** `custody.handover.verified_total{stage,side,offline}`, `custody.handover.code_invalid_total{stage}`, `custody.handover.locked_out_total{stage}`, `custody.handover.regenerated_total{stage,by}`, `custody.handover.sync_lag_seconds{stage}` (verified − claimed), `custody.delivery.overdue_total`, `custody.delivery.early_total{payment_method}`, `custody.evidence.stored_total{stage}`, `custody.evidence.missing_total{stage}`, `custody.evidence.integrity_failed_total`, `custody.recipient.otp_sent_total{outcome,purpose}`, `custody.recipient.report_total{type}`, `marketplace.pending_report.total{type,outcome}`, `marketplace.pending_report.deferred_total{type}`, `backoffice.support_case.open{category}`; sweeper backlog per sweeper (kernel). **Alerts:** any lockout (warning, ops channel, **OP-23**); `custody.delivery.overdue_total` increase; integrity failure; sweeper not run for 15 min.

---

## 21. Requirement-to-test map

"Int" = HTTP or contract test against Testcontainers Postgres (and the fake providers); "Unit" = pure; "Conc" = parallel transactions; "E2E" = Playwright (`--workers=2`). Every test name carries its id.

| Requirement | Test | Level |
|---|---|---|
| P6-01 schema, CHECKs, uniques, FKs, grants, triggers | **T-DB-CUS-01** each CHECK and unique rejects bad rows (second delivery per booking, second code per side, two open OTPs per `(delivery, purpose)`, duplicate token hash, two open review items per `(type, delivery)`, support case with neither user nor delivery); append tables refuse UPDATE/DELETE (trigger and grant); FKs `bkg_booking.delivery_id`, `ops_review_item.delivery_id` | Int |
| Orphan checks | **T-DB-CUS-02** `custody.delivery-booking` and `money.cash-delivery` report a broken reference | Int |
| P6-02 delivery on CONFIRMED (cash accept, capture); BOOK-003 AC 2 | **T-DLV-01** cash accept → one delivery PENDING_PICKUP, two stages, four codes, token hash and ciphertext, `bkg_booking.delivery_id` set; capture → the same; replay of either → still one delivery (replaces T-ACC-10's stub assertion) | Int |
| Stage times, car reveal, delay updates | **T-DLV-02** train/bus/car `window_starts_at`, `seat_reveal_at` (car = confirmation), `sync_due_at` (later of sched/est + 30 min), `expected_arrival_at`; `network.trip.delay_reported` moves `sync_due_at` and `expected_arrival_at`, never the reveal | Int |
| Trip completion read (P4-05 stub completed) | **T-DLV-03** `tripDeliveriesTerminal`: all DELIVERED/CANCELLED → true; any PENDING_PICKUP, IN_TRANSIT, EXCEPTION, RETURN_IN_TRANSIT or a booking without delivery → false; `sweep-trip-progress` completes only then | Int |
| Backfill (marketplace OP-33) | **T-DLV-04** CONFIRMED bookings with NULL `delivery_id` get deliveries once; departed ones are listed, not created | Int |
| Recipient link through comms; codes never in outbound messages | **T-DLV-05** `booking.confirmed` → one `RECIPIENT_LINK` row with `recipient:<deliveryId>`; send reads the token (logged `RECIPIENT_LINK_READ`); **T-HND-12** every outbound message body and template variable of a full journey (console adapter capture) contains neither code of any stage | Int |
| Code display rules | **T-HND-01** sender sees only the PICKUP counterparty code, traveler only traveler codes, recipient only the DELIVERY counterparty code; before reveal → `STATE_CONFLICT NOT_YET`; each display logged; `no-store` | Int |
| HAND-004 verification either side (PD-11); AC 3 | **T-HND-02** traveler enters the sender's code → IN_TRANSIT / IN_FULFILMENT / IN_DELIVERY; on a fresh booking the sender enters the traveler's code → identical result (`verified_by_side` differs only) | Int |
| HAND-004 AC 1, brute force | **T-HND-03** wrong codes across both sides count on one stage; at `CFG-HANDOVER-CODE-MAX-ATTEMPTS` → `CODE_LOCKED`, `locked_out` emitted once; each wrong guess counts even with a fresh idempotency key (afterRollback) | Int |
| HAND-004 AC 2 | **T-HND-04** another user (and a staff token on the app host) submitting a code → `NOT_FOUND`; recipient session of another delivery → generic | Int |
| Idempotent success; both sides at once | **T-HND-05** correct re-submission with a new key → original success, one transition, one posting; **T-HND-06** traveler and sender submit correct codes concurrently → both 200, one PICKED_UP event, one E8 | Int, Conc |
| PD-26 account check | **T-HND-07** traveler RESTRICTED or KYC not VERIFIED → `PICKUP_BLOCKED_ACCOUNT`; sender RESTRICTED → pickup succeeds; sender SUSPENDED → blocked; delivery and return never check (BR-41) (DUES variant per **OP-4** decision) | Int |
| Counterparty regenerate (P6-02) | **T-HND-08** before lockout → `REGENERATE_NOT_ALLOWED` (no OTP sent); after lockout + OTP → both codes new, attempts 0, unlocked, `regenerated_count + 1`, audit; at `CFG-CODE-REGEN-MAX` → `REGEN_LIMIT_REACHED`; wrong OTP → `OTP_INVALID` | Int |
| Offline entry, LATE_SYNC flag | **T-HND-09** submission with `claimedAt` 40 min old → custody at server time, `claimed_at` kept, flag `LATE_SYNC`, `sync_overdue(LATE_VERIFICATION)` | Int |
| Cash confirmation and E8 (PAY-003) | **T-CSH-01** cash pickup without confirmation → `CASH_NOT_CONFIRMED`, no attempt used; with confirmation → E8 posted once (C + G, `CASH_COMMISSION`), `money.dues.changed` + `item_created`; decline after confirmation (P7) posts nothing — asserted here as "no posting at cash-received" | Int |
| COD and E9; online E2 (P6-03) | **T-CSH-02** COD delivery → E9 once; online delivery → E2 lines and one ESCROW payable item PENDING_WINDOW; cash-at-pickup delivery → no posting | Int |
| `pay_person_fy_gross` once per earning event | **T-FYG-01** cash pickup, online delivery, COD delivery each add `earning_paise` once to `(traveler, fy IST)`; retry (same key, new key) adds nothing; FY boundary 31 Mar 23:59 IST | Int |
| Early delivery (arch §8.9) | **T-HND-10** online delivery before `expected − tolerance` → flag, `early_delivered`, `EARLY_DELIVERY` hold on the booking's item (ON_HOLD); cash/COD → `RISK` person hold; one `EARLY_DELIVERY` review item | Int |
| Return verification | **T-HND-11** seeded RETURN stage: sender's code by traveler → RETURNED, shipment CLOSED; account status not checked | Int |
| P6-04 pending reports | **T-PND-01** sender cancel / traveler-no-show / sender-no-show inside the window → `202 PENDING_SYNC`, one report per type, `report_pending_at` set, `REPORT_HELD` to both; before the window → `STATE_CONFLICT`; after the deadline → `CANCEL_NOT_ALLOWED` (P6) | Int |
| HAND-004 AC 6; pickup vs sender cancel inside the sync window | **T-PND-02** report PENDING, offline pickup verification arrives before `apply_at` → custody recorded; sweep → SUPERSEDED, both told; **T-PND-03** pickup and sender cancel concurrently inside the window → either order ends IN_FULFILMENT: report first → SUPERSEDED at the deadline; pickup first → the cancel answers `CANCEL_NOT_ALLOWED` (`IN_FULFILMENT`) and nothing is held (v1.2) | Int, Conc |
| Offline entry after a pending report | **T-PND-04** traveler-no-show held, then the traveler's queued code (claimedAt before the report) arrives before `apply_at` → verified, report superseded | Int |
| Unverified report at the deadline (P6 stub) | **T-PND-05** report stays PENDING, lease 1 h, metric `deferred_total`, listed in the monitor | Int |
| Handover claims | **T-PND-06** claim by either party and by the recipient → `cur_handover_claim`, `claimed_at` earliest, no transition; on a VERIFIED stage → `STATE_CONFLICT` | Int |
| P6-05 reveal | **T-CSW-01** `sweep-reveal` sets `seat_revealed_at` once, emits once; seat only through `trips.revealSeat` after reveal (logged) | Int |
| Approach taps | **T-CSW-02** bus/car taps set once and notify the counterparty; train → `STATE_CONFLICT` | Int |
| Sync alert (HAND-004 last offline rule) | **T-CSW-03** unverified past `sync_due_at` without a report → `sync_overdue` once; with a pending report → none | Int |
| HAND-013 overdue | **T-CSW-04** IN_TRANSIT past expected + grace → `overdue` once, comms to sender and traveler, no status change | Int |
| Packing gap | **T-CSW-05** sealed photo stored 16 min after contents → `packing_gap` once; 10 min → none | Int |
| Delivery messages (§17, v1.3) | **T-CSW-07** `CASH_CONFIRMED` to the payer (sender → pickup screen; COD → recipient), `PICKED_UP` and `DELIVERED` to sender, traveler (`/deliveries/:id`) and recipient (`r/:token`) once per event; no outbound template variable or button of the delivery carries any of its codes | Int |
| Review items exactly once (Plan P6-10) | **T-CSW-06** each of `EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP`: one event → one item with `delivery_id`, `booking_id`, SLA; redelivery of the same event → none; a second event while open → none | Int |
| P6-06 evidence upload | **T-EVD-01** create → upload → complete: STORED, server `uploaded_at`, replication scheduled, replica byte-identical; bad checksum → `CHECKSUM_MISMATCH`, row PENDING, retry works | Int (Storage) |
| HAND-004 AC 4, BR-29 | **T-EVD-02** verified pickup with no photo → custody stays; after `CFG-UPLOAD-RETRY-MINUTES` → `photo_missing` once, `PHOTO_MISSING` item; a late upload still stores | Int |
| HAND-007 access | **T-EVD-03** sender all, traveler own handover photos only, recipient delivery photo only, finance refused; staff view without reason → `VALIDATION_FAILED`; with reason → URL ≤ 5 min and one `cur_evidence_access` | Int |
| Integrity | **T-EVD-04** corrupted primary in the sample → INTEGRITY_FAILED, replica served, alert | Int (Storage) |
| Packing session | **T-EVD-05** packing photos only by the sender before pickup; per-stage max | Int |
| Export signature (arch §8.10 step 7) | **T-EVD-07** export ZIP: manifest lists every STORED file with matching SHA-256; detached signature verifies with the public key; a changed byte in any file or the manifest fails verification; access rows written | Int |
| P6-07 recipient OTP and session (PD-12) | **T-RCP-01** new device → no code before OTP (HAND-006 AC 2); OTP supersede, cooldown, attempts lock, wrong guess counts after rollback; session cookie path-bound; expired link → generic | Int |
| Recipient scope (HAND-006 AC 1) | **T-RCP-02** session of delivery A used with token B → generic; token after `recipient_link_expires_at` → generic; unknown vs expired indistinguishable | Int |
| Recipient codes after tap; recipient deliver | **T-RCP-03** codes only with a session and only by explicit `GET`; recipient enters the traveler's code → DELIVERED | Int |
| Recipient regenerate | **T-RCP-04** before lockout → `REGENERATE_NOT_ALLOWED`; after lockout + recipient OTP (`CODE_REGEN`) → new codes; over the cap → `REGEN_LIMIT_REACHED` | Int |
| Lost-claim timing (arch §8.11) | **T-RCP-05** `NOT_DELIVERED` before deadline + `CFG-LOST-CLAIM-GRACE` → `LOST_CLAIM_TOO_EARLY` with `reportableFrom`, nothing stored; after → report stored, event emitted | Int |
| Recipient report → support case | **T-SUP-01** report → one support case (RECIPIENT, delivery, first message decrypts to the text); redelivery → none | Int |
| `rematch_failed` → support case (access T-REC-01 follow-up) | **T-SUP-02** `access.recovery.rematch_failed` → one case (USER, `ACCOUNT_RECOVERY`, system message without personal data); redelivery → none | Int |
| Support-case model | **T-SUP-03** CHECKs, state events, staff read audited; S/O/SA allowed, F refused | Int |
| P6-09a monitor | **T-DMN-01** each view returns the right deliveries (today, overdue, pending-sync incl. deferred reports, claims, exceptions/lockouts, early); no names or phones in rows; role matrix; (v1.7) keyset pages stable and complete; detail audited, list not | Int |
| P6-09a delivery view (v1.7) | **T-DLV-06** `GET /deliveries/{id}` for sender and traveler (stranger → `NOT_FOUND`): stages, code state, claim, pending report, cash confirmation, evidence summary, first names only, seat for the sender only after the reveal (logged), live `clientConfig` | Int |
| P6-08 offline queue | **T-UI-CUS-01** queue survives reload and closed tab (HAND-004 AC 5), flushes on reconnect in order (cash tap before code), deletes on ack or after 24 h, never claims success; camera output ≤ `CFG-PHOTO-MAX-KB` with correct SHA-256 | Unit (Vitest + fake IndexedDB) |
| `/r/*` check (TD-12) | **T-E2E-CUS-03** served HTML and network log of `/r/:token` load no third-party origin and no Sentry SDK; CSP and `Referrer-Policy: no-referrer` headers present; axe clean | E2E |
| P6-09 screens (v1.8) | **T-E2E-CUS-04** handover screens: the traveler's cash tap before the code; a code typed offline shows "Saved — will verify when you're back online" and no success until the server's answer, then the server's state; tries left and the traveler's lockout text; the sender's lockout → "Get new codes" (OTP) → tap to show the new code; packing photos with the in-page camera, upload state, packed; exception report; photo list; trip handover list (badges, cash, approach); strict headers; P7 buttons hidden (OP-19); axe clean. **T-E2E-CUS-05** recipient page: OTP gate with the privacy notice → delivery and seat → tap to show the code → the traveler's code → delivered; generic page for an unavailable link; axe clean. **T-E2E-CUS-06** staff monitor: views, "Load more", audited detail drawer; axe and CSP clean | E2E (mocked API) |
| P6-09 trip handovers (v1.8) | **T-TRH-01** `GET /trips/{id}/handovers`: rows by stop and time, badges only while unverified, cash amount on the cash stage, sender first name only (sentinel scan), CANCELLED deliveries left out; sender, stranger, unknown and malformed id → `NOT_FOUND` | Int |
| Privacy | **T-PRV-CUS-01** log capture over a full journey, recipient OTP, report, evidence: no code, token, phone, name or report text in logs, events or error bodies | Int |
| Notifications | **T-NTF-CUS-01** each §17 template rendered for its event, routed to the right person and deep link, no code variable | Int |
| **P6 exit** — full journey on two phones incl. offline code entry | **T-E2E-CUS-01** two browser contexts (sender, traveler) + a third (recipient): pack → reveal → cash received → pickup with the traveler offline (code queued, verified on reconnect) → delivery by the recipient entering the traveler's code → DELIVERED; photos uploaded | E2E |
| **P6 exit** — cash commission dues restrict and the link lifts | **T-E2E-CUS-02** (and **T-CSH-03** Int) a cash booking whose E8 takes the traveler's outstanding dues to ≥ `CFG-DUES-BLOCK` → `DUES` restriction opened by `money.dues-policy`; paying the dues link (fake adapter) → lifted, banner gone | E2E, Int |
| Later phases | applying reports (P7-02), decline at pickup (P7-02), missed delivery / return / RETURN stage creation (P7-03), reopen (P7-04), calls/location (P7-06), disputes incl. cash disputes and claim routing (P8-03), review decisions (P9-02), ops code during a dual outage (P9-03) | — |

---

## 22. Open values for the product owner

Values P6 reads or shows that are PROPOSED in PRD Appendix A, or new here.

| Key / item | Current value | Status | Needed by |
|---|---|---|---|
| `CFG-SEAT-REVEAL-LEAD` | 2 h | PROPOSED | P6-02, P6-05 |
| `CFG-HANDOVER-CODE-MAX-ATTEMPTS` | 5 per stage, both codes | PROPOSED | P6-03 |
| `CFG-CODE-REGEN-MAX` | 3 per stage | PROPOSED | P6-02, P6-07 |
| `CFG-HANDOVER-SYNC-MINUTES` | 30 | PROPOSED (PD-11, PD-27) | P6-02, P6-04 |
| `CFG-RECIPIENT-LINK-TTL` | 7 days after terminal | PROPOSED | P6-02, P6-07 |
| `CFG-PHOTO-MAX-KB` | 800 KB | PROPOSED | P6-06, P6-08 |
| `CFG-UPLOAD-RETRY-MINUTES` | 10 | CONFIRMED (D-16) | P6-06 |
| `CFG-PACKING-MAX-GAP-MINUTES` | 15 | PROPOSED | P6-05 |
| `CFG-DELIVERY-EARLY-TOLERANCE` | 60 min | PROPOSED | P6-03 |
| `CFG-DELIVERY-OVERDUE-GRACE` | 2 h | PROPOSED | P6-05 |
| `CFG-LOST-CLAIM-GRACE` | 24 h after the delivery deadline (definition **OP-9**) | PROPOSED | P6-07 |
| `CFG-DISPUTE-WINDOW` | 48 h | as Appendix A | P6-03 (`dispute_window_ends_at`) |
| `CFG-DISPUTE-SLA-DAYS` | 5 | PROPOSED | `EARLY_DELIVERY` SLA |
| `CFG-EVIDENCE-RETENTION-DAYS` | 180 | PROPOSED (counsel) | P9 retention |
| `CFG-OTP-*` reused for the recipient OTP | 5 min, 5 attempts, 30 s, 5 per hour | PROPOSED | P6-07 (**OP-28**) |
| Review-item SLAs (new) | EARLY_DELIVERY 5 d; DELIVERY_OVERDUE 2 h; PHOTO_MISSING 24 h; HANDOVER_SYNC_OVERDUE 1 h; PACKING_GAP 24 h | PROPOSED here (**OP-17**) | P6-05 |
| Sweeper intervals (new) | sync 1 min, overdue 5 min, photos 5 min (reveal 1 min and pending reports 1 min are ✓ arch) | PROPOSED here | P6-04, P6-05, P6-06 |
| Rate limits and constants of §20 | as §20 | PROPOSED here | P6 |
| `pay_person_fy_gross` amount | traveler earning E per event | PROPOSED here; CA to confirm (**OP-6**) | P6-03 |
| Evidence export key | Ed25519 local key behind the kernel signing port; a managed key service later | accepted (P6 spec gate, **OP-13**); built in P6-06 (§9.6). Where the real key is kept and who holds it is for the product owner | P6-06 |
| DUES restriction during a trip | `DUES`-only: pickups of bookings confirmed earlier allowed; live bookings not flagged | accepted (P6 spec gate) (**OP-4**) | P6-03 |
| Cash confirmation before code | required | accepted (P6 spec gate) (**OP-3**) | P6-03 |
| Counsel: abandoned-parcel disposal (HAND-011) | — | External | not P6 |

---

## 23. Open points

### 23.1 Decide before the P6 task named (block coding of that task)

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | Custody may not read `bkg_booking`, but `cur_delivery` has only `booking_id`: custody cannot tell who the sender and traveler are (code display, evidence, claims, regenerate), which shipment holds the recipient phone, or which trip holds the stops and seat. `createDelivery` returns nothing, so marketplace cannot set `bkg_booking.delivery_id`, and its request lacks the stops | Accept: `cur_delivery` adds `shipment_id` (FK → `shp_shipment`), `trip_id` (FK → `rte_trip`), `sender_id`, `traveler_id` (FK → `idn_user`), copied once from the booking at creation (immutable facts; custody → lower FKs are allowed). `DeliveryRequest` adds `pickupStopId`, `deliveryStopId`; `createDelivery` returns `{ deliveryId }`. **Doc change:** Database Schema §8.1, §9.1; Architecture §11.6 row; marketplace spec §18.3 (contract shape) — P6-01/P6-02 |
| **OP-2** | Seven codes are named in arch §9.5 / App Flow §9 without a status and are not in `errors.ts`; P6 needs one more (`CASH_NOT_CONFIRMED`) | Accept §15 statuses (422, 423, 403, 409, 409, 422, 409, 409). **Doc change:** Architecture §9.1 (custody code table); App Flow §9 copy row for `CASH_NOT_CONFIRMED` ("Waiting for {name} to confirm the cash") — P6-02/P6-03 |
| **OP-3** | Arch §7.2 puts the `pay_cash_confirmation` **insert** inside the pickup and delivery transactions, while App Flow §6.7/§6.8 and PAY-003 have a separate "Cash ₹X received" tap (`POST /deliveries/{id}/cash-received`) **before** code entry, and the sender may enter the traveler's code first | Accept: `cash-received` inserts the confirmation in its own transaction and notifies the payer; pickup/delivery of a cash/COD booking **require** it (`CASH_NOT_CONFIRMED`, checked before the code so no attempt is used) and lock it at rank 10.1; E8/E9 are posted only at verification. The offline queue keeps the tap with the code entry and sends it first. Protects the traveler from a handover recorded without payment. **Doc change:** Architecture §7.2 "Pickup" and "Delivery" rows ("cash_confirmation (lock)") and §9.5 `cash-received` row; App Flow §5.4 sender note — **product-owner decision**, P6-03 |
| **OP-4** | **DUES restriction in the middle of a trip.** The P6 exit wants E8 to restrict a traveler at `CFG-DUES-BLOCK`. Under the approved rules that restriction (a) makes every **later pickup** of the same traveler's other CONFIRMED cash bookings fail with `PICKUP_BLOCKED_ACCOUNT` (PD-26: traveler must be ACTIVE) and (b) runs the P4 cascade step 4, setting `ops_attention = CUSTODY_RESOLUTION` on all the traveler's CONFIRMED and IN_FULFILMENT bookings — including the parcel just picked up. `CFG-DUES-THROTTLE` (₹500) stops new cash bookings first, but bookings confirmed earlier can still push the total over ₹1,000 during one trip | Recommend: for a traveler whose **only** open reason is `DUES`, (a) the PD-26 pickup check accepts pickups of bookings CONFIRMED **before** the restriction opened, and (b) cascade step 4 does not flag live bookings (the restriction still withdraws PUBLISHED trips, cancels AAP bookings and blocks new requests/offers/publish). Alternative: keep the approved strict rule (ops resolves each case). **Doc change (if accepted):** PRD HAND-004 step 2 / PD-26 note; Architecture §8.1 (pickup block) and §6.3 row 2; marketplace spec §12.2 step 4; access spec §10 note — **product-owner decision**, P6-03 |
| **OP-5** | Money offers no contract for (a) recording/locking a cash confirmation, (b) posting E2 with its ESCROW payable item at an online delivery, (c) updating `pay_person_fy_gross`. Money spec §1.2 lists E2 under P7 outcomes, but Plan P6-03 posts E2 at the normal delivery | Accept new money contracts `MoneyCash.recordConfirmation` / `lockConfirmation`, `MoneyLedger.postOnlineEarning` (E2 builder + `MoneyPayables.create`), `MoneyTax.addGross`, all on the caller's transaction; E2 at delivery is P6-03, E2 at outcomes stays P7. **Doc change:** money spec §1.2, §4 (new §4.6), §20.1 — P6-03 |
| **OP-6** | `pay_person_fy_gross` (arch §8.15) does not say **what** amount counts as gross (traveler earning E, or the price P the traveler handles in cash), how the FY is computed, or where the row sits in the lock order | Recommend: add the traveler's earning E per earning event (CA to confirm before Stage P; the column can be recomputed from the ledger if the CA chooses P); FY from the server verification time in IST (`2026-27` = 1 Apr 2026–31 Mar 2027); upsert at new rank **17.5** (after contingent credits, before party balances); exactly-once from the winning stage transition. **Doc change:** Architecture §7.2 (rank 17.5), §8.15 (amount and FY); `lock-order.ts`; money spec §2.4 — P6-03 |
| **OP-7** | The recipient report has type, free text and an amount, but no table stores it, and events may not carry text (arch §7.5); backoffice (support case) and trust (P8 dispute) both need it | Accept new append table `cur_recipient_report` (§2.1) and `custody.reports.get(reportId)`; the event carries `reportId`. **Doc change:** Database Schema §8.1, §2 (personal-data map), §10 (anonymised with recipient data); Architecture §7.5 payload — P6-01/P6-07 |
| **OP-8** | A claim-type recipient report becomes a dispute through a **trust** subscriber added in P8-03 (Plan P6-07); between P6 and P8 nothing would handle it | Accept: until P8-03, backoffice opens a support case for **every** recipient report; P8-03 makes the backoffice subscriber skip claim-type reports inside the DISP-001 windows (one report never creates both, arch §9.5). **Doc change:** Plan P8-03 (one clause); Architecture §7.5 row note — P6-07 |
| **OP-9** | "Delivery deadline" (DISP-001, arch §8.11, `CFG-LOST-CLAIM-GRACE`) is not defined | Recommend: `cur_delivery.expected_arrival_at` at the time of the report — the latest estimated arrival at the delivery stop, never earlier than the scheduled arrival. **Doc change:** PRD DISP-001 and Appendix A note; Architecture §8.11 — P6-07 |
| **OP-10** | Plan P6-04 stores pending reports but their application is P7-02; the routes that create them (CONFIRMED cancel, no-shows, recipient missed) also have "apply at once" branches (before the window, after the deadline) that are P7 flows | Accept: P6 answers `202 PENDING_SYNC` only inside `[window_starts_at, sync_due_at)`; before the window the no-show/missed routes answer `STATE_CONFLICT NOT_YET`, and the immediate branches answer `CANCEL_NOT_ALLOWED` until P7-02/P7-03; unverified reports at the deadline stay PENDING (hourly re-check, monitor). **Doc change:** Plan P6-04 (one clause) |
| **OP-11** | PRD HAND-004: ops is alerted when the sync deadline passes "with neither a verification nor a report"; arch §8.9 alerts on any unverified stage, and custody cannot see `bkg_pending_report` | Accept `cur_handover_stage.report_pending_at`, set and cleared by marketplace through `custody.noteStageReport` / `clearStageReport` in the report transactions; `custody.sweep-sync` skips stages with a pending report. **Doc change:** Database Schema §8.1; Architecture §8.9 offline step 5 — P6-04/P6-05 |
| **OP-13** | The signed evidence export needs an asymmetric key; the crypto kernel has only envelope encryption and blind indexes, the AWS KMS adapter is P10-00a, and PRD UD-36 leaves the export key open; no route or role exists for the export | Accept: kernel signing port `crypto.sign(keyName, bytes)` / `publicKey(keyName)` with a local Ed25519 adapter (`EVIDENCE_EXPORT_SIGNING_KEY`, generated by `keys:generate`) and the KMS asymmetric adapter later; `POST /admin/deliveries/{id}/evidence-export` (O, SA ⚠, reason); private bucket `evidence_export`; verification script. **Doc change:** platform spec (`crypto`, `files` buckets), env schema; Architecture §8.10 step 7, §9.5 admin row; App Flow §11.2 "Export evidence" command; PRD §3.5 row — P6-06 |

### 23.2 Change other approved documents (decide at approval; not blocking the first P6 tasks)

| # | Point | Recommendation |
|---|---|---|
| **OP-12** | A missing handover photo is flagged only if a `cur_evidence` row exists, but arch §8.10 creates the row only when the client asks for an upload URL — a phone that dies after the code is never flagged | Accept: the use case creates one PENDING slot per handover stage at verification (`due_at = verified_at + CFG-UPLOAD-RETRY-MINUTES`); the sweep flags handover slots only; due index adds `flagged_at IS NULL`. **Doc change:** Architecture §8.10 step 2; Database Schema §1.3a index — P6-06 |
| **OP-14** | A parcel sent to oneself (`isSender`) stores no recipient phone (shipments OP-4), so the recipient OTP and link have no number | Accept: `shipments.getRecipientContact` returns `{ isSender: true }`; custody and comms then use the sender's own number through a new logged access read `getPhoneForRecipient(userId, purpose)`; the recipient flow is otherwise unchanged. **Doc change:** access spec §14; shipments spec §11.2 note — P6-07 |
| **OP-15** | Arch §9.5 lists `/deliveries/*` and `/recipient/*` routes without an owning module; several need booking or money facts custody may not read | Accept the "Host" column of §14 (marketplace hosts reads that compose booking/money facts and every handover mutation; custody hosts codes, regenerate, claims, approach, evidence, recipient OTP/codes/report and offers the recipient guard). **Doc change:** Architecture §9.5 note (one sentence) |
| **OP-16** | Events P6 needs that the arch §7.5 catalogue lacks: `custody.delivery.approach_reported`, `custody.delivery.exception_opened`, `custody.handover.locked_out`, `custody.handover.codes_regenerated`, `custody.evidence.stored` (named in §8.10 only), `marketplace.cash.confirmed`, `marketplace.pending_report.held` / `.superseded`; the custody payloads add `bookingId` | Accept §16.1. **Doc change:** Architecture §7.5 rows |
| **OP-17** | Backoffice spec v1.4 has no support-case section, no P6 review-item mappings, SLAs or per-delivery duplicate rule, and `ops_support_case` has no replay key or category list | Accept §8.6 and §11: five `REVIEW_ITEM_SOURCES` rows with the SLAs of §22, partial unique `(type, delivery_id)` for open items, support-case model and subscribers, `SUPPORT_CASE_CATEGORIES`, `ops_support_case.source_event_id` UNIQUE, `ops_state_event` aggregate `support_case`. **Doc change:** backoffice spec bump (§1, §2, §4.1, §4.2, §5.1, §13, §14, new support-case section) in the P6-01/P6-05/P6-07 pull requests; Database Schema §8.4 |
| **OP-18** | `/deliveries/:id/report` (HAND-012) is a P6-09 screen, but no plan row builds `POST /deliveries/{id}/exception-report` | Accept: P6-03 adds the use case (IN_TRANSIT → EXCEPTION with `LOSS_REPORTED` / `DAMAGE_REPORTED`, no money; description on a `CUSTODY` support case; listed under monitor "exceptions"); investigation and outcome stay with disputes (P8). Alternative: move the screen to P7-08. **Doc change:** Plan P6-03 (one clause) |
| **OP-19** | P6-09 screens show buttons whose backend is P7 (decline at pickup — all three reasons, recipient refused, traveler missed, return-plan, missed choice, call/message/location) | Accept: P6 screens hide those buttons; P7-08 adds them. **Doc change:** Plan P6-09 / P7-08 (one clause each) |
| **OP-21** | PRD HAND-006 step 3 says the recipient page shows "the delivery code and the traveler code", but arch §8.9 shows the traveler code only to the traveler | Accept arch: the recipient sees only their own (counterparty) code and enters the traveler's. **Doc change:** PRD HAND-006 step 3 wording |
| **OP-23** | "Code entry locks and ops is alerted" (HAND-004 AC 1) and "flagged for review" for late offline sync (arch §8.9 step 3) name no mechanism | Accept: lockout → `custody.handover.locked_out` (alert + monitor "exceptions"; trust's repeated-lockout flag in P8); late sync → `custody.delivery.sync_overdue` with `cause: LATE_VERIFICATION`, reusing `HANDOVER_SYNC_OVERDUE`. **Doc change:** Architecture §8.9 (two clauses), §7.5 payload |
| **OP-24** | Comms needs templates and a sender for the recipient link (`RECIPIENT_LINK`), the recipient OTP (`RECIPIENT_OTP`, sent by custody through the messaging port), and the §17 messages; the backfill and support "resend" need a comms command | Accept §17 and `comms.sendRecipientLink(deliveryId)`; English copy from the team, Hindi only from a native speaker; Meta approval of the WhatsApp templates is needed before staging (staging deploys stay paused until the Meta credentials, as today). **Doc change:** comms template registry (seed migration); comms spec §6.2 (command) |
| **OP-27** | Arch §7.5 lists only marketplace and comms as subscribers of `network.trip.delay_reported`; custody needs it to move sync deadlines and expected arrival. The car-trip reveal (HAND-001 "after confirmation") is not in arch §8.9 | Accept `custody.on-trip-delay` and the car reveal at confirmation (§4.2). **Doc change:** Architecture §7.5 row, §8.9 seat-reveal paragraph |
| **OP-29** | Support cases exist from P6, but user endpoints are P8-05 and the staff queue P9-07, so ops could not read recipient reports in P6 | Accept a read-only `GET /admin/support-cases` list and detail (S, O, SA) in P6-09a for the monitor. **Doc change:** Plan P6-09a (one clause) |
| **OP-31** | E8/E9 are protected only by the winning transition | Accept partial UNIQUE `ldg_dues_item(booking_id) WHERE source = 'CASH_COMMISSION'` (as `COD_OUTBOUND`). **Doc change:** Database Schema §6.2 — P6-03 |

### 23.3 Minor (detail; no document change)

| # | Point | Recommendation |
|---|---|---|
| **OP-20** | When may a code be shown, and may the device keep it offline? | From the stage's `seat_reveal_at` until verified; page memory only; the page asks the user to open it before losing signal |
| **OP-22** | One regenerate route needs an OTP step | `{}` → `202` OTP sent; `{ otpId, otpCode }` → `200` new codes (same for the recipient route) |
| **OP-25** | CONFIRMED bookings from P4/P5 have no delivery (marketplace OP-33, money OP-30) | One-off `marketplace.backfill-deliveries` at the P6-02 deploy; departed ones listed for ops (alpha data) |
| **OP-26** | Does a delivery in EXCEPTION or RETURN_IN_TRANSIT keep the trip IN_PROGRESS? | Yes (only DELIVERED, RETURNED, LOST, ABANDONED, CANCELLED are terminal for trip completion; never by timer) |
| **OP-28** | Recipient OTP limits | Reuse `CFG-OTP-*` (no new keys); rate counted per delivery |
| **OP-30** | Ops regenerate, ops-issued code, rotate link | Contracts and commands in P9-03; P6 builds `getRecipientLink` only |
| **OP-32** | Packing gap on server times can be inflated by upload retries | Keep the arch rule (server times); the review item shows both server and device gaps |
| **OP-33** | Delivery monitor roles | S, O, F, SA read (PRD §3.5 "View delivery details"); evidence only with a reason (S, O, SA) |
| **OP-34** | A wrong code on an already verified stage | `STATE_CONFLICT`, no attempt counted |
| **OP-35** | Device `claimedAt` in the future or very old | Clamp future times to server time; keep old ones and flag `LATE_SYNC` |
| **OP-36** | Staff evidence reasons | `EVIDENCE_ACCESS_REASONS` (§2.1) |

---

## 24. Change log

| Version | Date | Change |
|---|---|---|
| 1.2 | 1 Jan 2027 | **APPROVED by the product owner with the P6-04 pull request**: §7.1 — partial UNIQUE `bkg_pending_report_pending_key`; a repeat is returned before the status and window checks; the booking-status, verified-stage and live-delivery checks and their answers; a cancel after a verified pickup → `CANCEL_NOT_ALLOWED` (`IN_FULFILMENT`), nothing held; no-show and recipient-missed routes serve SUSPENDED; state event `REPORT_HELD:<type>`; `marketplace.pending_report.held` / `.superseded` add `senderId`, `travelerId` (§16.1). §7.2 — who may claim which stage, live-status check, `claimedAt` defaults and clamp, response body; verification keeps the earliest `claimed_at`. §7.3 — `apply_at` follows a later stage deadline (trip delay); a failed run releases its claim; `report_pending_at` cleared with the stage's last report. §14 handover-claim row; §15 the 202 body adds `bookingId`, `type`; §21 T-PND-03 wording for the pickup-first order |
| 1.1 | 1 Jan 2027 | **APPROVED by the product owner with the P6-03 pull request**: §2.1, §2.2, §6.5 — the exception description is stored encrypted in the new append table `cur_exception_report` by `custody.openException`; `custody.delivery.exception_opened` carries `reportId`; backoffice (P6-07) reads it through the new `CustodyReports.getException(reportId)` (§11.2, §16.1, §19.1); `evidenceIds` optional in P6-03 (**OP-18**). §6.3 — the early-delivery hold is placed before the ESCROW payable item (created ON_HOLD); the `EARLY_DELIVERY` review item comes with P6-05 (T-HND-10's review-item assertion runs then). §6.2, §6.3, §19.2 — fy gross passed to the posting contracts (`grossEarning` / `grossEarningAt`, money spec §4.6) so the upsert sits at rank 17.5 (**OP-6**). §5.4 — `locked_out` and `sync_overdue` payloads carry `bookingId` (as §16.1). §6.1 — payment method value `CASH_PICKUP`. §14 — `POST /recipient/{token}/deliver` arrives with the recipient session in P6-07. §22 — OP-3 and OP-4 recorded as accepted |
| 1.0 | 31 Dec 2026 | **APPROVED by the product owner** (P6 spec gate, pull request #84): all open points OP-1 … OP-36 accepted as recommended; [PROPOSED] values apply until changed. No content change from 0.1 |
| 0.1 | 31 Dec 2026 | First draft for product-owner review (P6 spec gate), against PRD v2.17, Architecture v1.39, Database Schema v1.18, App Flow v1.14, Implementation Plan v1.19, TRD v1.6, platform v1.13, access v1.14, network v1.5, shipments v1.6, marketplace v1.2, money v1.8, backoffice v1.4, comms v1.1 |
| 1.3 | 1 Jan 2027 | **APPROVED by the product owner with the P6-05 pull request**: §1.1 P6-05 also builds the §17 delivery messages; §8.1 the seat gate `CustodyHandover.seatFor` (null before the reveal, nothing decrypted) and the DELIVERY round revealed after the pickup; §8.2 approach taps serve SUSPENDED, LOCKED → `STATE_CONFLICT`, response body; §8.3 a cleared report re-arms the sync alert; §8.5 the packing-gap check as `PackingGap.check`, called by the P6-06 `complete`; §8.6 `DELIVERY_OVERDUE` reads its trip through `CustodyDeliveries.get`, CHECK `ops_review_item_delivery_chk` (**OP-17**, backoffice spec v1.6); §14 approach row; §16.1 approach subscriber; §17 `TRAVELER_ARRIVED` split from `TRAVELER_APPROACHING`, RETURN deep link `/deliveries/:id/return`, the Meta template names; §21 new row T-CSW-07 |
| 1.4 | 1 Jan 2027 | **APPROVED by the product owner with the P6-06 pull request**: §9.1 handover slot opened by `verifyCode` (**OP-12**), photo only after verification, extra photos without `due_at`, EXCEPTION states, no new lock rank; §9.2 retry reuses the oldest PENDING row and discards its unverified object, embedded-metadata refusal (`METADATA`), uploader-only and idempotent `complete`, `EVIDENCE_RATE_LIMIT` in a guard, `UPLOAD_VERIFIED` state event; §9.4 upload order, view and audit in one transaction, `CustodyEvidence.recipientDeliveryPhoto` for P6-07; §9.5 rolling hash-bucket sample, EXCEPTION deliveries as the custody-owned case proxy until P8 (deviation: custody cannot read review items or support cases), `onProblem` marks a failed primary; §9.6 manifest and signature format, STORED ZIP, purpose and buckets, export not replicated (audit keeps the hashes), original reads verified with replica fallback, `EVIDENCE_EXPORT_SIGNING_KEY` rules, verifier trust anchor (**OP-13**); §19.3 storage row; §20 env and failure-reason rows; §22 export-key row |
| 1.5 | 1 Jan 2027 | **APPROVED by the product owner with the P6-07 pull request**: §10.6a — kernel link resolution (`RecipientResolver`, limit before lookup, generic 404, optional actor for the view), the session guard before idempotency, the cookie secret only in the header, session storage and lifetime, several sessions per delivery; OTP rate across purposes, budget after the insert, the single English authentication template, masked phone, verify-step IP limit; OP-14 satisfied by shipments; view field rules (reveal, car meeting point, stop time, delivered time, sender first name, privacy notice version); recipient deliver as `COUNTERPARTY` with actor `RECIPIENT`; `withinClaimWindow` defined; §11.3 staff reads built in P6-07 (`SUPPORT_CASE_VIEW`; OP-29 moved from P6-09a); §20 metric label `purpose`, command `SUPPORT_CASE_VIEW` |
| 1.6 | 1 Jan 2027 | **APPROVED by the product owner with the P6-08 pull request**: §12.1 (v1.6 block) — outbox before send; entry kinds `code` / `cash-received` / `handover-claim` as separate records (replaces the `cashTap?` field); send order by stage, cash tap → claim → code (**OP-3**), one Web Lock across tabs and the service worker; answer classes (deterministic 4xx deleted with an outcome that never holds the code, transient kept with the same key) and 24 h expiry outcomes; recipient entries keyed by a hash of the link token; Background Sync flush in the service worker with an in-memory session, foreground fallback for Safari/Firefox; camera encoding steps and metadata strip; upload cycles with new keys per URL, FAILED reasons, 24 h retention |
| 1.7 | 1 Jan 2027 | **APPROVED by the product owner with the P6-09a pull request**: §13 delivery monitor as built — staff command `DELIVERY_VIEW` (S, O, F, SA, **OP-33**), list not audited and detail audited, keyset pages oldest first with `asOf`, view rules (latest round, live status, IST day, overdue incl. alerted, pending sync through `report_pending_at` with `deferred`, lockouts, `early` driven by backoffice's open items), row and detail fields, no per-row reads; §2.1 two stage indexes; §14 `GET /deliveries/{id}` built in P6-09a with `clientConfig`; §12.1 the API now publishes `CFG-PHOTO-MAX-KB` / `CFG-UPLOAD-RETRY-MINUTES`; §19.1 `CustodyMonitor.summaries`, `evidenceCounts`; §20 `DELIVERY_VIEW`; §21 T-DLV-06 |
| 1.8 | 2 Jan 2027 | **APPROVED by the product owner with the P6-09 pull request**: §10.7 (v1.8 block) — the nonce CSP and headers of `/r/:token` and the handover pages as built, the object store's origin from the web variable `STORAGE_ORIGIN`, no error-reporting SDK in the web app; §12.2 (v1.8 block) — the screens as built (booking `deliveryId` to reach them, `cashConfirmation.amountPaise`, reading the delivery again after a background answer, cash before code (OP-3), auto-submitted codes, lockout flows, photo states, report photos queued after the report, trip list, recipient outbox id and `CASH` report, P7 buttons hidden (OP-19), staff monitor, budgets); §14 `GET /trips/{id}/handovers` as built; §21 T-E2E-CUS-04 … 06 and T-TRH-01; §12.1 as built: a foreground flush is never disabled by an offline kick (fix found by the P6-09 screen test, unit test in T-UI-CUS-01) |

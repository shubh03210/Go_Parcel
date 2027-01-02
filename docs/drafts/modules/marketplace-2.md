# GoParcel — Module Specification: `marketplace` part 2 (cancellations, missed delivery and return plans, completion, custody reopen, car address meeting, ratings and reputation)

| | |
|---|---|
| Version | **0.1 — DRAFT** |
| Status | Draft for product-owner approval (P7 spec gate, Implementation Plan §2.1). Nothing here is used for implementation until approved and moved to `docs/approved/modules/`. Open points in §23; values for the product owner in §22 |
| Date | 2 Jan 2027 |
| Covers | Implementation Plan v1.24 tasks **P7-01** (marketplace-owned tables only: `bkg_cancellation_review`, `bkg_address_meeting` and the `bkg_`/`rep_` additions of §2; the `ntf_*` / `trk_*` tables are in the comms part 2 spec), **P7-02** (every cancellation row of architecture §8.8, applying held reports — completes the P6-04 stub — decline at pickup, cancellation review and `marketplace.sweep-review-sla`, ops trip cancel PD-48, support cancel; E10–E13), **P7-03** (missed delivery and first-wins choice, traveler-caused miss PD-52, recipient and COD refusal, return plans and `marketplace.sweep-missed-collection` / `marketplace.sweep-return-plan`, outcomes by fault C.8.1, `RETURN_NEEDED`, COD outbound E25 once; E2 at outcomes, E20, E23, E23R, E25, E25R, E28; the ops commands as API), **P7-04** (`marketplace.sweep-completion` with E3 and the platform-share release, custody reopen — marketplace half, PD-28 — car address meeting, the money OP-9 escrow-residual check), **P7-05** (ratings write, visibility, reputation; P7 marks run the P4-08a threshold), the marketplace screens of **P7-08** (cancellation and outcome states on `/bookings/:id`, `/deliveries/:id/missed`, `/bookings/:id/rate`, `/bookings/:id/receipt`, and the P6-hidden action buttons of custody OP-19 whose backend is here), and the marketplace rows of **P7-09** (tests and the P7 exit) |
| Not covered | Masked calling, quick messages, live location, timeline and analytics consumers, `ntf_*` / `trk_*` tables, `GET /notifications`, `POST /notifications/read`, the call/message/location UI, `/notifications`, the `/deliveries/:id` timeline: **comms part 2 spec** (`docs/drafts/modules/comms-2.md`). Disputes, LOST and damage outcomes, E17, `trust.reopenCustody`: P8 |
| Sources | PRD v2.20 BOOK-004 … BOOK-007, TRIP-004, TRIP-005, TRIP-006, HAND-001, HAND-004 (decline), HAND-008 … HAND-013, PAY-004, PAY-005, PAY-006, PAY-007, RATE-001, RATE-002, SUP-002, BR-12, BR-27, BR-38, BR-40, BR-41, BR-43, PD-05, PD-17, PD-27, PD-28, PD-30, PD-33, PD-44, PD-46, PD-47, PD-48, PD-51, PD-52, PD-53, PD-59, table C.8.1, Appendix A; Architecture v1.47 §6.1, §6.3 (rows 3, 6, 9, 14), §7.1 (Booking, Delivery, Trip), §7.2 (locks by flow), §7.5, §7.6, §8.5.4 (E2, E3, E4, E10–E13, E20, E23, E23R, E25, E25R, E28), §8.8 (all rows, return plan, CancellationReview), §8.9 (reopen, reveal), §8.15, §9.1, §9.5, §13.4; Database Schema v1.22 §1.3, §1.3a, §2, §6.1, §6.2, §8.1, §8.2, §8.4, §10, §11; App Flow v1.16 §2.4, §4, §5.5–§5.7, §6.8, §8, §9, §10, §11.2, §12.2; Implementation Plan v1.24 §2.1, P6-04, P6-09, P7, P8-03, P8-07, P9-02, P9-07, §5; marketplace specification 1.7 (part 1); custody specification 1.8; money specification 1.9; backoffice specification 1.8; network specification 1.6; shipments specification 1.6; comms specification 1.2; platform specification 1.15; code read for exact names: `packages/contracts/src/{marketplace,money,config,errors,events,notifications,permissions,backoffice,network}.ts`, `apps/api/src/modules/{money,custody,network,shipments,marketplace}/contracts/index.ts`, `apps/api/src/modules/marketplace/CLAUDE.md`, `apps/api/prisma/config/config.yaml` |

---

## 0. How to read this specification

- This is **part 2 of the `marketplace` specification** and continues part 1 (`docs/approved/modules/marketplace.md` 1.7): same module (`apps/api/src/modules/marketplace/`, layer L6, folders `booking/`, `matching/`, `reputation/`), same conventions (part 1 §0). Part 1 sections are cited as "M1 §n".
- It **only adds detail** to the approved documents (architecture §19). Anything that would change an approved document — including part 1 and the custody, money, network and backoffice specifications — is an open point in §23 with a recommendation and "**Doc change**".
- A ✓ marks a name already in an approved document or in code. Every other name is **new** and listed in §19.
- Every mutation: kernel idempotency, kernel `Clock`, conditional transitions through `BookingRecords.transition` ✓ (one `bkg_state_event` + one outbox event per transition, M1 §3), locks through `db.lockSet` in the architecture §7.2 order. Staff commands use the same use cases with a staff actor and a mandatory reason code (arch §7.1).
- **Money** only through money contracts on the caller's transaction, on the fake payment adapter (the vendor is open, money OP-1). **Messaging** is WhatsApp-only (PD-59): marketplace emits events; comms sends. **Stubs**: none new; P7 completes the P6-04 stub (§4.3) and the M1 §18.3 "CONFIRMED cancel" stub.
- Amounts: `P` price, `C` commission, `G` GST on commission, `E = P − C − G` (the booking's snapshot, M1 §2.1); percentages in basis points; every division **rounds down to the paisa** (the money allocation rule, arch §8.5.4).
- **Design decisions** (delegated to engineering) carry a one-line real-world reason. **Business values** are never decided here: approved values are cited; missing ones are "proposed, product owner to confirm" (§22).

---

## 1. Scope

### 1.1 In scope (P7)

| Area | Plan task | Section |
|---|---|---|
| Tables `bkg_cancellation_review`, `bkg_address_meeting`; columns and indexes on `bkg_booking`, `rep_rating`; booking snapshot keys | P7-01 | §2 |
| Party cancel of CONFIRMED (early, late, delay, traveler), no-shows, applying held reports (completes the P6-04 stub), decline at pickup (3 reasons), cancellation review + `sweep-review-sla`, traveler and ops trip cancel with AAP/CONFIRMED bookings (PD-48), support cancel; E10, E12, E13 | P7-02 | §4 |
| Recipient missed (applied), first-wins choice, resume, change delivery stop, extend final-destination window, `sweep-missed-collection`, traveler-caused miss (self and ops), recipient / COD refused; E23, E23R, E25R | P7-03 | §5 |
| Return plans (collect at destination, traveler's return trip), `sweep-return-plan`, return fault and its correction, `RETURN_NEEDED`; COD outbound E25 once; return-leg E25 | P7-03 | §6 |
| Outcomes RETURNED, ABANDONED by fault (C.8.1) incl. E2 at outcome, E10, E20; outcome contract for P8 (LOST, damage); E28 contract | P7-03 | §7 |
| `sweep-completion` (E3 + `PLATFORM_SHARE` release), custody reopen (marketplace half), escrow-residual check (money OP-9) | P7-04 | §8 |
| Car address meeting | P7-04 | §9 |
| Ratings, visibility, reputation; P7 marks through `ReliabilityMarks.record` ✓ (threshold ✓) | P7-05 | §10 |
| Marketplace screens and the custody OP-19 buttons | P7-08 | §15 |
| Tests and P7 exit (marketplace rows) | P7-09 | §20, §21 |

### 1.2 Out of scope here

| Item | Where |
|---|---|
| `ntf_*`, `trk_*` tables; calls, messages, location; timeline; analytics; notification list endpoints and screens | comms part 2 spec (P7-01, P7-06, P7-07, P7-08) |
| Disputes, `markDisputeOpened/Closed` callers, LOST and damage outcomes, E17, E28 postings, `trust.reopenCustody` (two-person), custody resolution case (DISP-005) | P8-03; tested in P8-07 |
| Deferral of E23R/E25R on payout legs and compensation netting (conditions (a)–(c)) actually arising | P8 (built here, exercised in P8-02b, P8-07) |
| Console screens for every staff command of this spec; review-item decisions screens | P9-02, P9-07 (API here) |
| Reliability-mark void command (ops) | P9-02 (`RELIABILITY_REVIEW` decision) |
| Vendor refunds, real WhatsApp delivery of the new templates | money OP-1 / P11-02; staging (Meta credentials, `STAGING_DEPLOY=false`) |

### 1.3 Dependencies

| Needs | From | Used for |
|---|---|---|
| `BookingRecords.transition`, `ReliabilityMarks.record` ✓, `ReliabilityThreshold` ✓, `PendingReports` ✓, `HandoverUseCases` ✓, `TripParcelChanges` ✓, `BookingCancellation` ✓, `DeliveryViews` ✓, `RecipientViews` ✓ | marketplace (built P4–P6) | extended here |
| `MoneyRefunds.request` ✓ / `createAutomatic` ✓, `MoneyLedger.postDuesCharge` ✓ (E13, E20, E23, E25), `postOnlineEarning` ✓ (E2), `MoneyPayables.create` / `makeEligible` / `void` ✓, `MoneyReleases.plan` ✓, `MoneyCheckout.summaryForBookings` ✓; new contracts (**OP-3**) | money 1.9 | all money |
| `CustodyDeliveries.byBooking` / `get` ✓, `CustodyHandover.*` ✓ (`openException`, `lockForHandover`, `markReturned`, `noteStageReport` / `clearStageReport`), `listDueCollection` (named ✓, not built); new commands (**OP-4**) | custody 1.8 | every delivery change |
| `trips.getFacts`, `lockForShare`, `lockForUpdate`, `cancel`, `listDueStart`, `listDueComplete`, `capacity.reserve` / `release` ✓; `shipments.unlock`, `close`, `reopen`, `getFacts` ✓; `pricing.createQuote` ✓ | network 1.6, shipments 1.6 | cancels, return trip, reopen |
| `ops_review_item` framework, moot close `SUBJECT_CLOSED` ✓ | backoffice 1.8 | `RETURN_NEEDED` (**OP-14**) |
| Kernel: `sweep`, `jobs`, `approvals` (two-person), `files` (evidence ids), `crypto` (`address_enc`, `note_enc`), `audit`, `rateLimit` | platform 1.15 | throughout |

### 1.4 What exists today

`POST /bookings/{id}/cancel` answers `CANCEL_NOT_ALLOWED` for CONFIRMED outside the pickup sync window (M1 §7, custody OP-10); trip cancel refuses AAP/CONFIRMED (M1 §9.2, OP-15); `PendingReportSweeper` keeps unverified reports PENDING hourly (custody §7.3); `POST /deliveries/{id}/traveler-no-show | sender-no-show | recipient-missed` hold inside the window and answer `STATE_CONFLICT NOT_YET` before it; `recordReturn` verifies a seeded RETURN stage (custody §6.4). Tables `bkg_pending_report`, `rep_rating` (empty), `rep_reliability_mark` exist. `BOOKING_TRANSITIONS` ✓ stops at `CONFIRMED → IN_FULFILMENT`.

---

## 2. Database (P7-01)

### 2.1 Tables

Columns are exactly Database Schema §8.2 ✓; this section adds types, NULL rules, defaults, checks and indexes. Columns beyond the schema are **OP-5**.

| Table | Columns (beyond std), types | Indexes and constraints |
|---|---|---|
| `bkg_cancellation_review` (std, sweep) ✓ | `booking_id uuid NOT NULL` FK UNIQUE ✓; `raised_by text NOT NULL` (`TRAVELER`; the only raiser in the pilot, RV-03); `reason_code text NOT NULL` (`MISMATCH_REASONS`: `SIZE_MISMATCH`, `WEIGHT_MISMATCH`, `SEAL_BROKEN`, `SUSPICIOUS_CONTENTS`, `OTHER`); `note_enc bytea NULL` (AAD `bkg_cancellation_review.note_enc:<id>`, ≤ 500 chars plain, required for `OTHER`); `evidence_ids uuid[] NOT NULL` (≥ 1, `cur_evidence` rows of stage `MISMATCH` ✓); `status text NOT NULL DEFAULT 'OPEN'`; `decision text NULL`; `auto_closed boolean NOT NULL DEFAULT false`; `sla_ends_at timestamptz NOT NULL` (= created + `CFG-DISPUTE-SLA-DAYS` ✓, PD-30); `decided_by_staff_id uuid NULL` FK → `idn_staff_user`; `decided_at timestamptz NULL`; **added** `decision_reason_code text NULL` (staff reason, arch §7.1) | CHECK `status IN ('OPEN','DECIDED')` ✓; CHECK `decision IN ('SENDER_FAULT','NO_FAULT')` ✓; CHECK `(status = 'DECIDED') = (decision IS NOT NULL AND decided_at IS NOT NULL)`; CHECK `NOT auto_closed OR (decision = 'NO_FAULT' AND decided_by_staff_id IS NULL)`; CHECK `cardinality(evidence_ids) BETWEEN 1 AND 4`; due index `(sla_ends_at) WHERE status = 'OPEN'` (`sweep-review-sla`); index `(status, created_at)` (queue, P9-07) |
| `bkg_address_meeting` (std) ✓ | `booking_id uuid NOT NULL` FK; `stage text NOT NULL`; `address_enc bytea NULL` (AAD `bkg_address_meeting.address_enc:<id>`; NULL after the retention purge, schema §10 ✓); `proposed_by_party text NOT NULL` (`SENDER`, `TRAVELER`); `status text NOT NULL DEFAULT 'PROPOSED'`; `decided_at timestamptz NULL`; **added** `closes_at timestamptz NOT NULL` (§9.2), `purge_after timestamptz NULL` (set when the stage is verified: verified + 30 days ✓ [PROPOSED in schema §10]) | CHECK `stage IN ('PICKUP','DELIVERY')` ✓; CHECK `status IN ('PROPOSED','AGREED','DECLINED','WITHDRAWN')` ✓; partial UNIQUE `(booking_id, stage) WHERE status IN ('PROPOSED','AGREED')` ✓; CHECK `(status = 'PROPOSED') = (decided_at IS NULL)`; index `(booking_id)`; purge index `(purge_after) WHERE address_enc IS NOT NULL` |
| `bkg_booking` additions (**OP-5**) | `return_fault text NULL` (`SENDER`, `TRAVELER`: who caused the exception that needs a return, §6.6); `window_settled_at timestamptz NULL` (the completion sweep has made the booking's outcome earnings eligible, §8.1) | CHECK `return_fault IN ('SENDER','TRAVELER')`; CHECK `window_settled_at IS NULL OR dispute_window_ends_at IS NOT NULL`. Sweep indexes: `(dispute_window_ends_at) WHERE window_settled_at IS NULL AND dispute_window_ends_at IS NOT NULL` (`sweep-completion`, the index M1 §2.1 deferred to P7-04); `(return_plan_response_due_at) WHERE return_plan_status = 'PROPOSED'` (`sweep-return-plan`); `(return_trip_id) WHERE return_plan_status = 'ACTIVE'` (trip progress, §6.4). CHECKs tying the plan columns: `return_plan_status IS NULL OR return_plan IS NOT NULL`; `return_plan <> 'COLLECT_AT_DESTINATION' OR return_plan_status IS NULL OR (return_point_id IS NOT NULL AND return_window_ends_at IS NOT NULL)`; `return_plan <> 'TRAVELER_RETURN_TRIP' OR return_plan_status IS NULL OR (return_trip_id IS NOT NULL AND return_pickup_stop_id IS NOT NULL AND return_delivery_stop_id IS NOT NULL)`; `return_plan_status <> 'PROPOSED' OR return_plan_response_due_at IS NOT NULL` |
| `rep_rating` addition (**OP-5**, **OP-13**) | `window_ends_at timestamptz NOT NULL` (the booking's rating window end, copied at insert, §10.2) | sweep index `(window_ends_at) WHERE visible_at IS NULL`; CHECK `cardinality(tags) <= 5` and each tag in `RATING_TAGS` (checked in code; the DB CHECK is `tags <@ ARRAY[…]`) |

`bkg_booking.config_snapshot` gains (at request/offer creation from P7-02; **OP-6**): `senderCancelFeePaise`, `senderLateCancelHours`, `senderLateRefundBp`, `travelerCompShareBp`, `missedHandoverFeePaise`, `missedFeeTravelerShareBp`, `disputeWindowHours`. A booking created before these keys had values reads the value in force at the event and records it on the state event (`cause` metadata), so every amount stays reproducible.

### 2.2 Grants, raw objects

Platform defaults (SELECT, INSERT, UPDATE; no DELETE). `raw-objects.yaml`: the partial and due indexes above (`kind: index`). No trigger (both tables are std). Orphan checks: none (all FKs real).

### 2.3 Lock order by flow (arch §7.2 ✓; ranks in `lock-order.ts` ✓)

| Flow (section) | Locks, in order |
|---|---|
| Party cancel / no-show / apply held report (§4.2–§4.3) | shipment → booking → pending_report → trip_weight → trip_capacity → delivery → payment_attempt → refund insert → payable_item insert → release_instruction insert (`RETAINED`) → [ledger] ✓ |
| Decline at pickup (§4.4) | shipment → booking → trip_weight → trip_capacity → delivery → payment_attempt → refund insert → review insert ✓ (INSPECTION_REFUSED / CASH_NOT_PAID follow the cancel row) |
| Review decision / SLA auto-close (§4.5) | review(0) → shipment → booking → [ledger: E13] ✓ |
| Trip cancel — traveler or ops (§4.6) | [user(traveler, share), traveler only] → shipments (ascending) → bookings → pending_report inserts → trip(update) → trip_weight → trip_capacity → deliveries → payment_attempts → refunds → [ledger] ✓ |
| Support cancel (§4.7) | as party cancel |
| Missed delivery, choice, resume, change stop, extend window (§5.1–§5.3) | shipment → booking → delivery → handover_stage (new DELIVERY round insert) → handover_code inserts → [ledger: E23] ✓ |
| Recipient / COD refused (§5.6) | shipment → booking → delivery → [ledger: COD outbound E25] (arch row "Recipient refused" + the E25 of §8.8) |
| Traveler-missed (§5.5) and return-fault correction (§6.6) | case(0, review item when staff) → shipment → booking → delivery → refund insert (`FEE_REVERSAL`) → payable_item → [ledger: E23R, E25R] ✓ |
| Return plan start / accept / verified (§6) | case(0, review item) → shipment → booking → return trip(share) → trip_weight → trip_capacity → delivery → handover_stage → handover_code → payable_item insert → [ledger: E25] ✓ |
| Outcome RETURNED / ABANDONED (§7) | case(0) → shipment → booking → [return trip_weight → trip_capacity: release] → delivery → payment_attempt → cash_confirmation → refund insert → payable_item → hold → [ledger] → pay_person_fy_gross ✓ |
| Completion sweep (§8.1) | shipment → booking → payable_item → hold(read) → release_instruction insert → [ledger: E3] ✓ |
| Reopen custody (§8.2) | dispute(0) → approval(0) → shipment → booking → delivery → handover_stage insert → handover_code inserts ✓ |
| Address meeting (§9) | booking ✓ (reads delivery stage times unlocked) |
| Rating (§10) | booking (share: `SELECT … FOR SHARE`) → rating insert → other party's rating (update `visible_at`) |

Flows that start from a delivery, a review or a report read the ids unlocked, lock in order, re-read and retry ≤ 3 (arch §7.2).

### 2.4 State-event causes (additions to `BOOKING_STATE_CAUSES` ✓)

`COMPLETED`, `CLOSED_RETURNED`, `CLOSED_ABANDONED`, `CLOSED_LOST` (P8), `REVIEW_DECIDED:<decision>`, `RETURN_PLAN:<status>`, `RETURN_FAULT:<fault>`, `TRAVELER_MISSED`, `CUSTODY_REOPENED`, `REPORT_APPLIED:<type>`. Every cause that is not a status change is written with `from_status = to_status` (M1 OP-22 pattern).

---

## 3. State machines

### 3.1 Booking rows added (arch §7.1 ✓; `BOOKING_TRANSITIONS` additions)

| From | To | Command | Section |
|---|---|---|---|
| CONFIRMED | CANCELLED_BY_SENDER (`EARLY`, `LATE`, `SENDER_NO_SHOW`, `INSPECTION_REFUSED`, `DELAY_OUTSIDE_WINDOW`) | party cancel, held/immediate sender no-show, decline at pickup | §4.2–§4.4 |
| CONFIRMED | CANCELLED_BY_TRAVELER (`TRAVELER_CANCELLED`, `TRAVELER_NO_SHOW`) | party cancel, traveler no-show report, traveler trip cancel | §4.2, §4.3, §4.6 |
| AAP | CANCELLED_BY_TRAVELER (`TRAVELER_CANCELLED`) | traveler trip cancel (TRIP-004 step 2) | §4.6 |
| AAP, CONFIRMED | CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`) | ops trip cancel (PD-48) | §4.6 |
| AAP, CONFIRMED | CANCELLED_BY_SYSTEM (`SUPPORT`) | support cancel (SUP-002) | §4.7 |
| CONFIRMED | CANCELLED_AT_PICKUP (`MISMATCH`) | decline at pickup | §4.4 |
| IN_FULFILMENT | COMPLETED | `sweep-completion` | §8.1 |
| IN_FULFILMENT | CLOSED_RETURNED / CLOSED_ABANDONED | return verified / abandon command | §7 |
| IN_FULFILMENT | CLOSED_LOST | outcome contract (P8) | §7.4 |

REQUESTED/OFFERED → CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`) by ops uses the existing P4-11 transition ✓. A CANCELLED_AT_PICKUP booking never changes status again; the review decision drives money only (arch §7.1 ✓).

### 3.2 Delivery rows driven by marketplace (custody owns the table; commands **OP-4**)

| From → To (arch §7.1 ✓) | Custody command (new) | Called by |
|---|---|---|
| PENDING_PICKUP → CANCELLED | `CustodyDeliveries.cancel(deliveryId, cause)` | every CONFIRMED cancel, decline at pickup |
| IN_TRANSIT → EXCEPTION (`RECIPIENT_MISSED`, `TRAVELER_MISSED`, `RECIPIENT_REFUSED`, `COD_REFUSED`) | `CustodyHandover.recordException(deliveryId, cause, { choiceDueAt? })` (clears the missed-choice columns for a new `RECIPIENT_MISSED`, schema ✓) | §5.1, §5.5, §5.6 |
| EXCEPTION → EXCEPTION (cause corrected to `TRAVELER_MISSED`) | `CustodyHandover.correctCause(deliveryId, cause)` | §5.5 |
| EXCEPTION → IN_TRANSIT (resume at a later stop or the final destination) | `CustodyHandover.resumeDelivery({ deliveryId, stopId, collectionPlaceId?, collectionDeadlineAt })` — new DELIVERY round with codes and stage times (custody §4.2, §4.3) | §5.3 |
| (missed choice, first wins) | `CustodyHandover.recordMissedChoice({ deliveryId, choice, by, at })` — conditional `WHERE missed_choice IS NULL` ✓ → `{ won: boolean, current }` | §5.2 |
| IN_TRANSIT (resumed, deadline passed) → EXCEPTION | `CustodyDeliveries.listDueCollection(now)` ✓ + `CustodyHandover.lapseCollection(deliveryId)` (clears `collection_deadline_at`) | §5.4 |
| EXCEPTION → RETURN_IN_TRANSIT | `CustodyHandover.startReturn({ deliveryId, stopId? , placeId?, windowStartsAt, windowEndsAt })` — RETURN stage round + codes | §6.2, §6.3 |
| EXCEPTION / RETURN_IN_TRANSIT → ABANDONED | `CustodyDeliveries.markAbandoned(deliveryId)` | §7.3 |
| DELIVERED → EXCEPTION (`CUSTODY_DISPUTED`) | `CustodyHandover.reopenDelivered(deliveryId)` (clears `terminal_at`, `recipient_link_expires_at`, schema ✓) | §8.2 |
| RETURN_IN_TRANSIT → RETURNED | `markReturned` ✓ (P6) | §7.1 |
| EXCEPTION → DELIVERED (claim attached), EXCEPTION → LOST | P8 | — |

### 3.3 Cancellation review

`OPEN → DECIDED` (`SENDER_FAULT` | `NO_FAULT`) by a staff decision, or `NO_FAULT` with `auto_closed = true` by `sweep-review-sla` at `sla_ends_at` ✓ (PD-30). Conditional update `WHERE status = 'OPEN'`: the first of decision and auto-close wins; the loser gets `STATE_CONFLICT` / does nothing.

### 3.4 Return plan (`bkg_booking.return_plan_status` ✓, arch §8.8)

| From | To | Trigger |
|---|---|---|
| NULL, DECLINED, EXPIRED | ACTIVE (`COLLECT_AT_DESTINATION`) | ops start (§6.2) |
| NULL, DECLINED, EXPIRED | PROPOSED (`TRAVELER_RETURN_TRIP`) | ops start (§6.3) |
| PROPOSED | ACTIVE / DECLINED | traveler accept / decline (`POST /deliveries/{id}/return-plan` ✓) |
| PROPOSED | EXPIRED | `sweep-return-plan` at `return_plan_response_due_at`, or accept after the return pickup stop was departed (`RETURN_PLAN_EXPIRED` ✓) |
| ACTIVE | DONE | delivery RETURNED, LOST or ABANDONED ✓ |
| ACTIVE | (replaced) → new plan | ops starts another plan while the RETURN stage is unverified (releases the return-trip capacity, arch §8.8 step 4) |

### 3.5 Address meeting

`PROPOSED → AGREED | DECLINED | WITHDRAWN`; `AGREED → WITHDRAWN`. One live row per (booking, stage) ✓; after DECLINED/WITHDRAWN a new proposal is a new row. Nothing changes after `closes_at` (`ADDRESS_MEETING_CLOSED`).

---

## 4. Cancellations (P7-02; BOOK-005, BOOK-006, TRIP-004, TRIP-005, HAND-004, HAND-009, SUP-002, PD-27, PD-30, PD-44, PD-47, PD-48)

### 4.1 Money by kind (arch §8.8 ✓, §8.5.4 ✓; values from the booking snapshot, §2.1)

"Online" = `payment_method = ONLINE` (captured attempt = `confirmed_attempt_id` ✓). "Cash" = `CASH_PICKUP` **and** `COD` (nothing collected before pickup in either; **OP-30**). `F₀` = `senderCancelFeePaise`, `r` = `senderLateRefundBp`, `s` = `travelerCompShareBp`.

| Kind | Online | Cash |
|---|---|---|
| **EARLY** (sender, > `CFG-SENDER-LATE-CANCEL-HOURS` before pickup) | R = max(P − F₀, 0); K = P − R; S = 0 → **E12** (refund R `CANCELLATION`, `RETAINED` release K) | **E13** F = min(F₀, P), S = 0 (dues `CANCELLATION_FEE` ✓) |
| **LATE** (sender late, sender no-show, inspection refused, cash not paid) | R = ⌊P·r⌋; K = P − R; S = ⌊K·s⌋ → **E12** (refund R; `COMP_SHARE` ✓ ESCROW item ELIGIBLE = S; `RETAINED` release K − S) | **E13** F = P − ⌊P·r⌋, S = ⌊F·s⌋ (contingent, BR-38; PD-47 ✓) |
| **FULL** (traveler cancel / no-show, delay outside window, ops trip cancel, support, mismatch at decline) | **E10** R = captured − other non-failed refunds (`MoneyRefunds.request` ✓ kind `CANCELLATION`) | none |
| **MISMATCH_SENDER_FAULT** (review decision) | **E13** F = P − ⌊P·r⌋, S = ⌊F·s⌋ (after the E10 full refund) | same E13 |

Edge rules: R = P → plain E10 (no retention); R = 0 → no refund row, E12 with R = 0; K − S = 0 → no release instruction. "Pickup time" for EARLY/LATE = `departure(A)` of M1 §4.1 rule 4 (earlier of scheduled and latest estimated departure), evaluated at the report time (`reported_at` for a held report, else `now`) (**OP-27**; reason: the same clock the booking cutoff uses, so a sender cannot be made "late" by a report that waited for sync).

### 4.2 Party cancel of a CONFIRMED booking — `POST /bookings/{id}/cancel` ✓

Serves SUSPENDED (no account check: ending a booking is not a new action, M1 §7). Body `{ reason?: 'DELAY' }` (sender only; ignored otherwise).

1. Read the booking unlocked; lock per §2.3. Status AAP → M1 §7 ✓ (unchanged). Status not CONFIRMED → `CANCEL_NOT_ALLOWED` (`currentStatus`).
2. PICKUP stage (custody `stageStatus` ✓): verified → `CANCEL_NOT_ALLOWED` (BR-12); inside `[window_starts_at, sync_due_at)` → held report (P6 ✓, `202 PENDING_SYNC`); before the window or at/after `sync_due_at` (unverified) → apply now (this section; replaces the P6 `CANCEL_NOT_ALLOWED` branches).
3. Kind:
   - **Sender**, `reason = DELAY` → the delivery-stop arrival estimate (`trips.getFacts` ✓ stop `estArrival`, else `schedArrival`) must be outside the parcel window `[windowStart, windowEnd]` (TRIP-005), else `CANCEL_NOT_ALLOWED` with `reason: 'WINDOW_NOT_BROKEN'` → `DELAY_OUTSIDE_WINDOW`, FULL; mark `TRAVELER_CANCELLED` only when the latest delay reason is `OWN` (network `rte_trip_delay` ✓ through `trips.latestDelayReason`, **OP-8**, **OP-16**).
   - **Sender**, otherwise → `EARLY` if `pickupTime − at > senderLateCancelHours`, else `LATE`.
   - **Traveler** → `TRAVELER_CANCELLED`, FULL, mark `TRAVELER_CANCELLED` (BOOK-006).
4. Effects (one transaction): booking → CANCELLED_BY_SENDER / CANCELLED_BY_TRAVELER with `cancel_reason`; `capacity.release` ✓; `shipments.unlock(shipmentId, 'BOOKING_CANCELLED')` ✓ (MATCH-004 re-match); `custody.cancel(deliveryId, 'BOOKING_CANCELLED')`; money §4.1; mark through `ReliabilityMarks.record` ✓ (emits `mark_recorded` → threshold ✓); outbox `marketplace.booking.cancelled` ✓ (`fromStatus` CONFIRMED). `200` booking.

### 4.3 No-shows and applying held reports (completes the P6-04 stub; custody §7 ✓)

`PendingReportSweeper` at `apply_at`: stage verified → SUPERSEDED (P6 ✓). Unverified → **apply** through the normal flow in the same transaction, report → APPLIED, state event `REPORT_APPLIED:<type>`, `custody.clearStageReport` ✓. A report applies with its own `reported_at` (fees, §4.1). Reports of the same booking applied in `reported_at` order; the first that ends the booking wins, later ones → SUPERSEDED (the booking is no longer CONFIRMED).

| Type ✓ | Reporter | Applied as | Money | Mark |
|---|---|---|---|---|
| `SENDER_CANCEL` | sender | §4.2 sender (EARLY/LATE by `reported_at`) | §4.1 | — |
| `TRAVELER_CANCEL` | traveler | §4.2 traveler | FULL | `TRAVELER_CANCELLED` |
| `TRAVELER_NO_SHOW` | sender | CANCELLED_BY_TRAVELER (`TRAVELER_NO_SHOW`) | FULL | `TRAVELER_NO_SHOW` |
| `SENDER_NO_SHOW` | traveler | CANCELLED_BY_SENDER (`SENDER_NO_SHOW`) (HAND-009) | LATE | — |
| `RECIPIENT_MISSED` | traveler | §5.1 | E23 | — |
| `TRIP_CANCEL` | traveler / staff | per booking §4.6; then the trip rule of §4.6 step 5 | per §4.6 | per §4.6 |

The no-show routes ✓ at or after `sync_due_at` (unverified) apply at once with `200` (P6 answered `CANCEL_NOT_ALLOWED`); before the window they keep `STATE_CONFLICT` `reason: 'NOT_YET'` ✓ (App Flow: buttons from the scheduled time).

### 4.4 Decline at pickup — `POST /deliveries/{id}/decline-pickup` ✓ (traveler; applies immediately, both present, arch §9.5)

Body `{ reason: 'INSPECTION_REFUSED' | 'MISMATCH' | 'CASH_NOT_PAID', mismatchReason?, note?, evidenceIds? }`. Allowed while the delivery is PENDING_PICKUP and the PICKUP stage is unverified (any time: car parties may meet early; reason: courier pickup apps let the agent mark a failed pickup at the attempt, not at a slot time). Serves SUSPENDED (BR-41 spirit: ending a handover is never blocked).

| Reason | Booking → | Money | Extra |
|---|---|---|---|
| `INSPECTION_REFUSED` | CANCELLED_BY_SENDER (`INSPECTION_REFUSED`) | LATE (§4.1) | no penalty to the traveler ✓ |
| `CASH_NOT_PAID` | CANCELLED_BY_SENDER (`SENDER_NO_SHOW`) ✓ arch §9.5 | LATE (cash: E13) | allowed only for `CASH_PICKUP` without a cash confirmation ✓ (`VALIDATION_FAILED` otherwise) |
| `MISMATCH` | CANCELLED_AT_PICKUP (`MISMATCH`) | FULL now (online E10; cash none) — PD-30 ✓ | `mismatchReason` ∈ `MISMATCH_REASONS`; `evidenceIds` 1–4 `MISMATCH` evidence of this delivery (created through `POST /deliveries/{id}/evidence` ✓ stage `MISMATCH`; PENDING allowed, the upload may finish later) else `VALIDATION_FAILED`; inserts `bkg_cancellation_review` OPEN with `sla_ends_at`; outbox `marketplace.cancellation_review.opened` |

All three: delivery → CANCELLED, capacity released, parcel OPEN (HAND-004 step 5 ✓), `marketplace.booking.cancelled` ✓.

### 4.5 Cancellation review decision and `marketplace.sweep-review-sla`

- **Decision** `POST /admin/cancellation-reviews/{id}/decide { decision, reasonCode }` (staff `CANCELLATION_REVIEW_DECIDE` ⚠ O, SA; App Flow §11.2 ✓; **OP-9**). Locks review(0) → shipment → booking. OPEN → DECIDED; `SENDER_FAULT` → E13 MISMATCH_SENDER_FAULT (§4.1; dues `CANCELLATION_FEE`, contingent S to the traveler); `NO_FAULT` → nothing. Booking state event `REVIEW_DECIDED:<decision>` (from = to = CANCELLED_AT_PICKUP). Audit entry. Outbox `marketplace.cancellation_review.decided { reviewId, bookingId, decision, autoClosed }`.
- **`marketplace.sweep-review-sla`** (15 min ✓ arch §7.6): due `sla_ends_at ≤ now AND status = 'OPEN'` (own index) → `NO_FAULT`, `auto_closed = true`, no staff id, same event. Reason for closing to no fault: PD-30 ✓.

### 4.6 Trip cancel — traveler (`POST /trips/{id}/cancel` ✓, controller in marketplace since P4-11) and ops (`POST /admin/trips/{id}/cancel`, PD-48)

Body traveler: as network §4.6 ✓ `{ reason, note? }`. Body ops: `{ reasonCode, travelerFault: boolean, note? }` (staff `TRIP_CANCEL_OPS` ⚠ O, SA). Trip must be DRAFT, PENDING_VERIFICATION, PUBLISHED or WITHDRAWN (**OP-8**: network allows WITHDRAWN → CANCELLED); any IN_FULFILMENT booking → `CANCEL_NOT_ALLOWED` (TRIP-004 step 5 ✓: after pickup, custody resolution).

| Booking status | Traveler cancel | Ops cancel |
|---|---|---|
| REQUESTED, OFFERED | CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`) ✓ (P4-11) | same |
| AAP | CANCELLED_BY_TRAVELER (`TRAVELER_CANCELLED`), mark `WITHDREW_AWAITING_PAYMENT` ✓ (as M1 §7), later capture auto-refunded ✓ | CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`); no mark unless `travelerFault` (`WITHDREW_AWAITING_PAYMENT`) |
| CONFIRMED, PICKUP stage outside its sync window | CANCELLED_BY_TRAVELER (`TRAVELER_CANCELLED`), FULL, mark `TRAVELER_CANCELLED` | CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`), FULL; mark `TRAVELER_CANCELLED` only if `travelerFault` (PD-48 ✓) |
| CONFIRMED, inside the sync window | `TRIP_CANCEL` pending report ✓ (reporter traveler) | `TRIP_CANCEL` pending report (reporter STAFF, `travelerFault` stored on the state-event metadata) |

5. After the bookings: if no booking of the trip is AAP, CONFIRMED or IN_FULFILMENT → `network.trips.cancel` ✓ in the same transaction, `200 { status: 'CANCELLED' }`. Otherwise (held reports) → `202 PENDING_SYNC` with `{ heldBookingIds }`; the trip stays as it is, and the sweeper applying the **last** `TRIP_CANCEL` report cancels the trip if it is still PUBLISHED/WITHDRAWN and has no live booking (if it has started meanwhile, it completes through the progress sweep once every delivery is terminal ✓). Reason: a handover that may already have happened offline is never undone by a trip-level action (PD-27).
6. Each booking cancel emits `marketplace.booking.cancelled` ✓; comms tells each sender (and recipient, §14).

### 4.7 Support cancel before pickup — `POST /admin/bookings/{id}/cancel` (SUP-002 ✓)

Staff `BOOKING_CANCEL_SUPPORT` ⚠ S, O, SA; body `{ reasonCode, note? }`. AAP → CANCELLED_BY_SYSTEM (`SUPPORT`), release, unlock (later capture auto-refunded ✓). CONFIRMED → CANCELLED_BY_SYSTEM (`SUPPORT`), FULL, no fee, no mark. Inside the PICKUP sync window → `CANCEL_NOT_ALLOWED` `reason: 'PICKUP_SYNC_WINDOW'` (**OP-15**; reason: a parcel may already be in the traveler's hands offline; support retries after `sync_due_at`, at most `CFG-HANDOVER-SYNC-MINUTES` after departure). Other statuses → `CANCEL_NOT_ALLOWED`.

### 4.8 Architecture §8.8 — every row mapped

| # | Row ✓ | Built | Use case | Test |
|---|---|---|---|---|
| 1–4 | Request/offer withdraw, AAP sender cancel, AAP traveler withdraw | P4 ✓ | M1 §5.4, §7 | T-BKG-* withdraw rows, T-BKG-13, T-REL-01 ✓ (re-run in P7-09) |
| 5 | Sender cancels early | P7-02 | §4.2 | **T-CNL-01** |
| 6 | Sender late / sender no-show / inspection refused | P7-02 | §4.2, §4.3, §4.4 | **T-CNL-02**, **T-CNL-03**, **T-CNL-04**, **T-CNL-05** |
| 7 | Traveler cancels or no-show | P7-02 | §4.2, §4.3 | **T-CNL-06**, **T-CNL-07** |
| 8 | Delay breaks window, sender cancels | P7-02 | §4.2 | **T-CNL-08** |
| 9 | Trip cancelled by ops (REQ, OFF, AAP, CONF) | P7-02 | §4.6 | **T-CNL-09** |
| 10 | Trip cancelled by the traveler (REQ, OFF, AAP, CONF) | P7-02 | §4.6 | **T-CNL-10** |
| 11 | Material trip edit | P4 ✓ | M1 §9.1 | T-CHG-01 ✓ |
| 12 | Support cancel | P7-02 | §4.7 | **T-CNL-11** |
| 13 | Mismatch decline + review (decision, SLA) | P7-02 | §4.4, §4.5 | **T-CNL-12**, **T-CNL-13**, **T-CNL-14** |
| 14 | Recipient misses delivery | P7-03 | §5.1, §5.2 | **T-MSD-01**, **T-MSD-02**, **T-MSD-03** |
| 15 | Collected later | P7-03 | §5.3 | **T-MSD-04** |
| 16 | Not collected / refused / COD refused → return plan | P7-03 | §5.4, §5.6, §6 | **T-MSD-05**, **T-RTN-01** … **T-RTN-06** |
| 17 | Traveler caused the miss | P7-03 | §5.5 | **T-MSD-06**, **T-MSD-07** |
| 18 | Returned | P7-03 | §7.1 | **T-OCM-01** … **T-OCM-04** |
| 19 | Lost | P8 | §7.4 contract | P8-07 |
| 20 | Abandoned | P7-03 | §7.3 | **T-OCM-05** |
| 21 | Delivered with damage claim | P8 | §7.4 contract | P8-07 |
| 22 | Delivered, window passed, no dispute | P7-04 | §8.1 | **T-CMP-01**, **T-CMP-02** |

---

## 5. Missed delivery, traveler-caused miss, refusals (P7-03; HAND-008, HAND-010, PAY-004, PD-05, PD-51, PD-52)

### 5.1 Recipient missed — applied

From `POST /deliveries/{id}/recipient-missed` ✓ at/after `sync_due_at` (unverified) or from the held report (§4.3). Transaction (§2.3): delivery IN_TRANSIT, DELIVERY stage unverified → `custody.recordException(RECIPIENT_MISSED, choiceDueAt = now + CFG-MISSED-CHOICE-WINDOW)` (`collection_deadline_at = choiceDueAt`, arch §8.8 ✓); **E23** F = min(`missedHandoverFeePaise`, P) (**OP-20**), S = ⌊F × `missedFeeTravelerShareBp`⌋ → `postDuesCharge({ rule: 'E23', role: SENDER, source: 'MISSED_HANDOVER_FEE', contingent: { travelerId, S } })` ✓; booking state event `REPORT_APPLIED:RECIPIENT_MISSED` (status stays IN_FULFILMENT ✓); outbox `marketplace.booking.delivery_missed { …B, deliveryId, choiceDueAt, feePaise }` (the fee to the sender only; the recipient's message carries no amount).

### 5.2 Missed choice — `POST /deliveries/{id}/missed-choice` ✓ (sender) and `POST /recipient/{token}/missed-choice` ✓ (recipient; controller in marketplace with the recipient session guard ✓)

Body `{ choice: 'LATER_STOP', stopId } | { choice: 'FINAL_DESTINATION' }`. Rules:

1. Delivery EXCEPTION with cause `RECIPIENT_MISSED` or `TRAVELER_MISSED` and `now < missed_choice_due_at`, else `STATE_CONFLICT` `reason: 'CHOICE_CLOSED'`.
2. `LATER_STOP`: `stopId` is a stop of the booking's trip with `seq` > the current delivery stop, not yet departed (`estDeparture`/`schedDeparture` > now), in any city (the recipient travels; reason: the parcel follows the vehicle, as a courier re-routes to the next hub) else `VALIDATION_FAILED`. `FINAL_DESTINATION`: the trip's last stop place (a station, bus stand or public meeting point by construction, M1 §4.1 rule 2) (**OP-17**).
3. `custody.recordMissedChoice` (conditional, PD-51 ✓): lost → `CHOICE_ALREADY_MADE` (`409`, extras `choice`, `by`) (**OP-2**).
4. Won → resume (§5.3) in the same transaction; outbox `marketplace.booking.missed_choice_made { …B, deliveryId, choice, by }` (both parties and the recipient are told ✓).

### 5.3 Resume, change delivery stop, extend final-destination window

| Command | Effect |
|---|---|
| Resume (from §5.2) | `custody.resumeDelivery`: EXCEPTION → IN_TRANSIT; new DELIVERY round at the chosen stop (codes, `seat_reveal_at`, `window_starts_at`, `sync_due_at` per custody §4.2); `collection_deadline_at`: later stop = that stop's `sync_due_at`; final destination = max(now, last-stop arrival estimate) + `CFG-FINAL-DEST-COLLECTION-HOURS` ✓ 12 h (**OP-17**; reason: couriers count the hold period from arrival at the hub, not from the customer's choice). `bkg_booking.delivery_stop_id` is **not** changed (the priced leg stays the record); the delivery's stop changes |
| Change delivery stop — `POST /admin/bookings/{id}/delivery-stop { stopId \| finalDestination, reasonCode }` (staff `DELIVERY_STOP_CHANGE` ⚠ O, SA; App Flow §11.2 ✓) | delivery IN_TRANSIT (unverified current round) or EXCEPTION → same as resume at the new stop; no fee change |
| Extend final-destination window — `POST /admin/bookings/{id}/collection-window { extraHours, reasonCode }` (`COLLECTION_WINDOW_EXTEND` ⚠ O, SA; PD-05 "ops may extend case by case" ✓) | `missed_choice = FINAL_DESTINATION`, deadline not passed: `collection_deadline_at += extraHours`; `extraHours` ≤ `CFG-FINAL-DEST-COLLECTION-HOURS` per call, at most 2 calls per booking [proposed, product owner to confirm, §22] |

A successful later collection is the normal `recordDelivery` ✓ on the new round (E2 / E9 as P6; **E2 is posted at most once per booking**: `postOnlineEarning` only when the booking has no `EARNING` item, §8.2).

### 5.4 `marketplace.sweep-missed-collection` (5 min ✓ arch §7.6, row 3 §6.3)

Due: `custody.listDueCollection(now)` ✓ (EXCEPTION or IN_TRANSIT with `collection_deadline_at ≤ now`). Work per delivery (shipment → booking → delivery): re-check; IN_TRANSIT → `custody.lapseCollection` (→ EXCEPTION, deadline cleared); EXCEPTION → deadline cleared. Set `bkg_booking.return_fault` from the cause (`TRAVELER_MISSED` → TRAVELER, else SENDER) if NULL. Outbox `marketplace.booking.return_needed { …B, deliveryId, cause, returnFault }` → backoffice opens `RETURN_NEEDED` (**OP-14**). **Never starts a return** (PD-53 ✓).

### 5.5 Traveler-caused miss (PD-52) — `POST /deliveries/{id}/traveler-missed` ✓ (self-report) and `POST /admin/bookings/{id}/traveler-missed { reasonCode }` (`DELIVERY_FAULT_SET` ⚠ O, SA; "Set missed-handover fault = Travel Partner" ✓)

Applies immediately. Allowed: delivery IN_TRANSIT (DELIVERY round unverified, now ≥ its `window_starts_at`) → `recordException(TRAVELER_MISSED, choiceDueAt)`; or EXCEPTION with cause `RECIPIENT_MISSED` → `correctCause(TRAVELER_MISSED)`; or RETURN_IN_TRANSIT (return already running) → fault only. Else `STATE_CONFLICT`. A second report → `200` with the current state (idempotent by state).

Effects: `return_fault = TRAVELER`; every `MISSED_HANDOVER_FEE` dues item of the booking → **E23R**; every `RETURN_LEG` and `COD_OUTBOUND` item → **E25R**, through `MoneyLedger.reverseBookingDues` (**OP-3**), which computes the paid/unpaid split, the `FEE_REVERSAL` refund (link part) and `FEE_REVERSAL` payable item (netted part), voids the funded share's item, and **defers** a dues item while conditions (a)–(c) of arch §8.5.4 hold (sets `reversal_decided_at` ✓) — they cannot arise before P8 (no payout legs, no compensation netting), so in P7 every reversal posts at once; mark `TRAVELER_MISSED` ✓ through `ReliabilityMarks.record`; state event `TRAVELER_MISSED`; outbox `marketplace.booking.traveler_missed_recorded { …B, deliveryId, by: 'TRAVELER' | 'STAFF' }`. The choices of §5.2 still apply (no fee); a later return is free for the sender (§6).

`marketplace.recheckDeferredReversals(bookingId)` (contract, arch §6.3 row 6 ✓) re-runs the reversal for items with `reversal_decided_at` set; built here, first callers trust (P8-03) and the leg-result handler (P8) (**OP-29**).

### 5.6 Recipient refused / COD refused — `POST /deliveries/{id}/recipient-refused { reason }` ✓ (traveler; applies immediately)

Delivery IN_TRANSIT, DELIVERY round unverified → `recordException(RECIPIENT_REFUSED | COD_REFUSED)`; `return_fault = SENDER`. `COD_REFUSED` (COD bookings only, else `VALIDATION_FAILED`): **E25 outbound** now — `postDuesCharge({ rule: 'E25', source: 'COD_OUTBOUND', amountPaise: P, creditLines: C, G, contingent: { travelerId, E }, grossEarning: E, idempotent: true })` with key `e25:outbound:<bookingId>` ✓ (**OP-3** for the idempotent insert). Outbox `marketplace.booking.return_needed` (cause = reason) → `RETURN_NEEDED` at once (no choice window: HAND-010 ✓).

---

## 6. Return plans (P7-03; HAND-010, PD-53; arch §8.8 "Return plan" ✓)

### 6.1 Start — `POST /admin/bookings/{id}/return-plan` (staff `RETURN_PLAN_START` ⚠ O, SA; `marketplace.startReturnPlan` ✓ named in M1 §18.1)

Body `{ plan: 'COLLECT_AT_DESTINATION', placeId, windowStartsAt, windowEndsAt, reasonCode } | { plan: 'TRAVELER_RETURN_TRIP', tripId, pickupStopId, deliveryStopId, reasonCode }`. Preconditions: delivery EXCEPTION (cause set) or RETURN_IN_TRANSIT with an ACTIVE plan whose RETURN round is unverified (replacement); `return_plan_status` NULL, DECLINED, EXPIRED or (replacement) ACTIVE; else `STATE_CONFLICT`. `return_fault` set from the cause if NULL.

**The return decision (arch §8.8 step 1 ✓):** for a **COD** booking with `return_fault = SENDER`, E25 outbound in this transaction (idempotent, §5.6). Outbox `marketplace.booking.return_plan_changed { …B, deliveryId, plan, status }` → backoffice closes the open `RETURN_NEEDED` item (`SUBJECT_CLOSED` ✓, **OP-14**).

### 6.2 `COLLECT_AT_DESTINATION`

Not allowed when `return_fault = TRAVELER` (`STATE_CONFLICT` `reason: 'TRAVELER_AT_FAULT'`, PD-53 ✓). `placeId` = an active public place (`rte_place`, `GET /places` ✓ rules) in the trip's last-stop city; `windowEndsAt − windowStartsAt ≤ CFG-FINAL-DEST-COLLECTION-HOURS` ✓, `windowStartsAt ≥ now`. Plan ACTIVE at once; `custody.startReturn` (EXCEPTION → RETURN_IN_TRANSIT; RETURN round with `window_starts_at = windowStartsAt`, `sync_due_at = windowEndsAt + CFG-HANDOVER-SYNC-MINUTES`, codes ✓); booking `return_point_id`, window columns. No return-leg price ✓. Sender notified (`RETURN_ARRANGED`, §14). Only the sender in person collects ✓.

### 6.3 `TRAVELER_RETURN_TRIP`

Trip: the booking traveler's, PUBLISHED or IN_PROGRESS ✓; `deliveryStopId` in the sender's origin city; `pickupStopId` before it and not departed; else `VALIDATION_FAILED`. Quote: `pricing.createQuote({ shipmentId, tripId, pickupStopId, deliveryStopId, paymentMethod: 'ONLINE' })` ✓ → `return_quote_id` (normal quote on that route distance, HAND-010 ✓; `QUOTE_UNAVAILABLE` passes through; for `return_fault = TRAVELER` the quote is still recorded for the record but never charged). Plan PROPOSED, `return_plan_response_due_at = now + CFG-RETURN-PLAN-RESPONSE-HOURS` ✓ (6 h proposed); traveler notified (`RETURN_PLAN_PROPOSED`).

**Accept / decline** — `POST /deliveries/{id}/return-plan { action: 'accept' | 'decline' }` ✓ (traveler; serves SUSPENDED and RESTRICTED: a restricted traveler must still bring the parcel back, BR-41 ✓):

- Accept: plan PROPOSED, `now < return_plan_response_due_at`, return trip PUBLISHED, IN_PROGRESS or WITHDRAWN ✓ and its pickup stop not departed, else plan → EXPIRED and `RETURN_PLAN_EXPIRED` (`409`, **OP-2**) (committed before the error is returned: the state change is the point). Locks per §2.3 incl. return trip(share) → `capacity.reserve` ✓ (`CAPACITY_UNAVAILABLE` ✓, plan stays PROPOSED); `return_fault = SENDER` → **return-leg E25** (`source: 'RETURN_LEG'`, amount P_r, credit C_r, G_r, contingent E_r, `grossEarning` E_r, **OP-21**) posted **once**, here ✓; plan ACTIVE; `custody.startReturn` at the return pickup stop (RETURN round; stage times custody §4.2 with the return trip's stops); outbox `return_plan_changed` (ACTIVE) → `RETURN_STARTED` to both.
- Decline: PROPOSED → DECLINED; outbox `return_plan_changed` (DECLINED) → backoffice opens a new `RETURN_NEEDED` (back to ops ✓).

### 6.4 `marketplace.sweep-return-plan` (5 min ✓) and trip progress

- Due `return_plan_response_due_at ≤ now AND return_plan_status = 'PROPOSED'` (own index): → EXPIRED, outbox `return_plan_changed` (EXPIRED) → new `RETURN_NEEDED`.
- **Trip progress (extends M1 §10.3, OP-26):** `sweep-trip-progress` counts a trip as having "an accepted return leg" (PD-53 ✓) when a booking has `return_trip_id = trip` and `return_plan_status = 'ACTIVE'`; such bookings join `liveBookingIds` for `tripDeliveriesTerminal` ✓, so the return trip starts instead of expiring and completes only when the return is terminal (arch §7.1 trip ✓).

### 6.5 Return verified → outcome

`recordReturn` ✓ (P6: RETURN code, delivery → RETURNED, shipment → CLOSED, `return_plan_status → DONE`) gains, in the same transaction, the booking outcome of §7.1 and the release of return-trip capacity (arch §8.8 step 4 ✓).

### 6.6 Return fault and its correction — `POST /admin/bookings/{id}/return-fault { fault, reasonCode }` (`RETURN_FAULT_CORRECT` ⚠ O, SA; "Correct return fault" ✓)

`return_fault` is the booking's record of fault for the return outcome (C.8.1 ✓ "from the EXCEPTION cause, ops may correct"); custody's `exception_cause` stays the historical cause (**OP-18**; reason: a correction is an ops judgement, not a new event at the stop, and it must survive RETURN_IN_TRANSIT where the delivery has no cause). Allowed while the booking is IN_FULFILMENT and the delivery is EXCEPTION or RETURN_IN_TRANSIT (before the outcome); after the outcome a fault change goes through a dispute (P8) (`STATE_CONFLICT` `reason: 'OUTCOME_DECIDED'`; reason: settled bookings are reopened only through a claim process, as Indian marketplaces do).

| Correction | Effects |
|---|---|
| SENDER → TRAVELER | as §5.5 (E23R, E25R for return-leg and COD outbound, mark `TRAVELER_MISSED`); an ACTIVE `COLLECT_AT_DESTINATION` plan stays (no price either way) |
| TRAVELER → SENDER | void the `TRAVELER_MISSED` mark (`void_reason = 'FAULT_CORRECTED'`); E23 posted (if no un-reversed `MISSED_HANDOVER_FEE` item and the cause was a miss); return-leg E25 if an ACTIVE return trip plan exists and none un-reversed; COD outbound E25 (idempotent) — if the COD outbound item was **already reversed**, the key blocks a re-post → `STATE_CONFLICT` `reason: 'COD_OUTBOUND_REVERSED'` and ops handles it in a dispute (P8) |

State event `RETURN_FAULT:<fault>`; outbox `marketplace.booking.return_fault_corrected`.

---

## 7. Outcomes by fault (P7-03; PRD C.8.1 ✓, arch §8.8 outcome table ✓, PD-33, PD-46)

### 7.1 RETURNED (in the `recordReturn` transaction; fault = `return_fault`)

Booking → CLOSED_RETURNED, `closed_at = now`, `dispute_window_ends_at = now + disputeWindowHours` (`CFG-DISPUTE-WINDOW` ✓ 48 h proposed); `return_plan_status = DONE` ✓; return-trip capacity released; outbox `marketplace.booking.closed { …B, outcome: 'RETURNED', fault }`.

| Fault | Online | Cash at pickup | COD |
|---|---|---|---|
| SENDER | **E2** outbound at outcome (`postOnlineEarning` ✓, `grossEarningAt = now`; ESCROW `EARNING` item PENDING_WINDOW; E3 by §8.1) — return-leg E25 already posted at acceptance (return trip only) | nothing more (E8 ✓ at pickup) — return-leg E25 as online | E25 outbound (already posted at refusal/return decision; re-asserted idempotently) + return-leg E25 as online |
| TRAVELER | **E10** full refund (`OUTCOME`) | **E20**: traveler dues P − C − G (`CASH_PRICE_BACK`), credit lines `sender_payable` +P, `commission_revenue` −C, `gst_payable` −G; sender `CASH_REFUND` MERCHANT item ELIGIBLE (P) ✓ (paid by P8 payouts; "awaiting account" if no beneficiary) | nothing (E25R already posted by §5.5 / §6.6) |

### 7.2 Fault sums (what each party ends with, for the tests)

| Fault | Sender pays | Traveler ends with |
|---|---|---|
| SENDER, collect at destination | outbound P (online paid; COD dues) + missed fee F (if a miss) | outbound E (online after window; cash kept; COD contingent) + fee share S (when paid) |
| SENDER, return trip | + return-leg P_r (dues) | + E_r (contingent) |
| TRAVELER | nothing (online refunded; cash price back; COD nothing) | no earning; cash owes P in dues; mark `TRAVELER_MISSED` |

### 7.3 ABANDONED — `POST /admin/bookings/{id}/abandon { reasonCode, note }` (HAND-011 ✓)

Ops command, **two-person** (`BOOKING_ABANDON` ✋ O proposes, a different O/SA approves; kernel approvals ✓) (**OP-19**; reason: an irreversible disposal of someone's property is a write-off, which the project already guards with two approvers). Allowed when the delivery is EXCEPTION or RETURN_IN_TRANSIT and `now ≥ (return_window_ends_at, else the last return deadline, else collection_deadline_at) + CFG-ABANDON-DAYS` (**TBD**, counsel ✓); no sweeper (arch §8.8 step 5: "custody resolution … ABANDONED rules apply after" — a human decides). Effects: `custody.markAbandoned`; `shipments.close(…, 'ABANDONED')` ✓; booking → CLOSED_ABANDONED; `return_plan_status = DONE` if a plan exists; release return capacity; money **as RETURNED with sender fault** ✓ (incl. COD outbound E25 "at the ABANDONED outcome if no return was started", idempotent ✓); window as §7.1; outbox `booking.closed` (`ABANDONED`). Disposal process per counsel-approved terms [EXTERNAL].

### 7.4 Outcome contract for P8 (LOST, damage) and E28

`MarketplaceOutcomes.decide({ bookingId, outcome: 'LOST' | 'DAMAGE', fault: 'TRAVELER' | 'SENDER' | 'NONE', disputeId, actor })` — specified here so P8-03 only calls it; its rows (LOST × 3, damage × 2, E17, E28) are **P8-07** (Plan P7-09 ✓). **E28** contract `MoneyLedger.reverseOnlineEarning({ bookingId, cause, actor })` (Dr `traveler_earnings_pending` E, `commission_revenue` C, `gst_payable` G / Cr `refunds_in_transit` P; EARNING item → VOID; refund row `OUTCOME`) is built in P7-03 with a rule-builder unit test only (**OP-24**).

### 7.5 C.8.1 — every row mapped

| C.8.1 row ✓ | P7 test | Note |
|---|---|---|
| LOST, traveler / no fault / sender | — | dispute-decided → **P8-07** |
| DELIVERED with damage, traveler / sender-or-none | — | dispute-decided → **P8-07** |
| RETURNED, sender/recipient fault (online, cash, COD × collect, return trip) | **T-OCM-01**, **T-OCM-02**, **T-OCM-03** | |
| RETURNED, traveler fault (online, cash, COD) | **T-OCM-04** | |
| ABANDONED | **T-OCM-05** | |
| COD outbound E25 at most once (non-refusal cause; refusal then return decision; direct second insert) | **T-OCM-06**, **T-OCM-07** | Plan P7-09 ✓ |

---

## 8. Completion, reopen, escrow residual (P7-04)

### 8.1 `marketplace.sweep-completion` (5 min ✓)

Due: `dispute_window_ends_at ≤ now AND window_settled_at IS NULL` (own index). Per booking (shipment → booking → payable_item → hold(read) → release insert → ledger), re-check:

| Booking | Condition | Action |
|---|---|---|
| IN_FULFILMENT | delivery DELIVERED (`byBooking` ✓), `open_dispute_count = 0` ✓ | → COMPLETED, `completed_at`, `window_settled_at = now`; **online**: E3 on the `EARNING` item (`MoneyLedger.postWindowPassed`, **OP-3**: Dr `traveler_earnings_pending` E / Cr `traveler_earnings_payable` E + `makeEligible` ✓ — ON_HOLD stays ON_HOLD with `eligible_at`) and `MoneyReleases.plan({ kind: 'PLATFORM_SHARE', amountPaise: C + G })` ✓ (M4/E4 by money ✓); cash/COD: nothing further ✓. Outbox `marketplace.booking.completed` |
| IN_FULFILMENT | `open_dispute_count > 0`, or delivery not DELIVERED (reopened) | nothing; lease released (kernel `sweep.release` ✓); trust resets the window (P8) |
| CLOSED_RETURNED / CLOSED_ABANDONED | — | `window_settled_at = now`; if an outcome `EARNING` item exists (online, sender fault): E3 + `PLATFORM_SHARE` release (C + G) |

"Dispute vs completion sweep" is the P8-07 race; P7 proves the counter check (T-CMP-02).

### 8.2 Reopen custody — marketplace half (PD-28 ✓, arch §8.9 ✓)

Contract `MarketplaceCustody.reopenDelivery({ bookingId, disputeId, approvalId, actor })` (arch names it `marketplace.reopenDelivery` ✓; first caller `trust.reopenCustody`, P8-03). Preconditions: booking IN_FULFILMENT ✓ (window open, so not COMPLETED), `open_dispute_count ≥ 1`, delivery DELIVERED; else `STATE_CONFLICT`. Effects: `custody.reopenDelivered` (→ EXCEPTION `CUSTODY_DISPUTED`; new DELIVERY round only when ops later resumes); `shipments.reopen` ✓ (CLOSED → IN_DELIVERY); booking `dispute_window_ends_at = NULL` (the completion sweep cannot fire; a new delivery sets it again, reason: the earning must not become eligible while custody is contested); state event `CUSTODY_REOPENED`; outbox `marketplace.booking.custody_reopened`. E2 is not reversed here (the dispute's DISPUTE hold ✓ keeps the item from payout; the outcome decides, §7.4). The parcel then follows resume (§5.3, ops change of stop), return (§6) or LOST (P8). A second delivery never posts E2 again (§5.3).

### 8.3 Escrow-residual check (money OP-9 ✓ accepted: "a marketplace-owned nightly check from P7")

Job `marketplace.check-escrow-residual` (nightly 03:30 IST [PROPOSED]): online bookings terminal for money (COMPLETED with `window_settled_at`, CLOSED_* settled, CANCELLED_* with refund/release all terminal) changed in the last 7 days → `MoneyReconciliation.checkEscrowResidual(bookingIds)` (**OP-3**: money raises `ESCROW_RESIDUAL` items, money §13). Read-only for marketplace (**OP-22**).

---

## 9. Car address meeting (P7-04; HAND-001, D-19; App Flow §5.7 ✓)

### 9.1 Endpoint — `POST /bookings/{id}/address-meeting` ✓

Body `{ action: 'propose', stage, address } | { action: 'agree' | 'decline' | 'withdraw', stage }`. Party of a **car** booking (else `VALIDATION_FAILED`), booking CONFIRMED (PICKUP) or CONFIRMED/IN_FULFILMENT with the DELIVERY round unverified (DELIVERY); `now < closes_at` else `ADDRESS_MEETING_CLOSED` (`409`, **OP-2**). Who: PICKUP — sender or traveler propose; DELIVERY — the sender proposes on the recipient's behalf ✓, or the traveler. Agree/decline: only the party that did not propose. Withdraw: either party, PROPOSED or AGREED. `address`: 10–300 chars, free text (no geocoding in the pilot; "Open in Google Maps" uses a search link) (reason: Indian addresses are landmark-based and geocoders miss them; a text search link is what delivery apps fall back to).

### 9.2 Closing time (**OP-7**)

`closes_at` = the stage round's `window_starts_at − CFG-SEAT-REVEAL-LEAD` ✓. Car stages reveal at confirmation (custody §4.2 ✓, OP-27), so "before the stage's reveal time" (arch §9.5) would never allow a meeting; the lead other modes reveal at is the closest meaning (reason: the parties need a stable place well before they travel, as ride apps lock the pickup point before dispatch).

### 9.3 Effects and display

Agreed address: decrypted only for the two parties in `GET /bookings/{id}` (`addressMeeting` block) and, for DELIVERY, the recipient on `GET /recipient/{token}` ✓ (replaces `meetingPoint`); never in events, notifications or logs. Outbox `marketplace.booking.address_meeting_changed { …B, stage, status }` (no address). At the stage's verification `purge_after = verified + 30 days`; job `marketplace.purge-address-meetings` (daily) nulls `address_enc` (schema §10 ✓ [PROPOSED] 30 days). Cancellation of the booking also sets `purge_after = now + 30 days`.

---

## 10. Ratings and reputation (P7-05; RATE-001, RATE-002)

### 10.1 `POST /bookings/{id}/rating` ✓

Body `{ score: 1..5, tags?: RATING_TAGS[] (≤ 5) }`. Party only. Rateable when the booking is IN_FULFILMENT with the delivery DELIVERED, COMPLETED, CLOSED_RETURNED, CLOSED_LOST or CLOSED_ABANDONED (RATE-001 "after DELIVERED (or terminal)" ✓); never after a cancellation (**OP-25**; reason: a booking that never moved is judged by the reliability record, as ride apps only rate completed trips). Window: from `delivered_at` (else `closed_at`) for `CFG-RATING-WINDOW-DAYS` ✓ (7 proposed); outside → `RATING_WINDOW_CLOSED` (`409`, **OP-2**); not yet rateable → `STATE_CONFLICT`. Second rating by the same rater → `STATE_CONFLICT` (UNIQUE ✓; ratings are final). Insert `rep_rating` with `ratee_id` = the other party, `window_ends_at`; if the other party's rating exists → both `visible_at = now`. Outbox `marketplace.rating.submitted { bookingId, raterId, rateeId }` (no score; used by the comms timeline only).

### 10.2 Visibility sweep

Job `marketplace.sweep-rating-visibility` (hourly [PROPOSED]): `window_ends_at ≤ now AND visible_at IS NULL` → `visible_at = now` (RATE-001 ✓ "or after `CFG-RATING-WINDOW-DAYS`"). `rep_v_reputation` ✓ reads visible ratings only, so matching (M1 §4.2), the booking body and `reputation.list` ✓ pick them up with no change.

### 10.3 Tags and reliability

`RATING_TAGS` (**OP-13**, English labels are drafts): about a traveler `ON_TIME`, `CAREFUL_HANDLING`, `GOOD_COMMUNICATION`, `LATE`, `HARD_TO_REACH`, `PARCEL_DAMAGED`; about a sender `WELL_PACKED`, `ON_TIME`, `GOOD_COMMUNICATION`, `LATE`, `POORLY_PACKED`, `CONTENTS_NOT_AS_DECLARED`. Reliability: P7 writes `TRAVELER_CANCELLED`, `TRAVELER_NO_SHOW`, `TRAVELER_MISSED` ✓ only through `ReliabilityMarks.record` ✓, so the P4-08a threshold check ✓ runs for each (Plan P7-05 ✓); marks stay separate from the star rating (M1 OP-19 ✓). Voids: `FAULT_CORRECTED` (§6.6); ops voids are P9-02.

---

## 11. Endpoints (`/api/v1`)

### 11.1 User routes

"Idem." = `Idempotency-Key`. Every mutation takes `WRITE_RATE_LIMIT` ✓. Non-party → `NOT_FOUND`.

| Method + path | Actor | PRD | Request → response | Rate limit | Idem. | Errors |
|---|---|---|---|---|---|---|
| POST /bookings/{id}/cancel ✓ (extended) | party; serves SUSPENDED | BOOK-005, BOOK-006, TRIP-005 | `{ reason?: 'DELAY' }` → `200` booking / `202 PENDING_SYNC` ✓ | write | yes | CANCEL_NOT_ALLOWED (`currentStatus`, `reason`), NOT_FOUND |
| POST /deliveries/{id}/traveler-no-show ✓ · /sender-no-show ✓ · /recipient-missed ✓ (extended: apply at/after the deadline) | sender / traveler / traveler | BOOK-006, HAND-009, HAND-008 | — → `200` / `202 PENDING_SYNC` | write | yes | STATE_CONFLICT (`NOT_YET`), CANCEL_NOT_ALLOWED, NOT_FOUND |
| POST /deliveries/{id}/decline-pickup ✓ | traveler; serves SUSPENDED | HAND-004, PAY-003 | §4.4 → `200` booking | write | yes | VALIDATION_FAILED, STATE_CONFLICT, NOT_FOUND |
| POST /deliveries/{id}/missed-choice ✓ | sender | HAND-008, PD-51 | §5.2 → `200` delivery view | write | yes | CHOICE_ALREADY_MADE, STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
| POST /recipient/{token}/missed-choice ✓ | recipient session ✓ | HAND-008, PD-51 | §5.2 → `200` recipient view | `RECIPIENT_TOKEN_RATE_LIMIT` ✓ | yes | CHOICE_ALREADY_MADE, STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
| POST /deliveries/{id}/traveler-missed ✓ | traveler; serves SUSPENDED | HAND-008 step 6, PD-52 | — → `200` delivery view | write | yes | STATE_CONFLICT, NOT_FOUND |
| POST /deliveries/{id}/recipient-refused ✓ | traveler; serves SUSPENDED | HAND-010, PAY-004 | `{ reason }` → `200` delivery view | write | yes | VALIDATION_FAILED, STATE_CONFLICT, NOT_FOUND |
| POST /deliveries/{id}/return-plan ✓ | traveler; serves SUSPENDED, RESTRICTED | HAND-010, PD-53 | `{ action }` → `200` delivery view | write | yes | CAPACITY_UNAVAILABLE ✓, RETURN_PLAN_EXPIRED, STATE_CONFLICT, NOT_FOUND |
| POST /bookings/{id}/address-meeting ✓ | party (car) | HAND-001 | §9.1 → `200` booking | write + `ADDRESS_MEETING_RATE_LIMIT` [PROPOSED 10 per booking per day] | yes | ADDRESS_MEETING_CLOSED, VALIDATION_FAILED, STATE_CONFLICT, NOT_FOUND |
| POST /bookings/{id}/rating ✓ | party | RATE-001 | §10.1 → `201 { score, tags, visible }` | write | yes | RATING_WINDOW_CLOSED, STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
| GET /bookings/{id}/receipt (new, **OP-10**) | party (incl. SUSPENDED) | PAY-007 | → §11.3 | — | — | STATE_CONFLICT (no money yet), NOT_FOUND |
| POST /trips/{id}/cancel ✓ (extended) | traveler (own) | TRIP-004 | network §4.6 body → `200` / `202 PENDING_SYNC { heldBookingIds }` | write | yes | as network ✓ + CANCEL_NOT_ALLOWED (IN_FULFILMENT) |

### 11.2 Staff routes (admin host, `/api/v1/admin`; console screens P9-07; **OP-9**)

Every route: staff session ✓, the command's roles, mandatory `reasonCode` (fixed codes), audit entry ✓, `Idempotency-Key`, staff write limit ✓.

| Method + path | Staff command (new) | Roles | Section | Errors |
|---|---|---|---|---|
| POST /admin/trips/{id}/cancel | `TRIP_CANCEL_OPS` ⚠ | O, SA | §4.6 | CANCEL_NOT_ALLOWED, FORBIDDEN, NOT_FOUND |
| POST /admin/bookings/{id}/cancel | `BOOKING_CANCEL_SUPPORT` ⚠ | S, O, SA | §4.7 | CANCEL_NOT_ALLOWED, FORBIDDEN, NOT_FOUND |
| POST /admin/cancellation-reviews/{id}/decide | `CANCELLATION_REVIEW_DECIDE` ⚠ | O, SA | §4.5 | STATE_CONFLICT, FORBIDDEN, NOT_FOUND |
| POST /admin/bookings/{id}/return-plan | `RETURN_PLAN_START` ⚠ | O, SA | §6.1 | STATE_CONFLICT, VALIDATION_FAILED, QUOTE_UNAVAILABLE, FORBIDDEN, NOT_FOUND |
| POST /admin/bookings/{id}/traveler-missed | `DELIVERY_FAULT_SET` ⚠ | O, SA | §5.5 | STATE_CONFLICT, FORBIDDEN, NOT_FOUND |
| POST /admin/bookings/{id}/delivery-stop | `DELIVERY_STOP_CHANGE` ⚠ | O, SA | §5.3 | STATE_CONFLICT, VALIDATION_FAILED, FORBIDDEN, NOT_FOUND |
| POST /admin/bookings/{id}/collection-window | `COLLECTION_WINDOW_EXTEND` ⚠ | O, SA | §5.3 | STATE_CONFLICT, VALIDATION_FAILED, FORBIDDEN, NOT_FOUND |
| POST /admin/bookings/{id}/return-fault | `RETURN_FAULT_CORRECT` ⚠ | O, SA | §6.6 | STATE_CONFLICT, FORBIDDEN, NOT_FOUND |
| POST /admin/bookings/{id}/abandon | `BOOKING_ABANDON` ✋ | O propose, O/SA approve | §7.3 | APPROVAL_REQUIRED ✓, STATE_CONFLICT, FORBIDDEN, NOT_FOUND |

### 11.3 Booking body and read additions (M1 §13.2; **OP-11**, **OP-12**)

- `GET /bookings/{id}` adds: `cancelTerms` (CONFIRMED, viewer-specific: sender `{ kind: 'EARLY'|'LATE'|'HELD', refundPaise?, feePaise?, lateFromAt, delayCancelAvailable }`; traveler `{ markWarning: true }`); `outcome { kind, fault, money: { refunds[], duesAdded[] (sender), earning (traveler) } }` for CANCELLED_*/CLOSED_*; `review { status, decision, autoClosed }` (CANCELLED_AT_PICKUP; reason code and photos for the traveler); `returnPlan { plan, status, point/window or trip stops and times, responseDueAt, pricePaise (sender, sender fault) | earningPaise (traveler) }`; `rating { mine, theirs (visible only), windowEndsAt }`; `addressMeeting[]` (§9.3); `allowedActions` gains `RATE`, `RECEIPT`, `ADDRESS_MEETING`, `MISSED_CHOICE` (`BOOKING_ACTIONS`). The traveler never receives the price or the sender's refunds (M1 §13.2 ✓), except on the receipt (App Flow §2.4 ✓).
- `GET /deliveries/{id}` ✓ (party view) adds `missed { cause, choice, by, choiceDueAt, laterStops[] (stop id, name, times), finalDestination (place, deadline), feePaise (sender only, 0 when traveler-caused) }` and `returnPlan` (as above).
- `GET /recipient/{token}` ✓ adds the missed block (no fee) and the agreed delivery address.
- **Receipt** `GET /bookings/{id}/receipt` (COMPLETED, CLOSED_*, or CANCELLED_*/CANCELLED_AT_PICKUP from CONFIRMED): `{ shortCode, issuedAt, parties (first names), route (cities, stops, dates), paymentMethod, sender: { pricePaise, paid, refunds[], feesAsDues[] }, traveler: { pricePaise, commissionPaise, gstPaise, earningPaise, outcome } }` per viewer; header text "Receipt — not a tax invoice" until the CA defines the invoice (PAY-007 [TBD] ✓).

---

## 12. Error codes

No new code. Four named codes get a status and enter `errors.ts` (**OP-2**): `CHOICE_ALREADY_MADE` 409 (`choice`, `by`), `RETURN_PLAN_EXPIRED` 409, `ADDRESS_MEETING_CLOSED` 409, `RATING_WINDOW_CLOSED` 409 (all named in arch AD-29 ✓ and App Flow §9 ✓). Used as is ✓: `CANCEL_NOT_ALLOWED` (new safe extra `reason`: `PICKUP_SYNC_WINDOW`, `WINDOW_NOT_BROKEN`, `AFTER_PICKUP`), `STATE_CONFLICT` (extras `currentStatus`, `reason`: `NOT_YET`, `CHOICE_CLOSED`, `TRAVELER_AT_FAULT`, `OUTCOME_DECIDED`, `COD_OUTBOUND_REVERSED`), `CAPACITY_UNAVAILABLE`, `QUOTE_UNAVAILABLE`, `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND`, `APPROVAL_REQUIRED`, `RATE_LIMITED`. `202 PENDING_SYNC` ✓ unchanged.

---

## 13. Events, handlers, jobs

### 13.1 Emitted (ids and non-personal facts; `B` = M1 §15.1 common booking payload)

| Event | When | Payload | Subscribers |
|---|---|---|---|
| `marketplace.booking.cancelled` ✓ | every → CANCELLED_* (incl. P7 rows) | `B + { fromStatus, cancelReason }` | comms |
| `marketplace.cancellation_review.opened` / `.decided` | §4.4 / §4.5 | `{ reviewId, bookingId, senderId, travelerId[, decision, autoClosed] }` | comms |
| `marketplace.booking.delivery_missed` | §5.1 | `B + { deliveryId, choiceDueAt, feePaise }` | comms |
| `marketplace.booking.missed_choice_made` | §5.2 | `B + { deliveryId, choice, by }` | comms |
| `marketplace.booking.traveler_missed_recorded` | §5.5 | `B + { deliveryId, by }` | comms |
| `marketplace.booking.return_needed` | §5.4, §5.6, plan declined/expired (via `return_plan_changed`) | `B + { deliveryId, cause, returnFault }` | backoffice (`RETURN_NEEDED`), comms (none) |
| `marketplace.booking.return_plan_changed` | §6 | `B + { deliveryId, plan, status }` | backoffice (close / reopen item), comms |
| `marketplace.booking.return_fault_corrected` | §6.6 | `B + { fault }` | comms |
| `marketplace.booking.closed` | §7 | `B + { outcome, fault }` | comms, trust (P8) |
| `marketplace.booking.completed` | §8.1 | `B` | comms (rate reminder, **OP-23**) |
| `marketplace.booking.custody_reopened` | §8.2 | `B + { deliveryId, disputeId }` | comms |
| `marketplace.booking.address_meeting_changed` | §9 | `B + { stage, status }` | comms |
| `marketplace.rating.submitted` | §10.1 | `{ bookingId, raterId, rateeId }` | comms timeline (comms part 2) |
| `marketplace.reliability.mark_recorded` ✓ | every P7 mark | `{ markId, travelerId }` | marketplace `check-reliability` ✓ |

### 13.2 Handlers, sweepers, jobs (all worker-only, M1 convention)

| Name | Kind | Cadence / trigger | Section |
|---|---|---|---|
| `marketplace.sweep-pending-reports` ✓ | sweeper (extended: apply) | 1 min ✓ | §4.3 |
| `marketplace.sweep-review-sla` ✓ | sweeper | 15 min ✓ | §4.5 |
| `marketplace.sweep-missed-collection` ✓ | sweeper over custody `listDueCollection` ✓ | 5 min ✓ | §5.4 |
| `marketplace.sweep-return-plan` ✓ | sweeper | 5 min ✓ | §6.4 |
| `marketplace.sweep-completion` ✓ | sweeper | 5 min ✓ | §8.1 |
| `marketplace.sweep-trip-progress` ✓ | sweeper (return legs added) | 5 min ✓ | §6.4 |
| `marketplace.sweep-rating-visibility` (new) | sweeper | 1 h [PROPOSED] | §10.2 |
| `marketplace.purge-address-meetings` (new) | job | daily 03:15 IST [PROPOSED] | §9.3 |
| `marketplace.check-escrow-residual` (new) | job | nightly 03:30 IST [PROPOSED] | §8.3 |
| `backoffice.open-review-item-return-needed` (new, backoffice) | handler | `marketplace.booking.return_needed`, `return_plan_changed` (DECLINED, EXPIRED) | **OP-14** |
| `backoffice.close-review-item-return-needed` (new, backoffice) | handler | `return_plan_changed` (ACTIVE, PROPOSED) → `SUBJECT_CLOSED` ✓ | **OP-14** |

---

## 14. Notifications (comms templates; comms spec §3.4 procedure ✓; **OP-23**)

Each: contracts registry entry, seed (`WHATSAPP`, `IN_APP` × `en`, `hi`; **Hindi only from a native speaker**), a Meta UTILITY template (long-lead; submitted before P7 ends, approved only with the Meta credentials), comms catalogue entry. Params ids and amounts only; never codes (BR-42) or addresses. English copy in the catalogue is a draft for the product owner's review.

| Event | Template (new unless ✓) | To | Opens (App Flow §10 ✓) |
|---|---|---|---|
| `booking.cancelled` (P7 reasons) | `BOOKING_CANCELLED` ✓ (reason param) | the other party / both for system causes | `/bookings/:id` |
| `booking.cancelled` after CONFIRMED | `RECIPIENT_DELIVERY_CANCELLED` | recipient | `/r/:token` (shows "cancelled") |
| `cancellation_review.decided` | `CANCELLATION_REVIEW_DECIDED` | sender, traveler | `/bookings/:id` (no App Flow row, **OP-23**) |
| `booking.delivery_missed` | `MISSED_HANDOVER` | sender / recipient / traveler | `/deliveries/:id/missed` / `/r/:token` / `/trips/:id/handovers` ✓ |
| `booking.missed_choice_made` | `MISSED_CHOICE_MADE` | sender, recipient, traveler | `/deliveries/:id` / `/r/:token` / `/trips/:id/handovers` ✓ |
| `booking.traveler_missed_recorded` | `TRAVELER_MISSED_RECORDED` (fee reversed) | sender, recipient | `/deliveries/:id` / `/r/:token` (**OP-23**) |
| `return_plan_changed` PROPOSED | `RETURN_PLAN_PROPOSED` | traveler | `/deliveries/:id/return` ✓ |
| `return_plan_changed` ACTIVE (collect) | `RETURN_ARRANGED` | sender | `/deliveries/:id/return` ✓ |
| `return_plan_changed` ACTIVE (any) | `RETURN_STARTED` | sender, traveler | `/deliveries/:id/return` ✓ |
| `booking.closed` | `BOOKING_OUTCOME` | sender, traveler | `/bookings/:id` (**OP-23**) |
| `booking.address_meeting_changed` | `ADDRESS_MEETING_UPDATE` (in-app only) | the other party | `/bookings/:id` (**OP-23**) |
| `booking.completed` | `RATE_REMINDER` (in-app only) | both | `/bookings/:id/rate` (**OP-23**) |
| Refund status | `REFUND_SUCCEEDED` ✓ / `REFUND_DELAYED` ✓ (money) | sender | `/bookings/:id` ✓ |
| Money waiting for an account (E20 sender item) | money/P8 | sender | `/money/payout-account` ✓ |

"Notifications open the right screens" (P7 exit) is proven by **T-NTF-MKT-02** (every row → catalogue deep link = App Flow §10).

---

## 15. Screens (P7-08, marketplace part; App Flow §4, §5.5–§5.7, §6.8, §8 ✓)

| Screen | Reads / actions | Notes |
|---|---|---|
| `/bookings/:id` — CONFIRMED | `cancelTerms` shown before **Cancel booking** (sender: fee/refund for this booking and method; traveler: mark warning) ⇢ `POST /bookings/:id/cancel`; car: **Meet at an address instead** / **Agree** / **Keep the meeting point** / **Withdraw** ⇢ address-meeting | App Flow §4 row CONFIRMED ✓, §5.7 ✓ |
| `/bookings/:id` — CANCELLED_*, CANCELLED_AT_PICKUP, CLOSED_*, report held, ops attention | reason + money summary (online refund amount/status; cash fee owed or "Nothing to pay"); "Refunded in full · under review" / "Nothing to pay · under review" and the decision; outcome + C.8.1 summary; **Add UPI or bank** when a sender item waits; **Find another trip** | App Flow §4 ✓ rows |
| `/bookings/:id` — IN_FULFILMENT, missed / return | **Choose what happens** → `/deliveries/:id/missed`; return summary (how, where, when, price per §5.6 ✓) | |
| `/deliveries/:id/missed` (sender) | fee "already owed" (none when traveler-caused), deadline countdown, later stops list, final destination + 12 h, ⇢ `missed-choice`; `CHOICE_ALREADY_MADE` shows the winning choice; **Get help** | App Flow §5.5 ✓ |
| `/bookings/:id/rate` | 1–5 stars + tags ⇢ `POST /bookings/:id/rating` → `/bookings/:id`; closed window → App Flow §9 text | App Flow §8 ✓ |
| `/bookings/:id/receipt` | printable page (`@media print`), viewer-specific lines, "not a tax invoice" header | App Flow §2.4 ✓ |
| Custody screens, buttons hidden until P7 (custody OP-19 ✓) | `/deliveries/:id/pickup`: **Decline pickup** (three reasons; MISMATCH opens the in-page camera → evidence → decline); `/deliveries/:id/deliver`: **Recipient refused** / **Recipient won't pay (COD)**, **I missed the handover**, return-plan **Accept / Decline**; `/r/:token`: missed choice | screens owned by custody, actions by marketplace |

Budgets: per-route JS budgets as P6 (handover pages 170 KB binding ✓; `/bookings/:id/*` measured + a few KB). E2E: **T-E2E-MKT-05 … 08** with API mocks and axe (skill `e2e-screen-test`).

---

## 16. Privacy

- Stored personal data: `bkg_address_meeting.address_enc`, `bkg_cancellation_review.note_enc` (crypto kernel, AAD per row; decrypted only for the parties / assigned staff; never logged, never in events or messages). Address retention §9.3; review notes kept with the booking (financial record, schema §10 ✓).
- Receipt and bodies: first names only; never phone, full name, PNR, coach, seat (seat only through custody after reveal ✓), recipient name/phone (BR-27 ✓). The traveler sees the price only on the receipt.
- **T-PRV-01** ✓ re-runs over every new route (it fails if a marketplace route is not exercised), with sentinel addresses and notes added.

---

## 17. Contracts

### 17.1 Offered (`modules/marketplace/contracts`)

| Contract | Kind | First caller |
|---|---|---|
| `MarketplaceOutcomes.decide({ bookingId, outcome, fault, disputeId, actor })` | command | trust P8-03 |
| `MarketplaceCustody.reopenDelivery({ bookingId, disputeId, approvalId, actor })` | command | trust P8-03 |
| `MarketplaceDisputes.markDisputeOpened / markDisputeClosed(bookingId)` (counter ✓; built in P8-03, named here) | command | trust P8-03 |
| `marketplace.recheckDeferredReversals(bookingId)` | command | trust P8-03; money leg results P8 |
| `marketplace.startReturnPlan(input)` ✓ (named M1 §18.1) | command | backoffice P9-02 (RETURN_NEEDED decision) |
| `bookings.getFacts` ✓ gains `returnFault`, `returnPlanStatus`, `openDisputeCount`; `reviews.get(reviewId)` (decrypted note, for P9-07) | read | trust, backoffice |

### 17.2 Called — existing ✓ and proposed additions

| Module | Existing ✓ | Proposed addition |
|---|---|---|
| money | `MoneyRefunds.request`, `createAutomatic`; `MoneyLedger.postDuesCharge`, `postOnlineEarning`; `MoneyPayables.create`, `makeEligible`, `void`; `MoneyReleases.plan`; `MoneyCheckout.summaryForBookings` | `MoneyRefunds.requestWithRetention` (E12: refund R without E10, `COMP_SHARE` item S ELIGIBLE, `RETAINED` release K − S); `MoneyLedger.postWindowPassed` (E3 + `makeEligible`); `MoneyLedger.reverseBookingDues` (E23R/E25R with split and deferral); `MoneyLedger.reverseOnlineEarning` (E28); `postDuesCharge({ idempotent: true })` (ON CONFLICT on the `COD_OUTBOUND` partial unique ✓ → returns the existing item); `MoneyPayables.forBooking(bookingId, source)`; `MoneyDues.forBooking(bookingId)` (bodies, receipt); `MoneyReconciliation.checkEscrowResidual(bookingIds)` (money OP-9 ✓) — **OP-3** |
| custody | `byBooking`, `get`, `lockForHandover`, `markReturned`, `openException`, `stageStatus`, `noteStageReport`, `clearStageReport`, `CustodyMonitor.summaries` | `cancel`, `recordException`, `correctCause`, `recordMissedChoice`, `resumeDelivery`, `listDueCollection` (build), `lapseCollection`, `extendCollection`, `startReturn`, `markAbandoned`, `reopenDelivered` — **OP-4** |
| network | `trips.getFacts`, `lockForShare`, `lockForUpdate`, `cancel`, `listDueStart`, `listDueComplete`, `capacity.reserve`, `release` | WITHDRAWN → CANCELLED in `trips.cancel`; `trips.latestDelayReason(tripId)` — **OP-8** |
| shipments | `unlock`, `close`, `reopen`, `getFacts`; `pricing.createQuote` | — |
| access | `getPublicIdentities` ✓ | — |
| backoffice | review-item framework ✓ | `RETURN_NEEDED` subscriber, SLA, close/reopen — **OP-14** |

---

## 18. Concurrency (P7-09; every race serialises on the shipment → booking locks unless stated)

| # | Race | Expected | Test |
|---|---|---|---|
| 1 | Sender cancel (outside window) vs pickup verification | exactly one wins: cancelled + delivery CANCELLED + pickup `STATE_CONFLICT`; or IN_FULFILMENT + cancel `CANCEL_NOT_ALLOWED`; never both, never money twice | **T-CON-03** |
| 2 | Held report application vs late offline verification at the deadline | verified first → SUPERSEDED, no money; applied first → verification `STATE_CONFLICT` (delivery CANCELLED), flagged for ops (custody ✓) | **T-CON-04** |
| 3 | Sender and recipient missed choice at the same time | one `won`; the other `CHOICE_ALREADY_MADE`; one resume, one DELIVERY round | **T-CON-05** |
| 4 | Traveler-missed vs missed choice vs recipient-missed report | one exception; fee posted and reversed at most once each | **T-CON-06** |
| 5 | Return-plan accept vs `sweep-return-plan` expiry | one wins; capacity reserved iff ACTIVE; E25 at most once | **T-CON-07** |
| 6 | Review decision vs SLA auto-close | one DECIDED; E13 at most once | **T-CON-08** |
| 7 | `sweep-completion` vs dispute counter / reopen (counter set directly in P7) | counter > 0 → no completion; reopen after completion refused | **T-CMP-02** (P8-07 repeats with trust) |
| 8 | Ops trip cancel vs party cancel of one booking vs support cancel | one cancellation, one refund, one mark at most | **T-CON-09** |
| 9 | Double rating submit; double decline tap; double cancel (same / different keys) | one row / one transition; idempotent replay | **T-CON-10** |
| 10 | 200-iteration loop over the P7 use cases with `maxRetries: 0` (P4-10 harness ✓) + state-machine check over every booking written (T-BKG-14 ✓ extended to the §3.1 rows) | no deadlock; no illegal transition | **T-CON-11** |

---

## 19. Names, config, switches, metrics

**Config keys used** (all in `config.ts` ✓): `CFG-SENDER-LATE-CANCEL-HOURS` (6 h proposed), `CFG-SENDER-CANCEL-FEE` (**TBD**), `CFG-SENDER-LATE-REFUND-PCT` (**TBD**), `CFG-TRAVELER-COMP-SHARE` (**TBD**), `CFG-MISSED-CHOICE-WINDOW` (1 h proposed), `CFG-FINAL-DEST-COLLECTION-HOURS` (12 h confirmed), `CFG-RETURN-PLAN-RESPONSE-HOURS` (6 h proposed), `CFG-MISSED-HANDOVER-FEE` (**TBD**), `CFG-MISSED-FEE-TRAVELER-SHARE` (**TBD**), `CFG-ABANDON-DAYS` (**TBD**, counsel), `CFG-RATING-WINDOW-DAYS` (7 proposed), `CFG-DISPUTE-WINDOW` (48 h proposed), `CFG-DISPUTE-SLA-DAYS` (5 proposed), `CFG-HANDOVER-SYNC-MINUTES`, `CFG-SEAT-REVEAL-LEAD`, `CFG-RELIABILITY-*`. No new config key. **Switches:** none new; cancellations, outcomes and returns are never paused by a switch (BR-44 ✓: switches stop new bookings only).

**New names for `packages/contracts`:**

| Kind | Names |
|---|---|
| Error codes (status only) | `CHOICE_ALREADY_MADE`, `RETURN_PLAN_EXPIRED`, `ADDRESS_MEETING_CLOSED`, `RATING_WINDOW_CLOSED` (named ✓, **OP-2**); `CANCEL_NOT_ALLOWED` / `STATE_CONFLICT` reason values (§12) |
| Events | `marketplace.cancellation_review.opened`, `.decided`; `marketplace.booking.delivery_missed`, `.missed_choice_made`, `.traveler_missed_recorded`, `.return_needed`, `.return_plan_changed`, `.return_fault_corrected`, `.closed`, `.completed`, `.custody_reopened`, `.address_meeting_changed`; `marketplace.rating.submitted` |
| Enums / constants | `BOOKING_TRANSITIONS` additions (§3.1); `BOOKING_STATE_CAUSES` additions (§2.4); `BOOKING_ACTIONS` + `RATE`, `RECEIPT`, `ADDRESS_MEETING`, `MISSED_CHOICE`; `DECLINE_PICKUP_REASONS`; `MISMATCH_REASONS`; `CANCELLATION_REVIEW_STATUSES` / `_DECISIONS` (schema ✓); `RETURN_FAULTS`; `ADDRESS_MEETING_STATUSES`, `ADDRESS_MEETING_ACTIONS`, `ADDRESS_MEETING_PARTIES`; `RATING_TAGS`; `CANCEL_KINDS` (`EARLY`, `LATE`, `FULL`, `MISMATCH_SENDER_FAULT`); `COLLECTION_EXTENSION_MAX` (2); `ADDRESS_MEETING_RATE_LIMIT`; review-item type `RETURN_NEEDED` ✓ (schema) + `REVIEW_ITEM_SLA.RETURN_NEEDED` |
| Staff commands (`STAFF_COMMANDS`) | `TRIP_CANCEL_OPS`, `BOOKING_CANCEL_SUPPORT`, `CANCELLATION_REVIEW_DECIDE`, `RETURN_PLAN_START`, `DELIVERY_FAULT_SET`, `DELIVERY_STOP_CHANGE`, `COLLECTION_WINDOW_EXTEND`, `RETURN_FAULT_CORRECT` (one-person ⚠), `BOOKING_ABANDON` (✋ two-person) |
| Templates | §14 new codes |
| Jobs | `marketplace.sweep-rating-visibility`, `marketplace.purge-address-meetings`, `marketplace.check-escrow-residual`; backoffice handlers §13.2 |

**Metrics:** `marketplace.cancel_total{kind,actor}`, `marketplace.report_applied_total{type,outcome: APPLIED|SUPERSEDED}`, `marketplace.review_total{decision,auto}`, `marketplace.missed_total{cause}`, `marketplace.missed_choice_total{choice,by,outcome: WON|LOST}`, `marketplace.return_plan_total{plan,status}`, `marketplace.outcome_total{outcome,fault}`, `marketplace.completion_total{method}`, `marketplace.reversal_deferred_total{rule}`, `marketplace.rating_total`, sweeper backlogs (kernel ✓). **Alerts:** any P7 sweeper not run for 15 min ✓; `RETURN_NEEDED` open past its SLA (backoffice ✓); `sweep-completion` backlog > 100 for 30 min.

---

## 20. Requirement-to-test map

"Int" = HTTP/use case against Testcontainers Postgres (fake payment adapter, console messaging); "Conc" = parallel transactions; "E2E" = Playwright with API mocks. Every test name carries its id; P7-09 adds the traceability patterns.

| Requirement | Test | Level |
|---|---|---|
| P7-01 schema: §2.1 CHECKs, partial UNIQUE (one live address meeting per stage), due indexes, `return_fault`, `window_settled_at`, `rep_rating.window_ends_at`, no DELETE grant | **T-DB-MKT-02** | Int |
| §8.8 row 5 (early; online E12 R = P − F₀, S = 0, `RETAINED` K; cash E13 F₀) | **T-CNL-01** both methods; parcel OPEN, capacity released, delivery CANCELLED, no mark | Int |
| Row 6 late (online E12 with S ELIGIBLE `COMP_SHARE`, `RETAINED` K − S; cash E13 with contingent S; COD as cash) | **T-CNL-02** | Int |
| Row 6 sender no-show (held → applied at deadline with `reported_at` fees; immediate after deadline) | **T-CNL-03** | Int |
| Row 6 inspection refused (decline, LATE money, no traveler penalty) | **T-CNL-04** | Int |
| Decline `CASH_NOT_PAID` (cash pickup only, without confirmation) → SENDER_NO_SHOW, E13 | **T-CNL-05** | Int |
| Row 7 traveler cancel (online E10 full; cash none; mark `TRAVELER_CANCELLED`; threshold check runs) | **T-CNL-06** | Int |
| Row 7 traveler no-show (sender report held → applied; mark `TRAVELER_NO_SHOW`; superseded by verification → nothing) | **T-CNL-07** | Int |
| Row 8 delay (window broken → full refund; `OWN` → mark; `OUTSIDE_CONTROL` → none; window not broken → `CANCEL_NOT_ALLOWED WINDOW_NOT_BROKEN`) | **T-CNL-08** | Int |
| Row 9 ops trip cancel PD-48 (REQUESTED/OFFERED/AAP → CANCELLED_BY_SYSTEM `TRIP_CANCELLED`; CONFIRMED full refund online, nothing cash; mark only with `travelerFault`; in-window CONFIRMED held; WITHDRAWN trip cancellable; staff role, reason, audit) | **T-CNL-09** | Int |
| Row 10 traveler trip cancel (AAP → CANCELLED_BY_TRAVELER + `WITHDREW_AWAITING_PAYMENT`; CONFIRMED full refund + mark; in-window held → `202`, trip cancelled by the last applied report; IN_FULFILMENT → `CANCEL_NOT_ALLOWED`) | **T-CNL-10** | Int |
| Row 12 support cancel (AAP and CONFIRMED → `SUPPORT`, full refund, no fee, no mark; in-window refused `PICKUP_SYNC_WINDOW`; roles S/O/SA) | **T-CNL-11** | Int |
| Row 13 mismatch (CANCELLED_AT_PICKUP, online E10 at once, cash nothing, review OPEN with evidence; evidence missing → `VALIDATION_FAILED`) | **T-CNL-12** | Int |
| Review SENDER_FAULT → E13 late amount with contingent S; NO_FAULT → nothing | **T-CNL-13** | Int |
| Review SLA → NO_FAULT `auto_closed` at `sla_ends_at` (`sweep-review-sla`) | **T-CNL-14** | Int |
| Held-report application for every type; same-booking ordering; completes the P6-04 stub | **T-CNL-15** | Int |
| Cancels outside the window apply at once (before window, after deadline); after pickup `CANCEL_NOT_ALLOWED` (BR-12) | **T-CNL-16** | Int |
| Row 14 recipient missed: EXCEPTION, choice deadline, E23 with contingent S | **T-MSD-01** | Int |
| PD-51 choice by sender / by recipient; second → `CHOICE_ALREADY_MADE`; after deadline `CHOICE_CLOSED` | **T-MSD-02** | Int |
| Later stop / final destination validation and deadlines (max(now, arrival) + 12 h); ops change stop; extend window ≤ cap | **T-MSD-03** | Int |
| Row 15 collected later (new DELIVERY round, EXCEPTION → IN_TRANSIT → DELIVERED; E2 once online) | **T-MSD-04** | Int |
| `sweep-missed-collection` raises `RETURN_NEEDED` (no choice; resumed and not collected); never starts a return (Plan P7-09 ✓) | **T-MSD-05** + **T-REV-20** (backoffice item, SLA, close on start, reopen on decline/expiry) | Int |
| Row 17 traveler-missed self-report: no fee (before a miss) or E23R (after; unpaid → reversed; paid by link → `FEE_REVERSAL` refund), mark `TRAVELER_MISSED`, threshold check | **T-MSD-06** | Int |
| Row 17 ops fault set; E25R of return-leg and COD outbound; reversal recorded once; `recheckDeferredReversals` no-op when nothing deferred | **T-MSD-07** | Int |
| Row 16 recipient refused / COD refused (E25 outbound at refusal, `RETURN_NEEDED` at once) | **T-RTN-01** | Int |
| Collect at destination (ACTIVE, RETURN stage, no price; refused when traveler at fault) | **T-RTN-02** | Int |
| Return trip: propose (quote recorded), accept (capacity reserved, return-leg E25 once, sender fault only), `CAPACITY_UNAVAILABLE`, accept after departure → `RETURN_PLAN_EXPIRED` | **T-RTN-03** | Int |
| Decline / `sweep-return-plan` expiry → back to ops; plan replacement releases capacity | **T-RTN-04** | Int |
| Return trip starts/completes with the return leg (trip progress, PD-53) | **T-RTN-05** | Int |
| Return-fault correction both ways; after outcome refused; COD outbound reversed → `COD_OUTBOUND_REVERSED` | **T-RTN-06** | Int |
| C.8.1 RETURNED sender fault online (E2 at outcome, window, E3 later) | **T-OCM-01** | Int |
| C.8.1 RETURNED sender fault cash (nothing more; + return-leg dues) | **T-OCM-02** | Int |
| C.8.1 RETURNED sender fault COD (E25 outbound + return leg) | **T-OCM-03** | Int |
| C.8.1 RETURNED traveler fault (online E10; cash E20 + `CASH_REFUND` item; COD nothing, E25R) | **T-OCM-04** | Int |
| C.8.1 ABANDONED (two-person; gate by `CFG-ABANDON-DAYS`; money as RETURNED sender fault; COD outbound if no return was started) | **T-OCM-05** | Int |
| COD return, sender/recipient fault, non-refusal cause → E25 outbound once (Plan P7-09 ✓) | **T-OCM-06** | Int |
| COD refusal then return decision → not twice; direct second `COD_OUTBOUND` insert rejected by the partial UNIQUE ✓ | **T-OCM-07** | Int |
| E28 rule builder (used in P8) | **T-OCM-08** | Unit |
| Row 22 completion: online E3 + `PLATFORM_SHARE` (C + G) planned; cash/COD nothing; CLOSED_* outcome earnings settled | **T-CMP-01** | Int |
| Completion skipped with `open_dispute_count > 0` or delivery not DELIVERED | **T-CMP-02** | Int |
| Escrow-residual job passes terminal booking ids (money OP-9) | **T-CMP-03** | Int |
| Reopen (PD-28, marketplace half): DELIVERED → EXCEPTION `CUSTODY_DISPUTED`, shipment IN_DELIVERY, window cleared, recipient link works again; refused when COMPLETED or no open dispute | **T-RPN-01** | Int |
| Address meeting: car only; propose/agree/decline/withdraw roles; one live per stage; `closes_at` → `ADDRESS_MEETING_CLOSED`; agreed address to parties and recipient only; purge after 30 days | **T-AMT-01**, **T-AMT-02** | Int |
| RATE-001: rateable statuses and window; `RATING_WINDOW_CLOSED`; one per rater; visible when both or at window end (sweep); `rep_v_reputation` and matching pick it up | **T-RAT-01**, **T-RAT-02**, **T-RAT-03** | Int |
| RATE-002 / Plan P7-05: every P7 mark through `ReliabilityMarks.record` runs the threshold; fault correction voids `TRAVELER_MISSED` | **T-REL-04**, **T-REL-05** | Int |
| Booking/delivery/recipient bodies and receipt per viewer (no price to traveler except receipt; no personal data) | **T-BKG-15**, **T-BKG-16** | Int |
| Concurrency §18 | **T-CON-03** … **T-CON-11** | Conc |
| Notifications open the right screens (P7 exit) | **T-NTF-MKT-02** | Int |
| Privacy scan over new routes | **T-PRV-01** ✓ (re-run) | Int |
| P7-08 screens: cancel terms and cancelled/outcome/review states | **T-E2E-MKT-05** | E2E |
| `/deliveries/:id/missed` and the recipient choice; decline pickup (MISMATCH with camera), refused, traveler-missed, return-plan buttons | **T-E2E-MKT-06** | E2E |
| `/bookings/:id/rate`, `/bookings/:id/receipt` (print), address meeting | **T-E2E-MKT-07** | E2E |
| P7 exit on staging (real WhatsApp messages open the screens) | **T-E2E-MKT-08** | E2E (staging; waits) |

---

## 21. P7 exit and how it is proven

**Plan exit ✓:** "every cancellation and non-dispute outcome produces the right refund, fee, credit and reliability mark; notifications open the right screens."

| Part | Proof | Where |
|---|---|---|
| Every §8.8 P7 row and every non-dispute C.8.1 row | **T-EXIT-MKT-P7** (alias of the matrix run in `test/marketplace/p7-exit.test.ts`): one table-driven integration test over §4.8 rows 5–18, 20, 22 and §7.5, each × payment method, asserting booking status and reason, delivery/shipment/capacity, refund rows and amounts (fake adapter through SUCCEEDED), journal lines per rule, dues items and contingent credits, payable items and states, release instructions, marks, events; plus `ledger.balance-proof` ✓ passing after the run | CI (Int) |
| Notifications → screens | **T-NTF-MKT-02** (catalogue deep links = App Flow §10) + **T-E2E-MKT-05 … 07** (the linked screens render each state) | CI |
| Concurrency | §18 | CI |
| Staging | **T-E2E-MKT-08**: staff testers run a cancellation, a missed delivery and a return on staging and open the WhatsApp messages. **Waits** for the Meta credentials (`STAGING_DEPLOY=false`) and the new Meta templates' approval; refunds stay on the fake adapter until the vendor (money OP-1); LOST/damage rows wait for P8-07 | staging, later list of the traceability test |

---

## 22. Open values for the product owner

Approved structure, missing values. Proposals are **alpha-draft** (set in `config.yaml` with `alphaDraft`, refused in Stage P as today), proposed, product owner to confirm.

| Key / value | Approved | Proposed (alpha-draft) | Real-world basis |
|---|---|---|---|
| `CFG-SENDER-CANCEL-FEE` | fixed amount, value OQ-16 (PD-44) | ₹25 (2,500 paise) | ride and courier apps in India charge ₹20–₹50 for a confirmed-booking cancellation; ₹25 is ~25 % of the smallest alpha price (₹99) |
| `CFG-SENDER-LATE-REFUND-PCT` | TBD (OQ-16) | 50 % (5,000 bp) | bus-ticket sites refund ~50 % inside the last hours before departure |
| `CFG-TRAVELER-COMP-SHARE` | TBD (OQ-16) | 50 % of the retained amount (5,000 bp) | splits the loss between platform and the traveler who kept the slot |
| `CFG-MISSED-HANDOVER-FEE` | TBD (OQ-16) | ₹50 (5,000 paise), capped at P (**OP-20**) | courier re-attempt / re-delivery fees are ₹30–₹60 |
| `CFG-MISSED-FEE-TRAVELER-SHARE` | TBD (OQ-16) | 50 % (5,000 bp) | the traveler carries the parcel on and waits |
| `CFG-ABANDON-DAYS` | TBD (counsel) | 30 days after the last return deadline | unclaimed-article holding periods; counsel decides |
| Collection-window extensions (PD-05 "case by case") | — | ≤ 12 h per extension, at most 2 | bounded ops discretion |
| `REVIEW_ITEM_SLA.RETURN_NEEDED` | — (backoffice OP-4 pattern) | 2 h | a parcel in limbo with a traveler is time-critical |
| Mismatch reasons, rating tags, address length, rate limits, job times | — | §4.4, §10.3, §9.1, §11, §13.2 | engineering defaults |

Also needed before Stage P (not P7-blocking): Hindi copy of every §14 template (native speaker), counsel's disposal terms (HAND-011), the CA's invoice rules (PAY-007) and the gross-earning basis (arch §8.15).

---

## 23. Open points

"Doc change" = written into the named approved document in the pull request of the task that needs it.

### 23.1 Block P7 coding or the P7 exit

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | OQ-16 values are TBD (`CFG-SENDER-CANCEL-FEE`, `-LATE-REFUND-PCT`, `-TRAVELER-COMP-SHARE`, `CFG-MISSED-HANDOVER-FEE`, `-FEE-TRAVELER-SHARE`) and `CFG-ABANDON-DAYS` (counsel); every P7-02/P7-03 money test needs them | Set the §22 alpha-draft values before P7-02 (as M1 OP-1, shipments OP-9); until set, the flows refuse with a startup error in dev and tests seed explicit values. **Doc change:** PRD Appendix A (alpha values), `config.ts` `alphaDraft`, `config.yaml` |
| **OP-2** | `CHOICE_ALREADY_MADE`, `RETURN_PLAN_EXPIRED`, `ADDRESS_MEETING_CLOSED`, `RATING_WINDOW_CLOSED` are named (AD-29, App Flow §9) but have no status and are not in `errors.ts` | All four 409; extras per §12; no new code. **Doc change:** architecture §9.1 marketplace codes; `errors.ts` |
| **OP-3** | Money offers no contract for E12 (refund without E10 + share + retained release), E3, E23R/E25R (split, deferral), E28, an idempotent `COD_OUTBOUND` insert, per-booking payable/dues reads, the escrow-residual check | Accept the §17.2 money additions, all on the caller's transaction, money owning the ledger logic; rule builders E3, E12, E13, E20, E23, E23R, E25, E25R, E28 with unit tests (money §4.3 gate). **Doc change:** money spec §4.4, §4.6, §7.1, §8.1, §13, §20.1 |
| **OP-4** | Custody has no commands for the P7 delivery rows (cancel, exception causes, first-wins choice, resume with a new DELIVERY round, collection lapse/extension, RETURN stage creation, abandoned, reopen); `listDueCollection` is named but unbuilt | Accept the §3.2 / §17.2 custody commands; stage times per custody §4.2; custody keeps ownership of the table. **Doc change:** custody spec §3.1, §4, §19.1 |
| **OP-5** | Columns beyond the schema: `bkg_booking.return_fault`, `window_settled_at` (+ indexes); `rep_rating.window_ends_at`; `bkg_cancellation_review.decision_reason_code`; `bkg_address_meeting.closes_at`, `purge_after`; the §2.1 CHECKs | Accept (reasons §6.6, §8.1, §10.2, §9). **Doc change:** Database Schema §8.2, §1.3a |
| **OP-9** | Plan asks for staff commands "as API now" but only names some; the cancellation-review decision and the ABANDONED command are not named for P7, and `STAFF_COMMANDS` has none of them | Accept §11.2 (all under the generic `/admin/*` row of arch §9.5), incl. the review decision (needed to test PD-30 end to end) and abandon (✋). **Doc change:** Plan P7-02, P7-03 (one clause each); App Flow §11.2 (abandon row); `permissions.ts` |
| **OP-14** | `RETURN_NEEDED` has no subscriber, SLA or close/reopen rule | Accept §13.2 backoffice handlers: open on `return_needed` and on plan DECLINED/EXPIRED; close `SUBJECT_CLOSED` when a plan starts; one open per (type, delivery) ✓; SLA 2 h proposed. **Doc change:** backoffice spec §2, §4, §5 |

### 23.2 Change other approved documents (decide at approval)

| # | Point | Recommendation |
|---|---|---|
| **OP-6** | Arch §8.8 reads amounts "from the booking's config snapshot", but the keys had no values when P4–P6 bookings were made (M1 OP-26) | Snapshot the §2.1 keys at request/offer from P7-02; older bookings use the value in force at the event, recorded in the state-event metadata. **Doc change:** marketplace spec (part 1) §6.4 |
| **OP-7** | Arch §9.5: address meeting "before the stage's reveal time", but car stages reveal at confirmation (custody OP-27), so it would never be allowed | Close at stop time − `CFG-SEAT-REVEAL-LEAD`; agreed address shown at agreement. **Doc change:** architecture §9.5 row; App Flow §5.7 ("reveal time" → "closing time") |
| **OP-8** | Network cannot cancel a WITHDRAWN trip (restricted traveler — the main ops-cancel case) and offers no read of the delay reason | `trips.cancel` from WITHDRAWN too (traveler and ops); `trips.latestDelayReason(tripId)`. **Doc change:** network spec §3, §4.6, §14; architecture §7.1 Trip; PRD TRIP-006 |
| **OP-10** | `/bookings/:id/receipt` has no endpoint; tax-invoice format is TBD (CA) | `GET /bookings/{id}/receipt` (§11.3), labelled "not a tax invoice" until the CA decides. **Doc change:** architecture §9.5 |
| **OP-11** | Screens need cancel terms, outcome/money summary, review state, return plan, rating and address meeting on the booking | Extend the booking body (§11.3); no new path. **Doc change:** marketplace spec (part 1) §13.2 |
| **OP-12** | `/deliveries/:id/missed` and the recipient page need the missed block and return plan | Extend `GET /deliveries/{id}` and `GET /recipient/{token}` (§11.3). **Doc change:** custody spec §10.3, §14 |
| **OP-13** | RATE-001 has no tag list and no visibility mechanism (views cannot take `now`) | `RATING_TAGS` (§10.3); `window_ends_at` + `sweep-rating-visibility`. **Doc change:** PRD RATE-001 (tag list), schema §8.2 |
| **OP-15** | A staff cancel inside the pickup sync window could undo an offline handover; `bkg_pending_report` has no `SUPPORT` type | Support cancel refused in-window (`PICKUP_SYNC_WINDOW`); ops trip cancel held as `TRIP_CANCEL` ✓. **Doc change:** architecture §8.8 (one note) |
| **OP-16** | TRIP-005: "no mark if the delay is outside the traveler's control" — the mark for an `OWN` delay is unnamed | `OWN` → `TRAVELER_CANCELLED` mark on a `DELAY_OUTSIDE_WINDOW` cancel; window broken = delivery-stop estimate outside the parcel window. **Doc change:** PRD TRIP-005 (one line) |
| **OP-17** | "Final destination point" and the 12 h start are undefined; "ops may extend" has no bound | Point = the trip's last stop place; deadline = max(choice, last-stop arrival) + 12 h; extensions ≤ 12 h × 2 (proposed). **Doc change:** PRD HAND-008, architecture §8.8 |
| **OP-18** | Fault "from the EXCEPTION cause, ops may correct" has no home once the delivery is RETURN_IN_TRANSIT; corrections after the outcome would re-open settled money | Store `return_fault` on the booking; correct until the outcome; afterwards through a dispute; reversed COD outbound cannot be re-charged by correction. **Doc change:** architecture §8.8 |
| **OP-19** | ABANDONED: no trigger named; disposal is irreversible | Ops command, two-person, gated by `CFG-ABANDON-DAYS`; no sweeper. **Doc change:** architecture §8.8 step 5; App Flow §11.2 |
| **OP-20** | Policy: should fees be capped at the price; rounding direction | Cap `F₀` and the missed fee at P; round down to the paisa (allocation rule). **Product owner decides the cap. Doc change:** PRD BOOK-005, HAND-008 (one note each) |
| **OP-21** | Gross earning (`pay_person_fy_gross`) for contingent earnings (COD outbound E25, return-leg E25) | Add E at the E25 posting (the outcome event, arch §8.15 "outcomes"); the CA may move it to funding time (recomputable from the ledger). **Doc change:** architecture §8.15 (one line) |
| **OP-22** | Money OP-9 accepted the marketplace escrow-residual job "from P7" but no P7 row names it | Build in P7-04 (§8.3). **Doc change:** Plan P7-04 |
| **OP-23** | App Flow §10 has no rows for review decided, traveler-missed recorded, booking outcome, address meeting, rate reminder; recipient cancellation message unnamed | Add the §14 rows. **Doc change:** App Flow §10 |
| **OP-26** | Trip progress must treat an ACTIVE return leg as live (PD-53); M1 §10.3 says "none before P7" | §6.4. **Doc change:** marketplace spec (part 1) §10.3 |

### 23.3 Minor (detail; no document change unless noted)

| # | Point | Recommendation |
|---|---|---|
| **OP-24** | Plan P7-03 lists E28, P7-09 moves its tests to P8-07 | Build the E28 contract and builder in P7-03 with a unit test only |
| **OP-25** | Rating after a cancellation or CANCELLED_AT_PICKUP | Not allowed (reliability covers it) |
| **OP-27** | Reference time for early/late | `departure(A)` at the report time (§4.1) |
| **OP-28** | Event and cause names | §2.4, §13.1 as listed |
| **OP-29** | `recheckDeferredReversals` first caller is P8 | Build in P7-03 with a no-op test; exercised in P8-02b/P8-07 |
| **OP-30** | §8.8 says "cash" for cancellation money; COD is also unpaid before pickup | COD = cash for cancellation money (E13 as dues) |
| **OP-31** | Decline at pickup timing | Any time while PENDING_PICKUP and unverified (both present) |
| **OP-32** | Receipt availability | Terminal bookings with money only (§11.3) |

---

## 24. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 2 Jan 2027 | First draft for product-owner review (P7 spec gate), against PRD v2.20, Architecture v1.47, Database Schema v1.22, App Flow v1.16, Implementation Plan v1.24, marketplace specification 1.7, custody 1.8, money 1.9, backoffice 1.8, network 1.6, shipments 1.6, comms 1.2, platform 1.15. Companion: comms part 2 specification (`comms-2.md`) |

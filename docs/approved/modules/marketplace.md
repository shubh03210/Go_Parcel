# GoParcel — Module Specification: `marketplace` part 1 (matching, requests, offers, acceptance, alerts, cascade, reliability)

| | |
|---|---|
| Version | **1.7 — APPROVED** by the product owner with the P6-09 pull request (custody specification §12.2: §13.2 the booking body carries `deliveryId`; 1.6 archived unchanged at `docs/archive/modules/marketplace_v1.6.md`). 1.6 was approved by the product owner with the P6-09a pull request (custody specification §13, §14: the delivery-monitor read `MarketplaceMonitor` and the party view `GET /deliveries/{id}`). 1.5 was approved by the product owner with the P6-04 pull request (custody specification §7, OP-10, OP-11): §2.1 partial UNIQUE on `bkg_pending_report`; §7 and §13.1 the CONFIRMED cancel held as a pending-sync report inside the pickup window (v1.4 archived unchanged at `docs/archive/modules/marketplace_v1.4.md`) |
| Status | Approved; in force from `docs/approved/modules/`. OP-1 … OP-34 (§21) accepted as recommended; OP-1 alpha custody-cap tiers set by the product owner (₹5,000 for 0–4 completed deliveries, ₹10,000 for 5–19, ₹20,000 for 20 or more; alpha-draft). Changes the open points make to other approved documents are written in the pull requests of the tasks that need them (architecture §19) |
| Date | 1 Jan 2027 |
| Covers | Implementation Plan v1.12 tasks **P4-01** (marketplace tables and views), **P4-02** (matching and reverse query, switches), **P4-03** (requests, offers, reject, decline, withdraw), **P4-04** (accept transaction, cash stub), **P4-05** (sweepers `sweep-requests`, `sweep-shipment-expiry`, `sweep-trip-progress`), **P4-06** (match alerts), **P4-07** (restriction cascade and resume publish), **P4-08** (reliability marks for withdrawals while awaiting payment), **P4-08a** (reliability threshold; its backoffice subscriber is a change proposal to the backoffice specification, §8.3), **P4-09** (backend of the screens), **P4-10** (concurrency suite), **P4-11** (marketplace use cases for trip and parcel changes), and the P4 stubs for `money` (until P5) and `custody` (until P6) |
| Sources | PRD v2.12 §3.2, AUTH-005, KYC-003, TRIP-003, TRIP-004, TRIP-006, SHIP-004, SHIP-005, SHIP-006, MATCH-001 … MATCH-006, PRICE-002, PRICE-003, BOOK-001 … BOOK-008 and the booking state machine, PAY-003, PAY-004, PAY-010, RATE-001, RATE-002, NOTIF-001, NFR-PERF-02, BR-02, BR-03, BR-07, BR-16, BR-25, BR-26, BR-27, BR-33, BR-44, WF-A, PD-01, PD-10, PD-14, PD-15, PD-17, PD-19, PD-23, PD-24, PD-25, PD-26, PD-37, PD-40, PD-48, PD-50, PD-58, PD-59, Appendix A; Architecture v1.23 §6.1–§6.4, §7.1 (Booking, Trip, Shipment), §7.2, §7.3, §7.4, §7.5, §7.6, §7.7, §8.1, §8.2, §8.3, §8.4, §8.8 (AAP rows), §9.1, §9.5, §11.3, §11.4, §11.6, §19; Database Schema v1.8 §1.2, §1.3, §1.3a, §2, §8.2, §8.4, §9, §11, §12; App Flow v1.10 §2.2, §2.4, §2.5, §4, §5.1, §6.3–§6.5, §9, §10, §12.2; Implementation Plan v1.12 §2, P4, P5-04, P5-07, P6-01, P6-02, P7-02, P7-05, P9-02, §5; platform specification v1.12; access specification v1.9 §10, §11.3, §13, §14; comms specification v1.1 §3.4, §5, §7; network specification v1.0 §2.5, §3.1, §4.4, §4.6, §5, §14; shipments specification v1.2 §3, §5.4, §6, §8.3; backoffice specification v1.2 §2, §4, §5; code read for exact names: `packages/contracts/src/{errors,events,config,switches}.ts`, `apps/api/src/modules/{access,money,network,shipments}/contracts/index.ts`, `apps/api/src/platform/db/{db,lock-order}.ts`, `apps/api/prisma/migrations/20261228130000_review_items/migration.sql`, `apps/api/prisma/migrations/20261213120000_network_shipments_tables/migration.sql` (views) |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents (architecture §19 step 1). Where an approved document already says something, this spec cites it and does not repeat the rule.
- Anything that would **change** an approved document — including the approved specifications of other modules — is not decided here. It is listed in **§21 Open points**, each with a recommendation; "**Doc change**" names the document. Accepted points are written into that document in the pull request of the task that needs them (architecture §19 steps 3–4; CLAUDE.md lifecycle).
- "marketplace" = `apps/api/src/modules/marketplace/`, layer **L6**, owning `bkg_` (domain folder `booking/`), `mtc_` (`matching/`) and `rep_` (`reputation/`) (arch §6.1 places ratings and reliability here "because they are written from booking outcomes and read by ranking"; there is **no separate reputation module**). It may call `platform`, `access`, `money`, `network`, `shipments`, `custody` (arch §6.3). It **orchestrates every flow that changes more than one aggregate** (arch §6.1): it locks other modules' rows only through the kernel `db.lockSet` (canonical order, arch §7.2) and changes them only through their contracts.
- Names in `code` that are states, errors, events, config keys, switch keys or template codes are defined **only** in `packages/contracts`. A ✓ marks a name already in an approved document; every other name is **new** and listed in §19.
- Every mutation uses the kernel `idempotency` (platform spec §4; arch §7.4: a 4xx is stored and replayed). Every time comes from the kernel `Clock`; SQL receives `now` as a parameter.
- **Stubs (Plan P4 rows "Stub →").** P4 runs before payments (P5) and custody (P6). §18.3 lists every stub: what it returns in P4, and the task that completes it. Online bookings stop at ACCEPTED_AWAITING_PAYMENT in P4 (no checkout); cash bookings reach CONFIRMED without a delivery record.
- **PD-59 applies:** every message is a WhatsApp or in-app notification through comms; marketplace emits events only (§16).

---

## 1. Scope

### 1.1 In scope (P4)

| Area | Plan task | Delivered in P4 |
|---|---|---|
| Tables `bkg_booking`, `bkg_pending_report`, `bkg_state_event`, `mtc_alert_log`, `rep_rating`, `rep_reliability_mark`; views `bkg_v_traveler_exposure`, `rep_v_reputation`; FK `ops_review_item.booking_id` (§2) | P4-01 | Full. `bkg_pending_report` and `rep_rating` are created empty (first written in P6-04 and P7-05) |
| Matching query and reverse query, ranking and sort, price per result, switches (§4) | P4-02 | Full; traveler cash-dues throttle through a `money` stub (§18.3) |
| Requests (limit), offers (limit), quotes attached, reject, decline, withdraw (§5) | P4-03 | Full |
| Accept transaction (§6) | P4-04 | Full; cash → CONFIRMED with the `custody.createDelivery` no-op stub; sender dues through the P3 `money` stub |
| Cancel while ACCEPTED_AWAITING_PAYMENT, reliability mark for the traveler's withdrawal (§7) | P4-08 (+ sender cancel, **OP-14**) | Full for AAP; CONFIRMED cancellations are P7-02 |
| Reliability threshold → `RELIABILITY` restriction + event (§8) | P4-08a | Full; the backoffice subscriber is a change proposal (§8.3, **OP-21**) |
| Trip edit, trip cancel, parcel withdraw, cancel and expiry as marketplace use cases (§9) | P4-11 | REQUESTED/OFFERED bookings; AAP and CONFIRMED in P7-02 (**OP-15**) |
| Sweepers `marketplace.sweep-requests`, `marketplace.sweep-shipment-expiry`, `marketplace.sweep-trip-progress` (§10) | P4-05 | Full; trip completion through the `custody` read stub (§18.3) |
| Match alerts both ways with the daily cap (§11) | P4-06 | Full, sent through the P2 notification core |
| Restriction cascade and resume publish (§12) | P4-07 | Full |
| Endpoints the P4 screens call (§13) | P4-09 (backend) | Full |
| Concurrency and phase tests (§20) | P4-10 | Full |

### 1.2 Out of scope here

| Item | Where |
|---|---|
| Checkout, capture, AAP → CONFIRMED on payment, `marketplace.sweep-payment-due`, refund of a late capture | P5-04 (marketplace handler and sweeper), P5-05 |
| Real sender and traveler dues (replace the stubs) | P5-07 |
| Delivery creation on CONFIRMED, codes, recipient link; custody read contract for trip completion | P6-02 (completes the stubs, §18.3) |
| Handover use cases `cash-received`, `recordPickup`, `recordDelivery`, `recordReturn` and the traveler's exception report (incl. the PD-26 pickup account check with the `DUES`-only exception) | P6-03 — specified in the custody specification §6 and hosted by marketplace (custody specification OP-15) |
| Pending-sync reports (table created here, empty) | P6-04 |
| CONFIRMED cancellations, no-shows, mismatch, outcomes, trip cancel with AAP/CONFIRMED bookings, ops trip cancel (PD-48), support cancel | P7-02 … P7-04 |
| Ratings (write), `GET`/`POST /bookings/{id}/rating` (table created here, empty) | P7-05 |
| `RELIABILITY_REVIEW` decision command and queue screen | P9-02, P9-07 |
| `/bookings/:id/pay*`, timeline, receipt, rate screens | P5-10, P7-08 |
| Delay effects on bookings (`network.trip.delay_reported` → TRIP-005 cancel with refund) | P7-02 (P4 catches a window broken by delay at accept through `assertStillMatches`) |
| Re-enable cash on `money.dues.paid` | P5 |

### 1.3 Dependencies

| Needs | From | Used for |
|---|---|---|
| `requireActive`, `getKycStatus`, `restrict` ✓; views `idn_v_user_status`, `kyc_v_kyc_status` ✓; `getPublicIdentity` ✓ (batch form **OP-9**) | access spec §10, §14 | request, offer, accept, matching, threshold |
| Events `access.user.restricted`, `.suspended`, `.reinstated`, `access.kyc.verified`, `.reverify_required` ✓ | access spec §13.1 | cascade, resume (§12) |
| `MoneyDues.hasUnpaidSenderDues` ✓ (stub `false`); traveler cash throttle (new stub, **OP-10**) | money skeleton (shipments spec §5.4) | request, accept, matching |
| `trips.getFacts`, `lockForShare`, `lockForUpdate`, `edit`, `prepareEdit`, `cancel`, `withdraw`, `restore`, `start`, `expire`, `complete`, `listDueStart`, `listDueExpire`; `capacity.get`, `reserve`, `release`; `matchable.listStops`; `cashEligibility`; `cityPair` ✓; views `rte_v_matchable_stop`, `trv_v_cash_eligibility` ✓ | network spec §5, §14 | everything trip-related; additions **OP-7**, **OP-8** |
| `withdraw`, `cancel`, `unpublish`, `listDueExpire`, `expire`, `lock`, `unlock`, `getFacts`; `pricing.createQuote`, `getQuote`, `priceForMatch` ✓ | shipments spec §6.3, §8.3 | requests, accept, P4-11, sweeps; additions **OP-6** |
| Custody skeleton: `createDelivery` (no-op), `tripDeliveriesTerminal` (stub) | new (§18.3, **OP-11**) | cash accept, trip completion |
| Kernel `db` (`lockSet`, `tx`), `idempotency`, `outbox` (`@OnEvent`), `sweep`, `jobs`, `switches` (`requireOn`, `requireOnTx`), `config.snapshot`, `clock`, `rateLimit`, `errors` | platform spec v1.12 | throughout |

---

## 2. Database (P4-01)

### 2.1 Tables

Columns are **exactly** schema §8.2 (and §1.3 for the state table); this section adds types, NULL rules, defaults, indexes and checks only. One column is proposed in addition (**OP-5**).

| Table | Columns (beyond std/append), with types | Indexes and constraints |
|---|---|---|
| `bkg_booking` (std, sweep) | `short_code text NOT NULL`, `shipment_id uuid NOT NULL` FK → `shp_shipment`, `trip_id uuid NOT NULL` FK → `rte_trip`, `sender_id uuid NOT NULL`, `traveler_id uuid NOT NULL` (FK → `idn_user`), `initiator text NOT NULL`, `pickup_stop_id uuid NOT NULL`, `delivery_stop_id uuid NOT NULL` (FK → `rte_trip_stop`), `quote_id uuid NOT NULL` FK → `prc_quote`, `price_paise`, `commission_paise`, `gst_paise`, `earning_paise` (`integer NOT NULL`), `config_snapshot jsonb NOT NULL`, `payment_method text NOT NULL`, `short_halt_ack boolean NOT NULL DEFAULT false`, `status text NOT NULL`, `cancel_reason text NULL`, `request_expires_at`, `payment_due_at` (`timestamptz NULL`), `payment_due_extended boolean NOT NULL DEFAULT false`, `accepted_at`, `confirmed_at`, `picked_up_at`, `delivered_at`, `completed_at`, `closed_at`, `dispute_window_ends_at` (`timestamptz NULL`), `open_dispute_count smallint NOT NULL DEFAULT 0`, `ops_attention text NULL`, `delivery_id uuid NULL` (**no FK until P6-01**, Plan §0 forward FKs), `return_plan`, `return_plan_status` (`text NULL`), `return_point_id uuid NULL` FK → `rte_place`, `return_window_starts_at`, `return_window_ends_at`, `return_plan_response_due_at` (`timestamptz NULL`), `return_trip_id uuid NULL` FK → `rte_trip`, `return_pickup_stop_id`, `return_delivery_stop_id` (`uuid NULL` FK → `rte_trip_stop`), `return_quote_id uuid NULL` FK → `prc_quote`, `confirmed_attempt_id uuid NULL` FK → `pay_payment_attempt` (the attempt whose capture confirmed an online booking; set on every online confirmation, money OP-4, P5-04); **proposed:** `declared_value_paise integer NOT NULL` (**OP-5**) | From schema: UNIQUE `(short_code)`; UNIQUE `(delivery_id)`; CHECK `initiator IN ('SENDER','TRAVELER')`; CHECK `payment_method IN ('ONLINE','CASH_PICKUP','COD')`; CHECK `status IN (…16 values)`; CHECK `cancel_reason IN (…18 values)`; CHECK `return_plan …`, `return_plan_status …`; partial UNIQUE `(shipment_id) WHERE status IN ('ACCEPTED_AWAITING_PAYMENT','CONFIRMED','IN_FULFILMENT')`; partial UNIQUE `(shipment_id, trip_id, pickup_stop_id, delivery_stop_id) WHERE status IN ('REQUESTED','OFFERED')`; indexes `(traveler_id, status)`, `(sender_id, status)`, `(trip_id, status)`. Sweep index `(request_expires_at) WHERE status IN ('REQUESTED','OFFERED')` (P4); sweep index `(payment_due_at) WHERE status = 'ACCEPTED_AWAITING_PAYMENT'` (P5-04, `sweep-payment-due`); the `dispute_window_ends_at` sweep index comes with its sweeper (P7-04). **Added:** CHECK `short_code ~ '^GP-[0-9A-HJKMNP-TV-Z]{5}$'`; CHECK `sender_id <> traveler_id`; CHECK `pickup_stop_id <> delivery_stop_id`; CHECK `price_paise = commission_paise + gst_paise + earning_paise`; CHECK `status NOT IN ('REQUESTED','OFFERED') OR request_expires_at IS NOT NULL`; CHECK `status <> 'ACCEPTED_AWAITING_PAYMENT' OR payment_due_at IS NOT NULL`; CHECK `cancel_reason IS NULL OR status IN ('CANCELLED_BY_SENDER','CANCELLED_BY_TRAVELER','CANCELLED_BY_SYSTEM','CANCELLED_AT_PICKUP')`; CHECK `status NOT LIKE 'CANCELLED%' OR cancel_reason IS NOT NULL`; CHECK `ops_attention IS NULL OR ops_attention = 'CUSTODY_RESOLUTION'`; CHECK `open_dispute_count >= 0`; CHECK `declared_value_paise BETWEEN 100 AND 500000` (**OP-5**); index `(shipment_id, status)` (shipment's bookings, counts under the shipment lock); indexes on every FK column (schema §1.3a) |
| `bkg_pending_report` (std, sweep) | `booking_id uuid NOT NULL` FK, `stage text NOT NULL`, `type text NOT NULL`, `reporter_actor_type text NOT NULL`, `reporter_actor_id uuid NULL`, `reported_at timestamptz NOT NULL`, `apply_at timestamptz NOT NULL`, `status text NOT NULL DEFAULT 'PENDING'` | From schema: CHECK `type IN ('SENDER_CANCEL','TRAVELER_CANCEL','TRAVELER_NO_SHOW','SENDER_NO_SHOW','RECIPIENT_MISSED','TRIP_CANCEL')`; CHECK `status IN ('PENDING','APPLIED','SUPERSEDED')`; index `(apply_at) WHERE status = 'PENDING'`. **Added:** CHECK `stage IN ('PICKUP','DELIVERY','RETURN')` (the custody stage names, schema §8.1; P6-04 confirms); index `(booking_id)`. Created empty; written from P6-04. **v1.5 (P6-04):** partial UNIQUE `bkg_pending_report_pending_key (booking_id, type) WHERE status = 'PENDING'` (one held report per type; a repeat returns it, custody spec §7.1) |
| `bkg_state_event` (append) | as schema §1.3; `aggregate_type` `booking` | index `(aggregate_id, created_at)` |
| `mtc_alert_log` (append) | `user_id uuid NOT NULL` FK → `idn_user`, `shipment_id uuid NOT NULL` FK, `trip_id uuid NOT NULL` FK, `direction text NOT NULL`, `sent_on date NOT NULL` (IST calendar day) | From schema: CHECK `direction IN ('TO_SENDER','TO_TRAVELER')`; UNIQUE `(shipment_id, trip_id, direction)`; index `(user_id, sent_on)` |
| `rep_rating` (std) | `booking_id uuid NOT NULL` FK, `rater_id uuid NOT NULL`, `ratee_id uuid NOT NULL` (FK → `idn_user`), `score smallint NOT NULL`, `tags text[] NOT NULL DEFAULT '{}'`, `visible_at timestamptz NULL` | From schema: CHECK `score BETWEEN 1 AND 5`; UNIQUE `(booking_id, rater_id)`. **Added:** CHECK `rater_id <> ratee_id`; index `(ratee_id) WHERE visible_at IS NOT NULL` (the view). Created empty; written from P7-05 |
| `rep_reliability_mark` (std) | `traveler_id uuid NOT NULL` FK → `idn_user`, `booking_id uuid NOT NULL` FK, `type text NOT NULL`, `voided_at timestamptz NULL`, `void_reason text NULL` | From schema: CHECK `type IN ('TRAVELER_CANCELLED','TRAVELER_NO_SHOW','TRAVELER_MISSED','WITHDREW_AWAITING_PAYMENT')`; index `(traveler_id, created_at) WHERE voided_at IS NULL`. **Added:** UNIQUE `(booking_id, type)` (one mark per booking and cause; the inserting flow is idempotent, **OP-20**); CHECK `(voided_at IS NULL) = (void_reason IS NULL)` |

Other-module migrations in P4 (Plan P4-01, P4-08a): `ops_review_item.booking_id uuid NULL` FK → `bkg_booking` with index (P4-01); `ops_review_item.user_id uuid NULL` FK → `idn_user` with index, the `RELIABILITY_REVIEW` value in the type CHECK and its open-item rule (P4-08a, **OP-21**). FKs from `bkg_*`, `mtc_*`, `rep_*` to lower modules are higher → lower and allowed (schema §9.1).

`short_code`: `GP-` + 5 characters of Crockford base32 from the kernel CSPRNG (the schema's example `GP-7K3Q9`); a unique violation retries with a new code (at most 3). It is not a secret and is shown to both parties.

### 2.2 Views (P4-01; `kind: view` entries in `raw-objects.yaml`)

| View | Columns | Rule |
|---|---|---|
| `bkg_v_traveler_exposure` | `traveler_id`, `exposure_paise` (bigint: sum of `declared_value_paise` of the traveler's bookings in ACCEPTED_AWAITING_PAYMENT, CONFIRMED, IN_FULFILMENT), `live_count`, `completed_count` (bookings COMPLETED) | One row per traveler with any booking; absent = 0. The cap tier is **not** in the view: `CFG-TRAVELER-CUSTODY-VALUE-CAP` is config, applied by the reading contract (as network's `short_halt`, network spec §2.5). Needs **OP-5** (otherwise the view would have to read `shp_shipment`) |
| `rep_v_reputation` | `user_id`, `rating_count`, `rating_sum` (integers; the reader computes the average to one decimal) | Over `rep_rating` rows with `visible_at IS NOT NULL` grouped by `ratee_id`. Empty until P7-05. Time-dependent parts (marks inside `CFG-RELIABILITY-WINDOW-DAYS`) are not in the view, because views cannot take the injected `now`; `reputation.list(userIds, now)` adds the windowed mark count (**OP-19**) |

Views expose ids and non-personal facts only (schema §11).

### 2.3 Grants

Platform spec §2.2 defaults (SELECT, INSERT, UPDATE; append tables SELECT, INSERT). No DELETE on any marketplace table.

### 2.4 Lock order (arch §7.2; kernel `lockSet` ranks ✓ already in `lock-order.ts`)

| Flow | Locks, in order | Section |
|---|---|---|
| Request | user(sender, share) → shipment → trip(share) | §5.1 |
| Offer | user(traveler, share) → traveler_profile → shipment → trip(share) | §5.2 |
| Accept | switches(read) → users(sender and traveler, share, one `lockSet`, ascending id) → traveler_profile → shipment → bookings of the shipment (REQUESTED, OFFERED, this one; ascending id) → trip(share) → trip_weight → trip_capacity → [cash: custody inserts from P6] | §6 |
| Reject, decline, withdraw | shipment → booking | §5.3, §5.4 |
| Cancel while AAP | shipment → booking → trip_weight → trip_capacity | §7 |
| Reliability check | own transaction after the mark commits: marks (read) → `access.restrict`: user(update) → idn_restriction | §8 |
| Parcel withdraw, cancel, expiry | shipment → bookings | §9.3, §10.2 |
| Trip edit, cancel, withdraw (incl. cascade) | [user(traveler, share) when user-initiated] → shipments (all affected, ascending) → bookings → trip(update) → trip_weight → trip_capacity | §9.1, §9.2, §12 |
| Trip progress / expiry / completion sweep | trip(update) only; bookings read without lock (§10.3) | §10.3 |
| Resume publish | user(share) → trip(update) | §12.3 |

Flows that start from a booking id read `shipment_id`, `trip_id`, `sender_id`, `traveler_id` without a lock, lock in the order above, then re-read and verify (arch §7.2 "flows that start from a lower-ranked row"); a booking's parties, shipment and trip never change, so only the status is re-checked. Because the kernel refuses a lower rank after a higher one, every check that needs a user lock runs **before** the shipment lock.

### 2.5 State-event causes

`BOOKING_STATE_CAUSES` (new): `REQUESTED`, `OFFERED`, `REJECTED`, `DECLINED`, `EXPIRED`, `ACCEPTED`, `CANCELLED:<cancel_reason>`, `OPS_ATTENTION:CUSTODY_RESOLUTION` (written with `from_status = to_status`, **OP-22**). The `cancel_reason` values are the arch §7.1 list ✓.

---

## 3. Booking state machine (arch §7.1; PRD booking state machine)

| From | To | Command (section) | Built in |
|---|---|---|---|
| — | REQUESTED | `createRequest` (§5.1) | P4 |
| — | OFFERED | `createOffer` (§5.2) | P4 |
| REQUESTED | REJECTED | `reject` by the traveler (§5.3) | P4 |
| OFFERED | REJECTED | `reject` by the sender ("decline", §5.3) | P4 |
| REQUESTED, OFFERED | EXPIRED | `sweep-requests` (§10.1); accept past `request_expires_at` refuses with `REQUEST_EXPIRED` | P4 |
| REQUESTED | CANCELLED_BY_SENDER (`SENDER_WITHDREW`) | `withdraw` by the sender (§5.4) | P4 |
| OFFERED | CANCELLED_BY_TRAVELER (`OFFER_WITHDRAWN`) | `withdraw` by the traveler (§5.4), no mark | P4 |
| REQUESTED, OFFERED | CANCELLED_BY_SYSTEM (`ANOTHER_ACCEPTED`, `PARCEL_WITHDRAWN`, `PARCEL_CANCELLED`, `PARCEL_EXPIRED`, `TRIP_CHANGED`, `TRIP_CANCELLED`, `ACCOUNT_RESTRICTED`) | accept (§6), P4-11 (§9), shipment expiry (§10.2), cascade (§12) | P4 (ops trip cancel P7-02) |
| REQUESTED, OFFERED | ACCEPTED_AWAITING_PAYMENT (online) / CONFIRMED (cash) | `accept` (§6) | P4 |
| ACCEPTED_AWAITING_PAYMENT | CANCELLED_BY_SENDER (`SENDER_WITHDREW`) | `cancel` by the sender (§7, **OP-14**) | P4 |
| ACCEPTED_AWAITING_PAYMENT | CANCELLED_BY_TRAVELER (`TRAVELER_CANCELLED`) + mark `WITHDREW_AWAITING_PAYMENT` | `cancel` by the traveler (§7; PD-17) | P4 |
| ACCEPTED_AWAITING_PAYMENT | CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`) | cascade step (§12.2) | P4 (`SUPPORT`, `TRIP_CANCELLED` in P7-02) |
| ACCEPTED_AWAITING_PAYMENT | CONFIRMED (`PAYMENT_CAPTURED`, `confirmed_attempt_id`); PAYMENT_EXPIRED (`PAYMENT_DUE_PASSED`) | capture handler `marketplace.confirm-on-capture`; `sweep-payment-due` (money spec §6.3, §6.4) | P5-04 ✓ |
| CONFIRMED | IN_FULFILMENT (pickup verified) | `recordPickup` (custody specification §6.2) | P6-03 |
| CONFIRMED and later | (every other row of arch §7.1) | — | P6, P7 |

Every transition is a conditional `UPDATE … SET status = :to, version = version + 1 WHERE id = :id AND status = :from` (arch §7.1); zero rows → the command's typed error (default `STATE_CONFLICT` with `currentStatus`), one `bkg_state_event` per transition and one outbox event (§15) in the same transaction. The table of allowed transitions lives in `packages/contracts` (`BOOKING_TRANSITIONS`, new) and is the only definition.

---

## 4. Matching (P4-02; MATCH-001, MATCH-002, MATCH-003, MATCH-006; arch §8.3)

### 4.1 Candidate legs

One SQL statement in `matching/infrastructure/` reads the published views (arch §8.3 "read views used", §6.2 rule 2): `rte_v_matchable_stop` twice (stop A, stop B), `trv_v_cash_eligibility`, `idn_v_user_status`, `kyc_v_kyc_status`, `bkg_v_traveler_exposure`, `rep_v_reputation`, with parameters `now`, the parcel's facts and the config values. Each row is one **leg** = (trip, A, B). A leg is kept only when **every** rule holds (MATCH-001 1–11, arch §8.3 filters):

| # | Rule | Source |
|---|---|---|
| 1 | A and B on the same PUBLISHED trip, `A.seq < B.seq`, `A.city_id` = parcel origin, `B.city_id` = parcel destination; several stops in one city → several legs | MATCH-001 1, PD-14 |
| 2 | Only scheduled stops; no halt minimum (the view lists only stops of a PUBLISHED trip with a distance; car stops only at public meeting points) | MATCH-001 2, PD-24 |
| 3 | `arrival(B)` = `COALESCE(B.est_arrival, B.sched_arrival)` within `[window_start, window_end]` | MATCH-001 3 |
| 4 | `departure(A)` = `LEAST(A.sched_departure, COALESCE(A.est_departure, A.sched_departure))` ≥ `now + CFG-BOOKING-CUTOFF` (**OP-16** for online parcels) | MATCH-001 4, PD-01 |
| 5 | Free whole-trip slot of the size class and remaining weight ≥ parcel weight — from `network.capacity` (batch read **OP-8**), not locked | MATCH-001 5, PD-18 |
| 6 | Size class in `CFG-MODE-SIZE-CLASSES[mode]` and parcel weight ≤ `CFG-MODE-WEIGHT-CAP[mode]` | MATCH-001 6 |
| 7 | Traveler `idn_v_user_status` ACTIVE, `kyc_v_kyc_status` VERIFIED, `traveler_id ≠ sender_id` (recipient phone = traveler phone is **not** excluded; FRAUD-001 flags it in P8) | MATCH-001 7, BR-02 |
| 8 | Cash parcels (`CASH_PICKUP`, `COD`): `cash_allowed` (opt-in and trip switch) and traveler not cash-throttled (`money` stub, **OP-10**) | MATCH-001 8, PD-19, BR-33 |
| 9 | `exposure_paise + declared_value ≤ cap(tier(completed_count))` from `CFG-TRAVELER-CUSTODY-VALUE-CAP` (tier = last tier with `minCompletedDeliveries ≤ completed_count`) | MATCH-001 9, PD-10, PD-25 |
| 10 | Traveler earning at this leg's price ≥ `CFG-MIN-TRAVELER-EARNING` — `pricing.priceForMatch(legs)` (one config snapshot for all legs); `{ available: false }` legs are dropped | MATCH-001 10, PRICE-002 |
| 11 | Switches (§4.3) | MATCH-001 11, BR-44 |

Each kept leg carries `shortHalt = A.halt_minutes < CFG-SHORT-HALT-WARN-MINUTES OR B.halt_minutes < …` (PD-24, MATCH-001 AC 1).

### 4.2 Ranking and sort (MATCH-002, PD-50)

- Default `sort=arrival`: `arrival(B)` ascending, then reliability (fewer non-voided marks in `CFG-RELIABILITY-WINDOW-DAYS` first), then rating (higher average first; unrated after rated), then trip `published_at` ascending (needs **OP-7**), then `resultKey` for a stable order.
- `sort=rating`: rating, then arrival, then the rest as above. `sort=price`: `pricePaise` ascending, then arrival, then the rest. No paid placement.
- "Reliability score" = the windowed mark count (**OP-19**).

### 4.3 Switches in matching (arch §7.7, BR-44; P4-02)

Read through `switches.requireOn`/`isOn` (≤ 5 s cache; the direct re-read is only at accept, arch §7.7).

| Switch | Parcel view `GET /shipments/{id}/matches` | Traveler view `GET /trips/{id}/open-parcels` |
|---|---|---|
| `SWITCH-NEW-BOOKINGS` ✓ | paused → `409 SERVICE_PAUSED` (`switchKey`) | paused → `409 SERVICE_PAUSED` |
| `SWITCH-MODE-<mode>` ✓ | legs of that mode omitted; `pausedModes[]` in the response | trip's mode paused → `409 SERVICE_PAUSED` |
| `SWITCH-PAY-<method>` ✓ (parcel's method: ONLINE → `SWITCH-PAY-ONLINE`, CASH_PICKUP → `-CASH-PICKUP`, COD → `-COD`) | paused → `409 SERVICE_PAUSED` | parcels with that method omitted |
| `SWITCH-CITY-PAIR` ✓ (scope `network.cityPair(origin, destination).id`; no pair row = ON) | paused → `409 SERVICE_PAUSED` | parcels of that pair omitted |

This is how arch §7.7 "a paused … hides matching results" is applied: a switch that hides **every** result of the request is reported as `SERVICE_PAUSED` (arch §9.5 lists it for `GET /shipments/{id}/matches`) so the screen can say what is paused (App Flow §9); a switch that hides only some results omits them (**OP-17**).

### 4.4 Parcel view and traveler view

- **Parcel view** (`GET /shipments/{id}/matches`, owner): the parcel must be the caller's; not OPEN → `200 { items: [], shipmentStatus }`. Response `{ items[], pausedModes[], requestsUsed, requestsMax, offersCount, nextCursor }` (App Flow §5.1 "Requests used 2 of 3", "Offers (N)"). Each item: `resultKey` (`<tripId>.<pickupStopId>.<deliveryStopId>`), traveler `firstName`, `lastNameInitial`, `kycVerified`, `ratingAvg`, `ratingCount`, `completedCount`, `mode`, pickup and delivery stop (place id, name, city, `schedDeparture`/`estDeparture`, `schedArrival`/`estArrival`, `haltMinutes`), `shortHalt`, `pricePaise`, `etaAt` (= `arrival(B)`), and whether a live request of this parcel already exists for the leg. **Never** PNR, coach, seat, phone, full name (MATCH-001, BR-27). `?resultKey=` returns that one leg (the match-detail screen; **OP-18**).
- **Traveler view** (`GET /trips/{id}/open-parcels`, MATCH-006): the trip must be the caller's; not PUBLISHED → `200 { items: [], tripStatus }`. Reverse query: OPEN parcels whose origin city has a stop A and destination city a stop B of this trip, through the same rules (§4.1) applied from the trip's side, read from shipments (**OP-6**). Each item: `resultKey` (`<shipmentId>.<pickupStopId>.<deliveryStopId>`), size class, weight, category name, description, fragile, origin and destination cities, the two stops, delivery window, **declared-value band** (**OP-12**), payment method, `shortHalt`, sender `firstName`, `lastNameInitial`, `kycVerified`, rating, `earningPaise` ("You earn ₹X", PRICE-003), and whether the caller already has a live offer for it. **Never** sender full name or phone, recipient data (schema §2). `?resultKey=` for the detail screen.
- Sort for the traveler view: earliest `arrival(B)`, then `published_at` of the parcel. Both lists: cursor pagination (arch §9.1), page size 20, at most `MATCH_RESULTS_MAX` (100) legs considered after sorting [PROPOSED].

### 4.5 `assertStillMatches(leg, parcel)` (arch §8.3)

The rules of §4.1 evaluated for one leg on rows the caller has locked (shipment, trip FOR SHARE) and fresh reads (capacity read under its own lock at accept; at request and offer an unlocked read is enough because capacity is reserved only at accept, BOOK-007). Used by request, offer and accept. Any failure → `NO_LONGER_MATCHES` (rule 8 cash, rule 9 cap and the switch rules have their own codes at accept, §6.1).

### 4.6 Performance (NFR-PERF-02)

p95 ≤ 1.5 s for a city pair with 500 published trips. Indexes used: the views' base tables `rte_trip_stop(trip_id)`, `rte_place(city_id)`, `rte_trip(status)` (network), `bkg_booking(traveler_id, status)`, `rep_reliability_mark(traveler_id, created_at)`. Test **T-MTC-12** seeds 500 trips. If the target is missed, the fallback is a narrower candidate set by city first (no doc change).

---

## 5. Requests and offers (P4-03; BOOK-001, BOOK-008, PRICE-003)

### 5.1 Request (`POST /bookings`)

Body `{ shipmentId, tripId, pickupStopId, deliveryStopId, shortHaltAck?: boolean, expectedPricePaise }`. The route serves SUSPENDED accounts to the use case so that dues are reported first (**OP-4**). One transaction, first failure wins:

1. **Dues** — `money.dues.hasUnpaidSenderDues(senderId)` → `DUES_BLOCKED` ✓ (PAY-010; P3 stub returns false until P5-07).
2. **Account** — `access.requireActive(senderId)` (rank 1, share) → `ACCOUNT_RESTRICTED` ✓ (`restrictionReasons`) / `ACCOUNT_SUSPENDED` ✓.
3. **KYC** — `getKycStatus ≠ VERIFIED` → `KYC_REQUIRED` ✓ (`kycStatus`).
4. **Switches** (cached): `SWITCH-NEW-BOOKINGS`, `SWITCH-MODE-<trip mode>`, `SWITCH-PAY-<parcel method>`, `SWITCH-CITY-PAIR` → `SERVICE_PAUSED` ✓ (`switchKey`) (P4-03).
5. Lock shipment (rank 3): own (else `NOT_FOUND`), OPEN (else `STATE_CONFLICT`, `currentStatus`).
6. Lock trip FOR SHARE (rank 6, `trips.lockForShare`); `trips.getFacts`; both stops belong to the trip.
7. **Limits** under the shipment lock: live requests of the parcel (status REQUESTED, initiator SENDER) ≥ `CFG-MAX-CONCURRENT-REQUESTS` → `MAX_REQUESTS_REACHED` (offers do not count, BOOK-001); a live REQUESTED/OFFERED booking for the same (shipment, trip, A, B) → `STATE_CONFLICT` with `currentStatus` and `bookingId` (**OP-13**); the partial UNIQUE index is the backstop.
8. `assertStillMatches` → `NO_LONGER_MATCHES` (incl. "cannot request own trip", rule 7). **OP-16**: online time guard here as well.
9. **Short halt** — leg `shortHalt` and `shortHaltAck !== true` → `SHORT_HALT_NOT_ACKNOWLEDGED` (PD-24, BOOK-001 AC 3).
10. **Quote** — `pricing.createQuote({ shipmentId, tripId, pickupStopId, deliveryStopId, paymentMethod })` (shipments spec §8.3). `QUOTE_UNAVAILABLE` with `BELOW_MIN_EARNING` → `NO_LONGER_MATCHES`; other reasons pass through as `QUOTE_UNAVAILABLE` (**OP-13**). Price ≠ `expectedPricePaise` → `NO_LONGER_MATCHES` with `reason: 'PRICE_CHANGED'` (the sender sees the price before requesting, PRICE-003; **OP-13**).
11. Insert `bkg_booking`: REQUESTED, initiator SENDER, parties, stops, `quote_id`, amounts copied from the quote, `config_snapshot` (§6.5), `payment_method` = the parcel's, `short_halt_ack`, `declared_value_paise` (**OP-5**), `request_expires_at = min(now + CFG-REQUEST-TTL, departure(A) − CFG-BOOKING-CUTOFF)` (arch §7.3); state event `REQUESTED`; outbox `marketplace.booking.requested` ✓.

Response `201` booking (§13.2). Double taps with one `Idempotency-Key` → one booking (BOOK-001 AC 2, BR-16).

### 5.2 Offer (`POST /trips/{id}/offers`)

Body `{ shipmentId, pickupStopId, deliveryStopId }` (arch §8.3). One transaction:

1. **Account** — `requireActive(travelerId)`; **KYC** VERIFIED (else `KYC_REQUIRED`). The route keeps the default SUSPENDED guard (`ACCOUNT_SUSPENDED`) — a traveler has no sender dues to report first.
2. **Switches** (cached): `SWITCH-NEW-BOOKINGS`, trip mode, parcel method, city pair → `SERVICE_PAUSED`.
3. Lock `trv_traveler_profile` (rank 2), shipment (rank 3: OPEN else `STATE_CONFLICT`), trip FOR SHARE (rank 6: own else `NOT_FOUND`; PUBLISHED else `STATE_CONFLICT`).
4. **Limits**: live offers of the parcel (status OFFERED) ≥ `CFG-MAX-OPEN-OFFERS-PER-PARCEL` → `OFFER_LIMIT_REACHED` (counted under the shipment lock, arch §8.3); same-leg live booking → `STATE_CONFLICT` (**OP-13**).
5. **Eligibility as at accept** (BOOK-008 workflow 1): the sender is ACTIVE and VERIFIED (views; the sender is not locked — the accept re-checks under lock); `assertStillMatches` incl. cash rules and the custody cap → `NO_LONGER_MATCHES` / `CUSTODY_CAP_REACHED`; **OP-16** time guard.
6. **Quote** as §5.1 step 10 (no `expectedPricePaise`: the traveler's "You earn ₹X" comes from the same quote; a changed price is shown on the booking).
7. Insert OFFERED, initiator TRAVELER, `request_expires_at = min(now + CFG-OFFER-TTL, departure(A) − CFG-BOOKING-CUTOFF)`, `short_halt_ack = false` (the sender acknowledges at accept); state event `OFFERED`; outbox `marketplace.booking.offered` ✓.

### 5.3 Reject and decline (`POST /bookings/{id}/reject`)

The receiving party only: the traveler for REQUESTED, the sender for OFFERED (else `NOT_FOUND` for a non-party, `FORBIDDEN` for the initiator). Locks shipment → booking. Status must be REQUESTED/OFFERED (else `STATE_CONFLICT`); past `request_expires_at` → `REQUEST_EXPIRED` (the sweeper may not have run). → REJECTED; state event `REJECTED` / `DECLINED`; outbox `marketplace.booking.rejected` (new, **OP-23**). No penalty (BOOK-002). No account check (ending a pending booking is not a new action).

### 5.4 Withdraw (`POST /bookings/{id}/withdraw`)

The initiator only. REQUESTED (sender) → CANCELLED_BY_SENDER (`SENDER_WITHDREW`); OFFERED (traveler) → CANCELLED_BY_TRAVELER (`OFFER_WITHDRAWN`), no reliability mark (BOOK-006, BOOK-008 5). Any other status → `CANCEL_NOT_ALLOWED` ✓ (`currentStatus`) (arch §9.5). Locks shipment → booking. Outbox `marketplace.booking.cancelled` ✓. No account check.

---

## 6. Accept (P4-04; BOOK-002, BOOK-008 4, WF-A; arch §7.3)

### 6.1 Order of checks (one transaction; whole transaction rolls back on any failure, arch §7.3)

`POST /bookings/{id}/accept`, body `{ shortHaltAck?: boolean }`. The route serves SUSPENDED accounts to the use case (**OP-4**). Actor = traveler for REQUESTED, sender for OFFERED (else `FORBIDDEN`; non-party `NOT_FOUND`).

1. Idempotency insert + `SAVEPOINT idem` (kernel).
2. Read the booking without a lock (ids, status, payment method, stops).
3. **Switches, direct re-read** (`switches.requireOnTx`, arch §7.7): `SWITCH-NEW-BOOKINGS`, `SWITCH-MODE-<trip mode>`, `SWITCH-PAY-<booking method>`, `SWITCH-CITY-PAIR` → `SERVICE_PAUSED` (P4-04).
4. Lock both users FOR SHARE in one `lockSet` (rank 1, ascending id).
   1. **Dues** — sender has unpaid dues → `DUES_BLOCKED` (checked first for a sender actor, arch §7.3; for a traveler actor see **OP-24**).
   2. **Account** — `requireActive` for the actor, then the other party → `ACCOUNT_RESTRICTED` / `ACCOUNT_SUSPENDED` (BOOK-002 "traveler became suspended", BOOK-008 AC 2).
   3. **KYC** — both VERIFIED, actor first → `KYC_REQUIRED` with `kycStatus` and `party: 'SELF' | 'OTHER'` (App Flow §9 shows different text for the other party; **OP-24**).
5. Lock `trv_traveler_profile` (rank 2; serialises one traveler's accepts, arch §7.3).
   1. **Cash** (CASH_PICKUP, COD): `cash_allowed` and not throttled (**OP-10**) → `NO_LONGER_MATCHES`.
   2. **Custody cap**: `bkg_v_traveler_exposure.exposure_paise + declared_value ≤ cap(tier)` → `CUSTODY_CAP_REACHED` (BOOK-002 AC 5). AAP counts, so payment never re-checks it.
6. Lock shipment (rank 3): OPEN, else `ALREADY_BOOKED` when LOCKED/IN_DELIVERY/CLOSED, `STATE_CONFLICT` otherwise (DRAFT after a withdraw has already cancelled the booking).
7. Lock every REQUESTED/OFFERED booking of the shipment (rank 4, ascending id). This booking: CANCELLED_BY_SYSTEM (`ANOTHER_ACCEPTED`) → `ALREADY_BOOKED` ("This parcel was just booked", BR-07); EXPIRED or `request_expires_at ≤ now` → `REQUEST_EXPIRED`; any other status ≠ REQUESTED/OFFERED → `STATE_CONFLICT`.
8. Lock trip FOR SHARE (rank 6): PUBLISHED, else `NO_LONGER_MATCHES`.
9. `assertStillMatches` on the locked rows → `NO_LONGER_MATCHES` (BOOK-002; a delay that moved `arrival(B)` out of the window is caught here).
10. **Time guard** (PD-01, BR-26): `departure(A)` = earlier of scheduled and latest estimate; online `departure − now ≥ CFG-PAY-WINDOW + CFG-BOOKING-CUTOFF`, cash `≥ CFG-BOOKING-CUTOFF` → `JOURNEY_TOO_SOON` (BOOK-002 AC 2, AC 3).
11. **Short halt** — OFFERED with a short-halt leg: `shortHaltAck !== true` → `SHORT_HALT_NOT_ACKNOWLEDGED`; on success store `short_halt_ack = true` (PD-24; BOOK-008 4).
12. **Quote** — the booking's `quote_id` and copied amounts; never re-priced, whatever the price table now says (PD-15, PRICE-003).
13. **Capacity** — `network.capacity.reserve(tripId, sizeClass, weightG)` (rank 7: weight then capacity) → `CAPACITY_UNAVAILABLE` ✓ (BOOK-002 AC 4, BR-07).
14. **Transitions**: this booking → ACCEPTED_AWAITING_PAYMENT with `payment_due_at = now + CFG-PAY-WINDOW` (online) or CONFIRMED with `confirmed_at = now` (cash); `accepted_at = now`; every other locked REQUESTED/OFFERED booking of the shipment → CANCELLED_BY_SYSTEM (`ANOTHER_ACCEPTED`) (BR-25, D-05, BOOK-008 AC 3); `shipments.lock(shipmentId)` (OPEN → LOCKED).
15. **Cash**: `custody.createDelivery({ bookingId, …, pickupStopId, deliveryStopId })` → `{ deliveryId }`, then `delivery_id` is set in the same transaction (v1.3, P6-02; custody spec §4.1, OP-1). Online capture confirms the same way (`marketplace.confirm-on-capture`).
16. State events; outbox `marketplace.booking.accepted` ✓ and, for cash, `marketplace.booking.confirmed` ✓; one `marketplace.booking.cancelled` per other booking. COMMIT. `200` booking.

The partial UNIQUE "one live booking per shipment" (BOOK-007, arch §11.4) is the backstop if the order above were ever bypassed. Two concurrent accepts for one parcel serialise on the shipment lock: the second sees LOCKED (or its booking already `ANOTHER_ACCEPTED`) → `ALREADY_BOOKED` (BOOK-002 AC 1; P4 exit).

### 6.2 Error precedence summary

`SERVICE_PAUSED` → `DUES_BLOCKED` → `ACCOUNT_RESTRICTED` / `ACCOUNT_SUSPENDED` → `KYC_REQUIRED` → `NO_LONGER_MATCHES` (cash) / `CUSTODY_CAP_REACHED` → `ALREADY_BOOKED` / `STATE_CONFLICT` → `REQUEST_EXPIRED` → `NO_LONGER_MATCHES` → `JOURNEY_TOO_SOON` → `SHORT_HALT_NOT_ACKNOWLEDGED` → `CAPACITY_UNAVAILABLE`. The order follows the lock order of arch §7.2/§7.3; arch §7.3 puts the switch re-read first and dues first among the account checks (**OP-3** asks to record this order).

### 6.3 Online bookings in P4

AAP bookings cannot be paid in P4 (no `POST /bookings/{id}/payments`, no `sweep-payment-due`; both P5-04). They stay AAP until the sender cancels, the traveler withdraws (§7), a restriction cancels them (§12) or P5 ships. They hold capacity and count toward the custody cap meanwhile (**OP-25**).

### 6.4 Booking `config_snapshot`

`{ commissionBp, gstBp, quoteConfigVersion, payWindowMinutes, bookingCutoffHours }` taken from the quote and `config.snapshot` at request/offer creation; the money and cancellation values that arch §8.8 reads "from the booking's config snapshot" (fees, refund %, shares) are added by P5/P7 when those keys get values (they are TBD today; **OP-26**). No personal data.

---

## 7. Cancel while awaiting payment (P4-08, PD-17; BOOK-005, BOOK-006; arch §8.8 AAP rows)

`POST /bookings/{id}/cancel` (arch §9.5; App Flow §4 uses it for the AAP "Cancel" and "Withdraw" buttons). In P4 only from ACCEPTED_AWAITING_PAYMENT; CONFIRMED → `CANCEL_NOT_ALLOWED` until P7-02 (the stub answer; **OP-15**). v1.5 (P6-04, custody spec §7.1, OP-10): a CONFIRMED booking inside its PICKUP stage's sync window `[window_starts_at, sync_due_at)` → the cancel is held (`SENDER_CANCEL` / `TRAVELER_CANCEL`) and answered `202 PENDING_SYNC`; before the window and at or after the deadline still `CANCEL_NOT_ALLOWED` until P7-02. Locks shipment → booking → trip_weight → trip_capacity.

| Actor | Booking → | Effects | Mark |
|---|---|---|---|
| Sender (**OP-14**) | CANCELLED_BY_SENDER (`SENDER_WITHDREW`) | `capacity.release`; `shipments.unlock(shipmentId, 'BOOKING_CANCELLED')` (LOCKED → OPEN, MATCH-004); "any later capture refunded" is P5 | — |
| Traveler | CANCELLED_BY_TRAVELER (`TRAVELER_CANCELLED`) | as above | insert `rep_reliability_mark` (`WITHDREW_AWAITING_PAYMENT`) in the same transaction and emit `marketplace.reliability.mark_recorded` (own event, §8.1, **OP-20**) |

Outbox `marketplace.booking.cancelled` ✓ (`fromStatus` AAP). The parcel is OPEN again and shows fresh results (MATCH-004). No account check (a restricted party may still cancel).

---

## 8. Reliability marks and threshold (P4-08a; RATE-002, BOOK-006; arch §8.3, §6.3 row 13)

### 8.1 Trigger

Every flow that inserts a `rep_reliability_mark` (P4: §7; P6/P7: no-show, traveler cancel, traveler-caused miss) emits `marketplace.reliability.mark_recorded { markId, travelerId }` in the same transaction. Handler `marketplace.check-reliability` runs in its **own** transaction after the mark commits, as arch §8.3 and §7.2 require (`idn_user` ranks before the booking, so it cannot run inside the cancel transaction).

### 8.2 Check

1. Count the traveler's marks with `voided_at IS NULL AND created_at > now − CFG-RELIABILITY-WINDOW-DAYS` (the partial index of §2.1).
2. Count ≥ `CFG-RELIABILITY-SUSPEND-THRESHOLD` → `access.restrict(travelerId, 'RELIABILITY', SYSTEM, note = 'marks:<count>')` ✓.
3. If it returned `opened: true` → emit `marketplace.reliability.threshold_reached { travelerId, restrictionId, markCount }` ✓ (payload **OP-23**). `opened: false` (a `RELIABILITY` row is already open) → nothing (arch §8.3 "no RELIABILITY row already open"). Idempotent on redelivery (kernel `plt_processed_event`; `restrict` is a no-op on an open row).
4. The ACTIVE → RESTRICTED change emits `access.user.restricted` (reason `RELIABILITY`), which runs the cascade (§12) and comms' "account restricted" message. A traveler already RESTRICTED for another reason gets the row only (access spec §10).

### 8.3 Backoffice subscriber (change proposal to the backoffice specification, **OP-21**)

Handler `backoffice.open-review-item-reliability-review` on `marketplace.reliability.threshold_reached`: inserts `ops_review_item` type `RELIABILITY_REVIEW` ✓, `user_id = travelerId`, `source_event_id = event id`, `sla_due_at = created_at + REVIEW_ITEM_SLA.RELIABILITY_REVIEW` [PROPOSED 24 h], `ON CONFLICT DO NOTHING`, with a partial UNIQUE `(type, user_id) WHERE status IN ('OPEN','IN_PROGRESS') AND type = 'RELIABILITY_REVIEW'` (one open review per traveler, like route items per trip). Migration (P4-08a): `user_id` column + FK + index, type CHECK widened, CHECK `type <> 'RELIABILITY_REVIEW' OR user_id IS NOT NULL`. The decision (lift, keep, suspend) is P9-02.

---

## 9. Trip and parcel changes (P4-11; TRIP-003, TRIP-004, SHIP-004, SHIP-006; arch §7.2)

The HTTP routes below keep their paths but their controllers move from network/shipments to marketplace, because network (L3) and shipments (L4) cannot call marketplace (L6) (**OP-27**). Each runs one transaction in the arch §7.2 order "Trip edit, cancel, withdraw" or "Withdraw parcel / cancel parcel", reading affected booking ids first without a lock, then locking and re-verifying (retry ≤ 3 on change).

### 9.1 Trip edit (`PATCH /trips/{id}`)

1. Outside the transaction: `network.trips.prepareEdit(tripId, patch)` (route distance, network spec §4.4).
2. Transaction: user(traveler, share) → shipments of the trip's REQUESTED/OFFERED bookings → those bookings → trip FOR UPDATE.
3. `hasLiveBooking` = any booking of the trip in ACCEPTED_AWAITING_PAYMENT, CONFIRMED, IN_FULFILMENT (TRIP-003).
4. `network.trips.edit(tripId, patch, { actor, hasLiveBooking })` ✓ → `{ material }` (`TRIP_LOCKED` ✓ from network when not allowed).
5. `material` → every REQUESTED/OFFERED booking of the trip → CANCELLED_BY_SYSTEM (`TRIP_CHANGED`) (TRIP-003, PD-16). Harmless edits leave them.

### 9.2 Trip cancel (`POST /trips/{id}/cancel`)

Body as network spec §4.6. Transaction: user(share) → shipments → bookings → trip FOR UPDATE. Any booking of the trip in ACCEPTED_AWAITING_PAYMENT or CONFIRMED → `CANCEL_NOT_ALLOWED` until P7-02 (**OP-15**: the traveler withdraws AAP bookings first, §7; CONFIRMED needs P7). Else REQUESTED/OFFERED → CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`) (TRIP-004 step 2), then `network.trips.cancel(tripId, reason, actor)` ✓.

### 9.3 Parcel withdraw and cancel (`POST /shipments/{id}/withdraw`, `/cancel`)

Transaction: shipment FOR UPDATE → its REQUESTED/OFFERED bookings → CANCELLED_BY_SYSTEM (`PARCEL_WITHDRAWN` / `PARCEL_CANCELLED`) → `shipments.withdraw` / `shipments.cancel` ✓ (which refuse a LOCKED parcel: `STATE_CONFLICT` / `CANCEL_NOT_ALLOWED`, SHIP-004 "cancel the booking first"). Parcel expiry is §10.2.

All cancellations emit `marketplace.booking.cancelled` ✓; the counterpart is notified (§16).

---

## 10. Sweepers (P4-05; arch §7.6, Plan §5)

All use the kernel `sweep` (leases in `plt_sweep_lease`; due ids through the owning module's `listDue…`; one use-case transaction per id; re-check, do nothing if no longer due).

### 10.1 `marketplace.sweep-requests` (every 1 min)

Due: `bkg_booking` REQUESTED/OFFERED with `request_expires_at ≤ now` (own index). Work: shipment → booking; still due → EXPIRED; state event `EXPIRED`; outbox `marketplace.booking.expired` (new, **OP-23**) (BOOK-004).

### 10.2 `marketplace.sweep-shipment-expiry` (every 5 min)

Due: `shipments.listDueExpire(now)` ✓. Work: shipment → its REQUESTED/OFFERED bookings → CANCELLED_BY_SYSTEM (`PARCEL_EXPIRED`) → `shipments.expire(id)` ✓ (SHIP-005). Outbox `marketplace.booking.cancelled` per booking and `marketplace.shipment.expired` (new, **OP-23**) for the sender's "parcel expired" message (SHIP-005 "the sender is notified"; shipments emits no event for expiry).

### 10.3 `marketplace.sweep-trip-progress` (every 5 min)

| Due list | Decision | Command |
|---|---|---|
| `network.trips.listDueStart(now)` ✓ (PUBLISHED/WITHDRAWN with `first_departure_at ≤ now`) | trip has a live booking (AAP, CONFIRMED, IN_FULFILMENT) or an accepted return leg (none before P7) → start; else expire | `trips.start` / `trips.expire` ✓ (TRIP-006) |
| `network.trips.listDueExpire(now)` ✓ PENDING_VERIFICATION entries | always expire (network OP-9) | `trips.expire` |
| IN_PROGRESS with `last_arrival_at ≤ now` (new read `trips.listDueComplete`, **OP-7**) | `custody.tripDeliveriesTerminal(tripId, liveBookingIds)` true → complete; else stay (never by timer, BR-11) | `trips.complete` ✓ |

Locks: trip FOR UPDATE only (arch §7.2); bookings are read without a lock — no accept can race a departure because accept requires `departure(A) ≥ now + CFG-BOOKING-CUTOFF` (§6.1 step 10). **Since P6-02 (v1.3)** `custody.tripDeliveriesTerminal` is true only when every live booking's delivery is terminal (custody spec §4.6). **Stub until then (Plan P4-05):** it returned `false` whenever `liveBookingIds` (the trip's AAP, CONFIRMED and IN_FULFILMENT bookings) is non-empty and `true` otherwise, so trips with such bookings stay IN_PROGRESS and trips without complete (**OP-25** on AAP). A due IN_PROGRESS trip is re-checked every run until it completes.

---

## 11. Match alerts (P4-06; MATCH-005, PD-23; arch §8.3)

| Trigger | Handler (**OP-28** on names) | Finds | Alert to |
|---|---|---|---|
| `network.trip.published` ✓, `network.trip.capacity_increased` ✓ | `marketplace.alert-senders-on-published`, `marketplace.alert-senders-on-capacity` (one handler name per event, platform spec §5.3) | OPEN parcels the trip matches (§4.1 from the trip's side, reverse query) | each parcel's sender, direction `TO_SENDER` |
| `shipments.shipment.published` ✓ | `marketplace.alert-travelers` | PUBLISHED trips matching the parcel (§4.1) | each trip's traveler, direction `TO_TRAVELER` |

For each (shipment, trip) pair with at least one matching leg, in the handler's transaction:

1. Per user, `pg_advisory_xact_lock(hashtext('match-alert:' || user_id))` (serialises the cap count across handlers).
2. Rows in `mtc_alert_log` for the user with `sent_on = today (IST)` ≥ `CFG-MATCH-ALERT-MAX-PER-DAY` → skip, no row (MATCH-005 AC 2: the match stays visible in the app; a later event may alert the pair once the cap allows).
3. `INSERT … ON CONFLICT (shipment_id, trip_id, direction) DO NOTHING` — at most once per pair and direction ever (arch §11.4).
4. Inserted → outbox `marketplace.match_alert.created ✓ { alertId, userId, shipmentId, tripId, direction }`; comms sends it (§16). Comms needs nothing about the cap (comms spec §1.2).

Switches: alerts are not sent for legs that the switches of §4.3 would hide. A restored trip (`network.trip.published` from `trips.restore`) alerts only pairs not alerted before. Alerts never carry recipient details or codes (MATCH-005).

---

## 12. Restriction cascade and resume publish (P4-07; AUTH-005, KYC-003, PD-26; arch §8.1)

### 12.1 Triggers

| Event ✓ | Handler | Runs |
|---|---|---|
| `access.user.restricted` (any reason) | `marketplace.cascade-restricted` | cascade |
| `access.user.suspended` | `marketplace.cascade-suspended` | cascade |
| `access.kyc.reverify_required` | `marketplace.cascade-reverify` | cascade |
| `access.user.reinstated` | `marketplace.resume-reinstated` | resume (only when `status = 'ACTIVE'`) |
| `access.kyc.verified` | `marketplace.resume-kyc-verified` | resume |

Access emits these only on a change of account or KYC status, so a second open reason does not re-run the cascade (arch §8.1, access spec §10). A `DUES` auto-lift (P5-07a) arrives as `access.user.reinstated` like any other.

### 12.2 Cascade

The trigger handler enumerates the user's aggregates in its transaction and emits one own event `marketplace.cascade.item_due { userId, trigger, kind, aggregateId }` per aggregate (new, **OP-29**); handler `marketplace.cascade-item` processes each in its own transaction ("one marketplace handler then, per affected aggregate in its own transaction", arch §8.1). Order of the kinds (**OP-30**):

1. **AAP bookings** where the user is a party → CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`), `capacity.release`, `shipments.unlock` (AUTH-005 AC 6; "any later capture is refunded automatically" from P5).
2. **PUBLISHED trips** of the user → their REQUESTED/OFFERED bookings → CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`), then `network.trips.withdraw(tripId, cause)` ✓ (cause = the restriction reason, `SUSPENDED` or `KYC_REVERIFY`; network spec §2.4 `WITHDRAWN:<…>`).
3. **OPEN shipments** of the user → their REQUESTED/OFFERED bookings → CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`, AUTH-005), then `shipments.unpublish(id, cause)` ✓ (OPEN → DRAFT).
4. **CONFIRMED and IN_FULFILMENT bookings** where the user is a party → `ops_attention = 'CUSTODY_RESOLUTION'` (conditional on NULL), state event `OPS_ATTENTION:CUSTODY_RESOLUTION`, outbox `marketplace.booking.custody_resolution_required` ✓ (trust opens the case from P8; comms tells the other party, AUTH-005 AC 1). **Never cancelled** (AUTH-005, arch §7.1). (v1.4, custody specification OP-4) Not for trigger `DUES`: a dues restriction leaves live bookings unflagged (the traveler may still pick up bookings CONFIRMED before the restriction opened, arch §8.1); steps 1–3 and the blocks on new requests, offers and publish still apply.

Each item re-reads its row under lock; if its state changed since enumeration it is handled by the rule for its new state (arch §8.1) or skipped. (v1.1) `trigger` is the restriction reason (`DUES`, `RELIABILITY`, `RISK`, `STAFF`), `SUSPENDED` or `KYC_REVERIFY` (`CASCADE_TRIGGERS`); `kind` is `AAP_BOOKING`, `TRIP`, `SHIPMENT` or `LIVE_BOOKING` (`CASCADE_KINDS`). In step 1, when the user is the sender, the parcel unlocked by the cancel goes on to DRAFT (`shipments.unpublish`) in the same transaction: it was LOCKED at enumeration, so step 3 did not list it (OP-30). The trigger handler and each item first take the user FOR SHARE and do nothing when the user may publish again (account ACTIVE and KYC VERIFIED), so a cascade that arrives after a reinstatement or re-verification withdraws nothing. Enumeration needs list reads from network and shipments (**OP-6**, **OP-7**). Redelivery is idempotent: the trigger handler by `plt_processed_event`, each item by its state check.

### 12.3 Resume publish

For `access.user.reinstated` with `status = 'ACTIVE'` and for `access.kyc.verified`: one transaction per WITHDRAWN trip of the user (network list read, **OP-7**): user FOR SHARE; account ACTIVE **and** KYC VERIFIED **and** `first_departure_at > now` → `network.trips.restore(tripId)` ✓ (WITHDRAWN → PUBLISHED; network emits `network.trip.published`, so senders are alerted, §11); otherwise the trip stays WITHDRAWN (Plan P4-07). Shipments moved to DRAFT stay DRAFT; the sender republishes (Plan P4-07). Each trip is restored at most once per WITHDRAWN period (state check). (v1.1) The handler restores all the user's eligible trips in its one transaction (user FOR SHARE, then each trip in ascending id; same rank), so a single kernel handler suffices: a user has few trips and every restore is state-checked.

---

## 13. Endpoints (`app.<domain>/api/v1`)

### 13.1 Table

"Idem." = `Idempotency-Key` required. Every mutation takes the kernel write limit (`WRITE_RATE_LIMIT` ✓). Not a party / not own → `NOT_FOUND` (arch §9.1). Account-status guard (access spec §11.3): default (SUSPENDED → `ACCOUNT_SUSPENDED`) unless stated.

| Method + path | Actor | PRD | Request → response | Rate limit | Idem. | Errors |
|---|---|---|---|---|---|---|
| GET /shipments/{id}/matches | sender (own) | MATCH-001 … 003, PD-50 | `?sort=arrival\|rating\|price&cursor=&resultKey=` → §4.4 | `MATCH_RATE_LIMIT` [PROPOSED 60/min/user] | — | SERVICE_PAUSED, NOT_FOUND, VALIDATION_FAILED, RATE_LIMITED |
| GET /trips/{id}/open-parcels | traveler (own) | MATCH-006 | `?cursor=&resultKey=` → §4.4 | `MATCH_RATE_LIMIT` | — | SERVICE_PAUSED, NOT_FOUND, VALIDATION_FAILED, RATE_LIMITED |
| POST /bookings | sender; serves SUSPENDED (**OP-4**) | BOOK-001 | §5.1 → `201` booking | write | yes | DUES_BLOCKED, ACCOUNT_RESTRICTED, ACCOUNT_SUSPENDED, KYC_REQUIRED, SERVICE_PAUSED, MAX_REQUESTS_REACHED, NO_LONGER_MATCHES, SHORT_HALT_NOT_ACKNOWLEDGED, QUOTE_UNAVAILABLE, STATE_CONFLICT, NOT_FOUND, VALIDATION_FAILED (+ JOURNEY_TOO_SOON if **OP-16**) |
| POST /trips/{id}/offers | traveler (own) | BOOK-008 | §5.2 → `201` booking | write | yes | ACCOUNT_RESTRICTED, ACCOUNT_SUSPENDED, KYC_REQUIRED, SERVICE_PAUSED, OFFER_LIMIT_REACHED, NO_LONGER_MATCHES, CUSTODY_CAP_REACHED, QUOTE_UNAVAILABLE, STATE_CONFLICT, NOT_FOUND, VALIDATION_FAILED (+ JOURNEY_TOO_SOON if **OP-16**) |
| POST /bookings/{id}/accept | receiving party; serves SUSPENDED (**OP-4**) | BOOK-002, BOOK-008 | `{ shortHaltAck? }` → `200` booking | write | yes | §6.2 list (arch §7.3 codes), FORBIDDEN, NOT_FOUND |
| POST /bookings/{id}/reject | receiving party | BOOK-002, BOOK-008 | — → `200` booking | write | yes | STATE_CONFLICT, REQUEST_EXPIRED, FORBIDDEN, NOT_FOUND |
| POST /bookings/{id}/withdraw | initiator | BOOK-001, BOOK-008, arch §8.8 | — → `200` booking | write | yes | CANCEL_NOT_ALLOWED, FORBIDDEN, NOT_FOUND |
| POST /bookings/{id}/cancel | party | BOOK-005, BOOK-006, PD-17 | `{ reason? }` → `200` booking (P4: AAP only); v1.5: CONFIRMED inside the pickup sync window → `202 PENDING_SYNC` (custody spec §7.1, §15) | write | yes | CANCEL_NOT_ALLOWED, NOT_FOUND |
| POST /bookings/{id}/payments (P5-04, money spec §6.1, money OP-3) | sender; serves SUSPENDED (no account or switch check, BR-44) | PAY-001 | no body → `201` new attempt / `200` the open one: `{ attemptId, status, amountPaise, expiresAt, checkout: { kind: 'REDIRECT', url } }` | write + `CHECKOUT_RATE_LIMIT` [PROPOSED 10 per booking per hour] | yes (the chosen 200/201 is stored and replayed) | PAYMENT_WINDOW_CLOSED, PAYMENT_UNAVAILABLE (503, `retryAfterSeconds`), STATE_CONFLICT, NOT_FOUND, RATE_LIMITED |
| GET /bookings | party (any status incl. SUSPENDED, App Flow §3.3) | BOOK-* | `?role=SENDER\|TRAVELER&status=&shipmentId=&tripId=&cursor=` → `{ items[], nextCursor }` (§13.2) | — | — | VALIDATION_FAILED |
| GET /bookings/{id} | party (incl. SUSPENDED) | BOOK-* | → §13.2 | — | — | NOT_FOUND |
| PATCH /trips/{id}; POST /trips/{id}/cancel | traveler (own) | TRIP-003, TRIP-004 | as network spec §10.1; controller in marketplace (§9, **OP-27**) | write | yes | as network spec + CANCEL_NOT_ALLOWED (§9.2) |
| POST /shipments/{id}/withdraw; POST /shipments/{id}/cancel | sender (own) | SHIP-004, SHIP-006 | as shipments spec §9; controller in marketplace | write | yes | as shipments spec |

The `role`, `status`, `shipmentId` and `tripId` filters on `GET /bookings` serve `/parcels/:id/offers`, `/parcels/:id` "live requests and offers" and `/trips/:id` "requests and bookings" (App Flow §5.1, §6.3) without new paths.

### 13.2 Booking body

`{ id, shortCode, status, deliveryId, cancelReason, initiator, viewerRole, paymentMethod, requestExpiresAt, paymentDueAt, acceptedAt, confirmedAt, opsAttention, shortHaltAck, parcel: { id, sizeClass, weightG, categoryName, description, fragile, declaredValuePaise, originCityId, destinationCityId, windowStart, windowEnd }, trip: { id, mode, pickupStop, deliveryStop (place, times, haltMinutes), shortHalt }, pricePaise (sender only) | earningPaise (traveler only), counterpart: { firstName, lastNameInitial, kycVerified, ratingAvg, ratingCount }, timeline: [{ status, cause, at }] (from `bkg_state_event`, actor ids removed), allowedActions[], payment: { latestAttempt: { status, expiresAt } | null, refunds: [{ kind, amountPaise, status }] } }` (`payment` from P5-04, money OP-15, from `MoneyCheckout.summaryForBookings`; the traveler gets `refunds: []`, the amounts being the sender's money, BR-27). Never PNR, coach, seat, phone, full name or recipient data (BR-27, schema §2); the response scan of network T-TRP-02 is re-run on every marketplace route (**T-PRV-01**). `allowedActions` drives the App Flow §4 buttons (e.g. `ACCEPT`, `REJECT`, `WITHDRAW`, `CANCEL`).

(v1.7, P6-09) `deliveryId` is the booking's delivery (`bkg_booking.delivery_id`), `null` until the booking is CONFIRMED; the booking page links to the handover screens with it (custody specification §12.2).

---

## 14. Error codes

New codes need an architecture §9.1 row with a status (as network OP-1 and shipments OP-7 did) and an entry in `packages/contracts/src/errors.ts` (**OP-2**). All are named in architecture §7.3 / §9.5, PRD and App Flow §9 but have no status and are not in code.

| Code | Status (**OP-2**) | Raised by | `extra` |
|---|---|---|---|
| `MAX_REQUESTS_REACHED` (new in code) | 409 | request | `max` |
| `OFFER_LIMIT_REACHED` (new in code) | 409 | offer | `max` |
| `SHORT_HALT_NOT_ACKNOWLEDGED` (new in code) | 400, field path `shortHaltAck` | request, accept of an offer | — |
| `NO_LONGER_MATCHES` (new in code) | 409 | request, offer, accept | `reason` (`PRICE_CHANGED`, `RULE`) (**OP-13**) |
| `ALREADY_BOOKED` (new in code) | 409 | accept | — |
| `JOURNEY_TOO_SOON` (new in code) | 409 | accept (request, offer if **OP-16**) | — |
| `CUSTODY_CAP_REACHED` (new in code) | 409 | accept, offer | — |
| `REQUEST_EXPIRED` (new in code) | 409 | accept, reject | — |
| `DUES_BLOCKED` ✓, `KYC_REQUIRED` ✓, `CANCEL_NOT_ALLOWED` ✓, `CAPACITY_UNAVAILABLE` ✓, `QUOTE_UNAVAILABLE` ✓, `ACCOUNT_RESTRICTED` ✓, `ACCOUNT_SUSPENDED` ✓, `STATE_CONFLICT` ✓, `SERVICE_PAUSED` ✓ | as `errors.ts` | as above | as there; `KYC_REQUIRED` adds `party` (**OP-24**); `STATE_CONFLICT` adds `bookingId` (**OP-13**) |

---

## 15. Events, handlers, jobs

### 15.1 Emitted

Payloads are ids and non-personal facts (arch §7.5); every schema passes T-EVT-01. Common booking payload `B` = `{ bookingId, shipmentId, tripId, senderId, travelerId, initiator, status }`.

| Event | When | Payload | Subscribers |
|---|---|---|---|
| `marketplace.booking.requested` ✓ / `.offered` ✓ | §5.1 / §5.2 | `B` | comms |
| `marketplace.booking.accepted` ✓ | §6 | `B + { paymentMethod, paymentDueAt? }` | comms |
| `marketplace.booking.confirmed` ✓ | cash accept (P4); capture (P5) | `B + { paymentMethod }` | comms (recipient link from P6) |
| `marketplace.booking.cancelled` ✓ | every → CANCELLED_* | `B + { fromStatus, cancelReason }` | comms |
| `marketplace.booking.rejected`, `.expired` (new, **OP-23**) | §5.3, §10.1; `.expired` also `sweep-payment-due` (P5-04) | `B`; a payment expiry adds `fromStatus` with `status: PAYMENT_EXPIRED` (money OP-11) | comms (`BOOKING_EXPIRED` to the initiator; `BOOKING_PAYMENT_EXPIRED` to both parties) |
| `marketplace.booking.custody_resolution_required` ✓ | §12.2 step 4 | `B + { userId, trigger }` (v1.1: `B` added so comms can address the other party without reading bookings) | trust (P8), comms |
| `marketplace.match_alert.created` ✓ | §11 | `{ alertId, userId, shipmentId, tripId, direction }` | comms |
| `marketplace.reliability.threshold_reached` ✓ | §8.2 | `{ travelerId, restrictionId, markCount }` | backoffice (§8.3); comms not needed (access already notifies, **OP-21**) |
| `marketplace.shipment.expired` (new, **OP-23**) | §10.2 | `{ shipmentId, senderId }` | comms |
| `marketplace.reliability.mark_recorded` (new, own) | §7, later mark flows | `{ markId, travelerId }` | marketplace (`check-reliability`) |
| `marketplace.cascade.item_due` (new, own) | §12.2 | `{ userId, trigger, kind, aggregateId }` | marketplace (`cascade-item`) |

### 15.2 Handlers and sweepers

| Name | Kind | Trigger | Section |
|---|---|---|---|
| `marketplace.alert-senders-on-published`, `marketplace.alert-senders-on-capacity` | handlers | `network.trip.published`, `network.trip.capacity_increased` | §11 |
| `marketplace.alert-travelers` | handler | `shipments.shipment.published` | §11 |
| `marketplace.cascade-restricted` / `-suspended` / `-reverify`; `marketplace.cascade-item` | handlers | §12.1; own event | §12.2 |
| `marketplace.resume-reinstated`, `marketplace.resume-kyc-verified` | handlers | §12.1 | §12.3 |
| `marketplace.check-reliability` | handler | own event | §8 |
| `marketplace.sweep-requests` (1 min), `marketplace.sweep-shipment-expiry` (5 min), `marketplace.sweep-trip-progress` (5 min) | sweepers ✓ (Plan §5) | cron + `sweep` | §10 |
| `marketplace.confirm-on-capture` (P5-04) | handler | `money.attempt.captured` | money spec §6.3 |
| `marketplace.sweep-payment-due` (1 min; P5-04) | sweeper; a deferred id's lease is released (kernel `sweep.release`) | `bkg_booking.payment_due_at` | money spec §6.4 |

---

## 16. Notifications (comms templates; comms spec §3.4 procedure)

NOTIF-001 rows whose transitions P4 creates. Plan P4 names only match alerts (P4-06); without the others the staff testers of the P4 exit see no booking messages (**OP-31**). Each needs a contracts registry entry, a seed migration (`WHATSAPP`, `IN_APP` × `en`, `hi`; Hindi only from a native speaker), a Meta UTILITY template submitted before the phase (long-lead), and a comms catalogue entry. Params are ids only (no `name`, `phone`, `code`… words).

| Event | Template (new) | To | Deep link (App Flow §10) |
|---|---|---|---|
| `match_alert.created` `TO_SENDER` | `MATCH_TRIP_FOR_PARCEL` | sender | `/parcels/:id/matches` |
| `match_alert.created` `TO_TRAVELER` | `MATCH_PARCEL_FOR_TRIP` | traveler | `/trips/:id/open-parcels` |
| `booking.requested` | `BOOKING_REQUESTED` | traveler | `/bookings/:id` |
| `booking.offered` | `BOOKING_OFFERED` | sender | `/bookings/:id` |
| `booking.accepted` | `BOOKING_ACCEPTED` | initiator | `/bookings/:id` (payment-due message and `/bookings/:id/pay` from P5) |
| `booking.rejected` / `.expired` | `BOOKING_REJECTED` / `BOOKING_EXPIRED` | initiator | `/bookings/:id` |
| `booking.confirmed` (cash) | `BOOKING_CONFIRMED` | sender, traveler (recipient from P6) | `/bookings/:id` |
| `booking.cancelled` | `BOOKING_CANCELLED` | the party that did not cancel (both for system causes, except `ANOTHER_ACCEPTED`: initiator only) | `/bookings/:id` |
| `shipment.expired` | `PARCEL_EXPIRED` | sender | `/parcels/:id` (App Flow §10 has no row, **OP-32**) |
| `booking.custody_resolution_required` | `BOOKING_OPS_ATTENTION` | the other party | `/bookings/:id` (App Flow §10 has no row, **OP-32**) |

---

## 17. Privacy

- No personal data is stored by marketplace: booking amounts, ids and snapshots only; `mtc_alert_log`, `rep_*` hold ids and scores. Public identity (first name, initial, KYC badge) is read from access per request (`getPublicIdentity`, batch **OP-9**) and never stored or logged.
- Never returned to the other party: PNR, coach, seat (custody reveals the seat from P6), phone, full name, recipient name or phone (BR-27, schema §2). Logs and events carry ids only (arch §10.3). Retention: bookings are financial records (schema §10, kept); `deletionBlockers(userId)` for backoffice (P9) returns live bookings (REQUESTED … IN_FULFILMENT) — contract provided in P4, used in P9.

---

## 18. Contracts

### 18.1 Offered (`modules/marketplace/contracts`)

| Contract | Kind | First caller |
|---|---|---|
| `bookings.getFacts(id)`; `bookings.listLiveForUser(userId)` | read | trust P8, backoffice P9 |
| `reputation.list(userIds, now)` → `{ userId, ratingAvg, ratingCount, marksInWindow }` | read | marketplace, backoffice |
| (v1.6) `MarketplaceMonitor.bookingFacts(bookingIds)` → `{ bookingId, shortCode, paymentMethod, status }` per booking; `listPendingReports(bookingIds, { pendingOnly = true })` → `{ id, bookingId, stage, type, status, reporterActorType, reportedAt, applyAt }[]` (custody §13 `pendingReports.listForMonitor`); one query each | read | backoffice P6-09a |
| `bookings.deletionBlockers(userId)` | read | backoffice P9 |
| `markDisputeOpened/Closed`, `recheckDeferredReversals`, `startReturnPlan` … | command | P7–P8 (named here only for orientation) |

### 18.2 Called (and changes proposed to other modules)

| Module | Existing ✓ | Proposed addition |
|---|---|---|
| access | `requireActive`, `getKycStatus`, `restrict`, `getPublicIdentity`, the five events | `getPublicIdentities(userIds[])` (**OP-9**); route guard serves SUSPENDED for `POST /bookings`, `POST /bookings/{id}/accept` (**OP-4**) |
| money | `hasUnpaidSenderDues` (stub) | `cashThrottled(travelerIds[]) → Set` stub returning ∅ until P5-07 (**OP-10**) |
| network | §1.3 list | `capacity.list(tripIds)`; `trips.listIdsByTraveler(userId, statuses)`; `trips.listDueComplete(now)`; `published_at` in `rte_v_matchable_stop` (**OP-7**, **OP-8**) |
| shipments | §1.3 list | `shp_v_open_shipment` view or `shipments.listOpenByCities(pairs)`; `shipments.listIdsBySender(userId, statuses)`; `getFacts` adds `description`, `categoryName` (**OP-6**) |
| custody | — (module not built) | skeleton: `createDelivery` no-op, `tripDeliveriesTerminal` stub (**OP-11**); real since P6-02 (v1.3): `createDelivery(request)` with `pickupStopId`, `deliveryStopId` returns `{ deliveryId }` (custody spec OP-1) |
| backoffice | review-item framework | `RELIABILITY_REVIEW` subscriber, `user_id`, open-item rule, SLA (**OP-21**) |
| comms | catalogue | §16 templates (**OP-31**) |

### 18.3 Stubs in P4 and who completes them

| Stub | P4 behaviour | Completed by |
|---|---|---|
| `MoneyDues.hasUnpaidSenderDues` ✓ | `false` (tests: fake `true`) | P5-07 |
| `MoneyDues.cashThrottled` (new) | empty set (tests: fake throttles a traveler) | P5-07 (reads `ldg_v_party_dues`) |
| `custody.createDelivery` (new skeleton) | no-op; cash booking CONFIRMED with `delivery_id` NULL | **completed** (P6-02, v1.3): returns `{ deliveryId }`, marketplace sets `delivery_id`; P4/P5 CONFIRMED bookings get theirs from the one-off `marketplace.backfill-deliveries` (custody spec §4.7, **OP-33**; a booking whose pickup departure has passed is listed for ops, not backfilled) |
| `custody.tripDeliveriesTerminal(tripId, liveBookingIds)` (new) | `liveBookingIds.length === 0` | **completed** (P6-02, v1.3) |
| Online payment | none: AAP stays until cancel or restriction (§6.3) | **completed** (P5-04: money spec §6.1, §6.3, §6.4) |
| Trip cancel with AAP/CONFIRMED; booking cancel of CONFIRMED | `CANCEL_NOT_ALLOWED` | P7-02 |

---

## 19. Names, config, switches, metrics

**Config keys used** (all exist in contracts `config.ts`): `CFG-MAX-CONCURRENT-REQUESTS`, `CFG-REQUEST-TTL`, `CFG-OFFER-TTL`, `CFG-MAX-OPEN-OFFERS-PER-PARCEL`, `CFG-MATCH-ALERT-MAX-PER-DAY`, `CFG-BOOKING-CUTOFF`, `CFG-PAY-WINDOW`, `CFG-SHORT-HALT-WARN-MINUTES`, `CFG-MODE-SIZE-CLASSES`, `CFG-MODE-WEIGHT-CAP` (TBD), `CFG-TRAVELER-CUSTODY-VALUE-CAP` (alpha-draft tiers ₹5,000 / ₹10,000 / ₹20,000 by completed deliveries — OP-1), `CFG-RELIABILITY-SUSPEND-THRESHOLD`, `CFG-RELIABILITY-WINDOW-DAYS`, `CFG-MIN-TRAVELER-EARNING` (TBD, through pricing), `CFG-QUOTE-TTL`, `CFG-DUES-THROTTLE` (by money from P5). No new `CFG-*` key.

**Switches** ✓: `SWITCH-NEW-BOOKINGS`, `SWITCH-MODE-TRAIN|BUS|CAR`, `SWITCH-PAY-ONLINE|CASH-PICKUP|COD`, `SWITCH-CITY-PAIR`. No new switch.

**New names for `packages/contracts`:**

| Kind | Names |
|---|---|
| Error codes | ✓ named, not in code: `MAX_REQUESTS_REACHED`, `OFFER_LIMIT_REACHED`, `SHORT_HALT_NOT_ACKNOWLEDGED`, `NO_LONGER_MATCHES`, `ALREADY_BOOKED`, `JOURNEY_TOO_SOON`, `CUSTODY_CAP_REACHED`, `REQUEST_EXPIRED` (**OP-2**) |
| Events | ✓ schemas added: `marketplace.booking.requested|offered|accepted|confirmed|cancelled|custody_resolution_required`, `marketplace.match_alert.created`, `marketplace.reliability.threshold_reached`; new: `marketplace.booking.rejected`, `marketplace.booking.expired`, `marketplace.shipment.expired`, `marketplace.reliability.mark_recorded`, `marketplace.cascade.item_due` (**OP-23**, **OP-29**) |
| States and enums | booking status, initiator, cancel reason, payment method (✓ schema); `BOOKING_TRANSITIONS`, `BOOKING_STATE_CAUSES`, `MATCH_SORTS` (`arrival`, `rating`, `price`), `ALERT_DIRECTIONS`, `RELIABILITY_MARK_TYPES` ✓, `CASCADE_KINDS`, `BOOKING_ACTIONS`, `DECLARED_VALUE_BANDS` (**OP-12**) |
| Constants | `MATCH_RATE_LIMIT` (bucket `match:user:<userId>`), `MATCH_RESULTS_MAX` (100), `MATCH_PAGE_SIZE` (20), `SHORT_CODE_ALPHABET`, `PAYMENT_METHOD_SWITCH` (method → switch key) |
| Templates | §16 codes (**OP-31**) |
| Modules | `custody` skeleton (**OP-11**) |

**Metrics:** `marketplace.match.latency_ms{view}`, `marketplace.match.results{view}`, `marketplace.booking.transition_total{from,to,cause}`, `marketplace.accept_total{outcome}` (outcome = error code or OK), `marketplace.alert_total{direction,outcome: SENT|CAPPED|DUPLICATE}`, `marketplace.cascade.items_total{kind}`, `marketplace.reliability.threshold_total`, sweeper backlog per sweeper (kernel). **Alerts:** match p95 > 1.5 s for 15 min (NFR-PERF-02); any sweeper not run for 15 min; dead-lettered cascade item (P1 dead-letter alert covers it).

---

## 20. Requirement-to-test map

"Int" = integration through HTTP against Testcontainers Postgres; "Unit" = pure; "Conc" = concurrency test with parallel transactions (P4-10); "E2E" = Playwright. Every test name carries its id. Later-phase criteria are listed with their owner.

| Requirement | Test | Level |
|---|---|---|
| P4-01 schema: tables, CHECKs, partial uniques, views, FKs, grants | **T-DB-MKT-01** each §2.1 CHECK/index rejects bad rows by direct SQL; two live bookings for one shipment → unique violation; two live requests for one leg → unique violation; views return the §2.2 columns; `ops_review_item.booking_id` FK present; no DELETE grant | Int |
| MATCH-001 rules 1–2 (city-level, A before B, several stops per city) | **T-MTC-01** trip with two stops in the origin city → two results; B before A → none; car stop on a non-public place → none | Int |
| MATCH-001 rules 3–4 (window, cutoff, earlier departure) | **T-MTC-02** arrival outside window → hidden; estimate moves arrival inside → shown; departure − now < cutoff (by estimate earlier than schedule) → hidden | Int |
| MATCH-001 rules 5–6 (capacity, weight, mode classes) | **T-MTC-03** no free S slot → hidden; weight above remaining → hidden; L parcel on a TRAIN trip (class not allowed) → hidden | Int |
| MATCH-001 rule 7; BR-02 | **T-MTC-04** traveler RESTRICTED, KYC REVERIFY_REQUIRED, or the sender's own trip → hidden; recipient phone = traveler phone → shown | Int |
| MATCH-001 rule 8; PAY-003/004 | **T-MTC-05** cash parcel: traveler not opted in, trip cash off, throttled (stub fake) → hidden; online parcel unaffected | Int |
| MATCH-001 rule 9, AC 3; PD-10, PD-25 | **T-MTC-06** headroom below declared value → hidden; tier rises with `completed_count` | Int |
| MATCH-001 rule 10; PRICE-002 (hide below min earning) | **T-MTC-07** leg whose earning < `CFG-MIN-TRAVELER-EARNING` → hidden | Int |
| MATCH-001 rule 11; BR-44; P4-02, P4-10 switches | **T-MTC-08** NEW-BOOKINGS / CITY-PAIR / parcel's PAY method paused → `SERVICE_PAUSED` with `switchKey`; MODE-BUS paused → bus legs omitted, `pausedModes` set; same set from the traveler view (§4.3) | Int |
| MATCH-001 AC 1 (short halt); PD-24 | **T-MTC-09** stop with 2-minute halt → result `shortHalt = true` | Int |
| MATCH-001 AC 2 (price per route distance); PD-37 | **T-MTC-10** two trips, different route distances, same cities → different `pricePaise`, each equal to `priceForMatch` of its leg | Int |
| MATCH-001 display; BR-27 | **T-MTC-11** result has first name + initial, KYC badge, rating, completed count, stops, halts, price, ETA; response scan finds no PNR, seat, phone, full name | Int |
| NFR-PERF-02 | **T-MTC-12** 500 published trips on one city pair → p95 of 50 searches ≤ 1.5 s on CI hardware (reported; failing gate only on staging-class hardware) | Int (perf) |
| MATCH-002; PD-50 | **T-MTC-13** default order arrival → fewer marks → rating → published; `sort=rating`, `sort=price` re-order; ties stable | Int |
| MATCH-003 | **T-MTC-14** no legs → `200 { items: [] }`; screen shows the empty state (E2E T-E2E-MKT-01) | Int |
| MATCH-006 | **T-MTC-15** traveler view lists OPEN parcels matching a stop pair, with the listed fields, `earningPaise`, declared-value band; never sender full name/phone or recipient data; not own trip → `NOT_FOUND`; trip not PUBLISHED → empty | Int |
| BOOK-001 AC 1 | **T-BKG-01** 3 live requests → 4th `MAX_REQUESTS_REACHED`; offers do not count | Int |
| BOOK-001 AC 2; BR-16 | **T-BKG-02** same key twice → one booking, same response; same key different body → `IDEMPOTENCY_KEY_REUSED` | Int |
| BOOK-001 AC 3; PD-24 | **T-BKG-03** short-halt leg without ack → `SHORT_HALT_NOT_ACKNOWLEDGED`, nothing stored; with ack → REQUESTED, `short_halt_ack` | Int |
| BOOK-001 preconditions; PAY-010; P4-10 dues first | **T-BKG-04** dues fake true + RESTRICTED + KYC pending → `DUES_BLOCKED`; same SUSPENDED → `DUES_BLOCKED` (**OP-4**); no dues: RESTRICTED → `ACCOUNT_RESTRICTED` with reasons; SUSPENDED → `ACCOUNT_SUSPENDED`; KYC → `KYC_REQUIRED` | Int |
| BOOK-001 rules (one per leg, not own trip, still matches); PRICE-003 | **T-BKG-05** second request same leg → `STATE_CONFLICT` with `bookingId`; own trip → `NO_LONGER_MATCHES`; trip filled meanwhile → `NO_LONGER_MATCHES`; changed price → `NO_LONGER_MATCHES` `PRICE_CHANGED` | Int |
| BOOK-001 step 4–5: locked quote, expiry | **T-BKG-06** booking copies the quote amounts, `quote_id`, `request_expires_at = min(now + TTL, departure − cutoff)`; event `booking.requested` | Int |
| BOOK-008 AC 1 | **T-BKG-07** `CFG-MAX-OPEN-OFFERS-PER-PARCEL` offers → next `OFFER_LIMIT_REACHED` | Int |
| BOOK-008 workflow 1–3 (eligibility as accept, quote, expiry) | **T-BKG-08** offer by a traveler over the custody cap → `CUSTODY_CAP_REACHED`; cash parcel by a non-opted-in traveler → `NO_LONGER_MATCHES`; OFFERED with quote and `CFG-OFFER-TTL` expiry; not own trip → `NOT_FOUND` | Int |
| BOOK-008 5; BOOK-006 (no mark) | **T-BKG-09** traveler withdraws offer → CANCELLED_BY_TRAVELER `OFFER_WITHDRAWN`, no mark; sender withdraws request → CANCELLED_BY_SENDER; withdraw of AAP → `CANCEL_NOT_ALLOWED` | Int |
| BOOK-002 reject / decline | **T-BKG-10** traveler rejects request, sender declines offer → REJECTED, event `booking.rejected`; initiator rejecting → `FORBIDDEN`; past expiry → `REQUEST_EXPIRED` | Int |
| P4-03 switches on request and offer | **T-BKG-11** each switch paused → `SERVICE_PAUSED`; existing REQUESTED bookings unaffected (BR-44) | Int |
| P4-10 restricted/suspended request and offer | **T-BKG-12** RESTRICTED traveler offer → `ACCOUNT_RESTRICTED` with reasons; SUSPENDED → `ACCOUNT_SUSPENDED` | Int |
| BOOK-002 AC 1; BR-07, BR-25; **P4 exit** | **T-ACC-01** two accepts of two requests (and request + offer) for one parcel in parallel → exactly one AAP/CONFIRMED, others CANCELLED_BY_SYSTEM `ANOTHER_ACCEPTED`, loser gets `ALREADY_BOOKED`; parcel LOCKED | Conc |
| BOOK-002 AC 2, AC 3; BR-26; PD-01 | **T-ACC-02** online with departure < pay window + cutoff → `JOURNEY_TOO_SOON`, nothing changed; cash in (cutoff, cutoff + pay window) → CONFIRMED; earlier estimate used | Int |
| BOOK-002 AC 4 | **T-ACC-03** one S slot, two parcels' S bookings accepted concurrently → one wins, other `CAPACITY_UNAVAILABLE` | Conc |
| BOOK-002 AC 5; PD-25 | **T-ACC-04** new traveler whose AAP bookings use the whole cap accepts another → `CUSTODY_CAP_REACHED`; concurrent accepts by one traveler (two parcels) never exceed the cap (traveler_profile lock) | Int + Conc |
| BOOK-002 re-checks; KYC-003; P4-10 | **T-ACC-05** sender KYC REVERIFY_REQUIRED before the cascade → traveler's accept → `KYC_REQUIRED` `party: OTHER`; sender dues → `DUES_BLOCKED` first; RESTRICTED actor → `ACCOUNT_RESTRICTED`; traveler SUSPENDED after the request → `ACCOUNT_SUSPENDED` (BOOK-002 edge) | Int |
| BOOK-008 AC 2 | **T-ACC-06** sender accepts an OFFERED booking after the traveler was suspended → `ACCOUNT_SUSPENDED`, nothing changes | Int |
| BOOK-008 AC 3 | **T-ACC-07** live request + offer; sender accepts the offer → request CANCELLED_BY_SYSTEM | Int |
| BOOK-002 "still matches", expiry; PD-24 at offer accept | **T-ACC-08** delay moves arrival out of window → `NO_LONGER_MATCHES`; past `request_expires_at` before the sweep → `REQUEST_EXPIRED`; offer with short-halt leg accepted without ack → `SHORT_HALT_NOT_ACKNOWLEDGED` | Int |
| PRICE-003; PD-15 | **T-ACC-09** price table changed between request and accept → accept keeps the booking's amounts and `quote_id` | Int |
| BOOK-003 (P4 part); BR-08 exception; P4-04 stub | **T-ACC-10** cash accept → CONFIRMED, `confirmed_at`, `custody.createDelivery` called once (spy) — since P6-02 (v1.3) it creates the delivery and sets `delivery_id` (custody spec §4.1); online → AAP with `payment_due_at = now + CFG-PAY-WINDOW` | Int |
| P4-04 switches, direct re-read; P4-10 | **T-ACC-11** each of NEW-BOOKINGS, MODE, CITY-PAIR, the booking's PAY switch paused → `SERVICE_PAUSED`; switch paused after the request (cache warm) is caught by the direct re-read; CONFIRMED bookings untouched | Int |
| BOOK-007 (DB constraints); arch §11.4 | covered by T-DB-MKT-01 and T-ACC-01/03 | — |
| P4-10 accept vs withdraw / cancel / restriction | **T-CON-01** accept vs sender withdraw of the parcel → one of: accepted then withdraw `STATE_CONFLICT`, or withdrawn then accept `STATE_CONFLICT`; accept vs initiator's withdraw → one wins; accept vs `access.restrict` of the traveler → either accepted (and the cascade cancels the AAP) or `ACCOUNT_RESTRICTED`; no deadlock in 200 iterations | Conc |
| P4-10 same parcel via request and offer | **T-CON-02** request accept and offer accept in parallel → one wins | Conc |
| BOOK-005 AAP row (sender cancel, **OP-14**); MATCH-004 | **T-BKG-13** sender cancels AAP → CANCELLED_BY_SENDER, capacity released, parcel OPEN and matchable again | Int |
| BOOK-006, PD-17; P4-08 | **T-REL-01** traveler withdraws AAP → CANCELLED_BY_TRAVELER `TRAVELER_CANCELLED`, one `WITHDREW_AWAITING_PAYMENT` mark, capacity released, parcel OPEN; CONFIRMED cancel → `CANCEL_NOT_ALLOWED` (until P7-02) | Int |
| RATE-002; P4-08a | **T-REL-02** threshold reached → `access.restrict(…, RELIABILITY, SYSTEM)`, one `threshold_reached` event, one `RELIABILITY_REVIEW` item (backoffice **T-REV-18**, **OP-21**); redelivery → still one restriction, one item | Int |
| P4-08a window and voids | **T-REL-03** voided marks and marks older than `CFG-RELIABILITY-WINDOW-DAYS` not counted; already-open `RELIABILITY` row → no second event | Int |
| BOOK-004 (REQUESTED/OFFERED) | **T-SWM-01** request past expiry → EXPIRED by `sweep-requests`, event `booking.expired`; not due → untouched; two workers → processed once (lease) | Int |
| SHIP-005; P4-05 | **T-SWM-02** OPEN parcel past window → EXPIRED, its REQUESTED/OFFERED → CANCELLED_BY_SYSTEM `PARCEL_EXPIRED`, `marketplace.shipment.expired` emitted; LOCKED parcel untouched | Int |
| TRIP-006; P4-05; network OP-9 | **T-SWM-03** due trip with a CONFIRMED booking → IN_PROGRESS; with none → EXPIRED; WITHDRAWN with none → EXPIRED; PENDING_VERIFICATION at departure → EXPIRED | Int |
| TRIP-006 completion; BR-11; P4-05 stub | **T-SWM-04** IN_PROGRESS past last arrival with a CONFIRMED booking → stays IN_PROGRESS (stub "not delivered"); with none → COMPLETED; before last arrival → untouched | Int |
| MATCH-005 AC 1; P4-06 | **T-ALR-01** OPEN parcel Indore→Bhopal, matching trip published → sender gets exactly one `match_alert.created`; capacity increase on the same trip → no second alert for the pair | Int |
| MATCH-005 AC 2 | **T-ALR-02** sender at `CFG-MATCH-ALERT-MAX-PER-DAY` today → no row, no event, parcel's matches still list the trip; next IST day → alerted | Int |
| MATCH-005 traveler direction; switches | **T-ALR-03** parcel published → each matching trip's traveler alerted once; paused mode → no alert; parallel handlers for one user never exceed the cap | Int + Conc |
| AUTH-005 cascade; P4-07 | **T-CAS-01** each of `access.user.restricted`, `.suspended`, `access.kyc.reverify_required` → PUBLISHED trips WITHDRAWN with their REQUESTED/OFFERED cancelled `ACCOUNT_RESTRICTED`; OPEN parcels → DRAFT with theirs cancelled; runs once per event | Int |
| AUTH-005 AC 6 | **T-CAS-02** traveler with an AAP booking restricted → CANCELLED_BY_SYSTEM `ACCOUNT_RESTRICTED`, capacity released, parcel OPEN (refund of a later capture: P5) | Int |
| AUTH-005 AC 1 | **T-CAS-03** suspended traveler with a CONFIRMED booking → booking stays CONFIRMED, `ops_attention = CUSTODY_RESOLUTION`, `custody_resolution_required` emitted once, sender notification row created | Int |
| P4-07 idempotency and second reason | **T-CAS-04** second open reason (no access event) → nothing; redelivery of the trigger and of each item → no double effect; an item whose booking changed state meanwhile follows its new state | Int |
| AUTH-005 resume; TRIP-006 WITHDRAWN → PUBLISHED; P4-07 | **T-CAS-05** reinstated ACTIVE + KYC VERIFIED before departure → trip PUBLISHED once (and senders alerted); after departure → stays WITHDRAWN; reinstated to RESTRICTED → no restore; `access.kyc.verified` while ACTIVE → restore; parcels stay DRAFT; a `DUES` auto-lift event behaves like a reinstatement (P5-07a) | Int |
| TRIP-003 (material edit); P4-11 | **T-CHG-01** material edit → REQUESTED/OFFERED CANCELLED_BY_SYSTEM `TRIP_CHANGED`; adding capacity → untouched; with an AAP booking → `TRIP_LOCKED` (network) | Int |
| TRIP-004 step 2 (REQUESTED/OFFERED); P4-11 | **T-CHG-02** trip cancel → REQUESTED/OFFERED `TRIP_CANCELLED`, trip CANCELLED; with an AAP or CONFIRMED booking → `CANCEL_NOT_ALLOWED` (until P7-02, **OP-15**) | Int |
| SHIP-004; SHIP-006 cancel; P4-11 | **T-CHG-03** withdraw OPEN parcel → its REQUESTED/OFFERED `PARCEL_WITHDRAWN`, parcel DRAFT; cancel → `PARCEL_CANCELLED`, CANCELLED; LOCKED parcel → `STATE_CONFLICT` / `CANCEL_NOT_ALLOWED` | Int |
| SHIP-006 OPEN ↔ LOCKED | covered by T-ACC-01 (lock), T-BKG-13 and T-REL-01 (unlock) | — |
| NOTIF-001 rows of §16 (**OP-31**) | **T-NTF-MKT-01** each §16 event creates the in-app row (and WhatsApp row when opted in) for the right recipient with the App Flow §10 deep link; no forbidden payload words (comms T-NTF-05/06/08 run over the catalogue) | Int |
| BR-27; schema §2; arch §7.5 | **T-PRV-01** response scan of every marketplace route and event payload: no PNR, seat, phone, full name, recipient data | Int |
| Events without personal data | T-EVT-01 (platform) over the new schemas | Unit |
| State machine | **T-BKG-14** `BOOKING_TRANSITIONS` table test: each allowed P4 transition writes one state event and one outbox row; others → typed error | Unit + Int |
| P4-09 screens | **T-E2E-MKT-01** sender: publish → matches (sort by price) → request (short-halt checkbox) → booking REQUESTED; **T-E2E-MKT-02** traveler: open parcels → offer → sender accepts offer (cash) → CONFIRMED on both screens; **T-E2E-MKT-03** error texts of App Flow §9 for `MAX_REQUESTS_REACHED`, `ALREADY_BOOKED`, `JOURNEY_TOO_SOON` | E2E |
| **P4 exit** (staging demo) | **T-E2E-MKT-04** on staging: two staff testers race to accept one parcel — exactly one wins (waits for staging deploys, as the P3 demo) | E2E (staging) |
| Later phases | BOOK-003 AC 1 (P5-04), BOOK-003 AC 2 (P6-02), BOOK-004 payment deadline (P5-04), BOOK-005 CONFIRMED rows and BOOK-006 CONFIRMED / no-show (P7-02, P6-04), RATE-001 (P7-05), AUTH-005 AC 4–5 (P6-10), MATCH-004 after CONFIRMED cancel (P7-02), TRIP-004 AAP/CONFIRMED and step 4 (P7-02, P9), TRIP-005 cancellation (P7-02) | — |

---

## 21. Open points

Grouped by importance. "Doc change" = written into the named approved document in the pull request of the task that needs it.

### 21.1 Block P4 coding or the P4 exit

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | `CFG-TRAVELER-CUSTODY-VALUE-CAP` is TBD with no alpha value; matching (rule 9) and every accept need it | Product owner gives alpha tiers (marked alpha-draft, like shipments OP-9) before P4-02; until set, the cap fails closed (no legs, `CUSTODY_CAP_REACHED`). **Decided 28 Dec 2026:** by completed deliveries as traveler — 0–4: ₹5,000; 5–19: ₹10,000; 20 or more: ₹20,000 (alpha-draft). **Doc change:** PRD Appendix A (alpha value), contracts `config.ts` |
| **OP-2** | Eight codes named in arch §7.3/§9.5, PRD and App Flow §9 have no status and are not in `errors.ts`: `MAX_REQUESTS_REACHED`, `OFFER_LIMIT_REACHED`, `SHORT_HALT_NOT_ACKNOWLEDGED`, `NO_LONGER_MATCHES`, `ALREADY_BOOKED`, `JOURNEY_TOO_SOON`, `CUSTODY_CAP_REACHED`, `REQUEST_EXPIRED` | Accept §14: all 409 except `SHORT_HALT_NOT_ACKNOWLEDGED` 400 with field path. No new code beyond these. **Doc change:** architecture §9.1 "Marketplace codes" table; contracts `errors.ts` (P4-03) |
| **OP-3** | Arch §7.3 lists the accept checks in lock order but does not fix which error wins when several fail | Accept the precedence of §6.2. **Doc change:** architecture §7.3 one line |
| **OP-4** | Dues must be reported before account status at request and accept (arch §7.3, P4-10), but the access route guard answers SUSPENDED accounts first (same issue as shipments OP-5) | Accept: `POST /bookings` and `POST /bookings/{id}/accept` serve SUSPENDED to the use case, which checks dues → account → KYC. **Doc change:** access spec §11.3 list |
| **OP-5** | `bkg_v_traveler_exposure` needs the declared value of each live booking, but `bkg_booking` has none and a marketplace view may not read `shp_shipment` (arch §6.2 rule 2) | Accept: add `bkg_booking.declared_value_paise integer NOT NULL` (snapshot at request/offer; a LOCKED or OPEN parcel cannot change). Alternative: let the view join `shp_shipment` as a documented exception. **Doc change:** schema §8.2, arch §11.6 |
| **OP-6** | The traveler view (MATCH-006) and `alert-senders` need OPEN parcels by city pair, and the cascade needs a user's OPEN parcels; shipments offers no list read or view (arch §8.3 lists no shipments view). `getFacts` lacks `description` and category name, which MATCH-006 and BOOK-002 show | Accept: shipments read view `shp_v_open_shipment` (ids and non-personal facts incl. description, no recipient data) used in the matching SQL, plus `shipments.listIdsBySender(userId, statuses)`; `getFacts` adds `description`, `categoryName`. **Doc change:** shipments spec §6.3/§14, schema §11, arch §8.3 views list |
| **OP-7** | Network contracts lack: a user's trips by status (cascade, resume), IN_PROGRESS trips past last arrival (completion sweep), and `published_at` in `rte_v_matchable_stop` (MATCH-002 tie-break "earliest published") | Accept: `trips.listIdsByTraveler(userId, statuses)`, `trips.listDueComplete(now)`, `published_at` added to the view. **Doc change:** network spec §2.5, §5, §14 |
| **OP-8** | Free capacity is deliberately not in `rte_v_matchable_stop`; `capacity.get` is one trip at a time, too slow for 500 trips | Accept: `capacity.list(tripIds)` (unlocked batch read). **Doc change:** network spec §14 |
| **OP-9** | Match lists need the public identity of many users; access offers `getPublicIdentity(userId)` only | Accept: `getPublicIdentities(userIds[])` with the same fields. **Doc change:** access spec §14 |
| **OP-10** | Cash legs need "traveler dues below `CFG-DUES-THROTTLE`" (`ldg_v_party_dues`, created in P5-01); the P3 money stub has only sender dues | Accept: new stub `MoneyDues.cashThrottled(travelerIds)` returning an empty set until P5-07. **Doc change:** shipments spec §5.4 note (money skeleton), Plan P4-02 "Stub →" wording |
| **OP-11** | Plan P4-04/P4-05 call `custody.createDelivery` and a custody read contract, but no custody module exists before P6 | Accept: create the `custody` skeleton (contracts only) in P4, as P3 did for money (shipments OP-16): `createDelivery` no-op, `tripDeliveriesTerminal(tripId, liveBookingIds)` stub (§18.3). No doc change |

### 21.2 Change other approved documents (decide at approval; not blocking the first P4 tasks)

| # | Point | Recommendation |
|---|---|---|
| **OP-12** | "Declared-value band" (MATCH-006, App Flow §6.4) is not defined anywhere; BOOK-002 shows the exact declared value to the accepting party | Accept: bands ≤ ₹1,000, ₹1,001–2,500, ₹2,501–5,000 [PROPOSED] in lists; the exact value on the booking. **Doc change:** PRD MATCH-006 one line; contracts constant |
| **OP-13** | No code for a second live request/offer on the same leg; "marketplace maps `QUOTE_UNAVAILABLE`" (arch §9.1) without saying to what; a price changed between the list and the request is not covered | Accept: same leg → `STATE_CONFLICT` + `bookingId`; `BELOW_MIN_EARNING` → `NO_LONGER_MATCHES`, other quote reasons pass through; request carries `expectedPricePaise`, mismatch → `NO_LONGER_MATCHES` `reason: PRICE_CHANGED`. **Doc change:** architecture §9.1 (extras) |
| **OP-14** | Plan P4-08 names the traveler's AAP withdrawal; the sender's AAP cancel (arch §8.8 row 3, App Flow §4) is in no task | Accept: build it in P4 (same endpoint, no money effect before P5). **Doc change:** Plan P4-08 wording |
| **OP-15** | In P4, trip cancel and booking cancel meet AAP/CONFIRMED bookings whose flows are P7-02 | Accept: `CANCEL_NOT_ALLOWED` until P7-02 (the traveler withdraws AAP bookings first; CONFIRMED needs support). **Doc change:** Plan P4-11 note |
| **OP-16** | An ONLINE request or offer created when departure is between `CFG-BOOKING-CUTOFF` and `CFG-PAY-WINDOW + CFG-BOOKING-CUTOFF` away can never be accepted (BR-26), yet MATCH-001 rule 4 uses the cutoff only | Recommend: apply the online time guard to ONLINE parcels' results, requests and offers (`JOURNEY_TOO_SOON` at request/offer). Alternative: leave as is (accept refuses). **Doc change if accepted:** PRD MATCH-001 rule 4, BOOK-001 |
| **OP-17** | Arch §7.7 says paused switches "hide matching results"; arch §9.5 lists `SERVICE_PAUSED` for the match list | Accept §4.3: a switch that hides every result → `SERVICE_PAUSED` (`switchKey`); a mode switch omits those legs and reports `pausedModes[]`. **Doc change:** architecture §8.3 one line |
| **OP-18** | App Flow has detail screens `/parcels/:id/matches/:resultKey` and `/trips/:id/open-parcels/:resultKey` but arch §9.5 has no detail endpoint | Accept: `?resultKey=` on the list endpoints (no new path). No doc change |
| **OP-19** | MATCH-002 ranks by "reliability score" and RATE-002 says marks "lower the displayed rating/reliability score", but neither is defined; a view cannot use the injected `now` | Accept: reliability score = non-voided marks in `CFG-RELIABILITY-WINDOW-DAYS` (fewer ranks higher), shown separately from the star rating (no blending); `rep_v_reputation` holds time-independent rating sums, the contract adds the window. P7-05 confirms `visible_at` = "set when the rating becomes visible". **Doc change:** PRD RATE-002, schema §11 |
| **OP-20** | Arch §8.3 runs the reliability check "after the mark commits, in its own transaction" but names no mechanism | Accept: own event `marketplace.reliability.mark_recorded` → `marketplace.check-reliability`; UNIQUE `(booking_id, type)` on marks. **Doc change:** architecture §7.5 catalogue, schema §8.2 |
| **OP-21** | P4-08a's backoffice part: subscriber, `user_id`, SLA and duplicates are not in the backoffice spec; arch §7.5 lists comms as a subscriber of `threshold_reached`, but access already sends "account restricted" | Accept §8.3 (one open review per traveler, SLA 24 h [PROPOSED], test T-REV-18); comms does not subscribe. **Doc change:** backoffice spec §2.1, §4.1, §5.1, §17 (v1.3); architecture §7.5 subscriber column |
| **OP-22** | Setting `ops_attention` is not a status change, but it must be traceable | Accept: a `bkg_state_event` with `from_status = to_status` and cause `OPS_ATTENTION:CUSTODY_RESOLUTION`. No doc change |
| **OP-23** | Arch §7.5 lists `marketplace.booking.*` facts without rejected and expired, and no event for parcel expiry (SHIP-005 "sender notified"); payloads are not defined | Accept §15.1 events and payloads. **Doc change:** architecture §7.5 |
| **OP-24** | A traveler accepting a request when the **sender** has dues: arch §7.3 checks sender dues for both actors, but App Flow §9 shows only "Pay ₹X dues" | Accept: `DUES_BLOCKED` for both, App Flow text for the traveler "This sender can't book right now"; `KYC_REQUIRED` carries `party`. **Doc change:** App Flow §9 |
| **OP-25** | Online bookings cannot be paid until P5, so in P4 AAP bookings hold capacity and cap indefinitely and may still be AAP at departure | Accept for P4 (alpha data only): `sweep-trip-progress` treats AAP as live (start, and no completion while any remain). No doc change |
| **OP-26** | Arch §8.8 reads fees and shares "from the booking's config snapshot", but those keys are TBD and used only from P5/P7 | Accept §6.4: P4 snapshots what it uses; P5/P7 add their keys to the snapshot for bookings created after them. No doc change |
| **OP-27** | Network spec §4.4/§4.6 and shipments spec §6.1/§6.2 say "from P4 the route calls marketplace P4-11", but a lower module's controller cannot call marketplace | Accept: the four controllers move to marketplace with unchanged paths and bodies; network and shipments keep the commands. **Doc change:** network spec §10.1, shipments spec §9 (owner column) |
| **OP-28** | Arch §8.3 names the alert jobs `matching.alert-senders` / `matching.alert-travelers`; kernel handler names must start with the module (`marketplace.`) | Accept `marketplace.alert-senders-on-published`, `marketplace.alert-senders-on-capacity` and `marketplace.alert-travelers` (as `files.replicate` → `platform.files-replicate`). **Doc change:** architecture §8.3 names |
| **OP-29** | Arch §8.1 wants each cascade aggregate in its own transaction, but a kernel handler runs in one transaction | Accept: fan-out through own event `marketplace.cascade.item_due`. **Doc change:** architecture §7.5 catalogue |
| **OP-30** | Arch §8.1 lists AAP cancellation after trips and parcels; an AAP cancel for a restricted **sender** unlocks a parcel after step 2 has run, leaving it OPEN | Accept the order AAP → trips → parcels → flag CONFIRMED (§12.2). **Doc change:** architecture §8.1 order |
| **OP-31** | Plan P4 has notifications only for match alerts (P4-06), but NOTIF-001 requires request, offer, accept, reject, expiry, confirmation, cancellation, parcel expiry and ops-attention messages for transitions P4 creates | Accept §16 in P4 (templates + seeds + catalogue); submit the Meta templates now (long-lead). **Doc change:** Plan P4 (add to P4-06 or a P4-06a row) |
| **OP-32** | App Flow §10 has no row for "parcel expired" (SHIP-005) or "booking needs ops attention" (AUTH-005 AC 1) | Accept the deep links of §16. **Doc change:** App Flow §10 |

### 21.3 Minor (detail; no document change)

| # | Point | Recommendation |
|---|---|---|
| **OP-33** | Cash bookings CONFIRMED in P4 have no delivery when P6 ships | P6-02 creates deliveries for CONFIRMED bookings with `delivery_id` NULL (one-off), or staging data is reset at P6 |
| **OP-34** | A `RELIABILITY` restriction opened in P4–P8 cannot be lifted by staff before the decision command (P9-02) and the lift endpoint (P9-07b) | Accept for alpha; ops lifts by a reviewed data fix if needed before Stage A |

---

## 22. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 28 Dec 2026 | First draft for product-owner review (P4 spec gate), against PRD v2.12, Architecture v1.23, Database Schema v1.8, App Flow v1.10, Implementation Plan v1.12, platform specification v1.12, access specification v1.9, comms specification v1.1, network specification v1.0, shipments specification v1.2 and backoffice specification v1.2 |
| 1.0 | 28 Dec 2026 | **APPROVED** by the product owner (P4 spec gate): OP-1 … OP-34 accepted as recommended; OP-1 alpha custody-cap tiers ₹5,000 (0–4 completed deliveries) / ₹10,000 (5–19) / ₹20,000 (20 or more), alpha-draft. Moved from `docs/drafts/modules/` to `docs/approved/modules/`. |
| 1.1 | 29 Dec 2026 | **APPROVED by the product owner with the P4-07 pull request**: §12.2 — `CASCADE_TRIGGERS` / `CASCADE_KINDS` values; a restricted sender's AAP parcel goes to DRAFT after the unlock (OP-30); trigger and items skip when the user may publish again. §12.3 — resume restores the user's trips in one transaction. §15.1 — `custody_resolution_required` payload is `B + { userId, trigger }`. Other documents: Architecture v1.29 (§7.5, §8.1), network v1.4 (`trips.listIdsByTraveler`, OP-7), shipments v1.5 (`shipments.listIdsBySender`, OP-6) |
| 1.2 | 30 Dec 2026 | **APPROVED by the product owner with the P5-04 pull request** (money OP-3, OP-4, OP-15): §2.1 `confirmed_attempt_id` (FK → `pay_payment_attempt`) and sweep index `(payment_due_at) WHERE status = 'ACCEPTED_AWAITING_PAYMENT'`; §3 the AAP → CONFIRMED / PAYMENT_EXPIRED row built (causes `PAYMENT_CAPTURED`, `PAYMENT_DUE_PASSED`); §13.1 `POST /bookings/{id}/payments`; §13.2 `payment` block (refunds for the sender only); §15.2 `marketplace.confirm-on-capture`, `marketplace.sweep-payment-due`; §18.3 online payment completed. Behaviour is money spec §6 |
| 1.3 | 1 Jan 2027 | **APPROVED by the product owner with the P6-02 pull request** (custody spec OP-1, OP-25; marketplace OP-33): §6.1 step 15 — `createDelivery` with the stops returns `{ deliveryId }` and marketplace sets `delivery_id` (cash accept and online capture); §10.3 — `tripDeliveriesTerminal` real; §18.2, §18.3 — both custody stubs completed; one-off `marketplace.backfill-deliveries` (departed pickups listed for ops); §20 T-ACC-10 no longer expects `delivery_id` NULL |
| 1.4 | 1 Jan 2027 | **APPROVED by the product owner with the P6-03 pull request** (custody specification OP-4, OP-15): §12.2 step 4 — a `DUES` trigger does not set `ops_attention = CUSTODY_RESOLUTION` on CONFIRMED / IN_FULFILMENT bookings (OP-4); §1.2 — the handover use cases (`cash-received`, `recordPickup`, `recordDelivery`, `recordReturn`, exception report) are P6-03, specified in the custody specification §6 and hosted by marketplace (OP-15); §3 — `BOOKING_TRANSITIONS` gains CONFIRMED → IN_FULFILMENT (pickup) |
| 1.5 | 1 Jan 2027 | **APPROVED by the product owner with the P6-04 pull request** (custody specification §7.1, OP-10, OP-11): §2.1 — `bkg_pending_report` partial UNIQUE `bkg_pending_report_pending_key (booking_id, type) WHERE status = 'PENDING'` (migration `20270101140000_pending_reports`); §7 and §13.1 — a CONFIRMED cancel inside the pickup sync window is held and answered `202 PENDING_SYNC`; outside it `CANCEL_NOT_ALLOWED` until P7-02 |
| 1.6 | 1 Jan 2027 | **APPROVED by the product owner with the P6-09a pull request** (custody specification §13, §14): §18.1 `MarketplaceMonitor.bookingFacts(bookingIds)` and `listPendingReports(bookingIds, { pendingOnly })` (= custody's `pendingReports.listForMonitor`) for the backoffice delivery monitor; marketplace serves `GET /deliveries/{id}` (custody §14, OP-15; built in P6-09a, scanned by T-PRV-01) |
| 1.7 | 2 Jan 2027 | **APPROVED by the product owner with the P6-09 pull request** (custody specification §12.2): §13.2 the booking body carries `deliveryId` (null until CONFIRMED) so the booking page can link to the handover screens |

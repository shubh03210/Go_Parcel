# GoParcel — Module Specification: `backoffice` (review-item core and P3 review queues)

| | |
|---|---|
| Version | **1.8 — APPROVED** by the product owner with the P6-09a pull request (custody specification §13, **OP-33**: the delivery monitor `/admin/deliveries` — staff command `DELIVERY_VIEW`, the `early` view driven by the open `EARLY_DELIVERY` items, open review items and support-case counts per row; 1.7 archived unchanged at `docs/archive/modules/backoffice_v1.7.md`). 1.7 was approved by the product owner with the P6-07 pull request (custody specification §11, **OP-8**, **OP-17**, **OP-29**: the support-case core `SupportCases.openCase`, its three subscribers and the read-only staff reads `/admin/support-cases`, command `SUPPORT_CASE_VIEW`). 1.6 archived unchanged at `docs/archive/modules/backoffice_v1.6.md` (1.6 with the P6-05 pull request) |
| Status | Approved; in force from `docs/approved/modules/`. OP-1 … OP-15 (§18) accepted as recommended; changes they make to other approved documents are written in the pull requests of the tasks that need them (architecture §19) |
| Date | 1 Jan 2027 |
| Covers | Implementation Plan v1.6 tasks **P3-08** (review-item core: `ops_review_item`, `ops_state_event`, event subscriber for `network.trip.distance_fallback`, SLA sweeper `backoffice.sweep-review-item-sla`) and **P3-10a** (backend of the `/admin/kyc`, `/admin/tickets`, `/admin/routes` queues: KYC-002 approve / reject / ask to resubmit; TRIP-002 ticket decision; route-distance accept fallback / override segment distance), the backoffice part of **P3-11** (SLA sweeper tests), and the endpoints the **P3-10** screens call |
| Sources | PRD v2.8 §3.5, KYC-002, TRIP-002, ADMIN-004, admin common acceptance criteria (§4.18), BR-19, Appendix A (`CFG-KYC-REVIEW-SLA`, `CFG-KYC-MAX-RETRIES`); Architecture v1.14 §6.1, §6.3, §7.1, §7.2, §7.5, §7.6, §8.2, §8.12, §9.1, §9.2, §9.5, §10.1, §11.3, §13.4, §16 step 3, §19; Database Schema v1.5 §1.3, §1.3a, §5.8, §5.9, §7.1, §8.4, §9, §12; App Flow v1.6 §11.1, §11.2; Implementation Plan v1.6 §2, P3-08, P3-10, P3-10a, P3-11, P4-01, P4-08a, P6-01, P6-05, P7-03, P9-02, §5; platform specification v1.8 §5.7 (orphan checks), §7.2–§7.4 (approvals, audit, authz), §9 (`sweep`); access specification v1.6 §2, §8, §14; network specification draft v0.1 §7.4, §8.3, §9, §14; code read for exact names: `packages/contracts/src/{permissions,events,errors,config}.ts`, `apps/api/src/modules/backoffice/` |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents (architecture §19 step 1); changes to approved documents are listed in **§18 Open points**.
- "backoffice" = `apps/api/src/modules/backoffice/`, layer **L8**, owning `ops_`, `adm_`, `prv_` (arch §6.1). It may call every lower module's contracts (L1–L7) and never owns their rules: a decision in a queue **calls the owning module's command**, which enforces that module's state machine (arch §6.3, schema §8.4 "Decisions call the owning module's command").
- Code layout follows the P2 backoffice code: `application/`, `infrastructure/`, `http/`, plus a domain folder `review-items/` for the core (arch §6.2).
- Every staff command uses kernel `authz` (`@Staff(command)`), `audit` (actor, reason, before/after, in the command's transaction) and `idempotency` (platform spec §4, §7.3, §7.4). Every staff route is on the admin host only (`admin.<domain>/api/v1/admin`, arch §9.2).
- A ✓ marks a name already in an approved document; other names are new and listed in §15.

---

## 1. Scope

### 1.1 In scope (P3)

| Area | Plan task | Delivered in P3 |
|---|---|---|
| `ops_review_item`, `ops_state_event` (§2) | P3-08 | Full, with the first type `ROUTE_DISTANCE_FALLBACK` and the `trip_id` FK |
| Review-item subscriber framework and the first mapping `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK` (§4) | P3-08 | Full |
| SLA sweeper `backoffice.sweep-review-item-sla` with `sla_alerted_at` (§5) | P3-08 | Full |
| Route-distance queue backend `/admin/routes` (§6) | P3-10a | Full |
| Ticket queue backend `/admin/tickets` (§7) | P3-10a | Full |
| KYC review queue backend `/admin/kyc` (§8) | P3-10a | Full against the stub KYC adapter |
| Vehicle-document queue (§9) | P3-10a | Full (network **OP-14** / §18 **OP-6** accepted) |
| Staff commands for these queues in contracts `permissions.ts` (§10) | P3-10a | Full |
| Backoffice part of P3-11 (§17) | P3-11 | Full |
| `RELIABILITY_REVIEW` type, `user_id` column and the subscriber on `marketplace.reliability.threshold_reached` (§2.1, §4.1, §4.2, §5.1) | P4-08a | Full (marketplace specification §8.3, **OP-21**); its decision is P9-02 |
| `BENEFICIARY_NAME_REVIEW` type and the subscriber on `money.beneficiary.name_review_needed` (§2.1, §4.1, §4.2, §5.1) | P5-08 | Full (money specification §12.1, **OP-14**); its approve/reject decision (→ VERIFIED / FAILED) is P9-07 |
| `ops_review_item.delivery_id` FK and one open item per `(type, delivery_id)` (§2.1); support-case tables `ops_support_case`, `ops_support_message` (§2.4) | P6-01 | Tables only (custody specification §2.1, §11, **OP-17**); the five P6 review types and their subscribers are P6-05, the support-case subscribers P6-07, staff reads P6-07/P6-09a, user endpoints P8-05, staff commands P9-07 |
| `EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP` types and their five subscribers on the custody events (§2.1, §4.1, §4.2, §5.1) | P6-05 | Full (custody specification §8.6, **OP-17**); the `custody.delivery.photo_missing` event itself is emitted from P6-06; decisions are P9-02 |

### 1.2 Out of scope here

| Item | Where |
|---|---|
| `booking_id` FK; `delivery_id` FK | P4-01; P6-01 |
| `RETURN_NEEDED` | P7-03 |
| Decision commands for the later types | P9-02 and their phases |
| Console screens (`/admin/kyc`, `/admin/tickets`, `/admin/routes`) | P3-10 (frontend) |
| Dashboard counts and ageing across all queues (`/admin`) | P9-07 (this spec provides per-queue counts, §11) |
| Support-case subscribers, reads and commands | P6-07, P8-05, P9-07 (custody specification §11) |
| Trip search/monitor (`/admin/trips`, ADMIN-005), ops trip cancel (PD-48) | P9 |
| Duplicate-identity risk flag on `access.kyc.in_review` | trust P8 |

### 1.3 Dependencies

| Needs | From |
|---|---|
| `network.trip.distance_fallback` ✓ event; `routes.listReview`, `routes.acceptFallback`, `routes.overrideSegment`; `tickets.listPending`, `tickets.getForReview`, `tickets.decide`; `trips.getFacts` | network spec §7.3, §7.4, §9, §14 |
| KYC review contracts `kyc.listInReview`, `kyc.getForReview`, `kyc.decideReview` (**new**, **OP-1**) | access (spec v1.7) |
| Kernel `outbox` handlers (`plt_processed_event`), `sweep`, `audit`, `authz`, `idempotency`, `db`, `clock`, `files.createDownloadUrl` | platform spec v1.8 |

---

## 2. Database (P3-08)

### 2.1 Tables

Columns exactly as schema §8.4 and §1.3; this section adds types, NULL rules, defaults, indexes and checks. P3 creates only the columns whose targets exist; later tasks add their columns and types in their own migrations (Plan P3-08, P4-01, P4-08a, P6-01).

| Table | Columns in P3, with types | Indexes and constraints |
|---|---|---|
| `ops_review_item` (std, sweep) | `type text NOT NULL`, `trip_id uuid NULL` FK → `rte_trip`, `source_event_id uuid NOT NULL`, `status text NOT NULL DEFAULT 'OPEN'`, `decision text NULL`, `decided_by_staff_id uuid NULL` FK → `idn_staff_user`, `decided_at timestamptz NULL`, `sla_due_at timestamptz NOT NULL`, `sla_alerted_at timestamptz NULL` | CHECK `type IN ('ROUTE_DISTANCE_FALLBACK')` in P3 — each later task widens it with its type (schema lists the final set); UNIQUE `(source_event_id)` (schema); CHECK `status IN ('OPEN','IN_PROGRESS','DECIDED','CLOSED')` (schema); due index `(sla_due_at) WHERE sla_alerted_at IS NULL AND status IN ('OPEN','IN_PROGRESS')` (schema); **added:** CHECK `(decision IS NULL) = (decided_at IS NULL)`; CHECK `status NOT IN ('DECIDED') OR decision IS NOT NULL`; CHECK `type <> 'ROUTE_DISTANCE_FALLBACK' OR trip_id IS NOT NULL`; index `(type, status, created_at)` for the queues; index `(trip_id)` (FK); partial UNIQUE `(type, trip_id) WHERE status IN ('OPEN','IN_PROGRESS') AND type = 'ROUTE_DISTANCE_FALLBACK'` (one open route item per trip, §4.2) |
| `ops_state_event` (append) | as schema §1.3; `aggregate_type` `review_item`, and `support_case` from P6 (custody specification §3.5) | index `(aggregate_id, created_at)` |

`user_id` (P4-08a), `booking_id` (P4-01) and `delivery_id` (P6-01) are added by those tasks with their FKs (schema §8.4, arch §11.3 "backoffice → lower").

**P4-08a** (migration `20261229160000_reliability_review_items`; marketplace specification §8.3, **OP-21**): `user_id uuid NULL` FK → `idn_user` (the traveler) with index `(user_id)`; type CHECK widened with `RELIABILITY_REVIEW`; CHECK `type <> 'RELIABILITY_REVIEW' OR user_id IS NOT NULL`; partial UNIQUE `(type, user_id) WHERE status IN ('OPEN','IN_PROGRESS') AND type = 'RELIABILITY_REVIEW'` (one open reliability review per traveler, §4.2).

**P5-08** (migration `20261231140000_beneficiaries`; money specification §12.1, **OP-14**): type CHECK widened with `BENEFICIARY_NAME_REVIEW`; the subject CHECK becomes `type NOT IN ('RELIABILITY_REVIEW','BENEFICIARY_NAME_REVIEW') OR user_id IS NOT NULL` (`user_id` = the account holder); partial UNIQUE `(type, user_id) WHERE status IN ('OPEN','IN_PROGRESS') AND type = 'BENEFICIARY_NAME_REVIEW'` (one open name review per person, §4.2).

**P6-01** (migration `20261231170000_custody_tables`; custody specification §2.1, §8.6, **OP-17**): `delivery_id uuid NULL` FK → `cur_delivery` with index `(delivery_id)`; partial UNIQUE `(type, delivery_id) WHERE status IN ('OPEN','IN_PROGRESS') AND delivery_id IS NOT NULL` (one open item per type and delivery). The type CHECK is widened with the P6 types by P6-05.

**P6-05** (migration `20270101160000_review_item_custody_types`; custody specification §8.6, **OP-17**): type CHECK widened with `EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP` (contracts `REVIEW_ITEM_TYPES`; the custody-raised ones are `DELIVERY_REVIEW_ITEM_TYPES`); new subject CHECK `ops_review_item_delivery_chk`: `type NOT IN (those five) OR (delivery_id IS NOT NULL AND booking_id IS NOT NULL)` (each names its delivery and booking, custody §8.6 "Keys"). One open item per type and delivery is the P6-01 partial unique.

### 2.2 Grants and orphan checks

Platform spec §2.2 defaults; no DELETE. `source_event_id` references `plt_outbox` ids without an FK (different lifetime); it is a dedupe key, not checked by the nightly orphan job (schema §9.2 lists FK-less references; **OP-11** adds it to that list as "not checked"). The same holds for `ops_support_case.source_event_id` (P6-01, schema v1.19 §9.2). Support-case tables: platform defaults (`SELECT, INSERT, UPDATE` on `ops_support_case`); `ops_support_message` is append-only (`SELECT, INSERT`, trigger rejects UPDATE/DELETE).

### 2.3 Lock order

`ops_review_item` FOR UPDATE at **rank 0** (arch §7.2 "case rows"), then the owning module's command runs its own ranks (e.g. `rte_trip` rank 6). Staff rows (rank 0.5) are not locked by these commands.

### 2.4 Support-case core (P6-01; custody specification §2.1, §3.5, §11, **OP-17**)

The support-case model is specified in custody specification §11 (P6 builds it because the recipient report is its first user); this section records the tables backoffice owns.

| Table | Columns, types and constraints |
|---|---|
| `ops_support_case` (std) | `raised_by_type text NOT NULL` CHECK `SUPPORT_CASE_RAISED_BY_TYPES` (`USER`, `RECIPIENT`, `STAFF`); `user_id`, `delivery_id`, `booking_id`, `trip_id` `uuid NULL` FKs (backoffice → lower); `category text NOT NULL` CHECK `SUPPORT_CASE_CATEGORIES` (`RECIPIENT_REPORT`, `ACCOUNT_RECOVERY`, `CUSTODY`, `BOOKING`, `PAYMENT`, `PRIVACY_CORRECTION`, `OTHER`); `status text NOT NULL DEFAULT 'OPEN'` CHECK `SUPPORT_CASE_STATUSES` (`OPEN`, `IN_PROGRESS`, `WAITING_ON_USER`, `RESOLVED`, `CLOSED`); `assigned_staff_id uuid NULL` FK → `idn_staff_user`; `resolved_at timestamptz NULL`; `source_event_id uuid NULL` UNIQUE (replay key of subscriber-opened cases). CHECKs: `user_id IS NOT NULL OR delivery_id IS NOT NULL`; `raised_by_type <> 'RECIPIENT' OR delivery_id IS NOT NULL`; `status NOT IN ('RESOLVED','CLOSED') OR resolved_at IS NOT NULL`. Indexes `(status, created_at)`, and one per FK column |
| `ops_support_message` (append) | `case_id uuid NOT NULL` FK → `ops_support_case`; `author_type text NOT NULL` CHECK `SUPPORT_AUTHOR_TYPES` (`USER`, `RECIPIENT`, `STAFF`, `SYSTEM`); `author_id uuid NULL` (user, staff or delivery id) with CHECK `author_type = 'SYSTEM' OR author_id IS NOT NULL`; `body_enc bytea NOT NULL` (AAD `ops_support_message.body_enc:<id>`; personal data only here). Index `(case_id, created_at)` |

Lock order: `ops_support_case` FOR UPDATE at rank 0 (arch §7.2 "case rows", `lock-order.ts` ✓). State changes write `ops_state_event` with `aggregate_type = 'support_case'` (`SUPPORT_CASE_AGGREGATE`). Tests: T-DB-CUS-01 (custody specification §21).

**Built in P6-07** (custody specification §11): `application/support-cases.ts` — `SupportCases.openCase(input)` is the `BackofficeSupport.openCase` of custody §11.1 (internal to backoffice: nobody below may import it; the user routes of P8-05 and the commands of P9-07 call it in-module). One transaction (joins the caller's): the case `OPEN` with `source_event_id` (`ON CONFLICT (source_event_id) DO NOTHING` → null on a replay), the first message (body encrypted, AAD as above), the state event `— → OPEN` (cause = the category, actor SYSTEM); metric `backoffice.support_case.opened_total{category}`. Subscribers (`application/support-case-subscriber.ts`, worker only; §14): the recipient report (text read through `CustodyReports.get`, author `RECIPIENT` = the delivery id; every report until P8-03, **OP-8**), `access.recovery.rematch_failed` (author `SYSTEM`, body "Selfie re-match failed (`<purpose>`, `<cause>`)", codes only) and `custody.delivery.exception_opened` (the traveler's description through `CustodyReports.getException`, author `USER` = the traveler). A missing report row logs a warning with the id only and opens nothing. Staff reads (§11, **OP-29**): `GET /admin/support-cases?deliveryId=&userId=&status=&cursor=&limit=` (newest first, `(created_at, id)` keyset cursor; `status` one value or a comma list, default every status; ids, codes and times only) and `GET /admin/support-cases/{id}` (messages decrypted, the state history, one `SUPPORT_CASE_VIEW` audit row per read with ids and counts only). Tests: T-SUP-01 … 03 (custody specification §21, `test/custody/recipient.test.ts`).

---

## 3. Review-item state machine

| From | To | Command | Notes |
|---|---|---|---|
| — | OPEN | subscriber (§4) | `sla_due_at` per §5.1 |
| OPEN | IN_PROGRESS | `start` (staff opens the item for work) | the staff actor is in the state event (no assignee column, **OP-2**) |
| OPEN, IN_PROGRESS | DECIDED | `decide` (type-specific, §6) | `decision`, `decided_by_staff_id`, `decided_at` |
| DECIDED | CLOSED | same transaction as `decide` when the decision needs no follow-up (every P3 decision) | later types may close later (e.g. after a refund runs) |
| OPEN, IN_PROGRESS | CLOSED | `closeMoot` — the subject no longer needs a decision (trip cancelled, expired or completed) | decision `SUBJECT_CLOSED`, actor SYSTEM or staff (**OP-3**) |

Each transition: conditional UPDATE, zero rows → `STATE_CONFLICT` (`currentStatus`); one `ops_state_event` (cause = command or decision) in the same transaction. Any write that sets a new `sla_due_at` also sets `sla_alerted_at = NULL` (arch §7.6, P3-08).

---

## 4. Subscriber framework (P3-08)

### 4.1 Mapping

A registry `REVIEW_ITEM_SOURCES` maps an event name to `{ type, keyFields, slaPolicy }`. Each mapping is a kernel event handler (`@OnEvent`, worker) named `backoffice.open-review-item-<type in kebab case>` (as built in P3-08: the kernel's handler-name rule allows only lower case, digits and hyphens after the module, platform spec §5.3) that inserts an item with `source_event_id = event.id` and `ON CONFLICT DO NOTHING` — any unique conflict: the same event again (`source_event_id`, replay-safe in addition to `plt_processed_event`) or an open item of the type for the trip (§4.2). P3 registers one mapping:

| Event | Type | Keys | SLA |
|---|---|---|---|
| `network.trip.distance_fallback` ✓ | `ROUTE_DISTANCE_FALLBACK` ✓ (handler `backoffice.open-review-item-route-distance-fallback`) | `trip_id = payload.tripId` | §5.1 |
| `marketplace.reliability.threshold_reached` ✓ (P4-08a, **OP-21**) | `RELIABILITY_REVIEW` ✓ (handler `backoffice.open-review-item-reliability-review`) | `user_id = payload.travelerId` | §5.1 |
| `money.beneficiary.name_review_needed` ✓ (P5-08, money specification **OP-14**) | `BENEFICIARY_NAME_REVIEW` ✓ (handler `backoffice.open-review-item-beneficiary-name-review`) | `user_id = payload.personId` | §5.1 |
| `custody.delivery.early_delivered` ✓ (P6-05, custody specification §8.6, **OP-17**) | `EARLY_DELIVERY` (handler `backoffice.open-review-item-early-delivery`) | `delivery_id`, `booking_id` from the payload | §5.1 |
| `custody.delivery.overdue` ✓ (P6-05) | `DELIVERY_OVERDUE` (handler `backoffice.open-review-item-delivery-overdue`) | `delivery_id`, `booking_id`; `trip_id` read through `CustodyDeliveries.get` (the event carries no trip) | §5.1 |
| `custody.delivery.photo_missing` ✓ (P6-05; emitted from P6-06) | `PHOTO_MISSING` (handler `backoffice.open-review-item-photo-missing`) | `delivery_id`, `booking_id` | §5.1 |
| `custody.delivery.sync_overdue` ✓ (P6-05; either cause) | `HANDOVER_SYNC_OVERDUE` (handler `backoffice.open-review-item-handover-sync-overdue`) | `delivery_id`, `booking_id` | §5.1 |
| `custody.delivery.packing_gap` ✓ (P6-05) | `PACKING_GAP` (handler `backoffice.open-review-item-packing-gap`) | `delivery_id`, `booking_id` | §5.1 |

Later phases add rows (arch §7.5 event → type mapping) without changing the framework.

### 4.2 Duplicates per trip

A trip can fall back again (edit before booking, network spec §4.4) while its item is still open. The insert then hits the partial unique `(type, trip_id)` for open items: the handler leaves the open item in place (no new item, `sla_due_at` unchanged) and records nothing else; the queue shows the trip's current fallback segments read live from network. A fallback after the previous item was CLOSED opens a new item. `RELIABILITY_REVIEW` follows the same rule per traveler (partial unique `(type, user_id)`, P4-08a): a second `threshold_reached` while a review is open opens nothing; after it is DECIDED or CLOSED, a new one opens an item. `BENEFICIARY_NAME_REVIEW` does the same per person (partial unique `(type, user_id)`, P5-08): a second name mismatch while a review is open opens nothing (the reviewer reads the person's pending accounts from money). The five custody types (P6-05) do the same per delivery (partial unique `(type, delivery_id)`, P6-01): a second event of the type while an item is open for the delivery opens nothing; custody's own markers (`sync_alerted_at`, `overdue_alerted_at`, the photo `flagged_at`, the packing-gap state event) already send each fact once.

---

## 5. SLA sweeper (P3-08, arch §7.6)

### 5.1 SLA values

`sla_due_at` = `created_at + REVIEW_ITEM_SLA[type]`; for `ROUTE_DISTANCE_FALLBACK` the earlier of `created_at + 24 h` [PROPOSED] and the trip's `first_departure_at − 2 h` (an unreviewed fallback should be looked at before the trip runs); never earlier than `created_at` (a trip leaving within the margin is due at once), and `created_at + 24 h` when the trip has no departure yet (P3-08 as built). For `RELIABILITY_REVIEW`, `created_at + 24 h` [PROPOSED] (P4-08a, marketplace specification §8.3, **OP-21**). For `BENEFICIARY_NAME_REVIEW`, `created_at + 24 h` [PROPOSED] (P5-08, money specification **OP-14**). The custody types (P6-05, custody specification §22, **OP-17**) [PROPOSED]: `EARLY_DELIVERY` `created_at + CFG-DISPUTE-SLA-DAYS` (read at creation; arch §8.9; 5 days), `DELIVERY_OVERDUE` 2 h, `PHOTO_MISSING` 24 h, `HANDOVER_SYNC_OVERDUE` 1 h, `PACKING_GAP` 24 h. No PRD config key exists for review-item SLAs (**OP-4**).

### 5.2 `backoffice.sweep-review-item-sla`

- Every 15 min (arch §7.6), via kernel `sweep.run({ sweeper: 'backoffice.sweep-review-item-sla', listDue, lease, work })`.
- `listDue(now)`: ids from the due index (`sla_due_at ≤ now`, `sla_alerted_at IS NULL`, status OPEN or IN_PROGRESS), oldest first, batch 100.
- `work(id)`: one short transaction; lock the item FOR UPDATE (rank 0); re-check the due condition (another worker or a decision may have changed it); set `sla_alerted_at = now`; emit `backoffice.review_item.sla_breached { reviewItemId, type, overdueSeconds }` (new, **OP-5**) and, after the commit, increment `backoffice.review_item.sla_breached_total{type}` and raise the interim ops alert `backoffice.review-item-sla-breached` (an error log line naming the alert and a Sentry event grouped by type, as the comms and messaging alerts; platform spec §9.3). **No status change** (arch §7.6 "alert and escalation only").
- Each run also reports the gauges `backoffice.review_item.open{type}` and `backoffice.review_item.oldest_age_seconds{type}` (§15) (P3-08 as built).
- Result: each item alerts once per SLA period; a CLOSED or DECIDED item never alerts; a new `sla_due_at` (set NULL on `sla_alerted_at`) alerts again once (P3-08, P3-11).
- Escalation "in the ops queue": the queue lists breached items first with an "Overdue" flag (`sla_alerted_at IS NOT NULL`).

---

## 6. Route-distance queue (P3-10a; App Flow §11.1 `/admin/routes`, §11.2)

- List: open `ROUTE_DISTANCE_FALLBACK` items (OPEN, IN_PROGRESS), overdue first then oldest, with `network.routes.listReview(tripIds)` facts: mode, cities, stops, which segments fell back, the city-pair distance used, first departure.
- Detail: the item, its state events, and `trips.getFacts` stops with `cumDistanceM` and `distanceSource`.
- **Accept fallback** (`ROUTE_DISTANCE_DECIDE`, decision `ACCEPT_FALLBACK`): one transaction — item FOR UPDATE (rank 0), status OPEN/IN_PROGRESS else `STATE_CONFLICT`; `network.routes.acceptFallback(tripId, staff)`; item → DECIDED → CLOSED; audit (reason code, before/after: `distance_review` true → false).
- **Override segment distance** (`ROUTE_DISTANCE_DECIDE`, decision `OVERRIDE_SEGMENT`): body `{ fromSeq, toSeq, distanceM, reason, note? }` (`toSeq = fromSeq + 1`, `distanceM` 1…5,000,000); one transaction — item FOR UPDATE; `network.routes.overrideSegment(...)` (network spec §7.4: writes `OPS_OVERRIDE` segment, recomputes later stops, clears `distance_review` when no fallback is left). If `distance_review` is now false the item → DECIDED → CLOSED (decision `OVERRIDE_SEGMENT`); otherwise the item stays OPEN/IN_PROGRESS and the response lists the remaining fallback segments, so staff can override the next one or accept the rest (**OP-7**: one item per trip, several overrides). Each override is audited with before/after distances.
- Trip already terminal → network returns `STATE_CONFLICT`; staff use `closeMoot` (§3, **OP-3**).
- Existing quotes and bookings keep their distances (PRICE-003, network spec §7.4).

---

## 7. Ticket queue (P3-10a, TRIP-002; App Flow `/admin/tickets`)

Tickets are not review items: the queue reads `rte_ticket_proof` rows through network (schema §8.4: review items are "ops queue items that have no table of their own").

- List (`TICKET_REVIEW_DECIDE`): `network.tickets.listPending` — current proofs in PENDING whose OCR finished (or was unavailable), trips not EXPIRED/CANCELLED; oldest first; per row: mode, train/bus number, travel date, origin → destination, OCR status, mismatch hints (`nameMatch`, `dateMatch`, `numberMatch`, `routeMatch`), age.
- Detail: `network.tickets.getForReview(proofId, staff, purpose)` → OCR result, trip facts, the KYC name comparison **result** (never the legal name, network OP-11), a 5-minute download URL for the ticket image (`files.createDownloadUrl`), and the PNR — every detail read writes `rte_sensitive_access` `PNR_VIEW` (network spec §9, §11.2). `purpose` = `TICKET_REVIEW` (constant).
- **Approve** (decision APPROVE): `network.tickets.decide(proofId, 'APPROVE', null, staff)` in the request's transaction → trip PENDING_VERIFICATION → PUBLISHED (re-checks account, KYC, lead time, switches; a failure is returned to staff as the typed error) or proof only when the trip is still DRAFT.
- **Reject** (REJECT, reason required) / **Ask to resubmit** (ASK_REUPLOAD, reason required): trip → DRAFT, `network.trip.ticket_rejected` → comms notifies the traveler (TRIP-002).
- Audit for each decision (reason code, proof id, trip id, before/after statuses). Idempotent.
- SLA: no config key and no review item; the queue shows age and the metric `network.ticket.pending_age_seconds` alerts (network spec §15, **OP-8**).

---

## 8. KYC review queue (P3-10a, KYC-002; App Flow `/admin/kyc`)

KYC records in IN_REVIEW are the queue (access owns `kyc_record`; schema §5.8 `decided_by_staff_id` "manual review"). Backoffice calls new access contracts (**OP-1**):

| Contract (access) | Behaviour |
|---|---|
| `kyc.listInReview({ cursor })` | IN_REVIEW records, oldest first: `{ kycRecordId, userId, cause (KYC_IN_REVIEW_CAUSES ✓), method, faceScoreBp, docType, docLast4, duplicateMatches: count, inReviewSince, slaDueAt = inReviewSince + CFG-KYC-REVIEW-SLA }` — no names |
| `kyc.getForReview(kycRecordId, staff, purpose)` | adds legal name and DOB (decrypted), provider result and attempt history (`kyc_attempt` status, `face_score_bp`, `failure_reason`), duplicate signals with the **matched** record's masked facts (KYC status, `doc_last4`, created date; no name), and document images "where the provider returns them" (KYC-002) through a KYC port method `getReviewMaterial(providerRef)` (stub: none, **OP-9**). Writes `idn_sensitive_access` `STAFF_REVEAL` rows for `legal_name` and `dob` with the staff actor and purpose, in the same transaction |
| `kyc.decideReview(kycRecordId, decision, input, staff)` | §8.1 |

### 8.1 Decisions (`KYC_REVIEW_DECIDE`, ⚠ O, SA — PRD §3.5 "KYC approve / reject (manual)")

All in one transaction: `kyc_record` FOR UPDATE (rank 1, after `idn_user` share); status must be IN_REVIEW else `STATE_CONFLICT`; `decided_by_staff_id = staff`; `kyc_state_event` with cause = decision; audit with reason code.

| Decision | Input | Effect |
|---|---|---|
| `APPROVE` | `reason`; `legalName` and `dob` **required** when the record has none (cause `NAME_UNREADABLE` or missing DOB), else optional corrections refused | → VERIFIED, `verified_at`, display name from the legal name (as auto-pass, access §8.3); a VERIFIED record with the same `dedup_key_hmac` (partial UNIQUE, schema §5.8) → `STATE_CONFLICT` with `extra.cause = 'DUPLICATE_VERIFIED_IDENTITY'` (the reviewer must reject); emits `access.kyc.verified` ✓ (comms, resume) |
| `REJECT` | `reason ∈ KYC_REVIEW_REJECT_REASONS` (`DOCUMENT_UNREADABLE` ✓, `FACE_MISMATCH` ✓, `DUPLICATE_IDENTITY`, `UNDER_AGE` ✓, `SUSPECTED_FRAUD`, `OTHER`), note | → REJECTED, `outcome_reason`, `retries_used + 1`; `DUPLICATE_IDENTITY` and `SUSPECTED_FRAUD` set `retries_used = CFG-KYC-MAX-RETRIES` (no self-service retry; support path) (**OP-10**); emits `access.kyc.rejected` ✓ with `retriesLeft` |
| `REQUEST_RESUBMISSION` | `reason ∈ { DOCUMENT_UNREADABLE, FACE_UNCLEAR, WRONG_DOCUMENT, OTHER }`, note | → REJECTED with `outcome_reason = 'RESUBMISSION_REQUESTED'` and **no** retry counted, so `POST /kyc/sessions` is allowed again (access §8.2 rule for REJECTED with retries left) (**OP-10**); emits `access.kyc.rejected` with `retriesLeft` and `outcomeReason` |

Duplicate-identity flags for trust are P8. The resume action stored on the attempt is carried by `access.kyc.verified` as in auto-pass.

### 8.2 KYC SLA

`CFG-KYC-REVIEW-SLA` ✓ (24 h) is shown per item (`slaDueAt`) and alerted by a gauge `access.kyc.in_review_oldest_seconds` > SLA (no sweeper and no review item for KYC; Plan §5 lists none) (**OP-8**).

---

## 9. Vehicle-document queue (P3-10a; network OP-14 and OP-6 accepted)

A "Vehicles" tab in `/admin/kyc`: list `network.vehicles.listPendingDocuments`, detail `vehicles.getDocumentForReview` (document image download URL, decrypted number and name on document, KYC name comparison result; audited by the command, network spec §11.2), decisions `APPROVE` (with `nameMatchConfirmed` when the comparison is not MATCH) and `REJECT` (reason `UNREADABLE`, `NAME_MISMATCH`, `EXPIRED`, `WRONG_DOCUMENT`, `OTHER`) through `vehicles.decideDocument`; staff command `VEHICLE_REVIEW_DECIDE` (⚠ O, SA) (**OP-6**).

---

## 10. Staff commands (contracts `permissions.ts`)

| Command | Roles | Mode | PRD §3.5 row |
|---|---|---|---|
| `KYC_REVIEW_DECIDE` | OPS, SENIOR_ADMIN | AUDITED ⚠ | "KYC approve / reject (manual)" ✓ |
| `TICKET_REVIEW_DECIDE` | OPS, SENIOR_ADMIN | AUDITED ⚠ | none yet — App Flow §11.2 "KYC, tickets" (**OP-12**) |
| `ROUTE_DISTANCE_DECIDE` | OPS, SENIOR_ADMIN | AUDITED ⚠ | none yet — App Flow §11.2 "Route distance" (**OP-12**) |
| `VEHICLE_REVIEW_DECIDE` | OPS, SENIOR_ADMIN | AUDITED ⚠ | none (**OP-6**) |
| `SUPPORT_CASE_VIEW` (P6-07) | SUPPORT, OPS, SENIOR_ADMIN | AUDITED (✅; the detail read writes its own audit row) | "View support cases" (PRD v2.20, custody **OP-29**) |
| `DELIVERY_VIEW` (P6-09a) | SUPPORT, OPS, FINANCE, SENIOR_ADMIN | AUDITED (👁 view only; the detail read writes its own audit row, the list none) | "View delivery details" (custody **OP-33**); a 👁 cell permits a read command (the permission-map test reads ⚠, ✋, ✅ and 👁) |

Read routes of a queue use `@Staff(<that queue's decide command>)` for the role check; reads write no audit row (only the sensitive-access rows of §7, §8), and a refused read records `AUTHZ_DENIED` like any staff route (platform spec §7.4) (**OP-13**). Every decision requires `reason` matching `STAFF_REASON_CODE` ✓ (and the per-decision enum where listed) plus an optional `note` (≤ 500 chars, stored in the audit row).

---

## 11. Endpoints (`admin.<domain>/api/v1/admin`)

All mutations: `Idempotency-Key` required; kernel write limit. Cursor pagination on lists. None of these routes exist in arch §9.5 by path (it lists `/admin/*` generically) — **OP-14**.

| Method + path | Actor | PRD | Request → response | Idem. | Errors |
|---|---|---|---|---|---|
| GET /admin/review-items | `@Staff(ROUTE_DISTANCE_DECIDE)` in P3 (per-type command later) | ADMIN-004, TRIP-001 workflow 3 | `?type=ROUTE_DISTANCE_FALLBACK&status=OPEN,IN_PROGRESS&cursor` → `{ items: [{ id, type, status, tripId, slaDueAt, overdue, createdAt, facts }], nextCursor, counts: { open, overdue } }` | — | FORBIDDEN, VALIDATION_FAILED |
| GET /admin/review-items/{id} | as above | as above | → item, state events, trip facts with stops | — | FORBIDDEN, NOT_FOUND |
| GET /admin/support-cases (P6-07) | `@Staff(SUPPORT_CASE_VIEW)` | SUP-001 (read-only in P6; custody OP-29) | `?deliveryId&userId&status&cursor&limit` → `{ items: [ids, category, status, times], nextCursor }` | — | FORBIDDEN, VALIDATION_FAILED |
| GET /admin/support-cases/{id} (P6-07) | as above | as above | → case, messages (decrypted), state history; audited `SUPPORT_CASE_VIEW` | — | FORBIDDEN, NOT_FOUND |
| GET /admin/deliveries (P6-09a) | `@Staff(DELIVERY_VIEW)` | ADMIN-005, App Flow §11.1 (custody §13) | `?view=today\|overdue\|pending-sync\|claims\|exceptions\|early&cursor&limit` → `{ view, asOf, items: [ids, statuses, times, flags, stages, pending reports, open review items, support-case counts], nextCursor }`; `early` from the open `EARLY_DELIVERY` items (keyset `(created_at, delivery_id)`), the other views from `CustodyMonitor.list` | — | FORBIDDEN, VALIDATION_FAILED |
| GET /admin/deliveries/{id} (P6-09a) | as above | as above | → row, custody timeline, pending-sync reports, review items, support-case summaries; audited `DELIVERY_VIEW` | — | FORBIDDEN, NOT_FOUND |
| POST /admin/review-items/{id}/start | as above | — | — → `200 { status: 'IN_PROGRESS' }` | yes | STATE_CONFLICT, NOT_FOUND |
| POST /admin/review-items/{id}/route-distance/accept-fallback | `@Staff(ROUTE_DISTANCE_DECIDE)` | App Flow §11.2 | `{ reason, note? }` → `200 { status: 'CLOSED' }` | yes | STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
| POST /admin/review-items/{id}/route-distance/override | `@Staff(ROUTE_DISTANCE_DECIDE)` | App Flow §11.2 | `{ fromSeq, toSeq, distanceM, reason, note? }` → `200 { status, remainingFallbackSegments }` | yes | STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
| POST /admin/review-items/{id}/close | `@Staff(ROUTE_DISTANCE_DECIDE)` | — | `{ reason }` → `200 { status: 'CLOSED' }` (moot or done, **OP-3**, **OP-7**) | yes | STATE_CONFLICT |
| GET /admin/tickets | `@Staff(TICKET_REVIEW_DECIDE)` | TRIP-002, ADMIN-004 | → `{ items, nextCursor, counts }` (§7) | — | FORBIDDEN |
| GET /admin/tickets/{proofId} | `@Staff(TICKET_REVIEW_DECIDE)` | TRIP-002 | → §7 detail (logs `PNR_VIEW`) | — | FORBIDDEN, NOT_FOUND |
| POST /admin/tickets/{proofId}/approve \| /reject \| /request-reupload | `@Staff(TICKET_REVIEW_DECIDE)` | TRIP-002 | `{ reason, note? }` (reject and re-upload: `reason ∈ TICKET_REJECT_REASONS`) → `200 { proofStatus, tripStatus }` | yes | STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND; approve also the publish re-check codes (`ACCOUNT_RESTRICTED`, `ACCOUNT_SUSPENDED`, `KYC_REQUIRED`, `TRIP_TOO_SOON`, `SERVICE_PAUSED`) |
| GET /admin/kyc/reviews | `@Staff(KYC_REVIEW_DECIDE)` | KYC-002 | → `{ items, nextCursor, counts }` (§8) | — | FORBIDDEN |
| GET /admin/kyc/reviews/{kycRecordId} | `@Staff(KYC_REVIEW_DECIDE)` | KYC-002 | → §8 detail (logs `STAFF_REVEAL`) | — | FORBIDDEN, NOT_FOUND |
| POST /admin/kyc/reviews/{kycRecordId}/approve | `@Staff(KYC_REVIEW_DECIDE)` | KYC-002 | `{ reason, legalName?, dob?, note? }` → `200 { status: 'VERIFIED' }` | yes | STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
| POST /admin/kyc/reviews/{kycRecordId}/reject | `@Staff(KYC_REVIEW_DECIDE)` | KYC-002 | `{ reason, note? }` → `200 { status: 'REJECTED', retriesLeft }` | yes | STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
| POST /admin/kyc/reviews/{kycRecordId}/request-resubmission | `@Staff(KYC_REVIEW_DECIDE)` | KYC-002 | `{ reason, note? }` → `200 { status: 'REJECTED', retriesLeft }` | yes | STATE_CONFLICT, VALIDATION_FAILED, NOT_FOUND |
| GET /admin/vehicle-documents; GET …/{id}; POST …/{id}/approve \| /reject | `@Staff(VEHICLE_REVIEW_DECIDE)` | KYC-005 | §9 (**OP-6**): approve `{ reason, nameMatchConfirmed?, note? }`, reject `{ reason ∈ VEHICLE_DOCUMENT_REJECT_REASONS, note? }` → `200 { documentStatus, vehicleStatus }` | yes (POST) | as above |

### 11.1 As built (P3-10a)

- Code: `application/{route-distance,ticket,kyc,vehicle}-queue.ts` and `queue-support.ts`; controllers `http/{review-items,tickets,kyc-reviews,vehicle-documents}.controller.ts` (HTTP process only; `BackofficeModule.forRoot({ network, access, serveHttp })`). Request and response schemas in contracts `http-admin.ts`.
- Lists: cursor pagination (`limit` 1…`REVIEW_PAGE_SIZE_MAX` = 50). Review items: `counts { open, overdue }`, `facts` = `network.routes.listReview` (incl. `tripStatus`, `distanceReview` and each fallback segment with place ids and distance); the terminal-trip filter of OP-3 is not built (the list shows `tripStatus`; a moot item is closed with `close`). Tickets: `counts { pending }` (`network.tickets.countPending`), each row with the hints and `ageSeconds`. KYC: `counts { inReview, overdue }`. Vehicle documents: no counts.
- Decisions: the queue's audit row and the owning command share the request's transaction (the idempotency interceptor's). Audit actions: `ROUTE_DISTANCE_DECIDE` (entity `ops_review_item`), `REVIEW_ITEM_START` (entity `ops_review_item`, no reason), `TICKET_REVIEW_DECIDE` (entity `rte_ticket_proof`), `KYC_REVIEW_DECIDE` (entity `kyc_record`). Vehicle decisions are audited once, by network's `vehicles.decideDocument` (`VEHICLE_REVIEW_DECIDE` with the staff reason code and note), so backoffice writes no second row.
- The review item is locked first (rank 0) and network then locks the trip (rank 6); the item's decision reuses that lock.
- Every decision needs a `reason` (`STAFF_REASON_CODE`), also approve; KYC approve answers `{ status, retriesLeft }`.
- `backoffice.decisions_total{queue,decision}` with `queue ∈ REVIEW_QUEUES` (`KYC`, `TICKET`, `ROUTE_DISTANCE`, `VEHICLE_DOCUMENT`) and the decision name (`APPROVE`, `REJECT`, `ASK_REUPLOAD`, `REQUEST_RESUBMISSION`, `ACCEPT_FALLBACK`, `OVERRIDE_SEGMENT`, `SUBJECT_CLOSED`), counted once the use case returned.
- KYC approve (access spec v1.9 §8.7): a birth date below `CFG-MIN-AGE` is refused (`under_age`; reject with `UNDER_AGE`); a staff-entered identity gets a `NAME_DOB` dedup key; the provider's face template becomes the face reference.
- Comms notifies the Travel Partner on `network.trip.verified` (`TRIP_VERIFIED` → `/trips/:id`) and `network.trip.ticket_rejected` (`TICKET_REJECTED { tripId, reason, reuploadAllowed }` → `/trips/:id/ticket`), handlers `comms.notify-trip-verified` and `comms.notify-ticket-rejected` (App Flow v1.9 §10).

---

## 12. Error codes

No new codes. Uses `STATE_CONFLICT` (access spec §12) with `currentStatus` or `extra.cause`, kernel `VALIDATION_FAILED`, `FORBIDDEN`, `NOT_FOUND`, and the network/access codes surfaced by the owning commands.

---

## 13. Events

| Event | Direction | Payload | Notes |
|---|---|---|---|
| `network.trip.distance_fallback` ✓ | consumed | `{ tripId, fallbackSegments }` | §4 |
| `marketplace.reliability.threshold_reached` ✓ | consumed (P4-08a) | `{ travelerId, restrictionId, markCount }` (marketplace specification §8.2, OP-23) | §4; comms does not subscribe (access already sends "account restricted", **OP-21**) |
| `money.beneficiary.name_review_needed` ✓ | consumed (P5-08) | `{ personId, beneficiaryId }` (money specification §17.1, OP-11) | §4; opens `BENEFICIARY_NAME_REVIEW` (money **OP-14**) |
| `custody.recipient.report_submitted` ✓, `access.recovery.rematch_failed` ✓, `custody.delivery.exception_opened` ✓ | consumed (P6-07) | custody specification §16, access specification §13 | §2.4: one support case per event (custody §11.2) |
| `backoffice.review_item.sla_breached` (new, **OP-5**) | emitted | `{ reviewItemId, type, overdueSeconds }` | no subscriber in P3 (metric and queue flag); a staff alert channel can subscribe later |
| `access.kyc.verified` ✓, `access.kyc.rejected` ✓ | emitted by access on KYC decisions | as access spec §13 | comms notifies the user |
| `network.trip.published` ✓, `network.trip.verified`, `network.trip.ticket_rejected` | emitted by network on ticket decisions | network spec §13 | comms |

---

## 14. Jobs and handlers

| Name | Kind | Schedule / trigger | Plan §5 |
|---|---|---|---|
| `backoffice.sweep-review-item-sla` | sweeper | every 15 min | ✓ P3 |
| `backoffice.open-review-item-route-distance-fallback` | handler | `network.trip.distance_fallback` | (handler; not a job) |
| `backoffice.open-review-item-reliability-review` | handler | `marketplace.reliability.threshold_reached` | (handler; not a job; P4-08a) |
| `backoffice.open-review-item-beneficiary-name-review` | handler | `money.beneficiary.name_review_needed` | (handler; not a job; P5-08) |
| `backoffice.open-review-item-{early-delivery, delivery-overdue, photo-missing, handover-sync-overdue, packing-gap}` | handlers | the five custody events of §4.1 | (handlers; not jobs; P6-05) |
| `backoffice.open-support-case-recipient-report`, `backoffice.open-support-case-rematch-failed`, `backoffice.open-support-case-exception` | handlers | the three events of §13 (P6-07) | (handlers; not jobs; §2.4) |

---

## 15. Names, config, privacy, metrics

**Config keys used:** `CFG-KYC-REVIEW-SLA` ✓ (display and alert), `CFG-KYC-MAX-RETRIES` ✓ (through access). New: review-item SLA per type (**OP-4**).

**New names for `packages/contracts`:** staff commands `KYC_REVIEW_DECIDE`, `TICKET_REVIEW_DECIDE`, `ROUTE_DISTANCE_DECIDE`, (`VEHICLE_REVIEW_DECIDE`); review-item types `ROUTE_DISTANCE_FALLBACK` ✓, `RELIABILITY_REVIEW` ✓ (P4-08a) and `BENEFICIARY_NAME_REVIEW` ✓ (P5-08) and statuses (schema); decisions `ACCEPT_FALLBACK`, `OVERRIDE_SEGMENT`, `SUBJECT_CLOSED`; `KYC_REVIEW_DECISIONS` (`APPROVE`, `REJECT`, `REQUEST_RESUBMISSION`), `KYC_REVIEW_REJECT_REASONS`, `KYC_RESUBMISSION_REASONS`, outcome reason `RESUBMISSION_REQUESTED`; event `backoffice.review_item.sla_breached`; constants `REVIEW_ITEM_SLA` (per type), `REVIEW_NOTE_MAX` (500), `TICKET_REVIEW_PURPOSE`, `KYC_REVIEW_PURPOSE`, `VEHICLE_REVIEW_PURPOSE`, `REVIEW_QUEUES`, `REVIEW_PAGE_SIZE_MAX` (50), `SEGMENT_OVERRIDE_MAX_M` (5,000,000) (P3-10a); registry `REVIEW_ITEM_SOURCES`; notification templates `TRIP_VERIFIED`, `TICKET_REJECTED` (P3-10a).

**Privacy:** queue lists never include names, phones, PNR or legal names; detail views decrypt only what the decision needs and log it (`rte_sensitive_access` `PNR_VIEW`, `idn_sensitive_access` `STAFF_REVEAL`); download URLs are short-lived (5 min) and not logged in request logs; staff notes may not contain personal data (UI hint; notes are stored in the audit row, which is masked per platform audit rules).

**Metrics:** `backoffice.review_item.open{type}`, `backoffice.review_item.oldest_age_seconds{type}`, `backoffice.review_item.sla_breached_total{type}`, `backoffice.decisions_total{queue,decision}`. **Alerts:** any `sla_breached_total` increase (warning to the ops channel, arch §13.4); `access.kyc.in_review_oldest_seconds > CFG-KYC-REVIEW-SLA`; `network.ticket.pending_age_seconds` > 12 h [PROPOSED]; sweeper not run for 1 h.

---

## 16. Stubs and test doubles

| Dependency | In P3 |
|---|---|
| Network | real network module with fake providers; fallback produced by the fake routing adapter's "no route" pairs |
| KYC review material | stub adapter returns no document images; IN_REVIEW records produced with the access stub outcomes (`INCONCLUSIVE`, `NAME_UNREADABLE`, `DUPLICATE`) |
| Time | `TestClock` for SLA due times and the 15-min sweeper |
| Postgres | Testcontainers |

---

## 17. Requirement-to-test map

| Requirement | Test | Level |
|---|---|---|
| P3-08: subscriber `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK` | **T-REV-01** publish a trip with a fallback → one OPEN item with `trip_id`, `sla_due_at`; replay of the event → still one (unique `source_event_id`); second fallback while open → no new item; after CLOSED → new item | Int |
| P3-08 / P3-11: SLA sweeper alerts once per overdue item | **T-REV-02** item past `sla_due_at` → one `sla_breached` event, `sla_alerted_at` set; second run → nothing; two workers in parallel → one alert (lease) | Int |
| P3-11: never for a closed item | **T-REV-03** DECIDED/CLOSED item past due → no alert; due index excludes it (EXPLAIN uses the partial index) | Int |
| P3-11: again after `sla_due_at` changes | **T-REV-04** alerted item gets a new `sla_due_at` → `sla_alerted_at` NULL in the same tx; alerts once more after the new due time | Int |
| arch §7.6: sweeper makes no state change | covered by T-REV-02 (status unchanged) | Int |
| TRIP-002: ops approve; trip → PUBLISHED | **T-REV-05** `/admin/tickets/{id}/approve` on a PENDING_VERIFICATION trip → PUBLISHED, `network.trip.published`, audit row with reason; staff without the role → 403 + `AUTHZ_DENIED`; approve while `SWITCH-MODE-TRAIN` paused → `SERVICE_PAUSED`, trip unchanged | Int |
| TRIP-002: ops reject (reason) or ask for a new upload; rejected → DRAFT, traveler notified | **T-REV-06** reject and request-reupload → trip DRAFT, proof status and reason, `network.trip.ticket_rejected` → comms notification queued (WhatsApp template `TICKET_REJECTED`); missing reason → `VALIDATION_FAILED` | Int |
| TRIP-002 / D-07: PNR only to ops; view logged | **T-REV-07** ticket detail returns the PNR and writes one `PNR_VIEW` row per read with staff id and purpose; list contains no PNR | Int |
| KYC-002: queue shows provider result, face score, document images (when returned), duplicate flags | **T-REV-08** IN_REVIEW records (three causes) listed oldest first without names; detail shows attempt history, `faceScoreBp`, duplicate matches (masked), images empty with the stub; detail read writes `STAFF_REVEAL` rows for legal name and DOB | Int |
| KYC-002: approve | **T-REV-09** approve INCONCLUSIVE → VERIFIED, `decided_by_staff_id`, `access.kyc.verified`; NAME_UNREADABLE without `legalName` → `VALIDATION_FAILED`, with → VERIFIED and display name set; duplicate of a VERIFIED identity → `STATE_CONFLICT` `DUPLICATE_VERIFIED_IDENTITY`; record not IN_REVIEW → `STATE_CONFLICT` | Int |
| KYC-002: reject (reason code) | **T-REV-10** reject `FACE_MISMATCH` → REJECTED, retry counted, `access.kyc.rejected` with `retriesLeft`; reject `DUPLICATE_IDENTITY` → `retriesLeft` 0 and `POST /kyc/sessions` → `KYC_SESSION_NOT_ALLOWED` | Int |
| KYC-002: request resubmission | **T-REV-11** → REJECTED (`RESUBMISSION_REQUESTED`), retries unchanged, user can start a new KYC session | Int |
| KYC-002: decisions audited | **T-REV-12** each of the three decisions writes one audit row with actor, reason, masked before/after, in the decision's transaction; rollback leaves none | Int |
| KYC-002: SLA `CFG-KYC-REVIEW-SLA` | **T-REV-13** list shows `slaDueAt = inReviewSince + SLA`; gauge reports the oldest age | Int |
| App Flow §11.2 route distance: accept fallback | **T-REV-14** accept → item CLOSED with decision, trip `distance_review` false, audit | Int |
| App Flow §11.2 route distance: override segment | **T-REV-15** override one of two fallback segments → item stays open (**OP-7**) with `remainingFallbackSegments = 1`; second override → item CLOSED, trip flag cleared; OPS_OVERRIDE row has the reason | Int |
| Moot items | **T-REV-16** trip cancelled while item open → decide → `STATE_CONFLICT`; `close` with reason → CLOSED `SUBJECT_CLOSED` (**OP-3**) | Int |
| Admin common AC 1: wrong role → 403 and logged | **T-REV-17** generated authorisation matrix over the new commands and their read routes (SUPPORT, FINANCE refused; OPS, SENIOR_ADMIN allowed) | Int |
| Admin common AC 2 / BR-19: audit with actor, reason, before/after | covered by T-REV-05, T-REV-12, T-REV-14, T-REV-15 | Int |
| Admin host isolation | T-SEC-02 (access) extended with the new admin routes | Int |
| P4-08a: subscriber `marketplace.reliability.threshold_reached` → `RELIABILITY_REVIEW` (marketplace specification §8.3, **OP-21**) | **T-REV-18** threshold event → one OPEN item with `user_id`, `source_event_id`, `sla_due_at = created_at + 24 h`; replay → still one; second event while open → no new item; after CLOSED → new item | Int |
| P5-08: subscriber `money.beneficiary.name_review_needed` → `BENEFICIARY_NAME_REVIEW` (money specification §12.1, **OP-14**) | **T-REV-19** name mismatch → one OPEN item with `user_id` = the account holder, `sla_due_at = created_at + 24 h`; a second mismatch while open → no new item | Int |
| P6-05: the five custody subscribers (custody specification §8.6, **OP-17**) | **T-CSW-06** each event → one OPEN item with `delivery_id`, `booking_id` (and `trip_id` for `DELIVERY_OVERDUE`) and its SLA; redelivery → none; a second event while open → none | Int |
| Schema checks of §2.1 | **T-DB-OPS-01** CHECKs, unique `source_event_id`, partial unique open item per trip, due index definition | Int |
| P3-10 screens | **T-E2E-REV-01** staff logs in, sees a ticket in `/admin/tickets`, approves it; sees a KYC item in `/admin/kyc` and approves it; accepts a fallback in `/admin/routes` | E2E |

Deferred to their owners: the other review-item types and their tests (P7-03), their decisions (P9-02), dashboard (P9-07).

---

## 18. Open points (all accepted as recommended, 13 Dec 2026)

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | KYC-002 needs access contracts to list, read (with logged reveal) and decide IN_REVIEW records; access spec v1.6 deferred the backend to P3-10a without naming them | Accept §8: `kyc.listInReview`, `kyc.getForReview`, `kyc.decideReview` in access. **Doc change:** access spec v1.7 §8, §14 |
| **OP-2** | `ops_review_item` has status IN_PROGRESS but no assignee column | Accept: IN_PROGRESS means "a staff member started it"; who and when come from `ops_state_event`; no assignment in the pilot. No doc change |
| **OP-3** | A review item whose subject ended (trip cancelled, expired, completed) has no defined exit; arch §7.6 forbids the sweeper from changing state | Accept: staff close it with `POST …/close` (decision `SUBJECT_CLOSED`); the list hides items whose trip is terminal behind a filter. Alternative: let the sweeper close moot items (doc change arch §7.6). No doc change if accepted as recommended |
| **OP-4** | No PRD config key gives the SLA of a review item; `sla_due_at` is NOT NULL | Accept: constant `REVIEW_ITEM_SLA` per type; `ROUTE_DISTANCE_FALLBACK` = min(24 h, first departure − 2 h) [PROPOSED]. Alternative: new `CFG-REVIEW-ITEM-SLA` key. **Doc change** only for the alternative (PRD Appendix A) |
| **OP-5** | The sweeper must "alert"; no document names the alert's form | Accept: event `backoffice.review_item.sla_breached` + metric and alert rule; the queue sorts overdue first. **Doc change:** architecture §7.5 catalogue |
| **OP-6** | Vehicle documents need manual review (KYC-005, no provider in the pilot) but App Flow §11.1/§11.2, PRD §3.5 and Plan P3-10a have no vehicle queue or command | Accept: Vehicles tab in `/admin/kyc`, command `VEHICLE_REVIEW_DECIDE` (⚠ O, SA), built in P3-10/P3-10a (same as network OP-14). **Doc change:** App Flow §11.1–§11.2, PRD §3.5, Plan P3-10/P3-10a |
| **OP-7** | A trip can have several fallback segments; one item per trip vs one decision per item | Accept: one item per trip; each override is audited; the item closes automatically when `distance_review` becomes false, or on "Accept fallback" (accepts the remaining fallback segments) or "Close". No doc change |
| **OP-8** | KYC and ticket queues have SLAs (KYC: `CFG-KYC-REVIEW-SLA`; tickets: none) but no review-item type and no sweeper | Accept: gauges and alert rules only (no sweeper, no items) in the pilot; tickets alert at 12 h [PROPOSED]. No doc change |
| **OP-9** | KYC-002 shows "document images (where the provider returns them)"; schema stores no document images and the KYC port has no method to fetch them | Accept: KYC port method `getReviewMaterial(providerRef)` returning short-lived image URLs or nothing; the stub returns nothing; images are never stored by GoParcel. **Doc change:** access spec §8.1 (port) |
| **OP-10** | KYC-002 "reject" vs "request resubmission" have no defined effect on retries; schema has only REJECTED | Accept §8.1: reject counts one retry (duplicate identity or suspected fraud exhaust retries); request resubmission → REJECTED with `RESUBMISSION_REQUESTED` and no retry counted. **Doc change:** access spec §3 KYC transitions note; PRD KYC-002 one line |
| **OP-11** | `ops_review_item.source_event_id` has no FK target and is not in schema §9.2's FK-less list | Accept: add it to §9.2 as "dedupe key, not checked". **Doc change:** schema §9.2 |
| **OP-12** | App Flow §11.2 gives ticket and route-distance commands to O, SA, but PRD §3.5 has rows only for KYC | Accept: add PRD §3.5 rows "Ticket approve / reject / ask for new upload" and "Route distance: accept fallback / override segment" (⚠ O, SA). **Doc change:** PRD §3.5 |
| **OP-13** | Queue read routes need a role check but are not commands; `@Staff(command)` is the only role guard | Accept: reads use `@Staff(<decide command>)` without writing an audit row (only sensitive-access rows). **Doc change:** platform spec §7.4 (one sentence: `@Staff` on a read route checks roles only) |
| **OP-14** | Arch §9.5 lists no admin paths for these queues | Accept the paths in §11. **Doc change:** architecture §9.5 |
| **OP-15** | Ticket approval re-checks publish conditions (account, KYC, lead time, switches); TRIP-002 does not say what happens when they fail at review time | Accept: approval fails with the typed error and the trip stays PENDING_VERIFICATION; it expires at departure (network OP-9) if never approved. No doc change |

---

## 19. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 13 Dec 2026 | First draft for product-owner review, against PRD v2.8, Architecture v1.14, Schema v1.5, App Flow v1.6, Implementation Plan v1.6, platform specification v1.8, access specification v1.6 and network specification draft v0.1 |
| 1.0 | 13 Dec 2026 | **Approved** by the product owner (P3 spec gate). OP-1 … OP-15 accepted as recommended; no other change from 0.1 |
| 1.1 | 28 Dec 2026 | P3-08 as built (no rule changed): §4.1 handler name `backoffice.open-review-item-route-distance-fallback` (kernel handler-name rule) and `ON CONFLICT DO NOTHING` covering both unique keys; §5.1 SLA never before `created_at`, 24 h without a departure; §5.2 the alert form (log line, Sentry event, metric) and the gauges reported by each sweeper run; §14 handler name. OP-5 and OP-11 doc changes made in Architecture v1.21 §7.5 and Schema v1.8 §9.2. **APPROVED by the product owner with the P3-08 pull request** |
| 1.2 | 28 Dec 2026 | P3-10a as built (§11.1; no rule changed): the vehicle-document queue is built (OP-6 accepted); list counts and pagination; audit actions per queue, vehicle decisions audited once by network; `decisions_total` dimensions; KYC approve refuses an under-age birth date and keys a staff-entered identity; the OP-3 terminal-trip filter is not built (lists show the trip status). OP-1, OP-9, OP-10 doc changes made in access specification v1.9; OP-6 in App Flow v1.9, PRD v2.12 §3.5 and Implementation Plan v1.12; OP-10 in PRD v2.12 KYC-002; OP-12 in PRD v2.12 §3.5; OP-13 in platform specification v1.12 §7.4; OP-14 in Architecture v1.22 §9.5. **APPROVED by the product owner with the P3-10a pull request** |
| 1.3 | 29 Dec 2026 | P4-08a (marketplace specification §8.3, **OP-21** accepted): §1.1/§1.2 the `RELIABILITY_REVIEW` type is delivered; §2.1 `user_id` FK → `idn_user` with index, type CHECK widened, CHECK `type <> 'RELIABILITY_REVIEW' OR user_id IS NOT NULL`, partial unique open review per traveler; §4.1 mapping `marketplace.reliability.threshold_reached` → `RELIABILITY_REVIEW` (handler `backoffice.open-review-item-reliability-review`); §4.2 duplicates per traveler; §5.1 SLA 24 h [PROPOSED]; §13, §14, §15 names; §17 test **T-REV-18**. Architecture v1.31 §7.5: comms is not a subscriber of `threshold_reached`. **APPROVED by the product owner with the P4-08a pull request** |
| 1.4 | 31 Dec 2026 | P5-08 (money specification §12.1, **OP-14** accepted): §1.1 the `BENEFICIARY_NAME_REVIEW` type is delivered (decision P9-07); §2.1 type CHECK widened, subject CHECK covers both user-keyed types, partial unique open name review per person; §4.1 mapping `money.beneficiary.name_review_needed` → `BENEFICIARY_NAME_REVIEW` (handler `backoffice.open-review-item-beneficiary-name-review`); §4.2 duplicates per person; §5.1 SLA 24 h [PROPOSED]; §13, §14, §15 names; §17 test **T-REV-19**. **APPROVED by the product owner with the P5-08 pull request** |
| 1.5 | 31 Dec 2026 | P6-01 (custody specification §2.1, §11, **OP-17**, part): §1.1/§1.2 the `delivery_id` FK and the support-case tables are delivered; §2.1 `delivery_id` FK → `cur_delivery`, index, partial unique open item per type and delivery; `ops_state_event` aggregate `support_case`; §2.2 `ops_support_case.source_event_id` not orphan-checked, support-case grants; new §2.4 support-case tables, value lists and lock rank. The P6 review types, SLAs and mappings (§4.1, §5.1) follow with P6-05, the support-case subscribers with P6-07 |
| 1.6 | 1 Jan 2027 | **APPROVED by the product owner with the P6-05 pull request** (custody specification §8.6, §22, **OP-17**, part): §1.1/§1.2 the five custody review-item types and their subscribers are delivered; §2.1 type CHECK widened, new subject CHECK `ops_review_item_delivery_chk` (delivery and booking named); §4.1 five mappings (`DELIVERY_OVERDUE` reads its trip through `CustodyDeliveries.get`); §4.2 one open item per type and delivery; §5.1 SLAs (`EARLY_DELIVERY` from `CFG-DISPUTE-SLA-DAYS`); §14 the five handlers; §17 row T-CSW-06 |
| 1.7 | 1 Jan 2027 | **APPROVED by the product owner with the P6-07 pull request** (custody specification §11, **OP-8**, **OP-17**, **OP-29**): §2.4 the support-case core built — `SupportCases.openCase` (replay-safe on `source_event_id`, encrypted first message, `— → OPEN` state event, metric), the three subscribers, the staff list and audited detail; §10 command `SUPPORT_CASE_VIEW` (S, O, SA; PRD "View support cases"); §13 three consumed events; §14 three handlers |
| 1.8 | 1 Jan 2027 | **APPROVED by the product owner with the P6-09a pull request** (custody specification §13, **OP-33**): §10 staff command `DELIVERY_VIEW` (S, O, F, SA; 👁 permits a read command); §11 `GET /admin/deliveries` and `GET /admin/deliveries/{id}` (composes `CustodyMonitor`, `MarketplaceMonitor`, `trips.modesOf`, own review items and support cases; `early` driven by open `EARLY_DELIVERY` items; `BackofficeModule.forRoot` with `serveHttp` now needs the marketplace instance) |

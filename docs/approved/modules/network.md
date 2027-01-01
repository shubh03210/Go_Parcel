# GoParcel — Module Specification: `network` (routes, trips, Travel Partners)

| | |
|---|---|
| Version | **1.6 — APPROVED** by the product owner with the P6-09a pull request (custody specification §13: the batch read `trips.modesOf` for the delivery monitor; 1.5 archived unchanged at `docs/archive/modules/network_v1.5.md`). 1.5 was approved by the product owner with the P4-11 pull request (marketplace specification OP-27): `PATCH /trips/{id}` and `POST /trips/{id}/cancel` are served by marketplace (§10.1); stop replacement keeps the stop rows of kept places (§4.1, OP-7); §14 read `trips.ownerView`. 1.4 (with the P4-07 pull request) archived unchanged at `docs/archive/modules/network_v1.4.md` |
| Status | Approved; in force from `docs/approved/modules/`. OP-1 … OP-27 (§18) accepted as recommended; changes they make to other approved documents are written in the pull requests of the tasks that need them (architecture §19) |
| Date | 29 Dec 2026 |
| Covers | Implementation Plan v1.6 tasks **P3-01** (network tables and views), **P3-02** (network seeds), **P3-03** (train-data and routing ports, route distance, segment cache, fallback flag, job `network.train-status`), **P3-04** (trips), **P3-05** (Travel Partner profile, vehicles and documents, `PATCH /me/travel-settings`), the network side of **P3-10a** (ticket decision and route-distance commands that backoffice calls) and the network part of **P3-11** (tests). Backend side of **P3-09** (endpoints the screens call) |
| Sources | PRD v2.8 §3.5, KYC-005, TRIP-001 … TRIP-006, ROUTE-001, ROUTE-002, INT-06, INT-07, INT-09, ADMIN-007, ADMIN-010, AUTH-005, Appendix A (`CFG-MODE-SIZE-CLASSES`, `CFG-MODE-WEIGHT-CAP`, `CFG-TRIP-MIN-LEAD`, `CFG-SHORT-HALT-WARN-MINUTES`, `CFG-TRIP-OVERDUE-GRACE`, `CFG-SEAT-REVEAL-LEAD`), PD-04, PD-16, PD-18, PD-19, PD-24, PD-26, PD-37, PD-40, PD-48, PD-59, D-06a, D-07, D-19; Architecture v1.14 §6.1–§6.4, §7.1, §7.2, §7.4–§7.7, §8.1, §8.2, §8.12, §8.14, §9.1, §9.5, §10.2, §11.3, §11.4, §12, §13.4, §19; Database Schema v1.5 §1.2, §1.3, §1.3a, §2, §7.1, §9, §10, §11, §12; App Flow v1.6 §2.4, §2.5, §3.3, §6.1–§6.3, §9, §11.1, §11.2; Implementation Plan v1.6 §2, P3, P4-05, P4-07, P4-11, §5, §8; TRD v1.6 §3 (vendor adapters: thin `fetch` clients, recorded-response contract tests); platform specification v1.8; access specification v1.6 §10, §11.3, §14; comms specification v1.1 §3.4; code read for exact names: `packages/contracts/src/{errors,events,config,switches,permissions,files}.ts`, `apps/api/src/modules/access/contracts/index.ts`, `apps/api/src/modules/backoffice/`, `apps/api/prisma/raw-objects.yaml` |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents (architecture §19 step 1). Where an approved document already says something, this spec cites it and does not repeat the rule.
- Anything that would **change** an approved document is not decided here. It is listed in **§18 Open points**, each with a recommendation. Accepted points are written into the named document in the same pull request as the code that needs them (architecture §19 steps 3–4).
- "network" = `apps/api/src/modules/network/`, layer **L3**, owning the `rte_` and `trv_` prefixes (arch §6.1). It may call only `platform` and `access` (arch §6.3). Higher modules (shipments, marketplace, custody, trust, backoffice) call network contracts; network learns nothing from them except through calls made into it.
- Names in `code` that are states, errors, events, config keys, switch keys or staff commands are defined **only** in `packages/contracts` (architecture §19 step 4). A ✓ marks a name that already appears in an approved document; every other name is **new** and is listed in §15.
- Every mutation uses the kernel `idempotency` (platform spec §4). Every staff command that reaches network does so through backoffice, which applies kernel `authz` and `audit` (platform spec §7.3, §7.4); network commands record the staff actor they are given.
- **Vendor gate.** The train-data and routing vendors (P0-09, OQ-19) are not chosen. This spec defines **vendor-neutral ports**, a **fake adapter** for each, and an empty **sandbox adapter slot**. Everything that can only be fixed once a vendor is chosen is listed in §16.2 and in the open points; nothing here names or assumes a vendor.
- **PD-59 applies:** any message to a traveler (ticket rejected, trip verified) is a WhatsApp or in-app notification through comms; network emits events only.

---

## 1. Scope

### 1.1 In scope (P3)

| Area | Plan task | Delivered in P3 |
|---|---|---|
| Network tables, state-event tables and views (§2) | P3-01 | Full |
| Seeds: pilot cities, stations, bus stands, meeting points, city-pair distances (§2.6) | P3-02 | Full (network part; bands, prices, categories are shipments) |
| `TrainDataProvider`, `RoutingProvider`, `TicketOcrProvider` ports, fake adapters, sandbox slot (§6) | P3-03 | Ports + fakes full; sandbox adapters after the vendor choice (§16.2) |
| Route distance, segment cache, fallback flag, `network.trip.distance_fallback` (§7) | P3-03 | Full |
| Job `network.train-status` (§12) | P3-03 | Full against the fake; live polling after the vendor choice |
| Trips: draft and autosave, publish, ticket upload + OCR stub, edit rules, cancel, delay, overlap (§4, §5) | P3-04 | Full single-aggregate commands. The multi-aggregate versions (cancel REQUESTED/OFFERED bookings) are marketplace P4-11, which calls these commands |
| Publish-time switch checks and account guard (§4.3) | P3-04 | Full |
| Travel Partner profile, cash opt-in, rules acceptance, vehicles and documents (KYC-005), `PATCH /me/travel-settings` (§8) | P3-05 | Full; vehicle-document review by staff per **OP-14** |
| Commands backoffice calls for the ticket queue and the route-distance queue (§9) | P3-10a (network side) | Full |
| Read contracts for higher modules: matchable stops, cash eligibility, trip facts, stop distances (§14) | P3-01, P3-04 | Full |
| Network part of P3-11 (§17) | P3-11 | Full |

### 1.2 Out of scope here

| Item | Where it is built |
|---|---|
| Review-item core (`ops_review_item`), the queues' staff endpoints, staff commands and authorisation | backoffice specification (P3-08, P3-10a) |
| Shipments, declarations, categories, pricing, quotes, draft estimate | shipments specification (P3-06, P3-07) |
| System-cancelling REQUESTED/OFFERED bookings on a material trip edit, trip cancel or withdraw (`TRIP_CHANGED`, `TRIP_CANCELLED`) | marketplace P4-11; extended to ACCEPTED_AWAITING_PAYMENT / CONFIRMED in P7-02 |
| PUBLISHED → WITHDRAWN and back (restriction cascade, resume) | marketplace P4-07, calling `network.trips.withdraw` / `restore` (§5.8) |
| PUBLISHED/WITHDRAWN → IN_PROGRESS / EXPIRED, IN_PROGRESS → COMPLETED (time sweeps; "all deliveries terminal") | P4-05 (expiry sweeps) and custody P6 (completion check); network provides the commands (§5.9) |
| Matching queries, alerts (MATCH-001..006) | marketplace P4; network provides `rte_v_matchable_stop` (§2.5) |
| Seat reveal to the counterparty (`SEAT_REVEAL` logging) | custody P6 (handover, `CFG-SEAT-REVEAL-LEAD`); network provides the logged decrypt contract (§11.3) |
| Overdue trip escalation (`CFG-TRIP-OVERDUE-GRACE`) | custody P6 (deliveries are custody rows); network provides `last_arrival_at` |
| Ops cancel of a trip (PD-48) | backoffice P9 via marketplace (P4-11 / P7-02) |
| Screens | P3-09, P3-10 (frontend) |
| Notifications that network events cause | comms templates added per comms spec §3.4 (§13.3) |

### 1.3 Dependencies

| Needs | From | Used for |
|---|---|---|
| `requireActive(userId)` (FOR SHARE on `idn_user`), `getKycStatus(userId)` | access spec §10, §14 | publish guard (§4.3) |
| `compareLegalName(userId, candidate)` (**new**, **OP-11**) | access (spec v1.7) | ticket name match, licence name match (§5.5, §8.3) |
| Kernel `db`, `idempotency`, `outbox`, `switches`, `config`, `files`, `crypto`, `audit`, `sweep`, `jobs`, `clock`, `rateLimit` | platform spec v1.8 §3–§9 | throughout |
| Kernel `files` purposes `ticket` and `vehicle_document` (**new**, **OP-3**) | platform | §5.5, §8.3 |
| `ops_review_item` subscriber for `network.trip.distance_fallback` | backoffice (P3-08) | §7.3 |
| Comms templates for `network.trip.ticket_rejected`, `network.trip.verified` | comms (P3-09 timeframe, comms spec §3.4) | TRIP-002 "traveler notified" |

---

## 2. Database (P3-01, P3-02)

### 2.1 Tables

Columns and constraints are **exactly** schema §7.1. This section adds **types, NULL rules, defaults, indexes and checks** only. "std", "append", "sweep" are as schema §1.2. Every FK column is indexed (schema §1.3a). Anything that would add a column is an open point.

| Table | Columns (beyond std/append), with types | Indexes and constraints added here |
|---|---|---|
| `rte_city` (std) | `name text NOT NULL`, `name_hi text NULL`, `state text NOT NULL`, `centroid geography(Point,4326) NOT NULL`, `is_pilot boolean NOT NULL DEFAULT false`, `active boolean NOT NULL DEFAULT true` | UNIQUE `(name, state)` (schema); GiST `(centroid)` |
| `rte_place` (std) | `city_id uuid NOT NULL` FK, `type text NOT NULL`, `name text NOT NULL`, `name_hi text NULL`, `code text NULL`, `location geography(Point,4326) NOT NULL`, `address text NULL`, `is_public boolean NOT NULL DEFAULT true`, `active boolean NOT NULL DEFAULT true` | CHECK `type IN ('STATION','BUS_STAND','MEETING_POINT')` (schema); partial UNIQUE `(type, code) WHERE code IS NOT NULL` (schema); GiST `(location)` (schema); index `(city_id, type)` (schema); CHECK `type <> 'STATION' OR code IS NOT NULL` (a station needs its station code for schedule matching, §7.1) |
| `rte_city_pair_distance` (std) | `city_a_id uuid NOT NULL` FK, `city_b_id uuid NOT NULL` FK, `distance_m integer NOT NULL`, `updated_by text NOT NULL` | UNIQUE `(city_a_id, city_b_id)`, CHECK `city_a_id < city_b_id` (schema); CHECK `distance_m > 0`. `id` is the scope of `SWITCH-CITY-PAIR` (schema §7.1, arch §7.7) |
| `rte_segment_distance` (—) | `from_place_id uuid NOT NULL` FK, `to_place_id uuid NOT NULL` FK, `mode text NOT NULL`, `distance_m integer NOT NULL`, `source text NOT NULL`, `fetched_at timestamptz NOT NULL`, `override_reason text NULL` | PK `(from_place_id, to_place_id, mode)` (schema); CHECK `mode IN ('TRAIN','BUS','CAR')`, CHECK `source IN ('SCHEDULE','ROUTING','OPS_OVERRIDE')` (schema); CHECK `distance_m >= 0`; CHECK `(source = 'OPS_OVERRIDE') = (override_reason IS NOT NULL)`; CHECK `from_place_id <> to_place_id` |
| `rte_trip` (std, sweep) | `traveler_id uuid NOT NULL` FK → `idn_user`, `mode text NOT NULL`, `status text NOT NULL DEFAULT 'DRAFT'`, `train_number text NULL`, `travel_date date NULL` (**OP-5**), `vehicle_id uuid NULL` FK → `trv_vehicle`, `coach_enc bytea NULL`, `seat_enc bytea NULL`, `seat_position_enc bytea NULL`, `pnr_enc bytea NULL`, `cash_enabled boolean NOT NULL DEFAULT false`, `first_departure_at timestamptz NULL`, `last_arrival_at timestamptz NULL` (**OP-5**), `distance_review boolean NOT NULL DEFAULT false`, `published_at`, `withdrawn_at`, `cancelled_at` (`timestamptz NULL`), `cancel_reason text NULL` | CHECKs on `mode`, `status` (schema); exclusion constraint on `(traveler_id, tstzrange(first_departure_at, last_arrival_at))` for PENDING_VERIFICATION, PUBLISHED, WITHDRAWN, IN_PROGRESS (schema; `btree_gist`); partial index `(first_departure_at) WHERE status IN ('PUBLISHED','WITHDRAWN')` (schema); **added:** CHECK `mode = 'TRAIN' OR (train_number IS NULL AND pnr_enc IS NULL)`; CHECK `mode = 'CAR' OR vehicle_id IS NULL`; CHECK `status = 'DRAFT' OR (travel_date IS NOT NULL AND first_departure_at IS NOT NULL AND last_arrival_at IS NOT NULL AND last_arrival_at > first_departure_at)` (**OP-5**); CHECK `mode <> 'TRAIN' OR status = 'DRAFT' OR train_number ~ '^[0-9]{5}$'` (`TRAIN_NUMBER_PATTERN`, **OP-26**); CHECK `(status = 'CANCELLED') = (cancelled_at IS NOT NULL)`; index `(traveler_id, status)`; partial index `(last_arrival_at) WHERE mode = 'TRAIN' AND status IN ('PUBLISHED','WITHDRAWN','IN_PROGRESS')` for `network.train-status` (**OP-19**); partial index `rte_trip_completion_due_idx` `(last_arrival_at) WHERE status = 'IN_PROGRESS'` for `trips.listDueComplete` (v1.3, marketplace specification OP-7; P4-05) |
| `rte_trip_stop` (std) | `trip_id uuid NOT NULL` FK, `seq smallint NOT NULL`, `place_id uuid NOT NULL` FK, `sched_arrival timestamptz NULL`, `sched_departure timestamptz NULL`, `est_arrival timestamptz NULL`, `est_departure timestamptz NULL`, `halt_minutes smallint NULL`, `cum_distance_m integer NULL`, `distance_source text NULL` | UNIQUE `(trip_id, seq)` (schema); index `(place_id, sched_departure)` (schema); CHECK `distance_source IN ('SCHEDULE','ROUTING','CITY_PAIR_FALLBACK')` (schema); CHECK `seq >= 0`; CHECK `halt_minutes IS NULL OR halt_minutes >= 0`; CHECK `sched_departure IS NULL OR sched_arrival IS NULL OR sched_departure >= sched_arrival`; CHECK `(cum_distance_m IS NULL) = (distance_source IS NULL)`; UNIQUE `(trip_id, place_id)` (no duplicate stop, TRIP-001). Times and distances are NULL in DRAFT and filled before publish (§4.2) |
| `rte_trip_capacity` (—) | `trip_id uuid NOT NULL` FK, `size_class text NOT NULL`, `slots_total smallint NOT NULL`, `slots_used smallint NOT NULL DEFAULT 0`, `version integer NOT NULL DEFAULT 0` | PK `(trip_id, size_class)`; CHECK `size_class IN ('S','M','L')`; CHECK `0 <= slots_used AND slots_used <= slots_total` (schema) |
| `rte_trip_weight` (—) | `trip_id uuid PK` FK, `weight_cap_g integer NOT NULL`, `weight_used_g integer NOT NULL DEFAULT 0`, `version integer NOT NULL DEFAULT 0` | CHECK `0 <= weight_used_g AND weight_used_g <= weight_cap_g` (schema) |
| `rte_ticket_proof` (std) | `trip_id uuid NOT NULL` FK, `object_key text NOT NULL`, `sha256 bytea NULL` (set on upload completion), `ocr_status text NOT NULL DEFAULT 'NOT_STARTED'`, `ocr_result_enc bytea NULL`, `verification_status text NOT NULL DEFAULT 'PENDING'`, `reviewed_by_staff_id uuid NULL` FK, `reviewed_at timestamptz NULL`, `reject_reason text NULL` | CHECK `verification_status IN ('PENDING','VERIFIED','REJECTED','NEEDS_REUPLOAD')` (schema); index `(verification_status)` (schema); **added:** CHECK `ocr_status IN ('NOT_STARTED','DONE','FAILED','UNAVAILABLE')` (**OP-15**); CHECK `verification_status NOT IN ('REJECTED','NEEDS_REUPLOAD') OR reject_reason IS NOT NULL`; index `(trip_id, created_at)`. The **current** proof of a trip is its newest row; older rows stay for audit until retention (schema §10) |
| `rte_sensitive_access` (append) | `trip_id uuid NOT NULL` FK, `kind text NOT NULL`, `viewer_actor_type text NOT NULL`, `viewer_actor_id uuid NULL`, `booking_id uuid NULL` (no FK; schema §9.2), `purpose text NOT NULL` | CHECK `kind IN ('SEAT_REVEAL','PNR_VIEW')` (schema); index `(trip_id, created_at)` |
| `rte_state_event` (append) | as schema §1.3; `aggregate_type` `trip` | index `(aggregate_id, created_at)` |
| `trv_traveler_profile` (std) | `user_id uuid PK` FK → `idn_user`, `cash_opt_in boolean NOT NULL DEFAULT false`, `cash_opt_in_at timestamptz NULL`, `rules_accepted_at timestamptz NULL` | CHECK `NOT cash_opt_in OR cash_opt_in_at IS NOT NULL` |
| `trv_vehicle` (std) | `owner_id uuid NOT NULL` FK → `idn_user`, `registration_enc bytea NOT NULL`, `registration_hmac bytea NOT NULL`, `make_model text NOT NULL`, `colour text NOT NULL`, `status text NOT NULL DEFAULT 'PENDING'`, `verified_at timestamptz NULL` | UNIQUE `(registration_hmac)` (schema); CHECK `status IN ('PENDING','VERIFIED','REJECTED','EXPIRED')` (schema); CHECK `status <> 'VERIFIED' OR verified_at IS NOT NULL`; index `(owner_id)` |
| `trv_vehicle_document` (std) | `vehicle_id uuid NOT NULL` FK, `kind text NOT NULL`, `object_key text NOT NULL`, `number_enc bytea NULL`, `name_on_doc_enc bytea NULL`, `expires_on date NULL`, `status text NOT NULL DEFAULT 'UPLOADING'`, `reviewed_by_staff_id uuid NULL` FK, `reviewed_at timestamptz NULL` | CHECK `kind IN ('DRIVING_LICENCE','REGISTRATION','INSURANCE')` (schema); index `(vehicle_id, kind)` (schema); **added:** CHECK `status IN ('UPLOADING','PENDING','VERIFIED','REJECTED')` (**OP-14**); CHECK `kind <> 'INSURANCE' OR status = 'UPLOADING' OR expires_on IS NOT NULL` |
| `trv_state_event` (append) | as schema §1.3; `aggregate_type` `vehicle` | index `(aggregate_id, created_at)` |

Delay reasons (TRIP-005) have no column in schema §7.1 (**OP-6**).

### 2.2 Grants

Platform spec §2.2: `api_rw` and `worker_rw` get SELECT, INSERT, UPDATE on every network table; append tables (`rte_sensitive_access`, `rte_state_event`, `trv_state_event`) get SELECT, INSERT only. Stops and capacity rows are replaced by UPDATE of the same `(trip_id, seq)` / `(trip_id, size_class)` key. Shortening a DRAFT's stop list needs DELETE on `rte_trip_stop`, which schema §12 does not grant (**OP-7**). No DELETE on any other network table.

### 2.3 Lock order

Arch §7.2 ranks `trv_traveler_profile` (2), `rte_trip` (6), `rte_trip_weight` then `rte_trip_capacity` (7). The unranked network tables follow their parent (**OP-2**):

| Rank | Rows | Rule |
|---|---|---|
| 1 | `idn_user` FOR SHARE via `access.requireActive` | always first in a user command |
| 2 | `trv_traveler_profile` → `trv_vehicle` → `trv_vehicle_document` | vehicle rows locked only in vehicle commands and in trip publish (FOR SHARE on the trip's vehicle) |
| 6 | `rte_trip` FOR UPDATE (edit, publish, cancel, delay, ticket decision, distance decision); FOR SHARE in marketplace request/offer/accept (arch §7.2) | `rte_trip_stop` and `rte_ticket_proof` rows are changed **only while their trip row is locked FOR UPDATE** and are never locked on their own |
| 7 | `rte_trip_weight` → `rte_trip_capacity` (by `size_class` S, M, L) | capacity edits on a trip |
| — | `rte_segment_distance`, `rte_city_pair_distance`, `rte_place`, `rte_city` | never locked; segment cache is written by `INSERT … ON CONFLICT` in its own short transaction (§7.2) |

### 2.4 State-event causes

`rte_state_event.cause` values (new names, `TRIP_STATE_CAUSES`): `CREATED`, `SUBMITTED` (DRAFT → PENDING_VERIFICATION), `TICKET_AUTO_VERIFIED`, `TICKET_APPROVED`, `NO_TICKET_NEEDED` (car), `TICKET_REJECTED`, `TICKET_REUPLOAD_REQUESTED`, `TICKET_FIELDS_CHANGED` (**OP-8**), `CANCELLED:<reason>`, `WITHDRAWN:<restriction>`, `RESTORED`, `STARTED`, `EXPIRED`, `COMPLETED`. `trv_state_event.cause`: `CREATED`, `DOCUMENTS_SUBMITTED`, `APPROVED`, `REJECTED:<reason>`, `INSURANCE_EXPIRED`.

### 2.5 Views (P3-01; `kind: view` entries in `raw-objects.yaml`)

| View | Columns | Rule |
|---|---|---|
| `rte_v_matchable_stop` | `trip_id`, `traveler_id`, `mode`, `stop_id`, `seq`, `place_id`, `place_type`, `city_id`, `sched_arrival`, `sched_departure`, `est_arrival`, `est_departure`, `halt_minutes`, `short_halt` (`halt_minutes < CFG-SHORT-HALT-WARN-MINUTES`, value passed by the reading contract, not baked in), `cum_distance_m`, `distance_source`, `cash_enabled`, `first_departure_at`, `published_at` and `place_name` (both added in v1.1 with P4-02: the MATCH-002 tie-break "earliest published" and the concrete stop name in results; marketplace specification OP-7) | Trips in PUBLISHED only. Stops with `cum_distance_m` NOT NULL. For `mode = 'CAR'` only stops whose place is `type = 'MEETING_POINT' AND is_public AND active` (TRIP-001 AC 3). Free capacity is **not** in the view; marketplace reads it under lock (arch §7.3) through `network.capacity.get` (§14) |
| `trv_v_cash_eligibility` | `trip_id`, `traveler_id`, `cash_opt_in`, `cash_enabled`, `cash_allowed` (`cash_opt_in AND cash_enabled`) | One row per trip; read by marketplace for PAY-003/004 filters |

`short_halt` uses a config value; because a view cannot read the config snapshot, the contract `network.matchable.listStops(filter, { shortHaltMinutes })` computes it (the view returns `halt_minutes`; the column above is computed in the contract's SELECT).

### 2.6 Seeds (P3-02, ROUTE-001, ROUTE-002, ADMIN-010, PD-04)

Seed migrations (arch §16 seeds; master data changes in the pilot go through seed migrations) load: pilot cities with centroids; every railway station on the pilot corridors with its station code (`rte_place.code`); bus stands; public meeting points per pilot city (ROUTE-002); city-pair distances for every pilot pair. The station-data source is [TBD] (ROUTE-001); seeds are generated from a reviewed CSV in `apps/api/prisma/seeds/network/` and the source is recorded in the seed migration header. Fixtures for tests use the same loader with a small test corridor.

---

## 3. State machines

### 3.1 Trip (arch §7.1; TRIP-006)

| From | To | Command (§5) | Built in |
|---|---|---|---|
| — | DRAFT | `createTrip` | P3 |
| DRAFT | PENDING_VERIFICATION | `publishTrip` (train, bus: ticket present, not yet verified) | P3 |
| DRAFT | PENDING_VERIFICATION → PUBLISHED (same transaction, two state events) | `publishTrip` (car: `NO_TICKET_NEEDED`; train/bus with a VERIFIED current proof: `TICKET_AUTO_VERIFIED`) | P3 |
| PENDING_VERIFICATION | PUBLISHED | `onTicketVerified` (OCR auto-verify) or `decideTicket(APPROVE)` (staff) | P3 |
| PENDING_VERIFICATION | DRAFT | `decideTicket(REJECT \| ASK_REUPLOAD)` | P3 |
| PUBLISHED | PENDING_VERIFICATION | ticket-related edit with no live booking (**OP-8**, new transition) | P3 if accepted |
| DRAFT, PENDING_VERIFICATION, PUBLISHED | CANCELLED | `cancelTrip` | P3 (single aggregate); P4-11 wraps |
| PUBLISHED | WITHDRAWN; WITHDRAWN → PUBLISHED | `withdraw`, `restore` | command P3, caller P4-07 |
| PUBLISHED, WITHDRAWN | IN_PROGRESS; EXPIRED | `start`, `expire` | command P3, caller P4-05 |
| PENDING_VERIFICATION | EXPIRED (departure passed while unverified) | `expire` | **OP-9** |
| IN_PROGRESS | COMPLETED | `complete` | command P3, caller custody P6 |

Every transition is a conditional `UPDATE … WHERE id = :id AND status = :expected`; zero rows → `STATE_CONFLICT` with `currentStatus` (arch §7.1). One `rte_state_event` row per transition, in the same transaction.

### 3.2 Ticket proof

`PENDING` → `VERIFIED` (OCR auto-verify or staff approve) · `PENDING` → `REJECTED` (staff, reason) · `PENDING` → `NEEDS_REUPLOAD` (staff, reason). Terminal otherwise; a new upload creates a new row. `ocr_status`: `NOT_STARTED` → `DONE` | `FAILED` | `UNAVAILABLE` (**OP-15**).

### 3.3 Vehicle and documents (KYC-005)

Document: `UPLOADING` (row and upload URL created) → `PENDING` (upload verified) → `VERIFIED` | `REJECTED` (staff, **OP-14**). Vehicle: `PENDING` → `VERIFIED` when the newest DRIVING_LICENCE, REGISTRATION and INSURANCE documents are all VERIFIED and the licence name matches the KYC legal name; `PENDING` → `REJECTED` when staff reject a document with a final reason; `VERIFIED` → `PENDING` when a newer document of any kind is uploaded (re-review); `EXPIRED` per **OP-13**.

---

## 4. Trips: draft, publish (P3-04)

### 4.1 Draft and autosave (TRIP-001 workflow 1; App Flow §6.2)

- `POST /trips { mode }` creates a DRAFT (step 1). Requires a `trv_traveler_profile` with `rules_accepted_at` set; otherwise `TRAVEL_SETUP_REQUIRED` (**OP-1**, **OP-24**). No KYC needed for a draft (TRIP-001 preconditions). Route status guard: SUSPENDED → `ACCOUNT_SUSPENDED` (access §11.3).
- `PATCH /trips/{id}` autosaves any subset of the editable fields (§4.4). Draft validation is **per field** (format, master-list membership, ordering), never completeness. Locks: trip FOR UPDATE (rank 6). Stops are written as a full ordered list each time the `stops` field is sent (replace semantics; **OP-7**). A place that stays on the list keeps its stop row and id (quotes and bookings reference stop ids); its seq, times and halt are rewritten and its estimates and distance cleared. Stops whose place left the list are deleted; one that a quote or booking references cannot be deleted → `VALIDATION_FAILED` path `stops`, code `stop_in_use` (v1.5, P4-11; the traveler cancels the trip and creates a new one).
- Train prefill: `GET /trains/{number}/schedule?date=` (**OP-4**) calls `TrainDataProvider.getSchedule` (outside any transaction) and returns the stopping stations mapped to `rte_place` by station code, with arrival, departure, halt and cumulative km. The web then sends them as `stops` in `PATCH`. Stations without a master-list row are dropped and counted (**OP-16**). Provider unavailable → `200 { available: false }`; the traveler may then pick stations from the master list by hand and give times; the distance falls back (§7.1).
- Bus and car: stops from the master list (`GET /places?cityId=&type=`), arrival per stop and planned halt; `sched_departure = sched_arrival + halt_minutes` is computed server-side (arch §8.2). Car stops: `halt_minutes ≥ CFG-SHORT-HALT-WARN-MINUTES` at publish.
- Coach, seat, seat position, PNR: encrypted on write with AAD `rte_trip.<column>:<tripId>` (platform crypto). Validation: PNR `^[0-9]{10}$`; coach `^[A-Z0-9]{1,4}$` or `GEN`; GEN requires `seatPosition` (≤ 60 chars) instead of `seat` (D-07). These constants are `PNR_PATTERN`, `COACH_PATTERN`, `SEAT_POSITION_MAX`.
- Capacity: `capacity: { S?, M?, L?, weightCapG }`. Each class must be in `CFG-MODE-SIZE-CLASSES[mode]`, else `VALIDATION_FAILED` path `capacity.<class>` reason `class_not_allowed`; `weightCapG ≤ CFG-MODE-WEIGHT-CAP[mode]`, else `VALIDATION_FAILED` reason `above_mode_cap` (TRIP-001 "capacity above mode cap → field error"). At publish at least one slot and `weightCapG > 0`.
- `cashEnabled` defaults to `trv_traveler_profile.cash_opt_in` at creation; `true` is refused (`VALIDATION_FAILED` reason `cash_not_opted_in`) while the profile has not opted in (PD-19).

### 4.2 Publish completeness (checked at publish, never at autosave)

| Mode | Required |
|---|---|
| all | ≥ 2 stops; origin ≠ destination place and city; stops in strictly increasing `sched_arrival` (`VALIDATION_FAILED` path `stops[i].schedArrival` reason `not_increasing`); every stop has `sched_arrival`, `sched_departure`; capacity as §4.1; `travel_date` = local (IST) date of the origin's `sched_departure` |
| TRAIN | `train_number`; coach and (seat or GEN position); PNR; current ticket proof upload complete |
| BUS | coach (or bus seat label) and seat; current ticket proof upload complete |
| CAR | `vehicle_id` of a vehicle owned by the traveler with status VERIFIED (else `VALIDATION_FAILED` path `vehicleId` reason `vehicle_not_verified`); each stop's halt ≥ `CFG-SHORT-HALT-WARN-MINUTES` |

`first_departure_at` = origin `sched_departure`; `last_arrival_at` = destination `sched_arrival`; both set at publish.

### 4.3 Publish command (TRIP-001 workflow 2–4, arch §7.7, §8.1, §8.2, P3-04)

Order of checks (the first failure wins; whole transaction rolls back):

1. Route status guard (access §11.3): SUSPENDED → `ACCOUNT_SUSPENDED` before the use case runs.
2. **Distance resolution outside the transaction** (§7.1): provider calls happen before `db.tx`, results are cached; the outcome (distances per stop, sources, fallback flag, or "not supported") is carried into step 3.
3. `db.tx`:
   1. `access.requireActive(travelerId)` (rank 1, FOR SHARE): RESTRICTED → `ACCOUNT_RESTRICTED` with `restrictionReasons`; SUSPENDED → `ACCOUNT_SUSPENDED` (P3-04 account guard).
   2. `access.getKycStatus` ≠ VERIFIED → `KYC_REQUIRED` (`extra.kycStatus`) (TRIP-001 preconditions; KYC-001 AC 1 resume: the web sends the traveler to `/kyc?resume=PUBLISH_TRIP:<id>`, **OP-12**).
   3. Lock `trv_traveler_profile` (rank 2, FOR SHARE) and, for a car, the vehicle FOR SHARE.
   4. Lock trip FOR UPDATE (rank 6); status must be DRAFT, else `STATE_CONFLICT`.
   5. Completeness (§4.2) → `VALIDATION_FAILED` with every failing path; train/bus without a completed current ticket proof → `TICKET_REQUIRED` (TRIP-001 AC 1).
   6. `first_departure_at < now + CFG-TRIP-MIN-LEAD` → `TRIP_TOO_SOON`.
   7. Car: insurance document `expires_on` < the local date of `last_arrival_at` → `VEHICLE_INSURANCE_EXPIRED` (KYC-005 AC; "departure after the expiry date" is read as "any part of the trip after expiry", **OP-13**).
   8. Switches with `requireOnTx` (direct read, arch §7.7): `SWITCH-MODE-<mode>`; and `SWITCH-TRAVELER-ONBOARDING` when `NOT EXISTS (SELECT 1 FROM rte_trip WHERE traveler_id = :t AND published_at IS NOT NULL)`. Off → `SERVICE_PAUSED` (`extra.switchKey`).
   9. Distance outcome: "not supported" → `ROUTE_NOT_SUPPORTED`. Otherwise write `cum_distance_m`, `distance_source` on every stop, and `distance_review = true` if any stop is `CITY_PAIR_FALLBACK`.
   10. Status change: car, or train/bus whose current proof is VERIFIED → DRAFT → PENDING_VERIFICATION → PUBLISHED (two state events), `published_at = now`; otherwise DRAFT → PENDING_VERIFICATION. An exclusion violation (SQLSTATE `23P01`) on this UPDATE → `TRIP_OVERLAP`.
   11. Outbox: `network.trip.published` (when it reached PUBLISHED); `network.trip.distance_fallback` (when `distance_review` became true); `network.trip.submitted` is not emitted (no subscriber).
4. Idempotent replay returns the stored response.

Rate limit: kernel write limit. Idempotency: required.

### 4.4 Edit (TRIP-003, PD-16; arch §8.2 "Edits")

`network.trips.edit(tripId, patch, { actor, hasLiveBooking })` — the network command cannot see bookings, so the caller states whether a live booking exists (ACCEPTED_AWAITING_PAYMENT, CONFIRMED, IN_FULFILMENT). In P3 the HTTP handler passed `false` (no bookings existed before P4); from P4-11 the route is served by marketplace (marketplace specification §9.1, OP-27), which computes it and calls this command in the same transaction.

| Trip status | `hasLiveBooking` | Allowed fields | Effect |
|---|---|---|---|
| DRAFT | — | all | autosave |
| PENDING_VERIFICATION | — | all except ticket-related fields (§4.5); changing those first needs a new upload | stops/times change → distances recomputed at the next publish; trip stays PENDING_VERIFICATION |
| PUBLISHED | false | all | validation of §4.2 re-run; stops or times changed → distance recomputed in the command (fallback rules of §7); ticket-related fields changed → **OP-8**; result `material: boolean` returned to the caller (stops, times, seat, capacity below reserved) so P4-11 can cancel REQUESTED/OFFERED bookings |
| PUBLISHED | true | only capacity **increases** (and delay via §4.7) | anything else → `TRIP_LOCKED` |
| other | — | none | `STATE_CONFLICT` |

Capacity decrease below `slots_used` / `weight_used_g` → `VALIDATION_FAILED` reason `below_reserved` (the CHECK also holds). A capacity increase on a PUBLISHED trip emits `network.trip.capacity_increased` (arch §7.5). Locks: user share (1), trip update (6), weight then capacity (7).

### 4.5 Ticket upload (TRIP-001 ticket input, TRIP-002)

1. `POST /trips/{id}/ticket { contentType, byteSize }` (trip DRAFT or PENDING_VERIFICATION with the current proof REJECTED/NEEDS_REUPLOAD, or DRAFT after a rejection; mode TRAIN/BUS) → inserts `rte_ticket_proof` (PENDING, `NOT_STARTED`) and returns `{ proofId, upload: { url, headers, expiresAt } }` from `files.createUploadUrl(purpose 'ticket', key)` (**OP-3**). Object key `tickets/<tripId>/<proofId>`.
2. `POST /trips/{id}/ticket/{proofId}/complete` (**OP-4**) → `files.verifyUpload` (type, size, sha256) → sets `sha256`, emits own event `network.ticket.submitted { tripId, proofId }` (**OP-15**). Camera or file allowed (TRIP-001; D-16 does not apply).
3. Handler `network.ocr-ticket` (worker, on `network.ticket.submitted`): calls `TicketOcrProvider.extract(objectRef)` outside a transaction, then in one transaction (trip FOR UPDATE): stores `ocr_result_enc` (AAD `rte_ticket_proof.ocr_result_enc:<proofId>`), `ocr_status`, and decides:
   - **Clear match** → proof VERIFIED. Clear match = OCR confidence ≥ `TICKET_OCR_MIN_CONFIDENCE` [PROPOSED 0.9, vendor-dependent] AND date = `travel_date` AND train/bus number = trip's (train only) AND origin and destination match the trip's first and last stops' place codes or names AND `access.compareLegalName(travelerId, ocr.name)` = `MATCH`, or `NOT_PRESENT` when the ticket shows no name (TRIP-001 rule "where the ticket shows a name"). If the trip is PENDING_VERIFICATION it moves to PUBLISHED (`TICKET_AUTO_VERIFIED`) and emits `network.trip.published` and `network.trip.verified`; the publish checks of §4.3 steps 3.1, 3.2, 3.6 and 3.8 are **re-run** at this moment, and a failure leaves the trip in PENDING_VERIFICATION for ops (counted in a metric).
   - **Anything else** (mismatch, low confidence, `FAILED`, `UNAVAILABLE`) → proof stays PENDING and appears in the ticket queue (backoffice §6). TRIP-001 "ticket unreadable → manual review".
4. Stage A (`TICKET_OCR_ADAPTER=stub`): the stub returns `UNAVAILABLE`, so **every** ticket goes to manual review (Plan P3-04 "OCR stub"; PRD TRIP-002 marks manual for A).

Ticket-related fields (for **OP-8** and §4.4): `train_number`, `travel_date`, origin and destination stops, coach, seat, seat position, PNR.

### 4.6 Cancel (TRIP-004)

`POST /trips/{id}/cancel { reason, note? }`; `reason ∈ TRIP_CANCEL_REASONS` (**OP-7** b; values `PLANS_CHANGED`, `TRAVEL_CANCELLED_BY_OPERATOR`, `PERSONAL_EMERGENCY`, `OTHER`; `note` ≤ 200 chars, required for `OTHER`). Allowed from DRAFT, PENDING_VERIFICATION, PUBLISHED; otherwise `CANCEL_NOT_ALLOWED` (App Flow §6.3 shows the button only there; after pickup → support, TRIP-004 step 5). Sets `cancelled_at`, `cancel_reason`; state event `CANCELLED:<reason>`. In P3 there were no bookings; from P4-11 the route is served by marketplace (marketplace specification §9.2, OP-27; lists affected bookings, cancels REQUESTED/OFFERED with `TRIP_CANCELLED`; ACCEPTED_AWAITING_PAYMENT/CONFIRMED from P7-02). Locks: user share (1), trip update (6). No account guard on cancel (a restricted traveler may still cancel).

### 4.7 Delay (TRIP-005)

`POST /trips/{id}/delay { delayMinutes, fromSeq?, reason }`; `delayMinutes` 1…1440; `fromSeq` defaults to the next stop not yet departed; `reason ∈ { OUTSIDE_CONTROL, OWN }` ("Outside my control" / "My reason", App Flow §6.3). Allowed while PUBLISHED, WITHDRAWN, IN_PROGRESS (also with a live booking, PD-16). Shifts `est_arrival` / `est_departure` of stops `seq ≥ fromSeq` by `delayMinutes` from their current estimate (or schedule when NULL). Scheduled times never change (overlap and sync deadlines stay on scheduled times, arch §8.2). Emits `network.trip.delay_reported { tripId, fromSeq, delayMinutes, reason, source: 'TRAVELER' }`. The reason is stored per **OP-6**. Locks: trip update (6). No account guard (a restricted traveler must still be able to report a delay of a running trip).

### 4.8 Reads

`GET /trips` (own, newest first, cursor), `GET /trips/{id}` (own): status, mode, stops with times, halt, short-halt flag, distance and source, capacity totals and used, `cashEnabled`, `distanceReview`, ticket `{ status, rejectReason }`, `coach`, `seat`/`seatPosition` decrypted for the **owner** (no access row: own data, as access §7.4), **`pnrSet: boolean` only — the PNR is never returned by any user API, owner included** (D-07 "never shown to anyone except ops"; TRIP-001 AC 2). Cursor pagination per platform conventions.

---

## 5. Trip commands offered to higher modules (P3-04, used from P4)

All run on the caller's transaction (`db.tx` joins) and assume the caller holds the higher-ranked locks.

| Command | Effect | First caller |
|---|---|---|
| `trips.edit(tripId, patch, { actor, hasLiveBooking })` → `{ material }` | §4.4 | marketplace P4-11 |
| `trips.cancel(tripId, reason, actor)` | §4.6 | marketplace P4-11; backoffice ops cancel P9 |
| `trips.withdraw(tripId, cause)` / `trips.restore(tripId)` | PUBLISHED ↔ WITHDRAWN; restore only before `first_departure_at` | marketplace P4-07 |
| `trips.start(tripId)` / `trips.expire(tripId)` | → IN_PROGRESS / EXPIRED | P4-05 sweeps |
| `trips.complete(tripId)` | IN_PROGRESS → COMPLETED (caller asserts every delivery terminal) | custody P6 |
| `trips.listDueStart(now)`, `trips.listDueExpire(now)` | sweeper read contracts (arch §7.6) | P4-05 |
| `trips.listDueComplete(now)` (v1.3, marketplace specification OP-7) | sweeper read contract: IN_PROGRESS trips with `last_arrival_at ≤ now`, in arrival order (due index §2.1) | P4-05 (`marketplace.sweep-trip-progress`) |
| `trips.listIdsByTraveler(travelerId, statuses)` (v1.4, marketplace specification OP-7) | read contract: the traveler's trip ids in the given statuses, by id (index `(traveler_id, status)`) | P4-07 (cascade: PUBLISHED; resume publish: WITHDRAWN) |
| `capacity.reserve(tripId, sizeClass, weightG)` / `capacity.release(...)` | `version`-checked UPDATE of weight then capacity (rank 7); `CAPACITY_UNAVAILABLE` ✓ when full | marketplace P4 |

---

## 6. Ports and adapters (P3-03, INT-06, INT-07, INT-09)

### 6.1 Ports (`modules/network/routes/domain/ports.ts`)

```
interface TrainDataProvider {
  getSchedule(trainNumber: string, date: LocalDate): Promise<TrainSchedule | ProviderUnavailable | NotFound>
  getRunningStatus(trainNumber: string, date: LocalDate): Promise<RunningStatus | ProviderUnavailable | NotFound>
}
TrainSchedule = { trainNumber, date, stops: [{ stationCode, arrival: LocalDateTime | null, departure: LocalDateTime | null,
                  haltMinutes, dayOffset, cumulativeDistanceM }] }   // only scheduled stops; origin arrival = null, destination departure = null
RunningStatus = { asOf: Instant, stops: [{ stationCode, estArrival: Instant | null, estDeparture: Instant | null, actualDeparted: boolean }] }

interface RoutingProvider {
  distance(from: GeoPoint, to: GeoPoint, mode: 'BUS' | 'CAR'): Promise<{ distanceM } | ProviderUnavailable | NoRoute>
}

interface TicketOcrProvider {
  extract(object: FileRef, mode: 'TRAIN' | 'BUS'): Promise<{ name?, date?, number?, origin?, destination?, confidence } | ProviderUnavailable>
}
```

Rules: every adapter is a thin `fetch` client with a timeout (`NETWORK_PROVIDER_TIMEOUT_MS` [PROPOSED 4000]) and at most one retry on network error (TRD §3); never called inside a database transaction; errors are mapped to `ProviderUnavailable` and counted (§15 metrics). Personal data never goes to train-data or routing providers (only train numbers, dates, coordinates). The ticket image goes only to the OCR provider (INT-09; DPA required before a live OCR adapter, **OP-25**).

### 6.2 Adapters

| Env | Values | `local` / `ci` default | Stage A (staging, alpha) | Stage P |
|---|---|---|---|---|
| `TRAIN_DATA_ADAPTER` | `fake`, `sandbox` (slot) | `fake` | `sandbox` once chosen; `fake` until then | live adapter (after vendor) |
| `ROUTING_ADAPTER` | `fake`, `sandbox` (slot) | `fake` | as above | live |
| `TICKET_OCR_ADAPTER` | `stub`, `sandbox` (slot) | `stub` | `stub` (manual review, TRIP-002 "A (manual)") | live (after vendor) |

- `FakeTrainDataAdapter`: reads fixture schedules from `apps/fake-providers` (TRD local stack) or in-process fixtures in tests, keyed by `(trainNumber, weekday)`; running status from a fixture timeline that tests can advance (`TestClock`); fixture `99999` always returns `ProviderUnavailable`.
- `FakeRoutingAdapter`: deterministic distance = great-circle × 1.25, except for place pairs listed as "no route" in the fixture (to exercise the fallback, §7.1).
- `StubTicketOcrAdapter`: returns `ProviderUnavailable` by default; tests can inject a result.
- Sandbox slots: classes `SandboxTrainDataAdapter`, `SandboxRoutingAdapter`, `SandboxTicketOcrAdapter` are **not written in P3** until the vendor is chosen; selecting `sandbox` without an implementation fails startup. Credentials `TRAIN_DATA_API_KEY`, `ROUTING_API_KEY`, `TICKET_OCR_API_KEY` are registered with the stage guard `isLiveCredential` so a live key is refused outside Stage P (platform spec stage guard).
- Startup check: in `APP_STAGE = pilot`, `fake` and `stub` adapters refuse to start (as access `KYC_ADAPTER`).

---

## 7. Route distance (P3-03, PD-37, arch §8.2)

### 7.1 Computation (before the publish transaction)

| Mode | Source | Rule |
|---|---|---|
| TRAIN | `getSchedule(train_number, travel_date)` | For each trip stop, look up its place code in the schedule: `cum_distance_m = schedule.cumulativeDistanceM(stop) − schedule.cumulativeDistanceM(origin)`, `distance_source = SCHEDULE`. The stop list must be a subsequence of the schedule's stopping stations in order; otherwise `VALIDATION_FAILED` path `stops` reason `not_on_schedule`. Not cached in `rte_segment_distance` per place pair for trains (two trains between the same stations can have different route km; schema allows `mode = TRAIN` rows only for OPS_OVERRIDE, §7.4) |
| BUS, CAR | `RoutingProvider.distance(a, b)` per consecutive pair | Read `rte_segment_distance(a, b, mode)` first; on miss call the provider and upsert (`source = ROUTING`, `fetched_at = now`) in its own short transaction with `ON CONFLICT DO UPDATE … WHERE rte_segment_distance.source <> 'OPS_OVERRIDE'` (an override is never replaced). Cached forever (arch §8.14; vendor terms permitting, **OP-25**). `cum_distance_m` = running sum, `distance_source = ROUTING` |
| any, segment not computable | `rte_city_pair_distance` for the two stops' cities | Train: provider unavailable or train not found → each consecutive pair falls back. Bus/car: provider unavailable or `NoRoute` → that pair falls back. Pair in the same city → **OP-17**. Each stop from the first fallback segment onward gets `distance_source = CITY_PAIR_FALLBACK` (its cumulative value includes a fallback part) |
| none | — | A segment with neither a provider result nor a city-pair row → outcome "not supported" → `ROUTE_NOT_SUPPORTED` at publish (§4.3 step 3.9) |

An OPS_OVERRIDE segment row (§7.4) takes precedence over the provider for that pair and mode, also for trains; the stop's `distance_source` is then `ROUTING` (schema has no `OPS_OVERRIDE` value on the stop, **OP-18**).

### 7.2 Cache write rules

- `rte_segment_distance` writes are outside the business transaction so a rolled-back publish still keeps the cache (idempotent, harmless).
- A stop's distance is computed at publish and recomputed when stops change on a PUBLISHED trip before any booking (§4.4); quotes already created keep their own `distance_m` (PRICE-003, shipments spec).

### 7.3 Fallback flag and event

`distance_review = true` on the trip whenever any stop has `CITY_PAIR_FALLBACK`; event `network.trip.distance_fallback { tripId, fallbackSegments: [{ fromSeq, toSeq }] }` in the publish transaction (or edit transaction when a recompute first falls back). The trip may still publish (arch §8.2). Backoffice opens one `ROUTE_DISTANCE_FALLBACK` review item (backoffice spec §4). The flag is cleared only by §7.4.

### 7.4 Ops decisions (P3-10a; called by backoffice)

| Command | Effect | Locks |
|---|---|---|
| `routes.acceptFallback(tripId, staffActor)` | `distance_review = false`; distances unchanged | trip update (6) |
| `routes.overrideSegment(tripId, fromSeq, toSeq, distanceM, reason, staffActor)` | upsert `rte_segment_distance(from_place, to_place, mode, distance_m, source = OPS_OVERRIDE, override_reason = reason, fetched_at = now)`; recompute `cum_distance_m` of stops `seq ≥ toSeq` on **this** trip (stops before the overridden segment keep their values); stops whose segments are all now non-fallback get `ROUTING`; `distance_review = false` when no stop is still `CITY_PAIR_FALLBACK`. The new segment row also serves future trips (cache) | trip update (6); segment row by upsert |

Both refuse a trip in CANCELLED, COMPLETED, EXPIRED (`STATE_CONFLICT`). Existing quotes and bookings keep their distance (PRICE-003). `reason` must match `STAFF_REASON_CODE` ✓ plus optional note (platform audit).

---

## 8. Travel Partner profile, vehicles, documents (P3-05, KYC-005, PD-19)

### 8.1 Profile and settings

`PATCH /me/travel-settings { cashOptIn?, rulesAccepted? }` (App Flow §6.1, §11 `/settings/travel`):
- No profile yet → create it (any body, including `{}`); `requireOn('SWITCH-TRAVELER-ONBOARDING')` → `SERVICE_PAUSED` while paused (P3-05).
- `rulesAccepted: true` → `rules_accepted_at = now` once (the "I understand" step); `false` is ignored.
- `cashOptIn: true` when `cash_opt_in_at IS NULL` (first opt-in) → `requireOn('SWITCH-TRAVELER-ONBOARDING')`; sets `cash_opt_in`, `cash_opt_in_at`. Later toggles are not switch-checked. Turning it off does **not** change `cash_enabled` on existing trips (marketplace reads `cash_allowed` = both, §2.5).
- `GET /me/travel-settings` → `{ exists, cashOptIn, rulesAcceptedAt, hasPublishedTrip, vehicles: [{ id, status }] }` (**OP-4**; the onboarding checklist needs it).
- Account guard: `requireActive` (RESTRICTED → `ACCOUNT_RESTRICTED`) on creation and first cash opt-in; SUSPENDED refused by the route guard.
- Lock: user share (1), profile update (2).

### 8.2 Vehicles

`POST /vehicles { registration, makeModel, colour }` → `201 { vehicleId }`; `requireOn('SWITCH-TRAVELER-ONBOARDING')` → `SERVICE_PAUSED` (arch §8.2, P3-05). Requires a profile (`TRAVEL_SETUP_REQUIRED`). Registration normalised (upper case, no spaces; `REGISTRATION_PATTERN` Indian format [PROPOSED]), encrypted (AAD `trv_vehicle.registration_enc:<id>`) and indexed with blind-index kind `REGISTRATION` ✓. Duplicate `registration_hmac` → `STATE_CONFLICT` (no detail about the other owner). `GET /vehicles` → own vehicles with masked registration (`XX00XX••12`), status, document statuses and insurance `expiresOn`.

### 8.3 Vehicle documents (KYC-005)

1. `POST /vehicles/{id}/documents { kind, number?, nameOnDocument?, expiresOn?, contentType, byteSize }` → row `UPLOADING` + upload URL (`files` purpose `vehicle_document`, **OP-3**). INSURANCE requires `expiresOn`; an `expiresOn` in the past → `VEHICLE_INSURANCE_EXPIRED` (arch §9.5 lists it on this route). `number` and `nameOnDocument` encrypted (AAD `trv_vehicle_document.<column>:<id>`).
2. `POST /vehicles/{id}/documents/{docId}/complete` (**OP-4**) → `files.verifyUpload` → `PENDING`; vehicle → `PENDING` (state event `DOCUMENTS_SUBMITTED`) if it was VERIFIED.
3. Review: no provider in the pilot → manual review by staff (KYC-005 "otherwise manual review"; queue per **OP-14**): `vehicles.decideDocument(docId, APPROVE | REJECT, reason?, staffActor)`. Licence approval additionally requires `access.compareLegalName(ownerId, nameOnDocument)` = `MATCH`, or the staff member confirms the match explicitly (`nameMatchConfirmed: true`, audited). When all three newest documents are VERIFIED → vehicle VERIFIED, `verified_at`.

Insurance expiry check: at trip publish (§4.3 step 3.7). Upload of a new INSURANCE document is the way to update it ("update insurance", App Flow §6.2 errors).

---

## 9. Ticket decision command (P3-10a, TRIP-002; called by backoffice)

`tickets.decide(proofId, decision, reason?, staffActor)`; `decision ∈ { APPROVE, REJECT, ASK_REUPLOAD }`; `reason ∈ TICKET_REJECT_REASONS` (`NAME_MISMATCH`, `DATE_MISMATCH`, `ROUTE_MISMATCH`, `UNREADABLE`, `NOT_A_TICKET`, `OTHER`) required for REJECT and ASK_REUPLOAD.

Transaction: trip FOR UPDATE (6); proof must be the trip's current proof and PENDING, else `STATE_CONFLICT`.
- APPROVE → proof VERIFIED, `reviewed_by_staff_id`, `reviewed_at`. Trip PENDING_VERIFICATION → re-run §4.3 steps 3.1, 3.2, 3.6, 3.8 (account, KYC, lead time, switches; a failure returns the typed error to staff and leaves the trip unchanged) → PUBLISHED (`TICKET_APPROVED`), `published_at`, emit `network.trip.published`, `network.trip.verified`. Trip still DRAFT (ticket uploaded before publish) → only the proof changes; the next publish goes straight to PUBLISHED (§4.3 step 3.10).
- REJECT / ASK_REUPLOAD → proof REJECTED / NEEDS_REUPLOAD with `reject_reason`; trip PENDING_VERIFICATION → DRAFT (`TICKET_REJECTED` / `TICKET_REUPLOAD_REQUESTED`); emit `network.trip.ticket_rejected { tripId, proofId, reason, reuploadAllowed }` (TRIP-002 "traveler notified; trip returns to DRAFT"). Both allow a new upload (`POST /trips/{id}/ticket`); the difference is the message and the reason code. 

Staff reads for the queue: `tickets.listPending({ cursor })` (PENDING proofs whose `ocr_status <> 'NOT_STARTED'`, oldest first) and `tickets.getForReview(proofId, staffActor, purpose)` returning the OCR result, trip facts, the KYC legal-name comparison result (not the name), a short-lived download URL for the image, and the **PNR** decrypted — which writes one `rte_sensitive_access` row `PNR_VIEW` with the staff actor and purpose in the same transaction (§11.2).

---

## 10. Endpoints

### 10.1 User surface (`app.<domain>/api/v1`)

"Idem." = `Idempotency-Key` required (platform spec §4). Every authenticated mutation also takes the kernel write limit (`WRITE_RATE_LIMIT`). All routes: SUSPENDED → `ACCOUNT_SUSPENDED` by the access route guard (access §11.3) unless the row says otherwise; App Flow §3.3 lets a SUSPENDED user read own trips.

| Method + path | Actor | PRD | Request → response | Rate limit | Idem. | Errors |
|---|---|---|---|---|---|---|
| GET /cities | user | ROUTE-001 | `?pilotOnly=true` → `{ items: [{ id, name, nameHi, state }] }` (**OP-4**) | — | — | — |
| GET /places | user | ROUTE-001, ROUTE-002 | `?cityId&type` → `{ items: [{ id, type, name, nameHi, code, cityId, location }] }`; only `active`, MEETING_POINT only `is_public` (**OP-4**) | — | — | VALIDATION_FAILED |
| GET /trains/{number}/schedule | traveler | TRIP-001, INT-06 | `?date=YYYY-MM-DD` → `{ available: true, stops: [{ placeId, stationCode, schedArrival, schedDeparture, haltMinutes, cumDistanceM }], droppedStations }` \| `{ available: false }` (**OP-4**) | `TRAIN_SCHEDULE_RATE_LIMIT` [PROPOSED 20/min/user] | — | VALIDATION_FAILED, NOT_FOUND (train), RATE_LIMITED |
| POST /trips | traveler | TRIP-001 | `{ mode }` → `201` trip (§4.8 shape) | write | yes | VALIDATION_FAILED, TRAVEL_SETUP_REQUIRED, ACCOUNT_SUSPENDED |
| PATCH /trips/{id} — **served by marketplace** (P4-11, OP-27) | traveler (own) | TRIP-001, TRIP-003 | subset of `{ trainNumber, travelDate, vehicleId, stops[{ placeId, schedArrival, schedDeparture?, haltMinutes }], coach, seat, seatPosition, pnr, capacity{S,M,L,weightCapG}, cashEnabled }` → `200` trip | write | yes | VALIDATION_FAILED, NOT_FOUND, STATE_CONFLICT, TRIP_LOCKED (P4+) |
| POST /trips/{id}/publish | traveler (own) | TRIP-001, TRIP-002, KYC-005, ADMIN-007 | — → `200 { status: 'PENDING_VERIFICATION' \| 'PUBLISHED', distanceReview }` | write | yes | VALIDATION_FAILED, TICKET_REQUIRED, TRIP_TOO_SOON, ROUTE_NOT_SUPPORTED, TRIP_OVERLAP, VEHICLE_INSURANCE_EXPIRED, KYC_REQUIRED, SERVICE_PAUSED, ACCOUNT_RESTRICTED, ACCOUNT_SUSPENDED, STATE_CONFLICT |
| POST /trips/{id}/ticket | traveler (own) | TRIP-001, TRIP-002 | `{ contentType, byteSize }` → `201 { proofId, upload }` | write | yes | VALIDATION_FAILED (mode CAR, type, size), STATE_CONFLICT, NOT_FOUND |
| POST /trips/{id}/ticket/{proofId}/complete | traveler (own) | TRIP-002 | — → `200 { ticketStatus }` (**OP-4**) | write | yes | VALIDATION_FAILED (upload missing or mismatched), NOT_FOUND, STATE_CONFLICT |
| POST /trips/{id}/cancel — **served by marketplace** (P4-11, OP-27) | traveler (own) | TRIP-004 | `{ reason, note? }` → `200 { status: 'CANCELLED' }` | write | yes | VALIDATION_FAILED, CANCEL_NOT_ALLOWED (also with an ACCEPTED_AWAITING_PAYMENT or CONFIRMED booking until P7-02, marketplace OP-15), NOT_FOUND |
| POST /trips/{id}/delay | traveler (own) | TRIP-005 | `{ delayMinutes, fromSeq?, reason }` → `200` stops with new estimates | write | yes | VALIDATION_FAILED, STATE_CONFLICT, NOT_FOUND |
| GET /trips; GET /trips/{id} | owner (any status incl. SUSPENDED) | TRIP-* | §4.8 | — | — | NOT_FOUND |
| GET /me/travel-settings | user | PD-19 | §8.1 (**OP-4**) | — | — | — |
| PATCH /me/travel-settings | user | PD-19, ADMIN-007 | `{ cashOptIn?, rulesAccepted? }` → `200` as GET | write | yes | SERVICE_PAUSED, ACCOUNT_RESTRICTED, VALIDATION_FAILED |
| POST /vehicles | traveler | KYC-005, ADMIN-007 | `{ registration, makeModel, colour }` → `201 { vehicleId }` | write | yes | VALIDATION_FAILED, SERVICE_PAUSED, STATE_CONFLICT, TRAVEL_SETUP_REQUIRED, ACCOUNT_RESTRICTED |
| POST /vehicles/{id}/documents | traveler (own) | KYC-005 | §8.3 → `201 { documentId, upload }` | write | yes | VALIDATION_FAILED, VEHICLE_INSURANCE_EXPIRED, NOT_FOUND |
| POST /vehicles/{id}/documents/{docId}/complete | traveler (own) | KYC-005 | — → `200 { status }` (**OP-4**) | write | yes | VALIDATION_FAILED, NOT_FOUND, STATE_CONFLICT |
| GET /vehicles | owner | KYC-005 | §8.2 | — | — | — |

"Own" mismatch → `NOT_FOUND` (no existence leak). Staff endpoints for the queues are in the backoffice spec. The two rows marked "served by marketplace" keep their paths, bodies and errors; their controllers live in marketplace because they must cancel REQUESTED/OFFERED bookings in the same transaction, which network (L3) cannot do (marketplace specification OP-27); network keeps the commands `trips.edit` / `trips.cancel` (§5).

---

## 11. Privacy

### 11.1 Encrypted fields (arch §10.2, schema §2)

| Column | AAD | Who may see it decrypted |
|---|---|---|
| `rte_trip.pnr_enc` | `rte_trip.pnr_enc:<tripId>` | ops only (ticket review, support); never via any user API (§4.8) |
| `rte_trip.coach_enc`, `seat_enc`, `seat_position_enc` | per column | owner; counterparty after the reveal time (custody P6, `SEAT_REVEAL`); ops with purpose |
| `rte_ticket_proof.ocr_result_enc` | per row | ops in the ticket queue |
| `trv_vehicle.registration_enc` | per row | owner (masked by default in lists); ops in review; counterparty shown the plate at handover (custody P6, **OP-27**) |
| `trv_vehicle_document.number_enc`, `name_on_doc_enc` | per row | ops in review |

### 11.2 Sensitive-access logging

`rte_sensitive_access` rows are written **in the same transaction** as the decrypt by the network contract that decrypts: `PNR_VIEW` for every staff PNR decrypt (§9), `SEAT_REVEAL` for every counterparty decrypt (contract `trips.revealSeat(tripId, bookingId, viewer)` used by custody P6; `booking_id` set). Owner reads of own seat are not logged (as access §7.4). Vehicle-document decrypts by staff are recorded by the kernel `audit` of the backoffice command (there is no `trv_sensitive_access` table).

### 11.3 Retention (schema §10)

PNR, coach and seat ciphertext nulled 30 days after the trip ends (COMPLETED, CANCELLED, EXPIRED) by `backoffice.retention` calling `network.purgeTripSecrets(before)` (P9); ticket objects deleted after 180 days. Network provides the contracts in P3; the retention job is P9.

### 11.4 Logs and events

`FORBIDDEN_PAYLOAD_WORDS` ✓ (pnr, seat, name, phone …) apply to every network event; event payloads carry ids, codes and numbers only. OCR text is never logged.

---

## 12. Jobs

### 12.1 `network.train-status` (P3-03, arch §8.14, Plan §5)

- Schedule: every `TRAIN_STATUS_POLL_MINUTES` [PROPOSED 10, vendor quota-dependent] (pg-boss cron, singleton key).
- Selects train trips with status PUBLISHED, WITHDRAWN or IN_PROGRESS where `now ≥ first_departure_at − TRAIN_STATUS_LEAD` (3 h, arch §8.14) and `now ≤ last_arrival_at + CFG-TRIP-OVERDUE-GRACE`, grouped by `(train_number, travel_date)` → one provider call per group. Arch §8.14 limits polling to trains "with a live booking"; network cannot see bookings (L3), so P3 polls every published train trip in the window (**OP-10**).
- For each trip of the group, in one short transaction per trip (trip FOR UPDATE, rank 6): update `est_arrival` / `est_departure` of stops matched by station code. If any stop's estimate moved by ≥ `TRAIN_DELAY_EVENT_THRESHOLD_MINUTES` [PROPOSED 15] since the last emitted value, emit `network.trip.delay_reported { tripId, fromSeq, delayMinutes, reason: 'OUTSIDE_CONTROL', source: 'RUNNING_STATUS' }` (TRIP-005 "running status may also update estimates automatically").
- Provider unavailable → no change, metric, next run retries. No state transitions (IN_PROGRESS comes from P4-05).

### 12.2 Handlers

| Handler | Event | Effect |
|---|---|---|
| `network.ocr-ticket` | `network.ticket.submitted` (own) | §4.5 step 3 |

No sweepers in network in P3 (Plan §5). P4-05 adds the trip start/expiry sweepers using §5's read contracts.

---

## 13. Events

### 13.1 Emitted

| Event | When | Payload | Known subscribers |
|---|---|---|---|
| `network.trip.published` ✓ | → PUBLISHED (publish, auto-verify, approve, restore) | `{ tripId, travelerId, mode, firstDepartureAt }` | marketplace alerts (P4), comms |
| `network.trip.capacity_increased` ✓ | capacity increase on PUBLISHED | `{ tripId }` | marketplace (P4) |
| `network.trip.delay_reported` ✓ | §4.7, §12.1 | `{ tripId, fromSeq, delayMinutes, reason, source }` | marketplace, comms (P4/P6) |
| `network.trip.distance_fallback` ✓ | §7.3 | `{ tripId, fallbackSegments }` | backoffice (P3-08) |
| `network.trip.verified` (new, **OP-15**) | PENDING_VERIFICATION → PUBLISHED by ticket verification | `{ tripId, travelerId, by: 'OCR' \| 'STAFF' }` | comms ("trip is live") |
| `network.trip.ticket_rejected` (new, **OP-15**) | §9 reject / ask re-upload | `{ tripId, travelerId, proofId, reason, reuploadAllowed }` | comms ("ticket not accepted", TRIP-002) |
| `network.ticket.submitted` (new, internal, **OP-15**) | §4.5 step 2 | `{ tripId, proofId }` | network itself |

### 13.2 Consumed

None from other modules in P3.

### 13.3 Comms templates needed

`TRIP_VERIFIED`, `TICKET_REJECTED` (both WhatsApp + in-app, en/hi; added by the comms registry procedure, comms spec §3.4, in P3). Delay notifications to senders/recipients are P4/P6.

---

## 14. Contracts offered to other modules (`modules/network/contracts`)

| Contract | Kind | First caller |
|---|---|---|
| `trips.edit`, `trips.cancel`, `trips.withdraw`, `trips.restore`, `trips.start`, `trips.expire`, `trips.complete`, `trips.listDueStart`, `trips.listDueExpire`, `trips.listDueComplete` (v1.3), `trips.listIdsByTraveler` (v1.4) | command / read | marketplace P4, P4-05, custody P6 |
| (v1.6) `trips.modesOf(tripIds)` → map of trip id → `mode` (one query; unknown ids absent) | read | backoffice P6-09a (delivery monitor) |
| `trips.getFacts(tripId)` → `{ id, travelerId, mode, status, firstDepartureAt, lastArrivalAt, cashEnabled, distanceReview, stops: [{ id, seq, placeId, placeName, cityId, placeType, schedArrival, schedDeparture, estArrival, estDeparture, haltMinutes, cumDistanceM, distanceSource }] }` | read | shipments `createQuote` (P4), marketplace |
| `trips.ownerView(ownerId, tripId)` → the owner's trip body of §4.8 (v1.5, P4-11) | read contract: the `PATCH /trips/{id}` response served by marketplace (OP-27); another user's trip → `NOT_FOUND` | marketplace P4-11 |
| `trips.lockForShare(tripId)` / `trips.lockForUpdate(tripId)` | lock helper (rank 6) | marketplace P4 |
| `capacity.get`, `capacity.reserve`, `capacity.release` | read / command (rank 7) | marketplace P4 |
| `capacity.list(tripIds)` → map of trip id → the `capacity.get` view, one query, no lock (v1.1, marketplace specification OP-8) | read | marketplace matching P4-02 |
| `matchable.listStops(filter, { shortHaltMinutes })` over `rte_v_matchable_stop`; `cash.getEligibility(tripIds)` over `trv_v_cash_eligibility` | read | marketplace P4 |
| `cities.get(ids)`, `cityPairs.find(cityA, cityB)` → `{ id, distanceM } \| null` | read | shipments (estimate, `SWITCH-CITY-PAIR` scope) |
| `trips.revealSeat(tripId, bookingId, viewer)` (logged) | read | custody P6 |
| `tickets.listPending`, `tickets.getForReview` (logged PNR), `tickets.decide` | read / command | backoffice P3-10a |
| `routes.listReview`, `routes.acceptFallback`, `routes.overrideSegment` | read / command | backoffice P3-10a |
| `vehicles.listPendingDocuments`, `vehicles.getDocumentForReview`, `vehicles.decideDocument` | read / command | backoffice (**OP-14**) |
| `purgeTripSecrets(before)` | command | backoffice retention P9 |

---

## 15. Names, config, switches, metrics

**Config keys used** (all exist in contracts `config.ts`): `CFG-MODE-SIZE-CLASSES` (PROPOSED value), `CFG-MODE-WEIGHT-CAP` (TBD — a value is needed before the P3 exit demo, **OP-22**), `CFG-TRIP-MIN-LEAD`, `CFG-SHORT-HALT-WARN-MINUTES`, `CFG-TRIP-OVERDUE-GRACE`. Read through `config.snapshot([...])` once per command. `CFG-SEAT-REVEAL-LEAD` is read by custody (P6). No new `CFG-*` key.

**Switches** (contracts `switches.ts` ✓): `SWITCH-MODE-TRAIN`, `SWITCH-MODE-BUS`, `SWITCH-MODE-CAR` (publish, `requireOnTx`), `SWITCH-TRAVELER-ONBOARDING` (first publish `requireOnTx`; profile creation, vehicle add, first cash opt-in `requireOn`). Paused modes are also returned by `GET /meta` for greying (platform). No new switch.

**New names for `packages/contracts`** (added in the task that first uses each):

| Kind | Names |
|---|---|
| Error codes | `TRAVEL_SETUP_REQUIRED` (new); ✓ named but not in code: `TICKET_REQUIRED`, `TRIP_TOO_SOON`, `ROUTE_NOT_SUPPORTED`, `TRIP_LOCKED`, `TRIP_OVERLAP`, `VEHICLE_INSURANCE_EXPIRED`, `KYC_REQUIRED`, `CANCEL_NOT_ALLOWED`, `CAPACITY_UNAVAILABLE` (statuses **OP-1**) |
| Events | `network.trip.verified`, `network.trip.ticket_rejected`, `network.ticket.submitted`; plus the four ✓ events |
| States and enums | trip, ticket verification, OCR status, vehicle, vehicle-document status, place type, distance source, segment source (schema); `TRIP_STATE_CAUSES`, `TRIP_CANCEL_REASONS`, `TRIP_DELAY_REASONS` (`OUTSIDE_CONTROL`, `OWN`), `TICKET_REJECT_REASONS`, `TICKET_DECISIONS`, `VEHICLE_DOCUMENT_DECISIONS` |
| Constants | `PNR_PATTERN`, `COACH_PATTERN`, `SEAT_POSITION_MAX`, `TRAIN_NUMBER_PATTERN`, `REGISTRATION_PATTERN`, `TRAIN_STATUS_LEAD` (3 h), `TRAIN_STATUS_POLL_MINUTES`, `TRAIN_DELAY_EVENT_THRESHOLD_MINUTES`, `TICKET_OCR_MIN_CONFIDENCE`, `NETWORK_PROVIDER_TIMEOUT_MS`, `TRAIN_SCHEDULE_RATE_LIMIT`, `DELAY_MAX_MINUTES` (1440) |
| Files | purposes `ticket`, `vehicle_document` (**OP-3**) |
| Env | `TRAIN_DATA_ADAPTER`, `ROUTING_ADAPTER`, `TICKET_OCR_ADAPTER`, `TRAIN_DATA_API_KEY`, `ROUTING_API_KEY`, `TICKET_OCR_API_KEY` |

**Metrics** (OpenTelemetry, platform conventions): `network.provider.calls{provider,op,outcome}`, `network.provider.latency_ms{provider,op}`, `network.distance.fallback_total{mode}`, `network.trip.publish_total{mode,outcome}`, `network.ticket.auto_verified_ratio`, `network.ticket.pending_age_seconds` (oldest PENDING proof), `network.schedule.dropped_stations_total`, `network.train_status.lag_seconds`.
**Alerts** (arch §13): provider unavailable ratio > 20 % for 15 min (warning; fallbacks start); oldest PENDING ticket > 12 h [PROPOSED] (ops queue backlog); `network.train-status` not run for 30 min.

---

## 16. Stubs, fakes, vendor dependency

### 16.1 Test doubles

| Dependency | In P3 tests and local development |
|---|---|
| Train data, routing | `FakeTrainDataAdapter`, `FakeRoutingAdapter` (§6.2) in-process in tests; served by `apps/fake-providers` locally |
| OCR | `StubTicketOcrAdapter`; tests inject results |
| Files | kernel fake object store (platform spec) |
| `access.compareLegalName` | real access implementation once OP-11 lands; a fake returning MATCH / MISMATCH / NOT_PRESENT before it |
| Bookings (for `hasLiveBooking`, `TRIP_LOCKED`) | unit tests of the command with `hasLiveBooking: true`; end-to-end in P4 |
| Time | `TestClock` |
| Postgres | Testcontainers (`supabase/postgres` image, TRD) |

### 16.2 What can only be finalised after the vendor choice (OQ-19, P0-09)

| Item | Needed from the vendor |
|---|---|
| Sandbox and live adapters (§6.2) | API, auth, sandbox credentials, terms |
| Schedule mapping (§7.1) | station-code scheme (and mapping to our seeds), day-offset and midnight handling, halt and km fields, coverage of the pilot trains |
| Running status (§12.1) | granularity, freshness, quotas and cost per call → `TRAIN_STATUS_POLL_MINUTES`, whether to narrow polling (**OP-10**) |
| Segment cache "forever" (§7.1) | caching and storage terms (**OP-25**) |
| Routing | mode support (bus vs car profile), latency, quota, timeout value |
| OCR (TRIP-002, INT-09) | fields returned, confidence scale → `TICKET_OCR_MIN_CONFIDENCE`, DPA, data residency |
| Contract tests | recorded responses for each operation (TRD §3) |
| P3 exit demo ("prefilled stops and route distance") on real data | the sandbox adapter; the same demo runs on the fake adapter until then (**OP-23**) |

---

## 17. Requirement-to-test map

"Int" = integration test against Testcontainers Postgres through HTTP. "Unit" = pure domain test. "E2E" = Playwright (P3-09/P3-11). Criteria owned by later phases are listed with their owner.

| Requirement | Test | Level |
|---|---|---|
| TRIP-001 AC 1: bus trip with no ticket → `TICKET_REQUIRED` | **T-TRP-01** bus draft complete except ticket → publish → `TICKET_REQUIRED`, trip stays DRAFT; same for train | Int |
| TRIP-001 AC 2: PNR never returned by sender/recipient APIs | **T-TRP-02** publish train trip with PNR; owner `GET /trips/{id}` returns `pnrSet: true` and no PNR; response-scan of every network user route and `trips.getFacts`/`matchable.listStops` outputs contains no PNR digits; sender/recipient routes of P4/P6 re-run this scan (owner marketplace/custody) | Int |
| TRIP-001 AC 3: car stop without meeting point unusable | **T-TRP-03** car trip with one stop on a BUS_STAND and one on a non-public place → those stops absent from `rte_v_matchable_stop`; meeting-point stops present | Int |
| TRIP-001 inputs: mode list (no bike/air), master-list stops, no duplicates, order, origin ≠ destination | **T-TRP-04** invalid mode, unknown place, duplicate place, non-increasing arrival, same origin/destination → `VALIDATION_FAILED` with paths | Int |
| TRIP-001 inputs: departure ≥ `CFG-TRIP-MIN-LEAD` | **T-TRP-05** first departure at now + lead − 1 min → `TRIP_TOO_SOON`; + lead → accepted | Int |
| TRIP-001 inputs: train prefill from schedule incl. halt and distance (INT-06) | **T-NET-01** `GET /trains/12345/schedule` with the fake → stops mapped to places, halt and cumulative km; unknown station dropped and counted; provider down → `available: false` | Int |
| TRIP-001 inputs: bus/car departure = arrival + halt; car halt ≥ `CFG-SHORT-HALT-WARN-MINUTES` | **T-TRP-06** server computes `sched_departure`; car stop halt below → `VALIDATION_FAILED` at publish; bus halt 0 accepted | Int |
| TRIP-001 inputs: coach/seat, GEN position, PNR 10 digits, train number format; encrypted | **T-TRP-07** pattern failures → field errors; GEN with seat position accepted; DB dump shows only ciphertext for coach/seat/PNR | Int |
| TRIP-001 inputs: ticket upload image or PDF, camera or file | **T-TRP-08** ticket upload URL accepts JPEG/WebP/PDF ≤ limit, rejects other types; complete verifies sha256 | Int |
| TRIP-001 inputs: car vehicle from verified vehicles | **T-TRP-09** car publish with PENDING vehicle → `VALIDATION_FAILED` `vehicle_not_verified`; another user's vehicle → same | Int |
| TRIP-001 inputs: capacity per class within `CFG-MODE-SIZE-CLASSES`, weight ≤ `CFG-MODE-WEIGHT-CAP` (field error) | **T-TRP-10** L slot on TRAIN → `class_not_allowed`; weight above cap → `above_mode_cap` | Int |
| TRIP-001 inputs: cash default = opt-in; only if opted in (PD-19) | **T-TRP-11** new trip copies opt-in; `cashEnabled: true` without opt-in → `cash_not_opted_in` | Int |
| TRIP-001 workflow 1: drafts autosaved | **T-TRP-12** POST then several PATCH with partial data → all stored, no completeness errors | Int |
| TRIP-001 workflow 2 / P3-11: `SWITCH-MODE-<mode>` off → `SERVICE_PAUSED` | **T-TRP-13** pause `SWITCH-MODE-BUS` → bus publish `SERVICE_PAUSED` (`switchKey`), train publish works; draft kept | Int |
| TRIP-001 workflow 2 / P3-11: `SWITCH-TRAVELER-ONBOARDING` for a first trip vs an existing traveler | **T-TRP-14** paused onboarding: traveler with no `published_at` ever → `SERVICE_PAUSED`; traveler with an earlier published (even cancelled) trip → publishes | Int |
| P3-11: profile / vehicle / first cash opt-in while onboarding paused | **T-TRV-01** paused: `PATCH /me/travel-settings` creating a profile → `SERVICE_PAUSED`; `POST /vehicles` → `SERVICE_PAUSED`; first `cashOptIn: true` → `SERVICE_PAUSED`; existing profile toggling cash after an earlier opt-in → OK | Int |
| P3-11 / AUTH-005 AC 2: publish by RESTRICTED → `ACCOUNT_RESTRICTED` with reasons; SUSPENDED → `ACCOUNT_SUSPENDED` | **T-TRP-15** traveler with open `DUES` + `RISK` → publish `ACCOUNT_RESTRICTED`, `restrictionReasons` `[DUES, RISK]`; suspended → `ACCOUNT_SUSPENDED` (route guard) | Int |
| TRIP-001 preconditions: KYC VERIFIED to publish, draft earlier (KYC-001 AC 1 network part) | **T-TRP-16** KYC NOT_STARTED: draft and autosave OK; publish → `KYC_REQUIRED` with `kycStatus`; draft kept | Int |
| TRIP-001 workflow 3 / PD-37: train distance from schedule | **T-NET-02** published train trip → `cum_distance_m` from schedule km relative to origin, `SCHEDULE` on every stop | Int |
| TRIP-001 workflow 3: bus/car distance from routing, cached | **T-NET-03** bus trip → `ROUTING`, segment rows written; second trip on same pair → provider not called (fake call count); OPS_OVERRIDE row never replaced | Int |
| TRIP-001 workflow 3: fallback to city pair + flag + review | **T-NET-04** fake "no route" segment → `CITY_PAIR_FALLBACK` from that stop on, `distance_review`, one `network.trip.distance_fallback` in the outbox; trip still publishes | Int |
| arch §8.2: neither → `ROUTE_NOT_SUPPORTED` | **T-NET-05** cities without a pair row and provider down → `ROUTE_NOT_SUPPORTED`, trip DRAFT; segment cache writes outside the rolled-back tx still present | Int |
| Distance properties (P3-11) | **T-NET-06** property test: cumulative distances non-decreasing, origin 0, booking distance (delivery − pickup) ≥ 0 and additive over consecutive stops; override recompute changes only stops after the segment | Unit |
| TRIP-001 workflow 4: PENDING_VERIFICATION, then PUBLISHED when verified | **T-TRP-17** train publish with pending proof → PENDING_VERIFICATION; staff approve → PUBLISHED with `network.trip.published`; car publish → PUBLISHED at once with two state events | Int |
| TRIP-001 workflow 5: published trips matchable; alerts | **T-TRP-18** published trip's stops in `rte_v_matchable_stop`, DRAFT/PENDING ones absent. Alerts (MATCH-005): owner marketplace P4 | Int |
| TRIP-001 rule: every scheduled stop usable whatever the halt; short halt marked | **T-TRP-19** stop with halt 1 min present in the view; `listStops` returns `shortHalt: true` below `CFG-SHORT-HALT-WARN-MINUTES` | Int |
| TRIP-001 rule: ticket name matches KYC legal name | **T-TRP-20** OCR name MISMATCH → proof stays PENDING in the queue; MATCH with all fields → VERIFIED; NOT_PRESENT with matching fields → VERIFIED | Int |
| TRIP-001 rule: `TRIP_OVERLAP` | **T-TRP-21** two trips with overlapping scheduled times; second publish → `TRIP_OVERLAP`; overlapping DRAFT or CANCELLED trips do not block; concurrent double publish → one wins (exclusion) | Int |
| TRIP-001 failures: ticket unreadable → manual review | **T-TRP-22** OCR `FAILED` / `UNAVAILABLE` / low confidence → queue; Stage A stub → every ticket queued | Int |
| TRIP-002: OCR compare; clear match verified; mismatch → queue | covered by T-TRP-20, T-TRP-22; **T-TRP-23** date or number mismatch → queue; re-run checks on auto-verify (switch paused meanwhile) → stays PENDING_VERIFICATION, metric | Int |
| TRIP-002: third-party PNR lookup only after vetting | Not built (no PNR lookup port in P3); **T-TRP-24** asserts no network call carries a PNR (fake providers record payloads) | Int |
| TRIP-002: ops approve / reject / new upload; rejected → DRAFT, traveler notified | **T-REV-05** and **T-REV-06** (backoffice spec) through `tickets.decide`; network part **T-TRP-25** reject → trip DRAFT, proof REJECTED with reason, `network.trip.ticket_rejected` emitted; new upload allowed; approve of a non-current proof → `STATE_CONFLICT` | Int |
| TRIP-003 no live booking: all fields editable; re-validation, distance re-run | **T-TRP-26** edit stops of a PUBLISHED trip → distances recomputed, `material: true`; capacity increase → `material: false`, `network.trip.capacity_increased` | Int |
| TRIP-003: ticket-related edit re-runs verification | **T-TRP-27** PNR change on a PUBLISHED trip with no live booking → per **OP-8** (PENDING_VERIFICATION, new upload required) | Int |
| TRIP-003: material edit cancels REQUESTED/OFFERED (`TRIP_CHANGED`) | Owner marketplace P4-11 (uses `material`) | — |
| TRIP-003: with a live booking only delay and capacity increase (`TRIP_LOCKED`) | **T-TRP-28** `trips.edit` with `hasLiveBooking: true`: stops change → `TRIP_LOCKED`; capacity increase OK; decrease → `TRIP_LOCKED`. HTTP end-to-end: P4-11 | Unit + Int |
| TRIP-003: capacity below reserved refused | **T-TRP-29** `slots_used = 2`, set total 1 → `below_reserved`; CHECK rejects direct SQL | Int |
| TRIP-004 step 1: cancel with reason | **T-TRP-30** cancel DRAFT / PENDING_VERIFICATION / PUBLISHED with reason → CANCELLED, `cancel_reason`, state event; IN_PROGRESS → `CANCEL_NOT_ALLOWED`; `OTHER` without note → `VALIDATION_FAILED` | Int |
| TRIP-004 steps 2–3 (booking effects, re-match) | Owner marketplace P4-11, P7-02 | — |
| TRIP-004 step 4: cancelled by ops | Owner backoffice P9 / marketplace (PD-48); network part covered by T-TRP-30 with a staff actor | — |
| TRIP-004 step 5: after pickup no in-app cancel | App Flow hides the button; server: IN_PROGRESS → `CANCEL_NOT_ALLOWED` (T-TRP-30). Custody resolution: P6 | Int |
| TRIP-005: delay with reason; estimates updated; scheduled times unchanged | **T-TRP-31** delay 45 min from seq 2, reason `OUTSIDE_CONTROL` → est_* shifted for seq ≥ 2, sched unchanged, `network.trip.delay_reported`, reason stored (**OP-6**); allowed with live booking | Int |
| TRIP-005: train running status updates estimates | **T-NET-07** `network.train-status` with fake timeline: estimates updated, event once above threshold, not repeated for the same value; trips outside the window not polled; one provider call per (train, date) | Int |
| TRIP-005: sender cancel with full refund; no mark if outside control; recipient notified | Owner marketplace / money / custody (P4, P5, P6) | — |
| TRIP-006: states and transitions | **T-TRP-32** state-machine table test: every allowed transition succeeds with a state event; every other → `STATE_CONFLICT`; `restore` after departure refused | Unit + Int |
| TRIP-006: IN_PROGRESS on first departure; EXPIRED with no bookings; WITHDRAWN rules | Commands tested in T-TRP-32; sweepers owned by P4-05, cascade by P4-07 | — |
| TRIP-006: COMPLETED only when every delivery terminal; overdue escalation, no auto-complete | Owner custody P6 (caller of `trips.complete`) | — |
| KYC-005 AC: expired insurance → `VEHICLE_INSURANCE_EXPIRED` | **T-TRV-02** insurance expires 10 Jun, car trip departing 11 Jun → publish `VEHICLE_INSURANCE_EXPIRED`; trip ending 10 Jun → OK; upload of an already-expired insurance → `VEHICLE_INSURANCE_EXPIRED` | Int |
| KYC-005: licence name must match KYC legal name | **T-TRV-03** licence `nameOnDocument` MISMATCH → staff approve without `nameMatchConfirmed` → refused; with → approved and audited | Int |
| KYC-005: three documents checked once; manual review | **T-TRV-04** vehicle VERIFIED only after all three newest docs VERIFIED; a new document → vehicle PENDING again; duplicate registration → `STATE_CONFLICT` | Int |
| ROUTE-001: station/city master list with coordinates, city-pair distance | **T-NET-08** seed loads; every STATION has a code; every pilot city pair has a distance; `GET /cities`, `GET /places` filters | Int |
| ROUTE-002: public meeting points; travelers choose from list | **T-NET-09** `GET /places?type=MEETING_POINT` lists only public active points; car stop on a private place excluded (T-TRP-03) | Int |
| P3-10a route distance: accept fallback / override segment | **T-NET-10** `acceptFallback` clears flag, distances unchanged; `overrideSegment` writes OPS_OVERRIDE row with reason, recomputes later stops, clears flag when no fallback left; next trip on the pair uses the override | Int |
| arch §10.2 / NFR-SEC-02: encrypted fields; PNR view logged | **T-DB-NET-01** PNR, coach, seat, OCR result, registration, document number and name stored only as ciphertext; `tickets.getForReview` writes one `PNR_VIEW` row in the same tx; `revealSeat` writes `SEAT_REVEAL` with `booking_id` | Int |
| Schema checks of §2.1 | **T-DB-NET-02** each added CHECK and unique index rejects a bad row; grants (T-DB-03); registry (T-DB-05) incl. both views | Int |
| Events without personal data | T-EVT-01 (platform) covers network events | Unit |
| Provider timeouts and no calls inside transactions | **T-NET-11** fake provider hanging → publish completes via fallback within timeout; a guard asserts no adapter call while a `db.tx` is open | Int |
| Stage guard | **T-NET-12** `APP_STAGE=pilot` with `fake`/`stub` adapters → startup refused; live keys outside pilot refused | Unit |
| P3-09 screens (network part) | **T-E2E-TRP-01** onboarding checklist → train trip wizard with prefilled stops → publish → PENDING_VERIFICATION → staff approves in `/admin/tickets` → PUBLISHED; error routing of App Flow §6.2 for `TICKET_REQUIRED`, `TRIP_TOO_SOON`, `SERVICE_PAUSED` | E2E |
| **P3 exit** (network half) | **T-E2E-TRP-02** on staging: a Travel Partner publishes a train trip with stops prefilled and route distance shown (fake adapter until the sandbox exists, **OP-23**) | E2E (staging) |

---

## 18. Open points (all accepted as recommended, 13 Dec 2026)

Each point needs an answer at approval. "Accept" means the recommendation is applied; items marked **doc change** are then written into the named approved document in the same pull request as the code (architecture §19 steps 3–4).

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | Codes named in approved docs have no HTTP status and are not in `packages/contracts`: `TICKET_REQUIRED`, `TRIP_TOO_SOON`, `ROUTE_NOT_SUPPORTED`, `TRIP_LOCKED`, `TRIP_OVERLAP`, `VEHICLE_INSURANCE_EXPIRED`, `KYC_REQUIRED`, `CANCEL_NOT_ALLOWED`, `CAPACITY_UNAVAILABLE`. A trip or vehicle without a Travel Partner profile has no code | Accept: all **409** except `KYC_REQUIRED` **403** (`extra.kycStatus`, like `ACCOUNT_RESTRICTED`); new `TRAVEL_SETUP_REQUIRED` 409. **Doc change:** architecture §9.1 (names, statuses) |
| **OP-2** | Arch §7.2 does not rank `trv_vehicle`, `trv_vehicle_document`, `rte_trip_stop`, `rte_ticket_proof`, `rte_segment_distance` | Accept §2.3: vehicle rows after the profile at rank 2; stop and proof rows only under their trip lock; segment cache by upsert, never locked. **Doc change:** architecture §7.2 and the `lockSet` rank table |
| **OP-3** | Kernel `files` has only purpose `evidence` (JPEG/WebP); tickets may be PDF (TRIP-001) and vehicle documents need their own retention | Accept: purposes `ticket` (JPEG/WebP/PDF, 10 MB, 180-day retention, schema §10) and `vehicle_document` (JPEG/WebP/PDF, 10 MB, life of the vehicle). **Doc change:** platform spec files section; contracts `files.ts` |
| **OP-4** | Arch §9.5 lacks routes the flows need: upload completion (`/trips/{id}/ticket/{proofId}/complete`, `/vehicles/{id}/documents/{docId}/complete`), train prefill (`GET /trains/{number}/schedule`), master-data reads (`GET /cities`, `GET /places`), `GET /me/travel-settings` | Accept the routes in §10.1. **Doc change:** architecture §9.5; App Flow §2.5 read-endpoint list |
| **OP-5** | Schema §7.1 gives `travel_date`, `first_departure_at`, `last_arrival_at` without NULL rules; a DRAFT has none yet, but the exclusion constraint and sweeps need them once submitted | Accept: NULL allowed only in DRAFT (CHECK in §2.1). **Doc change:** schema §7.1 note |
| **OP-6** | TRIP-005 needs the delay reason (it decides whether a later cancellation leaves a reliability mark, BOOK-006), but schema has no column; `rte_state_event` is for status changes | Accept: new append table `rte_trip_delay` (`trip_id` FK, `from_seq`, `delay_minutes`, `reason` CHECK `OUTSIDE_CONTROL, OWN`, `source` CHECK `TRAVELER, RUNNING_STATUS`, `actor_type`, `actor_id`); marketplace reads the latest row through a contract. **Doc change:** schema §7.1, Plan P3-01 table list |
| **OP-7** | (a) Replacing a DRAFT's stop list needs removing rows, but schema §12 grants no DELETE on `rte_trip_stop`. (b) `cancel_reason` has no values | Accept: (a) DELETE on `rte_trip_stop` for `api_rw` only, and only while the trip is DRAFT (checked in the command); (b) `TRIP_CANCEL_REASONS` as §4.6 (new names). **Doc change:** schema §12 |
| **OP-8** | TRIP-003 says ticket-related edits with no live booking re-run ticket verification, but arch §7.1 has no PUBLISHED → PENDING_VERIFICATION transition | Accept: new transition PUBLISHED → PENDING_VERIFICATION (cause `TICKET_FIELDS_CHANGED`), new upload required before re-verification; the trip leaves matching meanwhile. **Doc change:** architecture §7.1, PRD TRIP-006 state list |
| **OP-9** | A trip still PENDING_VERIFICATION at its first departure (ops did not review in time) has no exit in the state machine; P4-05 sweeps only PUBLISHED/WITHDRAWN | Accept: PENDING_VERIFICATION → EXPIRED at `first_departure_at`, by the P4-05 expiry sweeper; the ticket queue hides expired trips. **Doc change:** architecture §7.1, PRD TRIP-006, Plan P4-05 |
| **OP-10** | Arch §8.14 polls running status only "for trains with a live booking", but network (L3) cannot read bookings (L6) | Accept for the pilot: poll every PUBLISHED/WITHDRAWN/IN_PROGRESS train trip in the window (low volume). If the vendor's quota or cost needs narrowing, marketplace calls a new network command `trips.setWatch(tripId, on)` when a booking becomes live (downward call). **Doc change:** architecture §8.14 wording |
| **OP-11** | Ticket and licence name checks need the KYC legal name, which lives encrypted in access; handing it to network would spread personal data | Accept: new access contract `compareLegalName(userId, candidate) → 'MATCH' \| 'MISMATCH' \| 'NOT_PRESENT' \| 'NO_KYC_NAME'` (normalised token comparison: case, punctuation, initials, order-insensitive [PROPOSED]); the legal name never leaves access. **Doc change:** access spec v1.7 §14 |
| **OP-12** | KYC-001 AC 1 "resume after KYC": access already carries `resumeAction` `PUBLISH_TRIP` / `PUBLISH_PARCEL` (contracts `KYC_RESUME_ACTIONS`) in `access.kyc.verified`, but no document says whether the server publishes automatically on that event | Accept: no automatic server-side publish (the switches, lead time and ticket may have changed); the web returns the user to the review step and the user taps Publish again. No doc change |
| **OP-13** | KYC-005 says "a car trip cannot be published after expiry"; the AC compares with departure. Trips that start before and end after expiry, and the vehicle state EXPIRED, are undefined; no sweeper exists | Accept: insurance must be valid on every date of the trip (`expires_on ≥ local date of last_arrival_at`); `EXPIRED` is not set by a job in the pilot — the publish check reads `expires_on` directly; a new insurance upload replaces it. **Doc change:** PRD KYC-005 note |
| **OP-14** | Manual vehicle-document review has no queue in App Flow §11.1, no staff command in PRD §3.5, and no plan task; without it no car trip can publish in the pilot (no provider). `trv_vehicle_document.status` has no CHECK | Accept: statuses `UPLOADING, PENDING, VERIFIED, REJECTED`; a "Vehicles" tab in `/admin/kyc` with staff command `VEHICLE_REVIEW_DECIDE` (O, SA ⚠) built in P3-10/P3-10a (backoffice spec §7). **Doc change:** App Flow §11.1–§11.2, PRD §3.5 row, Plan P3-10/P3-10a, schema §7.1 CHECK |
| **OP-15** | `rte_ticket_proof.ocr_status` has no values; new events are needed for async OCR (`network.ticket.submitted`), the TRIP-002 notification (`network.trip.ticket_rejected`) and "trip is live after review" (`network.trip.verified`) | Accept the values in §2.1 and the three events in §13.1, plus comms templates `TRIP_VERIFIED`, `TICKET_REJECTED`. **Doc change:** schema §7.1 CHECK; architecture §7.5 catalogue; comms catalogue |
| **OP-16** | Schedules contain stations missing from our master list; `rte_trip_stop.place_id` is NOT NULL | Accept: drop unknown stations from the prefill (count them), keep cumulative km measured from the schedule; seeds must cover every stopping station of pilot corridors (seed review checklist). No doc change |
| **OP-17** | Two consecutive stops in the **same city** (e.g. two stations) cannot use `rte_city_pair_distance` (CHECK `city_a_id < city_b_id`) when routing fails | Accept: same-city fallback = geodesic distance between the two places (PostGIS `ST_Distance`) × 1.3 [PROPOSED], source `CITY_PAIR_FALLBACK`, flagged for review. **Doc change:** architecture §8.2 (one line) |
| **OP-18** | `rte_trip_stop.distance_source` has no `OPS_OVERRIDE` value, so a stop computed from an override segment cannot say so | Accept: show `ROUTING` on the stop (overrides are exact road distances) and keep the provenance in `rte_segment_distance.source`. Alternative: add `OPS_OVERRIDE` to the stop CHECK. No doc change if accepted as recommended |
| **OP-19** | The train-status poll needs IN_PROGRESS trips by `last_arrival_at`; schema's partial index covers only PUBLISHED/WITHDRAWN by `first_departure_at` | Accept: add partial index `(last_arrival_at) WHERE mode = 'TRAIN' AND status IN ('PUBLISHED','WITHDRAWN','IN_PROGRESS')`. **Doc change:** schema §7.1 index |
| **OP-20** | INT-06 fallback says "ops-entered stops"; App Flow §6.2 has the traveler enter the train number and get prefilled stops, with no path when the provider is down | Accept: when the schedule is unavailable the traveler picks stations from the master list and enters times; distance falls back and the trip is flagged (ops reviews it). **Doc change:** PRD INT-06 wording, App Flow §6.2 note |
| **OP-21** | `rte_trip_capacity` has `slots_total` per class but TRIP-001 caps only the classes allowed per mode; whether a trip must offer at least one slot is unstated | Accept: at least one slot and `weightCapG > 0` at publish (§4.2). No doc change |
| **OP-22** | `CFG-MODE-WEIGHT-CAP` is TBD; publish cannot validate without a value | Accept: product owner sets Stage A values [PROPOSED TRAIN 15 kg, BUS 15 kg, CAR 30 kg] in the config seed before the P3 exit demo; config registry refuses publish (`SERVICE_UNAVAILABLE`) if unset. **Doc change:** PRD Appendix A values |
| **OP-23** | Plan P3 gate is the train-data + routing vendor sandbox, which is not available; the module can be built against the fakes | Accept: build and merge P3 against the fake adapters; the P3 exit demo on real schedule data and the sandbox contract tests are a follow-up task when the vendor is chosen; P4 may start on fakes. **Doc change:** Plan P3 gate wording |
| **OP-24** | App Flow creates the profile via `PATCH /me/travel-settings` and the rules step "I understand" has no stored value except `rules_accepted_at`; whether `POST /trips` may create a profile is unstated | Accept: `POST /trips` and `POST /vehicles` require a profile with `rules_accepted_at` (`TRAVEL_SETUP_REQUIRED` otherwise); `PATCH /me/travel-settings { rulesAccepted: true }` sets it. **Doc change:** App Flow §6.1 (call on "I understand") |
| **OP-25** | Caching routing results "forever" (arch §8.14) and sending ticket images to an OCR vendor depend on vendor terms and a DPA | Accept: confirm at vendor selection; if caching is not allowed, `fetched_at` + a TTL constant replaces "forever" with no schema change. **Doc change:** architecture §8.14 if terms differ |
| **OP-26** | Train number format is not defined (TRIP-001 "valid format") | Accept: 5 digits `^[0-9]{5}$` (Indian Railways) [PROPOSED]; revisit with the vendor's identifiers. No doc change |
| **OP-27** | Showing the car's registration to the counterparty at handover is not in schema §2's access list for `registration_enc` | Accept: counterparty sees the plate after the reveal time, logged like `SEAT_REVEAL` (custody P6 decides; no network table has a kind for it — add `PLATE_REVEAL` to `rte_sensitive_access.kind` then). **Doc change:** schema §2, §7.1 (P6) |

---

## 19. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 13 Dec 2026 | First draft for product-owner review, against PRD v2.8, Architecture v1.14, Schema v1.5, App Flow v1.6, Implementation Plan v1.6, TRD v1.6, platform specification v1.8, access specification v1.6 and comms specification v1.1. Train-data and routing vendors not yet chosen (OQ-19) |
| 1.0 | 13 Dec 2026 | **Approved** by the product owner (P3 spec gate). OP-1 … OP-27 accepted as recommended; no other change from 0.1 |
| **1.1** | 29 Dec 2026 | **APPROVED by the product owner with the P4-02 pull request** (marketplace specification OP-7, OP-8): §2.5 `rte_v_matchable_stop` appends `published_at` and `place_name` (same rows); §14 adds `capacity.list(tripIds)`, the batch form of `capacity.get` for match lists. No other change |
| **1.2** | 29 Dec 2026 | **APPROVED by the product owner with the P4-03 pull request**: §14 — `trips.getFacts` returns each stop's `placeName` (the master-list place name), which the marketplace booking body shows (marketplace specification §13.2). No other change |
| **1.3** | 29 Dec 2026 | **APPROVED by the product owner with the P4-05 pull request** (marketplace specification OP-7): §2.1 — `rte_trip` partial index `(last_arrival_at) WHERE status = 'IN_PROGRESS'` (the completion sweep's due index, Database Schema §1.3a); §5, §14 — sweeper read `trips.listDueComplete(now)` for `marketplace.sweep-trip-progress`. No other change |
| **1.4** | 29 Dec 2026 | **APPROVED by the product owner with the P4-07 pull request** (marketplace specification OP-7): §5, §14 — read `trips.listIdsByTraveler(travelerId, statuses)` (the restriction cascade lists PUBLISHED trips, resume publish WITHDRAWN ones); `trips.withdraw` cause is the cascade trigger (`WITHDRAWN:<DUES|RELIABILITY|RISK|STAFF|SUSPENDED|KYC_REVERIFY>`) |
| **1.5** | 29 Dec 2026 | **APPROVED by the product owner with the P4-11 pull request** (marketplace specification OP-27, OP-15): §10.1 — `PATCH /trips/{id}` and `POST /trips/{id}/cancel` are served by marketplace with unchanged paths and bodies; network keeps `trips.edit` / `trips.cancel`; §4.4, §4.6 wording to match. §4.1 (OP-7) — stop replacement keeps the rows (and ids) of places that stay and deletes only removed places; a removed stop referenced by a quote or booking → `VALIDATION_FAILED` `stop_in_use` (delete-and-reinsert broke the quote and booking foreign keys). §14 — read `trips.ownerView(ownerId, tripId)` |
| **1.6** | 1 Jan 2027 | **APPROVED by the product owner with the P6-09a pull request** (custody specification §13): §14 `trips.modesOf(tripIds)` — the travel mode of many trips in one query, for the delivery monitor rows (no per-row `getFacts`). No other change |

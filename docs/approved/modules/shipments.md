# GoParcel — Module Specification: `shipments` (parcels, declarations, pricing)

| | |
|---|---|
| Version | **1.6 — APPROVED** by the product owner with the P4-11 pull request (marketplace specification OP-27): `POST /shipments/{id}/withdraw` and `/cancel` are served by marketplace (§9). 1.5 (with the P4-07 pull request) archived unchanged at `docs/archive/modules/shipments_v1.5.md` |
| Status | Approved; in force from `docs/approved/modules/`. OP-1 … OP-20 (§18) accepted as recommended; changes they make to other approved documents are written in the pull requests of the tasks that need them (architecture §19) |
| Date | 29 Dec 2026 |
| Covers | Implementation Plan v1.6 tasks **P3-01** (shipments and pricing tables), **P3-02** (category, distance-band and price seeds), **P3-06** (shipments: draft and autosave, declaration, publish gates, withdraw, cancel), **P3-07** (pricing function, quotes, draft estimate), the `money` dues stub P3-06 needs, the shipments part of **P3-11** (tests), and the backend side of **P3-09** (parcel screens) |
| Sources | PRD v2.8 §3.5, SHIP-001 … SHIP-006, PRICE-001 … PRICE-003, PAY-010, AUTH-004 (PD-42 drafts), AUTH-005, KYC-001 AC 1, ADMIN-007, ADMIN-010, Appendix A (`CFG-DRAFT-RETENTION-DAYS`, `CFG-SIZE-DIMENSIONS`, `CFG-DECLARED-VALUE-CAP`, `CFG-DISTANCE-BANDS`, `PRICE_TABLE`, `CFG-QUOTE-TTL`, `CFG-COMMISSION-PCT`, `CFG-MIN-COMMISSION`, `CFG-GST-RATE`, `CFG-MIN-TRAVELER-EARNING`), PD-14, PD-15, PD-17, PD-37, PD-40, PD-42, PD-58, PD-59, D-20; Architecture v1.14 §6.1–§6.4, §7.1–§7.7, §8.1, §8.4, §8.13, §9.1, §9.5, §10.2, §11.3, §11.4, §12, §19; Database Schema v1.5 §1.2, §1.3, §1.3a, §2, §7.2, §9, §10, §11, §12; App Flow v1.6 §2.4, §2.5, §3.3, §5.1, §9; Implementation Plan v1.6 §2, P3, P4-05, P4-07, P4-11, P5-07, §5, §8; platform specification v1.8; access specification v1.6 §10, §11.3, §13 (`access.user.personal_data_reset`), §14, OP-22; network specification draft v0.1 (contracts `cityPairs.find`, `trips.getFacts`); code read for exact names: `packages/contracts/src/{errors,events,config,switches,access}.ts`, `apps/api/src/modules/access/contracts/index.ts` |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents (architecture §19 step 1). Where an approved document already says something, this spec cites it and does not repeat the rule.
- Anything that would **change** an approved document is not decided here. It is listed in **§18 Open points**, each with a recommendation (architecture §19 steps 3–4).
- "shipments" = `apps/api/src/modules/shipments/`, layer **L4**, owning `shp_` (domain folder `shipments/`) and `prc_` (domain folder `pricing/`) (arch §6.1, §6.2). It may call `platform`, `access`, `money` and `network` (arch §6.3). Pricing lives here; there is no separate pricing module.
- Names in `code` that are states, errors, events, config keys, switch keys or staff commands are defined **only** in `packages/contracts`. A ✓ marks a name already in an approved document; every other name is **new** and listed in §15.
- Every mutation uses the kernel `idempotency` (platform spec §4).
- **PD-59 applies:** recipient and sender messages go through comms (WhatsApp or in-app); shipments emits events only.

---

## 1. Scope

### 1.1 In scope (P3)

| Area | Plan task | Delivered in P3 |
|---|---|---|
| Shipments and pricing tables, state events (§2) | P3-01 | Full |
| Seeds: categories (with the prohibited baseline), distance bands, draft price table (§2.5) | P3-02 | Full; values marked TBD stay TBD (**OP-9**) |
| Draft and autosave, recipient data, send to myself (§4) | P3-06 | Full |
| Declaration and publish gates: dues, account, KYC, SHIP-002, switches (§5) | P3-06 | Full; dues through the `money` stub until P5-07 (§5.4) |
| Withdraw, cancel (§6) | P3-06 | Full single-aggregate commands; P4-11 wraps them to cancel REQUESTED/OFFERED bookings |
| Deletion of never-published drafts: retention and PD-42 handler (§7) | P3-06 (access OP-22) | Full |
| Pricing function, quotes, draft estimate (§8) | P3-07 | Full function and contracts; quotes are first created by marketplace in P4 |
| Shipments part of P3-11 (§17) | P3-11 | Full |

### 1.2 Out of scope here

| Item | Where it is built |
|---|---|
| Matching, requests, offers, bookings; creating quotes for them | marketplace P4 (calls `pricing.createQuote`) |
| System-cancelling REQUESTED/OFFERED bookings on withdraw, cancel, expiry (`PARCEL_WITHDRAWN`, `PARCEL_CANCELLED`, `PARCEL_EXPIRED`) | marketplace P4-11 (calls §6 commands) |
| OPEN → EXPIRED sweep (SHIP-005) | P4-05 sweeper using `shipments.listDueExpire` / `shipments.expire` (§6.4) |
| OPEN → DRAFT on owner restriction | marketplace P4-07 calling `shipments.unpublish` (§6.3) |
| OPEN → LOCKED → IN_DELIVERY → CLOSED, LOCKED → OPEN, CLOSED → IN_DELIVERY | marketplace P4 / custody P6 calling §6.5 commands |
| Real sender dues (PAY-010) | money P5-07 (replaces the stub, §5.4) |
| Recipient contact decryption for notifications (`RECIPIENT_CONTACT_DECRYPT`) and staff reveal | comms/custody (P4–P6) and backoffice P9-07b, through §11.2's contract |
| Saved recipients (`usr_saved_recipient`) | not in P3 (**OP-14**) |
| Category management screen | none in the pilot (ADMIN-010: master data via seed migrations) |
| Screens | P3-09 |

### 1.3 Dependencies

| Needs | From | Used for |
|---|---|---|
| `requireActive`, `getKycStatus` | access spec §10, §14 | publish (§5.3) |
| `money.dues.hasUnpaidSenderDues(userId)` | `money` contract stub (§5.4) | publish |
| `cityPairs.find(cityA, cityB)`, `cities.get(ids)` | network spec §14 | estimate (§8.4), `SWITCH-CITY-PAIR` scope (§5.3) |
| `trips.getFacts(tripId)` | network spec §14 | `createQuote` (§8.3, P4) |
| Kernel `db`, `idempotency`, `outbox`, `switches`, `config`, `crypto`, `sweep`, `jobs`, `clock`, `rateLimit` | platform spec v1.8 | throughout |

---

## 2. Database (P3-01, P3-02)

### 2.1 Tables

Columns and constraints are **exactly** schema §7.2. This section adds types, NULL rules, defaults, indexes and checks only.

| Table | Columns (beyond std/append), with types | Indexes and constraints added here |
|---|---|---|
| `shp_category` (std) | `code text NOT NULL`, `name text NOT NULL`, `name_hi text NULL`, `prohibited boolean NOT NULL DEFAULT false`, `active boolean NOT NULL DEFAULT true` | UNIQUE `(code)` (schema); CHECK `code ~ '^[A-Z][A-Z0-9_]{1,39}$'` |
| `shp_shipment` (std, sweep) | `sender_id uuid NOT NULL` FK → `idn_user`, `status text NOT NULL DEFAULT 'DRAFT'`, `origin_city_id uuid NULL` FK → `rte_city`, `destination_city_id uuid NULL` FK, `size_class text NULL`, `weight_g integer NULL`, `category_id uuid NULL` FK, `description text NULL`, `declared_value_paise integer NULL`, `fragile boolean NOT NULL DEFAULT false`, `window_start timestamptz NULL`, `window_end timestamptz NULL`, `recipient_name_enc bytea NULL`, `recipient_phone_enc bytea NULL`, `recipient_phone_hmac bytea NULL`, `recipient_is_sender boolean NOT NULL DEFAULT false`, `recipient_consent boolean NOT NULL DEFAULT false`, `payment_method text NULL`, `published_at`, `expires_at`, `cancelled_at` (`timestamptz NULL`) | CHECK `status IN (…7 values)` (schema); CHECK `origin_city_id <> destination_city_id` (schema); CHECK `declared_value_paise BETWEEN 100 AND 500000` (schema); CHECK `payment_method IN ('ONLINE','CASH_PICKUP','COD')` (schema); index `(origin_city_id, destination_city_id) WHERE status = 'OPEN'` (schema); index `(sender_id, status)` (schema); sweep index `(expires_at) WHERE status = 'OPEN'` (schema §1.3a); **added:** CHECK `size_class IN ('S','M','L')`; CHECK `weight_g > 0`; CHECK `char_length(description) BETWEEN 5 AND 200` (schema "5–200"); CHECK `window_end > window_start`; CHECK `(recipient_phone_enc IS NULL) = (recipient_phone_hmac IS NULL)`; CHECK `status = 'DRAFT' OR status = 'CANCELLED' OR (every publish field NOT NULL AND recipient_consent AND (recipient_is_sender OR recipient_phone_enc IS NOT NULL))` (**OP-1**); CHECK `(status = 'CANCELLED') = (cancelled_at IS NOT NULL)`; partial index `(updated_at) WHERE status = 'DRAFT' AND published_at IS NULL` for the draft-retention sweep (§7.1, **OP-11**) |
| `shp_declaration` (append) | `shipment_id uuid NOT NULL` FK, `text_version text NOT NULL`, `typed_name_enc bytea NOT NULL`, `ip_hmac bytea NULL`, `signed_at timestamptz NOT NULL` | index `(shipment_id, signed_at)` |
| `shp_sensitive_access` (append) | `shipment_id uuid NOT NULL` FK, `kind text NOT NULL`, `field text NOT NULL`, `viewer_actor_type text NOT NULL`, `viewer_actor_id uuid NULL`, `purpose text NOT NULL` | CHECK `kind IN ('RECIPIENT_CONTACT_DECRYPT','STAFF_REVEAL')`, CHECK `field IN ('recipient_phone','recipient_name')` (schema); index `(shipment_id, created_at)` |
| `shp_state_event` (append) | as schema §1.3; `aggregate_type` `shipment` | index `(aggregate_id, created_at)` |
| `prc_distance_band` (std) | `code text NOT NULL`, `min_m integer NOT NULL`, `max_m integer NULL`, `effective_from timestamptz NOT NULL`, `effective_to timestamptz NULL` | exclusion: no two bands with overlapping `int4range(min_m, max_m, '[)')` in overlapping `tstzrange(effective_from, effective_to)` (schema "no overlaps per effective period"); CHECK `max_m IS NULL OR max_m > min_m`; CHECK `min_m >= 0`; UNIQUE `(code, effective_from)` |
| `prc_price_table` (std) | `size_class text NOT NULL`, `band_id uuid NOT NULL` FK, `price_paise integer NOT NULL`, `effective_from timestamptz NOT NULL`, `effective_to timestamptz NULL`, `config_version text NOT NULL` | UNIQUE `(size_class, band_id, effective_from)` (schema); CHECK `size_class IN ('S','M','L')`; CHECK `price_paise > 0` |
| `prc_quote` (append) | `shipment_id uuid NOT NULL` FK, `trip_id uuid NOT NULL` FK → `rte_trip`, `pickup_stop_id uuid NOT NULL` FK → `rte_trip_stop`, `delivery_stop_id uuid NOT NULL` FK, `distance_m integer NOT NULL`, `distance_source text NOT NULL`, `band_code text NOT NULL`, `price_paise`, `commission_paise`, `gst_paise`, `earning_paise` (`integer NOT NULL`), `payment_method text NOT NULL`, `config_version text NOT NULL`, `valid_until timestamptz NOT NULL` | CHECK `price_paise = commission_paise + gst_paise + earning_paise` (schema); CHECK `distance_source IN ('SCHEDULE','ROUTING','CITY_PAIR_FALLBACK')`; CHECK `payment_method IN ('ONLINE','CASH_PICKUP','COD')`; CHECK `distance_m > 0`; CHECK `pickup_stop_id <> delivery_stop_id`; index `(shipment_id, trip_id, created_at)` |

FKs from `shp_shipment` and `prc_quote` to `rte_*` and `idn_user` are higher → lower and allowed (schema §1.2, arch §11.3).

### 2.2 Grants

Platform spec §2.2 default (SELECT, INSERT, UPDATE; append tables SELECT, INSERT). Deleting never-published drafts (schema §10, PD-42) needs DELETE on `shp_shipment` (**OP-11**).

### 2.3 Lock order (arch §7.2)

User commands: `idn_user` FOR SHARE via `requireActive` (rank 1) → `shp_shipment` FOR UPDATE (rank 3). `prc_*` rows are never locked (append quotes; effective-dated price rows read without locks). No shipments command locks a network row; P4 use cases that lock both follow the arch §7.2 ranks.

### 2.4 State-event causes

`SHIPMENT_STATE_CAUSES` (new names): `CREATED`, `PUBLISHED`, `WITHDRAWN`, `UNPUBLISHED:<restriction>`, `CANCELLED` (`DRAFT_DELETED` is not written — deleted drafts leave no row, §7), `EXPIRED`, `LOCKED`, `UNLOCKED:<cause>`, `PICKED_UP`, `CLOSED:<outcome>`, `REOPENED`.

### 2.5 Seeds (P3-02)

- `shp_category`: pilot categories with `prohibited = true` for the PRD SHIP-002 baseline (narcotics, weapons, hazardous, cash and instruments, jewellery, alcohol and tobacco, prescription medicines, live animals and plants, perishable food). The list is [PROPOSED] pending product owner and counsel; changes go through seed migrations (ADMIN-010).
- `CFG-DISTANCE-BANDS`, `PRICE_TABLE` (and the other alpha keys): P3-02 seeds the **alpha** values given by the product owner into `config.yaml`, marked alpha-draft in the config registry (**OP-9**). Per **OP-10** the config keys are the single source; P3-02 writes no `prc_distance_band` / `prc_price_table` rows. `shipments.sync-price-config` (P3-07) fills the tables, including a one-time projection of the current config when it is first deployed.

---

## 3. State machine (SHIP-006, arch §7.1)

| From | To | Command | Built in |
|---|---|---|---|
| — | DRAFT | `createDraft` | P3 |
| DRAFT | OPEN | `publish` | P3 |
| OPEN | DRAFT | `withdraw` (sender) / `unpublish` (restriction) | P3 commands; P4-11 / P4-07 wrap |
| DRAFT, OPEN | CANCELLED | `cancel` | P3; P4-11 wraps |
| OPEN | EXPIRED | `expire` | command P3, sweeper P4-05 |
| OPEN → LOCKED, LOCKED → OPEN, LOCKED → IN_DELIVERY, IN_DELIVERY → CLOSED, CLOSED → IN_DELIVERY | `lock`, `unlock`, `markPickedUp`, `close`, `reopen` | commands P3 (§6.5), callers P4 / P6 |
| DRAFT (never published) | (row deleted) | retention / PD-42 (§7) | P3 |

Each transition is a conditional UPDATE; zero rows → `STATE_CONFLICT` with `currentStatus` (arch §7.1); one `shp_state_event` per transition in the same transaction.

---

## 4. Draft and autosave (P3-06, SHIP-001; App Flow §5.1)

### 4.1 Fields and per-field validation

`POST /shipments` creates a DRAFT with any subset of fields; `PATCH /shipments/{id}` updates any subset (only DRAFT, else `STATE_CONFLICT` — SHIP-004 "an OPEN parcel is never edited directly"). No KYC needed for a draft. Validation at autosave is per field; completeness is checked at publish (§5.2).

| Field | Rule (`VALIDATION_FAILED` path / reason unless stated) |
|---|---|
| `originCityId`, `destinationCityId` | active cities from `network.cities.get`; different (`same_city`) (PD-14) |
| `sizeClass` | S, M, L; dimensions for display from `CFG-SIZE-DIMENSIONS` |
| `weightG` | > 0 and ≤ the size class limit (**OP-2**) |
| `categoryId` | active category; `prohibited = true` → `prohibited` (SHIP-002 "not selectable") |
| `description` | trimmed, 5–200 chars |
| `declaredValuePaise` | ≥ 100 (₹1) and ≤ `CFG-DECLARED-VALUE-CAP` → above it **`DECLARED_VALUE_ABOVE_CAP`** ✓ (also at publish, §5.3; **OP-3**) |
| `fragile` | boolean |
| `windowStart`, `windowEnd` | ISO instants; `windowEnd > windowStart` (`window_order`); `windowEnd > now` (`window_past`) |
| `recipient` | `{ isSender: true }` or `{ name (2–60), phone (valid Indian mobile, E.164 normalised), consent: true }`. `isSender: true` stores no name or phone (**OP-4**) and sets `recipient_consent = true` (the checkbox is pre-ticked and hidden, SHIP-001) |
| `paymentMethod` | ONLINE, CASH_PICKUP, COD; payment switches are **not** checked here (App Flow greys paused methods; arch §7.7 checks them at match and request) |

Recipient phone: `recipient_phone_enc` (AAD `shp_shipment.recipient_phone_enc:<id>`), `recipient_phone_hmac = blindIndex(PHONE, E.164)` ✓ (shared phone key, schema §1.3a); name `recipient_name_enc`.

Locks: user share is **not** taken for drafts (no eligibility needed); shipment FOR UPDATE (rank 3). A PATCH racing a publish waits on the row lock and then sees OPEN → `STATE_CONFLICT` (SHIP-001 "a draft cannot be edited while its publish request is being processed").

### 4.2 Reads

`GET /shipments` (own; filter `status`; cursor), `GET /shipments/{id}` (own): every field; recipient name and phone **decrypted for the sender** (own data; not logged, as access §7.4 — **OP-13**); `published`, `expiresAt`, `declarationSignedAt` (latest). "Duplicate" (App Flow §5.1) is a web prefill from this read followed by `POST /shipments`; no endpoint.

### 4.3 Route status guard

SUSPENDED users: `GET /shipments*` served (App Flow §3.3); `POST /shipments`, `PATCH` → `ACCOUNT_SUSPENDED` (access §11.3). `POST /shipments/{id}/publish`: see §5.3 step 1 (**OP-5**).

---

## 5. Declaration and publish (P3-06, SHIP-002, SHIP-003, arch §7.7, §8.1)

### 5.1 Declaration

The publish request carries the declaration: `{ declaration: { textVersion, typedName, accepted: true } }`. `textVersion` must be the current entry of `DECLARATION_TEXT_VERSIONS` (contracts, changed by reviewed PR like access `LEGAL_DOCUMENTS`); `typedName` trimmed 2–80 chars; `accepted` must be `true`. Missing or invalid → `VALIDATION_FAILED` path `declaration` (SHIP-002 AC 2 "declaration not signed → publish fails"). One `shp_declaration` row per successful publish (schema "one per publish"): `typed_name_enc` (AAD `shp_declaration.typed_name_enc:<id>`), `ip_hmac = blindIndex(RATE_LIMIT, ip)` (as access `usr_consent`), `signed_at = now`. Whether `typedName` must match the KYC legal name: **OP-6**.

### 5.2 Publish completeness

Every field of §4.1 present; `recipient_consent = true`; `windowEnd > now + PUBLISH_MIN_WINDOW` [PROPOSED 0, i.e. only "in the future"].

### 5.3 Publish command

Order (first failure wins; one transaction; the order is fixed by P3-06 and arch §7.3 "Account, KYC and dues"):

1. Route: authenticated user; this route serves SUSPENDED users to the use case so that dues are reported first (**OP-5**).
2. `db.tx`:
   1. **Dues** — `money.dues.hasUnpaidSenderDues(senderId)` → `true` → **`DUES_BLOCKED`** ✓ (PAY-010, PD-58; `extra` none). Checked first (P3-06, P3-11).
   2. **Account** — `access.requireActive(senderId)` (rank 1, FOR SHARE): RESTRICTED → `ACCOUNT_RESTRICTED` with `restrictionReasons`; SUSPENDED → `ACCOUNT_SUSPENDED`.
   3. **KYC** — `getKycStatus` ≠ VERIFIED → `KYC_REQUIRED` (`extra.kycStatus`) (SHIP-003; KYC-001 AC 1: the draft is kept, the web goes to `/kyc` with `resume=PUBLISH_PARCEL:<id>`, contracts `KYC_RESUME_ACTIONS` ✓).
   4. Lock shipment FOR UPDATE (rank 3); status DRAFT else `STATE_CONFLICT`.
   5. **SHIP-002 eligibility** — completeness (§5.2) → `VALIDATION_FAILED` with every failing path; category now prohibited or inactive → `VALIDATION_FAILED` path `categoryId`; weight above class limit → `VALIDATION_FAILED`; `declared_value_paise > CFG-DECLARED-VALUE-CAP` → `DECLARED_VALUE_ABOVE_CAP` (SHIP-002 AC 1); declaration (§5.1) → `VALIDATION_FAILED` path `declaration`.
   6. **Switches** with `requireOnTx` (direct read, arch §7.7): `SWITCH-NEW-BOOKINGS`; `SWITCH-CITY-PAIR` scoped by `network.cityPairs.find(origin, destination).id` (no pair row → no scoped switch → treated ON, platform switches rule). Off → `SERVICE_PAUSED` (`extra.switchKey`); the parcel stays DRAFT (App Flow §5.1).
   7. DRAFT → OPEN; `published_at = now`; `expires_at = window_end` (SHIP-005); insert `shp_declaration`; state event `PUBLISHED`; outbox `shipments.shipment.published { shipmentId, originCityId, destinationCityId, sizeClass }` ✓ (marketplace alerts P4).
3. Response `200 { status: 'OPEN', expiresAt }`; the web goes to `/parcels/{id}/matches` (P4; until then the parcel page).

### 5.4 `money` dues stub (until P5-07)

P3 creates the `money` module skeleton (`apps/api/src/modules/money/`, layer L2) with only `contracts/index.ts` exporting `MoneyDues { hasUnpaidSenderDues(userId): Promise<boolean> }` and an implementation that returns `false` (Plan P3-06 "stub returns no dues until P5-07"). Tests replace it with a fake returning `true`. P5-07 replaces the implementation; the contract does not change. P4-02 adds `cashThrottled(travelerIds) → Set<travelerId>` (travelers whose dues are at or above `CFG-DUES-THROTTLE`, MATCH-001 rule 8), a stub returning an empty set until P5-07 (v1.3, marketplace specification OP-10). No `money` tables in P3.

---

## 6. Withdraw, cancel and commands for higher modules (P3-06)

### 6.1 Withdraw (SHIP-004)

`POST /shipments/{id}/withdraw` → OPEN → DRAFT (state event `WITHDRAWN`); `published_at` and `expires_at` keep their values (`published_at` marks "was published once", §7); the next publish needs SHIP-002 and a new declaration. Status ≠ OPEN → `STATE_CONFLICT` (a LOCKED parcel has a live booking: SHIP-004 "cancel the booking first"). In P3 no bookings existed; from P4-11 the route is served by marketplace (OP-27), which cancels REQUESTED/OFFERED bookings (`PARCEL_WITHDRAWN`) and calls `shipments.withdraw` in the same transaction. No account guard (a restricted sender may still withdraw). Locks: shipment update (3).

### 6.2 Cancel (SHIP-006; App Flow "Delete draft")

`POST /shipments/{id}/cancel` → DRAFT or OPEN → CANCELLED, `cancelled_at`. Other states → **`CANCEL_NOT_ALLOWED`** ✓ (arch §9.5). From P4-11 served by marketplace (`PARCEL_CANCELLED`; OP-27). App Flow's "Delete draft" calls this route; the row stays as CANCELLED (no hard delete of a user-visible record; only never-published drafts past retention are deleted, §7). No account guard.

### 6.3 Contracts for marketplace and custody

All join the caller's transaction and assume the caller's locks.

| Command | Effect | First caller |
|---|---|---|
| `shipments.withdraw(id, actor)`, `shipments.cancel(id, actor)` | §6.1, §6.2 | marketplace P4-11 |
| `shipments.unpublish(id, cause)` | OPEN → DRAFT (`UNPUBLISHED:<restriction>`; v1.5: the cause is the cascade trigger — a restriction reason, `SUSPENDED` or `KYC_REVERIFY`) | marketplace P4-07 |
| `shipments.listIdsBySender(senderId, statuses)` (v1.5, marketplace OP-6) | read: the sender's parcel ids in the given statuses, by id (index `(sender_id, status)`) | marketplace P4-07 (cascade: OPEN) |
| `shipments.listDueExpire(now)`, `shipments.expire(id)` | OPEN with `expires_at ≤ now` → EXPIRED | P4-05 sweeper |
| `shipments.lock(id)`, `unlock(id, cause)`, `markPickedUp(id)`, `close(id, outcome)`, `reopen(id)` | SHIP-006 transitions of §3 | marketplace P4, custody P6 |
| `shipments.getFacts(id)` → non-personal fields (cities, size, weight, category id and name, description, fragile, window, declared value, payment method, status; v1.4, marketplace OP-6) | read | marketplace P4 |
| View `shp_v_open_shipment` (raw-objects registry): OPEN parcels — `shipment_id`, `sender_id`, origin and destination city, size class, weight, category id and name, description, fragile, declared value, window, payment method, `published_at`, `expires_at`; never recipient data or the declaration (v1.3, marketplace specification OP-6; arch §6.2 rule 2) | read (SQL) | marketplace matching P4-02 (traveler view), alerts P4-06 |
| `shipments.getRecipientContact(id, viewer, purpose)` (logged, §11.2) | read | comms / custody P4–P6 |

---

## 7. Draft deletion (schema §10, PD-42, access OP-22)

### 7.1 Retention

Sweeper `shipments.sweep-draft-retention` (**OP-11**: new sweeper, not in Plan §5): daily; due rows = `status = 'DRAFT' AND published_at IS NULL AND updated_at < now − CFG-DRAFT-RETENTION-DAYS`; leases per kernel `sweep` (schema §1.3a); deletes the row (and its `shp_state_event` rows stay, they hold no personal data). Drafts that were once published (withdrawn back to DRAFT) are kept: they have declarations and state history (schema §10 "only if never published").

### 7.2 PD-42 reset

Handler `shipments.delete-reset-drafts` on `access.user.personal_data_reset` ✓ `{ userId }`: in one transaction delete every `shp_shipment` of the user with `status = 'DRAFT' AND published_at IS NULL`. Idempotent (`plt_processed_event`). AUTH-004 AC 3 "drafts cleared before the home screen" is met when this handler has run (seconds; access OP-22 accepted).

---

## 8. Pricing (P3-07, PRICE-001 … PRICE-003, arch §8.4)

### 8.1 Pure function (`modules/shipments/pricing/domain/price.ts`)

`price(sizeClass, distanceM, paymentMethod, cfg)` → `{ band, P, C, G, E, meetsMinEarning } | { unpriced: 'OUT_OF_BANDS' | 'NO_PRICE' }`, all integer paise:

1. `band` = the band with `min_m ≤ distanceM < max_m` (`max_m` NULL = open-ended) in the effective band set; none → `OUT_OF_BANDS`.
2. `P` = price-table entry `(sizeClass, band)`; none → `NO_PRICE`. Cash methods (`CASH_PICKUP`, `COD`): `P = ceil(P / 1000) × 1000` (₹10 up, PRICE-001).
3. `C = max(roundHalfUp(P × CFG-COMMISSION-PCT / 10000), CFG-MIN-COMMISSION)` (basis points).
4. `G = roundHalfUp(C × CFG-GST-RATE / 10000)`.
5. `E = P − C − G` (exact, so `P = C + G + E` always).
6. `meetsMinEarning = E ≥ CFG-MIN-TRAVELER-EARNING` (PRICE-002: below → "not offered at that price"; marketplace hides such results and refuses quotes, §8.3).

`roundHalfUp` on integers only (no floating point). `cfg` is a `config.snapshot` of the six keys (plus the band and price rows) taken once per call.

### 8.2 Bands and prices: config and tables

Arch §8.4 says the band comes "from `prc_distance_band` (`CFG-DISTANCE-BANDS`)" and the price "from `prc_price_table`", while the config registry also holds `CFG-DISTANCE-BANDS` and `PRICE_TABLE` as structured keys. **OP-10** recommends: the config keys are the single source of truth (they get ADMIN-007 two-approver history); a handler `shipments.sync-price-config` on `platform.config.changed` for those two keys writes a new effective-dated set into `prc_distance_band` / `prc_price_table` (closing the previous set with `effective_to`), with `config_version` = the config version. The function reads the tables' current set. Until accepted, P3-07 implements the tables as the read source and seeds them (§2.5).

**As built (P3-07, OP-10 accepted):**
- Price rows carry `config_version = PRICE_TABLE@<v>;CFG-DISTANCE-BANDS@<v>` (the first two parts of §8.5). The handler reconciles to the values **stored now**, not to the event's version, so out-of-order or repeated events are harmless; a set whose version is already open is left alone. The new set starts at the handler's clock time (1 ms after the open set's start if that is not earlier); runs are serialised by a transaction advisory lock. Before writing, it checks the two keys together (every `PRICE_TABLE` band exists in `CFG-DISTANCE-BANDS`, no duplicate size × band or band code); if not, it writes nothing, keeps the open set and logs the problem by code (no prices).
- A quote's `config_version` (§8.5) takes the two table parts from the price rows it used and the four rule keys from `config.snapshot`. No band or price row in force, or a rule key without a value, = "pricing config not set" (`NOT_PRICED`, OP-9).
- **First deploy.** The `platform.config.changed` events of the P3-02 deploy were handled before this handler existed. Migration `20261228120000_price_config_projection` emits one `platform.config.changed` per stored source key through the outbox, only while `prc_price_table` is empty; the handler then projects as for any change. On a database without stored values (fresh databases, where migrations run before `config:apply`) it emits nothing and that `config:apply` triggers the projection. Chosen over a worker-startup step so the worker boot does no pricing work and the projection stays in the handler.

### 8.3 Quotes (`pricing.createQuote`, used from P4)

`pricing.createQuote({ shipmentId, tripId, pickupStopId, deliveryStopId, paymentMethod })` on the caller's transaction:
- reads `trips.getFacts(tripId)` (network); both stops on the trip, `pickup.seq < delivery.seq`, both with distances, else `VALIDATION_FAILED`;
- `distance_m = cum_distance_m[delivery] − cum_distance_m[pickup]` (arch §8.2); `distance_source` = `CITY_PAIR_FALLBACK` if either stop has it, else the delivery stop's source (**OP-12**);
- `price(...)`; `unpriced` or `!meetsMinEarning` → `QUOTE_UNAVAILABLE` (new, **OP-7**), no row; extra `reason` = `OUT_OF_BANDS`, `NO_PRICE`, `NOT_PRICED` (pricing config not set, §8.2) or `BELOW_MIN_EARNING`;
- the shipment must exist (`NOT_FOUND`) and have a size class; the `VALIDATION_FAILED` issue paths are `pickupStopId`, `deliveryStopId` and `shipmentId`; an unknown trip → `NOT_FOUND`;
- inserts `prc_quote` with `band_code`, amounts, `config_version` (§8.5), `valid_until = now + CFG-QUOTE-TTL`.
- `pricing.getQuote(id)` read; `pricing.isUsable(quote, now)` = `now < valid_until` (only for **creating** a request or offer; PRICE-003, PD-15: once attached it is honoured until the request or offer ends; accept never re-prices — owned by marketplace P4).
- `pricing.priceForMatch(legs[])`: same calculation without inserting, one snapshot for all legs, for match lists (marketplace P4, PD-50 price sort); each leg → the amounts and `config_version`, or `{ available: false, reason }` with the `QUOTE_UNAVAILABLE` reasons.

### 8.4 Draft estimate (SHIP-001, PD-37)

`GET /shipments/{id}/estimate` (own; any status) → origin, destination and size required, else `200 { available: false, reason: 'INCOMPLETE' }`; `network.cityPairs.find` → none → `{ available: false, reason: 'NO_CITY_PAIR' }`; price `(size, pair.distanceM, paymentMethod ?? 'ONLINE')` → unpriced or pricing config not set (alpha before values) → `{ available: false, reason: 'NOT_PRICED' }`; else `200 { available: true, estimatePaise: P, distanceM, band }`. Not persisted (arch §8.4); never used for a booking (PRICE-001). The web shows "Estimated ₹X · exact price depends on the trip".

### 8.5 `config_version` on quotes

`prc_quote.config_version` is one text value: `PRICE_TABLE@<v>;CFG-DISTANCE-BANDS@<v>;CFG-COMMISSION-PCT@<v>;CFG-MIN-COMMISSION@<v>;CFG-GST-RATE@<v>;CFG-MIN-TRAVELER-EARNING@<v>` from `config.snapshot` (PRICE-001 "config versions"; **OP-12** confirms the format).

---

## 9. Endpoints (`app.<domain>/api/v1`)

"Idem." = `Idempotency-Key` required. Every mutation takes the kernel write limit (`WRITE_RATE_LIMIT`). Not own → `NOT_FOUND`.

| Method + path | Actor | PRD | Request → response | Rate limit | Idem. | Errors |
|---|---|---|---|---|---|---|
| GET /shipment-categories | user | SHIP-001, SHIP-002 | → `{ items: [{ id, code, name, nameHi }] }` — active, **not** prohibited; plus `prohibitedExamples[]` (names only) for the declaration page (**OP-8**) | — | — | — |
| POST /shipments | sender | SHIP-001 | any subset of §4.1 → `201` shipment | write | yes | VALIDATION_FAILED, DECLARED_VALUE_ABOVE_CAP, ACCOUNT_SUSPENDED |
| PATCH /shipments/{id} | sender (own) | SHIP-001, SHIP-004 | subset of §4.1 → `200` shipment | write | yes | VALIDATION_FAILED, DECLARED_VALUE_ABOVE_CAP, STATE_CONFLICT, NOT_FOUND, ACCOUNT_SUSPENDED |
| GET /shipments/{id}/estimate | sender (own) | SHIP-001, PRICE-001, PD-37 | → §8.4 | `ESTIMATE_RATE_LIMIT` [PROPOSED 60/min/user] | — | NOT_FOUND, RATE_LIMITED |
| POST /shipments/{id}/publish | sender (own) | SHIP-002, SHIP-003, PAY-010, ADMIN-007 | `{ declaration: { textVersion, typedName, accepted } }` → `200 { status: 'OPEN', expiresAt }` | write | yes | DUES_BLOCKED, ACCOUNT_RESTRICTED, ACCOUNT_SUSPENDED, KYC_REQUIRED, VALIDATION_FAILED, DECLARED_VALUE_ABOVE_CAP, SERVICE_PAUSED, STATE_CONFLICT, NOT_FOUND |
| POST /shipments/{id}/withdraw — **served by marketplace** (P4-11, OP-27) | sender (own) | SHIP-004 | — → `200 { status: 'DRAFT' }` | write | yes | STATE_CONFLICT, NOT_FOUND |
| POST /shipments/{id}/cancel — **served by marketplace** (P4-11, OP-27) | sender (own) | SHIP-006 | — → `200 { status: 'CANCELLED' }` | write | yes | CANCEL_NOT_ALLOWED, NOT_FOUND |
| GET /shipments; GET /shipments/{id} | owner (any status incl. SUSPENDED) | SHIP-* | §4.2 | — | — | NOT_FOUND |

The two rows marked "served by marketplace" keep their paths, bodies and errors; their controllers live in marketplace because they must cancel the parcel's REQUESTED/OFFERED bookings in the same transaction, which shipments (L4) cannot do (marketplace specification §9.3, OP-27); shipments keeps the commands `shipments.withdraw` / `cancel` (§6.3).

---

## 10. Error codes

| Code | Status (**OP-7**) | Raised by | `extra` |
|---|---|---|---|
| `DECLARED_VALUE_ABOVE_CAP` ✓ | 400, with field path `declaredValuePaise` | autosave, publish | `capPaise` |
| `DUES_BLOCKED` ✓ | 403 | publish (P4: request, accept offer) | — |
| `KYC_REQUIRED` ✓ | 403 | publish | `kycStatus` |
| `CANCEL_NOT_ALLOWED` ✓ | 409 | cancel | `currentStatus` |
| `QUOTE_UNAVAILABLE` (new) | 409 | `createQuote` (P4 callers map it) | `reason` (`QUOTE_UNAVAILABLE_REASONS`, §8.3) |
| `ACCOUNT_RESTRICTED` ✓, `ACCOUNT_SUSPENDED` ✓, `STATE_CONFLICT`, `SERVICE_PAUSED` ✓ | as access spec §12 / platform | publish, edits | as there |

---

## 11. Privacy

### 11.1 Encrypted fields (arch §10.2, schema §2)

`shp_shipment.recipient_name_enc`, `recipient_phone_enc` (per-row AAD), `recipient_phone_hmac` (PHONE blind index, shared key); `shp_declaration.typed_name_enc`; `ip_hmac` (RATE_LIMIT key). Never to the Travel Partner (schema §2): `getFacts` and every P4 match/request payload exclude recipient data.

### 11.2 Sensitive access

`shipments.getRecipientContact(id, viewer, purpose)` decrypts and writes one `shp_sensitive_access` row per field (`RECIPIENT_CONTACT_DECRYPT` for system/comms with `purpose = notification:<id>`; `STAFF_REVEAL` for staff with the reason) in the same transaction (arch §8.13). Sender reads of own data are not logged (**OP-13**). For `recipient_is_sender` the contract resolves the sender's own contact through `access.getContactForNotification` (access logs it) (**OP-4**).

### 11.3 Retention

Never-published drafts deleted (§7). Recipient data of other parcels anonymised per schema §10 by `backoffice.retention` calling `shipments.anonymiseRecipients(before)` (contract provided in P3, job in P9).

---

## 12. Jobs, sweepers, handlers

| Name | Kind | Trigger | Effect |
|---|---|---|---|
| `shipments.sweep-draft-retention` | sweeper (**OP-11**) | daily 03:30 IST | §7.1 |
| `shipments.delete-reset-drafts` | handler | `access.user.personal_data_reset` ✓ | §7.2 |
| `shipments.sync-price-config` | handler (**OP-10**) | `platform.config.changed` for `PRICE_TABLE`, `CFG-DISTANCE-BANDS` | §8.2 |

The OPEN → EXPIRED sweeper is P4-05.

---

## 13. Events

| Event | When | Payload | Known subscribers |
|---|---|---|---|
| `shipments.shipment.published` ✓ | DRAFT → OPEN | `{ shipmentId, originCityId, destinationCityId, sizeClass }` | marketplace alerts (P4) |

Consumed: `access.user.personal_data_reset` ✓; `platform.config.changed` ✓ (**OP-10**). No comms template in P3 (publish has an in-app result; expiry notification is P4-05).

---

## 14. Contracts offered (`modules/shipments/contracts`)

§6.3 plus: `pricing.createQuote`, `pricing.getQuote`, `pricing.isUsable`, `pricing.priceForMatch` (marketplace P4); `shipments.anonymiseRecipients` (backoffice P9).

---

## 15. Names, config, switches, metrics

**Config keys used** (all exist in contracts `config.ts`): `CFG-DRAFT-RETENTION-DAYS`, `CFG-SIZE-DIMENSIONS` (TBD), `CFG-DECLARED-VALUE-CAP` (CONFIRMED 500000), `CFG-DISTANCE-BANDS` (TBD), `PRICE_TABLE` (TBD), `CFG-QUOTE-TTL`, `CFG-COMMISSION-PCT`, `CFG-MIN-COMMISSION` (TBD), `CFG-GST-RATE`, `CFG-MIN-TRAVELER-EARNING` (TBD). TBD keys must have values before Stage P (platform startup check); in alpha the estimate reports `NOT_PRICED` while they are unset (**OP-9**). New key proposed: per-class weight limit (**OP-2**).

**Switches** ✓: `SWITCH-NEW-BOOKINGS`, `SWITCH-CITY-PAIR` (scope = `rte_city_pair_distance.id`) at publish with `requireOnTx`. No new switch.

**New names for `packages/contracts`:**

| Kind | Names |
|---|---|
| Error codes | `QUOTE_UNAVAILABLE` (new); ✓ but not in code: `DECLARED_VALUE_ABOVE_CAP`, `DUES_BLOCKED`, `KYC_REQUIRED`, `CANCEL_NOT_ALLOWED` |
| Events | `shipments.shipment.published` ✓ (schema added in P3) |
| States and enums | shipment status, payment method, size class (schema); `SHIPMENT_STATE_CAUSES`; estimate reasons `INCOMPLETE`, `NO_CITY_PAIR`, `NOT_PRICED`; unpriced reasons `OUT_OF_BANDS`, `NO_PRICE`; `QUOTE_UNAVAILABLE_REASONS` (the unpriced reasons, `NOT_PRICED`, `BELOW_MIN_EARNING`; v1.2) |
| Constants | `DECLARATION_TEXT_VERSIONS`, `RECIPIENT_NAME_LENGTH` (2–60), `DESCRIPTION_LENGTH` (5–200), `TYPED_NAME_LENGTH` (2–80), `ESTIMATE_RATE_LIMIT` (bucket `estimate:user:<userId>`), `CASH_ROUNDING_PAISE` (1000), `CASH_PAYMENT_METHODS`, `PRICE_TABLE_CONFIG_KEYS` and `PRICE_RULE_CONFIG_KEYS` (the §8.5 key order; v1.2) |
| Modules | `money` skeleton with `MoneyDues` contract (§5.4) |

**Metrics:** `shipments.publish_total{outcome}` (outcome = error code or OK), `shipments.drafts_deleted_total{cause: RETENTION|PD42}`, `shipments.estimate_total{available}`, `pricing.quote_created_total{source}`, `pricing.unpriced_total{reason}`. **Alerts:** `shipments.sweep-draft-retention` not run for 48 h; `pricing.unpriced_total{reason=OUT_OF_BANDS}` > 0 in pilot (band table gap).

---

## 16. Stubs and test doubles

| Dependency | In P3 |
|---|---|
| Dues | `money` stub (false); test fake can return true |
| Network | real network module (same process) with the fake providers; `cityPairs` from seeds |
| Quotes | `createQuote` called directly by tests (no marketplace until P4) |
| Time | `TestClock` for retention, quote TTL, window checks |
| Postgres | Testcontainers |

---

## 17. Requirement-to-test map

"Int" = integration through HTTP against Testcontainers Postgres; "Unit" = pure; "E2E" = Playwright. Later-phase criteria are listed with their owner.

| Requirement | Test | Level |
|---|---|---|
| SHIP-001 inputs: cities from master list, different | **T-SHP-01** unknown or inactive city → `VALIDATION_FAILED`; same origin and destination → `same_city` | Int |
| SHIP-001 inputs: size S/M/L, dimensions shown | **T-SHP-02** size outside S/M/L rejected; `CFG-SIZE-DIMENSIONS` served to the form (`GET /meta` or config read) | Int |
| SHIP-001 inputs: weight > 0 and ≤ class limit | **T-SHP-03** 0 g and above the limit (**OP-2**) → `VALIDATION_FAILED` | Int |
| SHIP-001 inputs / SHIP-002: prohibited categories not selectable | **T-SHP-04** `GET /shipment-categories` excludes prohibited; PATCH with a prohibited id → `prohibited`; category made prohibited after the draft → publish `VALIDATION_FAILED` | Int |
| SHIP-001 inputs: description 5–200 | **T-SHP-05** 4 and 201 chars rejected; CHECK rejects direct SQL | Int |
| SHIP-001 inputs: declared value ₹1 … cap | **T-SHP-06** 99 paise → `VALIDATION_FAILED`; ₹5,000 accepted | Int |
| SHIP-001 inputs: fragile; delivery window | **T-SHP-07** window end before start or in the past → field errors | Int |
| SHIP-001 inputs: recipient name 2–60, valid Indian mobile, may be own number | **T-SHP-08** bad name length, non-Indian number → errors; recipient phone equal to the sender's own phone typed in → accepted (send to yourself) | Int |
| SHIP-001 inputs: recipient consent; pre-ticked when recipient is sender | **T-SHP-09** publish with `consent` false → `VALIDATION_FAILED`; `isSender: true` → consent true, no recipient ciphertext stored (**OP-4**) | Int |
| SHIP-001 inputs: preferred payment method | **T-SHP-10** each of ONLINE, CASH_PICKUP, COD stored; paused payment switch does not block a draft | Int |
| SHIP-001 inputs: parcel photo at packing time | Owner custody P6 (HAND-003) | — |
| SHIP-001 workflow: autosave as DRAFT; leave and return | **T-SHP-11** POST with two fields, PATCH others over time → all stored; `GET /shipments/{id}` returns them with recipient decrypted for the owner | Int |
| SHIP-001 workflow / PD-37: estimate from city-pair distance once cities and size known | **T-PRC-01** incomplete → `INCOMPLETE`; complete → `estimatePaise` = price of the pair distance; no pair → `NO_CITY_PAIR`; pricing config unset → `NOT_PRICED`; nothing persisted | Int |
| SHIP-001 edge: abandoned drafts deleted after `CFG-DRAFT-RETENTION-DAYS` | **T-SHP-12** never-published draft older than retention → deleted; once-published draft (withdrawn) kept; younger draft kept; second sweeper worker claims nothing (lease) | Int |
| SHIP-001 edge: draft not editable while publish is processed | **T-SHP-13** concurrent publish and PATCH → PATCH sees OPEN → `STATE_CONFLICT`, never a half-applied edit | Int |
| SHIP-002 AC 1: ₹5,001 → `DECLARED_VALUE_ABOVE_CAP` | **T-SHP-14** PATCH 500100 paise → `DECLARED_VALUE_ABOVE_CAP`; config cap lowered to ₹4,000 with a ₹4,500 draft → publish `DECLARED_VALUE_ABOVE_CAP` | Int |
| SHIP-002 AC 2: declaration not signed → publish fails | **T-SHP-15** publish without declaration, with `accepted: false`, with an old `textVersion`, with a 1-char name → `VALIDATION_FAILED` path `declaration`; parcel stays DRAFT; no `shp_declaration` row | Int |
| SHIP-002: checks category, size, weight, value cap; cannot verify contents | covered by T-SHP-03/04/14 | — |
| SHIP-002: declaration stored with time and text version | **T-SHP-16** publish → one `shp_declaration` with version, encrypted typed name, `ip_hmac`, `signed_at`; republish after withdraw → a second row | Int |
| SHIP-003 / P3-11: dues → `DUES_BLOCKED` first | **T-SHP-17** dues fake true + RESTRICTED + KYC not verified → `DUES_BLOCKED`; same with SUSPENDED → `DUES_BLOCKED` (**OP-5**) | Int |
| SHIP-003 / P3-11 / AUTH-005 AC 2: RESTRICTED → `ACCOUNT_RESTRICTED` with reasons; SUSPENDED → `ACCOUNT_SUSPENDED` | **T-SHP-18** no dues, open `RELIABILITY` + `STAFF` → `ACCOUNT_RESTRICTED`, reasons ordered; suspended → `ACCOUNT_SUSPENDED` | Int |
| SHIP-003: KYC VERIFIED; KYC-001 AC 1 draft kept | **T-SHP-19** KYC PENDING → `KYC_REQUIRED` with `kycStatus`; draft unchanged | Int |
| SHIP-003 / P3-11: `SWITCH-NEW-BOOKINGS` and `SWITCH-CITY-PAIR` → `SERVICE_PAUSED` | **T-SHP-20** pause NEW-BOOKINGS → `SERVICE_PAUSED`; pause CITY-PAIR for (A,B) → parcel A→B and B→A paused, A→C publishes; parcel stays DRAFT; switch flipped between validation and commit is seen (direct read) | Int |
| SHIP-003: DRAFT → OPEN; matching results; travelers alerted | **T-SHP-21** publish → OPEN, `published_at`, `expires_at = window_end`, state event, `shipments.shipment.published` in the outbox. Matching (MATCH-001) and alerts (MATCH-005): owner marketplace P4 | Int |
| SHIP-004: OPEN never edited directly | **T-SHP-22** PATCH on OPEN → `STATE_CONFLICT` | Int |
| SHIP-004: withdraw → DRAFT; must pass SHIP-002 again | **T-SHP-23** withdraw → DRAFT; republish without a new declaration → `VALIDATION_FAILED`; with → OPEN | Int |
| SHIP-004: withdraw cancels REQUESTED/OFFERED; refused with a live booking | Owner marketplace P4-11 (shipment LOCKED → `STATE_CONFLICT` covered by **T-SHP-24** using `shipments.lock`) | Int (part) |
| SHIP-005: OPEN past window → EXPIRED; bookings cancelled; notified; duplicate | Command **T-SHP-25** `shipments.expire` on a due OPEN parcel → EXPIRED; not due → `STATE_CONFLICT`. Sweeper, cancellations, notification: owner P4-05. Duplicate: web prefill (E2E **T-E2E-SHP-02**) | Int / E2E |
| SHIP-006: lifecycle transitions | **T-SHP-26** state-machine table test over §3: allowed transitions write a state event; others → `STATE_CONFLICT`; cancel from LOCKED → `CANCEL_NOT_ALLOWED` | Unit + Int |
| SHIP-006: delete draft = cancel | **T-SHP-27** `POST /shipments/{id}/cancel` on DRAFT and OPEN → CANCELLED; on EXPIRED → `CANCEL_NOT_ALLOWED` | Int |
| PD-42 / AUTH-004 AC 3 (drafts part, access OP-22) | **T-SHP-28** `access.user.personal_data_reset` → never-published drafts of the user deleted, published ones untouched, handler idempotent on replay | Int |
| PRICE-001: server-side; band from route distance; table lookup | **T-PRC-02** `price()` table tests over band edges (`min_m` inclusive, `max_m` exclusive), last open band, out of bands → `OUT_OF_BANDS` | Unit |
| PRICE-001: route distance and source on the quote; quote per (parcel, trip, pickup, delivery, method) | **T-PRC-03** `createQuote` → `distance_m` = delivery − pickup cumulative distance; source fallback when either stop is fallback; same parcel on two trips → two prices; quote record has inputs, amounts, `config_version`, `valid_until = now + CFG-QUOTE-TTL` | Int |
| PRICE-001: estimate never used for a booking | Structural: estimate has no persistence and `createQuote` never reads the city pair (code review rule + **T-PRC-04** asserts quotes differ from estimate when route ≠ pair distance) | Int |
| PRICE-001: cash rounded up to ₹10 | **T-PRC-05** P = 12,345 paise: ONLINE → 12,345; CASH_PICKUP and COD → 13,000; already a multiple stays | Unit |
| PRICE-002: commission, GST, earning; integer paise; half-up | **T-PRC-06** worked examples incl. min commission branch and half-up ties; property test (P3-11 "rounding properties"): for random P, `C + G + E = P`, all ≥ 0 when `meetsMinEarning`, `C ≥ CFG-MIN-COMMISSION`, monotone in P | Unit |
| PRICE-002: earning below `CFG-MIN-TRAVELER-EARNING` → not offered | **T-PRC-07** `meetsMinEarning = false` → `createQuote` → `QUOTE_UNAVAILABLE`; hiding from match results: owner marketplace P4 | Unit + Int |
| PRICE-003: sender sees one total; traveler "You earn ₹X" | Owner marketplace P4 (screens) | — |
| PRICE-003: TTL limits creation only; attached quote honoured; accept never re-prices | **T-PRC-08** `isUsable` false after `valid_until`; a price-table change does not alter an existing `prc_quote` row (append-only). Request/offer/accept behaviour: owner marketplace P4 | Unit + Int |
| Bands/prices sync from config (**OP-10**) | **T-PRC-09** config change of `PRICE_TABLE` → new effective set, old closed, quotes keep their `config_version` | Int |
| Encryption, no recipient data to travelers | **T-DB-SHP-01** recipient name/phone, typed name stored only as ciphertext; `getFacts` has no recipient fields; `getRecipientContact` writes one access row per field | Int |
| Schema checks of §2.1 | **T-DB-SHP-02** each added CHECK and index; band overlap exclusion rejects overlapping bands in the same period; grants (T-DB-03) incl. DELETE on `shp_shipment` only (**OP-11**) | Int |
| Events without personal data | T-EVT-01 (platform) | Unit |
| P3-09 parcel screens | **T-E2E-SHP-01** create parcel → estimate shown → declaration → publish → OPEN; `SERVICE_PAUSED` keeps the draft; "Send to myself" hides recipient fields | E2E |
| **P3 exit** (shipments half) | **T-E2E-SHP-03** on staging: a sender publishes a parcel and sees an estimate | E2E (staging) |

---

## 18. Open points (all accepted as recommended, 13 Dec 2026)

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | Schema §7.2 lists `shp_shipment` columns without NULL rules; a DRAFT is saved field by field (SHIP-001 autosave) | Accept: every input column NULL-able, with a CHECK that all are set once the status leaves DRAFT (§2.1). **Doc change:** schema §7.2 note |
| **OP-2** | SHIP-001 says weight "≤ the class limit", but no config key holds a weight per size class (`CFG-SIZE-DIMENSIONS` has only dimensions; `CFG-MODE-WEIGHT-CAP` is per trip) | Accept: extend `CFG-SIZE-DIMENSIONS` to `{ lengthMm, widthMm, heightMm, maxWeightG }` per class (TBD values). **Doc change:** PRD Appendix A `CFG-SIZE-DIMENSIONS`; contracts `config.ts` |
| **OP-3** | The DB CHECK caps declared value at 500000 paise even in DRAFT, while SHIP-002 AC 1 says the ₹5,001 failure happens "when publishing" | Accept: refuse above-cap values already at autosave with the same code `DECLARED_VALUE_ABOVE_CAP`, and re-check at publish against the current `CFG-DECLARED-VALUE-CAP` (which may be lowered). No doc change |
| **OP-4** | "Send to myself": schema has `recipient_is_sender` but no rule for the recipient name and phone; copying the sender's phone into shipments would duplicate personal data across modules | Accept: when `recipient_is_sender`, store no recipient name or phone (NULL) and resolve the sender's contact through access at use time (`getContactForNotification`, logged by access). **Doc change:** schema §7.2 note |
| **OP-5** | P3-06 / P3-11 / arch §7.3 put `DUES_BLOCKED` **before** the account checks, but the access route guard (access §11.3) refuses SUSPENDED users before any use case runs, so a suspended sender with dues would get `ACCOUNT_SUSPENDED` | Accept: `POST /shipments/{id}/publish` declares SUSPENDED as served at route level, and the use case applies dues → `requireActive` → KYC. **Doc change:** access spec §11.3 (add the route to the SUSPENDED list for this purpose) |
| **OP-6** | SHIP-002 asks for a typed name with the declaration but does not say it must equal the KYC legal name | Accept: no match required (stored as signed); length 2–80. Alternative: require `access.compareLegalName` MATCH (network spec OP-11). No doc change if accepted |
| **OP-7** | Statuses for codes named without one: `DECLARED_VALUE_ABOVE_CAP`, `DUES_BLOCKED`, `KYC_REQUIRED`, `CANCEL_NOT_ALLOWED`; new `QUOTE_UNAVAILABLE` | Accept: `DECLARED_VALUE_ABOVE_CAP` 400 (field path), `DUES_BLOCKED` 403, `KYC_REQUIRED` 403, `CANCEL_NOT_ALLOWED` 409, `QUOTE_UNAVAILABLE` 409. **Doc change:** architecture §9.1 |
| **OP-8** | No endpoint lists categories for the form and the declaration page (arch §9.5) | Accept: `GET /shipment-categories` (§9). **Doc change:** architecture §9.5, App Flow §2.5 |
| **OP-9** | `PRICE_TABLE`, `CFG-DISTANCE-BANDS`, `CFG-MIN-COMMISSION`, `CFG-MIN-TRAVELER-EARNING`, `CFG-SIZE-DIMENSIONS` are TBD; the P3 exit needs an estimate | Accept: product owner provides alpha values (marked alpha-draft) in `config.yaml` before the P3 exit demo; Stage P startup check still requires final values. **Doc change:** PRD Appendix A (alpha values noted) |
| **OP-10** | Bands and prices exist twice: as config keys (`CFG-DISTANCE-BANDS`, `PRICE_TABLE`, ADMIN-007 history) and as tables (`prc_distance_band`, `prc_price_table`, effective-dated); arch §8.4 names both; P3-02 "seeds" bands and a draft price table | Accept: config keys are the source; handler `shipments.sync-price-config` projects each change into the tables (new effective set, `config_version`); P3-02 seeds config values, the tables are filled by the handler. **Doc change:** architecture §8.4 one line; Plan P3-02 wording |
| **OP-11** | Schema §10 deletes never-published drafts after `CFG-DRAFT-RETENTION-DAYS` and on PD-42, but schema §12 grants DELETE on no non-kernel table, and Plan §5 lists no retention sweeper for drafts | Accept: DELETE on `shp_shipment` for `api_rw` and `worker_rw` (used only by §7); new sweeper `shipments.sweep-draft-retention` with its partial index. **Doc change:** schema §12 and §7.2 index; Plan §5 P3 jobs; platform spec §2.2 grant rule |
| **OP-12** | `prc_quote.config_version` is one column, but a quote depends on six config values; and `distance_source` for a pickup/delivery pair mixing sources is undefined | Accept: composite text `KEY@version;…` (§8.5); pair source = `CITY_PAIR_FALLBACK` if either stop has it, else the delivery stop's source. No doc change (detail) |
| **OP-13** | Schema §2 lists the sender as allowed to see recipient data, but does not say whether the sender's own reads are logged in `shp_sensitive_access` | Accept: not logged (own data, as access §7.4); system, comms, custody and staff decrypts are logged. No doc change |
| **OP-14** | Access spec §2.1 says `usr_saved_recipient` is "written by the shipments flow from P3", but App Flow §5.1 has no saved-recipient picker | Accept: not built in P3; added with a screen in a later phase (P9 polish). **Doc change:** access spec §2.1 note |
| **OP-15** | SHIP-001 delivery window has no minimum length or minimum lead before publish | Accept: only "end in the future" at publish (`PUBLISH_MIN_WINDOW` 0) for the pilot; revisit with matching data. No doc change |
| **OP-16** | P3 needs `money` (L2) for the dues stub, but the money module is built in P5 | Accept: create the `money` module skeleton with only the `MoneyDues` contract and a stub (§5.4) in P3-06. No doc change (Plan P3-06 already says "stub") |
| **OP-17** | Publishing a parcel between two cities without a `rte_city_pair_distance` row: no estimate and no `SWITCH-CITY-PAIR` scope | Accept: publish allowed (trips are priced by their own route distance); the estimate says `NO_CITY_PAIR`; the city-pair switch is ON by absence (platform rule). Seeds should cover every pilot pair. No doc change |
| **OP-18** | `shipments.shipment.published` payload is not defined in the arch catalogue | Accept §13 (ids and non-personal facts). **Doc change:** architecture §7.5 payload column |
| **OP-19** | App Flow "Delete draft" calls cancel, which keeps a CANCELLED row, while SHIP-001 talks of drafts being deleted only after retention | Accept: user delete = CANCELLED (kept, hidden from the default list); only never-published DRAFT rows are physically deleted (§7). No doc change |
| **OP-20** | Payment-method switches (`SWITCH-PAY-*`) are not checked at publish (arch §7.7 lists only NEW-BOOKINGS and CITY-PAIR), so a parcel can publish with a paused method | Accept as in arch §7.7: checked at matching/request (P4); the form greys paused methods. No doc change |

---

## 19. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 13 Dec 2026 | First draft for product-owner review, against PRD v2.8, Architecture v1.14, Schema v1.5, App Flow v1.6, Implementation Plan v1.6, platform specification v1.8, access specification v1.6 and network specification draft v0.1 |
| 1.0 | 13 Dec 2026 | **Approved** by the product owner (P3 spec gate). OP-1 … OP-20 accepted as recommended; no other change from 0.1 |
| 1.1 | 14 Dec 2026 | §2.5 aligned with accepted OP-10: P3-02 seeds the alpha values as config only; the price tables are filled by the P3-07 handler. Approved with the P3-02 pull request |
| 1.2 | 28 Dec 2026 | P3-07 details (no rule changed): §8.2 "as built" — price-row `config_version`, reconcile-to-stored-values handler, cross-key check, the first-deploy projection by migration; §8.3 `QUOTE_UNAVAILABLE` reasons, validation paths and `priceForMatch(legs[])`; §10, §15 new names. **APPROVED by the product owner with the P3-07 pull request** |
| **1.3** | 29 Dec 2026 | **APPROVED by the product owner with the P4-02 pull request** (marketplace specification OP-6, OP-10): §5.4 — `money` stub adds `cashThrottled(travelerIds)` (empty set until P5-07); §6.3 — read view `shp_v_open_shipment` over OPEN parcels for the traveler's open-parcel list. No other change |
| **1.4** | 29 Dec 2026 | **APPROVED by the product owner with the P4-03 pull request** (marketplace specification OP-6): §6.3 — `getFacts` adds `categoryName` and `description`, which the booking body shows (BOOK-002, marketplace specification §13.2). Never recipient data. No other change |
| **1.5** | 29 Dec 2026 | **APPROVED by the product owner with the P4-07 pull request** (marketplace specification OP-6, §12.2): §6.3 — read `shipments.listIdsBySender(senderId, statuses)` for the restriction cascade; `unpublish` takes the cascade trigger as cause (`UNPUBLISHED:<DUES|RELIABILITY|RISK|STAFF|SUSPENDED|KYC_REVERIFY>`) |
| **1.6** | 29 Dec 2026 | **APPROVED by the product owner with the P4-11 pull request** (marketplace specification OP-27): §9 — `POST /shipments/{id}/withdraw` and `/cancel` are served by marketplace with unchanged paths and bodies; shipments keeps `shipments.withdraw` / `cancel`; §6.1, §6.2 wording to match. No other change |

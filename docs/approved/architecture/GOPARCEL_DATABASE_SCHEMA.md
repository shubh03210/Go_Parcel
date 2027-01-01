# GoParcel — Database Schema and Data Design

| Item | Value |
|---|---|
| Document | GoParcel Database Schema (data organisation, authentication data flow, tables, columns, relationships) |
| Version | **1.22 — APPROVED** by the product owner with the P6-09a pull request (custody specification §13): §8.1 two `cur_handover_stage` indexes for the delivery monitor (migration `20270101180000_delivery_monitor_indexes`); v1.21 archived unchanged at `docs/archive/architecture/GOPARCEL_DATABASE_SCHEMA_v1.21.md`. v1.21 was approved by the product owner with the P6-04 pull request (custody specification §7.1): §8.2 `bkg_pending_report` partial UNIQUE `(booking_id, type) WHERE status = 'PENDING'` (v1.20 archived unchanged at `docs/archive/architecture/GOPARCEL_DATABASE_SCHEMA_v1.20.md`) |
| Date | 1 January 2027 |
| Product owner | Shubham |
| Builds on | `docs/approved/architecture/GOPARCEL_ARCHITECTURE.md` v1.2 (§6 modules, §7 state machines and locks, §8 domain design, §10 security, §11 data architecture) · `docs/approved/product/GOPARCEL_MASTER_PRD.md` v2.4 (§9 entities, PRIV-003 retention) · `docs/approved/technical-decisions/GOPARCEL_TECHNICAL_REQUIREMENTS.md` v1.1 |
| Database | Supabase Postgres 17 + PostGIS (verified 26 Nov 2026) |
| Status | Approved. In force from `docs/approved/architecture/` (see `docs/README.md`). |

## 0. Scope and precedence

This document fixes **how data is stored and organised**: every table, its columns and types, constraints, indexes, relationships, what is encrypted, how authentication data flows, and how data is retained and deleted.

- It adds detail to Architecture v1.2 and never changes it. If anything here disagrees with the architecture or the PRD, they win and this document is fixed.
- Per-module specifications (architecture §19) may add columns needed by a feature; they must update this document in the same change.
- **Refinements aligned in Architecture v1.2:** handover-code `attempts`, `locked_at` and `regenerated_count` on `cur_handover_stage`, with codes keyed by stage round, and the stage locked FOR UPDATE at rank 9 before its codes; `seat_reveal_at` per handover stage; the per-payout split and leg link on `pay_payout_item`; one open OTP challenge per `(phone_hmac, purpose)`. The architecture's §7.2, §7.6 and §11.6 now match this document.
- State names, error codes and config keys are those in the approved documents and `packages/contracts`.

---

## 1. How the data is organised

### 1.1 One database, one schema, prefixes per domain (PD-39, AD-17)

All application tables live in the Postgres schema **`app`**. pg-boss keeps its own schema **`pgboss`**. Supabase's own schemas (`auth`, `storage`, `realtime`, `vault`) are not used for application data (AD-06).

| Layer | Module | Domain → table prefix |
|---|---|---|
| L0 | platform kernel | `plt_` |
| L1 | access | Identity `idn_`, Users (profile) `usr_`, KYC `kyc_` |
| L2 | money | Payments `pay_`, Ledger `ldg_` |
| L3 | network | Routes `rte_`, Travelers `trv_` |
| L4 | shipments | Shipments `shp_`, Pricing `prc_` |
| L5 | custody | Courier `cur_` |
| L6 | marketplace | Booking `bkg_`, Matching `mtc_`, Users (reputation) `rep_` |
| L7 | trust | Disputes `dsp_`, Fraud `frd_` |
| L8 | backoffice | Operations `ops_`, Admin `adm_`, Privacy `prv_` |
| C | comms | Notifications `ntf_`, Tracking `trk_` |

A module reads and writes only its own tables; other modules use its contract or its published read views (`<prefix>_v_*`) (architecture §6.2).

### 1.2 Conventions used by every table

| Convention | Rule |
|---|---|
| Primary key | `id uuid` generated as **UUIDv7** by the application (time-ordered, index-friendly). Join tables use composite keys. |
| Standard columns ("**std**") | `id uuid PK`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL`, `version integer NOT NULL DEFAULT 0` (incremented by every conditional update, architecture §7.1) |
| Append-only tables ("**append**") | `id uuid PK`, `created_at timestamptz NOT NULL`; **no** `updated_at`/`version`; `UPDATE`/`DELETE` rejected by trigger and grants |
| Sweepable tables ("**sweep**") | The table has a partial index on its due-time column, filtered by the states that are swept (§1.3a Indexes). It has **no** lease columns: sweeper leases live in `plt_sweep_lease` (§8.6, architecture §7.6), so a sweeper never writes another module's table. |
| Status | `status text NOT NULL` with a `CHECK (status IN (…))` constraint (no Postgres enums — they are hard to migrate). Values are exactly the state names in architecture §7.1, or defined in this document. |
| Money | Integer **paise**: `integer` for single amounts, `bigint` for balances and sums; column names end in `_paise`. Never `numeric`/`float` for money. |
| Percentages | Basis points `integer` (15 % = 1500) in config snapshots |
| Time | `timestamptz` in UTC; displayed in IST. Dates without time (`date`) only for business days (payout run date, insurance expiry). |
| Distance / weight | Metres `integer` (`_m`), grams `integer` (`_g`), minutes `smallint` (`_minutes`) |
| Geography | `geography(Point, 4326)` with GiST index |
| Encrypted field | `<name>_enc bytea` — AES-256-GCM envelope ciphertext with key version header (architecture §10.2) |
| Lookup of an encrypted value | `<name>_hmac bytea` — HMAC-SHA256 blind index with a separate key; unique or indexed as needed |
| Masked display | `<name>_last4 text` / `<name>_masked text` — safe to show in admin and UI |
| Actors | `actor_type text` (`USER`, `STAFF`, `RECIPIENT`, `SYSTEM`, `PROVIDER`) + `actor_id uuid NULL` |
| Foreign keys | Allowed inside a module and from a higher module to a lower one; **never** from lower to higher (architecture §11.1). References that cannot have an FK are listed in §9.2 and checked nightly. |
| Deletes | No hard deletes of business records; personal data is **anonymised** (ciphertext nulled, blind indexes removed) per §10 |
| Names | `snake_case`, singular table names (`bkg_booking`), FK columns `<entity>_id` |

### 1.3 State history

Status changes of `adm_pending_approval`, `frd_risk_flag` and `prv_privacy_request` are recorded in `plt_audit_log` (they are staff or system commands), so they need no separate state-event table.

Every domain with a state machine has an append-only history table `<prefix>_state_event` (architecture §7.1), written in the same transaction as the transition:

| Column | Type | Notes |
|---|---|---|
| id, created_at | append | |
| aggregate_type | text | e.g. `booking`, `delivery`, `trip` |
| aggregate_id | uuid | |
| from_status | text NULL | NULL for creation |
| to_status | text | |
| cause | text | e.g. `cancel_reason`, exception cause, command name |
| actor_type, actor_id | text, uuid NULL | |
| request_id | text | Correlates with logs and Sentry |

Tables: `idn_state_event`, `kyc_state_event`, `pay_state_event`, `ldg_state_event` (contingent credits), `rte_state_event`, `trv_state_event` (vehicles), `shp_state_event`, `cur_state_event`, `bkg_state_event`, `dsp_state_event`, `ops_state_event` (support cases, review items).

`idn_restriction` rows (§5.1a) are their own history (opened and lifted columns; a row is never reopened). Each resulting change of `idn_user.status` (ACTIVE ↔ RESTRICTED) is still written to `idn_state_event`, with the restriction reason as `cause`.

### 1.3a Cross-cutting rules

| Rule | Specification |
|---|---|
| Phone blind index | **Every** `*phone_hmac` column (`idn_user`, `idn_staff_user`, `idn_otp_challenge`, `usr_saved_recipient`, `shp_shipment.recipient_phone_hmac`) uses **one shared phone blind-index key** over the E.164 number, so equality checks across tables work (FRAUD-001 "recipient number equals traveler number", recipient-is-sender). Other blind indexes (email, registration, document) each have their own key. |
| Attempt counters survive failed requests | Attempt and lock writes for `idn_otp_challenge`, `cur_recipient_otp` and `cur_handover_stage` are made **after** `ROLLBACK TO SAVEPOINT idem` (architecture §7.4), in the outer transaction that stores the 4xx response, so a wrong guess always counts even with a fresh idempotency key. |
| Lock order for the handover stage | `cur_handover_stage` FOR UPDATE at rank 9, before `cur_handover_code` (architecture §7.2). |
| Sweeper leases | Every sweeper claims due rows in `plt_sweep_lease` (§8.6), never by writing the owning table. It reads due ids through the owning module's read contract (`listDue…`), claims each id in its own short transaction with `INSERT INTO plt_sweep_lease (sweeper, entity_id, claimed_by, claimed_until) VALUES (…, :now + :lease) ON CONFLICT (sweeper, entity_id) DO UPDATE SET claimed_by = EXCLUDED.claimed_by, claimed_until = EXCLUDED.claimed_until WHERE plt_sweep_lease.claimed_until < :now RETURNING entity_id` (no row returned = claimed by another worker; `:now` is the injected clock, architecture §6.4 `clock`), and then changes the row only through the owning module's command, in the normal lock order (architecture §7.6). Each sweeper has its own lease rows, so sweepers on the same table never hide rows from each other. |
| Indexes | Every foreign-key column is indexed. Every sweeper has a partial index on its deadline column filtered by the states it sweeps (e.g. `cur_delivery(collection_deadline_at)`, `cur_handover_stage(seat_reveal_at) WHERE seat_revealed_at IS NULL`, `cur_delivery(expected_arrival_at) WHERE status='IN_TRANSIT' AND overdue_alerted_at IS NULL`, `shp_shipment(expires_at) WHERE status='OPEN'`, `cur_evidence(due_at) WHERE status='PENDING' AND flagged_at IS NULL` (each slot flagged once, custody OP-12), `cur_handover_stage(sync_due_at) WHERE verified_at IS NULL AND sync_alerted_at IS NULL` (each stage alerted once, v1.19), `dsp_dispute(sla_due_at)` and `ops_review_item(sla_due_at)` `WHERE sla_alerted_at IS NULL` (open states only), `status IN ('UNKNOWN','FAILED','SUBMITTED')` on `pay_refund` (money specification §2.1), `status='UNKNOWN'` on `pay_payout_leg`, `status IN ('UNKNOWN','FAILED')` on `pay_release_instruction`, and `pay_payment_attempt(status, created_at) WHERE status IN ('CREATED','PENDING')`). `ldg_posting(journal_entry_id)` is indexed for the balance trigger. |
| Idempotency actor id | `plt_idempotency_record.actor_id` is the user or staff id; for RECIPIENT it is the delivery id; for SYSTEM a fixed all-zero UUID. Never NULL. |
| Partitions | A worker job `platform.partitions` creates monthly partitions 12 months ahead for `plt_audit_log` and `trk_analytics_event`; each also has a DEFAULT partition that is alerted on if it ever receives rows. |
| Contingent funding after a failed payout leg | A DUES_FUNDED payable item funded by a **payout-leg netting allocation** (`ldg_dues_allocation.source_type = PAYOUT_LEG`) is created PENDING_WINDOW and becomes ELIGIBLE only when that leg is PAID or SETTLED_INTERNALLY. If the leg fails, E7 reverses that leg's E5 lines **and** the E15 lines it funded, marks the leg's dues allocations reversed (§6.2), VOIDs those DUES_FUNDED items (they can never be IN_PAYOUT yet) and returns each credit's `funded_amount_paise` and status to their state before that funding. The same holds for credits revived by **E27 in its netting form** (written-off dues netted in a payout run or by compensation netting): their DUES_FUNDED items are PENDING_WINDOW until the leg is PAID or SETTLED_INTERNALLY, and if the leg fails E7 also reverses those E27 lines, VOIDs the items and the credits lapse again (compensation netting: the items wait for the decision to be FINAL, and an appeal reversal reverses the E27 lines, VOIDs the items and the credits lapse again). A DUES_FUNDED item funded by **`COMPENSATION_NETTING`** is created PENDING_WINDOW and becomes ELIGIBLE when the compensation decision is final (`dsp_dispute.status = FINAL`); an appeal that reverses it VOIDs the item and unfunds the credit, as E7 does. "Contingent credits funded ≤ dues paid" therefore holds at all times. Funding from a LINK payment creates the item ELIGIBLE at once (architecture §8.5.4). **E23R / E25R while netting is open (architecture §8.5.4, AD-34):** the posting for a dues item is deferred while (a) it has an active `PAYOUT_LEG` allocation whose leg is not PAID, SETTLED_INTERNALLY or FAILED, (b) the funded share's payable item is IN_PAYOUT, or (c) it has an active `COMPENSATION_NETTING` allocation whose dispute is not FINAL. The traveler-fault finding is recorded at once and the dues item gets `reversal_decided_at`. The posting runs once none of these holds, re-checked on every leg result and compensation outcome; after a FAILED leg (E7) or an appeal reversal it is computed on the restored state, so nothing is reversed twice. |
| Reviving lapsed credits (E27) | A LAPSED contingent credit moves to PARTIALLY_FUNDED or FUNDED as later payments are allocated to its dues item; `lapsed_at` is kept for history. Written-off dues of either role are recovered by link payment or netting and posted as E27 (revived share s = 0 for written-off traveler dues), never through E14. |
| Recycled number given to a new person (PD-13) | When ops offers the new holder a fresh account, the old account's `phone_enc`/`phone_hmac` are nulled and `phone_released_at` set in the same transaction; the old account and its history stay (support access only), and the new account is created normally. |

---

## 2. Personal and sensitive data map

| Data | Where | Stored as | Who can see it |
|---|---|---|---|
| User phone number | `idn_user` | `phone_enc` + `phone_hmac` (login lookup) + `phone_last4` | Owner; staff masked, reveal with reason (audited) |
| Staff phone, TOTP secret | `idn_staff_user` | `phone_enc`/`phone_hmac`; `totp_secret_enc` | Nobody in plain text |
| OTP codes | `idn_otp_challenge`, `cur_recipient_otp` | `code_hmac` only | Nobody |
| Refresh tokens, recipient sessions | `idn_session`, `cur_recipient_session` | `*_hmac` only | Nobody |
| Legal name, date of birth | `kyc_record` | `legal_name_enc`, `dob_enc` | Owner; ops with reason |
| ID document number | `kyc_record` | `doc_last4` only (+ `dedup_key_hmac` where counsel allows). **Full Aadhaar number never stored.** | Ops (last 4) |
| PAN (only if TDS applies) | `kyc_record` | `pan_enc`, `pan_last4` | Finance with reason |
| Face reference | `kyc_face_reference` | Provider template ID, or encrypted image object | System only (re-match) |
| PNR, coach, seat | `rte_trip` | `pnr_enc`, `coach_enc`, `seat_enc` | PNR: ops only. Coach/seat: counterparty after reveal time |
| Vehicle registration, licence data | `trv_vehicle`, `trv_vehicle_document` | `*_enc` + `registration_hmac` | Owner; ops |
| Recipient name and phone | `shp_shipment` | `recipient_name_enc`, `recipient_phone_enc`, `recipient_phone_hmac` | Sender; system for messages; never to the Travel Partner |
| Saved recipients | `usr_saved_recipient` | `*_enc` | Owner |
| Email, emergency contact | `usr_profile` | `*_enc` | Owner; ops with reason |
| Bank / UPI details | `pay_beneficiary` | `details_enc` + `masked` | Owner (masked); finance with reason |
| Handover codes | `cur_handover_code` | `code_enc` (display) + `code_hmac` (verify) | The authorised viewer only, each display logged |
| Recipient link token | `cur_delivery` | `recipient_token_hash` (lookup) + `recipient_token_enc` (sending) | System only |
| Car meeting address | `bkg_address_meeting` | `address_enc` | The two parties after agreement |
| Evidence photos | Storage + `cur_evidence` | Private objects; metadata row | Parties per BR-15; staff with reason (`cur_evidence_access`) |
| Live location | — | **Never stored** (in-memory relay only, AD-30) | Counterparty during final approach |
| Provider webhook bodies | `pay_provider_event` | `payload_enc` | System; finance on reconciliation |
| Ticket OCR text | `rte_ticket_proof` | `ocr_result_enc` | Ops |
| Typed declaration name | `shp_declaration` | `typed_name_enc` | Ops with reason |
| Dispute descriptions, appeal and review notes, support messages, recipient reports, traveler exception reports | `dsp_dispute`, `dsp_appeal`, `bkg_cancellation_review`, `ops_support_message`, `cur_recipient_report` (v1.19), `cur_exception_report` (v1.20: the traveler's free-text description, custody specification OP-18) | `*_enc` | Parties and assigned staff |
| Incident details | `prv_incident` | `timeline_enc`, `affected_data_enc` | Senior admin |

Logs, analytics events, outbox payloads and audit `before`/`after` snapshots never contain these values in plain text (architecture §7.5, §10.3).

---

## 3. Authentication and session data flow

GoParcel runs its own authentication (AD-06); Supabase Auth is not used. Four kinds of principal exist:

| Principal | How they prove who they are | Tables |
|---|---|---|
| User (sender / Travel Partner) | Phone OTP (WhatsApp only, PD-59) → access JWT (memory) + rotating refresh token (cookie) | `idn_user`, `idn_otp_challenge`, `idn_session`, `usr_*` |
| Staff | Phone OTP + TOTP, admin host only | `idn_staff_user`, `idn_staff_role_grant`, `idn_otp_challenge`, `idn_session` |
| Recipient | Link token + OTP to the recipient phone on the shipment | `cur_delivery`, `cur_recipient_otp`, `cur_recipient_session` |
| Provider (webhooks) | Signature (+ IP allow-list) | `pay_provider_event`, `plt_outbox` |

### 3.1 User login (AUTH-001/002)

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API (access module)
  participant DB as Postgres
  participant M as Messaging (WhatsApp)
  B->>A: POST /auth/otp {phone}
  A->>A: normalise E.164; phone_hmac = HMAC(phone)
  A->>DB: rate-limit buckets (number, IP, device, prefix, global)
  A->>DB: supersede open challenge for phone_hmac; INSERT idn_otp_challenge(code_hmac, expires_at, purpose=LOGIN)
  A->>M: send code (after commit, via platform messaging)
  A-->>B: 200 same body for known/unknown numbers (constant time)
  B->>A: POST /auth/otp/verify {challengeId, code}
  A->>DB: UPDATE idn_otp_challenge SET consumed_at=now WHERE id=? AND consumed_at IS NULL AND attempts<max AND expires_at>now AND code_hmac=? RETURNING
  alt no row
    A->>DB: attempts+1 (lock at max)
    A-->>B: 401 OTP_INVALID / OTP_EXPIRED
  else consumed
    A->>DB: find idn_user by phone_hmac; create if absent (status ACTIVE, KYC NOT_STARTED, consent rows)
    A->>DB: inactive > 90 days? → recycled-number branch (§3.5)
    A->>DB: INSERT idn_session(family_id=new, refresh_token_hmac, expiries)
    A-->>B: access JWT (body) + Set-Cookie refresh (HttpOnly, Secure, SameSite=Strict, Path=/api/v1/auth/refresh)
  end
```

**Access token (JWT, EdDSA, about 10 minutes):** claims `sub` (user id), `sid` (session id), `typ` (`user` | `staff`), `roles` (staff only), `iat`, `exp`, header `kid`. It holds no personal data. Kept in memory in the browser, never in storage.

**Refresh token:** 256 random bits, sent only as the cookie; the database stores `refresh_token_hmac`.

### 3.2 Refresh, rotation and reuse detection (AUTH-003)

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant DB as Postgres
  B->>A: POST /auth/refresh (cookie)
  A->>DB: SELECT idn_session WHERE refresh_token_hmac = HMAC(cookie)
  alt session found, not revoked, not rotated, within idle and absolute expiry
    A->>DB: UPDATE old SET rotated_at=now WHERE id=? AND rotated_at IS NULL AND revoked_at IS NULL (0 rows = concurrent reuse → revoke family); INSERT new idn_session (same family_id, parent_session_id=old)
    A-->>B: new access JWT + new refresh cookie
  else token already rotated (reuse = theft signal)
    A->>DB: UPDATE idn_session SET revoked_at=now, revoke_reason='REUSE' WHERE family_id=?
    A->>DB: INSERT frd_risk_flag via event REFRESH_TOKEN_REUSE
    A-->>B: 401, cookie cleared
  else revoked or expired
    A-->>B: 401
  end
```

On every API call the guard checks the session row for `revoked_at` (≤ 30 s cache for users, no cache for staff). **Logout** revokes the current session; **log out of all devices**, suspension, phone change and recovery revoke every open session of the user.

### 3.3 Staff login (ADMIN-001, PD-02)

1. On `admin.<domain>` only: OTP to the staff phone (`idn_otp_challenge`, purpose `STAFF_LOGIN`, looked up through `idn_staff_user.phone_hmac`).
2. TOTP code verified against `totp_secret_enc` (decrypted in memory; ±1 step window; last used step stored in `totp_last_step` to block replay).
3. Session row with `subject_type = STAFF`; idle timeout `CFG-STAFF-SESSION-IDLE`; roles in the JWT come from active `idn_staff_role_grant` rows and are re-read on refresh.

### 3.4 Recipient access (PD-03, PD-12)

```mermaid
sequenceDiagram
  participant R as Recipient browser
  participant A as API (custody)
  participant DB as Postgres
  R->>A: GET /recipient/{token}
  A->>DB: SELECT cur_delivery WHERE recipient_token_hash = SHA-256(token)
  A-->>R: generic page if not found or recipient_link_expires_at has passed; else "verify with OTP"
  R->>A: POST /recipient/{token}/otp
  A->>DB: INSERT cur_recipient_otp(code_hmac) — sent to recipient_phone on the shipment
  R->>A: POST /recipient/{token}/otp {code}
  A->>DB: consume OTP (atomic); INSERT cur_recipient_session(session_hmac); validity follows cur_delivery.recipient_link_expires_at
  A-->>R: Set-Cookie recipient session (HttpOnly, Secure, SameSite=Strict, Path=/api/v1/recipient/{token})
```

### 3.5 Recovery, recycled numbers and sensitive changes (AUTH-004, PD-13, PD-42, PD-45, PD-56)

| Flow | Data written |
|---|---|
| Recycled number (inactive > `CFG-RECYCLED-NUMBER-DAYS`), KYC on file | Selfie re-match against `kyc_face_reference`; on success normal session; on failure no session; access emits `access.recovery.rematch_failed` and backoffice opens an `ops_support_case` (higher modules learn of lower ones only through events, architecture §6.3) |
| Recycled number, no KYC | `usr_profile` personal fields nulled, `usr_saved_recipient` rows deleted, never-published draft `shp_shipment` rows deleted (previously published drafts anonymised), then normal session |
| Phone change / recovery | New-number WhatsApp OTP (`purpose = RECOVERY` from the logged-out `/recover` flow, `PHONE_CHANGE` from logged-in settings) + selfie re-match → `idn_user.phone_enc/phone_hmac/phone_last4` replaced, `phone_changed_at` set, all sessions revoked; KYC stays VERIFIED (PD-45) |
| Payout-account change | WhatsApp OTP (`purpose = BENEFICIARY_CHANGE`) + selfie → new `pay_beneficiary`; `idn_user.beneficiary_changed_at` set **only when a verified account is replaced** (PD-56) |
| Deletion | OTP (`purpose = DELETION`) → `idn_user.status = PENDING_DELETION`, `deletion_requested_at`, `deletion_due_at`; anonymisation job after grace (§10). Sessions stay valid during the grace period, but the guard limits them to `/settings/privacy`, cancel deletion and log-out (architecture §8.1). Open `idn_restriction` rows are kept. |
| Cancel deletion | `DELETE /me/deletion`, only while PENDING_DELETION and before `deletion_due_at` (otherwise `DELETION_NOT_PENDING`) → `idn_user.status` = RESTRICTED if an `idn_restriction` row is open, else ACTIVE; `deletion_requested_at`, `deletion_due_at` nulled; `idn_state_event` row written |

---

## 4. Relationship overview

```mermaid
erDiagram
  IDN_USER ||--|| USR_PROFILE : has
  IDN_USER ||--o| KYC_RECORD : verifies
  IDN_USER ||--o{ IDN_SESSION : logs_in
  IDN_USER ||--o{ IDN_RESTRICTION : restricted_by
  IDN_USER ||--o| TRV_TRAVELER_PROFILE : may_be
  IDN_USER ||--o{ TRV_VEHICLE : owns
  IDN_USER ||--o{ RTE_TRIP : travels
  IDN_USER ||--o{ SHP_SHIPMENT : sends
  IDN_USER ||--o{ PAY_BENEFICIARY : is_paid_to
  RTE_CITY ||--o{ RTE_PLACE : contains
  RTE_TRIP ||--|{ RTE_TRIP_STOP : has
  RTE_PLACE ||--o{ RTE_TRIP_STOP : used_by
  RTE_TRIP ||--|{ RTE_TRIP_CAPACITY : offers
  RTE_TRIP ||--|| RTE_TRIP_WEIGHT : limits
  SHP_SHIPMENT ||--o{ PRC_QUOTE : priced_by
  SHP_SHIPMENT ||--o{ BKG_BOOKING : requested_as
  RTE_TRIP ||--o{ BKG_BOOKING : carries
  PRC_QUOTE ||--o| BKG_BOOKING : locks
  BKG_BOOKING ||--o| CUR_DELIVERY : creates
  CUR_DELIVERY ||--|{ CUR_HANDOVER_STAGE : has
  CUR_DELIVERY ||--o{ CUR_EVIDENCE : holds
  CUR_DELIVERY ||--o{ CUR_CUSTODY_EVENT : records
  BKG_BOOKING ||--o{ PAY_PAYMENT_ATTEMPT : paid_by
  BKG_BOOKING ||--o{ PAY_PAYABLE_ITEM : earns
  BKG_BOOKING ||--o{ DSP_DISPUTE : may_have
  IDN_USER ||--o{ LDG_ACCOUNT : owns_subledger
  LDG_JOURNAL_ENTRY ||--|{ LDG_POSTING : contains
  LDG_ACCOUNT ||--o{ LDG_POSTING : receives
```

Detailed diagrams per module are in §5–§8; the full reference list with FK / no-FK status is §9.

---

## 5. Module: access (L1) — identity, profile, KYC

### 5.1 `idn_user` (std) — the one account per person (D-01)

| Column | Type | Constraints / notes |
|---|---|---|
| phone_enc | bytea | NULL only after anonymisation or a recycled-number release (§1.3a) |
| phone_hmac | bytea | Login lookup. Partial UNIQUE where `status <> 'DELETED'` |
| phone_last4 | text | Masked display |
| status | text | CHECK `ACTIVE, RESTRICTED, SUSPENDED, PENDING_DELETION, DELETED` (separate from KYC status, BR-01). RESTRICTED exactly when the user has at least one open `idn_restriction` row (§5.1a) and is not SUSPENDED, PENDING_DELETION or DELETED |
| status_reason | text NULL | Reason category shown to the user; while RESTRICTED, the reason of the **oldest open** `idn_restriction` row |
| last_seen_at | timestamptz NULL | Updated at most daily (recycled-number rule) |
| phone_changed_at | timestamptz NULL | Payout cooling period |
| beneficiary_changed_at | timestamptz NULL | Set only when a verified payout account is replaced (PD-56) |
| deletion_requested_at, deletion_due_at | timestamptz NULL | AUTH-006 grace period |
| deleted_at | timestamptz NULL | Anonymisation done |
| phone_released_at | timestamptz NULL | Number released to a new holder (PD-13, §1.3a) |

### 5.1a `idn_restriction` (std) — why an account is restricted (architecture §8.1, PD-58)

| Column | Type | Notes |
|---|---|---|
| user_id | uuid | FK → `idn_user` |
| reason | text | CHECK `DUES, RELIABILITY, RISK, STAFF` |
| opened_at | timestamptz | |
| opened_by_actor_type | text | CHECK `SYSTEM, STAFF` |
| opened_by_actor_id | uuid NULL | Staff id when opened by staff |
| note | text NULL | Staff note (no personal data) |
| lifted_at | timestamptz NULL | NULL while open |
| lifted_by_actor_type | text NULL | `SYSTEM` or `STAFF` |
| lifted_by_actor_id | uuid NULL | |

Partial UNIQUE `(user_id, reason) WHERE lifted_at IS NULL` (one open row per reason). Written only by `access.restrict(userId, reason, actor)` and `access.liftRestriction(userId, reason, actor)`, in the same transaction as the matching `idn_user.status` change: opening a row moves an ACTIVE user to RESTRICTED and emits `access.user.restricted` (payload includes `reason`); lifting the last open row moves a RESTRICTED user to ACTIVE and emits `access.user.reinstated`. `DUES` rows are opened and lifted only by the system (`money.dues-policy`, PD-58); staff **lift restriction** ⚠ (O, SA) lifts `STAFF`, `RISK` or `RELIABILITY`; **reinstate suspended account** ✋ (SA) ends a suspension and lifts no row. Locked together with `idn_user` (architecture §7.2).

### 5.2 `usr_profile` (std) — 1 : 1 with `idn_user`

| Column | Type | Notes |
|---|---|---|
| user_id | uuid | PK, FK → `idn_user` |
| display_first_name | text NULL | 2–40 chars; replaced by KYC first name after KYC. NULL until the user completes the profile, and again after a PD-42 reset ("profile incomplete", App Flow §3.3; access specification OP-6) |
| last_name_initial | text NULL | From KYC legal name; shown as "Rahul S." |
| language | text | CHECK `en, hi` |
| email_enc, email_hmac | bytea NULL | Receipts only |
| email_verified_at | timestamptz NULL | |
| emergency_contact_name_enc, emergency_contact_phone_enc | bytea NULL | USER-001 |
| whatsapp_opt_in | boolean | USER-002 |
| whatsapp_opt_in_at, whatsapp_opt_in_version | timestamptz, text NULL | |
| marketing_opt_in | boolean | Default false |

### 5.2a `idn_sensitive_access` (append)

`user_id` FK, `kind` CHECK `CONTACT_DECRYPT, STAFF_REVEAL`, `field` (`phone`, `email`, `emergency_contact`, …), `viewer_actor_type`, `viewer_actor_id`, `purpose` (`notification:<id>` or a staff reason code). Every decryption for a notification and every staff reveal is logged (architecture §8.13, §10.2).

### 5.3 `usr_consent` (append)

| Column | Type | Notes |
|---|---|---|
| user_id | uuid | FK → `idn_user` |
| kind | text | CHECK `TERMS, PRIVACY, WHATSAPP, KYC_PURPOSE, MARKETING` |
| version | text | Text version accepted |
| accepted | boolean | false records a withdrawal |
| ip_hmac | bytea NULL | |

### 5.4 `usr_saved_recipient` (std)

`user_id` FK → `idn_user`; `name_enc`, `phone_enc`, `phone_hmac` (bytea); `last_used_at` timestamptz. Cleared by PD-42 and on deletion.

### 5.5 `idn_otp_challenge` (std)

| Column | Type | Notes |
|---|---|---|
| phone_hmac | bytea | Target number |
| purpose | text | CHECK `LOGIN, STAFF_LOGIN, RECOVERY, PHONE_CHANGE, BENEFICIARY_CHANGE, DELETION, CODE_REGEN` |
| channel | text | CHECK `WHATSAPP` (PD-59; the column stays so a channel can be added later) |
| code_hmac | bytea | HMAC-SHA256 with pepper |
| expires_at | timestamptz | `CFG-OTP-TTL` |
| attempts / max_attempts | smallint | `CFG-OTP-MAX-ATTEMPTS` |
| consumed_at, locked_at, superseded_at | timestamptz NULL | |
| delivery_failed_at | timestamptz NULL | WhatsApp refused the code or reported it failed (AUTH-001 AC 2: "the failure is recorded on the challenge"). Send and delivery times live in `plt_message_dispatch` (platform specification §14.4; access specification OP-5) |
| ip_hmac, device_hash | bytea NULL | Rate limiting and fraud rules |
| user_id | uuid NULL | FK → `idn_user`: the account the challenge authorises (RECOVERY, PHONE_CHANGE, BENEFICIARY_CHANGE, DELETION, CODE_REGEN); NULL for LOGIN |
| context_ref | text NULL | What it authorises, e.g. `delivery:<id>:<stage>` (CODE_REGEN), `beneficiary:<id>`, `new_phone_hmac:<hex>` (PHONE_CHANGE) |

Partial UNIQUE `(phone_hmac, purpose)` WHERE `consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL` (one active challenge).

### 5.6 `idn_session` (std)

| Column | Type | Notes |
|---|---|---|
| subject_type | text | CHECK `USER, STAFF` |
| user_id | uuid NULL | FK → `idn_user` |
| staff_user_id | uuid NULL | FK → `idn_staff_user`; CHECK exactly one of the two is set |
| family_id | uuid | Same for every rotation of one login |
| parent_session_id | uuid NULL | FK → `idn_session` ON DELETE SET NULL (previous rotation; survives the 90-day purge) |
| refresh_token_hmac | bytea | UNIQUE |
| idle_expires_at, absolute_expires_at | timestamptz | `CFG-SESSION-IDLE` / `CFG-SESSION-MAX` (staff: `CFG-STAFF-SESSION-IDLE`) |
| last_used_at, rotated_at, revoked_at | timestamptz NULL | |
| revoke_reason | text NULL | `LOGOUT, LOGOUT_ALL, REUSE, SUSPENDED, PHONE_CHANGE, RECOVERY, ADMIN` |
| device_label, user_agent_hash, ip_hmac | text / bytea NULL | |

Indexes: `(user_id) WHERE revoked_at IS NULL`, `(family_id)`.

### 5.7 `idn_staff_user` (std) and `idn_staff_role_grant` (std)

| Table | Columns |
|---|---|
| `idn_staff_user` | `name` text, `phone_enc`/`phone_hmac` (UNIQUE), `email_enc`, `totp_secret_enc` bytea, `totp_enrolled_at`, `totp_last_step` bigint, `status` CHECK `ACTIVE, DISABLED`, `last_login_at` |
| `idn_staff_role_grant` | `staff_user_id` FK, `role` CHECK `SUPPORT, OPS, FINANCE, SENIOR_ADMIN`, `granted_by` / `approved_by` (staff ids; both NULL only for the seeded first senior administrators, access specification OP-14), `approval_id` (→ `adm_pending_approval`, no FK: higher module), `granted_at`, `revoked_at`, `revoked_by`. Partial UNIQUE `(staff_user_id, role) WHERE revoked_at IS NULL`. |

### 5.8 `kyc_record` (std) — one per user

| Column | Type | Notes |
|---|---|---|
| user_id | uuid | UNIQUE, FK → `idn_user` |
| status | text | CHECK `NOT_STARTED, PENDING, IN_REVIEW, VERIFIED, REJECTED, REVERIFY_REQUIRED` |
| method | text NULL | `DIGILOCKER, OFFLINE_EKYC, DRIVING_LICENCE, VOTER_ID, PASSPORT` |
| legal_name_enc, dob_enc | bytea NULL | |
| doc_type, doc_last4 | text NULL | Never the full number |
| provider, provider_ref | text NULL | |
| face_score_bp | integer NULL | 0–10000 |
| dedup_key_hmac | bytea NULL | Partial UNIQUE where `status = 'VERIFIED'` (one verified identity per person) |
| pan_enc, pan_last4 | bytea / text NULL | Only when `CFG-TDS-ENABLED` (architecture §8.15) |
| retries_used | smallint | ≤ `CFG-KYC-MAX-RETRIES` |
| outcome_reason | text NULL | |
| decided_by_staff_id | uuid NULL | FK → `idn_staff_user` (manual review) |
| verified_at, reverify_requested_at | timestamptz NULL | |

### 5.9 KYC detail tables

| Table | Type | Columns |
|---|---|---|
| `kyc_attempt` | std | `kyc_record_id` FK, `purpose` CHECK `KYC, RECYCLED_REMATCH, RECOVERY_REMATCH, PHONE_CHANGE_REMATCH, BENEFICIARY_REMATCH`, `context_ref` NULL, `provider_session_ref`, `status` CHECK `STARTED, SUBMITTED, PASSED, INCONCLUSIVE, FAILED, ERROR`, `face_score_bp`, `failure_reason`, `completed_at` |
| `kyc_face_reference` | std | `kyc_record_id` FK UNIQUE, `kind` CHECK `PROVIDER_TEMPLATE, ENCRYPTED_IMAGE`, `provider_template_ref`, `image_object_key`, `retained_until` (counsel) |
| `kyc_dedup_signal` | append | `kyc_record_id` FK, `signal_type` CHECK `PROVIDER_TOKEN, DOC_HMAC, NAME_DOB_FACE`, `signal_hmac`, `matched_kyc_record_id` FK NULL |

```mermaid
erDiagram
  IDN_USER ||--|| USR_PROFILE : profile
  IDN_USER ||--o{ USR_CONSENT : consents
  IDN_USER ||--o{ USR_SAVED_RECIPIENT : saves
  IDN_USER ||--o{ IDN_SESSION : sessions
  IDN_USER ||--o{ IDN_RESTRICTION : restrictions
  IDN_STAFF_USER ||--o{ IDN_SESSION : sessions
  IDN_STAFF_USER ||--o{ IDN_STAFF_ROLE_GRANT : roles
  IDN_USER ||--o| KYC_RECORD : kyc
  KYC_RECORD ||--o{ KYC_ATTEMPT : attempts
  KYC_RECORD ||--o| KYC_FACE_REFERENCE : face
  KYC_RECORD ||--o{ KYC_DEDUP_SIGNAL : signals
```

---

## 6. Module: money (L2) — payments and ledger

### 6.1 Payments

| Table | Type | Columns (beyond std / append) | Key constraints |
|---|---|---|---|
| `pay_payment_attempt` | std, sweep | `booking_id` (no FK), `amount_paise`, `provider`, `provider_order_ref` (`order:<id>`), `provider_order_id`, `provider_payment_id`, `status` CHECK `CREATED, PENDING, SUCCEEDED, FAILED, EXPIRED`, `captured_at` (provider time), `expires_at`, `failure_code` | UNIQUE `provider_order_ref`; partial UNIQUE `(booking_id) WHERE status IN ('CREATED','PENDING')` (the order is created after the row commits; money specification OP-5 a) |
| `pay_provider_event` | append | `provider`, `event_id`, `event_type`, `payload_enc`, `refs` text[] (the GoParcel references the event names, no personal data; money specification OP-5 b), `signature_valid` boolean, `processed_at` | UNIQUE `(provider, event_id)`. Append-only with one exception (v1.13, P5-03): `processed_at` may be set once, from NULL, with every other column unchanged (trigger function `pay_provider_event_guard`; `worker_rw` holds UPDATE on that column only), so `money.apply-provider-event` can mark the event handled |
| `pay_refund` | std, sweep | `payment_attempt_id` FK NULL, `dues_payment_link_id` FK NULL (CHECK one set), `booking_id` (no FK), `kind` CHECK `AUTOMATIC, CANCELLATION, OUTCOME, MANUAL, DUES_OVERPAYMENT, FEE_REVERSAL`, `amount_paise`, `reason`, `ref` (`refund:<id>:<n>`), `attempt_no`, `status` CHECK `REQUESTED, SUBMITTED, SUCCEEDED, FAILED, UNKNOWN`, `submitted_at`, `provider_refund_id`, `failure_reason`, `requested_by_actor_*`, `approval_id`, `payer_person_id` FK → `idn_user` NULL (who the money goes back to; v1.15) | UNIQUE `ref`; partial UNIQUE `(payment_attempt_id) WHERE kind = 'AUTOMATIC'` |
| `pay_beneficiary` | std | `person_id` FK → `idn_user`, `kind` CHECK `UPI, BANK`, `details_enc` (NULL only after account-deletion anonymisation, §10; v1.17), `masked`, `name_at_bank_enc`, `name_match_bp`, `provider_ref`, `payee_ref` (linked-account id where the vendor needs one), `status` CHECK `PENDING, VERIFIED, FAILED, REPLACED`, `verified_at`, `replaced_at` | Partial UNIQUE `(person_id) WHERE status = 'VERIFIED'` |
| `pay_cash_confirmation` | std | `delivery_id` (no FK), `stage` CHECK `PICKUP, DELIVERY`, `amount_paise`, `confirmed_by_user_id` FK, `disputed_at` | UNIQUE `(delivery_id, stage)` |
| `pay_dues_payment_link` | std | `person_id` FK, `amount_paise`, `ref` (`link:<id>`), `provider_link_id`, `provider_payment_id` (needed to refund on the link payment, M8/E23R), `status` CHECK `OPEN, PAID, EXPIRED, CANCELLED`, `expires_at`, `paid_amount_paise`, `paid_at`, `checkout_url` text NULL (non-personal; re-shows an open link, money specification OP-5 c) | Partial UNIQUE `(person_id) WHERE status = 'OPEN'` |
| `pay_payable_item` | std | `person_id` FK, `person_role` CHECK `TRAVELER, SENDER`, `source` CHECK `EARNING, COMP_SHARE, DUES_FUNDED, SENDER_COMPENSATION, CASH_REFUND, FEE_REVERSAL`, `funding` CHECK `ESCROW, MERCHANT`, `booking_id` (no FK), `amount_paise`, `eligible_at`, `status` CHECK `PENDING_WINDOW, ON_HOLD, ELIGIBLE, IN_PAYOUT, PAID, VOID`, `contingent_credit_id` FK → `ldg_contingent_credit` NULL (set for DUES_FUNDED items; lets E23R find and VOID an unpaid funded share and E27 track revivals), `journal_entry_id` FK | Index `(person_id, status)`. Items with no waiting window (E12 share, E15 funded by a LINK payment, sender amounts under architecture §8.8) are created ELIGIBLE; a DUES_FUNDED item funded by payout-leg netting (E15, or E27 in its netting form) is created PENDING_WINDOW until that leg is PAID or SETTLED_INTERNALLY, and one funded by `COMPENSATION_NETTING` is PENDING_WINDOW until `dsp_dispute.status = FINAL` (§1.3a). **E23R** (and E25R) is deferred while any of conditions (a)–(c) of §1.3a holds (an active `PAYOUT_LEG` allocation whose leg is not yet final, an IN_PAYOUT funded share, or an active `COMPENSATION_NETTING` allocation whose dispute is not FINAL); the finding sets `ldg_dues_item.reversal_decided_at` at once; it is re-checked on every leg result and compensation outcome, and after a FAILED leg (E7) or an appeal reversal it is computed on the restored state (§1.3a). When none holds, E23R VOIDs the funded share's item if it is PENDING_WINDOW, ON_HOLD or ELIGIBLE (leg FAILED → the item is back to ELIGIBLE first), or, if the share was paid out (leg PAID or SETTLED_INTERNALLY), posts it as traveler dues (`ldg_dues_item.source = PAID_SHARE_RECOVERY`). Nothing is posted while a condition holds (architecture §8.5.4, AD-34) |
| `pay_hold` | std | `type` CHECK `DISPUTE, RISK, RECONCILIATION, MANUAL, EARLY_DELIVERY`, `target_type` CHECK `BOOKING, PERSON, PAYABLE_ITEM`, `target_id` (no FK), `reason`, `placed_by_actor_*`, `released_at`, `released_by_actor_*`, `source_ref` text NULL (the owner's reference, e.g. `recon:<itemId>`, `dispute:<id>`; money specification OP-5 d) | Index `(target_type, target_id) WHERE released_at IS NULL`; partial UNIQUE `(type, target_type, target_id, source_ref) WHERE released_at IS NULL AND source_ref IS NOT NULL` (idempotent holds) |
| `pay_payout` | std | `person_id` FK, `run_date` date, `gross_paise`, `dues_netted_paise`, `withheld_paise`, `net_paise` (all bigint), `status` CHECK `OPEN, COMPLETED, PARTIALLY_FAILED` | UNIQUE `(person_id, run_date)` |
| `pay_payout_leg` | std, sweep | `payout_id` FK, `funding` CHECK `ESCROW, MERCHANT`, `amount_paise`, `ref` (`payout:<id>:<funding>`), `status` CHECK `PLANNED, SUBMITTED, PAID, FAILED, UNKNOWN, SETTLED_INTERNALLY`, `failure_class` CHECK `BENEFICIARY, FUNDING, PROVIDER` NULL, `provider_ref`, `submitted_at`, `resolved_at` | UNIQUE `ref`; UNIQUE `(payout_id, funding)` |
| `pay_payout_item` | composite | `payout_leg_id` FK, `payable_item_id` FK, `active` boolean (false once the leg FAILED), `netted_dues_paise`, `withheld_paise`, `net_paise` (this payout's split for the item; a re-payout after a failed leg writes a new row, so past statements never change) | PK `(payout_leg_id, payable_item_id)`; partial UNIQUE `(payable_item_id) WHERE active` (one non-failed payout per item) |
| `pay_release_instruction` | std, sweep | `ref` (`release:<bookingId>:<kind>` / `release:<payoutId>:DEDUCTIONS`), `kind` CHECK `PLATFORM_SHARE, RETAINED, DEDUCTIONS`, `booking_id` NULL, `payout_id` FK NULL, `amount_paise`, `attempt_no`, `status` CHECK `PLANNED, SUBMITTED, DONE, FAILED, UNKNOWN`, `submitted_at`, `provider_ref`, `resolved_at` | UNIQUE `ref` (`…:<attempt_no>` on retry after a confirmed FAILED). Retry: `FAILED → SUBMITTED` as a new attempt (`attempt_no` + 1, new ref) up to `CFG-REFUND-RETRIES`; after that the row stays FAILED (terminal) and goes to finance as a `RETRIES_EXHAUSTED` reconciliation item. Partial UNIQUE `(booking_id, kind) WHERE kind IN ('PLATFORM_SHARE','RETAINED')` (the `ref` changes on retry; money specification OP-5 e). Due index `status IN ('UNKNOWN','FAILED')` (§1.3a). `payout_id` gets its FK in P8-01 |
| `pay_reconciliation_item` | std | `run_date`, `type` CHECK `ORPHAN_CAPTURE, MISSING_AT_PROVIDER, AMOUNT_MISMATCH, SETTLEMENT_PENDING, FEE_VARIANCE, STATUS_MISMATCH, ESCROW_RESIDUAL, RETRIES_EXHAUSTED` (money specification OP-6), `provider_ref`, `expected_paise`, `actual_paise`, `booking_id` NULL, `target_type` CHECK `PAYMENT_ATTEMPT, REFUND, RELEASE_INSTRUCTION, DUES_PAYMENT_LINK` NULL and `target_id` NULL (no FK; both or neither; money specification OP-5 f), `status` CHECK `OPEN, RESOLVED`, `resolution`, `resolved_by`, `resolved_at` | Index `(status, run_date)`; partial UNIQUE `(type, provider_ref) WHERE status = 'OPEN'` (a re-run updates the open item) |
| `pay_provider_call` | append | `kind` CHECK `ORDER, REFUND, TRANSFER, PAYOUT, PAYMENT_LINK, LINK_CANCEL, VALIDATE, REGISTER_PAYEE`, `target_type`, `target_id`, `ref` (the GoParcel reference sent), `attempt_no`, `outcome` CHECK `OK, FAILED, TIMEOUT, NOT_FOUND`, `provider_ref`, `http_status`, `duration_ms` | One row per provider call, so every reference ever used (e.g. `refund:<id>:<n>`) is kept even when the parent row's current `ref` changes; feeds UNKNOWN resolution and reconciliation |
| `pay_person_fy_gross` | — | `person_id` FK, `fy` text (`2026-27`), `gross_paise` bigint, `updated_at` | PK `(person_id, fy)`. v1.20 (custody specification OP-6): `gross_paise` adds the traveler's earning E per earning event (CA to confirm before Stage P); `fy` from the server verification time in IST (`2026-27` = 1 Apr 2026–31 Mar 2027); upserted at lock rank 17.5 (architecture §7.2, §8.15) |

### 6.2 Ledger (architecture §8.5)

| Table | Type | Columns | Key constraints |
|---|---|---|---|
| `ldg_account` | std | `code` (chart name, e.g. `traveler_dues_receivable`), `type` CHECK `ASSET, LIABILITY, REVENUE, EXPENSE, CONTRA_EXPENSE, EQUITY`, `party_id` FK → `idn_user` NULL (per-person sub-ledger), `booking_id` NULL (per-booking sub-ledger, no FK) | UNIQUE `(code, party_id, booking_id)` NULLS NOT DISTINCT |
| `ldg_journal_entry` | append | `rule` CHECK `E1, E2, E3, E4, E4f, E5, E6, E6d, E7, E8, E9, E10, E11, E12, E13, E14, E15, E17, E20, E21, E22, E23, E23R, E24, E25, E25R, E26, E27, E28, E29` (architecture §8.5.4; there is no E16, E18 or E19), `cause_type`, `cause_id`, `actor_type`, `actor_id`, `provider_ref`, `reverses_entry_id` FK NULL (self; set on every compensating journal), `occurred_at` | Deferred constraint trigger: Σ postings = 0. **Reversal journals:** E7, E23R and E25R keep their own codes; any other compensating journal (an upheld cash dispute, an appeal reversal) uses the **rule code of the entry it reverses** and sets `reverses_entry_id`, so the CHECK list needs no reversal code. Partial UNIQUE `(provider_ref) WHERE rule = 'E4f' AND reverses_entry_id IS NULL`: reconciliation posts E4f once per settlement fee row, `provider_ref` = the provider's row id (money specification §13.3; migration `20261231150000_reconciliation`) |
| `ldg_posting` | append | `journal_entry_id` FK, `account_id` FK, `amount_paise` bigint (signed: debit +, credit −) | Index `(account_id)` |
| `ldg_party_balance` | — | `account_id` PK FK, `balance_paise` bigint, `version`, `updated_at` | Rows exist **only for sub-ledger accounts** (per party or per booking); updated in the posting transaction and proved nightly against Σ postings. Global accounts (revenue, GST, TDS, fees, merchant balance, bank, clearing, suspense, refunds in transit) have **no** balance row — their balance is Σ postings, so ordinary transactions never queue on one hot row. |
| `ldg_dues_item` | std | `person_id` FK, `role` CHECK `SENDER, TRAVELER`, `source` CHECK `CASH_COMMISSION, CANCELLATION_FEE, MISSED_HANDOVER_FEE, COD_OUTBOUND, RETURN_LEG, COMPENSATION_RECOVERY, CASH_PRICE_BACK, PAID_SHARE_RECOVERY, OTHER`, `booking_id` (no FK), `amount_paise`, `paid_amount_paise`, `reversed_amount_paise` (unpaid part cancelled by a reversal: E23R, E25R, upheld cash dispute, appeal), `reversed_at`, `reversal_journal_entry_id` FK NULL, `reversal_decided_at` timestamptz NULL (set when a reversal is decided but its E23R/E25R posting waits for a payout leg or a compensation decision to become FINAL, conditions (a)–(c) of §1.3a, AD-34; cleared when the posting runs), `written_off_at`, `journal_entry_id` FK | CHECK `paid_amount_paise >= 0 AND reversed_amount_paise >= 0 AND paid_amount_paise + reversed_amount_paise <= amount_paise`. **Outstanding = amount − paid − reversed.** Index `(person_id, created_at) WHERE paid_amount_paise + reversed_amount_paise < amount_paise` (oldest-first allocation, dues age, `ldg_v_party_dues`); items with `reversal_decided_at` set are excluded from allocation, netting, dues age, `DUES_BLOCKED` and the PD-58 total, like fully reversed items; fully reversed items are never allocated, netted, aged or shown. Partial UNIQUE `(booking_id) WHERE source = 'COD_OUTBOUND'`: the E25 outbound posting (idempotency key `e25:outbound:<bookingId>`, shared by the COD-refusal posting and the return or ABANDONED decision with sender or recipient fault) is made at most once per booking. Partial UNIQUE `(booking_id) WHERE source = 'CASH_COMMISSION'` (index `ldg_dues_item_cash_commission_booking_key`; v1.20, custody specification OP-31): one E8 / E9 dues item per booking, as `COD_OUTBOUND`. Every posting that changes a person's outstanding dues (new item, allocation, reversal, E7 restore) emits `money.dues.changed` (architecture §8.6) |
| `ldg_dues_allocation` | std | `dues_item_id` FK, `source_type` CHECK `LINK, PAYOUT_LEG, COMPENSATION_NETTING`, `source_id` (link, payout leg or decision id; no FK across sources), `amount_paise`, `journal_entry_id` FK, `reversed_at`, `reversal_journal_entry_id` FK NULL | One row per payment applied to a dues item, oldest item first (allocation rule, architecture §8.5.4). `ldg_dues_item.paid_amount_paise` = Σ allocations WHERE `reversed_at IS NULL` (an undo marks the original row reversed; no negative or self-referencing rows). Gives E23R its `A_link` / `A_net` split, lets E7 restore exactly the dues netted by a failed leg, and lets E27 revive credits oldest first. **A write-off is not an allocation:** it is marked only by `ldg_dues_item.written_off_at`, so `paid_amount_paise` counts real payments, written-off sender dues keep blocking the sender until paid (architecture §8.6), and a later payment is allocated normally and revives the lapsed credits (E27). |
| `ldg_contingent_credit` | std | `traveler_id` FK, `dues_item_id` FK, `booking_id` (no FK), `amount_paise`, `funded_amount_paise`, `status` CHECK `OPEN, PARTIALLY_FUNDED, FUNDED, LAPSED`, `lapsed_at`, `reversed_at` (its unfunded part cancelled with the linked dues item; excluded from funding and revival) | CHECK `funded_amount_paise BETWEEN 0 AND amount_paise` |

**Sub-ledger rules (architecture §8.5.3).**
- Per-booking sub-ledger accounts: `customer_funds_held`, `provider_escrow`. Per-party sub-ledger accounts: `traveler_earnings_pending`, `traveler_earnings_contingent`, `traveler_earnings_payable`, `sender_payable`, `traveler_dues_receivable`, `sender_dues_receivable`. All others are global (`party_id` and `booking_id` NULL).
- A journal that touches a per-booking account writes **one posting per booking**. An ESCROW payout leg covering several bookings therefore posts E6 as one posting per payable item against each booking's `provider_escrow`, so every booking's escrow sub-ledger can be proved to reach zero (architecture §8.5.5).
- The single exception: provider money not yet matched to a booking (E24, and E4f fees the provider takes from held funds without a booking reference) posts to the **global** `provider_escrow` row (`booking_id` NULL), which reconciliation clears.

```mermaid
erDiagram
  IDN_USER ||--o{ PAY_BENEFICIARY : paid_to
  IDN_USER ||--o{ PAY_PAYABLE_ITEM : owed
  PAY_PAYOUT ||--|{ PAY_PAYOUT_LEG : legs
  PAY_PAYOUT_LEG ||--o{ PAY_PAYOUT_ITEM : includes
  PAY_PAYABLE_ITEM ||--o{ PAY_PAYOUT_ITEM : paid_in
  PAY_PAYMENT_ATTEMPT ||--o{ PAY_REFUND : refunded_by
  PAY_DUES_PAYMENT_LINK ||--o{ PAY_REFUND : overpayment
  LDG_JOURNAL_ENTRY ||--|{ LDG_POSTING : postings
  LDG_ACCOUNT ||--o{ LDG_POSTING : account
  LDG_ACCOUNT ||--o| LDG_PARTY_BALANCE : balance
  LDG_DUES_ITEM ||--o{ LDG_CONTINGENT_CREDIT : funds
  LDG_DUES_ITEM ||--o{ LDG_DUES_ALLOCATION : paid_by
```

---

## 7. Modules: network (L3) and shipments (L4)

### 7.1 Network — places, trips, Travel Partners

| Table | Type | Columns | Key constraints |
|---|---|---|---|
| `rte_city` | std | `name`, `name_hi`, `state`, `centroid` geography, `is_pilot` boolean, `active` | UNIQUE `(name, state)` |
| `rte_place` | std | `city_id` FK, `type` CHECK `STATION, BUS_STAND, MEETING_POINT`, `name`, `name_hi`, `code` NULL (station code), `location` geography, `address` NULL (meeting points), `is_public` boolean, `active` | Partial UNIQUE `(type, code) WHERE code IS NOT NULL`; GiST `(location)`; index `(city_id, type)` |
| `rte_city_pair_distance` | std | `city_a_id` FK, `city_b_id` FK, `distance_m`, `updated_by` | UNIQUE `(city_a_id, city_b_id)`; CHECK `city_a_id < city_b_id` (one row per unordered pair, both directions). Its `id` is the **city-pair id** used as `plt_switch.scope_id` for `SWITCH-CITY-PAIR` (pauses both directions) |
| `rte_segment_distance` | — | `from_place_id` FK, `to_place_id` FK, `mode` CHECK `TRAIN, BUS, CAR`, `distance_m`, `source` CHECK `SCHEDULE, ROUTING, OPS_OVERRIDE`, `fetched_at`, `override_reason` | PK `(from_place_id, to_place_id, mode)` |
| `rte_trip` | std, sweep | `traveler_id` FK → `idn_user`, `mode` CHECK `TRAIN, BUS, CAR`, `status` CHECK `DRAFT, PENDING_VERIFICATION, PUBLISHED, WITHDRAWN, IN_PROGRESS, COMPLETED, CANCELLED, EXPIRED`, `train_number` NULL, `travel_date` date, `vehicle_id` FK NULL, `coach_enc`, `seat_enc`, `seat_position_enc` (GEN coach), `pnr_enc`, `cash_enabled` boolean, `first_departure_at`, `last_arrival_at` (scheduled), `distance_review` boolean, `published_at`, `withdrawn_at`, `cancelled_at`, `cancel_reason` CHECK `PLANS_CHANGED, TRAVEL_CANCELLED_BY_OPERATOR, PERSONAL_EMERGENCY, OTHER` (set exactly when `cancelled_at` is; network spec OP-7), `cancel_note` text NULL (1–200 characters, only with a `cancel_reason`; v1.7, network spec §4.6) | Exclusion constraint (`btree_gist`): `(traveler_id WITH =, tstzrange(first_departure_at, last_arrival_at) WITH &&) WHERE status IN ('PENDING_VERIFICATION','PUBLISHED','WITHDRAWN','IN_PROGRESS')`; partial index `(first_departure_at) WHERE status IN ('PUBLISHED','WITHDRAWN')`; partial index `(last_arrival_at) WHERE mode = 'TRAIN' AND status IN ('PUBLISHED','WITHDRAWN','IN_PROGRESS')` for `network.train-status` (network spec OP-19); partial index `(last_arrival_at) WHERE status = 'IN_PROGRESS'` for the completion sweep `trips.listDueComplete` (v1.11, marketplace spec OP-7). `travel_date`, `first_departure_at` and `last_arrival_at` are NULL only in DRAFT, or in a DRAFT that was cancelled (CHECK; network spec OP-5) |
| `rte_trip_stop` | std | `trip_id` FK, `seq` smallint, `place_id` FK → `rte_place`, `sched_arrival`, `sched_departure`, `est_arrival`, `est_departure`, `halt_minutes`, `cum_distance_m`, `distance_source` CHECK `SCHEDULE, ROUTING, CITY_PAIR_FALLBACK` | UNIQUE `(trip_id, seq)`; index `(place_id, sched_departure)` |
| `rte_trip_capacity` | — | `trip_id` FK, `size_class` CHECK `S, M, L`, `slots_total`, `slots_used`, `version` | PK `(trip_id, size_class)`; CHECK `slots_used BETWEEN 0 AND slots_total` |
| `rte_trip_weight` | — | `trip_id` PK FK, `weight_cap_g`, `weight_used_g`, `version` | CHECK `weight_used_g BETWEEN 0 AND weight_cap_g` |
| `rte_ticket_proof` | std | `trip_id` FK, `object_key`, `sha256`, `ocr_status` CHECK `NOT_STARTED, DONE, FAILED, UNAVAILABLE` (network spec OP-15), `ocr_result_enc`, `verification_status` CHECK `PENDING, VERIFIED, REJECTED, NEEDS_REUPLOAD`, `reviewed_by_staff_id` FK NULL, `reviewed_at`, `reject_reason` | Index `(verification_status)` |
| `rte_sensitive_access` | append | `trip_id` FK, `kind` CHECK `SEAT_REVEAL, PNR_VIEW`, `viewer_actor_type`, `viewer_actor_id`, `booking_id` NULL, `purpose` | `getSeatForCounterparty` and PNR views are logged (architecture §8.9) |
| `rte_trip_delay` | append | `trip_id` FK, `from_seq`, `delay_minutes` (1–1440), `reason` CHECK `OUTSIDE_CONTROL, OWN`, `source` CHECK `TRAVELER, RUNNING_STATUS`, `actor_type`, `actor_id` | One row per reported delay with its reason (TRIP-005; BOOK-006 reads the latest through a network contract); running-status rows are SYSTEM and `OUTSIDE_CONTROL` (network spec OP-6) |
| `trv_traveler_profile` | std | `user_id` PK FK → `idn_user`, `cash_opt_in` boolean, `cash_opt_in_at`, `rules_accepted_at` | Locked FOR UPDATE in accept (serialises a Travel Partner's accepts) |
| `trv_vehicle` | std | `owner_id` FK → `idn_user`, `registration_enc`, `registration_hmac`, `make_model`, `colour`, `status` CHECK `PENDING, VERIFIED, REJECTED, EXPIRED`, `verified_at` | UNIQUE `registration_hmac` |
| `trv_vehicle_document` | std | `vehicle_id` FK, `kind` CHECK `DRIVING_LICENCE, REGISTRATION, INSURANCE`, `object_key`, `number_enc`, `name_on_doc_enc`, `expires_on` date, `status` CHECK `UPLOADING, PENDING, VERIFIED, REJECTED` (network spec OP-14), `reviewed_by_staff_id`, `reviewed_at` | Index `(vehicle_id, kind)` |

### 7.2 Shipments and pricing

| Table | Type | Columns | Key constraints |
|---|---|---|---|
| `shp_category` | std | `code`, `name`, `name_hi`, `prohibited` boolean, `active` | UNIQUE `code` |
| `shp_shipment` | std, sweep | `sender_id` FK → `idn_user`, `status` CHECK `DRAFT, OPEN, LOCKED, IN_DELIVERY, CLOSED, EXPIRED, CANCELLED`, `origin_city_id` FK, `destination_city_id` FK (CHECK different), `size_class`, `weight_g`, `category_id` FK, `description` text (5–200), `declared_value_paise`, `fragile`, `window_start`, `window_end`, `recipient_name_enc`, `recipient_phone_enc`, `recipient_phone_hmac`, `recipient_is_sender` boolean, `recipient_consent` boolean, `payment_method` CHECK `ONLINE, CASH_PICKUP, COD`, `published_at`, `expires_at`, `cancelled_at` | CHECK `declared_value_paise BETWEEN 100 AND 500000`; index `(origin_city_id, destination_city_id) WHERE status = 'OPEN'`; index `(sender_id, status)`; partial index `(updated_at) WHERE status = 'DRAFT' AND published_at IS NULL` for the draft-retention sweeper (shipments spec OP-11). Input columns are NULL-able so a DRAFT saves field by field; a CHECK requires them all (and `recipient_consent`) once the status is neither DRAFT nor CANCELLED (shipments spec OP-1). With `recipient_is_sender` no recipient name or phone is stored (shipments spec OP-4); otherwise both are required in OPEN, LOCKED and IN_DELIVERY (CLOSED and EXPIRED parcels may be anonymised, §10) |
| `shp_sensitive_access` | append | `shipment_id` FK, `kind` CHECK `RECIPIENT_CONTACT_DECRYPT, STAFF_REVEAL`, `field` (`recipient_phone`, `recipient_name`), `viewer_actor_type`, `viewer_actor_id`, `purpose` (`notification:<id>` or staff reason) | Every decryption of recipient data (architecture §8.13) |
| `shp_declaration` | append | `shipment_id` FK, `text_version`, `typed_name_enc`, `ip_hmac`, `signed_at` | One per publish |
| `prc_distance_band` | std | `code`, `min_m`, `max_m`, `effective_from`, `effective_to` | No overlaps per effective period (exclusion) |
| `prc_price_table` | std | `size_class`, `band_id` FK, `price_paise`, `effective_from`, `effective_to`, `config_version` | UNIQUE `(size_class, band_id, effective_from)` |
| `prc_quote` | append | `shipment_id` FK, `trip_id` FK → `rte_trip`, `pickup_stop_id` / `delivery_stop_id` FK → `rte_trip_stop`, `distance_m`, `distance_source`, `band_code`, `price_paise`, `commission_paise`, `gst_paise`, `earning_paise`, `payment_method`, `config_version`, `valid_until` | CHECK `price_paise = commission_paise + gst_paise + earning_paise` |

```mermaid
erDiagram
  RTE_CITY ||--o{ RTE_PLACE : has
  RTE_TRIP ||--|{ RTE_TRIP_STOP : stops
  RTE_PLACE ||--o{ RTE_TRIP_STOP : at
  RTE_TRIP ||--|{ RTE_TRIP_CAPACITY : slots
  RTE_TRIP ||--|| RTE_TRIP_WEIGHT : weight
  RTE_TRIP ||--o{ RTE_TICKET_PROOF : tickets
  RTE_TRIP ||--o{ RTE_TRIP_DELAY : delays
  TRV_VEHICLE ||--o{ RTE_TRIP : used_for
  TRV_VEHICLE ||--|{ TRV_VEHICLE_DOCUMENT : documents
  RTE_CITY ||--o{ SHP_SHIPMENT : origin_destination
  SHP_CATEGORY ||--o{ SHP_SHIPMENT : category
  SHP_SHIPMENT ||--o{ SHP_DECLARATION : declared
  SHP_SHIPMENT ||--o{ PRC_QUOTE : quoted
  RTE_TRIP_STOP ||--o{ PRC_QUOTE : stops
  PRC_DISTANCE_BAND ||--o{ PRC_PRICE_TABLE : prices
```

---

## 8. Modules: custody (L5), marketplace (L6), trust (L7), backoffice (L8), comms, platform

### 8.1 Custody — deliveries, codes, evidence, recipient access

| Table | Type | Columns | Key constraints |
|---|---|---|---|
| `cur_delivery` | std, sweep | `booking_id` (no FK), `shipment_id` FK → `shp_shipment`, `trip_id` FK → `rte_trip`, `sender_id` / `traveler_id` FK → `idn_user` (copied once from the booking at creation, custody specification OP-1, v1.19), `status` CHECK `PENDING_PICKUP, IN_TRANSIT, DELIVERED, EXCEPTION, RETURN_IN_TRANSIT, RETURNED, LOST, ABANDONED, CANCELLED`, `exception_cause` CHECK `RECIPIENT_MISSED, RECIPIENT_REFUSED, COD_REFUSED, DAMAGE_REPORTED, LOSS_REPORTED, TRAVELER_MISSED, CUSTODY_RESOLUTION, CUSTODY_DISPUTED` NULL, `pickup_stop_id` / `delivery_stop_id` FK → `rte_trip_stop`, `expected_arrival_at`, `overdue_alerted_at`, `collection_deadline_at`, `missed_choice` CHECK `LATER_STOP, FINAL_DESTINATION` NULL, `missed_choice_by` CHECK `SENDER, RECIPIENT` NULL, `missed_choice_at`, `missed_choice_due_at`, `collection_place_id` FK → `rte_place` NULL (final-destination public point), `terminal_at`, `recipient_token_hash` bytea, `recipient_token_enc`, `recipient_token_rotated_at`, `recipient_link_expires_at` (= `terminal_at` + `CFG-RECIPIENT-LINK-TTL`; NULL while live), `early_delivery_flag` | UNIQUE `booking_id` (BR-05); CHECK `status <> 'EXCEPTION' OR exception_cause IS NOT NULL`; missed-choice columns set together; indexes `(trip_id)`, `(sender_id)`, `(traveler_id)`, `(status, updated_at)` (v1.19); UNIQUE `recipient_token_hash`; first valid missed choice wins via conditional update `WHERE missed_choice IS NULL` (PD-51); opening a new `RECIPIENT_MISSED` exception first clears the missed-choice columns. Reopening custody (PD-28) clears `terminal_at` and `recipient_link_expires_at` so the recipient link works for the new DELIVERY round |
| `cur_handover_stage` | std, sweep | `delivery_id` FK, `stage` CHECK `PICKUP, DELIVERY, RETURN`, `round` smallint DEFAULT 1, `seat_reveal_at`, `seat_revealed_at`, `window_starts_at`, `approach_30_at`, `arrived_at` (Travel Partner taps, HAND-002; start the final-approach window), `sync_due_at`, `verified_at`, `verified_by_side` CHECK `COUNTERPARTY, TRAVELER, OPS_CODE` NULL, `claimed_at`, **`attempts` smallint, `locked_at`** (counted per stage across both codes, architecture §8.9), `regenerated_count` smallint (≤ `CFG-CODE-REGEN-MAX`), `sync_alerted_at`, `report_pending_at` (a pending-sync report is held, custody specification OP-11, v1.19) | UNIQUE `(delivery_id, stage, round)`. A reopened delivery (PD-28) gets a new DELIVERY round; earlier rounds stay as history. (v1.22, delivery monitor, custody §13) indexes `(window_starts_at)` and `(sync_due_at) WHERE verified_at IS NULL` |
| `cur_handover_code` | std | `handover_stage_id` FK → `cur_handover_stage`, `side` CHECK `COUNTERPARTY, TRAVELER`, `code_enc`, `code_hmac`, `ops_issued` boolean, `ops_expires_at` NULL, `ops_issued_by_staff_id` NULL | UNIQUE `(handover_stage_id, side)` — one code pair per stage round. Regeneration replaces **both** codes of the stage round and increments `cur_handover_stage.regenerated_count`; an ops-issued code (PD-29) replaces the counterparty code (`ops_issued = true`); attempts live on the stage. When `ops_expires_at` passes, the counterparty regenerates codes (the earlier code is not restored) |
| `cur_handover_claim` | append | `handover_stage_id` FK, `claimed_by_party` CHECK `SENDER, TRAVELER, RECIPIENT`, `claimed_at` (device) | Index `(handover_stage_id)` |
| `cur_custody_event` | append | `delivery_id` FK, `type` (`PICKED_UP, DELIVERED, RETURNED, EXCEPTION_OPENED, RESUMED, REOPENED, RETURN_STARTED, LOST_DECLARED, ABANDONED`), `actor_type`, `actor_id`, `verified_at` (server), `claimed_at` (device) NULL, `flags` text[] | Index `(delivery_id, created_at)` |
| `cur_evidence` | std, sweep | `delivery_id` FK, `stage` CHECK `PACK_CONTENTS, PACK_SEALED, PICKUP, DELIVERY, RETURN, MISMATCH, EXCEPTION, DISPUTE`, `uploaded_by_actor_*`, `object_key`, `replica_key`, `sha256`, `size_bytes`, `captured_at` (device), `uploaded_at` (server), `due_at`, `flagged_at` (missing-photo flag raised), `status` CHECK `PENDING, STORED, INTEGRITY_FAILED`, `legal_hold` boolean | Index `(delivery_id, stage)` |
| `cur_evidence_access` | append | `evidence_id` FK, `staff_user_id` FK → `idn_staff_user`, `reason_code` CHECK `DISPUTE, SUPPORT_CASE, REVIEW_ITEM, CUSTODY_RESOLUTION, LEGAL, INTEGRITY, EXPORT` (custody specification OP-36, v1.19), `note` | BR-15 log |
| `cur_recipient_otp` | std | `delivery_id` FK, `purpose` CHECK `VIEW, CODE_REGEN`, `code_hmac`, `expires_at`, `attempts`, `max_attempts`, `consumed_at`, `locked_at`, `superseded_at`, `delivery_failed_at` (v1.19) | Partial UNIQUE `(delivery_id, purpose) WHERE consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL`; a new OTP supersedes the open one (same pattern as `idn_otp_challenge`) |
| `cur_recipient_session` | std | `delivery_id` FK, `session_hmac` UNIQUE, `device_hash`, `revoked_at` | Validity is checked against the delivery on every request: valid while `cur_delivery.recipient_link_expires_at` is NULL or in the future |
| `cur_sensitive_access` | append | `delivery_id` FK, `kind` CHECK `CODE_DISPLAY, RECIPIENT_LINK_READ, RECIPIENT_LINK_ROTATE, OPS_CODE_ISSUE`, `viewer_actor_type`, `viewer_actor_id`, `purpose` (`notification:<id>`, `ui`, …) | Every code display and recipient-link read (architecture §8.9, §9.3) |
| `cur_recipient_report` | append | `delivery_id` FK, `session_id` FK → `cur_recipient_session`, `type` CHECK `DAMAGED, MISSING_CONTENTS, NOT_DELIVERED, WRONG_PARCEL, CASH, MISDECLARED, BEHAVIOUR_SAFETY, CANNOT_FIND_TRAVELER, OTHER`, `description_enc`, `claimed_amount_paise` NULL | Index `(delivery_id, created_at)`. A recipient's report (custody specification OP-7, v1.19); read by backoffice and trust through `custody.reports.get` |
| `cur_exception_report` | append | `id` uuid PK, `created_at` timestamptz NOT NULL, `delivery_id` FK → `cur_delivery` NOT NULL, `cause` text NOT NULL CHECK `LOSS_REPORTED, DAMAGE_REPORTED`, `description_enc` bytea NOT NULL (AAD `cur_exception_report.description_enc:<id>`), `reported_by_user_id` FK → `idn_user` NOT NULL | Indexes `(delivery_id, created_at)`, `(reported_by_user_id)`. The traveler's exception report (HAND-012; custody specification OP-18, v1.20), written by `custody.openException`; read by backoffice (the `CUSTODY` support case, P6-07) through `CustodyReports.getException`. Append-only: trigger rejects `UPDATE` / `DELETE`; runtime roles `SELECT, INSERT` |

### 8.2 Marketplace — bookings, matching, reputation

**`bkg_booking`** (std, sweep) — the central record (architecture §11.6):

| Column | Type | Notes |
|---|---|---|
| short_code | text | UNIQUE, human code `GP-7K3Q9` |
| shipment_id | uuid | FK → `shp_shipment` |
| trip_id | uuid | FK → `rte_trip` |
| sender_id, traveler_id | uuid | FK → `idn_user` (copied for fast queries) |
| initiator | text | CHECK `SENDER, TRAVELER` |
| pickup_stop_id, delivery_stop_id | uuid | FK → `rte_trip_stop` |
| quote_id | uuid | FK → `prc_quote` |
| price_paise, commission_paise, gst_paise, earning_paise | integer | Snapshot of the quote |
| declared_value_paise | integer | The parcel's declared value at request/offer, CHECK 100–500000 (v1.9, marketplace specification OP-5); read by `bkg_v_traveler_exposure` |
| config_snapshot | jsonb | Commission bp, GST bp, fees, refund %, shares (architecture §8.4) |
| payment_method | text | CHECK `ONLINE, CASH_PICKUP, COD` |
| short_halt_ack | boolean | PD-24 |
| status | text | CHECK `REQUESTED, OFFERED, REJECTED, EXPIRED, ACCEPTED_AWAITING_PAYMENT, PAYMENT_EXPIRED, CONFIRMED, IN_FULFILMENT, COMPLETED, CANCELLED_BY_SENDER, CANCELLED_BY_TRAVELER, CANCELLED_BY_SYSTEM, CANCELLED_AT_PICKUP, CLOSED_RETURNED, CLOSED_LOST, CLOSED_ABANDONED` (architecture §7.1) |
| cancel_reason | text NULL | CHECK `SENDER_WITHDREW, LATE, EARLY, SENDER_NO_SHOW, INSPECTION_REFUSED, TRAVELER_CANCELLED, TRAVELER_NO_SHOW, OFFER_WITHDRAWN, TRIP_CANCELLED, TRIP_CHANGED, DELAY_OUTSIDE_WINDOW, ANOTHER_ACCEPTED, PARCEL_WITHDRAWN, PARCEL_EXPIRED, PARCEL_CANCELLED, ACCOUNT_RESTRICTED, SUPPORT, MISMATCH` (architecture §7.1) |
| request_expires_at, payment_due_at | timestamptz NULL | Deadlines on the aggregate |
| payment_due_extended | boolean | SUP-002 once |
| accepted_at, confirmed_at, picked_up_at, delivered_at, completed_at, closed_at | timestamptz NULL | |
| confirmed_attempt_id | uuid NULL | FK → `pay_payment_attempt`: the attempt whose capture confirmed an online booking, set on every online confirmation (v1.14, money specification OP-4; marketplace → money, higher → lower). Sweep index `(payment_due_at) WHERE status = 'ACCEPTED_AWAITING_PAYMENT'` for `marketplace.sweep-payment-due` (v1.14) |
| dispute_window_ends_at | timestamptz NULL | Set at DELIVERED or terminal outcome |
| open_dispute_count | smallint | Set by trust when a dispute opens/closes; the completion sweep requires 0 |
| ops_attention | text NULL | `CUSTODY_RESOLUTION` |
| delivery_id | uuid NULL | FK → `cur_delivery`, UNIQUE |
| return_plan, return_plan_status | text NULL | CHECK `COLLECT_AT_DESTINATION, TRAVELER_RETURN_TRIP` / `PROPOSED, ACTIVE, DECLINED, EXPIRED, DONE` (PD-53) |
| return_point_id | uuid NULL | FK → `rte_place` |
| return_window_starts_at, return_window_ends_at, return_plan_response_due_at | timestamptz NULL | |
| return_trip_id | uuid NULL | FK → `rte_trip` |
| return_pickup_stop_id, return_delivery_stop_id | uuid NULL | FK → `rte_trip_stop` |
| return_quote_id | uuid NULL | FK → `prc_quote` |

Constraints: partial UNIQUE `(shipment_id) WHERE status IN ('ACCEPTED_AWAITING_PAYMENT','CONFIRMED','IN_FULFILMENT')`; partial UNIQUE `(shipment_id, trip_id, pickup_stop_id, delivery_stop_id) WHERE status IN ('REQUESTED','OFFERED')`. Indexes: `(traveler_id, status)`, `(sender_id, status)`, `(trip_id, status)`, deadline partial indexes for each sweeper.

| Table | Type | Columns | Key constraints |
|---|---|---|---|
| `bkg_address_meeting` | std | `booking_id` FK, `stage` CHECK `PICKUP, DELIVERY`, `address_enc`, `proposed_by_party`, `status` CHECK `PROPOSED, AGREED, DECLINED, WITHDRAWN`, `decided_at` | Partial UNIQUE `(booking_id, stage) WHERE status IN ('PROPOSED','AGREED')` |
| `bkg_cancellation_review` | std, sweep | `booking_id` FK UNIQUE, `raised_by`, `reason_code`, `note_enc`, `evidence_ids` uuid[], `status` CHECK `OPEN, DECIDED`, `decision` CHECK `SENDER_FAULT, NO_FAULT` NULL, `auto_closed`, `sla_ends_at`, `decided_by_staff_id`, `decided_at` | |
| `bkg_pending_report` | std, sweep | `booking_id` FK, `stage`, `type` (`SENDER_CANCEL, TRAVELER_CANCEL, TRAVELER_NO_SHOW, SENDER_NO_SHOW, RECIPIENT_MISSED, TRIP_CANCEL`), `reporter_actor_*`, `reported_at`, `apply_at`, `status` CHECK `PENDING, APPLIED, SUPERSEDED` | Index `(apply_at) WHERE status = 'PENDING'`; partial UNIQUE `(booking_id, type) WHERE status = 'PENDING'` (v1.21, custody specification §7.1: one held report per type, a repeat returns it) |
| `mtc_alert_log` | append | `user_id` FK, `shipment_id` FK, `trip_id` FK, `direction` CHECK `TO_SENDER, TO_TRAVELER`, `sent_on` date (IST calendar day) | UNIQUE `(shipment_id, trip_id, direction)`; index `(user_id, sent_on)` (daily cap) |
| `rep_rating` | std | `booking_id` FK, `rater_id` FK, `ratee_id` FK, `score` smallint CHECK 1–5, `tags` text[], `visible_at` | UNIQUE `(booking_id, rater_id)` |
| `rep_reliability_mark` | std | `traveler_id` FK, `booking_id` FK, `type` CHECK `TRAVELER_CANCELLED, TRAVELER_NO_SHOW, TRAVELER_MISSED, WITHDREW_AWAITING_PAYMENT`, `voided_at`, `void_reason` | Index `(traveler_id, created_at) WHERE voided_at IS NULL`; UNIQUE `(booking_id, type)` (v1.9, marketplace specification OP-20) |

### 8.3 Trust — disputes and fraud

| Table | Type | Columns | Key constraints |
|---|---|---|---|
| `dsp_dispute` | std, sweep | `booking_id` FK → `bkg_booking`, `delivery_id` FK → `cur_delivery`, `raised_by_type` CHECK `SENDER, TRAVELER, RECIPIENT, STAFF`, `raised_by_id` NULL, `type` CHECK `DAMAGED, MISSING_CONTENTS, NOT_DELIVERED, WRONG_PARCEL, CASH, MISDECLARED, SAFETY, OTHER`, `description_enc`, `claim_amount_paise` (≤ declared value), `evidence_ids` uuid[], `status` CHECK `OPEN, IN_REVIEW, DECIDED, APPEALED, FINAL`, `sla_due_at`, `sla_alerted_at timestamptz NULL` (set by `trust.sweep-dispute-sla`, so each dispute alerts once per SLA period; reset to NULL in the same transaction whenever `sla_due_at` gets a new value), `decided_at`, `appeal_window_ends_at timestamptz NULL` (first `decided_at` + `CFG-APPEAL-WINDOW-DAYS`, never restarted; architecture §8.11) | Index `(status, sla_due_at)`; due index `(sla_due_at) WHERE sla_alerted_at IS NULL AND status IN ('OPEN','IN_REVIEW','APPEALED')`; due index `(appeal_window_ends_at) WHERE status = 'DECIDED'` for `trust.sweep-dispute-final` (DECIDED → FINAL when no appeal is pending) |
| `dsp_compensation_decision` | append | `dispute_id` FK, `fault` CHECK `TRAVELER, SENDER, NO_FAULT`, `outcome`, `amount_paise`, `reason_codes` text[], `decided_by_staff_id`, `approval_id` NULL | One per decision (appeal reversals add a new row) |
| `dsp_appeal` | std | `subject_type` CHECK `DISPUTE, ACCOUNT_ACTION`, `subject_id` (dispute id, or the `idn_restriction` id, or the `idn_state_event` id of a suspension; no FK for the latter two), `dispute_id` FK NULL, `appellant_user_id` FK, `appellant_type` CHECK `SENDER, TRAVELER, USER`, UNIQUE `(subject_type, subject_id, appellant_user_id)` (each party may appeal a decision once, DISP-004), `reason_enc`, `status` CHECK `OPEN, DECIDED`, `decision` CHECK `UPHELD, REVERSED, VARIED` NULL, `decided_by_staff_id` (≠ original decider), `decided_at` | |
| `dsp_custody_resolution_case` | std | `booking_id` FK, `delivery_id` FK, `reason`, `status` CHECK `OPEN, IN_PROGRESS, RESOLVED`, `resolution`, `resolved_at` | |
| `frd_risk_rule` | std | `code` UNIQUE, `description`, `severity` CHECK `LOW, MEDIUM, HIGH`, `active`, `params` jsonb | |
| `frd_risk_flag` | std | `rule_code` (an `frd_risk_rule.code`, e.g. `TRAVELER_CLAIM_TOTAL`: disputes raised against one traveler within `CFG-RELIABILITY-WINDOW-DAYS` with Σ `claim_amount_paise` ≥ `CFG-TRAVELER-CLAIM-TOTAL`, subject `USER`), `subject_type` CHECK `USER, BOOKING, DEVICE, PAIR`, `subject_key` text (`user:<id>`, `booking:<id>`, `device:<hash>`, `pair:<senderId>:<travelerId>`), `user_id` FK NULL (for user-level actions), `severity`, `details` jsonb (no PII), `status` CHECK `OPEN, DISMISSED, ACTIONED`, `action`, `decided_by_staff_id`, `decided_at` | Index `(status, severity)` |

### 8.4 Backoffice — support, approvals, privacy

| Table | Type | Columns | Key constraints |
|---|---|---|---|
| `ops_support_case` | std | `raised_by_type` CHECK `USER, RECIPIENT, STAFF`, `user_id` FK NULL, `delivery_id` FK NULL (recipient cases), CHECK `user_id IS NOT NULL OR delivery_id IS NOT NULL`, `booking_id` FK NULL, `trip_id` FK NULL, `category` CHECK `RECIPIENT_REPORT, ACCOUNT_RECOVERY, CUSTODY, BOOKING, PAYMENT, PRIVACY_CORRECTION, OTHER`, `status` CHECK `OPEN, IN_PROGRESS, WAITING_ON_USER, RESOLVED, CLOSED`, `assigned_staff_id`, `resolved_at`, `source_event_id` NULL UNIQUE (cases opened by a subscriber are replay-safe; custody specification OP-17, v1.19) | Index `(status, created_at)`, `(delivery_id)`, `(user_id)`; CHECK a RECIPIENT case names its delivery; RESOLVED and CLOSED have `resolved_at` |
| `ops_support_message` | append | `case_id` FK, `author_type` CHECK `USER, RECIPIENT, STAFF, SYSTEM`, `author_id` (user, staff or delivery id; NULL only for SYSTEM), `body_enc` | Index `(case_id, created_at)` |
| `adm_pending_approval` | std | `command`, `payload` jsonb (ids and amounts, no PII), `reason`, `proposed_by_staff_id`, `status` CHECK `PENDING, APPROVED, REJECTED, EXPIRED`, `expires_at`, `decided_by_staff_id`, `decided_at`, `executed_at` | CHECK `decided_by_staff_id <> proposed_by_staff_id` |
| `prv_privacy_request` | std | `user_id` FK, `type` CHECK `EXPORT, CORRECTION, DELETION`, `status` CHECK `OPEN, IN_PROGRESS, COMPLETED, REJECTED`, `due_at`, `completed_at` | |
| `ops_review_item` | std, sweep | `type` CHECK `RETURN_NEEDED, EARLY_DELIVERY, ROUTE_DISTANCE_FALLBACK, PHOTO_MISSING, HANDOVER_SYNC_OVERDUE, DELIVERY_OVERDUE, PACKING_GAP, RELIABILITY_REVIEW, BENEFICIARY_NAME_REVIEW`, `user_id` FK NULL (the traveler, for RELIABILITY_REVIEW; the account holder, for BENEFICIARY_NAME_REVIEW, opened from `money.beneficiary.name_review_needed`, v1.17), `booking_id` FK NULL, `delivery_id` FK NULL, `trip_id` FK NULL, `source_event_id` UNIQUE (created by backoffice from the publishing module's event, architecture §6.3), `status` CHECK `OPEN, IN_PROGRESS, DECIDED, CLOSED`, `decision` NULL, `decided_by_staff_id`, `decided_at`, `sla_due_at`, `sla_alerted_at timestamptz NULL` (set by `backoffice.sweep-review-item-sla`, so each item alerts once per SLA period; reset to NULL in the same transaction whenever `sla_due_at` gets a new value) | Due index `(sla_due_at) WHERE sla_alerted_at IS NULL AND status IN ('OPEN','IN_PROGRESS')`. Partial UNIQUE `(type, delivery_id) WHERE status IN ('OPEN','IN_PROGRESS') AND delivery_id IS NOT NULL` (one open item per type and delivery, custody specification §8.6, v1.19). Ops queue items that have no table of their own. Decisions call the owning module (e.g. `money.releaseHold` for an early-delivery review, `marketplace.startReturnPlan` for RETURN_NEEDED; for RELIABILITY_REVIEW, opened from `marketplace.reliability.threshold_reached`, `access.liftRestriction(…, 'RELIABILITY', STAFF)`, keep the restriction, or suspend the account) |
| `prv_legal_hold` | std | `subject_type`, `subject_id`, `reason`, `placed_by_staff_id`, `released_at` | Checked by every retention job |
| `prv_incident` | std | `severity`, `title`, `timeline_enc`, `affected_data_enc` (encrypted: may describe personal data), `status`, `authority_notified_at`, `users_notified_at` | INC-001 |

### 8.5 Comms — notifications, calls, timeline, analytics (consumer; no foreign keys)

| Table | Type | Columns | Notes |
|---|---|---|---|
| `ntf_template` | std | `code`, `channel` CHECK `WHATSAPP, EMAIL, IN_APP`, `language`, `provider_template_id`, `body`, `template_version` (the template's version; the std `version` keeps its row-version meaning, comms specification OP-2), `active` | UNIQUE `(code, channel, language, template_version)`; at most one active row per `(code, channel, language)` |
| `ntf_notification` | std | `recipient_type` CHECK `USER, RECIPIENT, STAFF`, `recipient_key` text NOT NULL (`user:<id>`, `recipient:<deliveryId>`, `staff:<id>`), `user_id` NULL, `delivery_id` NULL, `event_id`, `template_code`, `params` jsonb (ids, amounts, dates; no PII — renders in-app text), `channel`, `status` CHECK `QUEUED, SENT, DELIVERED, FAILED, DEAD`, `attempts`, `provider_message_id`, `deep_link_path` (app paths only; **never a recipient token** — recipient links are built at send time from `custody.getRecipientLink` and stored here only as `recipient:<deliveryId>`), `read_at` (in-app), `sent_at` | **No phone number or message body stored**; phone decrypted at send time (architecture §8.13); UNIQUE `(event_id, template_code, channel, recipient_key)` for idempotency; index `(user_id, created_at) WHERE channel = 'IN_APP'` |
| `ntf_masked_call_session` | std | `booking_id`, `delivery_id`, `parties` text (`SENDER_TRAVELER`, `RECIPIENT_TRAVELER`), `provider_session_ref`, `opened_at`, `closes_at`, `closed_at` | |
| `ntf_call_record` | append | `session_id`, `initiated_by_party`, `started_at`, `duration_s`, `status` | Metadata only, 180-day retention; no recordings |
| `ntf_quick_message` | append | `delivery_id`, `from_party`, `template_code` | Fixed templates only (NOTIF-004) |
| `trk_timeline_event` | append | `booking_id`, `delivery_id` NULL, `visible_to` CHECK `SENDER, TRAVELER, RECIPIENT, ALL`, `event_code`, `params` jsonb (no PII), `occurred_at` | Index `(booking_id, occurred_at)` |
| `trk_analytics_event` | append | `event_name`, `actor_pseudo` bytea (HMAC of user id), `entity_type`, `entity_id`, `properties` jsonb (no free text), `occurred_at` | NFR-OBS-03; partitioned monthly by `occurred_at`; **PK `(id, occurred_at)`** |

### 8.6 Platform kernel

| Table | Type | Columns | Key constraints |
|---|---|---|---|
| `plt_outbox` | — | `id` uuid PK, `event_name`, `aggregate_type`, `aggregate_id`, `payload` jsonb (ids and facts, no PII), `created_at`, `relayed_at`, `attempts`, `request_id` NULL (the request that caused the event, carried to its jobs and logs; TRD §3.7) | Index `(created_at) WHERE relayed_at IS NULL` (lag alert) |
| `plt_processed_event` | — | `event_id`, `handler`, `processed_at` | PK `(event_id, handler)` |
| `plt_idempotency_record` | — | `actor_type`, `actor_id`, `key` uuid, `request_hash`, `status` CHECK `IN_PROGRESS, COMPLETED`, `response_status`, `response_body_enc` bytea (always encrypted — responses can carry codes or personal data), `created_at`, `expires_at` | PK `(actor_type, actor_id, key)`; 24 h expiry |
| `plt_rate_limit_bucket` | — | `bucket_key` text PK (built only from HMACs and ids, e.g. `otp:phone:<hmac>`, `otp:ip:<hmac>`; never a raw phone number or IP), `tokens` real, `refilled_at` | One upsert per check |
| `plt_config_value` | — | `key` PK, `value` jsonb, `version`, `updated_at`, `updated_by` | |
| `plt_config_change` | append | `key`, `old_value`, `new_value`, `changed_by`, `approved_by`, `reason` | |
| `plt_switch` | — | `key`, `scope_id` uuid NULL, `state` CHECK `ON, PAUSED`, `reason`, `changed_by_staff_id`, `approval_id`, `changed_at` | UNIQUE `(key, scope_id)` NULLS NOT DISTINCT |
| `plt_messaging_incident` | std | `cause` CHECK `BOTH_CHANNELS_FAILING`, `opened_at`, `opened_by` (`SYSTEM` from the architecture §14.5 alert, or a staff id), `closed_at`, `closed_by` | Kernel record readable by every module; custody allows an ops-issued delivery code (PD-29) only while a row has `closed_at IS NULL`. At most one open row (partial UNIQUE on `cause WHERE closed_at IS NULL`). |
| `plt_sweep_lease` | — | `sweeper` text (job name, e.g. `marketplace.sweep-shipment-expiry`), `entity_id` uuid (the swept row's id in the owning table), `claimed_by` text (worker id), `claimed_until` timestamptz | PK `(sweeper, entity_id)`. Claimed with `INSERT … ON CONFLICT (sweeper, entity_id) DO UPDATE … WHERE plt_sweep_lease.claimed_until < :now` (§1.3a); one lease per sweeper and row, so sweepers on the same table never block each other. Expired rows are purged by `platform.cleanup` |
| `plt_switch_change` | append | `key`, `scope_id`, `from_state`, `to_state`, `changed_by_staff_id`, `approval_id`, `reason` | |
| `plt_audit_log` | append | `actor_type`, `actor_id`, `action`, `entity_type`, `entity_id`, `reason_code`, `note`, `before` jsonb, `after` jsonb (masked), `request_id` | Partitioned monthly by `created_at`; **PK `(id, created_at)`** (Postgres requires the partition key in the PK); never shorter retention than financial records |

---

## 9. Relationships across modules

### 9.1 Foreign keys between modules (allowed: higher → lower)

| From (module) | To (module) | Columns |
|---|---|---|
| money → access | `pay_beneficiary.person_id`, `pay_payable_item.person_id`, `pay_payout.person_id`, `pay_dues_payment_link.person_id`, `pay_person_fy_gross.person_id`, `ldg_account.party_id`, `ldg_dues_item.person_id`, `ldg_contingent_credit.traveler_id`, `pay_cash_confirmation.confirmed_by_user_id` |
| network → access | `rte_trip.traveler_id`, `trv_traveler_profile.user_id`, `trv_vehicle.owner_id`, review staff ids |
| shipments → access, network | `shp_shipment.sender_id`; `shp_shipment.origin_city_id/destination_city_id`; `prc_quote.trip_id`, stop ids |
| custody → shipments, network, access | `cur_delivery.shipment_id, trip_id, sender_id, traveler_id` (v1.19); `cur_delivery.pickup_stop_id/delivery_stop_id`; `cur_evidence_access.staff_user_id`; `cur_handover_code.ops_issued_by_staff_id`; `cur_exception_report.reported_by_user_id` (v1.20) |
| marketplace → all lower | `bkg_booking.shipment_id, trip_id, sender_id, traveler_id, pickup_stop_id, delivery_stop_id, quote_id, delivery_id, return_point_id, return_trip_id, return_*_stop_id, return_quote_id`; `mtc_alert_log`, `rep_*` user and booking ids |
| trust → marketplace, custody | `dsp_dispute.booking_id, delivery_id`; `dsp_custody_resolution_case.booking_id, delivery_id` |
| backoffice → lower | `ops_support_case.user_id, delivery_id, booking_id, trip_id`; `ops_review_item.user_id, booking_id, delivery_id, trip_id`; `prv_privacy_request.user_id` |
| trust → access | `dsp_appeal.appellant_user_id`; `frd_risk_flag.user_id` |
| any module → access (staff) | Every `*_staff_id` column (`decided_by_staff_id`, `reviewed_by_staff_id`, `assigned_staff_id`, `issued_by_staff_id`, …) is an FK → `idn_staff_user` (access is the lowest module), except in comms and platform |
| custody → network (additional) | `cur_delivery.collection_place_id` |

### 9.2 References without a foreign key (lower → higher; architecture §11.3)

Guaranteed by the creating use case and checked nightly by `platform.orphan-check` (an orphan is a P2 alert).

| Column | Points to | Created by |
|---|---|---|
| `cur_delivery.booking_id` (UNIQUE) | `bkg_booking` | marketplace, same transaction as the booking confirmation |
| `pay_payment_attempt.booking_id`, `pay_refund.booking_id`, `pay_payable_item.booking_id`, `pay_release_instruction.booking_id`, `pay_reconciliation_item.booking_id` | `bkg_booking` | marketplace / money use cases |
| `pay_hold.target_id` | booking, person or payable item | marketplace, trust, backoffice, money |
| `pay_cash_confirmation.delivery_id` | `cur_delivery` | marketplace pickup/delivery transaction |
| `ldg_account.booking_id`, `ldg_dues_item.booking_id`, `ldg_contingent_credit.booking_id` | `bkg_booking` | marketplace outcome transactions |
| `idn_staff_role_grant.approval_id`, `plt_switch.approval_id`, `pay_refund.approval_id`, `dsp_compensation_decision.approval_id` | `adm_pending_approval` | backoffice approvals |
| `pay_provider_call.target_id`, `ldg_dues_allocation.source_id` | various | owning use cases |
| `dsp_appeal.subject_id` (account actions) | `idn_restriction` (a restriction) or `idn_state_event` (a suspension) | trust appeal use case |
| `plt_sweep_lease.entity_id` | the swept row in its owning table | kernel lease, written by each sweeper (§1.3a) |
| `rte_sensitive_access.booking_id` | `bkg_booking` | network seat-reveal contract, called by marketplace |
| `plt_switch.scope_id`, `plt_switch.changed_by_staff_id`, `plt_switch_change.*_id`, `plt_messaging_incident.opened_by`/`closed_by` | city pair / staff | kernel (no FKs) |
| Every `ntf_*`, `trk_*` id column | any | comms consumers (no FKs by design) |
| `plt_outbox.aggregate_id`, `plt_audit_log.entity_id` | any | kernel |
| `ops_review_item.source_event_id` (UNIQUE) | `plt_outbox` (the event that opened the item) | backoffice review-item subscribers — a dedupe key with a different lifetime from the outbox row, **not checked** by `platform.orphan-check` (v1.8, backoffice specification OP-11) |
| `ops_support_case.source_event_id` (UNIQUE) | `plt_outbox` (the event that opened the case) | backoffice support-case subscribers — a dedupe key, **not checked** by `platform.orphan-check` (v1.19, custody specification OP-17) |

---

## 10. Retention, deletion and anonymisation (PRIV-003, AUTH-006)

Retention periods marked [EXTERNAL] await counsel / CA; jobs read them from configuration. Every job skips rows under `prv_legal_hold`.

| Data | Retention | How |
|---|---|---|
| `idn_otp_challenge`, `cur_recipient_otp` | 30 days | Purged |
| `idn_session`, `cur_recipient_session` | 90 days after expiry/revocation | Purged |
| `plt_idempotency_record` | 24 hours | Purged |
| `plt_sweep_lease` | 1 day after `claimed_until` [PROPOSED] | Purged |
| `plt_outbox`, `plt_processed_event` | 30 days after relay | Purged |
| Draft `shp_shipment` | `CFG-DRAFT-RETENTION-DAYS` | Deleted only if **never published** (`published_at IS NULL`); drafts that were published before (withdrawn or restricted) are kept and anonymised like other shipments |
| Evidence (`cur_evidence` + objects) | `CFG-EVIDENCE-RETENTION-DAYS` after the delivery is terminal; longer if disputed or held | Object and replica deleted, row kept with `object_key` nulled |
| `ntf_call_record` | 180 days | Purged |
| Recipient name/phone on `shp_shipment` | [EXTERNAL counsel] after the delivery is terminal | Ciphertext and HMAC nulled |
| `cur_recipient_report` | With the recipient data on `shp_shipment` [EXTERNAL counsel]; longer while a dispute or support case on the delivery is open | `description_enc` nulled (v1.19, custody specification OP-7) |
| `cur_exception_report` | As `cur_recipient_report`, with the delivery's other personal data | `description_enc` nulled (v1.20, custody specification OP-18) |
| KYC face reference | [EXTERNAL counsel] | Template reference / image deleted |
| Ledger, payments, payouts, invoices | As tax law requires [EXTERNAL CA] | Kept; never anonymised beyond personal columns |
| `plt_audit_log` | ≥ financial records [EXTERNAL] | Kept |
| `trk_analytics_event` | 24 months [PROPOSED] | Partitions dropped |
| `kyc_record` personal fields | Life of the account + legal period [EXTERNAL counsel] (PRIV-003) | Anonymised |
| `*_sensitive_access` logs | As audit logs | Kept |
| `ntf_notification` | 12 months [PROPOSED] | Purged |
| `trk_timeline_event` | With the booking's other records | Kept, no PII |
| `ops_support_message` | 3 years after the case closes [PROPOSED; counsel] | `body_enc` nulled |
| `kyc_attempt`, `kyc_dedup_signal` | With `kyc_record` [EXTERNAL counsel] | Anonymised / purged |
| `frd_risk_flag` | 3 years [PROPOSED] | Purged |
| `usr_consent` | Life of the account + legal period [EXTERNAL counsel] | Kept (proof of consent) |
| `bkg_address_meeting.address_enc` | Until the stage is verified + 30 days [PROPOSED] | Nulled |
| `rte_trip` PNR, coach, seat | Until the trip is COMPLETED/CANCELLED/EXPIRED + 30 days [PROPOSED; counsel] | Ciphertext nulled |
| `rte_ticket_proof` object and `ocr_result_enc`, `trv_vehicle_document` objects | 180 days after the trip / document expiry [PROPOSED; counsel] | Object deleted, ciphertext nulled |
| `shp_declaration.typed_name_enc` | With the shipment's financial records [EXTERNAL] | Kept (legal declaration) |
| `dsp_dispute.description_enc`, `dsp_appeal.reason_enc` | With the dispute's financial records [EXTERNAL] | Kept, anonymised on deletion |
| `pay_provider_event.payload_enc` | As financial records [EXTERNAL CA] | Kept |

**Account deletion** (after `CFG-DELETION-GRACE-DAYS`, no blockers): each module's `anonymiseSubject(userId)` nulls ciphertexts and blind indexes (`phone_*`, names, email, emergency contact, saved recipients, beneficiary details, PAN, KYC personal fields, vehicle numbers), sets `idn_user.status = DELETED`, revokes sessions, and frees the phone number for re-use. Financial, ledger, tax and legally held records stay, linked to the anonymised user id.

---

## 11. Read views (contracts between modules)

| View | Owner | Purpose |
|---|---|---|
| `idn_v_user_status` | access | Account status for matching and guards; `dues_restricted_since` = `opened_at` of the open `DUES` restriction (v1.16, money specification OP-18: traveler write-off candidates) |
| `kyc_v_kyc_status` | access | KYC status |
| `ldg_v_party_dues` | money | Cached dues and oldest unpaid age (throttle, block) |
| `rte_v_matchable_stop` | network | Published trips and their eligible stops: times, halt, cumulative distance, cash flag, `published_at`, place name (v1.10, marketplace specification OP-7). Free capacity is not in the view; it is read through the network contract `capacity.list(tripIds)` |
| `trv_v_cash_eligibility` | network | Cash opt-in and per-trip switch |
| `shp_v_open_shipment` | shipments | OPEN parcels: sender, cities, size class, weight, category id and name, description, fragile, declared value, delivery window, payment method, published and expiry times. Never recipient data or the declaration (v1.10, marketplace specification OP-6) |
| `bkg_v_traveler_exposure` | marketplace | Per traveler: declared value in AAP + CONFIRMED + IN_FULFILMENT (from `bkg_booking.declared_value_paise`), their count, completed count (PD-10, PD-25). The cap tier is config (`CFG-TRAVELER-CUSTODY-VALUE-CAP`), applied by the reading contract (v1.9, marketplace specification OP-5) |
| `rep_v_reputation` | marketplace | Per user: count and sum of visible ratings (the reader computes the average). The reliability score — non-voided marks in `CFG-RELIABILITY-WINDOW-DAYS` — needs the injected time, so the contract `reputation.list(userIds, now)` adds it (v1.9, marketplace specification OP-19) |

Views expose ids and non-personal facts only.

---

## 12. Implementation notes

- **Migrations:** Prisma Migrate with committed SQL; every object Prisma cannot express (partial and exclusion indexes, CHECKs, triggers, GiST, grants, deferred constraint triggers, partitions, views) is listed in `prisma/raw-objects.yaml` and verified in CI (architecture §11.5).
- **Extensions:** `postgis`, `btree_gist`, `pgcrypto` (available on the project; PostGIS and `btree_gist` installed by the first migration).
- **Roles and grants:** `api_rw` and `worker_rw` get `SELECT/INSERT/UPDATE` on mutable tables and `SELECT/INSERT` only on append-only tables; `owner` runs migrations only (architecture §10.6). `DELETE` is granted only to `worker_rw` on the kernel tables that `platform.cleanup` purges (§11: `plt_idempotency_record`, `plt_sweep_lease`, `plt_outbox`, `plt_processed_event`, `plt_rate_limit_bucket`). Also `api_rw` on `usr_saved_recipient`, whose rows the PD-42 reset and account deletion remove (§3.5; access specification OP-7), and `worker_rw` on `ntf_notification`, whose rows comms `purgeExpired` removes after their retention (§10; called by `backoffice.retention`; comms specification OP-15); `api_rw` on `rte_trip_stop`, used only to shorten a DRAFT trip's stop list (network specification OP-7); `api_rw` and `worker_rw` on `shp_shipment`, used only to delete never-published drafts (§10, PD-42; shipments specification OP-11). Details and the CI check: platform module specification §2.2.
- **Partition creation:** `worker_rw` cannot run DDL, so `platform.partitions` calls `app.plt_ensure_partitions(table, months)`, a `SECURITY DEFINER` function owned by `owner` that accepts only `plt_audit_log` and `trk_analytics_event`; only `worker_rw` may execute it.
- **Row Level Security:** not used — the browser never reaches the database and the Data API is disabled (AD-06); access control is in the application.
- **Partitioning:** `plt_audit_log` and `trk_analytics_event` monthly from the start; other tables are small at pilot scale (NFR-SCALE-01).
- **Seeds:** cities, places, city-pair distances, distance bands, price table (once set), categories, templates, risk rules, config values, switches (all ON).

## 13. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 27 Nov 2026 | First draft from Architecture v1.1, PRD v2.3 and TRD v1.0 |
| 0.2 | 27 Nov 2026 | Independent review fixes: dues allocations (H1); handover attempts per stage, ops code flag, delivery rounds (M1–M3); missed-choice and recipient-link expiry columns, OTP supersede (M4–M5); sweep markers (M6); ops review items (M7); sub-ledger and balance-row rules (M8); appeals for account actions (M9); recipient support cases (M10); notification recipient key and params (M11); encrypted idempotency responses (M12); partition primary keys (M13); city-pair id (M14); cash confirmation mutable (M15); draft purge rule (M16); Lows L1–L8 (provider call log, sensitive-access logs, risk subject key, approvals expiry, CASH_PRICE_BACK, reverses_entry_id, retention rows, privacy status) |
| 0.3 | 27 Nov 2026 | Verification fixes: write-off is not an allocation (N1); one appeal per party (N2); recipient support messages (N3); claim index (N4); reopen and repeat-miss resets (N5–N6); ops code expiry (N7); FK lists completed (N8); global escrow exception (N9); incident fields encrypted (N10) |
| 0.4 | 27 Nov 2026 | Final review fixes: dues reversals and contingent reversal (1); stage lock rank (2); attempt counters survive failed requests (3); payable item → contingent credit (4); allocation undo without self rows (5); OTP/selfie purpose and target (6); shared phone blind-index key (7); recipient-data decryption log (8); indexes convention (9); regeneration on the stage (10); money values and columns (11); payout split per payout item (12); session details (13); lists, state-event tables, retention, partitions (14); free text encrypted (15); recycled-number release (16) |
| 0.5 | 27 Nov 2026 | Final review fixes: seat reveal per stage (M1); recipient token never in stored links (M2); messaging-incident record (M3); FEE_REVERSAL payable source; contingent funding after failed legs and revival; §0 refinements note; retention and data-map rows; encrypted appeal reason and HMAC rate-limit keys; non-negative dues CHECK; release instruction submission fields; consistency fixes (phone release, diagram, bigint sums, journal rule list, RECOVERY purpose, change-log order); approach taps; event-driven support case |
| **1.0** | 27 Nov 2026 | **Approved by the product owner** (from v0.5) |
| 1.1 Draft | 30 Nov 2026 | Cross-document audit fixes (audit-2, audit-5; fix spec S2, S4, S6, S7, S8), aligned with PRD v2.4 and Architecture v1.2: `idn_restriction` table, RESTRICTED status and `status_reason` rule, appeal subject, cancel deletion and limited session while PENDING_DELETION (S2, S8); sweeper leases moved to `plt_sweep_lease`, "sweep" now means only a due-time partial index (S7, M4); `RELIABILITY_REVIEW` review item with `user_id`, `TRAVELER_CLAIM_TOTAL` rule example (S4); contingent funding after a failed leg rewritten so "funded ≤ dues paid" always holds, reversal-journal rule codes, E23R on an IN_PAYOUT item, E25 outbound once per booking (S6, M1, M2); §1.2 status rule (L3); §1.3 placed before §1.3a; §0 note replaced (refinements aligned in Architecture v1.2). Round-2 re-audit (r2-audit-2, r2-audit-5; fix spec S12): E23R deferred while a netting leg is open; E15 funded by `COMPENSATION_NETTING` PENDING_WINDOW until the dispute is FINAL; E27 netting form held until its leg settles and reversed by E7; written-off dues of either role recovered as E27; release-instruction retry `FAILED → SUBMITTED` up to `CFG-REFUND-RETRIES`, then terminal FAILED, due index `status IN ('UNKNOWN','FAILED')` (L2); `sla_alerted_at` on `dsp_dispute` and `ops_review_item` with due indexes (L4); `rte_trip` due index includes WITHDRAWN (L5); messaging-incident actors in §9.2 (L6); lease claim SQL uses `:now` (L8); "architecture §14.5" reference |
| 1.1 Draft (round 3) | 1 Dec 2026 | Round-3 final verification: §1.3a E23R / E25R deferral restated with all three conditions (incl. compensation netting not FINAL) and `reversal_decided_at`; E27 netting form through compensation netting; `idn_restriction` wording "lift restriction" vs "reinstate suspended account"; `ops_review_item.type` `VERIFY_DELAY` dropped (no source); `dsp_dispute.appeal_window_ends_at` and its due index (dispute finality) |
| **1.1** | 1 Dec 2026 | **Approved by the product owner** (together with the other six cross-document audit-fix documents; final verification rounds 1–3 in `docs/archive/reviews/cross-document/`) |
| **1.2** | 10 Dec 2026 | **Approved by the product owner** with the platform module specification v1.0 (P1-05): `plt_outbox.request_id` (OP-3); `DELETE` for `worker_rw` on the five purged kernel tables (OP-2); `app.plt_ensure_partitions` for partition creation (OP-4) |
| 1.3 Draft | 11 Dec 2026 | PD-59 / architecture AD-38 WhatsApp-only messaging (`docs/approved/technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0): §3 auth flows say WhatsApp OTP; `idn_otp_challenge.channel` CHECK `WHATSAPP`; `ntf_template.channel` without `SMS`, `dlt_template_id` dropped (neither table is migrated yet; both arrive in P2) |
| **1.3** | 11 Dec 2026 | **Approved by the product owner** (together with PRD v2.5, Architecture v1.6, Schema v1.3, App Flow v1.2, Implementation Plan v1.4 and platform specification v1.4: WhatsApp-only messaging, PD-59) |
| **1.4** | 11 Dec 2026 | **Approved with the P2-01 pull request** (access specification 1.0 open points): `usr_profile.display_first_name` nullable (OP-6); `idn_otp_challenge.delivery_failed_at` (OP-5); seeded staff role grants without grantor and approver (OP-14); `DELETE` on `usr_saved_recipient` for `api_rw` (OP-7) |
| **1.5** | 12 Dec 2026 | **Approved with the P2-09 pull request** (comms specification 1.0 open points): `ntf_template.version` renamed `template_version` (OP-2; the table had not been migrated); `DELETE` on `ntf_notification` for `worker_rw` (OP-15, §12) |
| **1.6** | 13 Dec 2026 | **Approved with the P3-01 pull request** (network and shipments specifications 1.0 open points): §7.1 trip date and scheduled times NULL only in DRAFT (network OP-5), new append table `rte_trip_delay` (OP-6), `cancel_reason` values (OP-7 b), `rte_ticket_proof.ocr_status` values (OP-15), `trv_vehicle_document.status` values (OP-14), train-status partial index (OP-19); §7.2 shipment NULL rules (shipments OP-1), no recipient contact when sending to oneself (OP-4), draft-retention partial index (OP-11); §12 `DELETE` on `rte_trip_stop` for `api_rw` (network OP-7 a) and on `shp_shipment` for `api_rw` and `worker_rw` (shipments OP-11) |
| **1.7** | 14 Dec 2026 | **Approved with the P3-04 pull request** (network specification §4.6): §7.1 `rte_trip.cancel_note` text NULL, 1–200 characters, only with a `cancel_reason` (the note the traveler gives with a cancel; required for reason `OTHER`, checked by the command); migration `20261214130000_trip_cancel_note` |
| **1.8** | 28 Dec 2026 | **APPROVED by the product owner with the P3-08 pull request** (backoffice specification OP-11): §9.2 `ops_review_item.source_event_id` → `plt_outbox` added to the FK-less references as a dedupe key, not checked by the nightly orphan job; migration `20261228130000_review_items` creates `ops_review_item` (P3 columns, backoffice specification §2.1) and `ops_state_event` |
| **1.9** | 28 Dec 2026 | **APPROVED by the product owner with the P4-01 pull request** (marketplace specification OP-5, OP-19, OP-20): §8.2 `bkg_booking.declared_value_paise` integer, CHECK 100–500000 (snapshot at request/offer for the custody-cap view); `rep_reliability_mark` UNIQUE `(booking_id, type)`; §11 `bkg_v_traveler_exposure` without the cap tier (config, applied by the reader) and `rep_v_reputation` with rating count and sum only (the windowed reliability score is added by the contract). Migration `20261228150000_marketplace_tables` creates the six marketplace tables (marketplace specification §2.1), both views and the FK `ops_review_item.booking_id` |
| **1.10** | 29 Dec 2026 | **APPROVED by the product owner with the P4-02 pull request** (marketplace specification OP-6, OP-7): §11 adds `shp_v_open_shipment` (shipments; OPEN parcels' non-personal facts for the traveler view and alerts); `rte_v_matchable_stop` row describes the view as built — adds `published_at` and the place name, and free capacity is read through the network contract, not the view |
| **1.11** | 29 Dec 2026 | **APPROVED by the product owner with the P4-05 pull request** (marketplace specification OP-7; network specification 1.3 §2.1): §7.1 `rte_trip` — partial index `(last_arrival_at) WHERE status = 'IN_PROGRESS'`, the due index of `marketplace.sweep-trip-progress`'s completion read `trips.listDueComplete` (§1.3a sweep rule; the train-only index serves `network.train-status`) |
| **1.12** | 30 Dec 2026 | **APPROVED by the product owner with the P5-01 pull request** (money specification 1.0 OP-5, OP-6): §6.1 — `pay_payment_attempt` one CREATED or PENDING attempt per booking; `pay_provider_event.refs`; `pay_dues_payment_link.checkout_url`; `pay_hold.source_ref` with a partial unique for idempotent holds; `pay_release_instruction` partial unique `(booking_id, kind)` for PLATFORM_SHARE and RETAINED; `pay_reconciliation_item` type `RETRIES_EXHAUSTED`, `target_type` / `target_id` and partial unique `(type, provider_ref) WHERE OPEN`; §1.3a due indexes of refunds (UNKNOWN, FAILED, SUBMITTED) and attempts (CREATED, PENDING). Migration `20261230120000_money_tables` |
| **1.13** | 30 Dec 2026 | **APPROVED by the product owner with the P5-03 pull request** (money specification 1.0 §5.5 step 4): §6.1 — `pay_provider_event` stays append-only except that `processed_at` may be set once from NULL (trigger `pay_provider_event_guard`; column-level UPDATE for `worker_rw` only); every other UPDATE and every DELETE is still rejected |
| **1.14** | 30 Dec 2026 | **APPROVED by the product owner with the P5-04 pull request** (money specification OP-4): §8.2 — `bkg_booking.confirmed_attempt_id uuid NULL` FK → `pay_payment_attempt` (index), so a redelivered capture of the confirming attempt is a no-op and any other capture is refunded; due index `(payment_due_at) WHERE status = 'ACCEPTED_AWAITING_PAYMENT'` (`marketplace.sweep-payment-due`) |
| **1.15** | 31 Dec 2026 | **APPROVED by the product owner with the P5-05 pull request** (money specification 1.3 §7.6): §6.1 — `pay_refund.payer_person_id uuid NULL` FK → `idn_user` (indexed), set at refund request, so the refund result events can name the payer |
| **1.16** | 31 Dec 2026 | **APPROVED by the product owner with the P5-07 pull request** (money specification OP-18): §11 — `idn_v_user_status` adds `dues_restricted_since` (migration `20261231130000_user_status_dues_since`) |
| **1.17** | 31 Dec 2026 | **APPROVED by the product owner with the P5-08 pull request** (money specification §12, §19, OP-14): §8.4 `ops_review_item.type` adds `BENEFICIARY_NAME_REVIEW` (`user_id` = the account holder; one open per person); §6.1 `pay_beneficiary.details_enc` becomes NULL-able, nulled only by `anonymiseSubject` (§10). Migration `20261231140000_beneficiaries` |
| **1.18** | 31 Dec 2026 | **APPROVED by the product owner with the P5-09 pull request** (money specification §13.3): §6.2 `ldg_journal_entry` adds the partial UNIQUE `(provider_ref) WHERE rule = 'E4f' AND reverses_entry_id IS NULL` (migration `20261231150000_reconciliation`) |
| **1.19** | 31 Dec 2026 | **APPROVED by the product owner with the P6-01 pull request** (custody specification §2, §11; migration `20261231170000_custody_tables`): §8.1 `cur_delivery` adds `shipment_id`, `trip_id`, `sender_id`, `traveler_id` with FKs (OP-1), the EXCEPTION-cause and missed-choice CHECKs and its plain indexes; `cur_handover_stage.report_pending_at` (OP-11); `cur_evidence_access.reason_code` list (OP-36); `cur_recipient_otp.delivery_failed_at`; new append table `cur_recipient_report` (OP-7); §1.3a the sync and photo due indexes alert once (`sync_alerted_at`, `flagged_at` filters; OP-12); §8.4 `ops_support_case` category list, `source_event_id` UNIQUE, indexes and CHECKs (OP-17), `ops_support_message` index; `ops_review_item` one open item per type and delivery; §2 recipient reports in the personal-data map; §9.1 custody FKs; §9.2 `ops_support_case.source_event_id` not checked; §10 `cur_recipient_report` retention |
| **1.20** | 1 Jan 2027 | **APPROVED by the product owner with the P6-03 pull request** (custody specification OP-6, OP-18, OP-31): §6.2 — `ldg_dues_item` partial UNIQUE `(booking_id) WHERE source = 'CASH_COMMISSION'` (`ldg_dues_item_cash_commission_booking_key`; one E8 / E9 dues item per booking) (OP-31); §8.1 — new append table `cur_exception_report` (`id`, `created_at`, `delivery_id` FK, `cause` CHECK `LOSS_REPORTED, DAMAGE_REPORTED`, `description_enc`, `reported_by_user_id` FK → `idn_user`; indexes `(delivery_id, created_at)`, `(reported_by_user_id)`; append-only) holding the traveler's exception description (OP-18); §2 personal-data map, §9.1 FK row and §10 retention to match; §6.1 — `pay_person_fy_gross` amount E, FY in IST, rank 17.5 (OP-6) |
| **1.21** | 1 Jan 2027 | **APPROVED by the product owner with the P6-04 pull request** (custody specification §7.1; migration `20270101140000_pending_reports`): §8.2 — `bkg_pending_report` partial UNIQUE `bkg_pending_report_pending_key (booking_id, type) WHERE status = 'PENDING'`. No column change (`cur_handover_stage.report_pending_at` since v1.19, OP-11) |
| **1.22** | 1 Jan 2027 | **APPROVED by the product owner with the P6-09a pull request** (custody specification §13; migration `20270101180000_delivery_monitor_indexes`): §8.1 `cur_handover_stage` indexes `(window_starts_at)` (the monitor's `today` view) and partial `(sync_due_at) WHERE verified_at IS NULL` (pending sync, claims, lockouts; the sweeper's index excludes alerted rounds). No table or column change |

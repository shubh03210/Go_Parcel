# GoParcel — Module Specification: `access` (identity, profile, KYC)

| | |
|---|---|
| Version | **1.15 — APPROVED** by the product owner with the P6-03 pull request (custody specification OP-4): §10 note — marketplace's pickup account check reads `idn_v_user_status` and `kyc_v_kyc_status`; a traveler whose only open reason is `DUES` may pick up bookings confirmed before `dues_restricted_since`. v1.14 archived unchanged at `docs/archive/modules/access_v1.14.md` |
| Status | Approved; in force from `docs/approved/modules/`. OP-1 … OP-24 (§18) accepted as recommended; changes they make to other approved documents are written in the pull requests of the tasks that need them (architecture §19) |
| Date | 1 Jan 2027 |
| Covers | Implementation Plan v1.4 tasks **P2-01, P2-03, P2-04, P2-05, P2-06, P2-07, P2-08, P2-08a**, and the backend side of **P2-10** (endpoints the screens call) and **P2-12** (tests) |
| Sources | PRD v2.5 §3.1, §3.2, §3.4, §3.5, AUTH-001 … AUTH-006, USER-001 … USER-003, KYC-001 … KYC-004, PRIV-001, PRIV-003, ADMIN-001, ADMIN-003, admin common acceptance criteria (§4.18), BR-01, BR-16, BR-18 … BR-21, BR-33, BR-41, NFR-PERF-04, NFR-SEC-02/05, NFR-PRIV-02, Appendix A (`CFG-OTP-*`, `CFG-SESSION-*`, `CFG-STAFF-SESSION-IDLE`, `CFG-MIN-AGE`, `CFG-KYC-*`, `CFG-RECYCLED-NUMBER-DAYS`, `CFG-DELETION-GRACE-DAYS`, `CFG-PAYOUT-HOLD-AFTER-PHONE-CHANGE`), PD-02, PD-13, PD-26, PD-42, PD-45, PD-56, PD-58, PD-59, R-08; Architecture v1.6 §4 (AD-06), §6.1, §6.3, §6.4, §7.1, §7.2, §7.4, §7.5, §8.1, §8.12, §8.13, §9.1, §9.2, §9.4, §9.5, §10.1–§10.4, §10.7, §11.3, §11.4, §11.7, §13.4, §16 step 2, AD-31, AD-38; Database Schema v1.3 §1.2, §1.3, §1.3a, §2, §3.1–§3.3, §3.5, §5.1–§5.9, §8.4, §9, §10, §11, §12; App Flow v1.2 §0.1, §2.2, §2.4, §3.1–§3.3, §8, §9, §10, §11; Implementation Plan v1.4 §2, P2, §5, §10; TRD §3.5; Decision record `GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0; platform specification v1.4; code read for exact names: `packages/contracts/src/{errors,events,config,permissions,actors,rate-limits,phone,crypto,switches}.ts`, `apps/api/src/platform/{authz,approvals}/` |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents (architecture §19 step 1). Where an approved document already says something, this spec cites it and does not repeat the rule.
- Anything that would **change** an approved document is not decided here. It is listed in **§18 Open points**, each with a recommendation. Accepted points are written into the named document in the same pull request as the code that needs them (architecture §19 steps 3–4).
- "access" = `apps/api/src/modules/access/`, layer L1. It may call only `platform` (arch §6.3). Higher modules learn about access changes only through access events (arch §6.3, §7.5).
- Names in `code` that are states, errors, events, config keys, switch keys or staff commands are defined **only** in `packages/contracts` (architecture §19 step 4). A ✓ marks a name that already appears in an approved document; every other name is **new** and is listed in §15.
- Every mutation uses the kernel `idempotency` (platform spec §4) unless §11 lists it as exempt. Every staff command uses kernel `audit` and `authz` (platform spec §7.3, §7.4). "Kernel" sections are cited, not restated.
- **PD-59 / AD-38 applies throughout:** every OTP purpose goes by WhatsApp. There is no SMS channel and no `SWITCH-OTP-FORCE-SMS`.

---

## 1. Scope

### 1.1 In scope (P2)

| Area | Plan task | Delivered in P2 |
|---|---|---|
| Access tables, state-event tables and read views (§2) | P2-01 | Full |
| OTP request and verify (§4) | P2-03 | Full for `LOGIN`, `RECOVERY`, `PHONE_CHANGE`, `STAFF_LOGIN`. The contract `access.otp.*` for `BENEFICIARY_CHANGE`, `DELETION`, `CODE_REGEN` is built here; those purposes are switched on by the tasks that use them (P5, P9-06, P6) |
| Sessions, tokens, `ActorResolver` (§5) | P2-04 | Full |
| Staff login with OTP + TOTP, `adm_pending_approval`, first senior administrators, role grants (§6) | P2-05 | Full backend. Console screens other than `/admin/login` are P9-07 |
| Profile, preferences, consents, re-consent (§7) | P2-06 | Full |
| KYC with the stub adapter, KYC states, resume after KYC, `access.requireReverify` (§8) | P2-07 | Full with the stub. The real provider adapter and the KYC-002 review backend are later (§1.2) |
| Recovery, recycled numbers, phone change, suspend (§9) | P2-08 | Full |
| Restriction model, `GET /me` `restrictionReasons[]` (§10) | P2-08a | Full commands and contracts. Staff endpoints for them are backoffice (P8-04a, P9-07b) |
| Endpoints the P2-10 screens call (§11) | P2-10 [BE side] | Full |
| P2-12 tests (§17) | P2-12 | Full |

### 1.2 Out of scope here

| Item | Where it is built |
|---|---|
| `platform/messaging` (WhatsApp adapter, console adapter, alpha allow-list, send budgets per prefix and global, circuit breaker, delivery-report webhook, messaging incident) | platform specification §14 (P2-02). Access only calls the port (§4.5) |
| Notification core, templates, the notifications that access events cause | comms specification (P2-09) |
| Account deletion and cancel deletion (`POST`/`DELETE /me/deletion`, `access.markPendingDeletion`, the PENDING_DELETION guard), `GET /me/export`, anonymisation | P9-06 (Plan §10); the states and columns are created now |
| KYC-002 manual review backend (approve, reject, ask to resubmit) | P3-10a |
| KYC-004 beneficiary validation, payout holds | money (P5, P8). Access provides `phone_changed_at`, `beneficiary_changed_at` and the `BENEFICIARY_CHANGE` OTP and re-match contract |
| KYC-005 car documents | network (P3) |
| Real KYC provider adapter, its webhook and the "attempt queued and retried" behaviour of KYC-001 | Before Stage P (see **OP-17**) |
| Staff endpoints for restrict, suspend, lift restriction, reinstate, reveal, user search | backoffice (P8-04a, P9-07b). Access provides the commands (§10, §9.5) |
| Restriction cascade, resume publish | marketplace (P4-07) |
| Purge of `idn_otp_challenge` (30 days) and `idn_session` (90 days) | `backoffice.retention` calling access `purgeExpired` (P9, arch §11.7) |
| Screens | P2-10, P2-11 (frontend) |

### 1.3 Dependencies inside P2

| Needs | From | Used for |
|---|---|---|
| Messaging port: send one OTP by WhatsApp; delivery reports as a platform event | platform §14 (P2-02) | §4.5 |
| `ntf_*` consumer that turns access events into notifications | comms (P2-09) | "KYC result", "account restricted / suspended" (App Flow §10) |
| `adm_pending_approval` and an `ApprovalStore` on it | backoffice code, created early in P2-05 (Plan §10) | §6.6 |

---

## 2. Database (P2-01, P2-05)

### 2.1 Tables

Columns and constraints are **exactly** schema §5.1–§5.9 and §8.4. This section adds **types, NULL rules, defaults, indexes and checks** only. "std" and "append" are as schema §1.2. Every FK column is indexed (schema §1.3a).

| Table | Columns (beyond std/append), with types | Indexes and constraints added here |
|---|---|---|
| `idn_user` (std) | `phone_enc bytea NULL`, `phone_hmac bytea NULL`, `phone_last4 text NULL`, `status text NOT NULL`, `status_reason text NULL`, `last_seen_at`, `phone_changed_at`, `beneficiary_changed_at`, `deletion_requested_at`, `deletion_due_at`, `deleted_at`, `phone_released_at` (all `timestamptz NULL`) | Partial UNIQUE `(phone_hmac) WHERE status <> 'DELETED'` (schema); CHECK `status IN ('ACTIVE','RESTRICTED','SUSPENDED','PENDING_DELETION','DELETED')`; CHECK `(deletion_requested_at IS NULL) = (deletion_due_at IS NULL)`; CHECK `phone_hmac IS NOT NULL OR phone_released_at IS NOT NULL OR status = 'DELETED'` |
| `idn_restriction` (std) | `user_id uuid NOT NULL` FK, `reason text NOT NULL`, `opened_at timestamptz NOT NULL`, `opened_by_actor_type text NOT NULL`, `opened_by_actor_id uuid NULL`, `note text NULL`, `lifted_at timestamptz NULL`, `lifted_by_actor_type text NULL`, `lifted_by_actor_id uuid NULL` | Partial UNIQUE `(user_id, reason) WHERE lifted_at IS NULL` (schema); CHECKs on `reason` and both actor types (schema); CHECK `(lifted_at IS NULL) = (lifted_by_actor_type IS NULL)`; CHECK `opened_by_actor_type <> 'STAFF' OR opened_by_actor_id IS NOT NULL` (same for lifted); CHECK `reason <> 'DUES' OR (opened_by_actor_type = 'SYSTEM' AND COALESCE(lifted_by_actor_type, 'SYSTEM') = 'SYSTEM')` — `DUES` is system-only in the database too (PD-58) |
| `usr_profile` (std) | `user_id uuid PK` FK, `display_first_name text NULL` (**OP-6**), `last_name_initial text NULL`, `language text NOT NULL DEFAULT 'en'`, `email_enc bytea NULL`, `email_hmac bytea NULL`, `email_verified_at timestamptz NULL`, `emergency_contact_name_enc bytea NULL`, `emergency_contact_phone_enc bytea NULL`, `whatsapp_opt_in boolean NOT NULL DEFAULT false`, `whatsapp_opt_in_at timestamptz NULL`, `whatsapp_opt_in_version text NULL`, `marketing_opt_in boolean NOT NULL DEFAULT false` | CHECK `language IN ('en','hi')`; CHECK `display_first_name IS NULL OR char_length(display_first_name) BETWEEN 2 AND 40`; index `(email_hmac)` |
| `idn_sensitive_access` (append) | `user_id uuid NOT NULL` FK, `kind text NOT NULL`, `field text NOT NULL`, `viewer_actor_type text NOT NULL`, `viewer_actor_id uuid NULL`, `purpose text NOT NULL` | CHECK `kind IN ('CONTACT_DECRYPT','STAFF_REVEAL')`; index `(user_id, created_at)` |
| `usr_consent` (append) | `user_id uuid NOT NULL` FK, `kind text NOT NULL`, `version text NOT NULL`, `accepted boolean NOT NULL`, `ip_hmac bytea NULL` | CHECK `kind IN ('TERMS','PRIVACY','WHATSAPP','KYC_PURPOSE','MARKETING')`; index `(user_id, kind, created_at)` |
| `usr_saved_recipient` (std) | `user_id uuid NOT NULL` FK, `name_enc bytea NOT NULL`, `phone_enc bytea NOT NULL`, `phone_hmac bytea NOT NULL`, `last_used_at timestamptz NULL` | index `(phone_hmac)`. Written by the shipments flow through an access contract once a saved-recipient picker exists (not in P3; shipments specification OP-14, v1.8); until then only cleared (§9.2, **OP-7**) |
| `idn_otp_challenge` (std) | `phone_hmac bytea NOT NULL`, `purpose text NOT NULL`, `channel text NOT NULL DEFAULT 'WHATSAPP'`, `code_hmac bytea NOT NULL`, `expires_at timestamptz NOT NULL`, `attempts smallint NOT NULL DEFAULT 0`, `max_attempts smallint NOT NULL`, `consumed_at`, `locked_at`, `superseded_at` (`timestamptz NULL`), `ip_hmac bytea NULL`, `device_hash bytea NULL`, `user_id uuid NULL` FK, `context_ref text NULL` | Partial UNIQUE `(phone_hmac, purpose) WHERE consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL` (schema); CHECK on `purpose` and `channel` (schema); CHECK `attempts BETWEEN 0 AND max_attempts`; CHECK `num_nonnulls(consumed_at, locked_at, superseded_at) <= 1`; index `(expires_at)` for the purge. Delivery columns: **OP-5** |
| `idn_session` (std) | `subject_type text NOT NULL`, `user_id uuid NULL` FK, `staff_user_id uuid NULL` FK, `family_id uuid NOT NULL`, `parent_session_id uuid NULL` FK → `idn_session` ON DELETE SET NULL, `refresh_token_hmac bytea NOT NULL`, `idle_expires_at timestamptz NOT NULL`, `absolute_expires_at timestamptz NOT NULL`, `last_used_at`, `rotated_at`, `revoked_at` (`timestamptz NULL`), `revoke_reason text NULL`, `device_label text NULL`, `user_agent_hash bytea NULL`, `ip_hmac bytea NULL` | UNIQUE `(refresh_token_hmac)`; indexes `(user_id) WHERE revoked_at IS NULL`, `(family_id)` (schema); index `(staff_user_id) WHERE revoked_at IS NULL`; CHECK `subject_type IN ('USER','STAFF')`; CHECK `(subject_type = 'USER') = (user_id IS NOT NULL) AND (subject_type = 'STAFF') = (staff_user_id IS NOT NULL)`; CHECK `(revoked_at IS NULL) = (revoke_reason IS NULL)`; CHECK `revoke_reason IN ('LOGOUT','LOGOUT_ALL','REUSE','SUSPENDED','PHONE_CHANGE','RECOVERY','ADMIN')` |
| `idn_staff_user` (std) | `name text NOT NULL`, `phone_enc bytea NOT NULL`, `phone_hmac bytea NOT NULL`, `email_enc bytea NULL`, `totp_secret_enc bytea NULL`, `totp_enrolled_at timestamptz NULL`, `totp_last_step bigint NULL`, `status text NOT NULL DEFAULT 'ACTIVE'`, `last_login_at timestamptz NULL` | UNIQUE `(phone_hmac)` (schema); CHECK `status IN ('ACTIVE','DISABLED')`; CHECK `(totp_enrolled_at IS NULL) OR (totp_secret_enc IS NOT NULL)` |
| `idn_staff_role_grant` (std) | `staff_user_id uuid NOT NULL` FK, `role text NOT NULL`, `granted_by uuid NULL`, `approved_by uuid NULL` (FK → `idn_staff_user`), `approval_id uuid NULL` (no FK, schema §9.2), `granted_at timestamptz NOT NULL`, `revoked_at timestamptz NULL`, `revoked_by uuid NULL` | Partial UNIQUE `(staff_user_id, role) WHERE revoked_at IS NULL` (schema); CHECK `role IN ('SUPPORT','OPS','FINANCE','SENIOR_ADMIN')`; CHECK `granted_by IS NULL OR granted_by <> approved_by`; NULL grantor only for the seed (**OP-14**) |
| `kyc_record` (std) | `user_id uuid NOT NULL` FK UNIQUE, `status text NOT NULL DEFAULT 'NOT_STARTED'`, `method text NULL`, `legal_name_enc bytea NULL`, `dob_enc bytea NULL`, `doc_type text NULL`, `doc_last4 text NULL`, `provider text NULL`, `provider_ref text NULL`, `face_score_bp integer NULL`, `dedup_key_hmac bytea NULL`, `pan_enc bytea NULL`, `pan_last4 text NULL`, `retries_used smallint NOT NULL DEFAULT 0`, `outcome_reason text NULL`, `decided_by_staff_id uuid NULL` FK, `verified_at timestamptz NULL`, `reverify_requested_at timestamptz NULL` | CHECKs on `status`, `method` (schema); partial UNIQUE `(dedup_key_hmac) WHERE status = 'VERIFIED'` (schema); CHECK `face_score_bp BETWEEN 0 AND 10000`; CHECK `retries_used >= 0`; CHECK `doc_last4 IS NULL OR doc_last4 ~ '^[0-9A-Z]{4}$'` |
| `kyc_attempt` (std) | `kyc_record_id uuid NOT NULL` FK, `purpose text NOT NULL`, `context_ref text NULL`, `provider_session_ref text NULL`, `status text NOT NULL DEFAULT 'STARTED'`, `face_score_bp integer NULL`, `failure_reason text NULL`, `completed_at timestamptz NULL` | CHECKs on `purpose`, `status` (schema); index `(kyc_record_id, created_at)`; UNIQUE `(provider_session_ref)` where not NULL (provider callbacks find the attempt) |
| `kyc_face_reference` (std) | `kyc_record_id uuid NOT NULL` FK UNIQUE, `kind text NOT NULL`, `provider_template_ref text NULL`, `image_object_key text NULL`, `retained_until timestamptz NULL` | CHECK on `kind` (schema); CHECK `(kind = 'PROVIDER_TEMPLATE') = (provider_template_ref IS NOT NULL)`; CHECK `(kind = 'ENCRYPTED_IMAGE') = (image_object_key IS NOT NULL)` |
| `kyc_dedup_signal` (append) | `kyc_record_id uuid NOT NULL` FK, `signal_type text NOT NULL`, `signal_hmac bytea NOT NULL`, `matched_kyc_record_id uuid NULL` FK | CHECK on `signal_type` (schema); index `(signal_type, signal_hmac)` (lookup of earlier signals) |
| `idn_state_event`, `kyc_state_event` (append) | As schema §1.3: `aggregate_type`, `aggregate_id`, `from_status NULL`, `to_status`, `cause`, `actor_type`, `actor_id NULL`, `request_id` (all `text` except ids `uuid`) | index `(aggregate_id, created_at)` |
| `adm_pending_approval` (std; **backoffice-owned**, created here, Plan P2-05) | `command text NOT NULL`, `payload jsonb NOT NULL`, `reason text NOT NULL`, `proposed_by_staff_id uuid NOT NULL` FK, `status text NOT NULL DEFAULT 'PENDING'`, `expires_at timestamptz NOT NULL`, `decided_by_staff_id uuid NULL` FK, `decided_at timestamptz NULL`, `executed_at timestamptz NULL` | CHECK `decided_by_staff_id <> proposed_by_staff_id` (schema); CHECK `status IN ('PENDING','APPROVED','REJECTED','EXPIRED')`; index `(status, created_at)` |

Every user-facing timestamp column above is written with the injected `now` (platform spec §3.2).

**Encryption contexts** (platform spec §7.1): AAD `"<table>.<column>:<rowId>"` for every `*_enc`. Blind indexes: `phone_hmac` = `blindIndex(PHONE, E.164)` (one shared key, schema §1.3a); `email_hmac` = `EMAIL`; `dedup_key_hmac` and `signal_hmac` = `DOCUMENT`; `ip_hmac`, `device_hash` = `RATE_LIMIT`; `refresh_token_hmac` = new kind `SESSION` (**OP-8**); `code_hmac` = `crypto.otpHash(code, challengeId)`; `user_agent_hash` = SHA-256 of the header.

**Rows created with an account** (schema §3.1 diagram): `idn_user` (ACTIVE), `usr_profile` (defaults; name NULL, **OP-6**), `kyc_record` (NOT_STARTED), `usr_consent` rows for `TERMS` and `PRIVACY`, one `idn_state_event` (`NULL → ACTIVE`, cause `SIGN_UP`).

### 2.2 Grants, registry, append-only

- Grants follow platform spec §2.2 (checked by T-DB-03). Append-only: `idn_sensitive_access`, `usr_consent`, `kyc_dedup_signal`, `idn_state_event`, `kyc_state_event` get the `app.plt_reject_change()` trigger.
- Exception asked in **OP-7**: `DELETE` on `usr_saved_recipient` for `api_rw` (schema §3.5 says the rows are deleted).
- Every partial index, CHECK and trigger above is a `raw-objects.yaml` entry (platform spec §2.4).

### 2.3 Read views (schema §11)

| View | Columns | Used by |
|---|---|---|
| `idn_v_user_status` | `user_id`, `status`, `status_reason`, `open_reasons text[]` (open `idn_restriction` reasons), `phone_changed_at`, `beneficiary_changed_at`, `dues_restricted_since` (`opened_at` of the open `DUES` restriction, else NULL; v1.12, money specification OP-18) | matching and guards (P3+), money payout run (arch §8.1), money traveler write-off candidates (`CFG-WRITEOFF-AFTER-DAYS` after the hard block, P5-07) |
| `kyc_v_kyc_status` | `user_id`, `kyc_status`, `verified_at`, `reverify_requested_at` | accept transaction, pickup block, publish (P3+) |

Ids and non-personal facts only (schema §11).

### 2.4 Lock order

Access flows follow arch §7.2 rank 1: `idn_user` (FOR UPDATE in status changes, FOR SHARE for eligibility), then its `idn_restriction` rows. Tables that access also locks but arch §7.2 does not rank are asked in **OP-4**:

| Flow | Locks, in order |
|---|---|
| Restrict / lift / suspend / reinstate | user(update) → idn_restriction (arch §7.2) → idn_session (bulk revoke on suspend) |
| `requireReverify`, KYC result, KYC re-match success | user(update) → kyc_record |
| Phone change / recovery success | user(update) → kyc_record(share) → idn_session (bulk revoke) |
| Recycled no-KYC reset | user(update) → usr_profile → usr_saved_recipient |
| Profile edit, re-consent (`PATCH /me`, v1.3) | user(share) → kyc_record(share) → usr_profile(update). The KYC result takes kyc_record FOR UPDATE, so a name edit and the name from the legal name never interleave |
| Preferences edit (`PATCH /me/preferences`, v1.3) | user(share) → usr_profile(update) |
| Role grant / revoke (approval execution) | approval(0) → idn_staff_user → idn_staff_role_grant → idn_session (revoke on role removal). Arch §7.2 (v1.9) ranks the staff rows 0.5, and (v1.10) rank 1 as OP-4: `idn_user` → `idn_restriction` → `kyc_record` → `usr_profile` → `usr_saved_recipient`; staff sign-in and TOTP enrolment lock `idn_staff_user` only |
| OTP verify, refresh rotation | no explicit lock: one conditional `UPDATE … RETURNING` each (arch §8.1, schema §3.2) |

### 2.5 Orphan checks (platform spec §5.7)

Registered by P2-05, because it creates `adm_pending_approval` and `idn_staff_user`: `idn_staff_role_grant.approval_id`, `plt_switch.approval_id` → `adm_pending_approval`; `plt_switch.changed_by_staff_id`, `plt_switch_change.changed_by_staff_id`, `plt_switch_change.approval_id`, `plt_messaging_incident.closed_by` (and `opened_by` when not `SYSTEM`) → `idn_staff_user` / `adm_pending_approval` (schema §9.2).

---

## 3. State machines

The transition tables live in `packages/contracts` (arch §7.1). Each transition is a conditional update, writes its state-event row and emits its event in the same transaction.

### 3.1 Account (`idn_user.status`) — arch §7.1, PRD §3.2

| From | To | Trigger | Built | Event |
|---|---|---|---|---|
| — | ACTIVE | First OTP login (`SIGN_UP`) | P2-03 | — |
| ACTIVE | RESTRICTED | `access.restrict` opens the first open row | P2-08a | `access.user.restricted` ✓ |
| RESTRICTED | ACTIVE | `access.liftRestriction` closes the last open row | P2-08a | `access.user.reinstated` ✓ |
| ACTIVE / RESTRICTED | SUSPENDED | `access.suspend` (staff) | P2-08 | `access.user.suspended` ✓ |
| SUSPENDED | ACTIVE / RESTRICTED | `access.reinstate` ✋ (SA); RESTRICTED if rows are open | P2-08a | `access.user.reinstated` ✓ |
| ACTIVE / RESTRICTED ↔ PENDING_DELETION → DELETED | — | Deletion, cancel deletion, anonymisation | P9-06 | — |

Rules (arch §7.1, §8.1): RESTRICTED holds exactly while a row is open and the user is not SUSPENDED, PENDING_DELETION or DELETED. Opening or lifting a row while SUSPENDED or PENDING_DELETION changes only the rows. `status_reason` = reason of the oldest open row while RESTRICTED; the suspension reason code while SUSPENDED (**OP-23**); NULL while ACTIVE.

### 3.2 Restriction row (`idn_restriction`) — arch §7.1 "Other state machines"

open (`lifted_at` NULL) → lifted. Never reopened. Who may open and lift each reason (arch §8.1, PRD §3.5):

| Reason | Opened by | Lifted by |
|---|---|---|
| `DUES` | SYSTEM only (`money.dues-policy`) | SYSTEM only. Staff → `RESTRICTION_NOT_LIFTABLE` (new, §12) |
| `RELIABILITY` | SYSTEM (marketplace threshold) | STAFF (`RELIABILITY_REVIEW` decision, or lift restriction ⚠) |
| `RISK` | SYSTEM (trust rules) or STAFF (risk action) | STAFF (lift restriction ⚠) |
| `STAFF` | STAFF | STAFF (lift restriction ⚠) |

### 3.3 OTP challenge (`idn_otp_challenge`)

| State (derived) | Columns | Next |
|---|---|---|
| OPEN | all three NULL, `expires_at > now` | CONSUMED, LOCKED, SUPERSEDED, EXPIRED |
| CONSUMED | `consumed_at` set | terminal |
| LOCKED | `locked_at` set (`attempts = max_attempts`) | terminal |
| SUPERSEDED | `superseded_at` set (a newer challenge for the same `(phone_hmac, purpose)`, AUTH-001) | terminal |
| EXPIRED | `expires_at <= now`, none set | terminal (no write) |

No state-event table (schema §1.3 lists none for challenges).

### 3.4 Session (`idn_session`)

ACTIVE (`rotated_at`, `revoked_at` NULL, before both expiries) → ROTATED (`rotated_at` set; its child is the new ACTIVE row) or REVOKED (`revoked_at` + `revoke_reason`) or EXPIRED (derived from `idle_expires_at` / `absolute_expires_at`). Presenting a ROTATED token = reuse → the whole family REVOKED with `REUSE` (schema §3.2).

### 3.5 KYC record (`kyc_record.status`) — PRD KYC-001, KYC-003; arch §8.12

| From | To | Trigger | Built | Event |
|---|---|---|---|---|
| NOT_STARTED, REJECTED (retries left), REVERIFY_REQUIRED | PENDING | `POST /kyc/sessions` | P2-07 | — |
| PENDING | PENDING | New session after an abandoned or errored attempt (no state change, new `kyc_attempt`) | P2-07 | — |
| PENDING | VERIFIED | Auto-pass: checks pass, name readable, age ≥ `CFG-MIN-AGE`, no duplicate | P2-07 | `access.kyc.verified` ✓ |
| PENDING | IN_REVIEW | Inconclusive, name unreadable, or duplicate identity | P2-07 | `access.kyc.in_review` (new) |
| PENDING | REJECTED | Failed check; `retries_used + 1` | P2-07 | `access.kyc.rejected` (new) |
| IN_REVIEW | VERIFIED / REJECTED | KYC-002 manual decision | P3-10a | as above |
| VERIFIED | REVERIFY_REQUIRED | `access.requireReverify` (KYC-003). Not on a phone change (PD-45) | P2-07 | `access.kyc.reverify_required` ✓ |

REJECTED with no retries left is terminal for self-service; support or ops handle it (KYC-002). Under-age and unreadable-name outcomes: **OP-17**.

**Manual decisions (v1.9, backoffice specification OP-10).** A staff reject counts one retry, and `DUPLICATE_IDENTITY` or `SUSPECTED_FRAUD` use every retry (no self-service retry); a staff request for resubmission → REJECTED with `outcome_reason = 'RESUBMISSION_REQUESTED'` and no retry counted, so `POST /kyc/sessions` is allowed again. Both emit `access.kyc.rejected`; approve emits `access.kyc.verified` (§8.7).

### 3.6 KYC attempt (`kyc_attempt.status`)

STARTED → SUBMITTED → PASSED | INCONCLUSIVE | FAILED; any non-final → ERROR (provider error or abandoned when a new attempt starts). One row per session, purpose `KYC` or a re-match purpose (schema §5.9).

### 3.7 Staff role grant and approval

Grant: active (`revoked_at` NULL) → revoked. Approval (`adm_pending_approval`): PENDING → APPROVED (+ `executed_at`) | REJECTED | EXPIRED. Status changes are audited in `plt_audit_log` (schema §1.3).

---

## 4. OTP (P2-03)

### 4.1 Request

1. Validate and normalise the number with `normalizePhoneE164` (contracts `phone.ts`; India only).
2. Rate limits (§4.6), each in its own short transaction (platform spec §7.5). A hit → `429 RATE_LIMITED`, no code, the same body for every number (AUTH-001).
3. Resend cooldown: if the open challenge for `(phone_hmac, purpose)` was created less than `CFG-OTP-RESEND-COOLDOWN` ago → `429 RATE_LIMITED` with `Retry-After`.
4. One transaction: `UPDATE … SET superseded_at = :now` on the open challenge for `(phone_hmac, purpose)`; `INSERT` the new one with `code_hmac = otpHash(randomCode(6), id)`, `expires_at = now + CFG-OTP-TTL`, `max_attempts = CFG-OTP-MAX-ATTEMPTS`, `ip_hmac`, `device_hash`, `user_id`, `context_ref`. A unique violation (two requests at once) retries the transaction once. A login OTP never supersedes another purpose's challenge (arch §11.4).
5. **After commit**, send through the messaging port (§4.5). The plain code exists only in memory between steps 4 and 5; it is never logged, stored or put in an event.
6. Respond `200 { challengeId, expiresAt, resendAfterSeconds }`.

**Same response for known and unknown numbers (AUTH-001, arch §8.1).** For `LOGIN` every number gets a challenge and a code (sign-up and login are one flow), so the work is identical. The handler also pads to a constant minimum duration `OTP_REQUEST_MIN_MS` (new constant, 600 ms [PROPOSED]). For `STAFF_LOGIN` an unknown or DISABLED staff number gets the same body with a random `challengeId`, no row and no send, and the same padding.

### 4.2 Verify

One statement (arch §8.1, schema §3.1):

```sql
UPDATE idn_otp_challenge
   SET consumed_at = $now, updated_at = $now, version = version + 1
 WHERE id = $id AND purpose = ANY($purposes)
   AND consumed_at IS NULL AND locked_at IS NULL AND superseded_at IS NULL
   AND attempts < max_attempts AND expires_at > $now AND code_hmac = $codeHmac
RETURNING id, phone_hmac, purpose, user_id, context_ref;
```

No row → one read of the challenge decides the error: not found or superseded → `OTP_INVALID` ✓; expired → `OTP_EXPIRED` ✓; consumed → `OTP_ALREADY_USED` (new; AUTH-002 "code already used"); locked → `OTP_LOCKED` (new); otherwise a wrong code → an **after-rollback hook** (platform spec §4.2) runs `attempts = attempts + 1` and `locked_at = :now` when it reaches `max_attempts`, then `OTP_INVALID` with safe extra `{ attemptsLeft }` (or `OTP_LOCKED` at the limit). The hook runs even though the route is idempotency-exempt: the kernel's savepoint is used the same way (schema §1.3a).

Purposes accepted by each verify path: `POST /auth/otp/verify` → `LOGIN`, `RECOVERY`, `PHONE_CHANGE`; `POST /admin/auth/verify` → `STAFF_LOGIN`; `access.otp.consume` (contract) → `BENEFICIARY_CHANGE`, `DELETION`, `CODE_REGEN`, which must also match the caller's `userId` and `context_ref`.

### 4.3 Result of a `LOGIN` verify

| Case | Result |
|---|---|
| No account for `phone_hmac` | Create the account rows (§2.1) with the consent versions sent in the request; session → `{ result: 'SESSION', isNew: true }` |
| Account inactive longer than `CFG-RECYCLED-NUMBER-DAYS` (`COALESCE(last_seen_at, created_at)`), with a `kyc_face_reference` | No session. `{ result: 'SELFIE_REQUIRED', stepToken }` (§9.1) |
| Same, no KYC on file | PD-42 reset (§9.2) in the same transaction, then session with `needsProfile: true` |
| SUSPENDED | Session; the status guard limits it (§11.3, AUTH-002) |
| PENDING_DELETION | Session limited by the P9-06 guard. Until P9-06 no account can be in this state |
| Otherwise | Session `{ result: 'SESSION', isNew: false }` |

A session response also carries `needsProfile` (`display_first_name` NULL) and `reconsent` (kinds whose accepted version is older than the current minimum, §7.3) so the client can route (App Flow §3.1).

**Phone in the verify request (v1.1).** The challenge stores only `phone_hmac`, but a new account needs `phone_enc` and `phone_last4`. The verify request therefore carries the number again (`phone`, as entered on `/login`); it is normalised like §4.1 and its `blindIndex(PHONE, …)` must equal the consumed challenge's `phone_hmac`. A mismatch → `OTP_INVALID`; the consume is rolled back and the attempt is not counted (the code was right; only the number differs). The number is used to write `phone_enc` (AAD `idn_user.phone_enc:<id>`) and `phone_last4` for a new account and is otherwise discarded.

### 4.4 Purposes

| Purpose | Requested by | Sent to | `user_id` | `context_ref` | Built |
|---|---|---|---|---|---|
| `LOGIN` | `POST /auth/otp` (public) | the number entered | NULL | NULL | P2-03 |
| `STAFF_LOGIN` | `POST /admin/auth/otp` (public, admin host) | the staff number | NULL | `staff:<id>` | P2-05 |
| `RECOVERY` | `POST /auth/phone-change` logged out | the **new** number | the old account, or NULL if not found (**OP-10**) | `new_phone_hmac:<hex>` | P2-08 |
| `PHONE_CHANGE` | `POST /auth/phone-change` logged in | the **new** number | the caller | `new_phone_hmac:<hex>` | P2-08 |
| `BENEFICIARY_CHANGE` | money, through `access.otp.issue` | the user's own number | the user | `beneficiary:<id>` | contract P2-03, used P5 |
| `DELETION` | backoffice privacy, through `access.otp.issue` | the user's own number | the user | NULL | contract P2-03, used P9-06 |
| `CODE_REGEN` | custody, through `access.otp.issue` | the user's own number | the user | `delivery:<id>:<stage>` | contract P2-03, used P6 |

### 4.5 Sending and delivery reports (PD-59, AD-38)

- Access calls `messaging.sendAuthCode({ to, code, language, subject: { type: 'idn_otp_challenge', id: challengeId } })` (platform spec §14.2), with `language` = `usr_profile.language`, or the `language` of the request for a new number. The port uses the WhatsApp authentication template. There is **no fallback channel** and no re-route.
- **Result** (`SendResult`, platform spec §14.2):
  - `ok: true` → nothing to record (the dispatch row keeps the times);
  - `SUPPRESSED_ALPHA` → treated as sent (alpha allow-list, platform §14.5; the response is the same anyway);
  - `BUDGET_EXHAUSTED`, `CIRCUIT_OPEN`, `PROVIDER`, `CONFIGURATION`, `RECIPIENT` → the challenge stays open (the user may resend after the cooldown, AUTH-001), `delivery_failed_at` is set on the challenge (**OP-5**) and the metric `otp.send_failed` (dimensions purpose, failure) is counted. `LOGIN` and the recovery flows answer `503 OTP_NOT_SENT` (new; App Flow message "We could not send a code right now"). `STAFF_LOGIN` answers as if sent (§4.1).
- **Delivery reports**: handler `access.record-otp-delivery` subscribes to `platform.message.delivery_reported` (platform spec §14.8; layer rule allows it, arch §6.3) and ignores every `subjectType` except `idn_otp_challenge`. On `FAILED` it sets `delivery_failed_at` on the challenge (**OP-5**). A failed report never triggers another send. The send-to-delivery time (NFR-PERF-04 input, P2-12) is the platform metric `messaging.otp_delivery_seconds` (platform spec §14.11); access stores no delivery time.
- While a messaging incident is open (PD-29, R-08), the login screen shows a status message from `GET /api/v1/meta` → `messagingIncident` (platform spec §14.9).

### 4.6 Rate limits and budgets (NFR-SEC-05, arch §8.1, §10.4)

Buckets use kernel `rateLimit.take` (platform spec §7.5); keys contain only ids and `blindIndex(RATE_LIMIT, …)` values. The OTP **send** budgets (number, IP, device, number prefix, global) belong to platform `messaging` (platform spec §14.6, values in its OP-11): step 2 of §4.1 calls `messaging.otpBudget.take({ phone, ipHmac, deviceHash })` once and maps a refusal to `429 RATE_LIMITED`. The other values marked [PROPOSED] are new constants in `packages/contracts/rate-limits.ts` (**OP-11**).

**Device id.** `deviceHash` = `blindIndex(RATE_LIMIT, gp_did)`, where `gp_did` is an `HttpOnly`, `Secure`, `SameSite=Lax` first-party cookie holding 128 random bits, set on the first OTP request when absent. It is also the challenge's `device_hash` (schema §5.5).

| Bucket key | Limit | Applies to |
|---|---|---|
| Per number, IP, device, number prefix (`messaging.otpBudget.take`) | platform spec §14.6 (`CFG-OTP-RATE-LIMIT`; IP 60/h, device 10/h, prefix 200/day) | every OTP request, before the challenge is created |
| Global per day, circuit breaker | platform spec §14.6, §14.7 (inside `sendAuthCode`) | the send |
| `otp-verify:ip:<ip_hmac>` | 30 per 10 min [PROPOSED] | `POST /auth/otp/verify`, `POST /admin/auth/verify` |
| `totp:staff:<staff_user_id>` | 5 per 15 min [PROPOSED] | TOTP checks |
| `refresh:ip:<ip_hmac>` | 120 per hour [PROPOSED] | both refresh routes |
| `selfie:step:<challengeId>` | 3 starts per step token [PROPOSED] | `POST /auth/recovery/selfie` |
| `kyc:user:<userId>` | 10 sessions per day [PROPOSED] | `POST /kyc/sessions` |
| `write:<actor_type>:<actor_id>` | kernel `WRITE_RATE_LIMIT` | every authenticated mutation |

---

## 5. Sessions and tokens (P2-04)

### 5.1 Tokens (arch §8.1, schema §3.1)

| Token | Detail |
|---|---|
| Access JWT | `jose`, EdDSA (Ed25519), header `kid`; claims `sub`, `sid`, `typ` (`user` \| `staff`), `roles` (staff only), `iat`, `exp`; lifetime `ACCESS_TOKEN_TTL_SECONDS` = 600 (new constant; "about 10 min"). Returned in the body; the web app keeps it in memory only |
| Refresh token | 256 random bits, base64url, only in the cookie. Stored as `refresh_token_hmac` (**OP-8**) |
| Step token | Short-lived JWT for the selfie step and staff TOTP enrolment (**OP-9**) |
| Keys | New env vars `JWT_SIGNING_KEYS` (Ed25519 private JWKs with `kid`) and `JWT_ACTIVE_KID`; verification accepts every listed `kid`, signing uses the active one (rotation, arch §10.2). Required outside `local` and `ci` |

Cookies (arch §8.1, §9.4): user `gp_rt` (`HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth/refresh`) on the app host; staff `gp_srt` (`Path=/api/v1/admin/auth/refresh`) on the admin host (**OP-21**). No `Domain` attribute, so each host keeps its own cookie. Logout responses clear the cookie with `Max-Age=0` on its path.

### 5.2 Create, refresh, rotate, reuse (schema §3.2)

- **Create:** new `family_id`; `idle_expires_at = now + CFG-SESSION-IDLE` (staff `CFG-STAFF-SESSION-IDLE`); `absolute_expires_at = now + CFG-SESSION-MAX` (staff: **OP-14**).
- **Refresh:** look up by `refresh_token_hmac`; then
  - valid → one transaction: `UPDATE old SET rotated_at = :now WHERE id = ? AND rotated_at IS NULL AND revoked_at IS NULL`; 1 row → insert the child (same family, `parent_session_id`, same `absolute_expires_at`, new idle expiry), set `last_used_at`, update `idn_user.last_seen_at` if older than one day (§9.2); return a new access token and cookie. For staff, roles are re-read from active grants, and a DISABLED staff user gets `401`.
  - 0 rows, or the token was already rotated → **reuse**: revoke every open row of the family (`REUSE`), emit `access.session.reuse_detected` (new; FRAUD-001 flag in trust, P8), clear the cookie, `401 UNAUTHENTICATED`.
  - revoked or expired → clear the cookie, `401 UNAUTHENTICATED`.
- **Origin check:** refresh is the one cookie-authenticated mutation. Besides `SameSite=Strict` and the path scope, it requires `Origin` (when present) to equal its own host.
- **Two tabs:** the web app serialises refresh across tabs with the Web Locks API (`navigator.locks.request('gp-refresh', …)`), so a second tab uses the rotated cookie instead of reusing the old one (no doc change; client detail).

### 5.3 Logout

- `POST /auth/logout` revokes the current session (`LOGOUT`): every row of its family that is not yet revoked, so the rotated ancestors of the session cannot be replayed into a reuse event after logout (v1.1). `POST /auth/logout-all` revokes every open session of the user (`LOGOUT_ALL`).
- Suspension (`SUSPENDED`), phone change (`PHONE_CHANGE`), recovery (`RECOVERY`) and staff role removal (`ADMIN`) revoke every open session of the subject (AUTH-003, schema §3.2).

### 5.4 `ActorResolver` and the revocation guard

Access implements the kernel port `ActorResolver` (platform spec §7.4):

1. Read `Authorization: Bearer`; verify signature, `kid`, `exp`.
2. **Host isolation (arch §9.4):** a route under `/api/v1/admin/` accepts only `typ = staff`; every other route only `typ = user`. A mismatch resolves to no actor (`401`).
3. **Session check:** users — `idn_session` row by `sid` through a per-process cache of at most 30 s; the cache entry is dropped at once when this process revokes the session. Staff — direct read, no cache (arch §8.1); a staff request also slides `idle_expires_at` (at most once a minute) and refuses an expired idle time.
4. Return `{ type: 'USER' | 'STAFF', id, roles? }` (contracts `Actor`).

The web proxies: the app host forwards `/api/v1/*` except `/api/v1/admin/*`; the admin host forwards only `/api/v1/admin/*` (arch §9.4). T-SEC-02 checks both sides.

### 5.5 CSRF (arch §9.4, TRD §3.5)

Every mutation other than refresh needs the access token in `Authorization`; cookies alone never authenticate a mutation. Tested by T-SEC-01.

---

## 6. Staff (P2-05)

### 6.1 Login (schema §3.3, ADMIN-001, PD-02)

1. `POST /admin/auth/otp { phone }` → OTP `STAFF_LOGIN` to an ACTIVE staff number (§4.1 rules for unknown numbers). The challenge's `context_ref` is `staff:<staffUserId>`. An unknown or DISABLED number takes the same `otp:num` budget and a per-number cooldown bucket with the resend cooldown, so its 429s match a known number's; it gets a random `challengeId` and `expiresAt`, and no row or send. Every response is padded to `OTP_REQUEST_MIN_MS`.
2. `POST /admin/auth/verify { challengeId, code, totp }` — one transaction: consume the OTP (§4.2), then check the TOTP with `otpauth` against the decrypted `totp_secret_enc` (±1 step); refuse a step `<= totp_last_step` (replay); set `totp_last_step`, `last_login_at`; create the staff session. A wrong TOTP rolls back to the savepoint, so the OTP is **not** consumed, and the after-rollback hook counts one OTP attempt; the response is `TOTP_INVALID` (new). Both factors are checked before any session exists.
3. If `totp_enrolled_at` is NULL: the OTP is consumed and the response is `{ result: 'TOTP_ENROLMENT_REQUIRED', stepToken, otpauthUri }` (new secret, stored encrypted, not yet enrolled). `POST /admin/auth/totp-enrolment { stepToken, totp }` confirms the first code, sets `totp_enrolled_at` and creates the session. Window and conditions: **OP-14**.
   - A secret created by the seed (§6.3) is confirmed at verify: an unenrolled staff member who sends `totp` with the OTP and whose stored secret matches is enrolled and signed in at once; without `totp`, a new secret replaces it through step 3.
   - Enrolment (at verify or `totp-enrolment`) is refused with `FORBIDDEN` when the staff member holds no role grant yet, or when more than `TOTP_ENROLMENT_WINDOW_HOURS` (72) have passed since the first grant; the failure is audited with reason `TOTP_ENROLMENT_WINDOW`. The step token's purpose is `TOTP_ENROLMENT`; it is accepted only while the person is ACTIVE and unenrolled and its challenge was consumed for them.
   - An enrolled staff member who sends no `totp` gets `TOTP_INVALID` (one attempt counted). The `totp:staff` bucket is keyed by staff id and taken before the transaction.
   - TOTP parameters (`STAFF_TOTP` in contracts): SHA-1, 6 digits, 30 s, ±1 step, 20-byte secret; issuer `GoParcel`, label `staff-<first 8 characters of the id>` (no name or number in the URI). The secret is encrypted with the context `idn_staff_user.totp_secret_enc:<id>`.
4. Every login, failure and enrolment is written to `plt_audit_log` (actor STAFF or SYSTEM, no personal data).

### 6.2 Staff sessions

Same transport as users, admin host only (arch §8.1). Idle `CFG-STAFF-SESSION-IDLE`; absolute lifetime **OP-14**. No revocation cache. Roles in the JWT are re-read on refresh; a role removal revokes the staff member's sessions (`ADMIN`), so a removed role never outlives one access token.

### 6.3 First senior administrators (P2-05)

A command `pnpm --filter api staff:seed` creates staff users with `SENIOR_ADMIN` grants. It is run by an operator with the runtime credential, reads name and phone from interactive input (never from a file in the repository), refuses to run when an active `SENIOR_ADMIN` already exists, requires **at least two** people (so the two-person rule can work), prints each person's `otpauth` URI once to the operator's terminal, and writes `plt_audit_log` rows with actor `SYSTEM`. Seed grants have `granted_by`, `approved_by`, `approval_id` NULL (**OP-14**). It accepts 2 to 10 Indian mobile numbers, refuses a repeated number, runs in one transaction serialised by an advisory lock, needs an interactive terminal, and audits each person as `STAFF_SEED` with reason `FIRST_SENIOR_ADMINISTRATORS`. The secret is stored unenrolled and confirmed by the person's first sign-in (§6.1), within the enrolment window counted from the seed.

### 6.4 Staff commands owned by access

All names are new (§15). Roles follow PRD §3.5 and App Flow §11.2.

| Command | Roles | Mode | Effect | Endpoint |
|---|---|---|---|---|
| `STAFF_CREATE` | SA | ⚠ AUDITED | Creates an `idn_staff_user` with no roles (**OP-13**) | P2-05 (§11.2) |
| `STAFF_ROLE_GRANT` | SA | ✋ TWO_PERSON | Inserts a grant (`granted_by` = proposer, `approved_by` = approver, `approval_id`) | P2-05 |
| `STAFF_ROLE_REVOKE` | SA | ✋ TWO_PERSON | Sets `revoked_at`, `revoked_by`; revokes the person's sessions | P2-05 |
| `USER_RESTRICT` | OPS, SA | ⚠ | `access.restrict(userId, 'STAFF', staff)` | backoffice P9-07b |
| `USER_SUSPEND` | OPS, SA | ⚠ | `access.suspend` | backoffice P8-04a, P9-07b |
| `USER_LIFT_RESTRICTION` | OPS, SA | ⚠ | `access.liftRestriction(userId, reason ∈ STAFF, RISK, RELIABILITY, staff)` | backoffice P9-07b |
| `USER_REINSTATE` | SA | ✋ | `access.reinstate` | backoffice P9-07b |
| `KYC_REQUIRE_REVERIFY` | OPS, SA | ⚠ | `access.requireReverify` | backoffice P8-04a |

Details of the staff commands (P2-05):

- `reason` is a reason code, `^[A-Z][A-Z0-9_]{2,63}$` (`STAFF_REASON_CODE`), never free text.
- `STAFF_CREATE`: a number already used by a staff account → `STATE_CONFLICT`. Audited with `after { staffUserId, status, roles: [], phoneLast4 }`.
- `STAFF_ROLE_GRANT`: unknown staff → `NOT_FOUND`; DISABLED → `STATE_CONFLICT` (`currentStatus`); a role already held → `STATE_CONFLICT`. Checked again when the approval executes.
- `STAFF_ROLE_REVOKE`: a role not held → `NOT_FOUND`. `revoked_by` is the proposer; the approver is in the audit row. A removal that would leave fewer than two active senior administrators is refused with `STATE_CONFLICT` (`currentStatus: LAST_SENIOR_ADMINS`), at proposal and at execution, so two-person commands always stay possible.
- The audit rows of an executed grant or removal are written by the approver's transaction, actor = approver, with `grantedBy` / `revokedBy` and `approvedBy` in `after`.

`RISK` restrictions opened from the risk queue use trust's own command (P8-04a), which calls `access.restrict(userId, 'RISK', staff)`. The approval action handlers (`STAFF_ROLE_GRANT`, `STAFF_ROLE_REVOKE`, `USER_REINSTATE`) are registered by access with `approvals.register` (platform spec §7.2).

### 6.5 `adm_pending_approval` and the `ApprovalStore` (P2-05)

Backoffice-owned code, created early (Plan §10). It implements the kernel port `ApprovalStore` on the table (§2.1):

| Kernel field | Column |
|---|---|
| `action` | `command` |
| `targetType`, `targetId`, `payload` | `payload` jsonb `{ targetType, targetId, data }` (ids only, schema §8.4 "no PII") |
| `reasonCode` | `reason` |
| `proposedBy` | `proposed_by_staff_id` |
| `expiresAt` | `expires_at` (TTL: **OP-15**) |
| status `PENDING` / `EXECUTED` | `PENDING` / `APPROVED` with `decided_*` and `executed_at` |

`getForUpdate` takes `FOR UPDATE` on the row (rank 0, arch §7.2). An expired PENDING row is set to EXPIRED when read. The approve and reject endpoints: **OP-15**.

Built in P2-05:

- CHECKs beyond the schema's: `status IN ('PENDING','APPROVED','REJECTED','EXPIRED')`; the decision columns are set exactly when the status is APPROVED or REJECTED; `executed_at` is set exactly when the status is APPROVED (execution is in the approving transaction).
- `GET /admin/approvals` (`@StaffSession()`): PENDING, unexpired approvals of the two-person commands the caller's roles may run, oldest first, at most 100 (expired rows are first set to EXPIRED). `POST /admin/approvals/{id}/approve` and `/reject` (`@StaffSession()`; the kernel checks the role of the action and that the decider is not the proposer) → `204`. A refused decider is `FORBIDDEN` with an `AUTHZ_DENIED` audit row; an unknown, expired or decided approval is `NOT_FOUND`.
- Backoffice registers the orphan checks for approval ids (`backoffice.staff-grant-approval`, `backoffice.switch-approval`, `backoffice.switch-change-approval`); access registers those for the kernel's staff ids.

---

## 7. Profile, preferences, consents (P2-06)

### 7.1 Profile (USER-001)

- `PATCH /me` sets `displayFirstName` (2–40 characters), `email`, `emergencyContact { name, phone }`, and `consents[]` (§7.3). Phone values are normalised to E.164 before encryption.
- After KYC is VERIFIED, `display_first_name` and `last_name_initial` come from the legal name (first given name; initial of the last name) and `displayFirstName` is read-only: `VALIDATION_FAILED` with path `displayFirstName`, code `read_only`.
- Email is stored unverified; the "verified by link" step and the profile photo: **OP-19**.
- What others see (first name, last-name initial, "KYC verified") is read through an access contract by the modules that show it.
- **Field rules (v1.3).** Only the fields sent change. Names are trimmed and may not contain control or format characters; `displayFirstName` 2–40 characters (code points, as the CHECK counts), emergency contact name 2–80 (`DISPLAY_FIRST_NAME_LENGTH`, `EMERGENCY_CONTACT_NAME_LENGTH` in contracts). The emergency contact phone is an Indian mobile number (as at login), stored in E.164. Email: a valid address of at most 254 characters, stored trimmed and lower case; `email_hmac` = `blindIndex(EMAIL, …)` of that form; a new address sets `email_verified_at` NULL, the same address changes nothing. `email: null` and `emergencyContact: null` remove them. Encryption contexts: `usr_profile.<column>:<userId>` (the row id is the user id).
- **Read-only name (v1.3).** "After KYC is VERIFIED" means `kyc_record.verified_at` is set, so the name stays read-only while re-verification is required (REVERIFY_REQUIRED, and the PENDING that follows). Sending the current name again is accepted (a settings form may resend it); only a different name is `read_only`. `GET /me` shows this as `profile.nameFromKyc`.
- **Status (v1.3).** The profile fields need ACTIVE or RESTRICTED; the use case re-reads the status under its lock (§2.4), because the guard's view of the status can be up to 30 s old (OP-24): SUSPENDED → `ACCOUNT_SUSPENDED`, PENDING_DELETION → `FORBIDDEN`. A request with profile fields and `consents[]` from a SUSPENDED account is refused whole.

### 7.2 Preferences (USER-002)

- `PATCH /me/preferences` sets `language` (`en` \| `hi`), `whatsappOptIn`, `marketingOptIn`.
- Changing `whatsappOptIn` sets `whatsapp_opt_in_at` and `whatsapp_opt_in_version` and inserts `usr_consent` (`WHATSAPP`, `accepted` true or false). Marketing the same with `MARKETING`. Off by default.
- Opt-out means on-screen notifications only; OTPs the user requests still go by WhatsApp (USER-002, PD-59). Comms reads the flag (P2-09).
- **Detail (v1.3).** Only a change writes: sending the current value records nothing. A WhatsApp change records `LEGAL_DOCUMENTS.WHATSAPP.current` as the version, on opt-in and opt-out alike. Marketing is not a legal text with a minimum: its consent rows carry the contracts constant `MARKETING_CONSENT_VERSION`, and it never appears in `reconsent[]`. Consent rows store `ip_hmac` = `blindIndex(RATE_LIMIT, ip)`. Status as §7.1 (the guard serves ACTIVE and RESTRICTED; the use case re-checks under its lock). Response: the preferences after the change.

### 7.3 Consents and re-consent (PRIV-001)

- Current versions of each legal text live in contracts as `LEGAL_DOCUMENTS` (new): `{ TERMS, PRIVACY, WHATSAPP, KYC_PURPOSE }`, each `{ current, minimumAccepted }`. A material change raises `minimumAccepted` in a reviewed pull request. Versions are the publication date `YYYY-MM-DD` (contracts `LEGAL_VERSION`), so they compare as strings (v1.1).
- Sign-up: the verify request carries the `TERMS` and `PRIVACY` versions shown on `/login`; they are recorded when the account is created (AUTH-002, App Flow §3.1).
- KYC purpose notice: `POST /kyc/sessions` requires `kycPurposeVersion` and records `KYC_PURPOSE` (PRIV-001).
- Re-consent: `GET /me` and the session response list `reconsent[]` (kinds whose latest accepted version is below `minimumAccepted`; also `TERMS` and `PRIVACY` when the latest record is missing or not accepted, v1.1). The re-consent screen calls `PATCH /me { consents: [{ kind, version }] }` (App Flow §3.1). Whether the server also blocks other actions: **OP-18**.
- `PATCH /me` with only `consents[]` is allowed in every account status.
- **`consents[]` rules (v1.3).** Kinds are the four legal texts (not `MARKETING`), each at most once (`duplicate`). The version must lie between `minimumAccepted` and `current` (`outdated`, `unknown_version`); the server records the version sent, `accepted = true`. `WHATSAPP` re-accepts an existing opt-in only (`not_opted_in` otherwise; opting in is `PATCH /me/preferences`) and also refreshes `whatsapp_opt_in_at` and `whatsapp_opt_in_version`. Errors are `VALIDATION_FAILED` with paths `consents.<i>.kind` or `consents.<i>.version`. One rule computes `reconsent[]` for the session response and `GET /me`. OP-18 applies as accepted: the server reports, the web gate enforces.

### 7.4 `GET /me`

Returns: `id`, `status`, `statusReason`, `restrictionReasons[]` (every open reason, ordered `DUES`, `RELIABILITY`, then the others by `opened_at`, matching App Flow §2.2), `phoneLast4`, `profile` (own decrypted fields; `needsProfile`), `preferences`, `kyc { status, retriesLeft }`, `reconsent[]`, `hasEmergencyContact`, `deletionDueAt` (NULL until P9-06). No staff-only data. `Cache-Control: no-store`.

`profile` (v1.3) = `{ displayFirstName, lastNameInitial, nameFromKyc, email, emailVerified, emergencyContact { name, phone } | null, needsProfile }`; `preferences` = the `GET /me/preferences` body; `retriesLeft` = `max(0, CFG-KYC-MAX-RETRIES − retries_used)`. Reading one's own encrypted fields writes no `idn_sensitive_access` row (that log is for contact decryption by the system and staff reveals, schema §5.2a). `PATCH /me` answers with this body; every `/me` route answers `no-store`.

---

## 8. KYC (P2-07)

### 8.1 Port and stub (arch §8.12)

Port `KycProvider`: `startSession({ method, purpose, userRef, returnUrl })`, `getResult(sessionRef)`, `startRematch({ faceReference })`, `getRematchResult(ref)`, `verifyCallback(rawBody, headers)`, and (v1.9, backoffice OP-9) `getReviewMaterial(providerRef)` → `{ images: [{ label, url }], faceTemplateRef }` for the KYC-002 reviewer: short-lived document image URLs where the provider returns them (never stored by GoParcel) and the provider's face template reference, which a manual approval stores as the face reference. The stub returns no images and `stub-face:<providerRef>`; an unreachable provider shows no images and does not block the decision.

Stage A uses `StubKycAdapter` (in-process). `startSession` returns a URL to the web stub panel at `/kyc/verify`; the tester picks an outcome (pass, inconclusive, fail, duplicate, under-age, provider down), which the web posts to an alpha-only route (**OP-16**). The adapter reports `isLiveCredential = false` and refuses to load when `APP_STAGE = pilot` (platform spec §7.6). Stub results include a fake 12-digit Aadhaar number in the raw payload, so T-KYC-03 can prove it is never stored.

**Detail (v1.4).**
- **Adapter selection.** Env `KYC_ADAPTER` (API process only): `stub`, the default when `APP_STAGE = alpha`. The env check refuses `stub` with `APP_STAGE = pilot`, and `AccessModule` refuses to load an alpha-only adapter in pilot; with no adapter in pilot the API refuses to start until the real adapter exists (OP-17). The stub's live-credential check is registered as `access.kyc-stub` and always reports false.
- **Port.** `startSession` also receives `attemptRef` (the new attempt's id), so the stub panel URL is `/kyc/verify?attemptId=<id>`; `returnUrl` is `/kyc/status`; `userRef` is the KYC record id (never personal data). `getResult` and `getRematchResult` return nothing while a session is unfinished. An unreachable provider raises a typed error that the use cases turn into `503 KYC_UNAVAILABLE`, rolling the request back. The stub is in-process, so the provider call runs inside the request transaction; the real adapter revisits this with its retry job (OP-17).
- **Stub outcomes** (`KYC_STUB_OUTCOMES`): `PASS`; `INCONCLUSIVE`; `FAIL` (reason `FACE_MISMATCH`); `DUPLICATE` (one fixed shared identity: the first account to verify with it passes, every later account is a duplicate); `UNDER_AGE` (birth date 16 years before today); `PROVIDER_DOWN` (`503 KYC_UNAVAILABLE`, nothing changes). Other identities differ per session (legal name `Asha <letters>`, provider token per session), so testers never collide. The session ref carries the method, so a result needs no memory of the start. Re-match sessions match unless a test chooses otherwise; the tester control for them arrives with P2-08.

### 8.2 Start a session

`POST /kyc/sessions { method, kycPurposeVersion, resume? }`:
- Allowed from NOT_STARTED, PENDING, REVERIFY_REQUIRED, and REJECTED while `retries_used < CFG-KYC-MAX-RETRIES`; otherwise `409 KYC_SESSION_NOT_ALLOWED` (new) with safe extra `{ kycStatus, retriesLeft }`. Refused for SUSPENDED accounts (`ACCOUNT_SUSPENDED`).
- Records `KYC_PURPOSE` consent; sets the record PENDING (state event); marks any open attempt ERROR; inserts a `kyc_attempt` (purpose `KYC`, STARTED). `resume` (`{ action, entityId }`, App Flow §3.3) is kept in `kyc_attempt.context_ref` (**OP-12**).
- Provider down → `503 KYC_UNAVAILABLE` ✓; the record stays as it was; the user keeps drafting (KYC-001).

**Detail (v1.4).** `kycPurposeVersion` follows the `consents[]` version rule of §7.3: outside `minimumAccepted` … `current` → `VALIDATION_FAILED` with path `kycPurposeVersion` (`outdated`, `unknown_version`) and nothing recorded. Every start inserts one `KYC_PURPOSE` row (`accepted = true`, `ip_hmac`). Locks: user(share) → kyc_record(update); the account status is re-read under the lock (SUSPENDED → `ACCOUNT_SUSPENDED`, PENDING_DELETION → `FORBIDDEN`), as in §7.1. Open `KYC` attempts become ERROR with `failure_reason = 'ABANDONED'`. The state event (cause `SESSION_STARTED`, actor USER) is written only when the status changes, so not for a restart from PENDING. `resume.action` is one of `KYC_RESUME_ACTIONS` (the App Flow §3.3 actions: `PUBLISH_PARCEL`, `PUBLISH_TRIP`, `REQUEST`, `SEND_OFFER`, `ACCEPT`, `ACCEPT_OFFER`), `entityId` a UUID. The `kyc:user` bucket is taken after the account-status guard, before the request transaction.

### 8.3 Apply a result

`kyc.applyResult(attemptId, result)` (from the provider callback, or the stub route) in one transaction, locks user(share) → kyc_record:
1. Store `method`, `legal_name_enc`, `dob_enc`, `doc_type`, `doc_last4`, `provider`, `provider_ref`, `face_score_bp`, `outcome_reason`. **Never** the full document number: the adapter drops it before returning (KYC-001, arch §8.12).
2. Duplicate signals (arch §8.12): insert `kyc_dedup_signal` rows (`PROVIDER_TOKEN`, `DOC_HMAC` where counsel allows, `NAME_DOB_FACE`); a match with another record → IN_REVIEW, `access.kyc.in_review { cause: DUPLICATE_IDENTITY, matchedKycRecordId }` (trust raises the flag, P8).
3. Otherwise: auto-pass → VERIFIED (`verified_at`, display name from the legal name, `kyc_face_reference` stored); inconclusive or name unreadable → IN_REVIEW; fail → REJECTED, `retries_used + 1`.
4. State event, attempt status, event (§13).

**Detail (v1.4).**
- **Locks:** user(share) → kyc_record(update) → usr_profile(update) (arch §7.2 rank 1, v1.10). The attempt must be the open (`STARTED` or `SUBMITTED`) `KYC` attempt and the record PENDING; otherwise `STATE_CONFLICT` (`currentStatus`).
- **Duplicate signals:** `PROVIDER_TOKEN` = `blindIndex(DOCUMENT, "PROVIDER_TOKEN:<provider>:<token>")` when the provider gives an identity token; `NAME_DOB_FACE` = `blindIndex(DOCUMENT, "NAME_DOB:<canonical legal name, lower case>:<YYYY-MM-DD>")` — the face comparison of that signal is the reviewer's (KYC-002), because no provider offers a face-cluster reference yet. `DOC_HMAC` is not produced: no adapter returns a document number, and for Aadhaar counsel must allow it first (arch §8.12). Each signal row carries the earliest other record with the same signal in `matched_kyc_record_id`; `dedup_key_hmac` is the first signal (token first). A matching signal, or another VERIFIED record holding the same `dedup_key_hmac`, → IN_REVIEW (`DUPLICATE_IDENTITY`). Two accounts verifying at once: the partial unique index lets one through, and the other falls back (savepoint) to IN_REVIEW (`DUPLICATE_IDENTITY`).
- **Decision order** (after the duplicate check): checks FAILED → REJECTED with the provider's reason (`PROVIDER_REJECTED` when it gives none); INCONCLUSIVE, or a missing or impossible birth date → IN_REVIEW (`INCONCLUSIVE`); age below `CFG-MIN-AGE` on today's date in India → REJECTED (`UNDER_AGE`, OP-17); name unreadable → IN_REVIEW (`NAME_UNREADABLE`); otherwise VERIFIED.
- **Name from the legal name:** the legal name in canonical form (NFC, single spaces); readable when every word is letters and combining marks (with `.`, `'`, `’`, `-`) and the first word has 2–40 characters (the `display_first_name` CHECK). First name = first word; initial = first letter of the last word, upper-cased (none for a one-word name).
- **Stored:** legal name (canonical) and birth date (`YYYY-MM-DD`) encrypted with AAD `kyc_record.legal_name_enc:<recordId>` and `kyc_record.dob_enc:<recordId>`; `doc_last4` upper-cased, or NULL when it does not fit the CHECK; `face_score_bp` NULL outside 0–10 000; `outcome_reason` only on REJECTED (NULL otherwise; `GET /kyc/status` shows it only while REJECTED). VERIFIED sets `verified_at = now`, clears `reverify_requested_at`, and upserts the face reference (`PROVIDER_TEMPLATE`; a re-verification replaces it).
- **Attempt:** VERIFIED → PASSED, IN_REVIEW → INCONCLUSIVE, REJECTED → FAILED; `failure_reason` = the in-review cause or the outcome reason; `completed_at = now`. **State event:** cause `AUTO_PASS`, the in-review cause, or the outcome reason; actor PROVIDER (no id). `access.kyc.rejected.retriesLeft` = `max(0, CFG-KYC-MAX-RETRIES − retries_used)` after the increment.
- **Stub route:** the user's own open KYC attempt only (another user's or an unknown id → `NOT_FOUND`; a finished attempt → `STATE_CONFLICT`); `PROVIDER_DOWN` → `503 KYC_UNAVAILABLE`.

### 8.4 Resume after KYC

The web keeps `returnTo` and `resume` in the URL (App Flow §0.1, §3.3). On VERIFIED, `access.kyc.verified` carries `resumeAction` and `resumeEntityId` from the attempt, so the owning module (P3/P4) can resume the publish (KYC-001 step 6, arch §7.5) and comms can deep-link the notification (App Flow §10).

### 8.5 Re-verification (KYC-003)

`access.requireReverify(userId, cause, actor)`: VERIFIED → REVERIFY_REQUIRED, `reverify_requested_at`, state event, `access.kyc.reverify_required { userId, kycRecordId, cause }` ✓. No-op if already REVERIFY_REQUIRED; `STATE_CONFLICT` (new) from other states. Causes: `RISK_FLAG`, `DOCUMENT_EXPIRED`, `OPS_REQUEST` (new names). A successful phone-change re-match never calls it (PD-45). Re-verification is a new session (§8.2); the second VERIFIED emits `access.kyc.verified { reverification: true }`.

**Detail (v1.4).** Locks user(update) → kyc_record(update) (§2.4); `NOT_FOUND` for an unknown or DELETED account; returns whether the status changed. The state event's cause is the reverify cause and its actor the caller's (SYSTEM with no id). `reverification` is true when `reverify_requested_at` is set as the result arrives. A staff caller writes its own audit row: the staff command `KYC_REQUIRE_REVERIFY` and its permission row arrive with the backoffice endpoint that calls this (PRD §3.5 has no row for it yet).

### 8.6 Face re-match (contract)

`access.rematch.start(userId, purpose, contextRef)` and `access.rematch.submit(attemptId, providerRef)` with purposes `RECYCLED_REMATCH`, `RECOVERY_REMATCH`, `PHONE_CHANGE_REMATCH` (§9) and `BENEFICIARY_REMATCH` (money, P5). They compare against `kyc_face_reference` through `KycProvider.startRematch` and write a `kyc_attempt`. A user without a face reference cannot be re-matched.

**Detail (v1.4).** `start` → `{ attemptId, provider: { url } }` (stub: `/kyc/selfie?attemptId=<id>`); no face reference → `STATE_CONFLICT` (`currentStatus` = the KYC status); unknown or DELETED account → `NOT_FOUND`; provider down → `KYC_UNAVAILABLE`. `submit` → `{ attemptId, userId, purpose, contextRef, matched }`: `providerRef` must be the attempt's provider session (else `NOT_FOUND`); one submit per attempt (then `STATE_CONFLICT`); the attempt becomes PASSED, or FAILED with `failure_reason = 'NO_MATCH'`. A re-match never changes the KYC status (PD-45); the caller decides what follows. HTTP process only (it needs the adapter).

### 8.7 Manual review (KYC-002; v1.9, backoffice specification §8, OP-1)

Contract `AccessKycReview` (HTTP process; P3-10a), on the caller's transaction:
- `kyc.listInReview({ cursor, limit })` → IN_REVIEW records, oldest first (by the latest IN_REVIEW state event): `kycRecordId`, `userId`, `cause` (`KYC_IN_REVIEW_CAUSES`), method, `faceScoreBp`, `docType`, `docLast4`, number of duplicate matches, `inReviewSince`, `slaDueAt = inReviewSince + CFG-KYC-REVIEW-SLA`, `overdue`; counts `{ inReview, overdue }`; never a name. The first page reports the gauge `access.kyc.in_review_oldest_seconds`.
- `kyc.getForReview(kycRecordId, staff, purpose)` → the list item plus the decrypted legal name and birth date (one `idn_sensitive_access` `STAFF_REVEAL` row per field present, with the staff actor and purpose, in the same transaction), retries, the attempt history, the duplicate signals with the matched record's masked facts (KYC status, `doc_last4`, created date) and the review images (§8.1).
- `kyc.decideReview(kycRecordId, decision, { reason, legalName?, dob? }, staff)`: locks user(share) → kyc_record → usr_profile; the record must be IN_REVIEW else `STATE_CONFLICT` (`currentStatus`); `decided_by_staff_id`; state event with cause `APPROVE` or `<decision>:<reason>`, actor STAFF.
  - `APPROVE` → VERIFIED. `legalName` and `dob` are required when the record lacks them (`VALIDATION_FAILED` `required`) and refused when it has them (`not_allowed`); a birth date below `CFG-MIN-AGE` → `VALIDATION_FAILED` `under_age` (the reviewer rejects with `UNDER_AGE`). A staff-entered identity without a dedup key gets the `NAME_DOB` key of §8.3. Another VERIFIED record with the same key → `STATE_CONFLICT` with `cause: 'DUPLICATE_VERIFIED_IDENTITY'` (also when the partial unique index refuses it). Display name from the legal name, the face reference from `getReviewMaterial`, `access.kyc.verified` with the resume of the last attempt.
  - `REJECT` / `REQUEST_RESUBMISSION` as §3.5; `access.kyc.rejected { outcomeReason, retriesLeft }`.
  The caller (backoffice) writes the audit row.

---

## 9. Recovery, recycled numbers, phone change, suspend (P2-08)

### 9.1 Recycled number with KYC (PD-13; arch §8.1)

`LOGIN` verify returns `SELFIE_REQUIRED` with a step token (`purpose RECYCLED_REMATCH`, challenge id, user id, 10 min). `POST /auth/recovery/selfie`:
- `{ stepToken, action: 'START' }` → `access.rematch.start` → provider session for the in-page selfie.
- `{ stepToken, action: 'SUBMIT', providerSessionRef }` → result. Match → session, `last_seen_at = now`. No match → `403 SELFIE_MISMATCH` ✓, no session, `access.recovery.rematch_failed { userId, kycAttemptId, purpose, cause: 'NO_MATCH' }` ✓ (backoffice opens a support case, arch §8.1; that handler arrives with the support-case core, P6). One `SUBMIT` per step token.

### 9.2 Recycled number without KYC (PD-42)

In the verify transaction: user(update) → profile → saved recipients. Null `display_first_name`, `last_name_initial`, email, emergency contact (columns of `usr_profile`); delete the user's `usr_saved_recipient` rows (**OP-7**); emit `access.user.personal_data_reset { userId }` (new) so shipments (P3) clears never-published drafts (schema §3.5; **OP-22**). Then a normal session with `needsProfile: true` → `/onboarding/profile`.

`last_seen_at` is updated at most once a day, at login and at refresh (`WHERE last_seen_at IS NULL OR last_seen_at < :now - interval '1 day'`).

### 9.3 Phone change and recovery (AUTH-004, PD-45)

| Step | Logged out (`/recover`) | Logged in (`/settings/phone`) |
|---|---|---|
| 1 | `POST /auth/phone-change { oldPhone, newPhone }` → `RECOVERY` OTP to the new number (**OP-10**) | `POST /auth/phone-change { newPhone }` → `PHONE_CHANGE` OTP to the new number |
| 2 | `POST /auth/otp/verify` → `{ result: 'SELFIE_REQUIRED', stepToken }`, or `{ result: 'SUPPORT_NEEDED' }` when the account has no KYC (AUTH-004 step 5) — `access.recovery.rematch_failed { cause: 'NO_KYC_ON_FILE' }` | same |
| 3 | `POST /auth/recovery/selfie` START, SUBMIT (purpose `RECOVERY_REMATCH`) | same (purpose `PHONE_CHANGE_REMATCH`) |
| Match | One transaction: user(update) → kyc_record(share) → sessions. Re-check the new number is free (else `409 PHONE_IN_USE`, new, **OP-10**); replace `phone_enc`, `phone_hmac`, `phone_last4`; `phone_changed_at = now`; revoke all sessions (`RECOVERY` / `PHONE_CHANGE`); KYC stays VERIFIED, no cascade (PD-45); `{ result: 'PHONE_CHANGED' }` → `/login` | same |
| No match | `SELFIE_MISMATCH`; nothing changes; `access.recovery.rematch_failed { cause: 'NO_MATCH' }` | same |

The payout hold is applied by money, which reads `phone_changed_at` (arch §8.1; P5/P8).

### 9.4 Suspend and reinstate

- `access.suspend(userId, reasonCode, staff)`: ACTIVE or RESTRICTED → SUSPENDED; `status_reason` = reason code (**OP-23**); revoke all sessions (`SUSPENDED`, AUTH-003); state event (its id is the appeal subject, arch §8.1); `access.user.suspended { userId, stateEventId }` ✓; audit. No-op if already SUSPENDED; `STATE_CONFLICT` from PENDING_DELETION or DELETED.
- `access.reinstate(userId, staff)` (✋ handler): SUSPENDED → ACTIVE, or RESTRICTED if rows are open; lifts no row; state event; `access.user.reinstated { userId, status }` ✓. `STATE_CONFLICT` if not SUSPENDED.

**Detail (v1.5)** — found while building P2-08:

| Topic | Rule |
|---|---|
| Recycled check | A `LOGIN` verify of an existing account whose `last_seen_at` is more than `CFG-RECYCLED-NUMBER-DAYS` before now (exactly the limit is not recycled; T-REC-03) applies §9.1 or §9.2 whatever the account status; the status rules of §4.3 then apply to the session. "With KYC" = the account has a KYC record with a face reference |
| PD-42 reset scope | Locks user → profile → saved recipients (§2.4). Language and preferences are kept; consents are kept. `access.user.personal_data_reset { userId }` is emitted in the verify transaction |
| Step token | `purpose` ∈ `SELFIE_STEP_PURPOSES` (`RECYCLED_REMATCH`, `RECOVERY_REMATCH`, `PHONE_CHANGE_REMATCH`); `chal` = the consumed OTP challenge. START and SUBMIT check the challenge is consumed, its purpose matches (`LOGIN`, `RECOVERY`, `PHONE_CHANGE`), and for recovery and phone change that its `user_id` and `context_ref` (`new_phone_hmac:<hex>`) match. Re-match attempts carry `context_ref = step:<challengeId>`. Any failed check → `401 UNAUTHENTICATED` |
| One SUBMIT per token | Once an attempt with the token's `context_ref` is `PASSED` or `FAILED`, START and SUBMIT with that token → `401 UNAUTHENTICATED`. The user row lock (update) serialises concurrent SUBMITs |
| New number on SUBMIT | The challenge stores only the new number's blind index, so recovery and phone-change SUBMIT carry `phone` (the new number, E.164); it must hash to the challenge's `context_ref`, else `VALIDATION_FAILED` path `phone` (`required`, `mismatch`). Recycled SUBMIT ignores `phone`; on match the account's `phone_hmac` must still equal the challenge's, else `401 UNAUTHENTICATED`. START refuses `providerSessionRef` and `phone` |
| Provider session | SUBMIT's `providerSessionRef` must belong to an attempt of this user, purpose and `context_ref`, else `404 NOT_FOUND` |
| `PHONE_IN_USE` | Checked at the verify (the code is then not consumed, so nothing is spent) and again in the match transaction; a unique-index race (`23505`) is also `PHONE_IN_USE` |
| No KYC / unknown old number | Recovery for an old number with no account: the request still answers the constant body (the code goes to the new number, challenge `user_id` null) and the verify answers `SUPPORT_NEEDED` with no event (App Flow §3.2 support page, no case). An account without a face reference → `SUPPORT_NEEDED` + `access.recovery.rematch_failed { cause: 'NO_KYC_ON_FILE' }` |
| Phone-change request | Body `{ newPhone, oldPhone?, language }` (`language` for the WhatsApp template, as `/auth/otp`). Logged in: `oldPhone` → `VALIDATION_FAILED` (`not_allowed`); new = current → `VALIDATION_FAILED` (`same_as_current`); SUSPENDED → `ACCOUNT_SUSPENDED`, PENDING_DELETION or DELETED → `FORBIDDEN`. Logged out: `oldPhone` required; old = new → `VALIDATION_FAILED` (`same_as_old`). An invalid Bearer token → `401` (the route never falls back to logged out). The verify re-checks the status for `PHONE_CHANGE` |
| Mismatch | The failed attempt and `access.recovery.rematch_failed { cause: 'NO_MATCH', kycAttemptId }` are committed, then `403 SELFIE_MISMATCH` |
| Payout hold | No phone-changed event: money reads `phone_changed_at` (§9.3) |
| Stub selfie | Alpha only (**OP-16**): `POST /auth/recovery/selfie/stub-result { stepToken, attemptId, outcome }` (`SELFIE_STUB_OUTCOMES`: `MATCH`, `NO_MATCH`) → `{ providerSessionRef }`; refused unless `KYC_ADAPTER=stub` |
| Stub selfie, signed in | Alpha only (**OP-16**; v1.14, P5-10): `POST /kyc/rematch/{id}/stub-result { outcome }` (`SELFIE_STUB_OUTCOMES`) → `{ providerSessionRef }` for the user's own open `BENEFICIARY_REMATCH` attempt (the in-page selfie panel of `/money/payout-account`, money specification §14.1); the session ref is then sent as `rematchProviderRef` with `POST /me/beneficiaries/{id}/verify`. Refused (`NOT_FOUND`) unless `KYC_ADAPTER=stub` |
| Rate limit | `selfie:step` = `SELFIE_STEP_RATE_LIMIT` (3 STARTs per step challenge, refilled over a day); START and SUBMIT also take `otp-verify:ip` |
| Suspend actors | `access.suspend` accepts SYSTEM (trust, P8) or STAFF holding `USER_SUSPEND` (else `FORBIDDEN`); the state event's cause is the suspension reason; audit `USER_SUSPEND` with before/after status and reason, the state event id and the number of revoked sessions |
| Reinstate | `access.proposeReinstate(userId, reasonCode, staff)` proposes the `USER_REINSTATE` approval (`STATE_CONFLICT` if not SUSPENDED, `NOT_FOUND` if unknown); the handler registered with `approvals.register` re-checks SUSPENDED at execution (`STATE_CONFLICT`), sets RESTRICTED with the oldest open reason or ACTIVE, writes the state event (cause `REINSTATED`, actor the approver), emits `access.user.reinstated` (`status` ∈ `REINSTATED_STATUSES`) and audits with proposer, approver and approval id |

### 9.5 Contact for notifications (arch §8.13)

`access.getNotificationPreferences(userIds[])` → per user `{ status, language, whatsappOptIn, marketingOptIn }` from `idn_user` and `usr_profile`; read-only, no decryption. Used by comms when it creates notifications (P2-09).

`access.getContactForNotification(userId, notificationId)` → `{ phoneE164, language } | null` (`null` for a DELETED account or a released number); inserts `idn_sensitive_access` (`CONTACT_DECRYPT`, field `phone`, viewer SYSTEM, purpose `notification:<id>`). Used by comms (P2-09). Staff reveal (`STAFF_REVEAL`) is built with ADMIN-003 (P9-07b).

Built in P2-06 with the profile they read (v1.3), so comms (P2-09) does not wait for P2-08. `getNotificationPreferences` returns a map keyed by user id; unknown ids are absent. `getContactForNotification` writes its log row before decrypting, on the caller's transaction, and returns `null` for an unknown account too.

---

## 10. Restriction model (P2-08a)

Exactly arch §8.1 "Restriction reasons" and schema §5.1a. Detail added here:

| Command | Detail |
|---|---|
| `access.restrict(userId, reason, actor, note?)` | Locks user(update) → restriction rows. Checks the who-may table (§3.2): a wrong actor for the reason → `FORBIDDEN`. If an open row for the reason exists → no-op, returns it. Else inserts the row. If the user was ACTIVE → RESTRICTED, `status_reason` = oldest open reason, state event (cause = reason), `access.user.restricted { userId, reason, restrictionId }` ✓. If already RESTRICTED → recompute `status_reason` only, no event (cascade runs once, arch §8.1). SUSPENDED, PENDING_DELETION, DELETED → row only |
| `access.liftRestriction(userId, reason, actor, note?)` | Locks the same. `DUES` by STAFF → `409 RESTRICTION_NOT_LIFTABLE` (new); the DB CHECK (§2.1) is the backstop. No open row → no-op. Else sets `lifted_*`. If none remains and the user is RESTRICTED → ACTIVE, state event, `access.user.reinstated { userId, status: 'ACTIVE' }` ✓. Otherwise recompute `status_reason` |
| `access.requireActive(userId, { forUpdate? })` | For higher modules' eligibility checks (P3+): FOR SHARE on the user, then `ACCOUNT_SUSPENDED` ✓ or `ACCOUNT_RESTRICTED` ✓ with safe extra `restrictionReasons[]` (AUTH-005 AC 3) |
| `GET /me` `restrictionReasons[]` | §7.4 |

Callers and their tasks: money `DUES` (P5-07a), marketplace `RELIABILITY` (P4-08a), trust `RISK` (P8-04a), backoffice `STAFF` and lifts (P9-07b). Staff commands record the audit row in the same transaction (platform spec §7.3).

**Pickup account check (v1.15, custody specification OP-4).** Marketplace's pickup check (PD-26, arch §8.1) reads `idn_v_user_status` (`status`, `open_reasons`, `dues_restricted_since`) through `getUserStatus` and `kyc_v_kyc_status` through `getKycStatus`, not `requireActive`: a traveler whose **only** open reason is `DUES` may still pick up bookings confirmed before `dues_restricted_since`; any other restriction, SUSPENDED or KYC not VERIFIED → `PICKUP_BLOCKED_ACCOUNT`. Access itself is unchanged.

**Detail (v1.6)** — found while building P2-08a. The contracts are `AccessAccounts.restrict`, `.liftRestriction` and `.requireActive` (with `suspend` and `proposeReinstate`, §9.4):

| Topic | Rule |
|---|---|
| Results | `restrict` returns `{ restrictionId, opened }` (`opened: false` = the no-op that returns the open row); `liftRestriction` returns `true`, or `false` for the no-op. Both run on the caller's transaction and roll back with it |
| Staff roles | A STAFF opener needs a role of `USER_RESTRICT` (OPS, SA) — also for `RISK` opened from trust's risk command; a STAFF lifter needs a role of `USER_LIFT_RESTRICTION` (OPS, SA) — also for the `RELIABILITY_REVIEW` decision. Else `FORBIDDEN`. Who-may table (§3.2) in contracts `RESTRICTION_ACTORS` |
| Check order | Before any lock: the actor type and staff role (`FORBIDDEN`), then for a lift `DUES` by STAFF → `RESTRICTION_NOT_LIFTABLE`, then a lift by an actor type the reason does not allow → `FORBIDDEN` (the system lifts only `DUES`); then an unknown account → `NOT_FOUND` |
| State events | ACTIVE → RESTRICTED: cause = the reason, actor = the opener. RESTRICTED → ACTIVE (last lift): cause `RESTRICTION_LIFTED`, actor = the lifter. A `status_reason` change or a row-only change writes none |
| Audit | Only staff calls that change something (platform spec §7.3): `USER_RESTRICT` / `USER_LIFT_RESTRICTION`, entity `idn_user`, `reason_code` = the restriction reason, `note` = the caller's note, before `{ status, statusReason }`, after the same plus `restrictionId` and, when the status changed, `stateEventId`. System calls are recorded by the rows and state events |
| Notes | `restrict`'s `note` is stored on the row (`idn_restriction.note`) and in the audit row; `liftRestriction`'s `note` has no column and goes only to the audit row. The system's actor id is stored as NULL |
| Concurrency | The user row lock (FOR UPDATE) serialises restrict and lift; the one-open-row index is the backstop. Two concurrent restricts of one reason → one row, one event |
| `requireActive` | Takes FOR SHARE (FOR UPDATE with `forUpdate`) on the caller's transaction, or a short own one when there is none. ACTIVE passes; RESTRICTED → `ACCOUNT_RESTRICTED` with `restrictionReasons` in the `GET /me` order (§7.4); SUSPENDED → `ACCOUNT_SUSPENDED`; PENDING_DELETION → `FORBIDDEN` (arch §8.1); DELETED or unknown → `NOT_FOUND` |

---

## 11. Endpoints

### 11.1 User surface (`app.<domain>/api/v1`)

"Idem." = `Idempotency-Key` required (platform spec §4); "exempt" routes are declared with `@IdempotencyExempt(reason)` and listed here as platform spec §4.1 allows (**OP-1**). Every authenticated mutation also takes the kernel write limit.

| Method + path | Actor | PRD | Request → response | Rate limit | Idem. | Errors |
|---|---|---|---|---|---|---|
| POST /auth/otp | public (**OP-1**) | AUTH-001 | `{ phone, purpose: 'LOGIN', language }` → `200 { challengeId, expiresAt, resendAfterSeconds }`; constant body and minimum duration | `otp:num`, `otp:ip`, `otp:dev`, cooldown | exempt: constant response; a repeat supersedes | VALIDATION_FAILED, RATE_LIMITED, OTP_NOT_SENT |
| POST /auth/otp/verify | public | AUTH-002, AUTH-004 | `{ challengeId, code, phone, consent?: { terms, privacy } }` (`phone` must be the challenge's number, §4.3; `consent` required for a new number, else `VALIDATION_FAILED` path `consent`) → `SESSION` (`accessToken`, `expiresAt`, `isNew`, `needsProfile`, `reconsent[]`, `status`; Set-Cookie) \| `SELFIE_REQUIRED` (`stepToken`) \| `SUPPORT_NEEDED` | `otp-verify:ip` | exempt: the atomic consume is the guard | VALIDATION_FAILED, OTP_INVALID, OTP_EXPIRED, OTP_LOCKED, OTP_ALREADY_USED, RATE_LIMITED; recovery and phone change (v1.5): PHONE_IN_USE, ACCOUNT_SUSPENDED, FORBIDDEN |
| POST /auth/refresh | refresh cookie | AUTH-003 | — → `200 { accessToken, expiresAt }` + new cookie | `refresh:ip` | exempt: rotation is the guard | UNAUTHENTICATED |
| POST /auth/logout | user (any status) | AUTH-003 | — → `204`; cookie cleared | write | yes | UNAUTHENTICATED |
| POST /auth/logout-all | user (any status) | AUTH-003 | — → `204`; cookie cleared | write | yes | UNAUTHENTICATED |
| POST /auth/phone-change | public; user if a token is sent (**OP-1**) | AUTH-004 | `{ newPhone, oldPhone?, language }` → `200 { challengeId, expiresAt, resendAfterSeconds }` (constant; §9 Detail v1.5) | as `/auth/otp`; write (logged in) | exempt: as `/auth/otp` | VALIDATION_FAILED (`not_allowed`, `same_as_old`, `same_as_current`), RATE_LIMITED, OTP_NOT_SENT, UNAUTHENTICATED (bad token), ACCOUNT_SUSPENDED, FORBIDDEN (logged in) |
| POST /auth/recovery/selfie | public with step token | AUTH-004, PD-13 | `{ stepToken, action: 'START' }` → `{ provider: { url } }`; `{ stepToken, action: 'SUBMIT', providerSessionRef, phone? }` (`phone` = the new number for recovery and phone change, v1.5) → `SESSION` (recycled) \| `PHONE_CHANGED` | `selfie:step`, `otp-verify:ip` | exempt: one SUBMIT per step token | VALIDATION_FAILED, UNAUTHENTICATED (bad or used token), NOT_FOUND (provider session), SELFIE_MISMATCH, PHONE_IN_USE, KYC_UNAVAILABLE, RATE_LIMITED |
| POST /auth/recovery/selfie/stub-result | public with step token, **alpha only** (**OP-16**; v1.5) | AUTH-004 (stub) | `{ stepToken, attemptId, outcome }` (`SELFIE_STUB_OUTCOMES`) → `200 { providerSessionRef }` | — | exempt: choosing the same outcome again changes nothing | VALIDATION_FAILED, UNAUTHENTICATED, NOT_FOUND (attempt of another step, or finished) |
| POST /kyc/rematch/{id}/stub-result | user (own; serves SUSPENDED), **alpha only** (**OP-16**; v1.14) | KYC-004 (stub) | `{ outcome }` (`SELFIE_STUB_OUTCOMES`) → `200 { providerSessionRef }` | — | exempt: choosing the same outcome again changes nothing | VALIDATION_FAILED, NOT_FOUND (another user's attempt, another purpose, or finished) |
| GET /me | user (any status) | USER-001, AUTH-005, PRIV-001 | → §7.4 | — | — | UNAUTHENTICATED |
| PATCH /me | user (not SUSPENDED or PENDING_DELETION, except `consents[]`, §7.3) | USER-001, PRIV-001 | `{ displayFirstName?, email?, emergencyContact?, consents? }` → `200` GET /me body | write | yes | VALIDATION_FAILED, ACCOUNT_SUSPENDED, FORBIDDEN (PENDING_DELETION) |
| GET /me/preferences | user (not SUSPENDED) | USER-002 | → `{ language, whatsappOptIn, marketingOptIn }` | — | — | UNAUTHENTICATED, ACCOUNT_SUSPENDED |
| PATCH /me/preferences | user (not SUSPENDED) | USER-002 | `{ language?, whatsappOptIn?, marketingOptIn? }` → `200` | write | yes | VALIDATION_FAILED, ACCOUNT_SUSPENDED |
| POST /kyc/sessions | user (not SUSPENDED) | KYC-001, KYC-003, PRIV-001 | `{ method, kycPurposeVersion, resume? }` → `201 { attemptId, provider: { url } }` | `kyc:user`, write | yes | VALIDATION_FAILED, KYC_SESSION_NOT_ALLOWED, KYC_UNAVAILABLE, ACCOUNT_SUSPENDED, RATE_LIMITED |
| GET /kyc/status | user | KYC-001 | → `{ status, retriesLeft, outcomeReason, verifiedAt }` | — | — | UNAUTHENTICATED |
| POST /kyc/sessions/{id}/stub-result | user (own), **alpha only** (**OP-16**) | KYC-001 (stub) | `{ outcome }` (`KYC_STUB_OUTCOMES`) → `200 { status }` | write | yes | VALIDATION_FAILED, NOT_FOUND, STATE_CONFLICT, KYC_UNAVAILABLE (`PROVIDER_DOWN`) |

The `/settings/privacy` controls (`GET /me/export`, `POST`/`DELETE /me/deletion`) are P9-06.

### 11.2 Staff surface (`admin.<domain>/api/v1/admin`)

| Method + path | Actor | PRD | Request → response | Rate limit | Idem. | Errors |
|---|---|---|---|---|---|---|
| POST /admin/auth/otp | public (**OP-1**) | ADMIN-001 | `{ phone }` → `200 { challengeId, expiresAt }` (constant) | `otp:num`, `otp:ip` | exempt | VALIDATION_FAILED, RATE_LIMITED |
| POST /admin/auth/verify | public | ADMIN-001 | `{ challengeId, code, totp? }` → `SESSION` (+ `gp_srt` cookie) \| `TOTP_ENROLMENT_REQUIRED` (`stepToken`, `otpauthUri`) | `otp-verify:ip`, `totp:staff` | exempt | OTP_INVALID, OTP_EXPIRED, OTP_LOCKED, OTP_ALREADY_USED, TOTP_INVALID, FORBIDDEN (enrolment refused, §6.1), RATE_LIMITED |
| POST /admin/auth/totp-enrolment | public with step token | ADMIN-001 | `{ stepToken, totp }` → `SESSION` | `totp:staff` | exempt | UNAUTHENTICATED, TOTP_INVALID, FORBIDDEN (enrolment refused), RATE_LIMITED |
| POST /admin/auth/refresh | staff refresh cookie | ADMIN-001 | → `{ accessToken, expiresAt }` + new cookie | `refresh:ip` | exempt | UNAUTHENTICATED |
| POST /admin/auth/logout | any staff (**OP-2**) | ADMIN-001 | → `204` | write | yes | UNAUTHENTICATED |
| GET /admin/me | any staff (**OP-2**) | ADMIN-001 | → `{ id, name, roles[] }` | — | — | UNAUTHENTICATED |
| POST /admin/staff | `@Staff(STAFF_CREATE)` | §3.5 (**OP-13**) | `{ name, phone, reason }` → `201 { staffUserId }` | write | yes | VALIDATION_FAILED, FORBIDDEN, STATE_CONFLICT (phone exists) |
| POST /admin/staff/{id}/role-grants | `@Staff(STAFF_ROLE_GRANT)` | §3.5 "Grant staff roles ✋" | `{ role, reason }` → `202 APPROVAL_REQUIRED { approvalId }` | write | yes | FORBIDDEN, NOT_FOUND, STATE_CONFLICT (already granted, DISABLED) |
| POST /admin/staff/{id}/role-grants/{role}/revoke | `@Staff(STAFF_ROLE_REVOKE)` | §3.5 | `{ reason }` → `202 APPROVAL_REQUIRED { approvalId }` | write | yes | FORBIDDEN, NOT_FOUND (role not held), STATE_CONFLICT (last two senior administrators) |
| GET /admin/approvals; POST /admin/approvals/{id}/approve \| /reject | backoffice-owned (**OP-15**), `@StaffSession()` | §3.5 ✋ | → `200 { items[] }`; approve, reject → `204` (§6.5) | write | yes | FORBIDDEN, NOT_FOUND |

Staff endpoints for the user commands of §6.4 are backoffice (P8-04a, P9-07b).

### 11.3 Account-status guard on user routes

Each user route declares the statuses it serves (metadata read by an access guard after the kernel `authz` guard):

| Status | Served |
|---|---|
| ACTIVE, RESTRICTED | Every access route. RESTRICTED limits come from the owning modules' use cases (`ACCOUNT_RESTRICTED`) |
| SUSPENDED | `GET /me`, `PATCH /me` (consents only), logout, logout-all, `GET /kyc/status`, and the routes App Flow §3.3 lists in other modules (their specs declare them). Shipments (v1.8): the owner reads `GET /shipments`, `GET /shipments/{id}`, and `POST /shipments/{id}/publish`, whose use case reports unpaid dues (`DUES_BLOCKED`) before the account status (shipments specification OP-5). Marketplace (v1.11): `POST /bookings` (P4-03) and `POST /bookings/{id}/accept` (P4-04), for the same reason (marketplace specification OP-4). Others → `403 ACCOUNT_SUSPENDED` |
| PENDING_DELETION | Built in P9-06 (arch §8.1: `FORBIDDEN`), except `PATCH /me` with `consents[]` only, which every status may send (§7.3; v1.3) |

---

## 12. Error codes

✓ = already named in an approved document. New names and the statuses of every domain code are **OP-3**. `extra` holds only the safe fields listed (platform spec §3.4).

| Code | Status | Raised by | `extra` |
|---|---|---|---|
| `OTP_INVALID` ✓ | 401 (schema §3.1) | verify: wrong code, unknown or superseded challenge | `attemptsLeft` |
| `OTP_EXPIRED` ✓ | 401 (schema §3.1) | verify after `expires_at` | — |
| `OTP_LOCKED` (new) | 401 | verify at the attempt limit | — |
| `OTP_ALREADY_USED` (new) | 409 | verify of a consumed challenge (AUTH-002 AC 1) | — |
| `OTP_NOT_SENT` (new) | 503 | WhatsApp send failed synchronously (AUTH-001) | `resendAfterSeconds` |
| `TOTP_INVALID` (new) | 401 | wrong, missing or replayed TOTP | — |
| `SELFIE_MISMATCH` ✓ | 403 | re-match failed | — |
| `PHONE_IN_USE` (new) | 409 | new number belongs to another account (**OP-10**) | — |
| `KYC_UNAVAILABLE` ✓ | 503 | provider down | — |
| `KYC_SESSION_NOT_ALLOWED` (new) | 409 | KYC start from a state that does not allow it | `kycStatus`, `retriesLeft` |
| `ACCOUNT_SUSPENDED` ✓ | 403 | status guard; `requireActive` | — |
| `ACCOUNT_RESTRICTED` ✓ | 403 | `requireActive` (used by P3+) | `restrictionReasons` |
| `RESTRICTION_NOT_LIFTABLE` (new) | 409 | staff lift of `DUES` | — |
| `STATE_CONFLICT` (new) | 409 | a command on an aggregate in the wrong state (arch §7.1 "zero rows → typed error") | `currentStatus` |
| `DELETION_BLOCKED` ✓, `DELETION_NOT_PENDING` ✓ | — | P9-06 | — |

Kernel codes (`VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`, `APPROVAL_REQUIRED`, …) are as platform spec §3.4.

---

## 13. Events

### 13.1 Emitted

Payloads are ids and non-personal facts (arch §7.5); every schema passes T-EVT-01.

| Event | When | Payload | Known subscribers |
|---|---|---|---|
| `access.user.restricted` ✓ | ACTIVE → RESTRICTED | `{ userId, reason, restrictionId }` | marketplace cascade (P4-07), comms |
| `access.user.suspended` ✓ | → SUSPENDED | `{ userId, stateEventId }` | marketplace cascade, comms |
| `access.user.reinstated` ✓ | RESTRICTED → ACTIVE; SUSPENDED → ACTIVE / RESTRICTED | `{ userId, status }` | marketplace resume publish (P4-07), comms |
| `access.kyc.verified` ✓ | → VERIFIED | `{ userId, kycRecordId, reverification, resumeAction?, resumeEntityId? }` | marketplace (P4-07), comms ("KYC result", P2 exit) |
| `access.kyc.reverify_required` ✓ | VERIFIED → REVERIFY_REQUIRED | `{ userId, kycRecordId, cause }` | marketplace cascade, comms |
| `access.recovery.rematch_failed` ✓ | re-match failed, or recovery without KYC | `{ userId, kycAttemptId?, purpose, cause: 'NO_MATCH' \| 'NO_KYC_ON_FILE' }` | backoffice support case (P6) |
| `access.kyc.in_review` (new) | → IN_REVIEW | `{ userId, kycRecordId, cause: 'INCONCLUSIVE' \| 'NAME_UNREADABLE' \| 'DUPLICATE_IDENTITY', matchedKycRecordId? }` | comms; trust duplicate-identity flag (P8) |
| `access.kyc.rejected` (new) | → REJECTED | `{ userId, kycRecordId, outcomeReason, retriesLeft }` | comms |
| `access.session.reuse_detected` (new) | refresh reuse | `{ subjectType, subjectId, familyId }` | trust FRAUD-001 `REFRESH_TOKEN_REUSE` flag (P8) |
| `access.user.personal_data_reset` (new) | PD-42 reset | `{ userId }` | shipments: delete never-published drafts (P3) |

### 13.2 Consumed

| Event | Handler | Effect |
|---|---|---|
| `platform.message.delivery_reported` (platform spec §14.8; only `subjectType = idn_otp_challenge`) | `access.record-otp-delivery` | §4.5 |

No scheduled jobs or sweepers in access in P2 (Plan §5).

---

## 14. Contracts offered to other modules

`modules/access/contracts` (arch §6.2). Commands run on the caller's transaction (`db.tx` joins).

| Contract | Kind | First caller |
|---|---|---|
| `restrict`, `liftRestriction`, `suspend`, `reinstate`, `requireReverify` | command | money P5, marketplace P4, trust P8, backoffice P9 |
| `requireActive`, `getUserStatus` (`idn_v_user_status`), `getKycStatus` (`kyc_v_kyc_status`) | read | shipments, network, marketplace, custody; money reads the view's `dues_restricted_since` (v1.12, money specification OP-18) |
| `compareLegalName(userId, candidate)` → `MATCH \| MISMATCH \| NOT_PRESENT \| NO_KYC_NAME` (v1.7, network specification OP-11): `NOT_PRESENT` for an empty candidate, `NO_KYC_NAME` without a verified legal name; normalised token comparison (case, punctuation, initials, order); the legal name never leaves access | read | network (ticket and licence name checks) |
| `otp.issue(userId, purpose, contextRef)`, `otp.consume(challengeId, code, purpose, userId, contextRef)`; `otp.takeVerifyLimit(ip)` (the §4.6 `otp-verify` limit for another module's verify route; v1.13) | command | money P5, custody P6, backoffice P9 |
| `rematch.start`, `rematch.submit`; `rematch.submitForOwner({ userId, purpose, contextRef }, providerRef)` (finds the attempt by the provider session the client returns and checks its owner, purpose and context before reading the result, else `NOT_FOUND`; v1.13) | command | money P5 (`BENEFICIARY_REMATCH`) |
| `markBeneficiaryChanged(userId)` (sets `beneficiary_changed_at` = now on the caller's transaction and returns it; `NOT_FOUND` for an unknown or DELETED account; PD-56) | command | money P5 (P5-08, only on replacement) |
| `getNotificationPreferences(userIds[])` | read | comms P2-09 |
| `getContactForNotification(userId, notificationId)` | read (logged) | comms P2-09 |
| `getPublicIdentity(userId)` (first name, last-name initial, KYC badge) → `{ firstName, lastNameInitial, kycVerified } \| null` (`kycVerified` = KYC status VERIFIED now; `null` for an unknown or DELETED account; v1.3) | read | marketplace, network |
| `getPublicIdentities(userIds[])` → map of user id → the same `{ firstName, lastNameInitial, kycVerified }`, one query; unknown and DELETED accounts are absent (v1.10, marketplace specification OP-9) | read | marketplace matching P4-02 |
| `kyc.listInReview`, `kyc.getForReview` (logged reveal), `kyc.decideReview` (`AccessKycReview`, §8.7, v1.9) | read / command | backoffice P3-10a |
| `ActorResolver` implementation | kernel port | platform `authz` |

---

## 15. Names, config and constants

**Config keys used** (all exist in contracts `config.ts`): `CFG-OTP-TTL`, `CFG-OTP-MAX-ATTEMPTS`, `CFG-OTP-RESEND-COOLDOWN`, `CFG-OTP-RATE-LIMIT`, `CFG-SESSION-IDLE`, `CFG-SESSION-MAX`, `CFG-STAFF-SESSION-IDLE`, `CFG-MIN-AGE`, `CFG-KYC-MAX-RETRIES`, `CFG-RECYCLED-NUMBER-DAYS`. Read (not owned): none. No new `CFG-*` key and no switch key.

**New names for `packages/contracts`** (added in the task that first uses each):

| Kind | Names |
|---|---|
| Error codes | `OTP_LOCKED`, `OTP_ALREADY_USED`, `OTP_NOT_SENT`, `TOTP_INVALID`, `PHONE_IN_USE`, `KYC_SESSION_NOT_ALLOWED`, `RESTRICTION_NOT_LIFTABLE`, `STATE_CONFLICT`; plus the ✓ codes of §12, which are named in documents but not yet in code |
| Events | `access.kyc.in_review`, `access.kyc.rejected`, `access.session.reuse_detected`, `access.user.personal_data_reset`; plus the six ✓ events |
| Staff commands | `STAFF_CREATE`, `STAFF_ROLE_GRANT`, `STAFF_ROLE_REVOKE`, `USER_RESTRICT`, `USER_SUSPEND`, `USER_LIFT_RESTRICTION`, `USER_REINSTATE`, `KYC_REQUIRE_REVERIFY` |
| State and enum names | account, restriction, OTP purpose, session revoke reason, KYC status, method, attempt purpose and status, face-reference kind, dedup signal type, consent kind, staff role (as schema §5); suspension reason codes (**OP-23**); KYC outcome reasons `DOCUMENT_UNREADABLE`, `FACE_MISMATCH`, `LIVENESS_FAILED`, `UNDER_AGE`, `PROVIDER_REJECTED`; reverify causes `RISK_FLAG`, `DOCUMENT_EXPIRED`, `OPS_REQUEST`; staff outcome reasons (v1.9) `DUPLICATE_IDENTITY`, `SUSPECTED_FRAUD`, `OTHER`, `RESUBMISSION_REQUESTED` |
| Constants | `ACCESS_TOKEN_TTL_SECONDS` 600, `OTP_REQUEST_MIN_MS` 600, `STEP_TOKEN_TTL_SECONDS` 600, `STAFF_SESSION_MAX_HOURS` (**OP-14**), `APPROVAL_TTL_HOURS` (**OP-15**), `LEGAL_DOCUMENTS` (§7.3), `MARKETING_CONSENT_VERSION` (§7.2), `DISPLAY_FIRST_NAME_LENGTH`, `EMERGENCY_CONTACT_NAME_LENGTH` (§7.1), rate limits of §4.6 |
| Crypto | blind-index kind `SESSION` (**OP-8**) |
| KYC (v1.4) | `KYC_IN_REVIEW_CAUSES` (`INCONCLUSIVE`, `NAME_UNREADABLE`, `DUPLICATE_IDENTITY`), `KYC_REMATCH_PURPOSES`, `KYC_RESUME_ACTIONS` (§8.2), `KYC_STUB_OUTCOMES` (§8.1), `KYC_ADAPTERS` (`stub`), rate limit `KYC_SESSION_USER_RATE_LIMIT` (§4.6) |
| Recovery (v1.5) | `SELFIE_STEP_PURPOSES`, `REMATCH_FAILURE_CAUSES` (`NO_MATCH`, `NO_KYC_ON_FILE`), `REINSTATED_STATUSES` (`ACTIVE`, `RESTRICTED`), `SELFIE_STUB_OUTCOMES`, rate limit `SELFIE_STEP_RATE_LIMIT` (§9 Detail) |
| Restrictions (v1.6) | `RESTRICTION_ACTORS` (who-may table, §3.2); state-event cause `RESTRICTION_LIFTED` (§10 Detail) |
| KYC review (v1.9) | `KYC_REVIEW_DECISIONS`, `KYC_REVIEW_REJECT_REASONS`, `KYC_FINAL_REJECT_REASONS`, `KYC_RESUBMISSION_REASONS` (§8.7; backoffice §8.1) |
| Env | `JWT_SIGNING_KEYS`, `JWT_ACTIVE_KID`; `KYC_ADAPTER` (v1.4, §8.1) |

---

## 16. Stubs, fakes and test doubles

| Dependency | In P2 tests and local development |
|---|---|
| Messaging (WhatsApp) | Console adapter locally (logs a code in `local` only, never in `ci` logs uploaded as artefacts); fake adapter in tests that records sends and can fail or emit delivery reports; Meta test number with verified staff phones on staging (platform spec §14, decision record §5) |
| KYC provider | `StubKycAdapter` (§8.1); a fake in unit tests |
| Approvals | `adm_pending_approval` store from P2-05; the kernel in-memory store before it |
| Shipments drafts (PD-42) | Not present in P2; T-REC-03 asserts the event only |
| Notifications | Comms consumer from P2-09; until then tests assert the outbox rows |
| Time | `TestClock` (platform spec §3.2) for TTLs, cooldowns, idle and absolute expiry, the 90-day rule, the 30-s cache |
| Postgres | Testcontainers (platform spec §10) |

---

## 17. Requirement-to-test map

"Int" = integration test against Testcontainers Postgres through HTTP. "E2E" = Playwright on the web app (P2-10/P2-12). Acceptance criteria owned by later phases are listed with their owner, so every criterion of the PRD rows in scope has a place.

| Requirement | Test | Level |
|---|---|---|
| AUTH-001 AC 1: one active challenge, code sent on WhatsApp | **T-OTP-01** request → exactly one open challenge for `(phone_hmac, LOGIN)`; fake messaging got one WhatsApp send with the code | Int |
| AUTH-001 rule: new challenge invalidates the older one | **T-OTP-02** second request after the cooldown → first SUPERSEDED, its code fails `OTP_INVALID` | Int |
| AUTH-001 AC 2 (P2-12 webhook): failure recorded, no SMS, resend after cooldown | **T-OTP-03** fake delivery report "failed" → failure recorded on the challenge, no second send of any kind; resend before the cooldown → 429, after → new challenge; synchronous failure → `OTP_NOT_SENT` and recorded | Int |
| AUTH-001 AC 3: rate limit, no code, same message | **T-OTP-04** `CFG-OTP-RATE-LIMIT` + 1 requests → 429, no send, identical body for known and unknown numbers | Int |
| AUTH-001 AC 4; P2-12 enumeration-safe timing | **T-OTP-05** known vs unknown: byte-identical body; 200 requests each, duration distributions within the same class (both ≥ `OTP_REQUEST_MIN_MS`, medians within 50 ms) | Int |
| P2-12 send-to-delivery time recorded (NFR-PERF-04 input) | Covered by platform **T-MSG-12** (`messaging.otp_delivery_seconds` from `plt_message_dispatch`); access part: **T-OTP-06** a `DELIVERED` report for a challenge changes nothing on it, a report for another `subjectType` is ignored | Int |
| AUTH-002 AC 1; P2-12 concurrent OTP verify | **T-OTP-07** two parallel correct verifies → one session, the other `OTP_ALREADY_USED` | Int |
| AUTH-002 AC 2: expired code fails | **T-OTP-08** correct code after `CFG-OTP-TTL` → `OTP_EXPIRED`, no session | Int |
| AUTH-002 wrong code, lock at limit | **T-OTP-09** wrong code → `attemptsLeft` decreases and survives the 4xx (after-rollback hook); at `CFG-OTP-MAX-ATTEMPTS` → `OTP_LOCKED`, correct code then fails | Int |
| AUTH-002 AC 3: first-time number, consent recorded | **T-AUTH-01** verify for a new number → one `idn_user` ACTIVE, `usr_profile`, `kyc_record` NOT_STARTED, `usr_consent` TERMS and PRIVACY with the sent versions, state event `SIGN_UP` | Int |
| AUTH-002 suspended login | **T-AUTH-02** SUSPENDED user logs in → session; `PATCH /me/preferences` → `ACCOUNT_SUSPENDED`; `GET /me` works | Int |
| AUTH-003 AC 1: revoked session → 401 | **T-SES-01** logout then call → 401 at once on the same instance; another instance within 30 s (`TestClock`); staff → 401 at once everywhere | Int |
| AUTH-003 AC 2; P2-12 refresh reuse | **T-SES-02** refresh token used twice → every session of the family revoked (`REUSE`), `access.session.reuse_detected` emitted, cookie cleared; concurrent double refresh → same | Int |
| AUTH-003 rotation and expiry | **T-SES-03** refresh rotates (new row, parent rotated, same absolute expiry); after idle or absolute expiry → 401 | Int |
| AUTH-003 logout, logout-all, revocations | **T-SES-04** logout revokes one; logout-all revokes all; suspension, phone change, recovery revoke all with their reasons | Int |
| AUTH-003 two tabs | **T-SES-05** two tabs refresh at the same moment → both stay signed in (Web Locks) | E2E |
| P2-12 CSRF | **T-SEC-01** each user and staff mutation with cookies only → 401; refresh with a foreign `Origin` → 401 | Int |
| P2-12 admin host isolation; ADMIN-001 separate host | **T-SEC-02** user token on `/api/v1/admin/*` → 401; staff token on user routes → 401; app host does not proxy `/api/v1/admin/*`; admin host serves only admin routes; cookies host-only | Int + E2E |
| AUTH-004 AC 1: failed selfie → no change, support case | **T-REC-01** recovery and phone change with a non-matching selfie → phone unchanged, `SELFIE_MISMATCH`, `access.recovery.rematch_failed` emitted. The support case itself: backoffice handler test in P6 | Int |
| AUTH-004 AC 2: phone change → sessions revoked, hold applied | **T-REC-02** matching selfie → phone replaced, `phone_changed_at` set, all sessions revoked, KYC still VERIFIED, no `reverify_required` (PD-45). Payout refusal during the hold: money tests (P5/P8) | Int |
| AUTH-004 AC 3: no-KYC inactive > 90 days cleared before home | **T-REC-03** login after 91 days → profile personal fields NULL and saved recipients gone before the session is returned, `needsProfile`, `access.user.personal_data_reset` emitted. Drafts: shipments handler test in P3 (**OP-22**) | Int |
| AUTH-004 recycled with KYC | **T-REC-04** match → session; no match → no session, event; a second SUBMIT with the same step token → 401 | Int |
| AUTH-004 no KYC on file, recovery | **T-REC-05** `SUPPORT_NEEDED`, event with `NO_KYC_ON_FILE`, phone unchanged | Int |
| AUTH-004 new number in use | **T-REC-06** → `PHONE_IN_USE` after the OTP step only | Int |
| AUTH-005 AC 1, 2, 4, 5, 6 (cascade, publish, accept, pickup, delivery) | Owned by marketplace P4-07, shipments/network P3, custody P6. Access part: **T-RST-05** suspend emits `access.user.suspended` once, revokes sessions; **T-RST-06** `requireActive` → `ACCOUNT_SUSPENDED` | Int / Unit |
| AUTH-005 AC 3: restricted → `ACCOUNT_RESTRICTED` with open reasons | **T-RST-07** `requireActive` on a user with `DUES` and `RISK` open → `ACCOUNT_RESTRICTED`, `restrictionReasons` = both. Publish/request/offer/accept use it from P3/P4 | Unit + Int |
| P2-08a: two reasons, lift one → still RESTRICTED | **T-RST-01** open `STAFF` and `RISK`, lift `RISK` → RESTRICTED, `status_reason` = `STAFF`, no `reinstated`; lift `STAFF` → ACTIVE, `reinstated` once | Int |
| P2-08a / PD-58: staff lift of `DUES` rejected | **T-RST-02** STAFF lift `DUES` → `RESTRICTION_NOT_LIFTABLE`, row still open; direct SQL with a STAFF lifter violates the CHECK | Int |
| P2-08a: `restrictionReasons[]` lists every open reason | **T-RST-03** three open reasons → `GET /me` lists all, ordered `DUES`, `RELIABILITY`, others | Int |
| arch §8.1 idempotent restrict, one cascade | **T-RST-04** restrict twice with the same reason → one row, one event; second reason → no event | Int |
| arch §7.1 RESTRICTED never overrides SUSPENDED; reinstate ✋ | **T-RST-08** restrict a SUSPENDED user → row only; reinstate (two SAs) → RESTRICTED; same SA approving → FORBIDDEN | Int |
| P2-10/P2-12 banner order with `DUES` + `RISK` | **T-RST-09** banner shows the dues text first; `/account/status` lists `DUES` then `RISK` | E2E |
| USER-001 profile rules | **T-PRF-01** name 2–40; read-only after KYC; emergency phone normalised and encrypted; `needsProfile` until named | Int |
| USER-002 WhatsApp opt-in with time and version; marketing off by default | **T-PRF-02** opt-in sets time, version and a `WHATSAPP` consent row; opt-out writes `accepted = false`; marketing defaults false | Int |
| USER-003 Send / Travel tabs | **T-PRF-03** `/home` shows both tabs; Travel shows onboarding steps | E2E |
| PRIV-001 versioned consents at sign-up, KYC purpose notice, re-consent | **T-PRF-04** sign-up records TERMS and PRIVACY; KYC start records KYC_PURPOSE; raising `minimumAccepted` → `reconsent[]` set until `PATCH /me { consents }` | Int |
| KYC-001 AC 1: KYC NOT_STARTED + Publish → KYC, draft kept | Owned by shipments/network (P3) and the web gate. Access part: **T-KYC-05** `resume` stored and returned in `access.kyc.verified` | Int |
| KYC-001 auto-pass, retries, states | **T-KYC-01** pass → VERIFIED, name replaced, face reference stored; fail → REJECTED and `retries_used + 1`; after `CFG-KYC-MAX-RETRIES` → `KYC_SESSION_NOT_ALLOWED`; provider down → `KYC_UNAVAILABLE`, state unchanged | Int |
| KYC-001 AC 2: duplicate → IN_REVIEW with flag | **T-KYC-02** second account with the same document signal → IN_REVIEW, dedup signal row, `access.kyc.in_review { DUPLICATE_IDENTITY }` | Int |
| KYC-001 AC 3: no full Aadhaar in storage or logs | **T-KYC-03** stub payload with a 12-digit number → number absent from every `app` table dump and captured logs | Int |
| KYC-001 minimum age | **T-KYC-04** age < `CFG-MIN-AGE` → outcome per **OP-17** | Int |
| KYC-003 re-verification | **T-KYC-06** `requireReverify` → REVERIFY_REQUIRED, event once; new session → PENDING → VERIFIED with `reverification: true` | Int |
| ADMIN-001 OTP + TOTP | **T-STF-01** correct OTP + TOTP → staff session; wrong TOTP → `TOTP_INVALID`, OTP not consumed, one attempt counted; replayed step → `TOTP_INVALID` | Int |
| ADMIN-001 idle timeout | **T-STF-02** no activity for `CFG-STAFF-SESSION-IDLE` → 401; activity slides it | Int |
| ADMIN-001 TOTP enrolment, seed | **T-STF-03** seed refuses one person or an existing SA; enrolment confirms the first code; enrolment outside the window refused (**OP-14**) | Int |
| §3.5 grant staff roles ✋ | **T-STF-04** grant proposed by SA A, approved by SA B → grant row with both ids; A approving → FORBIDDEN; revoke → sessions revoked | Int |
| Admin common AC 1: 403 and logged | **T-STF-05** generated authorisation matrix over every access staff command: wrong role → 403 and `AUTHZ_DENIED` | Int |
| Admin common AC 2; BR-19: audit with actor, reason, before/after | **T-STF-06** each access staff command writes one audit row in its transaction with masked before/after | Int |
| NFR-SEC-02 field encryption; NFR-PRIV-02 | **T-DB-ACC-01** phone, names, email, emergency contact, TOTP secret, legal name, DOB stored only as ciphertext; logs of every test contain no phone or code | Int |
| Schema checks | **T-DB-ACC-02** partial unique indexes and CHECKs of §2.1 reject bad rows; T-DB-03 grants; T-DB-05 registry | Int |
| Events without personal data | T-EVT-01 (platform) covers the access events | Unit |
| **P2 exit** | **T-E2E-01** on staging: a staff tester logs in with a real sandbox WhatsApp OTP, completes stub KYC, sees the KYC notification, logs out of all devices; staff logs in with TOTP | E2E (staging) |

Deferred to their owners: AUTH-006 (all three AC) and PRIV-002 → P9-06; KYC-002 → P3-10a; KYC-004 → money P5; KYC-005 → network P3; ADMIN-003 user search and reveal → P9-07b.

---

## 18. Open points for approval

Each point needs an answer at approval. "Accept" means the recommendation is applied; items marked **doc change** are then written into the named approved document in the same pull request as the code (architecture §19 steps 3–4).

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | Login routes must be public, but platform spec §7.4 allows `@Public()` only for health, meta and webhooks. Arch §9.1 says every mutation needs `Idempotency-Key`, but public auth routes have no actor to key on. `POST /auth/phone-change` serves both logged-out and logged-in callers on one path (arch §9.5) | Accept: `@Public()` also for the access auth routes listed in §11; those routes are idempotency-exempt as listed (platform spec §4.1 allows module lists); `/auth/phone-change` is public and reads an optional user token itself. **Doc change:** one line in platform spec §7.4 |
| **OP-2** | Staff routes that any staff member may call (`GET /admin/me`, logout) have no command; the kernel `@Staff(command)` needs one | Accept: a kernel decorator `@StaffSession()` (any active staff member, no command, no audit). **Doc change:** platform spec §7.4 |
| **OP-3** | New error codes (§12) and HTTP statuses for domain codes that documents name without a status (`SELFIE_MISMATCH`, `KYC_UNAVAILABLE`, `ACCOUNT_SUSPENDED`, `ACCOUNT_RESTRICTED`) | Accept the names and statuses in §12. **Doc change:** architecture §9.1 (new names, §19 step 4) |
| **OP-4** | Arch §7.2 ranks only `idn_user` and `idn_restriction` for access; access also locks `kyc_record`, `idn_session` (bulk revoke), `usr_profile`, `usr_saved_recipient`, `idn_staff_user`, `idn_staff_role_grant` | Accept: rank 1 becomes `idn_user` → `idn_restriction` → `kyc_record` → `usr_profile` → `usr_saved_recipient` → `idn_session`; staff rows `idn_staff_user` → `idn_staff_role_grant` → `idn_session` after rank 0 approvals. **Doc change:** architecture §7.2 and the `lockSet` rank table |
| **OP-5** | Arch §8.1 and AUTH-001 AC 2 require delivery failures to be recorded **on the challenge**, and P2-12 requires the send-to-delivery time; `idn_otp_challenge` has no column for either | Accept: add one column `delivery_failed_at timestamptz NULL`, as platform spec OP-10. Send and delivery times and the WhatsApp message id stay in the kernel's `plt_message_dispatch` (platform spec §14.4, its OP-9), and the send-to-delivery metric is platform's. **Doc change:** schema §5.5 |
| **OP-6** | `usr_profile` is 1 : 1 with the account, but at sign-up the first name is unknown, and PD-42 clears it again | Accept: create `usr_profile` with the account; `display_first_name` NULL means "profile incomplete" (the App Flow §3.3 gate). **Doc change:** schema §5.2 |
| **OP-7** | Schema §3.5 deletes `usr_saved_recipient` rows (PD-42, deletion), but schema §12 grants `DELETE` on no non-kernel table | Accept: `DELETE` on `usr_saved_recipient` for `api_rw` only. **Doc change:** schema §12, platform spec §2.2 grant rule |
| **OP-8** | `refresh_token_hmac` needs an HMAC key; the kernel blind-index kinds have none for sessions | Accept: new kind `SESSION` in `BLIND_INDEX_KEYS`. **Doc change:** platform spec §7.1 |
| **OP-9** | The selfie step (recycled number, recovery, phone change) and staff TOTP enrolment need a short-lived proof that the OTP step passed, without a session; schema §3.1 defines `typ` as `user` \| `staff` only | Accept: JWT `typ = step` with `purpose` and challenge id, 10 min, refused by every route except §11's step routes. **Doc change:** schema §3.1 |
| **OP-10** | Logged-out recovery: App Flow §3.2 asks only for the new number, but the old account cannot be found from a new number and a selfie (no 1 : N face search). Also undefined: the new number already belongs to another account | Accept: `/recover` also asks for the old number (constant response; an unknown old number ends in the same "We'll help you through support" page, with no case because there is no account). A new number in use → `PHONE_IN_USE` after the new number's OTP, and support handles it. **Doc change:** App Flow §3.2 |
| **OP-11** | Arch §8.1 lists OTP budgets per number, IP, device, prefix and global, but only the per-number value exists (`CFG-OTP-RATE-LIMIT`); "device" has no defined identifier | Accept: platform `messaging` owns all OTP send budgets and their values (platform spec §14.6 and its OP-11); access supplies the device id: an `HttpOnly` first-party cookie `gp_did` (random 128 bits) hashed into `device_hash` (§4.6). Tune before Stage P. No doc change |
| **OP-12** | Resume after KYC needs the action and entity to travel with the KYC result, so marketplace can resume and the notification can deep-link; no column is named for it | Accept: keep `resume` in `kyc_attempt.context_ref` (`resume:<action>:<entityId>`) and carry it in `access.kyc.verified`. No doc change (detail) |
| **OP-13** | Staff accounts must exist before a role is granted, and an approval payload may hold no personal data (schema §8.4), so name and phone cannot wait in a pending grant. PRD §3.5 has no "create staff account" row | Accept: new command `STAFF_CREATE` (SA, ⚠ one person; the account has no roles, so no power until a ✋ grant). **Doc change:** PRD §3.5 row, App Flow §11.2 |
| **OP-14** | Staff details with no rule: (a) TOTP enrolment for new staff; (b) absolute staff session lifetime (`CFG-SESSION-MAX` 90 days is a user value); (c) seed grants have no grantor or approval | Accept: (a) enrolment at first login, only within 72 h after the first role grant is approved (or after the seed), else a senior administrator must reset it (later command); (b) 12 h constant [PROPOSED]; (c) seed grants with NULL `granted_by`, `approved_by`, `approval_id`, at least two SAs, audited as SYSTEM. **Doc change:** schema §5.7 (nullability note) |
| **OP-15** | Role grants need an approve step in P2, but approval endpoints and screens are placed in P9 (arch §16 step 9); no approval expiry is defined | Accept: P2-05 builds the backoffice-owned `GET /admin/approvals`, `POST /admin/approvals/{id}/approve` and `/reject` (screens stay P9-07); approval TTL 24 h constant [PROPOSED]. **Doc change:** Plan P2-05 wording |
| **OP-16** | The Stage A KYC stub needs a way for the tester to choose the outcome; arch §9.5 lists no such route | Accept: `POST /kyc/sessions/{id}/stub-result`, registered only when the stub adapter is active and `APP_STAGE = alpha`; listed by the stage guard test. No doc change (test-only route) |
| **OP-17** | KYC-001 does not say what happens when age < `CFG-MIN-AGE` or the name is unreadable, and its "attempt queued and retried" on provider failure has no job in Plan §5 | Accept: under age → REJECTED (`UNDER_AGE`), counted as a retry; name unreadable → IN_REVIEW; Stage A returns `KYC_UNAVAILABLE` at once, and the queued retry job (`access.kyc-retry`) is built with the real adapter before Stage P. **Doc change:** Plan §5 (one job) |
| **OP-18** | PRIV-001 asks for re-consent on material changes, but no document says whether the server blocks actions until then, or where versions live | Accept: versions in contracts `LEGAL_DOCUMENTS` (changed by reviewed PR); the web gate enforces re-consent; the server reports `reconsent[]` but does not block in the pilot. No doc change |
| **OP-19** | USER-001 lists a profile photo (no column) and "email verified by link" (no email sender exists; PD-59 channels are WhatsApp and on-screen) | Accept: no profile photo in the pilot; email stored unverified (`email_verified_at` stays NULL) until an email channel is decided by a new PD. **Doc change:** PRD USER-001 note |
| **OP-20** | R-08 and the decision record (R3) promise a status message on login during a WhatsApp outage; no endpoint exposes the messaging incident to a logged-out client | Covered by platform spec §14.9: `GET /api/v1/meta` adds `messagingIncident: boolean` (cached at most 30 s). The login page shows the status message (P2-10). No change here |
| **OP-21** | Arch §8.1 scopes the refresh cookie to `/api/v1/auth/refresh`; staff routes live under `/api/v1/admin/` (arch §9.2) | Accept: staff refresh at `/api/v1/admin/auth/refresh` with cookie `gp_srt` scoped there. **Doc change:** one phrase in architecture §8.1 |
| **OP-22** | PD-42 says drafts are cleared "before the home screen is shown", but drafts are shipments rows (L4), which access cannot touch | Accept: `access.user.personal_data_reset` → shipments handler deletes never-published drafts (P3); the criterion is met when the handler has run (seconds). No doc change |
| **OP-23** | `status_reason` while SUSPENDED has no defined values | Accept: `RISK`, `RELIABILITY`, `DISPUTE`, `STAFF` (the triggers of arch §7.1). New names only |
| **OP-24** | AUTH-003 AC 1 says "any API call" returns 401 after revocation, while arch §8.1 allows ≤ 30 s staleness for users | Accept arch §8.1 as the bound: immediate on the revoking instance and for staff, ≤ 30 s elsewhere (T-SES-01). No doc change |

---

## 19. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 11 Dec 2026 | First draft for product-owner review, against PRD v2.5, Architecture v1.6, Schema v1.3, App Flow v1.2, Implementation Plan v1.4 and platform specification v1.4 (PD-59 WhatsApp-only messaging) |
| 0.2 | 11 Dec 2026 | Aligned with platform specification v1.5 §14 before approval: messaging port and `SendResult`, `platform.message.delivery_reported`, webhook path, OTP budgets owned by platform, notification contracts with access |
| **1.0** | 11 Dec 2026 | **Approved by the product owner**; every open point accepted as recommended |
| **1.1** | 12 Dec 2026 | **Approved with the P2-04 pull request** (details found while building sessions): the verify request carries `phone`, checked against the challenge's `phone_hmac` (§4.3, §11.1); legal versions are dates `YYYY-MM-DD` and `reconsent[]` also lists a missing or refused `TERMS` / `PRIVACY` (§7.3); logout revokes every unrevoked row of the session's family (§5.3) |
| **1.2** | 12 Dec 2026 | **Approved with the P2-05 pull request** (details found while building staff login, the seed and approvals): §6.1 unknown and DISABLED staff numbers (same budget, cooldown bucket, padding), seeded secrets confirmed at the first verify, enrolment refusals (`FORBIDDEN`), missing `totp`, TOTP parameters; §6.3 seed limits and audit; §6.4 reason-code format, `revoked_by` = proposer, at least two senior administrators, grant refusals; §6.5 status CHECKs, list and decision endpoints, orphan checks; §2.4 ranks (arch v1.9); §11.2 responses and errors |
| **1.3** | 12 Dec 2026 | **Approved with the P2-06 pull request** (details found while building the profile): §7.1 field rules, the read-only name while `verified_at` is set, status re-checked under the lock; §7.2 only a change writes, `MARKETING_CONSENT_VERSION`; §7.3 `consents[]` rules; §7.4 `profile` fields, `retriesLeft`, no access log for own data; §2.4 profile and preference locks with the OP-4 rank-1 order (arch v1.10); §9.5 contracts built in P2-06; §11.1, §11.3 `PATCH /me` statuses, `GET /me/preferences` errors; §14 `getPublicIdentity` shape; §15 names. OP-19 written into PRD v2.7 USER-001; App Flow v1.4 §3.1 re-consent call |
| **1.4** | 12 Dec 2026 | **Approved with the P2-07 pull request** (details found while building KYC with the stub): §8.1 `KYC_ADAPTER` and the stub's refusal in pilot, port details (`attemptRef`, unfinished results, the unavailable error), stub outcomes; §8.2 purpose-version rule, locks and status re-check, abandoned attempts, `SESSION_STARTED` event only on a change, `KYC_RESUME_ACTIONS`; §8.3 locks, duplicate signals and the concurrent-verify fallback, decision order, readable name, stored values, attempt and state-event values; §8.5 locks, actor, audit by staff callers; §8.6 contract shapes; §11.1 stub-route and session errors; §15 names. KYC events and codes written into architecture v1.11 (§7.5, §9.1) |
| **1.5** | 12 Dec 2026 | **Approved with the P2-08 pull request** (details found while building recovery, recycled numbers, phone change and suspend): §9 "Detail (v1.5)" — recycled check and PD-42 reset scope, step-token binding (`step:<challengeId>` attempt context), one SUBMIT per token, the new number on SUBMIT, `PHONE_IN_USE` checks, unknown old number, phone-change request body and validation, mismatch commit, stub selfie route, `selfie:step` limit, suspend actors and audit, reinstate proposal and handler; §11.1 verify, phone-change and selfie rows and the stub row; §15 recovery names. Recovery codes and `access.user.personal_data_reset` written into architecture v1.12 (§7.5, §9.1) |
| **1.6** | 12 Dec 2026 | **Approved with the P2-08a pull request** (details found while building the restriction model): §10 "Detail (v1.6)" — results of `restrict` and `liftRestriction`, staff roles (`USER_RESTRICT`, `USER_LIFT_RESTRICTION`), check order, state-event causes (`RESTRICTION_LIFTED`), audit of staff calls only, notes, concurrency, `requireActive` for PENDING_DELETION (`FORBIDDEN`) and DELETED or unknown (`NOT_FOUND`); §15 restriction names. `ACCOUNT_RESTRICTED` and `RESTRICTION_NOT_LIFTABLE` written into architecture v1.13 (§9.1) |
| **1.7** | 14 Dec 2026 | **Approved with the P3-04 pull request** (network specification OP-11): §14 read contract `compareLegalName(userId, candidate)` → `MATCH \| MISMATCH \| NOT_PRESENT \| NO_KYC_NAME` (normalised token comparison: case, punctuation, initials and order ignored); the legal name never leaves access |
| **1.8** | 28 Dec 2026 | **Approved with the P3-06 pull request** (shipments specification OP-5, OP-14): §11.3 SUSPENDED accounts are served on the parcel owner reads and on parcel publish, so the publish use case reports `DUES_BLOCKED` first; §2.1 `usr_saved_recipient` is not written in P3 (no saved-recipient picker until a later phase) |
| **1.9** | 28 Dec 2026 | **APPROVED by the product owner with the P3-10a pull request** (backoffice specification OP-1, OP-9, OP-10): §3.5 manual decisions (reject counts one retry, duplicate identity and suspected fraud use all; resubmission request counts none); §8.1 port `getReviewMaterial(providerRef)` with the face template reference a manual approval stores; §8.7 contract `AccessKycReview` (`listInReview`, `getForReview` with logged reveal, `decideReview`, incl. the under-age refusal and the staff-entered identity's dedup key); §14 and §15 names |
| **1.10** | 29 Dec 2026 | **APPROVED by the product owner with the P4-02 pull request** (marketplace specification OP-9): §14 adds `getPublicIdentities(userIds[])`, the batch form of `getPublicIdentity` for match lists. No other change |
| **1.11** | 29 Dec 2026 | **APPROVED by the product owner with the P4-03 pull request** (marketplace specification OP-4): §11.3 — `POST /bookings` and `POST /bookings/{id}/accept` serve SUSPENDED accounts so that their use cases report `DUES_BLOCKED` before the account status. No other change |
| **1.12** | 31 Dec 2026 | **APPROVED by the product owner with the P5-07 pull request** (money specification OP-18): §2.2 — `idn_v_user_status` adds `dues_restricted_since` (migration `20261231130000_user_status_dues_since`); §14 — money reads it for traveler write-off candidates |
| **1.13** | 31 Dec 2026 | **APPROVED by the product owner with the P5-08 pull request** (money specification §12.1): §14 — `otp.takeVerifyLimit(ip)` for the beneficiary verify route; `rematch.submitForOwner` (the selfie session the client returns, owner-checked); `markBeneficiaryChanged` as built (returns the time set) |
| **1.14** | 31 Dec 2026 | **APPROVED by the product owner with the P5-10 pull request** (money specification §14.1): §8.1 stub row and §11.1 endpoint row — alpha-only `POST /kyc/rematch/{id}/stub-result` for the payout-account selfie stub panel. No other change |
| **1.15** | 1 Jan 2027 | **APPROVED by the product owner with the P6-03 pull request** (custody specification OP-4): §10 — note on marketplace's pickup account check: reads `idn_v_user_status` (`status`, `open_reasons`, `dues_restricted_since`) and `kyc_v_kyc_status`; a traveler whose only open reason is `DUES` may pick up bookings confirmed before `dues_restricted_since`. No access code change |

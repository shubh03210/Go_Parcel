# GoParcel — Module Specification: `comms` part 2 (masked calling, quick messages, live-location relay, timeline, analytics, in-app notification endpoints)

| | |
|---|---|
| Version | **0.1 — DRAFT** |
| Status | Draft for product-owner approval (P7 spec gate, Plan §2.1, architecture §19). Nothing here is built until approved. Open points §20 are decided at approval; accepted doc changes are written in the pull request of the task that needs them |
| Date | 2 Jan 2027 |
| Covers | Implementation Plan v1.24 tasks **P7-01** (comms-owned tables only: `ntf_masked_call_session`, `ntf_call_record`, `ntf_quick_message`, `trk_timeline_event`, `trk_analytics_event` partitioned and added to `platform.partitions`), **P7-06** (masked calling, quick messages, live-location relay), **P7-07** (timeline and analytics consumers; `GET /notifications`, `POST /notifications/read`), the comms screens of **P7-08** (`/notifications` and the header bell, the `/deliveries/:id` timeline, call / quick-message / location UI on the booking, handover and recipient pages) and the comms rows of **P7-09** (tests). The rest of P7 (cancellations, missed delivery and return, completion, custody reopen, ratings, `bkg_cancellation_review`, `bkg_address_meeting`, the booking / missed / rate / receipt screens and the notification templates of those outcomes) is the **marketplace part 2 spec** |
| Sources | PRD v2.20 HAND-001, HAND-002, HAND-005, HAND-006, TRACK-001, TRACK-002, NOTIF-001 … NOTIF-004, PRIV-003, NFR-OBS-03, §10 open legal questions ("Call recording"), §11 KPIs, §12.1 Stage A, INT-05, BR-42, D-13, D-14, PD-12, PD-29, PD-57, PD-59, Appendix A `CFG-MASKED-CALL-WINDOW-HOURS`; Architecture v1.47 §6.1 (layer C), §6.3, §6.4 `messaging`, §7.5, §8.8 (masked-call teardown as outbox events), §8.9 (seat reveal and approach, live location, AD-30 relay, PD-29 ops code), §8.13, §9.2, §9.5 (call, messages, location, notifications rows), §10.3, §14.4, AD-23, AD-29, AD-30, AD-38, X-2, spike budget note (one LISTEN connection per API instance); Database Schema v1.22 §1.2, §1.3a (partitions), §3.4, §8.5, §10 (`ntf_call_record` 180 days, `trk_analytics_event` 24 months, timeline kept), §12 (`app.plt_ensure_partitions`); App Flow v1.16 §2.1 (bell), §2.4, §2.5, §4, §5.4, §5.5, §6.6, §6.8, §7, §9 (`CALLING_UNAVAILABLE`, `LOCATION_NOT_ACTIVE` copy), §10, §12 (Stage A "Masked calling, quick messages: Sandbox"); Implementation Plan v1.24 §2.1, P7 (Gate, rows, Exit); TRD v1.6 TD-10, TD-12, TD-20; platform specification v1.15 §2.2, §2.3, §4, §5, §5.7 (`platform.partitions`), §7.1, §7.5, §9, §14 (messaging; "masked calling is added before P7-06"); comms specification v1.2 (part 1: §1.2, §2, §3.4, §5, §6, §8, §14 T-NTF-26/27, §15 OP-7/OP-9/OP-10); custody specification v1.8 §4.2, §8.2, §10, §12.2 (OP-19 hidden buttons), §16.1, §19; access specification v1.15 `getContactForNotification`; shipments specification v1.6 `getRecipientContact`. Code read for exact names: `apps/api/src/modules/comms/**`, `apps/api/src/platform/messaging/**`, `apps/api/src/platform/audit/audit-partitions.ts`, `apps/api/src/platform/jobs/platform-jobs.ts`, migration `20261210120100_platform_kernel` (`app.plt_ensure_partitions`), `apps/api/src/modules/custody/contracts/index.ts`, `apps/fake-providers/src/server.ts`, `apps/web/features/handover/security-headers.ts`, `packages/contracts/src/{config,errors,events,crypto,notifications,rate-limits}.ts` |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents and **continues comms spec part 1** (its §1.2 rows "comms specification part 2", its §8 endpoints and its conventions). Where part 1 or another approved document fixes a rule, this spec cites it.
- Anything that would **change** an approved document (including other modules' specs and the platform spec) is in **§20 Open points** with a recommendation and "**Doc change**".
- "comms" = `apps/api/src/modules/comms/`, **consumer layer C** (arch §6.1): it may call the kernel (`messaging`, `db`, `crypto`, …) and the **read contracts** of every module, and subscribe to every event; it writes only `ntf_*` and `trk_*`. No other module calls comms for P7 work.
- ✓ = the name already exists in an approved document or in code. Every other name is **new** and listed in §17.
- **Masked-calling vendor not chosen** (PRD INT-05 "[TBD]", arch X-2). P7 is built and tested against a **provider port** and a **fake masked-calling adapter** in `apps/fake-providers` (§4), as P3 did for train data and P5 for payments (money OP-1). The Plan's P7 gate "masked-calling sandbox" becomes "**fake now, vendor sandbox before staging**" (**OP-1**).
- Messaging stays **WhatsApp-only** (PD-59). Calls are voice bridges by the calling vendor, not a messaging channel; nothing falls back to SMS.
- **Privacy:** no phone number, quick-message text, coordinates, call audio or recipient token ever appears in a log, event, metric, analytics row, error body or audit payload. Live location is **never stored** (PRIV-003, AD-30).
- Time only from the kernel `Clock`. **Copy:** English strings below are drafts for the team; Hindi only from a native speaker, never machine-translated.

---

## 1. Scope

### 1.1 In scope

| Part | Plan task | Delivered |
|---|---|---|
| Tables `ntf_masked_call_session`, `ntf_call_record`, `ntf_quick_message`, `trk_timeline_event`, `trk_analytics_event` (partitioned); `platform.partitions` extended to `trk_analytics_event` (§2) | P7-01 | Full (+ columns of **OP-4**, **OP-5**) |
| Masked-call sessions, placing a call, call webhook, call records (§3) | P7-06 | Full on the fake adapter; vendor adapter after **OP-1** |
| Masked-calling provider port in `platform/messaging` + fake adapter + fake server routes (§4) | P7-06 | Full (the port is written into platform spec §14 by **OP-2**) |
| Quick messages (NOTIF-004) and their `QUICK_MESSAGE` notification (§5) | P7-06 | Full (**OP-6**) |
| Live-location relay (D-14, PD-57, HAND-002, AD-30) (§6) | P7-06 | Full |
| Timeline consumer and read (TRACK-001) (§7) | P7-07 | Full for the events of P2–P6 and the generic mapping rule; rows for P7 outcome events as the marketplace part 2 spec names them |
| Analytics consumer (NFR-OBS-03) and base SQL views (§8) | P7-07 | Consumer and views; staff CSV screens P9 |
| `GET /notifications`, `POST /notifications/read` (§9) | P7-07 | Full, exactly comms part 1 §8 (T-NTF-26, T-NTF-27 ✓) |
| Screens: `/notifications`, header bell, `/deliveries/:id` timeline, Call / Quick message / Share my location UI on `/bookings/:id`, `/deliveries/:id`, the handover pages, `/trips/:id/handovers` and `/r/:token` (§14) | P7-08 (comms part) | Full |
| Tests (§19) | P7-09 (comms rows) | Full |

### 1.2 Out of scope here

| Item | Where |
|---|---|
| Cancellations, missed delivery, return plans, completion, custody reopen, car address meeting, ratings, `bkg_cancellation_review`, `bkg_address_meeting`, the booking-outcome / missed / rate / receipt screens, **their notification templates** | marketplace part 2 spec (P7-01 … P7-05, P7-08) |
| Ops masked call to a recipient during a messaging outage (PD-29, arch §8.9 "ops verifies the recipient on a masked call") | P9-03 (backoffice/custody). The port of §4 already supports a staff leg (**OP-11**) |
| Staff views of calls, analytics CSV and report screens | P9-07 (backoffice); §8.4 gives the SQL views they read |
| Retention jobs: purge `ntf_call_record` after 180 days, drop `trk_analytics_event` partitions after 24 months | P9 (`backoffice.retention`); grant and trigger design in **OP-9** |
| Web push, email, free-text chat | [DEFERRED] (NOTIF-001, NOTIF-004) |
| Continuous final-stretch location | Phase 2 mobile app (D-14, PD-57) |
| Train running status shown instead of location | network / custody (✓ P3, P6) |

### 1.3 Dependencies (all ✓ unless marked)

| Needed | From |
|---|---|
| `CustodyDeliveries.get(deliveryId)` / `byBooking(bookingId)` (parties, status, `terminalAt`, stages) | custody ✓; stages gain `approach30At`, `arrivedAt` (**OP-7**) |
| `CustodyDeliveries.listLiveByTrip(tripId)` (delay fan-out for the timeline) | custody, **new read** (**OP-7**) |
| `RecipientAccess.resolve(token, cookie)` → `{ deliveryId, bookingId, sessionId }` | custody ✓ |
| `NetworkTrips.getFacts(tripId)` / `modesOf(tripIds)` (travel mode) | network ✓ |
| `access.getContactForNotification` (purpose `notification:<id>`) | access ✓; calls need purpose `call:<id>` → `getContactForCall(userId, callId)` (**OP-8**) |
| `shipments.getRecipientContact(shipmentId, viewer, purpose)` (logged per field) | shipments ✓ (purpose `call:<id>`) |
| Kernel: `db`, `outbox`, handlers (`plt_processed_event`), `sweep`, `idempotency` (+ `@IdempotencyExempt`), `rate-limit`, `crypto.blindIndex('PSEUDONYM')`, `crypto.encrypt`, `config`, `clock`, `stage`, webhook raw body, alpha allow-list (`MESSAGING_ALPHA_ALLOWLIST`) | platform ✓ |
| `NotificationConsumer.notify` (in-app + WhatsApp rows, preferences) | comms part 1 ✓ |
| P7 outcome events (missed, return, returned, completed, reopened, …) | marketplace part 2 spec (names there) |

### 1.4 What exists today

`apps/api/src/modules/comms/` has the notification core (part 1) and the P6 handlers; **no** controller yet (`/notifications` web page is a placeholder). `platform/messaging` has WhatsApp only (port `Messaging`, `console` and `whatsapp-cloud` adapters); no masked-calling code. `app.plt_ensure_partitions` and `app.plt_default_partition_rows` already accept `trk_analytics_event` (migration `20261210120100_platform_kernel`), but `AuditPartitions.run` only calls them for `plt_audit_log`. `CFG-MASKED-CALL-WINDOW-HOURS` ✓ (24, PROPOSED) is in `config.ts`. `CALLING_UNAVAILABLE` and `LOCATION_NOT_ACTIVE` are named by arch AD-29 and App Flow §9 but **not yet in `errors.ts`**. The handover security headers send `geolocation=()` (comment: "location sharing arrives with P7-06"). Handover-page buttons for call, message and location are hidden (custody OP-19).

---

## 2. Database (P7-01)

All five tables are comms-owned, **no foreign keys** (schema §8.5 "consumer; no foreign keys", arch §11.3); references are checked by nightly orphan checks (§2.2). "std" / "append" as schema §1.2.

### 2.1 Tables

| Table (schema §8.5 ✓) | Types, CHECKs and indexes added here |
|---|---|
| `ntf_masked_call_session` (std) | `booking_id uuid NOT NULL`, `delivery_id uuid NOT NULL`, `parties text NOT NULL` CHECK `IN ('SENDER_TRAVELER','RECIPIENT_TRAVELER')` ✓, `provider_session_ref text NULL` (only for vendors that allocate a number per pair, §4.1; NULL with click-to-call), `opened_at timestamptz NOT NULL`, `closes_at timestamptz NULL` (NULL while the delivery is live; then `terminal_at + CFG-MASKED-CALL-WINDOW-HOURS`), `closed_at timestamptz NULL`. CHECK `closed_at IS NULL OR closes_at IS NOT NULL`. Partial UNIQUE `(delivery_id, parties) WHERE closed_at IS NULL` (one open session per pair). Index `(booking_id)`; due index `(closes_at) WHERE closed_at IS NULL AND closes_at IS NOT NULL` (sweeper §3.2) |
| `ntf_call_record` (append) | `session_id uuid NOT NULL`, `initiated_by_party text NOT NULL` CHECK `IN ('SENDER','TRAVELER','RECIPIENT')`, `started_at timestamptz NOT NULL`, `duration_s integer NULL` CHECK `>= 0`, `status text NOT NULL` CHECK `IN ('INITIATED','COMPLETED','NO_ANSWER','BUSY','FAILED','CANCELLED','REFUSED')`. **Adds (OP-4):** `call_ref uuid NOT NULL` (the id of the call's `INITIATED` row; the final row repeats it), `provider_call_ref text NULL`, `ended_at timestamptz NULL`, `failure text NULL` CHECK `IN ('PROVIDER','CONFIGURATION','RECIPIENT','SUPPRESSED_ALPHA','TIMEOUT','CIRCUIT_OPEN')`. UNIQUE `(call_ref) WHERE status = 'INITIATED'` and UNIQUE `(call_ref) WHERE status <> 'INITIATED'` (at most one final row per call: the webhook dedupe). Index `(session_id, started_at)`; `(provider_call_ref)`; `(created_at)` (retention). **No phone number, no recording URL, no audio** (schema ✓ "metadata only … no recordings") |
| `ntf_quick_message` (append) | `delivery_id uuid NOT NULL`, `from_party text NOT NULL` CHECK `IN ('SENDER','TRAVELER','RECIPIENT')`, `template_code text NOT NULL` (a code of `QUICK_MESSAGE_CODES`, checked by the zod contract and test T-QMS-02, not the DB). **Adds (OP-5):** `to_party text NOT NULL` CHECK same values AND `to_party <> from_party` AND (`from_party = 'TRAVELER'` OR `to_party = 'TRAVELER'`) (only the pairs of §3.3). Index `(delivery_id, created_at)` |
| `trk_timeline_event` (append) | `booking_id uuid NOT NULL`, `delivery_id uuid NULL`, `visible_to text NOT NULL` CHECK `IN ('SENDER','TRAVELER','RECIPIENT','ALL')` ✓, `event_code text NOT NULL` (a code of `TIMELINE_EVENT_CODES`), `params jsonb NOT NULL DEFAULT '{}'` (validated per code by contracts; no PII ✓), `occurred_at timestamptz NOT NULL` (the source event's time). Index `(booking_id, occurred_at)` ✓. A row for two audiences that is not `ALL` is written as **one row per audience** (the CHECK holds one value; §7.2) |
| `trk_analytics_event` (append, partitioned) | `event_name text NOT NULL` (a name of `ANALYTICS_EVENT_NAMES`), `actor_pseudo bytea NULL` (32 bytes, `crypto.blindIndex('PSEUDONYM', userId)` ✓; NULL for a system actor with no user, e.g. a running-status delay), `entity_type text NOT NULL` CHECK `IN ('SHIPMENT','TRIP','BOOKING','DELIVERY','USER','PAYMENT','DISPUTE')`, `entity_id uuid NOT NULL`, `properties jsonb NOT NULL DEFAULT '{}'`, `occurred_at timestamptz NOT NULL`. **PK `(id, occurred_at)`** ✓, `PARTITION BY RANGE (occurred_at)` monthly ✓, partitions `trk_analytics_event_yYYYYmMM` + `trk_analytics_event_default` (as `plt_audit_log`, platform §2.5). Indexes `(event_name, occurred_at)`, `(entity_type, entity_id)`. CHECK `octet_length(actor_pseudo) = 32` when not NULL |

### 2.2 Integrity objects, grants, partitions, orphan checks

- Append trigger `app.plt_reject_change()` ✓ on `ntf_call_record`, `ntf_quick_message`, `trk_timeline_event`, `trk_analytics_event` (and its partitions, attached to the parent). Registry entries in `prisma/raw-objects.yaml` ✓ for every CHECK, partial unique, trigger and the partitioning.
- Grants (platform §2.2 rule): `api_rw` and `worker_rw` SELECT, INSERT on the four append tables; SELECT, INSERT, UPDATE on `ntf_masked_call_session`. No DELETE until P9 (**OP-9**).
- **Partitions (P7-01):** the migration creates the parent and calls `app.plt_ensure_partitions('trk_analytics_event', 12)` ✓ (as the kernel migration did for `plt_audit_log`). `AuditPartitions` becomes **`Partitions`** in `platform/jobs` and runs, in `platform.partitions` ✓ (monthly 1st 02:00 IST and at worker start), both tables from the list `PARTITIONED_TABLES = ['plt_audit_log','trk_analytics_event']`, each counted with `app.plt_default_partition_rows` ✓ and alerted (`platform.partitions.default-rows` ✓) per table. No new SQL function: both already accept the table (platform OP-4 ✓). Platform spec §5.7 already says "and `trk_analytics_event` once comms adds it" ✓ — no doc change.
- Orphan checks (kernel `platform.orphan-check` ✓ sources): `comms.call-session-delivery` (session → `cur_delivery`), `comms.call-record-session`, `comms.quick-message-delivery`, `comms.timeline-booking` (→ `bkg_booking`).
- **Lock order:** comms rows take **no rank** (arch §7.2): every write is a single-row insert or conditional update in its own short transaction, never together with another module's rows (comms is a consumer).

---

## 3. Masked calling (P7-06; NOTIF-003, D-13, INT-05, arch §8.13)

### 3.1 Model (decided)

**Click-to-call bridging** ("connect two numbers"): the app asks the vendor to call the **caller's** phone first from a virtual number; when the caller answers, a short prompt plays and the vendor dials the other party, showing the same virtual number; neither sees the other's number. *Real-world reason:* this is how Indian ride-hailing and food-delivery apps mask numbers on Exotel/Knowlarity-style platforms (the "connect" API); it needs no app-side SIM access, works from a web page on any phone, and the vendor holds no long-lived phone↔number mapping.

- **Redial of the virtual number** from a call log reaches a fixed IVR message only ("Please use the Call button in GoParcel") — no routing. *Reason:* a stale redial after the window must not reach anyone, and routing inbound calls would need a phone→session lookup at the vendor.
- Vendors that instead allocate a virtual number per pair ("session" masking) fit the same port through `openSession`/`closeSession` (§4.1); `provider_session_ref` then holds the vendor's mapping id. The click-to-call flow is the one built and tested.
- **Recording off.** The adapter always requests no recording, and the vendor account must have recording disabled (vendor criterion, **OP-1**); whether recording is ever allowed is a counsel question (PRD §10 "Call recording"; **OP-12**).
- Maximum bridged duration `MASKED_CALL_MAX_SECONDS` = 600 [PROPOSED, product owner to confirm — a cost cap] passed to the vendor.

### 3.2 Sessions

| Step | Rule |
|---|---|
| Open | Handler **`comms.open-call-sessions`** on `marketplace.booking.confirmed` ✓: reads `CustodyDeliveries.byBooking(bookingId)` (the delivery is created in the same transaction as the confirmation, custody §4.1) and inserts **two** rows, `SENDER_TRAVELER` and `RECIPIENT_TRAVELER`, `opened_at` = the event's time (PRD BOOK-003 "opens masked calling", NOTIF-003 "from booking confirmation"). `ON CONFLICT` on the partial unique → no-op (replay-safe on top of `plt_processed_event` ✓). No delivery found → error and handler retry (it must exist). Nothing is sent to the vendor for click-to-call |
| Window | A call is allowed while the delivery is live, or until `terminal_at + CFG-MASKED-CALL-WINDOW-HOURS` ✓ (arch §8.13: "closes … after the delivery is terminal"), for **every** terminal state (DELIVERED, RETURNED, LOST, ABANDONED, CANCELLED). **The place-call check reads custody's `terminalAt` at call time** — authoritative even if the bookkeeping below lags |
| Set `closes_at` | Handler **`comms.schedule-call-session-close`** on `marketplace.booking.delivered` ✓ and `marketplace.booking.cancelled` ✓ (arch §8.8: "masked-call teardown … are outbox events"), reading `terminalAt` from custody; plus the sweeper below for terminal states reached by P7/P8 events (no coupling to every outcome event name) |
| Close | Sweeper **`comms.sweep-call-sessions`** (every 15 min [PROPOSED]): (a) open sessions with `closes_at IS NULL` whose delivery is terminal (read in batches of 200 via `CustodyDeliveries.get`; pilot scale) → set `closes_at`; (b) due `closes_at <= now` → `closed_at = now`, and `closeSession` on the adapter when `provider_session_ref` is set (after commit). Leases per schema §1.3a ✓ |
| Reopen (PD-28) | When a delivery leaves a terminal state (custody reopen, marketplace part 2), the next call sees `terminalAt = NULL` → allowed; the sweeper clears `closes_at` on a still-open session, or opens a new session row if the old one is closed (partial unique allows it) |

### 3.3 Who may call whom

| Caller | Route | Callee | Session |
|---|---|---|---|
| Sender | `POST /deliveries/{id}/call` `{ with: 'TRAVELER' }` | Travel Partner | `SENDER_TRAVELER` |
| Travel Partner | `POST /deliveries/{id}/call` `{ with: 'SENDER' \| 'RECIPIENT' }` | sender / recipient | the matching one |
| Recipient (recipient session after OTP, PD-12 ✓) | `POST /recipient/{token}/call` (no body) | Travel Partner | `RECIPIENT_TRAVELER` |

Sender ↔ recipient calls are not offered (NOTIF-003 lists two pairs). When the recipient's number equals the sender's (SHIP-001 allows it) both sessions still work. Suspended users keep calling on live deliveries (the handover pages serve SUSPENDED, BR-41, custody §12.2): the call route serves SUSPENDED for parties of a live delivery.

### 3.4 Placing a call

Kernel idempotency ✓ (the call's `INITIATED` row commits before the provider call; the provider call runs **outside any transaction**, as money checkout, money spec §5 / `Idempotency.respondWith` ✓).

1. **Authorise:** caller is a party (else `NOT_FOUND`); recipient: `RecipientAccess.resolve` ✓ (else generic `NOT_FOUND`, as custody §10).
2. **Window:** session open and (delivery live or now < `terminalAt` + window) — else **`STATE_CONFLICT`** `{ reason: 'CALL_WINDOW_CLOSED' }` (409 ✓). The button is hidden then (§14).
3. **Availability:** adapter `none`, circuit open, or the calling kill switch (none exists; not added) → **`CALLING_UNAVAILABLE`** (503, `retryAfterSeconds` when the breaker is open).
4. **Limits:** `CALL_RATE_LIMIT` (6 per caller per delivery per hour [PROPOSED]) → `RATE_LIMITED`; a call of the same session `INITIATED` < 90 s ago without a final row → `STATE_CONFLICT` `{ reason: 'CALL_IN_PROGRESS' }`.
5. **Tx 1:** insert `INITIATED` row (`call_ref = id`, `started_at = now`).
6. **Numbers** (after commit, no transaction): caller and callee E.164 from `access.getContactForCall(userId, callRef)` (**OP-8**) or `shipments.getRecipientContact(shipmentId, SYSTEM, 'call:<callRef>')` ✓ — each decryption logged with the call id. A DELETED account or released number → treat as `RECIPIENT` failure.
7. **Alpha:** in Stage A both numbers must be on `MESSAGING_ALPHA_ALLOWLIST` ✓ (platform §14.5; the same list) — else final row `REFUSED` / `SUPPRESSED_ALPHA`, response `CALLING_UNAVAILABLE` `{ reason: 'ALPHA' }`. Pilot: the list is empty ✓.
8. **Provider:** `MaskedCalling.bridge({ callRef, from, to, maxDurationSeconds, language })` (§4.1), one attempt, timeout 8 s [PROPOSED]. Accepted → response **`202 { callId: callRef, status: 'CALLING_YOU' }`** ("We're calling your phone now — answer to be connected"). Refused or timeout → append final row `FAILED` with `failure`, breaker updated, **`CALLING_UNAVAILABLE`** ("Calling isn't available right now — use quick messages", App Flow §9 ✓). The numbers are dropped from memory when the call returns.

### 3.5 Call-status webhook

| Item | Detail |
|---|---|
| Path | `POST /api/v1/webhooks/masked-calling` (arch §9.2 `webhooks/{provider}` ✓ with a provider-neutral name while the vendor is open; the active adapter parses it — **OP-2**) |
| Auth | `@Public()`, `@IdempotencyExempt('provider webhook')` ✓. The adapter verifies authenticity: fake = HMAC-SHA256 of `timestamp + "." + rawBody` with `MASKED_CALL_WEBHOOK_SECRET`, headers `X-Fake-Calls-Signature: sha256=<hex>` and `X-Fake-Calls-Timestamp` (reject if older than 5 min: replay); wrong/missing → `401`, nothing parsed, `webhook.failures{reason=signature}` ✓ |
| Body used | `callRef` (our custom field), `providerCallRef`, final `status`, `durationS`, `startedAt`, `endedAt`, error class. **From/To numbers, recording fields and everything else are ignored, never stored or logged** (as platform §14.8 for WhatsApp) |
| Mapping | `completed` (bridged) → `COMPLETED`; `no-answer` (either leg) → `NO_ANSWER`; `busy` → `BUSY`; `canceled` (caller hung up before bridge) → `CANCELLED`; `failed` → `FAILED`. Intermediate statuses (`ringing`, `in-progress`) → `200`, nothing stored |
| Store | Append the final row (same `call_ref`, `session_id`, party); `ON CONFLICT` on the final partial unique → duplicate → `200`, nothing emitted. Unknown `callRef` and status < 2 min old → `503` (the INITIATED commit may lag); older → `200`, dropped (debug log with the ref only). DB down → `503` |
| Event | `comms.call.ended { callRef, sessionId, deliveryId, initiatedBy, status, durationS }` (comms-internal, **OP-10**) → analytics (§8) and metrics. Nothing to the parties (no "missed call" message in the MVP) |
| Stuck calls | A call with no final row 30 min after `INITIATED` gets a final `FAILED` / `TIMEOUT` row from `comms.sweep-call-sessions` (same run) |

### 3.6 Reads

No call list is shown to users (NOTIF-003 stores metadata for ops and cost, not for display). Staff read calls by delivery in P9-07 (`comms` read contract `CommsCalls.byDelivery(deliveryId)` → parties, times, durations, statuses; no numbers).

---

## 4. Masked-calling provider port, adapters and fake (P7-06; arch §6.4 `messaging` ✓; written into platform spec §14 by **OP-2**)

### 4.1 Port (`platform/messaging`, beside `Messaging`)

```ts
interface MaskedCalling {
  available(): boolean;                                  // false for adapter 'none' or breaker OPEN
  bridge(input: { callRef: string; from: E164; to: E164; maxDurationSeconds: number; language: Language })
    : Promise<{ ok: true; providerCallRef: string } | { ok: false; failure: CallFailure }>;
  openSession?(input: { sessionRef: string; a: E164; b: E164; expiresAt: Date }): Promise<{ ok: true; providerSessionRef: string } | { ok: false; failure: CallFailure }>;
  closeSession?(providerSessionRef: string): Promise<void>;
  parseWebhook(rawBody: Buffer, headers: Headers): WebhookResult;   // verifies, then { kind: 'final', … } | { kind: 'ignored' } | { kind: 'unauthenticated' }
}
type CallFailure = 'PROVIDER' | 'CONFIGURATION' | 'RECIPIENT' | 'TIMEOUT' | 'CIRCUIT_OPEN' | 'SUPPRESSED_ALPHA';
```

Rules as the WhatsApp port (platform §14.2 ✓): results, not exceptions; never inside a business transaction; one attempt, no retry, no re-routing; numbers never stored or logged; its own circuit breaker instance (same thresholds class as §14.7 ✓); metric per attempt. The vendor-specific code (HTTP, auth, webhook verification, status map, IVR prompt ids) lives only in its adapter, so changing vendor replaces one adapter.

### 4.2 Adapters and environment

| `MASKED_CALL_ADAPTER` | Where | Behaviour |
|---|---|---|
| `none` | any environment | `available() = false`; every call → `CALLING_UNAVAILABLE`; the UI hides **Call** (`callingAvailable: false`, §14). **Default for dev and staging until the vendor is chosen** |
| `fake` | `local` and `ci` only (env check refuses it elsewhere, as `console`) | HTTP to `MASKED_CALL_BASE_URL` = the fake server (§4.3) |
| `<vendor>` | dev, staging, production | after **OP-1**; recorded-response contract tests (TRD §3.6) |

New env (api, worker; `.env.example` fake values in local/ci only): `MASKED_CALL_ADAPTER`, `MASKED_CALL_BASE_URL`, `MASKED_CALL_API_KEY`, `MASKED_CALL_WEBHOOK_SECRET` (≥ 32 chars), `MASKED_CALL_CALLER_ID` (the virtual number; vendor-side value). The live-credential check (platform §7.6 ✓) refuses the fake secret outside local/ci.

### 4.3 Fake masked-calling server (`apps/fake-providers`, provider `calls`)

Realistic enough to build and test every branch ("sandbox-like"), in memory, never outside local/ci (server header comment ✓):

| Route | Behaviour |
|---|---|
| `POST /calls/v1/connect` `{ from, to, callerId, maxDurationSeconds, record: false, statusCallbackUrl, customField: callRef }` | 200 `{ callSid: "fakecall_<seq>.<boot>", virtualNumber: "+9180000000NN" }` from a pool of 20 bridge numbers; `record: true` → 400 (proves the adapter never asks). Then, after the queued outcome's `delayMs` (default 200 ms), POSTs a **signed** final webhook to `statusCallbackUrl` (§3.5 header scheme) with `status`, `durationS`, timestamps, and `From`/`To` in the body (so tests prove they are ignored) |
| `POST /__calls/next-outcomes` `[{ http?: status+body, outcome?: 'completed'\|'no-answer'\|'busy'\|'canceled'\|'failed', durationS?, delayMs?, noWebhook?, duplicateWebhook?, badSignature? }]` | queue answers for classification, breaker, timeout (`delayMs` > adapter timeout), duplicate and forged-webhook tests; `DELETE` clears |
| `POST /calls/v1/sessions`, `DELETE /calls/v1/sessions/{ref}` | session-masking variant (`openSession`/`closeSession`), for the optional port path |
| `POST /__calls/{callSid}/redeliver` | re-sends the last webhook (dedupe test) |
| `GET /__requests?provider=calls` ✓ | recorded requests (tests read `record: false`, `maxDurationSeconds`) |

Test helper `signFakeCallWebhook(body, secret, ts)` shared by API tests.

### 4.4 Vendor choice (**OP-1**, product owner)

Hard criteria for the adapter: (1) Indian virtual numbers and click-to-call bridging API, with the callee seeing the virtual number; (2) the vendor operates its numbers in compliance with TRAI/DoT rules for service calls (their responsibility; confirm in the contract); (3) authenticated status callbacks — HMAC signature preferred, at minimum a per-account secret over HTTPS — carrying our custom reference; (4) **recording disabled** at account level and per call; (5) per-call maximum duration; (6) per-call reference/session mapping returned and fetchable by our reference; (7) sandbox or trial account with test numbers for Stage A ("Sandbox", App Flow §12); (8) data-processing terms for the phone numbers it receives (DPDP, counsel). Soft: Hindi/English prompt upload, redial IVR, per-minute price, India data residency.

---

## 5. Quick messages (P7-06; NOTIF-004)

- **Fixed list only, no free text** (NOTIF-004 ✓ "No free-text chat in MVP [DEFERRED]"). *Reason:* no moderation needed and a free-text channel would let a fraudster ask for a handover code (BR-42).
- Pairs and window as calls (§3.3, §3.2): sender ↔ Travel Partner, recipient ↔ Travel Partner, from CONFIRMED until the call window closes → else `STATE_CONFLICT` `{ reason: 'MESSAGE_WINDOW_CLOSED' }`.
- `QUICK_MESSAGE_CODES` [PROPOSED list, product owner to confirm; English drafts; the first three are PRD's]:

| Code | From | English draft |
|---|---|---|
| `RUNNING_LATE_10` | any | "Running 10 minutes late" |
| `AT_COACH_DOOR` | Travel Partner (train, bus) | "I am at the coach door" |
| `PLEASE_CALL` | any | "Please call me" |
| `AT_MEETING_POINT` | Travel Partner (car) | "I'm at the meeting point" |
| `ON_MY_WAY` | sender, recipient | "On my way" |
| `AT_STOP` | sender, recipient | "I'm at the station / stop" |
| `CANT_FIND_YOU` | any | "I can't find you" |
| `WAITING` | any | "I'm waiting" |

- **Send** `POST /deliveries/{id}/messages` `{ templateCode, to? }` (`to` required for the Travel Partner: `SENDER` | `RECIPIENT`) / `POST /recipient/{token}/messages` `{ templateCode }`: idempotent ✓; `QUICK_MESSAGE_RATE_LIMIT` (10 per sender party per delivery per hour [PROPOSED]); a code not allowed for the sender's party or mode → `VALIDATION_FAILED`. One transaction: insert `ntf_quick_message` + outbox `comms.quick_message.sent { messageId, deliveryId, bookingId, fromParty, toParty, templateCode }` (**OP-10**; the code is a fixed enum, not text). → `201 { id, createdAt }`.
- **Deliver:** handler `comms.notify-quick-message` → template **`QUICK_MESSAGE`** (**OP-6**): user → `NotificationConsumer.notify` ✓ (in-app + WhatsApp by preference), deep link `/deliveries/:id/pickup` | `/deliver` | `/return` of the live stage (else `/deliveries/:id`); recipient → one WhatsApp row `recipient:<deliveryId>` ✓ → `r/<token>`. Params `{ deliveryId, messageCode }`; the WhatsApp template body is "You have a new message about your GoParcel delivery: {{1}}" where `{{1}}` is the **preset text in the receiver's language** rendered by comms from the fixed list (never user input). Meta name `goparcel_quick_message_v1`. Collapse: at most one WhatsApp per `(delivery, to party)` per 5 min [PROPOSED]; later ones in that span are in-app/page only.
- **Read** `GET /deliveries/{id}/messages?after=<id>` / `GET /recipient/{token}/messages?after=<id>`: the caller's own conversation(s) (Travel Partner: both, grouped by counterparty) — `{ items: [{ id, from, to, templateCode, createdAt }] }`, oldest first, at most 50; the page polls every 15 s while open. Web renders `quickMessages.<code>`.

---

## 6. Live-location relay (P7-06; D-14, PD-57, HAND-002, AD-30)

### 6.1 Rules (approved, restated as checks)

| # | Rule | Source |
|---|---|---|
| L1 | Relayed to the **counterparty of the live stage only** (PICKUP/RETURN: sender ↔ Travel Partner; DELIVERY: recipient ↔ Travel Partner). Never to staff, never to the third party | HAND-002, arch §8.9 |
| L2 | **Travel Partner shares only on bus and car trips**; train → `LOCATION_NOT_ACTIVE` `{ reason: 'TRAIN' }` (running status instead) | HAND-002, PD-57 |
| L3 | Only in the **final window** of a stage that is not verified | PD-57, arch §8.9 |
| L4 | Only **while the handover page is open** (website phase) | PD-57 |
| L5 | **Nothing stored**: no table, log, backup, idempotency record, audit, event, metric label, analytics row | PRIV-003, AD-30 |
| L6 | Stops at handover | HAND-002 |

**Final window (defined here):** for the latest round of the stage, from the earlier of (a) the Travel Partner's first approach tap (`approach_30_at` or `arrived_at` ✓ — schema: "start the final-approach window") and (b) `window_starts_at − LOCATION_WINDOW_LEAD_MINUTES`, until the first of `verified_at`, `sync_due_at`, or the delivery leaving the stage's live status. `LOCATION_WINDOW_LEAD_MINUTES` = **30 [PROPOSED, product owner to confirm]** — it mirrors the "30 minutes away" tap (**OP-13**). *Real-world reason:* ride-hailing and delivery apps show the courier on a map only in the last minutes before pickup/drop, not for the journey.

Sender and recipient may share on any mode (the Travel Partner on a train can still see that the recipient is on the platform); the window rule is the same.

### 6.2 Endpoints

- `PUT /deliveries/{id}/location` / `PUT /recipient/{token}/location` — body `{ stage, lat, lng, accuracyM }` or `{ stage, stop: true }`. Checks L1–L3 (custody `get` ✓ + the two new stage fields, **OP-7**; mode from `NetworkTrips.getFacts` ✓). Coordinates validated (India bounding box, `accuracyM` ≤ 5 000) and **rounded to 4 decimals (~11 m)** before relay. *Reason:* handover needs tens of metres, less precision is less sensitive. → `204`. **`@IdempotencyExempt('location relay: latest position wins; nothing may be stored')`** (platform §4.1 lets a spec list it; the kernel idempotency record would otherwise store the body). Rate limit `LOCATION_PUT_RATE_LIMIT` (12 per minute per delivery and party [PROPOSED]; the rate-limit row holds the key only).
- `GET /deliveries/{id}/location` / `GET /recipient/{token}/location` → `200 { counterparty: { lat, lng, accuracyM, ageSeconds } | null, active: boolean, windowEndsAt }`, `Cache-Control: no-store`. `null` if nothing fresher than 60 s; outside the window → `LOCATION_NOT_ACTIVE`.
- Errors: `LOCATION_NOT_ACTIVE` (409 [PROPOSED status]; reasons `NOT_IN_WINDOW`, `TRAIN`, `VERIFIED`), `NOT_FOUND`, `RATE_LIMITED`, `VALIDATION_FAILED`.

### 6.3 Relay mechanism (AD-30 detail)

| Item | Decision |
|---|---|
| Channel | One per delivery: `loc_<deliveryId without dashes>` (AD-30 "per-delivery channel") |
| Publish | `SELECT pg_notify($1, $2)` in autocommit (no transaction) from the PUT. Payload = `crypto.encrypt(JSON{ party, stage, lat, lng, acc, t }, 'location:<deliveryId>')` base64 (< 8 000 bytes). *Reason:* even if a statement or parameter were logged by the database host, it holds ciphertext only (defence in depth for "must never appear in statement logs", arch §8.9) |
| Listen | `LocationRelay` in the **API process only**: one dedicated `pg` client (session mode, not Prisma), `LISTEN` on a channel when the first GET for that delivery arrives on this instance, `UNLISTEN` 2 min after its last GET; re-`LISTEN` all after a reconnect (backoff 1 s … 30 s). The publishing instance also updates its own cache directly |
| Cache | `Map<deliveryId, Map<party, {lat,lng,acc,t}>>` in memory, entry TTL **2 min** ✓, `stop: true` deletes the entry; never serialised, never logged; dropped on restart (clients resend every ~15 s ✓) |
| Health | Relay down → GET answers `counterparty: null` and the page shows "Location unavailable"; `/health` is not failed by it; metric `comms.location.relay_connected` |
| DB settings | `db:setup` sets `log_parameter_max_length = 0` for the API role where the host allows it; a startup check logs a warning if `log_statement = 'all'` (hosting question for Supabase, **OP-14**) |

### 6.4 Client behaviour (P7-08)

"Share my location" is an explicit toggle, **off on every page load** (PD-57 "only while the page is open"; consent per visit); while on and the page is visible it sends `watchPosition` results at most every 15 s; on `visibilitychange: hidden`, `pagehide`, toggle off, verification or `LOCATION_NOT_ACTIVE` it sends `{ stop: true }` (best effort, `keepalive`) and stops. The counterparty view polls GET every 10 s, shows "About 400 m away" (distance computed in the browser from the viewer's own position if shared, else omitted), "updated N s ago", and **Open in Google Maps** with the coordinates (TD-20 ✓). Nothing is kept in IndexedDB or the service worker cache (the offline queue never holds location).

---

## 7. Timeline (P7-07; TRACK-001)

### 7.1 Consumer

Handler name **`comms.timeline`** registered on each source event below; idempotent by `plt_processed_event` ✓ (one transaction writes all rows of one event, so a replay writes none). `occurred_at` = the event's `occurredAt` (server time ✓ "server timestamps"). `booking_id` from the payload or `CustodyDeliveries.get` ✓. Params are ids, enums and minutes only (validated per code; forbidden-field test as T-EVT-01 ✓).

| Source event ✓ | `event_code` | `visible_to` (rows) | Params |
|---|---|---|---|
| `marketplace.booking.accepted` | `BOOKED` | SENDER, TRAVELER | — |
| `marketplace.booking.confirmed` | `CONFIRMED` ("paid / confirmed") | ALL | `paymentMethod` |
| `custody.evidence.stored` (stage `PACK_SEALED`, first per delivery) | `PACKED` | SENDER, TRAVELER | — |
| `custody.delivery.seat_revealed` | `SEAT_REVEALED` | PICKUP/RETURN: SENDER, TRAVELER; DELIVERY: RECIPIENT, TRAVELER | `stage` (never the seat) |
| `marketplace.cash.confirmed` | `CASH_CONFIRMED` | payer + TRAVELER | `stage` |
| `custody.delivery.approach_reported` | `APPROACHING` / `ARRIVED` | counterparty + TRAVELER | `stage` |
| `custody.delivery.handover_claimed` | `HANDOVER_CLAIMED` | stage parties | `stage`, `party` |
| `marketplace.booking.picked_up` | `PICKED_UP` | ALL | — |
| `network.trip.delay_reported` (fan-out: `CustodyDeliveries.listLiveByTrip`, **OP-7**; bookings before delivery: none) | `DELAYED` | ALL | `delayMinutes`, `reason` |
| `marketplace.pending_report.held` / `.superseded` | `REPORT_HELD` / `REPORT_SUPERSEDED` | SENDER, TRAVELER | `type` |
| `custody.delivery.overdue` | `RUNNING_LATE` | ALL | — |
| `custody.delivery.exception_opened` | `EXCEPTION` | SENDER, TRAVELER | `cause` |
| `marketplace.booking.delivered` | `DELIVERED` | ALL | — |
| `marketplace.booking.cancelled` | `CANCELLED` | SENDER, TRAVELER; + RECIPIENT if a delivery existed | `cancelReason` |
| P7 outcome events (marketplace part 2 spec names): `marketplace.booking.cancelled`, `.delivery_missed`, `.missed_choice_made`, `.traveler_missed_recorded`, `.return_needed`, `.return_plan_changed`, `.completed`, `.closed`, `.custody_reopened`, `.address_meeting_changed`; `marketplace.rating.submitted`. P8: lost | `CANCELLED`, `MISSED`, `MISSED_CHOICE`, `RETURN_NEEDED`, `RETURN_PLAN`, `COMPLETED`, `CLOSED`, `REOPENED`, `MEETING_CHANGED`, `RATED`; custody state facts (`RETURNED`, `ABANDONED`) from custody events; `LOST` in P8 | rule: anything about money or fault → SENDER, TRAVELER; handover facts → ALL. Not on the timeline: `return_fault_corrected`, `cancellation_review.*`, `reliability.mark_recorded` (staff/internal) | enums only |

Not in the timeline: prices, fees, refunds, ratings, calls, quick messages, location (TRACK-001 list; the booking page keeps its booking-state timeline from `bkg_state_event` ✓, built in P4).

### 7.2 Read

- `GET /deliveries/{id}/timeline` (party; serves SUSPENDED) and `GET /recipient/{token}/timeline` (recipient session) — hosted by comms (**OP-15**: new paths). Rows of the delivery's booking where `visible_to IN ('ALL', <viewer role>)`, `occurred_at ASC, id ASC`, at most 200 → `{ items: [{ code, params, occurredAt }] }`, `no-store`. Stranger → `NOT_FOUND`.
- The web renders `timeline.<code>` (as part 1 OP-7 ✓). Expected arrival stays from `GET /deliveries/{id}` ✓.

---

## 8. Analytics (P7-07; NFR-OBS-03, AD-23, arch §8.13, §10.3)

### 8.1 Rules

- `actor_pseudo = crypto.blindIndex('PSEUDONYM', userId)` ✓ (full 32 bytes; the log pseudonym is its first 16 hex chars, so ops can join a log line to analytics without any personal data).
- `properties` come only from a per-event zod schema in `ANALYTICS_EVENTS` (contracts): enums, counts, bands, ids of non-person entities (city ids, trip mode). **No free text, phone, name, token, code, seat, coordinate, amount per person** — a schema test rejects string fields that are not enums (T-ANL-02).
- **Server-side events only**: no client telemetry, no third-party analytics script (TD-12, JS budget, privacy). *Reason:* every §11 KPI is a state change the server already sees; pseudonymous server events are the common privacy-first practice.
- KPI reports are SQL views that may also join business tables where those are authoritative (prices, payments, disputes) — arch §8.13 "reports by SQL views and CSV".
- **Location produces no analytics at all** (L5).

### 8.2 Consumer `comms.analytics`

| Source event ✓ | `event_name` | Actor | Entity | Properties |
|---|---|---|---|---|
| `shipments.shipment.published` | `parcel_published` | sender | SHIPMENT | size class, origin/destination city ids |
| `network.trip.published` | `trip_published` | traveler | TRIP | mode |
| `marketplace.match_alert.created` | `match_alert` | alerted user | SHIPMENT/TRIP | direction |
| `marketplace.booking.requested` / `.offered` / `.accepted` / `.rejected` / `.expired` / `.confirmed` / `.cancelled` / `.picked_up` / `.delivered` | `booking_<state>` | initiator (confirmed: sender) | BOOKING | `initiator`, `paymentMethod` (confirmed), `cancelReason`, `fromStatus` |
| `money.attempt.captured` | `payment_captured` | sender | PAYMENT | — |
| `money.refund.succeeded` | `refund_succeeded` | sender | BOOKING | — |
| `access.kyc.in_review` / `.verified` / `.rejected` | `kyc_<outcome>` | user | USER | — |
| `marketplace.reliability.mark_recorded` | `reliability_mark` | marked user | BOOKING | mark type |
| `custody.delivery.exception_opened` / `.overdue` / `custody.handover.locked_out` / `marketplace.pending_report.held` | `delivery_exception` / `delivery_overdue` / `handover_locked` / `pending_report` | traveler / — | DELIVERY | cause, stage |
| `comms.call.ended` (**OP-10**) | `call_ended` | initiator | DELIVERY | status, duration band (`<1m`,`1–3m`,`3–10m`) |
| `comms.quick_message.sent` (**OP-10**) | `quick_message` | sender party (NULL for recipient) | DELIVERY | code |
| P7/P8 outcome events | as the marketplace part 2 spec lists | — | — | enums only |

Recipients are never pseudonymised (they have no user id): recipient actions carry `actor_pseudo NULL`. **Match rate** (PRD §11) uses the proxy "parcels with ≥ 1 match alert, request or offer" — match searches are reads and emit no event (**OP-16**).

### 8.3 Deletion

Analytics rows stay on account deletion (pseudonymous, no personal data, 24 months [PROPOSED] ✓ schema §10) — **proposed, counsel to confirm** under DPDP (**OP-17**).

### 8.4 Base views (P7-07; read by P9-07 CSV)

`trk_v_funnel_daily(day, event_name, count, actors)`, `trk_v_booking_funnel(week, published, confirmed, delivered, cancelled_by_party)`, `trk_v_calls_per_booking(week, calls, minutes)` (contribution margin input). Grants: `SELECT` to `api_rw` for staff reads only.

---

## 9. In-app notification endpoints (P7-07)

Exactly comms part 1 §8 ✓ (request, response, `unreadCount` capped at 99, limits, errors), tests T-NTF-26 and T-NTF-27 ✓. Details for building them:

- Controller `comms/http/notifications.controller.ts`, `@User()`; serves SUSPENDED and RESTRICTED (a suspended user must still read account messages).
- Cursor = base64url of `(created_at, id)` of the last item; keyset `WHERE (created_at, id) < cursor` on the existing index `(user_id, created_at) WHERE channel = 'IN_APP'` ✓.
- `unreadCount` = `SELECT count(*) FROM (… WHERE read_at IS NULL LIMIT 100)` → cap 99.
- `POST /notifications/read` is one conditional `UPDATE … SET read_at = now WHERE user_id = $1 AND channel = 'IN_APP' AND read_at IS NULL AND (created_at, id) <= (…)`.
- The web bell polls `GET /notifications?limit=1` every 60 s while the tab is visible and on focus (no websocket; *reason:* the pilot's volume does not justify a push channel, and web push is deferred).

---

## 10. Endpoints (`/api/v1`, all hosted by comms)

"Idem." = `Idempotency-Key` ✓. Not a party → `NOT_FOUND`. All responses `no-store` except notifications lists.

| Method + path | Actor | PRD | Request → response | Rate limit | Idem. | Errors |
|---|---|---|---|---|---|---|
| POST /deliveries/{id}/call | sender, Travel Partner (serves SUSPENDED) | NOTIF-003 | `{ with }` → `202 { callId, status }` | `CALL_RATE_LIMIT` + write ✓ | yes | CALLING_UNAVAILABLE, STATE_CONFLICT (`CALL_WINDOW_CLOSED`, `CALL_IN_PROGRESS`), RATE_LIMITED, NOT_FOUND, VALIDATION_FAILED |
| POST /recipient/{token}/call | recipient session | NOTIF-003 | → `202` | `CALL_RATE_LIMIT` + token ✓ | yes | as above; unknown/expired token → generic |
| GET /deliveries/{id}/messages; GET /recipient/{token}/messages | party / recipient | NOTIF-004 | `?after` → list | — / token ✓ | — | NOT_FOUND |
| POST /deliveries/{id}/messages; POST /recipient/{token}/messages | party / recipient | NOTIF-004 | `{ templateCode, to? }` → `201` | `QUICK_MESSAGE_RATE_LIMIT` | yes | STATE_CONFLICT (`MESSAGE_WINDOW_CLOSED`), VALIDATION_FAILED, RATE_LIMITED, NOT_FOUND |
| PUT /deliveries/{id}/location; PUT /recipient/{token}/location | party / recipient | HAND-002, PD-57 | §6.2 → `204` | `LOCATION_PUT_RATE_LIMIT` | **exempt** | LOCATION_NOT_ACTIVE, VALIDATION_FAILED, RATE_LIMITED, NOT_FOUND |
| GET /deliveries/{id}/location; GET /recipient/{token}/location | party / recipient | HAND-002, PD-57 | → §6.2 | — / token ✓ | — | LOCATION_NOT_ACTIVE, NOT_FOUND |
| GET /deliveries/{id}/timeline; GET /recipient/{token}/timeline (**OP-15**) | party / recipient | TRACK-001 | → §7.2 | — / token ✓ | — | NOT_FOUND |
| GET /notifications; POST /notifications/read | user | NOTIF-001 | comms part 1 §8 ✓ | ✓ | read: yes | ✓ |
| POST /webhooks/masked-calling | provider | NOTIF-003 | §3.5 | WAF | exempt ✓ | 401, 503 |

Every route declares its access rule (`@User()` / recipient guard / `@Public()` webhook) ✓. Recipient routes reuse custody's recipient guard and `RECIPIENT_TOKEN_RATE_LIMIT` ✓.

---

## 11. Error codes

| Code | Status | Where | Note |
|---|---|---|---|
| `CALLING_UNAVAILABLE` | 503 [PROPOSED] | call routes | Named ✓ (AD-29, App Flow §9); **added to `errors.ts`** in P7-06. Extras `reason` (`NOT_CONFIGURED`, `PROVIDER`, `ALPHA`), `retryAfterSeconds?` |
| `LOCATION_NOT_ACTIVE` | 409 [PROPOSED] | location routes | Named ✓; added to `errors.ts`. Extras `reason` (`NOT_IN_WINDOW`, `TRAIN`, `VERIFIED`) |
| `STATE_CONFLICT` ✓ | 409 | call, messages | new reasons `CALL_WINDOW_CLOSED`, `CALL_IN_PROGRESS`, `MESSAGE_WINDOW_CLOSED` |

No other new code. Statuses of the two named codes need one line in architecture §9.1's code table if it lists statuses (**OP-3**).

---

## 12. Events, handlers, jobs

### 12.1 Emitted (comms-internal; **OP-10**)

| Event | Payload | Subscribers |
|---|---|---|
| `comms.call.ended` | `{ callRef, sessionId, deliveryId, initiatedBy, status, durationS }` | comms (`comms.analytics`) |
| `comms.quick_message.sent` | `{ messageId, deliveryId, bookingId, fromParty, toParty, templateCode }` | comms (`comms.notify-quick-message`, `comms.analytics`) |

### 12.2 Handlers, sweepers, jobs (worker)

| Name | Trigger | Does |
|---|---|---|
| `comms.open-call-sessions` | `marketplace.booking.confirmed` ✓ | §3.2 open |
| `comms.schedule-call-session-close` | `marketplace.booking.delivered` ✓, `.cancelled` ✓ | §3.2 `closes_at` |
| `comms.sweep-call-sessions` | every 15 min [PROPOSED] | §3.2 close, §3.5 stuck calls |
| `comms.notify-quick-message` | `comms.quick_message.sent` | §5 |
| `comms.timeline` | §7.1 events | timeline rows |
| `comms.analytics` | §8.2 events | analytics rows |
| `platform.partitions` ✓ | monthly + start | now both tables (§2.2) |

Architecture §7.6 lists every sweeper: `comms.sweep-call-sessions` is a new row (**OP-10**). Catalogue rows for new subscriptions to existing events go into arch §7.5 with the same OP.

---

## 13. Notifications owned here

| Event | Template (new) | To | Deep link |
|---|---|---|---|
| `comms.quick_message.sent` | `QUICK_MESSAGE` (WhatsApp + in-app; recipient WhatsApp only) | the `toParty` | live stage page / `/deliveries/:id` / `r/:token` |

Registry entry and `en` seed (`WHATSAPP`, `IN_APP`) by comms part 1 §3.4 ✓; Meta name `goparcel_quick_message_v1` — **the product owner submits it to Meta** (staging stays paused until Meta, ✓). Templates for P7 outcomes (cancelled, missed, return, completed, rating reminders) are in the marketplace part 2 spec. BR-42 check (T-NTF-06 ✓) covers the new template: its only variable is a preset from a fixed list.

---

## 14. Web (P7-08, comms part)

| Route / component | Calls | Notes |
|---|---|---|
| Header bell (`packages/ui` shell) | `GET /notifications?limit=1` | badge count, "99+" (App Flow §2.1 ✓) |
| `/notifications` | `GET /notifications`, `POST /notifications/read` (with the newest id on open, App Flow §2.5 ✓) | list with "Load more"; each item → its `deepLinkPath`; text from `notifications.<templateCode>` ✓; empty state "No notifications yet" |
| `/deliveries/:id` (Tracking) | `GET /deliveries/{id}` ✓, `GET /deliveries/{id}/timeline` | timeline (App Flow §5.5 ✓), ETA, **Call** (sender), **Get help** ✓; Rate / claim rows are the marketplace part 2 spec and P8 |
| `CallButton` | `POST …/call` | hidden when `callingAvailable` is false or the window is closed (from `clientConfig`, below); after 202: "We're calling your phone now — answer to be connected"; `CALLING_UNAVAILABLE` → App Flow §9 copy ✓ |
| `QuickMessages` | `GET/POST …/messages` | sheet with the fixed list for the viewer's party and mode; conversation list polled 15 s while open |
| `LocationShare` + `CounterpartyLocation` | `PUT/GET …/location` | §6.4; Travel Partner toggle only on bus/car; `LOCATION_NOT_ACTIVE` copy ✓ |
| `/bookings/:id` (CONFIRMED) | Call, Quick message ✓ (App Flow §4) | buttons only; the rest of the page is marketplace |
| `/deliveries/:id/pickup`, `/deliver`, `/return`, `/trips/:id/handovers`, `/r/:token` | the three components | un-hides custody OP-19's call / message / location controls |

- `GET /deliveries/{id}` ✓ and the recipient view ✓ gain `clientConfig.comms { callingAvailable, callWindowOpen, messagesOpen, locationWindow: { stage, startsAt, endsAt } | null }` (custody spec §12.1 `clientConfig` ✓ extended; **OP-7**).
- **Permissions-Policy:** `geolocation=(self)` on the handover pages, `/trips/:id/handovers` and `/r/:token` only (today `geolocation=()` everywhere, `features/handover/security-headers.ts`); everywhere else unchanged.
- **Budget:** `/r/:token` stays ≤ 170 KB: the three components load with the verified part after the OTP (custody §12.2 ✓ pattern). Other routes: measured size + ~4 KB each as before.
- Every route: PRD §5.7 states ✓, axe clean ✓, English copy drafts, Hindi only from a native speaker.

---

## 15. Privacy and security

| Data | Handling |
|---|---|
| Phone numbers for calls | Decrypted per call through logged read contracts (`call:<id>`), held in memory for the provider call only, sent to the vendor (processor; **OP-1** criterion 8); never in `ntf_*`, logs, events, errors, metrics |
| Provider webhooks | Only ref, status, duration, times parsed; From/To and any recording URL ignored (T-CALL-06) |
| Recordings | Never requested; fake refuses `record: true`; vendor account setting (**OP-12**) |
| Quick messages | Fixed codes only; no text column exists |
| Location | §6 L5: memory only, encrypted in flight through Postgres, idempotency-exempt, never in IndexedDB; request logs already omit bodies ✓; Sentry never sends bodies ✓ |
| Timeline, analytics | Enums, ids, minutes, bands; analytics actor pseudonymised ✓; no recipient identifiers |
| Abuse | Call and message rate limits; window after terminal; redial reaches IVR only; a blocked or deleted account's number is never dialled (`null` contact) |
| Threats | Code phishing by call (BR-42): the call prompt says "GoParcel will never ask for your code" (draft) and pages show "never share your code by phone" ✓; harassment after delivery: window `CFG-MASKED-CALL-WINDOW-HOURS` ✓ |
| Retention | `ntf_call_record` 180 days ✓, `ntf_quick_message` with the booking's records (schema §10 has no row: **OP-9**), timeline kept ✓, analytics 24 months ✓ |

---

## 16. Contracts

### 16.1 Offered (`modules/comms/contracts`)

| Contract | Kind | First caller |
|---|---|---|
| `CommsCalls.byDelivery(deliveryId)` | read | backoffice P9-07 |
| `CommsTimeline.forBooking(bookingId, role)` | read | backoffice monitor P9 |
| `CommsRetention.purgeCallRecords(now)`, `dropAnalyticsPartitionsBefore(month)` | command (worker) | backoffice P9 (**OP-9**) |
| ✓ `CommsRetention.purgeExpired`, `CommsRecipientLinks.sendRecipientLink` | — | unchanged |

### 16.2 Called

custody `CustodyDeliveries.get` / `byBooking` ✓ (+ fields, `listLiveByTrip`: **OP-7**), `RecipientAccess.resolve` ✓; network `getFacts` ✓; access `getContactForCall` (**OP-8**), `getContactForNotification` ✓, `getNotificationPreferences` ✓; shipments `getRecipientContact` ✓, `getFacts` ✓; platform `MaskedCalling` (new, **OP-2**), kernel services ✓.

---

## 17. New names (packages/contracts and code)

| Kind | Names |
|---|---|
| Error codes (named in arch, new in code) | `CALLING_UNAVAILABLE`, `LOCATION_NOT_ACTIVE`; `STATE_CONFLICT` reasons `CALL_WINDOW_CLOSED`, `CALL_IN_PROGRESS`, `MESSAGE_WINDOW_CLOSED` |
| Events | `comms.call.ended`, `comms.quick_message.sent` |
| Enums | `CALL_SESSION_PARTIES` (`SENDER_TRAVELER`, `RECIPIENT_TRAVELER`), `CALL_PARTIES`, `CALL_STATUSES`, `CALL_FAILURES`, `QUICK_MESSAGE_CODES`, `TIMELINE_EVENT_CODES`, `TIMELINE_AUDIENCES`, `ANALYTICS_EVENT_NAMES` + `ANALYTICS_EVENTS` schemas, `ANALYTICS_ENTITY_TYPES`, `LOCATION_NOT_ACTIVE_REASONS`, `MASKED_CALL_ADAPTERS` (`none`, `fake`) |
| Template | `QUICK_MESSAGE` (Meta `goparcel_quick_message_v1`) |
| Constants [PROPOSED] | `MASKED_CALL_MAX_SECONDS` (600, PO to confirm), `MASKED_CALL_TIMEOUT_MS` (8 000), `CALL_RATE_LIMIT` (6/caller/delivery/h), `QUICK_MESSAGE_RATE_LIMIT` (10/party/delivery/h), `QUICK_MESSAGE_WHATSAPP_COLLAPSE_MINUTES` (5), `LOCATION_PUT_RATE_LIMIT` (12/min), `LOCATION_WINDOW_LEAD_MINUTES` (30, PO to confirm), `LOCATION_CACHE_TTL_SECONDS` (120 ✓ AD-30), `LOCATION_FRESH_SECONDS` (60), `LOCATION_DECIMALS` (4), `TIMELINE_MAX_ITEMS` (200), `PARTITIONED_TABLES` |
| Code | `MaskedCalling` port, `NoneMaskedCallingAdapter`, `FakeMaskedCallingAdapter`, `Partitions` (renames `AuditPartitions`), `LocationRelay`, `comms/http/*` controllers |
| Handlers / sweeper | §12.2 names |
| Env | `MASKED_CALL_ADAPTER`, `MASKED_CALL_BASE_URL`, `MASKED_CALL_API_KEY`, `MASKED_CALL_WEBHOOK_SECRET`, `MASKED_CALL_CALLER_ID` |
| Columns (**OP-4**, **OP-5**) | `ntf_call_record.call_ref`, `.provider_call_ref`, `.ended_at`, `.failure`; `ntf_quick_message.to_party` |
| Orphan checks | `comms.call-session-delivery`, `comms.call-record-session`, `comms.quick-message-delivery`, `comms.timeline-booking` |
| Views | `trk_v_funnel_daily`, `trk_v_booking_funnel`, `trk_v_calls_per_booking` |
| Metrics | `comms.calls_total{outcome}`, `comms.call_duration_seconds`, `comms.call_provider_attempts{outcome}`, `comms.quick_messages_total{code}`, `comms.location.relay_connected`, `comms.location.puts_total{accepted}` (no delivery id label), `comms.timeline_rows_total`, `comms.analytics_rows_total` |
| Alerts | call failure rate > 20 % of ≥ 10 attempts in 15 min [PROPOSED] (as part 1 OP-14); relay disconnected > 5 min; DEFAULT-partition rows in `trk_analytics_event` ✓ |

**Config keys used:** `CFG-MASKED-CALL-WINDOW-HOURS` ✓ (24, PROPOSED). None new. **Switches:** none.

---

## 18. Stubs, fakes and test doubles

| Item | In P7 |
|---|---|
| Masked-calling vendor | `fake` in local/ci; `none` in dev/staging until **OP-1** |
| WhatsApp | console adapter ✓ locally and in CI; real sends wait for Meta ✓ |
| P7 outcome events | mapped as the marketplace part 2 spec names them; until they exist the sweeper covers call-session closing |
| Ops call (PD-29) | port ready; command in P9-03 |
| Analytics CSV / staff screens | P9-07 |
| Retention jobs | P9 |

---

## 19. Requirement-to-test map

"Int" = HTTP/contract test on Testcontainers Postgres with the worker and the fake providers; "Conc" = parallel; "E2E" = Playwright `--workers=2` (mocked API unless noted). Every test name carries its id.

| Requirement | Test | Level |
|---|---|---|
| P7-01 schema: CHECKs, partial uniques, append triggers, grants, no FK | **T-DB-COM-01** bad party / status / audience rejected; two open sessions per pair rejected; two final call rows per `call_ref` rejected; quick message sender→recipient rejected; UPDATE/DELETE on the four append tables fail (grant and trigger separately) | Int |
| Partitions (schema §1.3a ✓) | **T-DB-COM-02** migration leaves 13 monthly partitions of `trk_analytics_event`; `platform.partitions` is idempotent for both tables; a row in its DEFAULT partition raises the alert (extends T-AUD-03 ✓) | Int |
| Orphan checks | **T-DB-COM-03** each §2.2 check reports a broken reference | Int |
| NOTIF-003 session opens at CONFIRMED (both pairs) | **T-CALL-01** `booking.confirmed` → two sessions with `opened_at` = event time; replay → still two | Int |
| NOTIF-003 window: open while live, closes window after terminal | **T-CALL-02** call while IN_TRANSIT → 202; DELIVERED at T: call at T+23h59 → 202, at T+24h01 → `STATE_CONFLICT CALL_WINDOW_CLOSED` (TestClock; `CFG-MASKED-CALL-WINDOW-HOURS` = 24); the same for CANCELLED; the check holds even before the sweeper ran (custody `terminalAt`); sweeper sets `closes_at`, then `closed_at` | Int |
| Reopen (PD-28) | **T-CALL-03** terminal → reopened → call allowed again; session reopened or a new one created | Int |
| Recipient ↔ Travel Partner session; pairs only | **T-CALL-04** recipient with OTP session calls → fake receives from = recipient number, to = traveler number; Travel Partner `with: RECIPIENT` the reverse; recipient without session / other delivery's token → generic `NOT_FOUND`; sender `with: RECIPIENT` → `VALIDATION_FAILED`; stranger → `NOT_FOUND` | Int |
| NOTIF-003 real numbers never shown; metadata stored | **T-CALL-05** 202 body has no number; `ntf_call_record` INITIATED + COMPLETED rows with duration; each number decryption logged with `call:<id>` (`idn_sensitive_access`, `shp_sensitive_access`) | Int |
| Webhook authenticity, dedupe, ignored fields | **T-CALL-06** forged or stale signature → 401 and nothing stored; duplicate and redelivered webhook → one final row, one `comms.call.ended`; From/To in the body appear in no table, log or event; unknown ref < 2 min → 503 | Int |
| Outcomes | **T-CALL-07** fake outcomes completed / no-answer / busy / canceled / failed → the mapped status; no webhook for 30 min → `FAILED TIMEOUT` by the sweeper | Int |
| INT-05 fallback "Calling unavailable; template messages remain" | **T-CALL-08** adapter `none` → `CALLING_UNAVAILABLE` and `callingAvailable: false`; provider 5xx / timeout → final `FAILED` row, `CALLING_UNAVAILABLE`; breaker opens after repeated failures → no provider call; quick messages still work | Int |
| Recording off; max duration | **T-CALL-09** every recorded `/calls/v1/connect` has `record: false` and `maxDurationSeconds` = 600 | Int |
| Stage A allow-list | **T-CALL-10** alpha + a number not allow-listed → no provider call, `REFUSED SUPPRESSED_ALPHA`, `CALLING_UNAVAILABLE {reason: ALPHA}` | Int |
| Limits | **T-CALL-11** 7th call in an hour → `RATE_LIMITED`; second call within 90 s without a result → `CALL_IN_PROGRESS`; same `Idempotency-Key` → replayed 202, one provider call | Int, Conc |
| Fake server contract | **T-FAKE-CALL-01** (fake-providers Vitest) connect, queued outcomes, signature over timestamp+body, `record: true` refused, redeliver | Unit |
| NOTIF-004 fixed list only, no free text | **T-QMS-01** body with `text` or an unknown code → `VALIDATION_FAILED`; the table has no text column (schema introspection) | Int |
| NOTIF-004 pairs, parties, window | **T-QMS-02** allowed codes per party/mode; Travel Partner must name `to`; sender → recipient impossible; after the window → `MESSAGE_WINDOW_CLOSED`; rate limit | Int |
| Quick-message delivery | **T-QMS-03** message → `QUICK_MESSAGE` in-app + WhatsApp to a user (deep link to the live stage page), one WhatsApp `recipient:<id>` to the recipient (`r/<token>` at send), param = preset in the receiver's language; second message within 5 min → no second WhatsApp; list read by both sides | Int |
| PD-57 L2: Travel Partner bus/car only | **T-LOC-01** train trip: Travel Partner PUT → `LOCATION_NOT_ACTIVE TRAIN`; bus and car → 204; sender on a train trip inside the window → 204 | Int |
| PD-57 L3: final window only; L6 stops at handover | **T-LOC-02** before `window_starts_at − 30 min` and before any tap → `NOT_IN_WINDOW`; after the "30 min away" tap → accepted; after verification or past `sync_due_at` → `VERIFIED` / `NOT_IN_WINDOW` and GET returns `null` | Int |
| L1 counterparty only | **T-LOC-03** sender sees the Travel Partner's PICKUP position; the recipient does not (DELIVERY not live); staff token / stranger → `NOT_FOUND` | Int |
| AD-30 relay across instances | **T-LOC-04** two API instances on one DB: PUT on A, GET on B within 2 s; `stop: true` clears; no update for 60 s → `null`; after 2 min evicted; B reconnect re-listens | Int |
| **L5 nothing persisted** | **T-LOC-05** a session of PUTs with sentinel coordinates (e.g. 23.45678, 77.98765) then a scan of **every table** in `app` (rows cast to text, incl. `plt_idempotency_record`, `plt_audit_log`, `plt_outbox`, rate-limit rows, `trk_*`), the captured pino and Sentry output, and `pg_stat_statements` if enabled: the sentinel digits (rounded and unrounded) appear nowhere; no analytics row, event or metric label names location | Int |
| L4 only while the page is open | **T-E2E-COM-03** toggle is off on load; on → PUT every ≤ 15 s; page hidden → `stop: true` and no more PUTs; reload → off again; nothing in IndexedDB or caches | E2E |
| TRACK-001 timeline with server times | **T-TLN-01** a full journey writes BOOKED, CONFIRMED, PACKED, SEAT_REVEALED, APPROACHING, PICKED_UP, DELAYED, DELIVERED with event times, once each (replay → none); exception and cancelled rows | Int |
| Timeline visibility | **T-TLN-02** sender, Travel Partner and recipient each see only `ALL` + their own rows; recipient never sees PACKED, REPORT_*, EXCEPTION cause; no params carry seat, price, name, code | Int |
| Delay fan-out | **T-TLN-03** `network.trip.delay_reported` → one DELAYED row per live delivery of the trip, none for finished ones | Int |
| NFR-OBS-03 analytics for funnel steps | **T-ANL-01** each §8.2 source event → one row with the right name, entity and `actor_pseudo = blindIndex(PSEUDONYM, userId)`; replay → none; partition by month | Int |
| **Analytics has no personal data** | **T-ANL-02** every `ANALYTICS_EVENTS` schema: no non-enum string field, no forbidden field names (T-EVT-01 ✓ list + `lat`, `lng`, `text`); a journey's rows scanned for the users' phones, names, tokens, codes and seat → none; recipient actions have `actor_pseudo` NULL; no location rows | Unit, Int |
| KPI views | **T-ANL-03** seeded events → `trk_v_booking_funnel` and `trk_v_calls_per_booking` counts match | Int |
| NOTIF-001 on-screen list and read | **T-NTF-26**, **T-NTF-27** ✓ (comms part 1 §14) | Int |
| Notification page and bell | **T-E2E-COM-01** bell badge from `unreadCount` ("99+"), opening `/notifications` calls read with the newest id, items open their deep links, axe clean | E2E |
| `/deliveries/:id` timeline and controls | **T-E2E-COM-02** timeline renders every code; Call hidden when unavailable or after the window; 202 text; `CALLING_UNAVAILABLE` copy; quick-message sheet shows the party's list; axe clean; handover and recipient pages show the un-hidden controls; `Permissions-Policy` allows geolocation only on those routes; `/r/:token` within budget | E2E |
| Privacy over P7-06/07 | **T-PRV-COM-01** log capture over calls, webhooks, messages, location and notifications: no phone, token, coordinate, preset text or code in logs, events, errors or metrics | Int |
| P7 exit (comms part): "notifications open the right screens" | **T-NTF-30** every template of the registry (incl. `QUICK_MESSAGE` and the marketplace part 2 templates) has a deep link that resolves to an App Flow §2.4 route or `recipient:<id>` and the web router (extends T-NTF-07 ✓) | Int |

---

## 20. Open points for approval

"Accept" applies the recommendation; doc changes are written in the pull request of the task that needs them.

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | **Masked-calling vendor not chosen** (INT-05 [TBD], arch X-2); the Plan's P7 gate is "masked-calling sandbox" | Accept: build and merge P7-06 on the **fake** adapter (§4.3) with `none` in dev/staging; gate becomes "**fake now, vendor sandbox before staging calls are enabled**" (and before Stage A, which uses a sandbox per App Flow §12). Product owner chooses the vendor against §4.4 hard criteria (Indian numbers, TRAI/DoT-compliant operation, authenticated callbacks, recording off, per-call duration cap and reference mapping, sandbox, DPA); the vendor adapter + contract tests become a follow-up task. **Doc change:** Plan P7 Gate line; Plan follow-up row |
| **OP-2** | Platform spec §14 says masked calling "is added to this spec before P7-06" | Accept §4.1–§4.3 as **platform §14.14** (port, adapters `none`/`fake`, env, webhook path `webhooks/masked-calling`, fake routes). **Doc change:** platform spec §14, §14.12, §14.13 |
| **OP-3** | `CALLING_UNAVAILABLE`, `LOCATION_NOT_ACTIVE` have no HTTP status in any doc | Accept 503 and 409. **Doc change:** arch §9.1 code list if it carries statuses (else none) |
| **OP-4** | `ntf_call_record` is append-only but a call has a start and an outcome; webhooks need a dedupe key | Accept two rows per call linked by `call_ref` with a partial unique on the final row; add `call_ref`, `provider_call_ref`, `ended_at`, `failure`. **Doc change:** schema §8.5 row |
| **OP-5** | `ntf_quick_message` has no receiver; a Travel Partner message may go to the sender or the recipient | Accept `to_party` with the pair CHECK. **Doc change:** schema §8.5 row |
| **OP-6** | Quick messages are useless if the receiver is not on the page; NOTIF-001's table has no row for them | Accept a `QUICK_MESSAGE` notification (in-app + WhatsApp by preference; recipient WhatsApp), preset text as the only variable, 5-min WhatsApp collapse; one Meta template for the product owner to submit. **Doc change:** PRD NOTIF-001 table row; App Flow §10 row |
| **OP-7** | comms needs custody data it cannot read today: stage tap times (location window), live deliveries per trip (delay timeline), and the pages need comms availability flags | Accept additive reads: `CustodyDeliveries.get` stages add `approach30At`, `arrivedAt`; new `CustodyDeliveries.listLiveByTrip(tripId)`; `clientConfig.comms` on `GET /deliveries/{id}` and the recipient view (marketplace host calls a comms-free computation from custody + config; `callingAvailable` from the kernel `MaskedCalling.available()`). **Doc change:** custody spec §19.1, §14 (party view), §10.3 |
| **OP-8** | `access.getContactForNotification(userId, notificationId)` logs purpose `notification:<id>` only | Accept `access.getContactForCall(userId, callId)` (same query, purpose `call:<id>`). **Doc change:** access spec contract table |
| **OP-9** | Call records must be purged at 180 days and analytics partitions dropped at 24 months, but append triggers block DELETE and `worker_rw` has no DDL; `ntf_quick_message` has no retention row | Accept (built in P9): `ntf_call_record` guard trigger allowing DELETE only by `worker_rw` for rows older than 180 days; `app.plt_drop_partitions_before(table, month)` SECURITY DEFINER for the two partitioned tables; `ntf_quick_message` kept with the booking's records like the timeline (no PII). **Doc change:** schema §10, §12; platform §2.2 |
| **OP-10** | New events `comms.call.ended`, `comms.quick_message.sent`, new subscriptions, new sweeper `comms.sweep-call-sessions` | Accept. **Doc change:** arch §7.5 catalogue rows, §7.6 sweeper row |
| **OP-11** | PD-29 ops masked call to the recipient has no session pair | Accept for P9-03: `parties` value `OPS_RECIPIENT` (staff phone first leg) using the same port; decided in the P9 spec. No doc change now |
| **OP-12** | Call recording [TBD, counsel] | Accept **off** until counsel answers; the adapter never requests recording and the vendor account disables it. Legal answer stays with the product owner/counsel |
| **OP-13** | "Final window" for location has no duration | Accept: from the first approach tap or `window_starts_at − 30 min`, whichever is earlier, until verification / sync deadline. **30 min proposed, product owner to confirm.** **Doc change:** arch §8.9 one sentence (or a config key `CFG-LOCATION-WINDOW-MINUTES` if the product owner wants it tunable — then PRD Appendix A) |
| **OP-14** | AD-30 requires `pg_notify` payloads never in statement logs; Supabase settings are host-controlled | Accept encrypted payloads (§6.3) plus `log_parameter_max_length = 0` for the API role where allowed; product owner confirms Supabase `log_statement` is not `all` on staging/production (hosting). **Doc change:** arch §8.9 ("payload encrypted") |
| **OP-15** | TRACK-001 timeline has no read endpoint in arch §9.5; the booking view's timeline is booking states only | Accept `GET /deliveries/{id}/timeline` and `GET /recipient/{token}/timeline` hosted by comms. **Doc change:** arch §9.5 row; App Flow §5.5 / §7 endpoint notes |
| **OP-16** | PRD §11 "Match rate = parcels with ≥ 1 match" — match searches emit no event | Accept the proxy "≥ 1 match alert, request or offer" (no event on reads). **Doc change:** PRD §11 formula note. (Alternative: a marketplace event on search, rejected — writes on every read) |
| **OP-17** | Analytics rows and account deletion (DPDP) | Proposed: keep (pseudonymous, no personal data, 24 months). **Counsel / product owner to confirm.** If rejected: delete rows by `actor_pseudo` on deletion (P9) |
| **OP-18** | Values marked [PROPOSED]: `MASKED_CALL_MAX_SECONDS` 600, quick-message list (§5), call/message/location rate limits, sweeper cadence, call failure alert | Accept as constants until pilot data; list and 600 s for the product owner to confirm |

---

## 21. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 — DRAFT | 2 Jan 2027 | First draft for the P7 spec gate: comms tables (P7-01), masked calling on a provider port with a fake adapter, quick messages, live-location relay, timeline and analytics consumers, in-app endpoints, comms screens and tests; OP-1 … OP-18 |

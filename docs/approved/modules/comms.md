# GoParcel — Module Specification: `comms` (notification core)

| | |
|---|---|
| Version | **1.2 — APPROVED** by the product owner with the P6-02 pull request: recipient links (custody spec §4.5, §4.7, OP-24) — §6.2 handler, template `RECIPIENT_LINK` and command `comms.sendRecipientLink(deliveryId)`; §9 the custody and shipments reads. v1.1 archived unchanged at `docs/archive/modules/comms_v1.1.md` |
| Status | Approved; in force from `docs/approved/modules/`. OP-1 … OP-16 (§15) accepted as recommended; changes they make to other approved documents are written in the pull requests of the tasks that need them (architecture §19) |
| Date | 1 Jan 2027 |
| Covers | Implementation Plan v1.4 task **P2-09** (notification core, M4); the comms side of **P2-02** (WhatsApp delivery reports, NOTIF-002) and of **P2-12** (tests); the detail of the in-app endpoints built in **P7-07**; the mechanism every later phase uses to add its templates |
| Sources | PRD v2.5 §4.2 USER-001, USER-002; §4.13 NOTIF-001, NOTIF-002; MATCH-005; HAND-006 (acceptance criteria); §6 NFR-REL-02, NFR-PRIV-02, NFR-OBS-01; §12.1 Stage A; Appendix A `CFG-NOTIF-RETRIES`; PD-12, PD-29, PD-59. Architecture v1.6 §6.1, §6.3, §7.2, §7.5, §7.6, §8.13, §9.1, §9.3, §9.5, §11.3, §14.4, §14.5, §19, AD-38. Database Schema v1.3 §1.2, §1.3a, §5.2, §5.2a, §8.5, §9.2, §10, §12. App Flow v1.2 §2.1, §2.4, §2.5, §8, §10. Implementation Plan v1.4 §2, §5, P2-02, P2-09, P2-12, P7-07. Platform specification v1.4 §5, §6, §7.4, §7.5, §9. Decision `GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0 (PD-59 / AD-38) |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents (architecture §19 step 1). Where the approved documents already say something, this spec cites them and does not repeat the rule.
- Anything that would **change** an approved document is not decided here. It is listed in **§15 Open points**, each with a recommendation, for the product owner to accept or reject at approval.
- "comms" = `apps/api/src/modules/comms/`. It is a **consumer** module (architecture §6.1, layer C). It may call the messaging port of the kernel and the **read contracts** of every module, and nothing else (architecture §6.3). It may subscribe to every event.
- Names in `code` that are states, errors, events, config keys or template codes are defined **only** in `packages/contracts` (architecture §19 step 4). New names are listed in §12.
- The kernel (outbox, handlers, sweepers, config, rate limits, audit, logging, metrics) is specified in the platform specification. This spec references it and does not re-specify it.
- The `messaging` port (WhatsApp adapter, alpha allow-list, budgets, circuit breaker, webhook verification) is specified in **platform specification §14**, written separately for P2-02. §9.2 below states only what comms needs from it; §14 is authoritative.

---

## 1. Scope

### 1.1 In scope

| Part | Plan task | Delivered |
|---|---|---|
| Tables `ntf_template`, `ntf_notification` | P2-09 | Full (§2) |
| Template model, contracts registry, seed mechanism for later phases | P2-09 | Full (§3) |
| Notification consumer: event → recipients → in-app row + WhatsApp row | P2-09 | Full mechanism (§5); P2 templates only (§7.1) |
| WhatsApp sending through the messaging port, retries with backoff, dead letters with an ops alert; no SMS (PD-59) | P2-09 | Full (§5.4–§5.6) |
| Delivery reports (NOTIF-002) applied to notification rows | P2-02 (webhook, platform) + P2-09 (comms handler) | Comms side (§5.7) |
| Preferences: WhatsApp opt-out → on-screen only (USER-002) | P2-09 (comms reads access) | Full (§5.2) |
| Deep-link rule | P2-09 | Full (§6) |
| In-app endpoints `GET /notifications`, `POST /notifications/read` | **P7-07** (Plan) | Specified here (§8); built in P7-07 unless OP-10 moves them |
| Sweeper `comms.sweep-retry` | P2-09 | Full (§5.5; see **OP-1**) |
| Tests | P2-12 | §14 |

### 1.2 Out of scope here

| Item | Where it is specified or built |
|---|---|
| `messaging` adapters, alpha allow-list, OTP budgets, circuit breaker, webhook signature check, messaging incident | Platform specification §14 (P2-02) |
| OTP sending (login, recovery, phone change, payout change, deletion, code regeneration, recipient OTP) | access and custody call `messaging` directly; OTP never goes through comms. OTP still goes by WhatsApp to a user who opted out (USER-002) — that rule lives in the access specification |
| Opt-in capture, consent rows, `PATCH /me/preferences`, `/settings/notifications` screen | access specification (P2-06) and P2-10 (screens). Comms only reads the result (§9.1) |
| Recipient link token and `custody.getRecipientLink` | custody specification (P6-02). Comms sends the link from P6 on (§6.2) |
| Masked calling, quick messages, timeline, analytics (`ntf_masked_call_session`, `ntf_call_record`, `ntf_quick_message`, `trk_*`) | comms specification part 2 (P7-01, P7-07) |
| Templates and event mappings of later phases (match alerts, bookings, payments, handovers, disputes, payouts) | Each phase's module specification adds rows to §7.2 by the mechanism of §3.4 |
| Match-alert daily cap (`CFG-MATCH-ALERT-MAX-PER-DAY`) | marketplace (architecture §8.3): beyond the cap no event is emitted, so comms sends nothing |
| Email receipts (NOTIF-001 [RECOMMENDED]) and web push [DEFERRED] | Not in the MVP build. The `EMAIL` channel value exists in the schema but no adapter or template uses it |
| Quiet hours | No approved document defines them. None are applied |
| Screens `/notifications`, header bell | P7-08 (Plan) |
| Retention purge of `ntf_notification` (12 months, schema §10) | P9 (`backoffice.retention` calls comms `purgeExpired`; see **OP-15**) |

---

## 2. Tables (P2-09)

Columns and constraints are exactly schema §8.5. This section adds **types, defaults, CHECKs and indexes** only. "std" columns are as schema §1.2 (`id uuid PK` UUIDv7, `created_at`, `updated_at`, `version`). No foreign keys: every `ntf_*` id column is a reference without FK (schema §9.2, architecture §11.3).

### 2.1 `ntf_template` (std)

| Column (schema §8.5) | Type and constraint added here |
|---|---|
| `code` | `text NOT NULL`; must be a template code of the contracts registry (§3.2) — checked by test **T-NTF-08**, not by the database |
| `channel` | `text NOT NULL` CHECK `IN ('WHATSAPP','EMAIL','IN_APP')` (schema) |
| `language` | `text NOT NULL` CHECK `IN ('en','hi')` (same values as `usr_profile.language`, schema §5.2) |
| `provider_template_id` | `text NULL`. For `WHATSAPP`: the Meta template name approved on the WhatsApp Business Account. `CHECK (channel <> 'WHATSAPP' OR provider_template_id IS NOT NULL)` |
| `body` | `text NOT NULL`. For `WHATSAPP`: the body exactly as submitted to Meta, with `{{1}}`, `{{2}}` … placeholders. For `IN_APP`: the English (or Hindi) reference text with named placeholders `{name}` (see **OP-7**) |
| `version` | **Name clash:** std already has `version integer` for conditional updates (schema §1.2). See **OP-2**. This spec assumes the template version is `template_version integer NOT NULL` and std `version` keeps its std meaning |
| `active` | `boolean NOT NULL DEFAULT false`. `true` only after Meta approved the WhatsApp template (Meta approval status is not stored; `active` is the switch) |

Indexes and constraints:
- UNIQUE `(code, channel, language, template_version)` (schema; `version` in the schema text, **OP-2**).
- Partial UNIQUE `(code, channel, language) WHERE active` — at most one active row per code, channel and language. A new version is a new row; activating it deactivates the old one in the same migration.

### 2.2 `ntf_notification` (std)

| Column (schema §8.5) | Type and constraint added here |
|---|---|
| `recipient_type` | `text NOT NULL` CHECK `IN ('USER','RECIPIENT','STAFF')` (schema) |
| `recipient_key` | `text NOT NULL` — `user:<id>`, `recipient:<deliveryId>`, `staff:<id>` (schema) |
| `user_id` | `uuid NULL`. `CHECK ((recipient_type = 'USER') = (user_id IS NOT NULL))` |
| `delivery_id` | `uuid NULL`. `CHECK (recipient_type <> 'RECIPIENT' OR delivery_id IS NOT NULL)` |
| `event_id` | `uuid NOT NULL` — the outbox event id that caused the notification |
| `template_code` | `text NOT NULL` |
| `params` | `jsonb NOT NULL DEFAULT '{}'` — ids, amounts, dates, reason codes; **no personal data** (schema). Validated against the template's params schema in contracts (§3.2) before insert |
| `channel` | `text NOT NULL` CHECK `IN ('WHATSAPP','EMAIL','IN_APP')` (same values as `ntf_template.channel`). `CHECK (channel <> 'IN_APP' OR recipient_type = 'USER')` |
| `status` | `text NOT NULL` CHECK `IN ('QUEUED','SENT','DELIVERED','FAILED','DEAD')` (schema). Transitions in §4 |
| `attempts` | `integer NOT NULL DEFAULT 0`, `CHECK (attempts >= 0)` |
| `provider_message_id` | `text NULL` — the WhatsApp message id of the **latest** attempt |
| `deep_link_path` | `text NULL`. `CHECK (deep_link_path IS NULL OR deep_link_path LIKE '/%' OR deep_link_path ~ '^recipient:[0-9a-f-]{36}$')` — an app path, or `recipient:<deliveryId>`; never a token (schema, §6) |
| `read_at` | `timestamptz NULL`. `CHECK (read_at IS NULL OR channel = 'IN_APP')` |
| `sent_at` | `timestamptz NULL` — time the provider accepted the message (WhatsApp) or the row was created (IN_APP, **OP-8**) |

Indexes and constraints:

| Index | Why |
|---|---|
| UNIQUE `(event_id, template_code, channel, recipient_key)` (schema) | Idempotency (§5.3) |
| `(user_id, created_at) WHERE channel = 'IN_APP'` (schema) | `GET /notifications` |
| `(user_id) WHERE channel = 'IN_APP' AND read_at IS NULL` | Unread count (§8) |
| Partial UNIQUE `(provider_message_id) WHERE provider_message_id IS NOT NULL` | Delivery reports find their row (§5.7) |
| `(updated_at) WHERE status IN ('QUEUED','FAILED')` | Due index of the sweeper `comms.sweep-retry` (schema §1.3a: every sweeper has a partial index on its due column) |

**Stored nowhere:** phone numbers, names and message bodies (schema §8.5). The phone is decrypted at send time (§5.4).

### 2.3 Grants, orphan check, retention

- Grants follow platform spec §2.2: both tables are mutable → `SELECT, INSERT, UPDATE` for `api_rw` and `worker_rw`. No `DELETE` until **OP-15**.
- Orphan check (platform spec §5.7): comms registers `comms.ntf-notification-user` — `user_id` values with no row in access's read view `idn_v_user_status` (schema §11). `delivery_id` gets its check with P6, when the custody read contract exists.
- Retention: 12 months [PROPOSED] (schema §10); purge in P9 (**OP-15**). Account deletion: nothing to anonymise (no personal data in these tables).
- Both tables are created in one migration of P2-09 with their raw-SQL registry entries (platform spec §2.4).

---

## 3. Templates (P2-09)

### 3.1 What a template is

One **template code** (e.g. `KYC_VERIFIED`) has up to four active rows in `ntf_template`: `WHATSAPP` × `en`/`hi` and `IN_APP` × `en`/`hi`. NOTIF-001: WhatsApp messages use **approved templates**; templates exist in English and Hindi [PROPOSED].

### 3.2 Contracts registry

`packages/contracts/src/notifications.ts` (new) defines, per template code:

| Field | Meaning |
|---|---|
| `code` | The template code (a contracts name) |
| `category` | `TRANSACTIONAL` or `MARKETING` (USER-002). The MVP has no marketing templates |
| `params` | Zod schema of `params`. Field names may not contain any word of `FORBIDDEN_PAYLOAD_WORDS` (`phone`, `name`, `token`, `code`, `otp`, `pnr`, `seat`, `email`, `address`) — the same check as event payloads (platform spec §5.1, test T-EVT-01) |
| `whatsappParams` | Ordered list of `params` fields that fill `{{1}}`, `{{2}}` … of the Meta body |
| `deepLink` | Function from `params` to the app path of App Flow §10, or `RECIPIENT_LINK` (§6) |

The web imports the same registry to render in-app items (**OP-7**).

Constants (not config keys; [PROPOSED], tune before Stage P): `NOTIF_RETRY_BASE_MINUTES = 1`, `NOTIF_QUEUED_STALE_MINUTES = 10`, `NOTIF_PAGE_SIZE_MAX = 50`.

### 3.3 Language and version selection

- At send time, comms picks the active `WHATSAPP` row for the code in the user's `usr_profile.language` (read through access, §9.1). If no active row exists in that language, it uses `en` and logs a warning with the code. If no active `en` row exists either, the attempt fails as `TEMPLATE_UNAVAILABLE` (§5.4) — never a silent skip.
- The template version is chosen at send time, so the row stores only `template_code`.
- In-app text is rendered in the reader's UI language (**OP-7**), not the profile language.

### 3.4 How a later phase adds templates

Each phase that adds a notification does all of this in the pull request of its task, and lists it in its own module specification:

1. Adds the code to the contracts registry (§3.2) with its params schema, WhatsApp parameter order and deep link.
2. Adds a **seed migration** inserting the `ntf_template` rows: `WHATSAPP` and `IN_APP`, `en` and `hi`, `template_version = 1`, `active = true` only for rows whose Meta template is approved (schema §12 "Seeds: … templates").
3. Submits the WhatsApp template to Meta (category UTILITY) **before** the phase starts; approval is a long-lead item like Meta business verification (Plan §3).
4. Adds the event → template mapping to the comms catalogue (`modules/comms/notifications/catalogue.ts`) and declares the handler (§7).
5. Adds its strings to the copy file (DD-6) and its tests (T-NTF-05, T-NTF-06, T-NTF-08 cover every catalogue entry automatically).

A change of wording is a new `template_version` row (a new Meta template name, because Meta templates are approved per name and language).

---

## 4. Notification states

Values are exactly schema §8.5. There is no `ntf_state_event` table (the schema lists none); `attempts`, `sent_at` and `updated_at` are the history.

| From | To | When |
|---|---|---|
| — | `QUEUED` | WhatsApp row created by the consumer (§5.1) |
| — | `DELIVERED` | In-app row created (it is in the user's list at once; **OP-8**) |
| `QUEUED`, `FAILED` | `SENT` | The provider accepted the message (`provider_message_id`, `sent_at` set) |
| `QUEUED`, `FAILED` | `FAILED` | The attempt failed and attempts remain |
| `QUEUED`, `FAILED` | `DEAD` | The attempt failed and no attempt remains, or the failure is `RECIPIENT` (**OP-3**) |
| `SENT` | `DELIVERED` | `platform.message.delivery_reported` with `DELIVERED` (platform reports `read` as delivered; §5.7) |
| `SENT` | `FAILED` / `DEAD` | `platform.message.delivery_reported` with `FAILED`; `DEAD` if no attempt remains or `RECIPIENT` |
| `FAILED` | `DELIVERED` | A late `DELIVERED` report for the latest `provider_message_id` |

`DELIVERED` and `DEAD` are final. A report never moves a row backwards. `read_at` (in-app only) is set independently of `status`.

---

## 5. Consumer design (P2-09)

### 5.1 Flow

```
business tx (e.g. access KYC verified) ──outbox──▶ relay ──▶ comms.notify-<event>  (kernel handler tx)
   1. build notifications from the catalogue (§7): recipients, template code, params, deep link
   2. read preferences through access (§5.2)
   3. INSERT ntf_notification rows … ON CONFLICT DO NOTHING (§5.3)
        IN_APP  → status DELIVERED
        WHATSAPP → status QUEUED, and outbox.emit('comms.notification.queued', { notificationId, attempt: 1 })
──outbox──▶ relay ──▶ comms.send-whatsapp  (kernel handler tx, §5.4)
──▶ messaging port ──▶ Meta Cloud API
Meta ──webhook (platform §14.8)──▶ platform.message.delivery_reported ──▶ comms.record-delivery-report (§5.7)
comms.sweep-retry (every minute) ──▶ re-queues FAILED rows after backoff; stale QUEUED rows (§5.5)
```

- Notifications are created only from committed events (outbox, architecture §7.5), so a rolled-back business transaction creates none, and a failed notification never touches the business transaction (NOTIF-001 rules).
- All comms handlers run **in the worker** (architecture §7.6). The API only serves §8.

### 5.2 Recipients and preferences (USER-002)

For each `USER` recipient, comms reads `access.getNotificationPreferences(userIds)` (§9.1): `{ status, language, whatsappOptIn, marketingOptIn }`. No decryption happens here.

| Case | In-app row | WhatsApp row |
|---|---|---|
| Transactional template, `whatsappOptIn = true` | Yes | Yes |
| Transactional template, `whatsappOptIn = false` | Yes | **No** — on-screen only (USER-002, PD-59) |
| Marketing template | Only if `marketingOptIn = true` | Only if `marketingOptIn` **and** `whatsappOptIn` |
| User `DELETED` | No | No |
| `RECIPIENT` (no account, from P6) | — (no in-app list) | Yes (recipient link and delivery updates; no opt-in concept for recipients in the documents) |

- Transactional notifications cannot be switched off (USER-002): the in-app row is always written for a transactional template.
- The opt-in is read when the notification is created. A user who opts out later still receives WhatsApp rows already queued (at most a few minutes of retries).
- OTP is not a notification: it is sent by access through `messaging` even when the user opted out (USER-002, PD-59).

### 5.3 Idempotency

- The kernel dedupes each handler per event (`plt_processed_event`, platform spec §5.3).
- Each row is inserted with `ON CONFLICT (event_id, template_code, channel, recipient_key) DO NOTHING` (schema UNIQUE). A replayed event therefore never creates a second row or a second `comms.notification.queued` event (the emit happens only when the insert returned a row).
- `comms.send-whatsapp` sends only if the row is `QUEUED` or `FAILED` **and** `attempts = payload.attempt − 1`. A duplicate or late send job finds `attempts` already advanced and does nothing.

### 5.4 Sending (`comms.send-whatsapp`)

Runs in the kernel handler transaction (platform spec §5.3), like `platform.files-replicate`, which also calls a provider inside its handler:

1. `SELECT … FROM ntf_notification WHERE id = :id FOR UPDATE`; apply the guard of §5.3; otherwise return.
2. `attempts = attempts + 1`, `updated_at = :now`.
3. `access.getContactForNotification(userId, notificationId)` (architecture §8.13) returns the E.164 phone and language. Access writes `idn_sensitive_access` (`kind = CONTACT_DECRYPT`, `purpose = notification:<id>`, schema §5.2a) **in this transaction**. No phone (deleted or released number) → `DEAD`, no alert, reason `NO_CONTACT` in the log.
4. Pick the template (§3.3); render the parameters from `params`; build the URL-button suffix from the deep link (§6).
5. `messaging.sendTemplate(…)` (§9.2) with `subject = { type: 'ntf_notification', id }`. One provider attempt, 10 s timeout, both inside messaging (platform spec §14.2).
6. Result (`SendResult`, platform spec §14.2):
   - `ok: true` → `SENT`, `provider_message_id`, `sent_at = :now`;
   - `PROVIDER`, `CIRCUIT_OPEN`, `CONFIGURATION`, or no active template row (`TEMPLATE_UNAVAILABLE`, comms' own log reason) → `FAILED`; if `attempts ≥ 1 + CFG-NOTIF-RETRIES` → `DEAD` and the ops alert (§5.6);
   - `RECIPIENT` (the provider refused this number) → `DEAD` at once with the alert (**OP-3**);
   - `SUPPRESSED_ALPHA` (alpha allow-list) → **OP-4**.
7. Commit. The handler **does not throw** on a provider failure, so the attempt, the status and the decryption log always commit. It throws only on unexpected errors (database); then the kernel's pg-boss retry and dead-letter queue apply (platform spec §5.3, §9.3).

Consequences, accepted here:
- A timeout after Meta accepted the message, or a crash between the provider call and the commit, can send the message twice (at-least-once, NFR-REL-02). Never zero times without a `FAILED`/`DEAD` row.
- The transaction holds one connection for up to the send timeout. The `comms.send-whatsapp` queue runs **at most 2 jobs at a time per worker** [PROPOSED], inside the worker's connection budget (platform spec §3.1).

### 5.5 Retries with backoff (`comms.sweep-retry`)

NOTIF-002: bounded retries with backoff (`CFG-NOTIF-RETRIES`), then dead letter. Retries are driven by the row, not by the pg-boss job, so the count survives restarts and delivery-report failures use the same budget.

| Item | Rule |
|---|---|
| Attempts | First attempt + `CFG-NOTIF-RETRIES` retries (PRD proposes 3 → at most 4 attempts). Read through `config.get` at each decision (**OP-1**) |
| Backoff | Retry *n* (n = 1, 2, 3 …) is due `NOTIF_RETRY_BASE_MINUTES × 2^(n−1)` after the failure: 1, 2, 4 minutes [PROPOSED] |
| Sweeper | `comms.sweep-retry`, a kernel sweeper (platform spec §5.5), cron every minute, lease 2 min. `listDue(now, limit)` reads `status = 'FAILED' AND updated_at <= now − backoff(attempts)`, plus `status = 'QUEUED' AND updated_at <= now − NOTIF_QUEUED_STALE_MINUTES` (a send job that never ran) |
| Work | In one transaction: lock the row, re-check it is still due, set `updated_at = :now`, emit `comms.notification.queued { notificationId, attempt: attempts + 1 }` |
| Owner | comms sweeps its own table, so it needs no other module's `listDue…` contract |

This sweeper is new; see **OP-1** (Plan §5 and architecture §7.6 list every sweeper).

### 5.6 Dead letters and the ops alert

- The dead letter of a notification is its row in status **`DEAD`** (NOTIF-002, PD-59: no SMS, critical messages included).
- Each new `DEAD` row (except the cases marked "no alert": `NO_CONTACT`, alpha block **OP-4**) raises an **ops alert**: an error log line and a Sentry event (the interim alert path, platform spec §9.3, TD-21), grouped by template code, carrying notification id, template code, event name, attempts and the last error class — never a phone, name or link.
- Metric `comms.notifications_dead` (dimension template code) feeds the CDK alarm at P10-00a.
- How ops sees and handles dead letters in the pilot: **OP-13**.
- Separately, a comms job that the kernel itself dead-letters (`<queue>.dead`, unexpected errors) raises the kernel's dead-letter alert (platform spec §9.3).

### 5.7 Delivery reports (NOTIF-002; P2-02 webhook)

The webhook `GET`/`POST /api/v1/webhooks/whatsapp` (signature check, store, outbox) is platform (P2-02, platform spec §14.8). It emits `platform.message.delivery_reported` `{ messageId, providerMessageId, subjectType, subjectId, status, failureClass }` once per message, when it first reaches `DELIVERED` or `FAILED`. Handler `comms.record-delivery-report`:

1. Ignore every `subjectType` except `ntf_notification` (OTP reports are access's). Lock the row `id = subjectId`; if its `provider_message_id` differs from the event's, the report is for an older attempt → ignore.
2. Apply §4: `DELIVERED` → `DELIVERED`; `FAILED` → `FAILED`, or `DEAD` + alert if no attempt remains or `failureClass = RECIPIENT` (**OP-3**).
3. A report never moves a row backwards (e.g. `failed` after `DELIVERED` is logged and ignored). A report for an older attempt's message id finds no row (the column holds the latest id) and is ignored.
4. A failed report is **never re-routed** to another channel (P2-12, AD-38). The retry, if any, is again WhatsApp, through §5.5.

### 5.8 Alpha (Stage A)

- In `APP_STAGE=alpha`, messages go only to allow-listed staff numbers; **`messaging` enforces this** (architecture §14.4, Plan P2-02). Comms does not check the list itself.
- What comms records when messaging refuses a number: **OP-4**.
- The "SIMULATION" banner is on every screen (architecture §14.4), including `/notifications`. WhatsApp templates carry no SIMULATION wording: **OP-5**.
- The Stage A proof "no real message can be sent" is the architecture §14.4 E2E test (P10); comms adds T-NTF-22.

### 5.9 Privacy

- No phone, name, link token or message body in `ntf_notification`, events, logs, metrics or Sentry (schema §8.5, NFR-PRIV-02). Logs carry notification id, template code and status only.
- The rendered WhatsApp message and the recipient URL exist only in memory during step 4–5 of §5.4. The platform redaction list (platform spec §9.1) already covers `*.phone*` and `*.token`; comms never logs the URL.
- Every decryption of a phone is logged with the notification id (architecture §8.13) by the owning module's contract.
- **Messages never contain handover codes** (BR-42, PD-12): params schemas refuse code-like fields and the deep link is never a code (§3.2, §6; T-NTF-06).

---

## 6. Deep-link rule

### 6.1 App paths

- `deep_link_path` holds an **app path** from App Flow §2.4, filled from ids in `params` by the registry's `deepLink` function — exactly the "Opens" column of App Flow §10 (e.g. KYC result → `/kyc/status`; account restricted or suspended → `/account/status`).
- No personal data in the path (architecture §9.1): ids only.
- In-app: tapping an item opens the path; login and gates apply (App Flow §10).
- WhatsApp: the Meta template has a URL button whose base is the app host of that environment; the dynamic suffix is the path without its leading `/`. Staging and production therefore need their own approved templates (or the same name on their own WhatsApp business accounts); each environment's seed sets its `provider_template_id` (see **OP-6**).
- Test T-NTF-07 checks every registry `deepLink` result against the App Flow §2.4 route patterns.

### 6.2 Recipient links (from P6)

- For a `RECIPIENT` row, `deep_link_path = recipient:<deliveryId>` (schema §8.5). The token is **never** stored.
- At send time comms calls `custody.getRecipientLink(deliveryId)` (architecture §9.3 step 2; custody logs the read in `cur_sensitive_access` with `purpose = notification:<id>`) and uses `r/<token>` as the URL-button suffix.
- (v1.2, custody spec §4.5, OP-24) Handler `comms.notify-recipient-link` on `marketplace.booking.confirmed`: reads `custody.byBooking(bookingId)` and, when the booking has a delivery, inserts one `RECIPIENT` row — template `RECIPIENT_LINK` (WhatsApp only; no in-app copy, the recipient has no account), `recipient_key` and `deep_link_path` `recipient:<deliveryId>` — and emits `comms.notification.queued`. At send time the phone comes from `shipments.getRecipientContact(shipmentId, SYSTEM, 'notification:<id>')` (for a parcel sent to oneself, the sender's phone) and the language is English (Hindi copy only from a native speaker).
- (v1.2) Command `CommsRecipientLinks.sendRecipientLink(deliveryId)` (`comms.sendRecipientLink`): the same row under a fresh event id, for the one-off `marketplace.backfill-deliveries` (custody spec §4.7) and, from P9-03, the support "resend link".

---

## 7. Events consumed and emitted

Handler names follow platform spec §5.3: `<module>.<name>`, one handler per event (the kernel refuses a handler name declared twice). Queue = handler name.

### 7.1 Consumed in P2 (P2-09)

Payloads are defined by the access specification (P2-07, P2-08, P2-08a); comms needs only `userId` (and `reason` for restrictions). All rows: recipient = the user; channels per §5.2; category `TRANSACTIONAL`.

| Event (publisher access) | Handler | Template code | Params | Deep link (App Flow §10) | Source |
|---|---|---|---|---|---|
| `access.kyc.verified` | `comms.notify-kyc-verified` | `KYC_VERIFIED` | — | `/kyc/status` | NOTIF-001 "KYC result"; Plan P2 exit |
| `access.kyc.rejected` (**OP-11**) | `comms.notify-kyc-rejected` | `KYC_REJECTED` | — | `/kyc/status` | NOTIF-001 "KYC result" |
| `access.user.restricted` | `comms.notify-user-restricted` | `ACCOUNT_RESTRICTED` | `reason` (`DUES`, `RELIABILITY`, `RISK`, `STAFF`) | `/account/status` | App Flow §10 |
| `access.user.suspended` | `comms.notify-user-suspended` | `ACCOUNT_SUSPENDED` | — | `/account/status` | App Flow §10 |
| `access.kyc.reverify_required` (**OP-12**) | `comms.notify-kyc-reverify` | `KYC_REVERIFY_REQUIRED` | — | `/kyc` | App Flow §2.2 banner |
| `access.user.reinstated` (**OP-12**) | `comms.notify-user-reinstated` | `ACCOUNT_REINSTATED` | — | `/account/status` | — |

### 7.2 Consumed later (for orientation only; each phase's specification decides)

Architecture §7.5 lists comms as subscriber of: `marketplace.match_alert.created` (P4-06), `marketplace.booking.*` (P4, P6, P7), `network.trip.delay_reported` (P3/P6), `money.refund.*`, `money.dues.paid` (P5), `custody.delivery.*` (P6), `marketplace.reliability.threshold_reached` (P4), `money.payout.*`, `trust.dispute.*` (P8). The rows of NOTIF-001 and App Flow §10 are covered there.

### 7.3 Comms' own events and handlers

| Event / handler | Payload | Emitted by | Consumed by |
|---|---|---|---|
| `comms.notification.queued` (**new**) | `{ notificationId: uuid, attempt: int ≥ 1 }` | the notify handlers (§5.1) and `comms.sweep-retry` (§5.5) | `comms.send-whatsapp` (own event, allowed by architecture §6.3) |
| `platform.message.delivery_reported` (platform spec §14.8) | `{ messageId, providerMessageId, subjectType, subjectId, status (DELIVERED, FAILED), failureClass }` | platform `messaging` webhook | `comms.record-delivery-report` (§5.7) |
| `comms.sweep-retry` | — | cron, every minute | §5.5 |

Comms emits no event for other modules.

---

## 8. Endpoints

Defined by architecture §9.5 (`GET /notifications; POST /notifications/read`, actor user, NOTIF-001) and App Flow §2.5 (opening the list calls the read endpoint). **Built in P7-07** (Plan) unless **OP-10** moves them. Both run in the API, actor `@User()` (platform spec §7.4); the account-status guards of the access specification apply as on every user route.

| Method + path | Request | Response 200 | Rate limit | Errors |
|---|---|---|---|---|
| `GET /api/v1/notifications` | Query: `cursor` (opaque, optional), `limit` (1–`NOTIF_PAGE_SIZE_MAX`, default 20) | `{ items: [{ id, templateCode, params, deepLinkPath, createdAt, readAt }], nextCursor, unreadCount }` — the caller's own `IN_APP` rows only, newest first (`created_at DESC, id DESC`); `unreadCount` capped at 99 (**OP-9**) | None at app level (reads: WAF / host, as platform spec §9.4) | `VALIDATION_FAILED` (400), `UNAUTHENTICATED` (401) |
| `POST /api/v1/notifications/read` | Header `Idempotency-Key`; body `{ upToId: uuid }` — marks read every own `IN_APP` row with `read_at IS NULL` and `(created_at, id)` not newer than that row's | `{ unreadCount }` | Generic write bucket `write:USER:<id>` (platform spec §7.5) | `VALIDATION_FAILED` (400), `IDEMPOTENCY_KEY_REQUIRED` (400), `UNAUTHENTICATED` (401), `NOT_FOUND` (404: `upToId` is not the caller's in-app row), `IDEMPOTENCY_KEY_REUSED` (409), `RATE_LIMITED` (429) |

- No new error code.
- Read is idempotent by nature (rows already read stay as they are); the kernel idempotency record still applies (platform spec §4).
- `deepLinkPath` of an in-app row is always an app path (in-app rows are `USER` only, §2.2).
- `params` are returned as stored (no personal data); the web renders the text (**OP-7**).

---

## 9. Contracts comms calls

### 9.1 access (read contracts; specified in the access specification, P2)

| Contract | Returns | Notes |
|---|---|---|
| `access.getNotificationPreferences(userIds[])` | per user `{ status, language, whatsappOptIn, marketingOptIn }` from `idn_user` and `usr_profile` | No decryption; read-only |
| `access.getContactForNotification(userId, notificationId)` | `{ phoneE164, language } \| null` | Named in architecture §8.13. Decrypts and writes `idn_sensitive_access` with `purpose = notification:<id>` in the caller's transaction (schema §5.2a) |

From P6-02 (v1.2): `custody.byBooking(bookingId)`, `custody.get(deliveryId)` (shipment id), `custody.getRecipientLink(deliveryId, purpose)` (architecture §9.3; logged by custody) and `shipments.getRecipientContact(shipmentId, viewer, purpose)` (logged in `shp_sensitive_access`, schema §7.2).

### 9.2 `messaging` (platform; authoritative in platform spec §14)

What comms uses (copied from platform spec §14.2, which wins on any difference):

```ts
messaging.sendTemplate({
  to: phoneE164,                                   // E.164, never stored by messaging
  template: providerTemplateId, language: 'en' | 'hi',
  bodyParams: string[], urlButtonParam?: string,   // deep-link suffix (§6)
  subject: { type: 'ntf_notification', id: notificationId },
}): Promise<
  | { ok: true; messageId: string; providerMessageId: string }
  | { ok: false; messageId: string | null;
      failure: 'SUPPRESSED_ALPHA' | 'CIRCUIT_OPEN' | 'RECIPIENT' | 'PROVIDER' | 'CONFIGURATION' }
>
```

- `BUDGET_EXHAUSTED` applies only to `sendAuthCode`, never to notifications.
- There is no SMS adapter and no fallback (AD-38). An open circuit breaker returns `CIRCUIT_OPEN`; an open messaging incident does not stop notifications. Comms retries per §5.5 and then dead-letters.
- The delivery event of §7.3.

---

## 10. Metrics and alerts

EMF metrics on stdout, namespace `GoParcel` (platform spec §9.3):

| Metric | Dimensions | Use |
|---|---|---|
| `comms.notifications_created` | template code, channel | Volume |
| `comms.whatsapp_attempts` | template code, outcome (`SENT`, or the `MessageFailure` value) | **Notification failure rate** (architecture §14.5, NFR-OBS-01) |
| `comms.notifications_dead` | template code | Dead-letter alert (§5.6) |
| `comms.delivery_reports` | status | Delivery visibility |

Alerts: each `DEAD` row (§5.6); failure rate threshold **OP-14**. Both via Sentry in the interim (TD-21), CDK alarms at P10-00a.

---

## 11. Configuration

| Key | Use | Status |
|---|---|---|
| `CFG-NOTIF-RETRIES` | Retries after the first attempt (§5.5) | In the registry already (`packages/contracts/src/config.ts`, owner `comms`, PROPOSED 3) |

No new config key. Constants of §3.2 live in contracts.

---

## 12. New names (packages/contracts)

| Kind | Names |
|---|---|
| Event | `comms.notification.queued` (**OP-16**) |
| Handlers / queues | `comms.notify-kyc-verified`, `comms.notify-kyc-rejected`, `comms.notify-user-restricted`, `comms.notify-user-suspended`, `comms.notify-kyc-reverify`, `comms.notify-user-reinstated`, `comms.send-whatsapp`, `comms.record-delivery-report`; sweeper `comms.sweep-retry` |
| Value lists | `NOTIFICATION_STATUSES` (`QUEUED`, `SENT`, `DELIVERED`, `FAILED`, `DEAD`), `NOTIFICATION_CHANNELS` (`WHATSAPP`, `EMAIL`, `IN_APP`), `NOTIFICATION_RECIPIENT_TYPES` (`USER`, `RECIPIENT`, `STAFF`), `TEMPLATE_CATEGORIES` (`TRANSACTIONAL`, `MARKETING`) — all from schema §8.5 or USER-002 |
| Template codes | `KYC_VERIFIED`, `KYC_REJECTED`, `ACCOUNT_RESTRICTED`, `ACCOUNT_SUSPENDED`, `KYC_REVERIFY_REQUIRED`, `ACCOUNT_REINSTATED` |
| Error codes | None |
| Needed from other specifications | access: `access.kyc.rejected` (**OP-11**), `getNotificationPreferences`, `getContactForNotification`, payloads of the §7.1 events. Platform §14: `platform.message.delivery_reported`, `messaging.sendTemplate` |

---

## 13. Stubs, fakes and test doubles

| Dependency | In P2 tests and local development |
|---|---|
| Postgres | Testcontainers (platform spec §10) |
| WhatsApp | In-memory `messaging` fake for unit tests (scriptable: accept, fail, permanent fail, timeout, alpha block); the WhatsApp fake of `apps/fake-providers` for integration and E2E (also produces delivery-report webhooks); console adapter locally (decision doc §5); Meta test number with staff phones on staging (Plan §3) |
| access | The real access module in integration tests (built in P2); the KYC stub adapter (P2-07) drives `access.kyc.verified` / `.rejected` in E2E |
| custody, shipments contracts | Not used before P6 |
| Time | `TestClock`; the sweeper is run by calling its `work` directly with advanced time |
| Config | `CFG-NOTIF-RETRIES` set per test through the config test helper |

---

## 14. Requirement-to-test map

"Int" = integration test against Testcontainers Postgres with the worker handlers running. NOTIF-001, NOTIF-002 and USER-002 carry rules rather than Given/When/Then criteria in the PRD; each rule is mapped. The P2-12 notification item is marked.

| Requirement | Test | Type |
|---|---|---|
| NOTIF-001 channels: WhatsApp + on-screen, no SMS (PD-59) | **T-NTF-01** a catalogue event for an opted-in user creates one `IN_APP` row (`DELIVERED`) and one `WHATSAPP` row (`QUEUED` → `SENT`), and calls the messaging fake once; **T-NTF-02** the channel list in contracts and every catalogue entry contain no SMS | Int / Unit |
| NOTIF-001: sent after commit; a failed notification never rolls back the business transaction | **T-NTF-03** access transaction rolled back → no `ntf_notification` row; **T-NTF-04** messaging fake fails every attempt → the KYC record stays `VERIFIED` and the in-app row exists | Int |
| NOTIF-001: approved templates; English and Hindi | **T-NTF-05** send uses the active row's `provider_template_id` in the user's language; inactive rows unused; missing `hi` → `en` + warning; no active row → `FAILED` (`TEMPLATE_UNAVAILABLE`) | Int |
| NOTIF-001, BR-42, PD-12; **HAND-006 AC** "Given any notification about a delivery, then it contains no handover code" | **T-NTF-06** every registry params schema rejects forbidden words; every seeded body has no placeholder outside its params; runs on every template added later | Unit |
| Deep-link rule (App Flow §10; schema §8.5 "never a recipient token") | **T-NTF-07** every registry deep link matches an App Flow §2.4 route pattern or `recipient:<uuid>`; the CHECK rejects a path with a token; **T-NTF-23** P2 templates open `/kyc/status`, `/account/status`, `/kyc` | Unit / Int |
| Template completeness (§3.4) | **T-NTF-08** every registry code has active `WHATSAPP` and `IN_APP` rows in `en` (fails) and `hi` (warning until P10, then fails — Hindi complete before Stage A, Plan §3) | Int |
| NOTIF-002: bounded retries with backoff (`CFG-NOTIF-RETRIES`) | **T-NTF-09** fake fails always: attempts 1…4 at +0, +1, +2, +4 min (TestClock + sweeper), then `DEAD`; **T-NTF-11** one failure then success → `SENT`, `attempts = 2`; **T-NTF-24** `CFG-NOTIF-RETRIES = 0` → `DEAD` after the first failure | Int |
| NOTIF-002: dead letter with an ops alert, critical events included (PD-59) | **T-NTF-10** a `DEAD` row produces one error log and one Sentry event with id, template code, attempts, error class and no phone, name or URL; metric `comms.notifications_dead` emitted | Int |
| NOTIF-002 / NFR-REL-02: all jobs idempotent | **T-NTF-12** the same event delivered twice → one row per (event, template, channel, recipient), one `queued` event; **T-NTF-13** a duplicate `comms.notification.queued` for a `SENT` row, or with a stale `attempt`, makes no provider call | Int |
| **P2-12:** messaging delivery-report webhook → failure recorded, no re-route (NOTIF-002) | **T-NTF-14** `platform.message.delivery_reported` `DELIVERED` → `DELIVERED`; **T-NTF-15** `FAILED` → `FAILED`, next attempt again on WhatsApp only (no other channel, no SMS), `DEAD` after the budget; **T-NTF-16** reports never move a row backwards; a report for an older attempt (different `providerMessageId`) or another `subjectType` is ignored. (The webhook signature and storage are tested in platform §14) | Int |
| USER-002: WhatsApp opt-out → on-screen notifications only | **T-NTF-17** user with `whatsapp_opt_in = false` → `IN_APP` row only, no `WHATSAPP` row, no provider call | Int |
| USER-002: transactional notifications cannot be switched off | **T-NTF-19** opted-out user still gets the in-app row for every P2 template | Int |
| USER-002: marketing off by default | **T-NTF-20** registry has no `MARKETING` template; with a test-only marketing template, a user without `marketing_opt_in` gets no row | Unit |
| USER-002: requested OTP still on WhatsApp after opt-out | Covered by the access specification (P2-03 tests); **T-NTF-18** asserts no OTP purpose passes through comms (the catalogue has no OTP template) | Unit |
| Architecture §8.13: every decryption logged with the notification id; schema §8.5: no phone or body stored | **T-NTF-21** after a send: one `idn_sensitive_access` row per attempt with `purpose = notification:<id>`; `ntf_notification` has no phone or text; captured logs contain no phone | Int |
| Architecture §14.4: alpha messages only to allow-listed numbers | **T-NTF-22** alpha + non-allow-listed user → messaging fake returns `SUPPRESSED_ALPHA`; row recorded per **OP-4**; no alert | Int |
| **Plan P2 exit:** "completes stub KYC, sees the KYC notification" | **T-NTF-25** E2E: stub KYC verified → in-app row exists and the WhatsApp fake receives `KYC_VERIFIED` for the tester; on staging the same with the Meta test number (demo) | E2E |
| NOTIF-001 on-screen notifications (architecture §9.5; built P7-07) | **T-NTF-26** `GET /notifications`: own `IN_APP` rows only, newest first, cursor pages, `unreadCount`; another user's rows invisible; 401 without a token; **T-NTF-27** `POST /notifications/read`: marks up to the given row, replay with the same key returns the same body, different body → 409, foreign `upToId` → 404 | Int (HTTP) |
| NFR-OBS-01 / architecture §14.5: notification failure rate | **T-NTF-28** `comms.whatsapp_attempts` emitted with outcome per attempt | Unit |
| Architecture §11.3: references without FK checked nightly | **T-NTF-29** a row with an unknown `user_id` fails the `comms.ntf-notification-user` orphan check | Int |
| Architecture §7.5: payloads without personal data | `comms.notification.queued` is covered by platform **T-EVT-01** | Unit |
| MATCH-005 ACs (one alert; none above the cap) | Mapped in the marketplace specification (P4-06). Comms' part is generic and covered by T-NTF-01, T-NTF-12 | — |

---

## 15. Open points for approval

"Accept" means the recommendation is applied; items marked **doc change** are then written into the named approved document in the same pull request as the code (architecture §19 steps 3–4).

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | Retries need a timer. The kernel's pg-boss retry cannot keep the attempt count, status and decryption log when a handler throws (the transaction rolls back), and the outbox has no delay. Plan §5 and architecture §7.6 list every job and sweeper; none is for comms | Accept the row-driven retry of §5.5: new sweeper **`comms.sweep-retry`** (every minute) with the partial index `(updated_at) WHERE status IN ('QUEUED','FAILED')`. **Doc change:** one row in architecture §7.6 and Plan §5 (P2) |
| **OP-2** | `ntf_template.version` (template version, schema §8.5) clashes with the std column `version` (row version for conditional updates, schema §1.2) | Accept: rename the template column to **`template_version`**; UNIQUE `(code, channel, language, template_version)`. **Doc change:** schema §8.5 (one column name). The table is not migrated yet |
| **OP-3** | NOTIF-002 dead-letters only "after the last retry". Some WhatsApp failures are permanent (number not on WhatsApp, invalid number, template paused or rejected); retrying them only delays the ops alert | Accept: a `RECIPIENT` failure (platform spec §14.2/§14.3: the provider refused this number, synchronously or on the webhook) goes to `DEAD` at once, with the alert. `CONFIGURATION` (bad token, unapproved template) is retried, because ops can fix it within the retry window, and it alerts on its own (platform spec §14.11). **Doc change:** PRD NOTIF-002 one sentence ("permanent delivery errors are dead-lettered without retries") |
| **OP-4** | In alpha, `messaging` refuses non-allow-listed numbers. No status names this outcome, and it is not a failure | Accept: messaging returns `SUPPRESSED_ALPHA` (platform spec §14.5); comms sets the row to `DEAD` **without** an ops alert and logs reason `SUPPRESSED_ALPHA`; the in-app row is unaffected. No doc change |
| **OP-5** | Architecture §14.4 requires a SIMULATION banner on screens; nothing says whether WhatsApp messages in alpha carry it | Accept: **no SIMULATION wording** in WhatsApp templates (only allow-listed staff receive them; templates stay identical across stages, so the pilot needs no second approval). No doc change |
| **OP-6** | Architecture §8.13 says the Meta template names are "in config"; the schema stores them in `ntf_template.provider_template_id`. The URL-button base differs per environment | Accept: the **seeded `ntf_template` table** is the only place for Meta template names; each environment's seed sets its own names. **Doc change:** architecture §8.13 wording ("in `ntf_template`, seeded") |
| **OP-7** | Who renders the in-app text? The web must use `next-intl` for every string (Plan §2.3); the schema says `params` "renders in-app text" | Accept: the API returns `templateCode` + `params`; the **web renders** through the key `notifications.<templateCode>` (copy file DD-6), like error codes. `IN_APP` rows in `ntf_template` keep the reference text and the `active` switch. No doc change |
| **OP-8** | The status list has no in-app-specific value | Accept: an `IN_APP` row is inserted as **`DELIVERED`** with `sent_at = created_at`; read state is `read_at`. No doc change |
| **OP-9** | The header bell (App Flow §2.1) has no unread badge and no count endpoint exists | Accept: `GET /notifications` returns **`unreadCount`** (capped at 99); the bell shows it from a `limit=1` call. No new path. **Doc change:** App Flow §2.1 (badge on the bell) |
| **OP-10** | The in-app endpoints are planned for P7-07, but P2 already writes in-app rows; the P2 exit says the tester "sees the KYC notification" | Accept: keep the endpoints and the screen in P7 as planned; in P2 the tester sees the **WhatsApp** message on the allow-listed phone and T-NTF-25 checks the in-app row. No doc change. (Alternative: move both endpoints to P2-09, about half a day) |
| **OP-11** | NOTIF-001 "KYC result" includes a rejection, but the event catalogue has only `access.kyc.verified` / `.reverify_required` | Accept: access emits **`access.kyc.rejected`** `{ userId, kycRecordId, outcomeReason, retriesLeft }` on `REJECTED` (P2-07; access spec §13); comms uses `userId` only. **Doc change:** architecture §7.5 catalogue row; new name in contracts |
| **OP-12** | `access.kyc.reverify_required` and `access.user.reinstated` reach comms (architecture §7.5) but neither NOTIF-001 nor App Flow §10 lists a notification for them | Accept: notify both (`KYC_REVERIFY_REQUIRED` → `/kyc`; `ACCOUNT_REINSTATED` → `/account/status`); a user blocked by re-verification otherwise learns it only from the banner. **Doc change:** PRD NOTIF-001 table and App Flow §10 (two rows) |
| **OP-13** | No document says how ops sees or handles dead-lettered notifications in the pilot (the console has no such screen, architecture §13.4) | Accept: Sentry alert per `DEAD` row (grouped by template); a read-only SQL view of `DEAD` rows for the senior admin, like the pilot audit viewer (architecture §13.4); **no re-queue command** in the MVP — ops uses the business command (e.g. resend recipient link) or contacts the user. No doc change |
| **OP-14** | NFR-OBS-01 requires an alert on the notification failure rate; architecture §14.5 lists the metric but not the alert or a threshold | Accept: alert when **more than 20 % of at least 20 WhatsApp attempts in 15 minutes fail** [PROPOSED], as a constant until real data. **Doc change:** architecture §14.5 alert list (one item) |
| **OP-15** | Schema §10 purges `ntf_notification` after 12 months, but schema §12 grants `DELETE` only on five kernel tables | Accept: `DELETE` on `ntf_notification` for `worker_rw` only, used by comms `purgeExpired` called from `backoffice.retention` (P9). **Doc change:** schema §12 one sentence; platform spec §2.2 grant table and T-DB-03 |
| **OP-16** | New event name `comms.notification.queued` (own event, internal to comms) | Accept. **Doc change:** architecture §7.5 catalogue row (publisher and subscriber comms) |

---

## 16. Implementation notes (P2-09, v1.1)

Details decided while building P2-09. None changes a rule above; each fills a gap the text left open.

| # | Where | Note |
|---|---|---|
| IN-1 | §5.4 steps 5, 7 | The kernel `messaging` refuses to run inside any transaction (platform spec §14.2). `comms.send-whatsapp` keeps the handler transaction of §5.4 (row lock, attempt count, decryption log) and calls `messaging.sendTemplate` through the kernel's `db.detached` (platform spec v1.8 §3.1): messaging writes its dispatch row in its own short transactions while the handler transaction waits. The send queue runs one job at a time per worker (the kernel works each queue's batch in order), inside the "at most 2" of §5.4 |
| IN-2 | §5.4 step 6 | A failed attempt clears `provider_message_id` (the latest attempt has no message id); a `FAILED` set by a delivery report keeps it, so a late `DELIVERED` still finds the row (§4) |
| IN-3 | §5.5 | If `CFG-NOTIF-RETRIES` was lowered after a failure, the sweeper sets a `FAILED` row whose attempts already reach `1 + CFG-NOTIF-RETRIES` to `DEAD` with the alert (error class `RETRIES_EXHAUSTED`) instead of queueing it |
| IN-4 | §2.2 | The deep-link CHECK also refuses `/r/…` (the recipient page carries a token); a plain index on `created_at` serves `purgeExpired` |
| IN-5 | §3.3, §3.4, OP-6 | P2 seed (migration `20261212130100_seed_ntf_templates_p2`): English `WHATSAPP` and `IN_APP` rows, `template_version = 1`, `active = true`, Meta names `goparcel_kyc_verified_v1`, `goparcel_kyc_rejected_v1`, `goparcel_account_restricted_v1`, `goparcel_account_suspended_v1`, `goparcel_kyc_reverify_v1`, `goparcel_account_reinstated_v1`. The same names are created on each environment's WhatsApp Business Account (category UTILITY, one URL button: base = the environment's app host, dynamic suffix = the deep link without its leading `/`). Until Meta approves them a send fails `CONFIGURATION` and is retried, then dead-lettered. The English bodies are drafts for product-owner review before submission. Hindi rows come from the DD-6 copy file (never machine-translated); until then sends use English with a warning and T-NTF-08 warns |
| IN-6 | §7.1 | `ACCOUNT_RESTRICTED` sends no WhatsApp body parameter: `reason` is in `params` for the in-app text only |
| IN-7 | §10 | `comms.whatsapp_attempts` outcomes are `NOTIFICATION_ATTEMPT_OUTCOMES`: `SENT`, a `MessageFailure`, `TEMPLATE_UNAVAILABLE` or `NO_CONTACT`. `comms.notifications_dead` counts only the dead rows that alert (not `NO_CONTACT` or the alpha block). Dimension names: `templateCode`, `channel`, `outcome`, `status` |
| IN-8 | OP-14 | In the interim the failure-rate alert (constant `NOTIF_FAILURE_RATE_ALERT`) is computed per worker process over its own attempts, at most once per 15 minutes per process; `SUPPRESSED_ALPHA` and `NO_CONTACT` do not count. The CDK alarm on the metric (P10-00a) replaces it |
| IN-9 | OP-15 | The contract is `CommsRetention.purgeExpired(now, batch = 5000)` (`modules/comms/contracts`), cutoff `NOTIF_RETENTION_MONTHS` = 12. Not scheduled until `backoffice.retention` (P9) |
| IN-10 | §12 | Further contracts names: `NOTIFICATION_ATTEMPT_OUTCOMES`, `NOTIF_FAILURE_RATE_ALERT`, `NOTIF_RETENTION_MONTHS`, `RECIPIENT_LINK`, `DEEP_LINK_PATH` (constants and value lists; no new event, error or config key) |
| IN-11 | §14 | T-NTF-25 runs in the API test suite (stub KYC over HTTP, the real worker with relay and pg-boss, the whatsapp-cloud adapter against the WhatsApp fake); the browser run belongs to the P2 web E2E. T-NTF-26 and T-NTF-27 come with the endpoints in P7-07 (OP-10). The web strings `notifications.<templateCode>` (OP-7) come with the list screen in P7-08 |

## 17. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 11 Dec 2026 | First draft for product-owner review (P2-09 notification core; follows PD-59 / AD-38 WhatsApp-only messaging) |
| 0.2 | 11 Dec 2026 | Aligned with platform specification v1.5 §14 before approval: messaging port and `SendResult`, `platform.message.delivery_reported`, webhook path, OTP budgets owned by platform, notification contracts with access |
| **1.0** | 11 Dec 2026 | **Approved by the product owner**; every open point accepted as recommended |
| **1.1** | 12 Dec 2026 | **Approved with the P2-09 pull request**: implementation notes IN-1 … IN-11 (§16) |
| **1.2** | 1 Jan 2027 | **APPROVED by the product owner with the P6-02 pull request** (custody spec §4.5, §4.7, OP-24): §6.2 — recipient-link handler `comms.notify-recipient-link`, WhatsApp-only template `RECIPIENT_LINK`, command `comms.sendRecipientLink(deliveryId)`; §9 — the custody and shipments reads comms now calls |

# GoParcel — Decision: WhatsApp-only OTP and notifications

| | |
|---|---|
| Version | **1.0 — APPROVED** by the product owner on 11 December 2026 (from draft v0.2; v0.1 → v0.2 decided Q1: WhatsApp for all messages) |
| Date | 11 December 2026 |
| Product owner | Shubham |
| Decided by | Product owner, 11 Dec 2026. Recorded as **PRD PD-59** and **architecture AD-38** |
| Changes | PRD v2.4 → v2.5, Architecture v1.5 → v1.6, Schema v1.2 → v1.3, App Flow v1.1 → v1.2, Implementation Plan v1.3 → v1.4, `modules/platform.md` v1.3 → v1.4 (all approved and published on 11 Dec 2026) |

## 1. Decision

Every one-time code in GoParcel is sent by **WhatsApp authentication template through Meta's WhatsApp Cloud API directly** (no reseller/BSP). There is **no SMS provider** and no DLT registration for OTP.

This covers every OTP purpose: `LOGIN` (incl. sign-up), `STAFF_LOGIN`, `RECOVERY`, `PHONE_CHANGE`, `BENEFICIARY_CHANGE`, `DELETION`, handover-code regeneration, and the recipient OTP (`cur_recipient_otp`).

**All other messages too (Q1, decided 11 Dec 2026):** recipient link, booking and delivery updates, match alerts and critical events go by WhatsApp plus on-screen notifications only, with no SMS fallback. A critical message that cannot be delivered by WhatsApp after `CFG-NOTIF-RETRIES` goes to the dead letter with an ops alert. This holds **for now** (pilot); SMS can be added back later through the `messaging` port (Q2).

Unchanged: own OTP and session implementation (AD-06), `code_hmac` storage, attempt limits, one open challenge per `(phone_hmac, purpose)`, OTP budgets and circuit breaker (arch §8.1, §10.4), selfie re-match on recovery, phone change and payout-account change, the payout hold and name match.

## 2. Why

- **Cost.** Meta Cloud API is pay-as-you-go with no monthly fee: roughly ₹0.11–0.15 per delivered authentication message in India (verify on Meta's pricing page before launch). No BSP subscription, no DLT one-time fee, no second vendor.
- **Fewer vendors and long-lead registrations** for a 1–2 engineer team: Meta business verification only, instead of Meta + DLT.

## 3. What we accept (risks)

| # | Risk | Mitigation / acceptance |
|---|---|---|
| R1 | Users **without WhatsApp** cannot sign up or log in | Accepted. Login screen states that WhatsApp is required |
| R2 | **Recipients without WhatsApp** cannot open the delivery page (recipient OTP) | Accepted for pilot; the sender is told at booking that the recipient needs WhatsApp on that number. Revisit if support cases show a problem |
| R3 | No fallback channel when WhatsApp/Meta is down: OTP stops for everyone | Messaging incident (PD-29) opens when the WhatsApp channel fails; status message on login; ops alert. `SWITCH-OTP-FORCE-SMS` is removed (nothing to switch to) |
| R4 | **Security of recovery, phone change and payout change.** The PRD required SMS here so a hijacked or re-linked WhatsApp account could not redirect payouts | Selfie re-match against the KYC face reference stays mandatory and is the main control; payout-account change keeps the cooling hold `CFG-PAYOUT-HOLD` and the name match; all sessions revoked on phone change. Residual risk accepted by the product owner |
| R5 | Meta pricing or policy changes | Messaging stays behind the `messaging` port; an SMS adapter can be added later without changing the `access` module |
| R6 | Unverified Meta business can message only ~250 unique users / 24 h | Meta business verification is a pilot gate (replaces DLT in Plan §2) |

## 4. Required changes to approved documents

Line numbers are as of 11 Dec 2026 in `docs/approved/` (before the changes). Applied in the drafts listed in the header, which also cover: PRD USER-002 WhatsApp opt-out → on-screen notifications only (requested codes still on WhatsApp); PD-29 outage path now triggers on a WhatsApp outage alone; App Flow `/settings/notifications`; removal of `SWITCH-OTP-FORCE-SMS` from code already seeded in P1 (Plan P2-02).

| Document | Where | Change |
|---|---|---|
| PRD v2.4 | D-03 (l. 2220) | "WhatsApp OTP for all purposes; no SMS" |
| | AUTH-001 (l. 413–442) | Remove channel preference, "Send by SMS instead", SMS fallback on delivery failure, the FORCE-SMS sentence; dependency INT-02 removed |
| | AUTH-004 recovery / phone change (l. 488) | "WhatsApp OTP to the new number" (was "SMS, WhatsApp not accepted") |
| | Payout-account change (l. 497, l. 619), PD-45 (l. 2361) | SMS OTP → WhatsApp OTP |
| | Recipient link (l. 1266), notifications (l. 1376) | "WhatsApp (SMS fallback)" → "WhatsApp; on-screen notifications"; undeliverable critical messages dead-letter to ops |
| | INT-02 (l. 1800), launch checklist (l. 2027), vendors (l. 2074), switch list (l. 1508, 2356), glossary DLT (l. 2206) | Remove or mark "not used for OTP" |
| Architecture v1.5 | §3 diagram (l. 220), §4 AD-06 rationale (l. 271) | Drop SMS from OTP; reword rationale |
| | §7.7 switches (l. 733–734) | Remove `SWITCH-OTP-FORCE-SMS` |
| | §8.1 (l. 749, 760–761), §9 API table (l. 1248), §12 threat table (l. 1346) | SMS OTP → WhatsApp OTP; add R4 residual risk to the threat table |
| | §13 notifications (l. 1164), §15 cost (l. 1628), X-2 (l. 1742) | Channels: WhatsApp → on-screen, no SMS; retries then dead letter + ops alert; no DLT IDs; cost = WhatsApp only; vendor = Meta Cloud API direct |
| Schema v1.1 | §3 auth table (l. 144, 232, 233) | Remove "SMS fallback" / "SMS OTP" wording. `channel` enum on templates (l. 625) can stay |
| App Flow v1.1 | `/login` (l. 224, 227), `/recover` (l. 237), `/settings/phone` (l. 238), `/money/payout-account` (l. 526) | Remove "Send by SMS instead"; WhatsApp OTP everywhere; add "WhatsApp required" copy |
| Implementation Plan v1.3 | l. 111, 120, 181, 192, 253, 387, 409, 426, 453 | Drop DLT and FORCE-SMS tasks and tests; P2 messaging = WhatsApp adapter + console adapter for local/dev; Meta verification is the long-lead item |
| `modules/platform.md` | l. 294 | Remove `SWITCH-OTP-FORCE-SMS` |

## 5. Implementation notes (after approval)

- **Adapters:** `ConsoleOtpAdapter` (local/test, logs the code) and `WhatsAppCloudOtpAdapter` (Graph API `POST /{phone-number-id}/messages`, template category AUTHENTICATION, copy-code button, `en` + `hi`).
- **Delivery webhook** `/webhooks/whatsapp`: verify the `X-Hub-Signature-256` signature; on `failed` mark the challenge undelivered and show "couldn't deliver — check WhatsApp on this number" (no SMS retry).
- **Env:** `WHATSAPP_API_KEY` (System User permanent token), add `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WABA_ID`, `WHATSAPP_APP_SECRET` (webhook signature), `WHATSAPP_WEBHOOK_VERIFY_TOKEN`. Remove `SMS_API_KEY`, `SMS_DLT_ENTITY_ID`.
- **Dev/staging cost:** ₹0 — console adapter locally; Meta test number with up to 5 verified recipient phones in staging.

## 6. Open questions

| # | Question | Proposed answer |
|---|---|---|
| Q1 | Non-OTP notifications (recipient link, booking updates, critical events) also fall back to SMS today. Drop SMS there too? | **Decided 11 Dec 2026:** yes, for now — WhatsApp + on-screen only; critical failures dead-letter to ops (see §1) |
| Q2 | Keep a dormant SMS adapter slot in the `messaging` port? | Yes — port only, no vendor, so SMS can return without touching `access` |

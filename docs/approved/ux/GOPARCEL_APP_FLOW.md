# GoParcel — App Flow

| Item | Value |
|---|---|
| Document | GoParcel App Flow (navigation, screens, button destinations, journeys, phase mapping) |
| Version | **1.16 — APPROVED** by the product owner with the P6-06 pull request (custody specification OP-13): §11.2 Deliveries rows "View evidence" (S, O, SA) and "Export evidence (signed)" (O, SA), both with a reason. v1.15 archived unchanged at `docs/archive/ux/GOPARCEL_APP_FLOW_v1.15.md`; v1.15 was approved with the P6-03 pull request |
| Date | 1 January 2027 |
| Product owner | Shubham |
| Builds on | `GOPARCEL_MASTER_PRD.md` v2.4 · `GOPARCEL_ARCHITECTURE.md` v1.2 · `GOPARCEL_TECHNICAL_REQUIREMENTS.md` v1.1 (approved together with this one, in `docs/approved/`) |
| Companion | `GOPARCEL_DESIGN_BRIEF.md` v1.1 (look and feel) |
| Status | Approved. In force from `docs/approved/ux/` (see `docs/README.md`). |

## 0. Scope and precedence

This document says **which screen exists, what it shows, what every button does and where it leads**. Visual design is a separate pass (PRD §5.8).

- It adds detail only. Business rules come from the PRD, routes and APIs from the architecture, technology from the TRD. If anything here disagrees with them, they win and this document is fixed.
- Feature IDs (SHIP-001, HAND-004 …) point to the PRD. `CFG-*` values are configuration (PRD Appendix A); numbers in brackets are the current proposed values.
- The traveler role is labelled **"Travel Partner"** on every screen (PD-41).

### 0.1 Conventions

| Notation | Meaning |
|---|---|
| `→ /path` | Navigates to that route |
| `⟳` | Stays on the same screen and refreshes it |
| `▣` | Confirmation dialog first (PRD §5.7) |
| `⇢ METHOD /path` | Calls that endpoint in architecture §9.5 |
| `⇢* METHOD /path` | Endpoint added to architecture §9.5 in **v1.1** or later (v1.2 adds `DELETE /me/deletion`) |
| **MVP** | Built for Stage A (all MVP features run there in simulation, PRD §12.1) and live in the pilot. Stage A differences are in §12. |
| **[2]**, **[3]** | Phase 2, Phase 3 (not built now) |
| `returnTo` | Brings the user back to where they were after login, KYC or another gate |

---

## 1. Surfaces and hosts

| Surface | Host | Who | Notes |
|---|---|---|---|
| User app | `app.<domain>` | Senders and Travel Partners (one account, D-01) | Mobile-first PWA |
| Recipient page | `app.<domain>/r/{token}` | Recipient (no account) | Single page, OTP-gated, no third-party scripts |
| Staff console | `admin.<domain>` | Support, ops, finance, senior admin | Separate host, OTP + TOTP |
| Public pages | `app.<domain>` | Anyone | Landing, legal, help articles |

---

## 2. Global navigation

### 2.1 User app layout

```
┌──────────────────────────────────────────┐
│ GoParcel        [🔔 Notifications] [👤]   │  bell → /notifications · avatar → /more
├──────────────────────────────────────────┤
│ (banners: SIMULATION · offline ·          │
│  suspended/restricted · dues · paused)   │
│                 page content             │
├──────────────────────────────────────────┤
│ Home │ Parcels │ Trips │ Bookings │ More  │  bottom navigation (mobile)
└──────────────────────────────────────────┘
```

| Bottom tab | Route | PRD §5.6 item |
|---|---|---|
| Home | `/home` (Send / Travel tabs) | Home |
| Parcels | `/parcels` | My parcels |
| Trips | `/trips` | My trips |
| Bookings | `/bookings` | Bookings |
| More | `/more` → Money (earnings, refunds, payouts, dues), Claims (`/disputes`), Help, Profile & settings, Language, Log out | Earnings & dues · Help · Profile & settings |
| Header bell | `/notifications` | Notifications |

The header bell shows an **unread badge** (the count, "99+" above 99) from `GET /notifications` `unreadCount`, read with `limit=1` (comms specification §8, OP-9; built with the list in P7).

Desktop shows the same items in a left sidebar.

### 2.2 Banners (top of every user screen, highest priority first)

| Banner | When | Button → |
|---|---|---|
| **SIMULATION — no real parcels or money** | Stage A (`APP_STAGE=alpha`) | — |
| **You're offline** | No network | — (handover entries stay saved, PD-27) |
| **Account suspended** | SUSPENDED | "View status" → `/account/status` |
| **Clear your dues of ₹X to continue** | RESTRICTED, reason `DUES` (PD-58: total dues across both roles ≥ `CFG-DUES-BLOCK`, or any unpaid item older than `CFG-DUES-MAX-AGE-DAYS`). Lifts by itself once paid, netted or reversed; staff cannot lift it | "Pay dues" → `/money/dues` |
| **Your Travel Partner account is under review** | RESTRICTED, reason `RELIABILITY` (reliability marks reached the threshold; ops review, PRD §4.15) | "See why" → `/account/status` |
| **Your account is restricted — contact support** | RESTRICTED, any other reason (`RISK`, `STAFF`) | "See why" → `/account/status` |
| **Dues ₹X — cash bookings paused** | Travel Partner dues ≥ `CFG-DUES-THROTTLE` (₹500) | "Pay dues" → `/money/dues` |
| **Dues ₹X — pay to publish or book** | Any unpaid sender dues, account not restricted (PAY-010, PD-58) | "Pay dues" → `/money/dues` |
| **Verify your identity again** | KYC REVERIFY_REQUIRED | "Verify" → `/kyc?returnTo=…` |
| **Add a UPI or bank account to receive ₹X** | A refund or compensation is waiting for the sender's account (PD-07) | "Add account" → `/money/payout-account?returnTo=…` |
| **Service paused** | A PD-40 switch affects this screen | — (explains what still works) |
| **Scheduled for deletion on {date}** | PENDING_DELETION (only `/settings/privacy` and log-out are open, §3.3) | "Cancel deletion" → `/settings/privacy` |

When the account is RESTRICTED for more than one reason, one banner shows, chosen from `GET /me` `restrictionReasons[]` in this order: `DUES` first (it has a self-service action, "Pay dues"), then `RELIABILITY`, then the others. `/account/status` lists the open reasons in the same order (§8).

### 2.3 Route map

```mermaid
flowchart TD
  L[/ landing/] --> LG[/login/]
  LG --> V[/login/verify/]
  V -->|new user| OB[/onboarding/profile/]
  V -->|existing| H[/home/]
  OB --> H
  H -->|Send tab| PN[/parcels/new/]
  H -->|Travel tab| TO[/travel/onboarding/]
  PN --> DC[/parcels/:id/declaration/]
  DC -->|KYC missing| K[/kyc/] --> DC
  DC --> M[/parcels/:id/matches/]
  M --> MR[/parcels/:id/matches/:resultKey/]
  MR -->|Request| B[/bookings/:id/]
  M --> OF[/parcels/:id/offers/] --> B
  TO --> TN[/trips/new/] --> TD1[/trips/:id/]
  TD1 --> OP[/trips/:id/open-parcels/]
  OP --> OPD[/trips/:id/open-parcels/:resultKey/]
  OPD -->|Send offer| B
  B -->|Pay| PAY[/bookings/:id/pay/]
  B -->|Pack| PK[/deliveries/:id/pack/]
  B -->|Track| DL[/deliveries/:id/]
  DL --> PU[/deliveries/:id/pickup/]
  DL --> DV[/deliveries/:id/deliver/]
  DL --> RT[/deliveries/:id/return/]
  TD1 --> HL[/trips/:id/handovers/]
  HL --> PU & DV & RT
```

### 2.4 Full route list (user app)

All routes below are **MVP** unless marked.

| Route | Screen | Who | Feature |
|---|---|---|---|
| `/` | Landing (logged out) / redirect to `/home` | — | — |
| `/login` | Phone entry | — | AUTH-001 |
| `/login/verify` | OTP entry | — | AUTH-002 |
| `/login/recycled` | Inactive-number check (selfie) and its result | partial | AUTH-004, PD-13, PD-42 |
| `/recover` | Logged-out recovery: "I changed my number" | — | AUTH-004 |
| `/onboarding/profile` | First-time profile | user | USER-001 |
| `/home` | Home with **Send** / **Travel** tabs | user | USER-003 |
| `/account/status` | Restricted / suspended status, appeal, dues | user | AUTH-005, DISP-004 |
| `/kyc`, `/kyc/verify`, `/kyc/selfie`, `/kyc/status` | KYC intro, provider flow, selfie, status | user | KYC-001/002 (stub in Stage A) |
| `/parcels` | My parcels | user | SHIP-* |
| `/parcels/new` | Create parcel (draft) | user | SHIP-001 |
| `/parcels/:id` | Parcel detail | owner | SHIP-003..006 |
| `/parcels/:id/edit` | Edit draft | owner | SHIP-001/004 |
| `/parcels/:id/declaration` | Declaration + sign + publish | owner | SHIP-002/003 |
| `/parcels/:id/matches` | Matching trips | owner | MATCH-001..003 |
| `/parcels/:id/matches/:resultKey` | Match detail + Request (key = trip + pickup stop + delivery stop) | owner | MATCH-001, BOOK-001 |
| `/parcels/:id/offers` | Offers from Travel Partners | owner | BOOK-008 |
| `/travel/onboarding` | Travel Partner checklist | user | KYC-001/004/005, USER-003, PD-19 |
| `/travel/vehicles`, `/travel/vehicles/new` | My vehicles, add vehicle + documents | user | KYC-005 |
| `/trips` | My trips | user | TRIP-* |
| `/trips/new` | Create trip | user | TRIP-001 |
| `/trips/:id`, `/trips/:id/edit`, `/trips/:id/ticket`, `/trips/:id/delay` | Trip detail, edit, ticket, delay | owner | TRIP-001..006 |
| `/trips/:id/open-parcels` | Matching open parcels | owner | MATCH-006 |
| `/trips/:id/open-parcels/:resultKey` | Parcel detail + Send offer (key = shipment + pickup stop + delivery stop) | owner | BOOK-008 |
| `/trips/:id/handovers` | Day-of-travel handover list | owner | HAND-001/002 |
| `/bookings` | All bookings (As sender / As Travel Partner / status) | user | BOOK-* |
| `/bookings/:id` | Booking detail (state-driven actions, §4) | party | BOOK-001..008 |
| `/bookings/:id/pay`, `/bookings/:id/pay/status` | Online payment, confirmation wait | sender | PAY-001/002 (sandbox in Stage A) |
| `/bookings/:id/rate` | Rate the other party | party | RATE-001 |
| `/bookings/:id/receipt` | Printable receipt (price, payment, commission shown to the Travel Partner; tax-invoice format per CA, PAY-007) | party | PAY-007 |
| `/deliveries/:id` | Tracking timeline | party | TRACK-001, HAND-005 |
| `/deliveries/:id/pack` | Packing camera sequence | sender | HAND-003 |
| `/deliveries/:id/pickup` | Pickup handover (sender or Travel Partner view) | party | HAND-004 |
| `/deliveries/:id/deliver` | Delivery handover (Travel Partner) | traveler | HAND-006 |
| `/deliveries/:id/missed` | Missed-delivery choice (sender view) | sender | HAND-008 |
| `/deliveries/:id/return` | Return handover (sender or Travel Partner view) | party | HAND-010 |
| `/deliveries/:id/report` | Travel Partner loss or damage report (exception) | traveler | HAND-012 |
| `/deliveries/:id/evidence` | Photos of this delivery | party | HAND-007 |
| `/disputes`, `/disputes/new`, `/disputes/:id`, `/disputes/:id/appeal` | Claims list, new claim, status, appeal | party | DISP-001/002/004 |
| `/money` | Money: earnings, refunds and compensation, dues | user | PAY-005/006/009/010 |
| `/money/payouts/:id` | Payout statement | user | PAY-006 |
| `/money/dues` | Dues breakdown + pay | user | PAY-009/010 |
| `/money/payout-account` | Add / change UPI or bank (senders and Travel Partners) | user | KYC-004, PD-07 |
| `/notifications` | Notification list | user | NOTIF-001 |
| `/help`, `/help/cases/new`, `/help/cases/:id` | Help centre, new case, case thread | user | SUP-001 |
| `/more` | Menu | user | — |
| `/settings` | Profile | user | USER-001 |
| `/settings/notifications` | WhatsApp opt-in, marketing | user | USER-002 |
| `/settings/travel` | Accept cash bookings (opt-in) | user | PD-19 |
| `/settings/phone` | Logged-in phone change | user | AUTH-004 |
| `/settings/sessions` | Log out / log out of all devices | user | AUTH-003 |
| `/settings/privacy` | Download data, request correction, delete account | user | PRIV-002, AUTH-006 |
| `/legal/terms`, `/legal/privacy`, `/legal/refunds`, `/legal/recipient-privacy` | Legal pages | — | PRIV-001 |
| `/r/:token` | Recipient delivery page (§7) | recipient | HAND-006, PD-12 |

### 2.5 Read endpoints behind each list screen

| Screen | Endpoint |
|---|---|
| `/parcels` · `/parcels/:id` | ⇢* `GET /shipments` · ⇢* `GET /shipments/:id` |
| `/parcels/new` · `/parcels/:id/edit` · `/parcels/:id/declaration` | ⇢ `GET /shipment-categories` (selectable categories, the prohibited names for the declaration, the size classes) |
| `/trips` · `/trips/:id` | ⇢* `GET /trips` · ⇢* `GET /trips/:id`; edit ⇢ `PATCH /trips/:id` |
| `/trips/new` · `/trips/:id/edit` · `/parcels*` · `/trips` · `/trips/:id` | ⇢ `GET /cities?pilotOnly=true` · ⇢ `GET /places` (city and place names, the stop pickers); train trips ⇢ `GET /trains/{number}/schedule?date=` (stops prefilled) |
| `/bookings` | ⇢ `GET /bookings?role=` |
| `/travel/vehicles` | ⇢* `GET /vehicles`; add ⇢ `POST /vehicles`, `POST /vehicles/:id/documents`, `POST /vehicles/:id/documents/:docId/complete` |
| `/travel/onboarding` · `/settings/travel` | ⇢* `GET /me/travel-settings` |
| `/kyc*` | ⇢ `POST /kyc/sessions` · ⇢ `GET /kyc/status` |
| `/notifications` | ⇢* `GET /notifications`; opening the list ⇢* `POST /notifications/read` |
| `/money` | ⇢ `GET /me/earnings` · ⇢ `GET /me/payouts` · ⇢ `GET /me/dues` |
| `/disputes` | ⇢* `GET /disputes` · ⇢* `GET /disputes/:id` |
| `/help` | ⇢* `GET /support/cases` · ⇢* `GET /support/cases/:id` |
| `/deliveries/:id/evidence` | ⇢* `GET /deliveries/:id/evidence` |

---

## 3. Entry, login and gates

### 3.1 Login (AUTH-001/002, PD-13, PD-42)

```mermaid
flowchart LR
  A[/login/] -->|Send code| B[/login/verify/]
  B -->|new number| C[/onboarding/profile/]
  B -->|existing, active| D[returnTo or /home]
  B -->|inactive > 90 days| E[/login/recycled/]
  B -->|suspended| F[/account/status/]
  B -->|pending deletion| G[/settings/privacy/ · limited session: Cancel deletion or Log out]
  B -->|terms changed| T[Re-consent screen] --> D
  E -->|KYC on file, selfie matches| D
  E -->|KYC on file, no match| X[No access · stays logged out]
  E -->|no KYC| I[personal data cleared → /onboarding/profile/]
```

| Screen | Element | Action / destination |
|---|---|---|
| `/login` | Phone field (+91) | Inline check: 10 digits starting 6–9 |
| | Notice shown to **everyone**: "By continuing you agree to the Terms and Privacy Notice" (links) | Same for registered and unregistered numbers (AUTH-001); consent version recorded when the account is created (AUTH-002, PRIV-001) |
| | **Send code** | ⇢ `POST /auth/otp` → `/login/verify` (code sent on WhatsApp; no SMS, PD-59) |
| | "I changed my number" | → `/recover` |
| `/login/verify` | 6-digit code (`one-time-code` autofill) | Auto-submits ⇢ `POST /auth/otp/verify` |
| | **Resend** (after 30 s) · hint "Codes come on WhatsApp" with a support link | ⟳ |
| | Wrong code | ⟳ "N attempts left"; at the limit "Request a new code" |
| `/login/recycled` | Selfie liveness | ⇢ `POST /auth/recovery/selfie`. Match → `returnTo` or `/home`. No match → result page "We couldn't confirm it's you. We've opened a case and support will contact you on this number." No access, stays logged out. |
| Re-consent screen | New terms summary (each text in `GET /me` `reconsent[]`) | **Agree** ⇢ `PATCH /me { consents: [{ kind, version }] }` → continue; **Log out** → `/` |
| `/onboarding/profile` | First name*, language*, WhatsApp opt-in*, email, emergency contact | **Continue** ⇢ `PATCH /me` + `PATCH /me/preferences` → `returnTo` or `/home` |

### 3.2 Recovery and phone change (AUTH-004)

| Flow | Steps | Endpoint |
|---|---|---|
| `/recover` (logged out, lost number) | **Old number and new number** (the old number finds the account, access specification OP-10) → WhatsApp OTP to the new number → selfie re-match → success: number changed, all sessions ended, payout hold 72 h → `/login`. **No KYC on file:** "We'll help you through support" → support case created, result page. **Old number has no account:** the same "We'll help you through support" page, no case (there is no account). No match → no change, case created. **New number already has an account** (`PHONE_IN_USE`, after the code): "This number already has a GoParcel account. Sign in with it, or contact support." | ⇢ `POST /auth/phone-change` + ⇢ `POST /auth/recovery/selfie` |
| `/settings/phone` (logged in) | New number → WhatsApp OTP → selfie re-match → success: all sessions ended → `/login`. No KYC on file, no match and new number in use as for `/recover` | ⇢ `POST /auth/phone-change` + ⇢ `POST /auth/recovery/selfie` |

### 3.3 Gates (checked before any page or action)

| Gate | Trigger | Where the user goes | After passing |
|---|---|---|---|
| Not logged in | Any user route | `/login?returnTo=<route>` | `returnTo` |
| Profile incomplete | First login | `/onboarding/profile` | `returnTo` or `/home` |
| KYC needed (D-02) | **Publish** (parcel or trip), **Request**, **Send offer**, **Accept**, **Accept offer** with KYC ≠ VERIFIED | `/kyc?returnTo=<page>&resume=<action>`; draft kept | Back; the action resumes on VERIFIED |
| KYC in review | Same | `/kyc/status` "We'll notify you" | Notification deep-links back |
| Travel Partner checklist | **Travel** tab or **Create trip** before the checklist is done | `/travel/onboarding` | `/trips/new` |
| Car documents | Mode **Car** without a verified vehicle | `/travel/vehicles/new?returnTo=/trips/new` | Trip form |
| Account RESTRICTED | Publish, request, offer, accept | Disabled with the reason's banner text (§2.2); reason `DUES` → "Pay dues" → `/money/dues`; other reasons → "See why" → `/account/status` | `DUES` lifts automatically once paid, netted or reversed (PD-58) |
| Account PENDING_DELETION | Every route **except** `/settings/privacy`, cancel deletion and log-out (architecture §9.5 `DELETE /me/deletion`) | `/settings/privacy` with **Cancel deletion** | Cancelled → ACTIVE (or RESTRICTED if a restriction is open) → `/home` |
| Account SUSPENDED | Every route **except** `/account/status`, appeal, `/money/dues`, `/help*`, and the handovers that must always complete (BR-41): `/deliveries/:id`, `/deliveries/:id/deliver`, `/deliveries/:id/return`, `/deliveries/:id/report`, `/deliveries/:id/missed`, their photo steps, `/trips/:id/handovers` (limited to parcels already picked up) and `/money/payout-account` | `/account/status` | — |
| Pickup by an ineligible Travel Partner | Travel Partner not ACTIVE + KYC VERIFIED, or sender SUSPENDED | `PICKUP_BLOCKED_ACCOUNT` on the pickup screen (PD-26) | — |
| Sender dues (PAY-010, PD-58) | **Publish**, **Request**, **Accept offer** with **any** unpaid sender dues (`DUES_BLOCKED`) | Blocked with amount → `/money/dues` | Back to the action |
| Emergency contact (USER-001, proposed) | First **Go to pickup** or **Go to delivery** in the pilot with no emergency contact | `/settings?returnTo=<handover>` (contact form) | Back to the handover |
| Session expired | API 401 after refresh fails | `/login?returnTo=<same screen>`; drafts preserved | Same screen |
| Switch paused (PD-40) | Action covered by a paused switch, including **Publish** of a trip (`SWITCH-MODE-<mode>`; `SWITCH-TRAVELER-ONBOARDING` for a first trip) or a parcel (`SWITCH-NEW-BOOKINGS`, `SWITCH-CITY-PAIR`), and the first-time Travel Partner steps in §6.1 | Inline `SERVICE_PAUSED`; action disabled | — |

---

## 4. Booking detail — the central screen

`/bookings/:id` shows the parcel, trip, concrete pickup and delivery stops with halt times, price (sender) or "You earn ₹X" (Travel Partner), payment method, the other party's first name + initial + KYC badge + rating, and a status timeline. **Buttons depend on booking state, delivery state, payment method and viewer.**

| State | Sender sees | Travel Partner sees |
|---|---|---|
| REQUESTED | "Waiting for {name} · expires in hh:mm" · **Withdraw request** ▣ ⇢ `POST /bookings/:id/withdraw` ⟳ | **Accept** ▣ ⇢ `POST /bookings/:id/accept` ⟳ · **Reject** ▣ ⇢ `POST /bookings/:id/reject` → `/trips/:id` |
| OFFERED | **Accept offer** ▣ (short-halt checkbox if needed) ⇢ `POST /bookings/:id/accept` ⟳ · **Decline** ▣ ⇢ `POST /bookings/:id/reject` → `/parcels/:id/offers` | "Waiting for sender" · **Withdraw offer** ▣ ⇢ `POST /bookings/:id/withdraw` → `/trips/:id/open-parcels` |
| ACCEPTED_AWAITING_PAYMENT | **Pay ₹X now** (15-min countdown) → `/bookings/:id/pay` · **Cancel** ▣ ⇢ `POST /bookings/:id/cancel` → `/parcels/:id` | "Waiting for payment" · **Withdraw** ▣ (warns: reliability mark) ⇢ `POST /bookings/:id/cancel` → `/trips/:id` |
| CONFIRMED | **Pack parcel** → `/deliveries/:id/pack` · **Track** → `/deliveries/:id` · **Call** ⇢* · **Quick message** ⇢* · **Cancel booking** ▣ (shows the fee for this booking and payment method first, BOOK-005) ⇢ `POST /bookings/:id/cancel` ⟳ · **Go to pickup** (from seat reveal) → `/deliveries/:id/pickup` · Car only: **Meet at an address instead** (both must agree, HAND-001) ⇢* | **Handover list** → `/trips/:id/handovers` · **Call** · **Quick message** · **Cancel** ▣ (warns: online sender refunded in full / cash sender owes nothing; reliability mark) ⇢ `POST /bookings/:id/cancel` ⟳ · **Go to pickup** → `/deliveries/:id/pickup` · Car: **Meet at an address instead** |
| IN_FULFILMENT, delivery IN_TRANSIT or EXCEPTION | **Track** → `/deliveries/:id` · **Call** · **Get help** → `/help/cases/new?booking=` · lost parcel: until the delivery deadline + `CFG-LOST-CLAIM-GRACE` (24 h) the text "You can report a lost parcel from {date time}" stands in place of the button (`LOST_CLAIM_TOO_EARLY`, DISP-001); from then **Parcel not delivered — raise a claim** → `/disputes/new?delivery=&type=NOT_DELIVERED` · missed delivery → **Choose what happens** → `/deliveries/:id/missed` | **Go to delivery** → `/deliveries/:id/deliver` · **Report loss or damage** → `/deliveries/:id/report` |
| IN_FULFILMENT, delivery RETURN_IN_TRANSIT | Return summary (how it travels, where and when, price per §5.6) · **Go to return** → `/deliveries/:id/return` · **Track** → `/deliveries/:id` · **Get help** → `/help/cases/new?booking=` | Return summary · **Go to return** → `/deliveries/:id/return` |
| IN_FULFILMENT, delivery DELIVERED (claim window open) | **Raise a claim** (within `CFG-DISPUTE-WINDOW`, 48 h) → `/disputes/new?delivery=` · **Rate** → `/bookings/:id/rate` · **Photos** → `/deliveries/:id/evidence` | **Rate** · **Raise a claim** (misdeclared contents, safety, cash, other; within 48 h) → `/disputes/new?delivery=` · Online: "Earning ₹X releases on {date}" · Cash/COD: "Paid in cash · commission ₹Y added to your dues" |
| COMPLETED | **Rate** · **Receipt** → `/bookings/:id/receipt` · **Photos** · **Send another parcel** → `/parcels/new` | **Rate** · **See money** → `/money` |
| CANCELLED_* (except AT_PICKUP) / REJECTED / EXPIRED / PAYMENT_EXPIRED | Reason + money summary (online: refund amount and status; cash: fee owed or "nothing to pay") · **Find another trip** → `/parcels/:id/matches` | Reason · **Back to trip** → `/trips/:id` |
| CANCELLED_AT_PICKUP | Online: "Refunded in full · under review" · Cash: "Nothing to pay · under review" (PD-30) · **Find another trip** | "Under review" · reason + photo |
| CLOSED_RETURNED / LOST / ABANDONED | Outcome + money summary (PRD table C.8.1) · if waiting for an account: **Add UPI or bank** → `/money/payout-account` · **View claim** → `/disputes/:id` | Outcome + earning or recovery summary |
| Report held for sync (PD-27) | "We'll confirm after the handover check at {time}" | Same |
| Ops attention (custody resolution) | "GoParcel support is handling this booking" · **Help** → `/help/cases/new?booking=` | Same |

---

## 5. Sender flows

### 5.1 Create, publish and book a parcel

```mermaid
flowchart TD
  A[Home · Send tab] -->|Send a parcel| B[/parcels/new/]
  B -->|Continue| C[/parcels/:id/declaration/]
  C -->|Sign & publish| G{KYC verified?}
  G -->|no| K[/kyc/] -->|verified| C
  G -->|yes| D{Dues and switches ok?}
  D -->|no| X[Blocked: pay dues or paused]
  D -->|yes| M[/parcels/:id/matches/]
  M -->|tap result| MR[/parcels/:id/matches/:resultKey/]
  MR -->|Request| BK[/bookings/:id/ REQUESTED]
  M -->|no matches| N[Stays OPEN · alert when a trip appears]
  BK -->|accepted| P{Payment method}
  P -->|online| PAY[/bookings/:id/pay/]
  P -->|cash at pickup or COD| CF[CONFIRMED]
  PAY -->|verified| CF
  CF --> PK[/deliveries/:id/pack/]
```

| Screen | Element | Action / destination |
|---|---|---|
| `/home` Send tab | **Send a parcel** · active parcel cards | → `/parcels/new` · → `/parcels/:id` |
| `/parcels/new` | From city*, To city* (PD-14), size S/M/L* (dimensions shown), weight*, category* (prohibited not listed), description*, declared value* (≤ ₹5,000), fragile, delivery window*, recipient name*, recipient phone* ("Send to myself"), recipient-consent checkbox, payment method* (paused methods greyed) | Autosaves as DRAFT ⇢ `POST /shipments`, `PATCH /shipments/:id` |
| | **Estimated price ₹X** (city-pair distance, PD-37) | ⇢ `GET /shipments/:id/estimate`; note "Exact price depends on the trip" |
| | **Continue** | → `/parcels/:id/declaration` |
| | **Delete draft** ▣ | ⇢* `POST /shipments/:id/cancel` → `/parcels` |
| `/parcels/:id/declaration` | Summary, prohibited list, declaration text, typed full name | — |
| | **Sign & publish** ▣ | Gates ⇢ `POST /shipments/:id/publish` → `/parcels/:id/matches`; `SWITCH-NEW-BOOKINGS` or `SWITCH-CITY-PAIR` paused → `SERVICE_PAUSED` ⟳ (parcel stays DRAFT) |
| | **Edit** | → `/parcels/:id/edit` |
| `/parcels/:id/matches` | Cards: first name + initial, KYC badge, rating, completed count, mode, **pickup stop → delivery stop**, times, halt minutes, **short-halt** badge, **price for this trip**, ETA | ⇢ `GET /shipments/:id/matches` |
| | Sort: **earliest arrival** (default) · **rating** · **price, lowest first** (MATCH-002, PD-50) ⇢ `GET /shipments/:id/matches?sort=` | ⟳ |
| | Tap a card | → `/parcels/:id/matches/:resultKey` |
| | "Requests used 2 of 3" · **Offers (N)** | → `/parcels/:id/offers` |
| | Empty: "No Travel Partners on this route yet. We'll alert you when one posts a trip." · **Change delivery window** | → `/parcels/:id/edit` (withdraw first, SHIP-004) |
| `/parcels/:id/matches/:resultKey` | Full trip facts, short-halt warning | — |
| | "I understand the train stops here only N minutes" (if short halt) | Required (PD-24) |
| | **Request ₹X** ▣ | ⇢ `POST /bookings` → `/bookings/:id` |
| `/parcels/:id/offers` | Offer cards (same facts + price) | → `/bookings/:id` |
| `/parcels/:id` | Status, timeline, live requests and offers | → `/bookings/:id` |
| | **Withdraw parcel** ▣ (no live booking) | ⇢ `POST /shipments/:id/withdraw` → `/parcels/:id/edit` |
| | **Cancel parcel** ▣ (DRAFT or OPEN, no live booking) | ⇢* `POST /shipments/:id/cancel` → `/parcels` |
| | **Duplicate** (expired, cancelled or closed) | → `/parcels/new` prefilled |

### 5.2 Online payment (PAY-001/002, PD-31)

| Screen | Element | Action / destination |
|---|---|---|
| `/bookings/:id/pay` | Amount, countdown, breakdown | — |
| | **Pay ₹X** | ⇢ `POST /bookings/:id/payments` → provider checkout |
| | Provider returns | → `/bookings/:id/pay/status` |
| `/bookings/:id/pay/status` | "Confirming your payment…" (polls `GET /bookings/:id`) | CONFIRMED → `/bookings/:id` with "Pack your parcel" |
| | Failed | **Try again** → `/bookings/:id/pay` (while the window is open) |
| | Window ended | "Time ran out. Any amount taken is refunded automatically." **Find another trip** → `/parcels/:id/matches` |

The client's "payment success" never confirms a booking (BR-06).

### 5.3 Pack the parcel (HAND-003)

One uninterrupted in-page camera session (D-16).

| Step | Screen | Button → |
|---|---|---|
| 1 | "Show what's inside" camera | **Take photo** → 2 |
| 2 | Preview | **Retake** ⟳ · **Use photo** → 3 |
| 3 | "Seal the parcel and write **GP-7K3Q9** across the tape" | **Done, take sealed photo** → 4 |
| 4 | Camera, booking code visible | **Take photo** → 5 |
| 5 | Upload (retries up to 10 min) ⇢ `POST /deliveries/:id/evidence` + `…/complete` | Done → `/bookings/:id` "Packed ✓" |

A gap above `CFG-PACKING-MAX-GAP-MINUTES` (15) flags the delivery for review; the user is not blocked.

### 5.4 Pickup — sender view (HAND-004, PD-11, PD-27, PAY-003)

Available from seat reveal (`CFG-SEAT-REVEAL-LEAD`, 2 h before the stop).

| Element | Action / destination |
|---|---|
| Coach + seat (train/bus) or meeting point (car) | Car: **Open in Google Maps** (TD-10) |
| Running status, "30 min away", "Arrived" | Live |
| Travel Partner location (final approach; **bus and car only** — train trips show running status instead, HAND-002; on the website only while the Travel Partner's page is open, PD-57) | "About 400 m away" + **Open in Google Maps** (TD-20) |
| **Share my location** (final approach, only while this page is open; stops at handover; nothing stored. Website phase per PD-57; continuous final-stretch sharing starts with the mobile app, D-14) | Toggle ⇢* |
| **Call** · **Quick message** (fixed list, NOTIF-004) | ⇢* |
| **Show my code** (default) | Large 6-digit code, tap to reveal ⇢ `GET /deliveries/:id/codes/PICKUP` |
| **Enter their code instead** | ⇢ `POST /deliveries/:id/pickup`; offline → "Saved — will verify when you're back online" |
| **Get new codes** — shown only after this stage's code entry is locked (`CODE_LOCKED`, HAND-004); after OTP; max `CFG-CODE-REGEN-MAX` per stage | ⇢ `POST /deliveries/:id/codes/PICKUP/regenerate` ⟳; before lockout → `REGENERATE_NOT_ALLOWED` |
| Inspection request from Travel Partner | Information only: "{name} may ask to see inside. If you refuse, {name} records the decline and it counts as your cancellation (fee ₹X)." The decline is recorded by the Travel Partner (§6.7). |
| Cash at pickup: "Pay ₹X cash to {name}" | After the Travel Partner confirms: "{name} confirmed ₹X received" · **That's not right** (within `CFG-CASH-DISPUTE-MINUTES`, 30) → `/disputes/new?delivery=&type=CASH`. Code entry for a cash-at-pickup booking waits for the Travel Partner's "Cash ₹X received" tap (`POST /deliveries/:id/cash-received`): until then `POST /deliveries/:id/pickup` answers `CASH_NOT_CONFIRMED` (no attempt used); the Travel Partner's offline queue sends the tap before the code (v1.15, custody specification OP-3) |
| **Handed over — waiting for network** | ⇢ `POST /deliveries/:id/handover-claim` (claim, not custody) |
| **Travel Partner didn't come** ▣ — shown only from the handover's scheduled time (before that, use **Cancel booking** on `/bookings/:id`) | ⇢* `POST /deliveries/:id/traveler-no-show`. Until the sync deadline: "We'll confirm after the handover check at {time}" (202 PENDING_SYNC); after the deadline it applies at once |
| Verified | → `/deliveries/:id` "Picked up ✓" |

### 5.5 Tracking, missed delivery and after delivery

| Screen | Element | Action / destination |
|---|---|---|
| `/deliveries/:id` | Status timeline (booked, paid, packed, seat revealed, picked up, delays, approaching, delivered, exceptions, return); no GPS trail (D-14) | — |
| | ETA | — |
| | Before pickup, if a delay breaks the window (TRIP-005): **Cancel with full refund** ▣ | ⇢ `POST /bookings/:id/cancel` → `/parcels/:id/matches` |
| | **Call** · **Get help** | ⇢* · → `/help/cases/new?booking=` |
| | Delivered | Photo · **Rate** · **Raise a claim** (48 h) → `/disputes/new?delivery=` |
| `/deliveries/:id/missed` (HAND-008) | "The recipient missed the handover." Missed-handover fee ₹X shown as **already owed** (sender dues; none if the Travel Partner caused the miss) · choice deadline (`CFG-MISSED-CHOICE-WINDOW`, 1 h) | **Collect at a later stop** (list) · **Collect at the final destination** (within 12 h) ⇢ `POST /deliveries/:id/missed-choice` ⟳ — the recipient can also choose on their page; the first valid choice wins and both are told (PD-51, `CHOICE_ALREADY_MADE`) · **Get help** → `/help/cases/new?booking=`. No choice or no collection by the deadline → GoParcel arranges the return (HAND-010, PD-53) and tells you how |

### 5.6 Return handover (HAND-010)

| Element | Sender sees | Travel Partner sees |
|---|---|---|
| How the return travels (PD-53) | Set by GoParcel ops: **Collect it yourself** from {name} at a public point in {city} within the window shown (you in person; not offered when {name} is at fault), or **On {name}'s trip back** to {city}. The parcel stays with {name} until returned. | Ops proposes your return trip (shown on `/deliveries/:id/deliver` and here) → respond within `CFG-RETURN-PLAN-RESPONSE-HOURS` (6 h): **Accept** ⇢* `POST /deliveries/:id/return-plan` → `/deliveries/:id/return` · **Decline** ⇢* `POST /deliveries/:id/return-plan` ⟳ (no return is active; the plan goes back to ops). No answer → back to ops (`RETURN_PLAN_EXPIRED`). These buttons are defined here only. |
| Price (PD-33, PD-53) | **Collect it yourself:** "No return charge" · **On {name}'s trip back** with sender or recipient fault: "Return-leg price ₹X added to your dues" (pay any time; the parcel is never held back, PAY-010) · Travel Partner fault: "No charge" | Collection by the sender: no return-leg earning · Return trip with sender or recipient fault: return-leg earning (paid when the sender pays) · Travel Partner fault: "No earning, you bring it back" |
| Where and when | Collection point and time window, or the return trip's stop and time (from the return plan) | Same |
| Codes | **Show my code** / **Enter their code** ⇢ `POST /deliveries/:id/return-handover` · **Get new codes** (only after this stage is locked, as in §5.4) ⇢ `…/codes/RETURN/regenerate` | **Enter sender's code** / **Show my code** · photo after verification |
| Offline | Same rules as pickup (PD-27) | Same |
| Done | → `/deliveries/:id` "Returned ✓" | → `/trips/:id/handovers` |

### 5.7 Car trips: meeting at an address (HAND-001, D-19)

Only for car bookings, only after CONFIRMED, only until the seat/point reveal time.

| Step | Who | Action |
|---|---|---|
| 1 | Sender (for pickup or, on the recipient's behalf, for delivery) or Travel Partner | **Meet at an address instead** → enter the address ⇢* `POST /bookings/:id/address-meeting {action: propose, stage, address}` |
| 2 | The other party | Sees the proposal on `/bookings/:id` → **Agree** or **Keep the meeting point** ⇢* `POST /bookings/:id/address-meeting {action: agree \| decline}`; after the reveal time → `ADDRESS_MEETING_CLOSED` |
| 3 | Both | Agreed address replaces the meeting point for that stage; shown to the parties at reveal time with **Open in Google Maps**; the recipient sees it on `/r/:token` |
| — | Either | **Withdraw** ▣ before reveal ⇢* `POST /bookings/:id/address-meeting {action: withdraw}` → back to the public meeting point; after reveal → `ADDRESS_MEETING_CLOSED` |

---

## 6. Travel Partner flows

| Screen | Element | Action / destination |
|---|---|---|
| `/home` Travel tab | **Create trip** · upcoming trip card · earnings summary | → `/trips/new` (checklist not done → `/travel/onboarding`, §3.3) · → `/trips/:id` · → `/money` |

### 6.1 Onboarding checklist (`/travel/onboarding`)

| Step | Button → |
|---|---|
| Travel Partner profile (first visit only) | Opening the checklist without a profile creates it ⇢* `PATCH /me/travel-settings` (architecture §9.5; `SERVICE_PAUSED` while onboarding is paused) ⟳ |
| Verify identity (KYC) | **Start** → `/kyc?returnTo=/travel/onboarding` |
| Car documents (for car trips) | **Add vehicle** → `/travel/vehicles/new?returnTo=/travel/onboarding` (`SERVICE_PAUSED` while onboarding is paused) |
| Payout account | **Add** → `/money/payout-account?returnTo=/travel/onboarding` |
| Accept cash bookings (off by default, PD-19) | Toggle ⇢* `PATCH /me/travel-settings` (first opt-in: `SERVICE_PAUSED` while onboarding is paused) |
| Rules (prohibited items, right to inspect, no app use while driving) | **I understand** ⇢* `PATCH /me/travel-settings { rulesAccepted: true }` (needed before a trip or vehicle can be created: `TRAVEL_SETUP_REQUIRED`, network specification OP-24) |
| Done | **Create your first trip** → `/trips/new` |

Paused `SWITCH-TRAVELER-ONBOARDING` → "New Travel Partner sign-ups are paused." These steps then fail with `SERVICE_PAUSED` and are shown disabled: starting the checklist (creating the Travel Partner profile, ⇢* `PATCH /me/travel-settings`), **Add vehicle** (also on `/travel/vehicles/new`), turning on **Accept cash bookings** for the first time (also on `/settings/travel`), and **Publish** of a trip by someone who has never had a published trip (§6.2). Existing Travel Partners are not affected (architecture §7.7).

### 6.2 Create a trip (`/trips/new`, TRIP-001, PD-24, PD-37)

| Step | Content | Buttons |
|---|---|---|
| 1 Mode | Train · Bus · Car (paused modes greyed) | **Next** ⇢ `POST /trips` (creates a DRAFT; every later **Next** autosaves ⇢ `PATCH /trips/:id`, TRIP-001) |
| 2 Route | Train: number + date → stops prefilled (arrival, halt, distance). Bus: stops + arrival + planned halt. Car: vehicle + meeting point per stop + arrival + planned wait (≥ `CFG-SHORT-HALT-WARN-MINUTES`) | **Add stop** · **Next** |
| 3 Seat and ticket | Coach + seat (GEN: position); PNR (train; never shown to others); ticket upload (camera or file) ⇢ `POST /trips/:id/ticket` | **Next** |
| 4 Capacity | S/M/L slots allowed for the mode + total weight; **Cash for this trip** (defaults to opt-in) | **Next** |
| 5 Review | Summary; route distance source | **Publish** ▣ ⇢ `POST /trips/:id/publish` → `/trips/:id` (PENDING_VERIFICATION → PUBLISHED); paused mode or onboarding switch → `SERVICE_PAUSED` ⟳ |

Errors: `TICKET_REQUIRED` → step 3 · `TRIP_TOO_SOON` → step 2 · `ROUTE_NOT_SUPPORTED` → `/trips` · `VEHICLE_INSURANCE_EXPIRED` → `/travel/vehicles` (update insurance) · `TRIP_OVERLAP` → "You already have a trip at this time" → step 2 · `SERVICE_PAUSED` at **Publish** (mode switch `SWITCH-MODE-<mode>` paused, or `SWITCH-TRAVELER-ONBOARDING` paused for a first trip) → stays on step 5; the draft is kept.

### 6.3 Trip detail (`/trips/:id`)

| Element | Action / destination |
|---|---|
| Status, stops, capacity used, verification | — |
| **Matching parcels (N)** | → `/trips/:id/open-parcels` |
| Requests and bookings | → `/bookings/:id` |
| **Handovers** (from the day of travel) | → `/trips/:id/handovers` |
| **Edit** | → `/trips/:id/edit`; while a booking is awaiting payment, confirmed or in delivery, only delay and added capacity (`TRIP_LOCKED`) |
| **Report delay** | → `/trips/:id/delay` |
| **Cancel trip** ▣ (reason required, TRIP-004; lists affected bookings, warns about marks) — shown only while the trip is DRAFT, PENDING_VERIFICATION or PUBLISHED and no booking is in delivery | ⇢ `POST /trips/:id/cancel` → `/trips` |
| Otherwise: **Contact support** (TRIP-004 step 5) | → `/help/cases/new?trip=` |
| Ticket rejected | **Upload new ticket** → `/trips/:id/ticket` ⇢ `POST /trips/:id/ticket` |

`/trips/:id/delay`: new departure or arrival estimate* + **reason*** ("Outside my control", for example a train delay, or "My reason") ⇢ `POST /trips/:id/delay` → `/trips/:id`. The reason decides whether a later cancellation leaves a reliability mark (TRIP-005, BOOK-006).

### 6.4 Open parcels and offers (MATCH-006, BOOK-008)

| Screen | Element | Action / destination |
|---|---|---|
| `/trips/:id/open-parcels` | Cards per (parcel, stop pair): size, weight, category, cities, stops on this trip, window, declared-value band, payment method, short-halt flag, sender first name + initial + KYC badge + rating, **You earn ₹X** | ⇢ `GET /trips/:id/open-parcels` · tap → `/trips/:id/open-parcels/:resultKey` |
| `/trips/:id/open-parcels/:resultKey` | Full facts incl. description and fragile flag | — |
| | **Send offer** ▣ | ⇢ `POST /trips/:id/offers {shipmentId, pickupStopId, deliveryStopId}` → `/bookings/:id` (OFFERED) |
| | `OFFER_LIMIT_REACHED` | "This parcel already has the maximum offers" |

### 6.5 Accept a request

`/bookings/:id` (REQUESTED) → **Accept** ▣ (summary) ⇢ `POST /bookings/:id/accept` → online: "Waiting for payment" ⟳; cash: CONFIRMED ⟳. Failures inline per §9.

### 6.6 Day of travel (`/trips/:id/handovers`)

| Element | Action / destination |
|---|---|
| Pickups, deliveries and returns by stop and time, with first names | → `/deliveries/:id/pickup` · `/deliver` · `/return` |
| **Send "30 min away"** / **Send "Arrived"** (bus, car) | ⇢ `POST /deliveries/:id/approach` ⟳ |
| **Share my location** (bus and car trips only; final approach; only while this page is open on the website, PD-57; stops at handover; HAND-002) | Toggle ⇢* |
| Car trips | "Pull over before using the app"; approach alerts can be sent before driving (D-19) |
| Pending-sync badges and handover claims | Info |

### 6.7 Pickup — Travel Partner view (HAND-004, PAY-003)

| Step | Element | Action / destination |
|---|---|---|
| 1 | Checklist: seal intact with booking code · size and weight look right | Ticks |
| 2 | **Ask to see inside** | Sender asked; sender refuses → **Decline — sender refused inspection** ▣ ⇢ `POST /deliveries/:id/decline-pickup {reason: INSPECTION_REFUSED}` → `/trips/:id/handovers` |
| 3 | **Decline — doesn't match** ▣ (reason + photo) | ⇢ `POST /deliveries/:id/decline-pickup {reason: MISMATCH}` → CANCELLED_AT_PICKUP (online sender refunded at once; cash sender owes nothing, PD-30) |
| 4 | Cash at pickup: **Cash ₹X received** ▣ | ⇢ `POST /deliveries/:id/cash-received` |
| 4b | **Sender didn't pay** ▣ | ⇢ `POST /deliveries/:id/decline-pickup {reason: CASH_NOT_PAID}` → applies immediately; ends as sender no-show (PAY-003 step 5) |
| 5 | **Enter sender's code** (default) / **Show my code** | ⇢ `POST /deliveries/:id/pickup`; offline → saved, verified on reconnect |
| 6 | Verified | **Take handover photo** (retries 10 min) → `/trips/:id/handovers` |
| — | **Handed over — waiting for network** | ⇢ `POST /deliveries/:id/handover-claim` |
| — | **Sender did not come** ▣ — shown only from the handover's scheduled time | ⇢ `POST /deliveries/:id/sender-no-show`; held until the sync deadline (PENDING_SYNC), then applied (HAND-009, PD-27) |
| — | Not eligible | `PICKUP_BLOCKED_ACCOUNT` "Support will contact you" (PD-26) |

### 6.8 Delivery — Travel Partner view (HAND-006)

| Element | Action / destination |
|---|---|
| Recipient first name, stop, COD amount | — |
| **Call** recipient (masked) · **Quick message** | ⇢* `POST /deliveries/:id/call` · ⇢* `POST /deliveries/:id/messages` |
| **Share my location** (bus and car trips only, HAND-002; final approach; only while this page is open on the website, PD-57; stops at handover) · recipient's distance if they share | ⇢* `PUT/GET /deliveries/:id/location` (TD-20 display) |
| COD: **Cash ₹X received** ▣ | ⇢ `POST /deliveries/:id/cash-received`, before code entry |
| **Enter recipient's code** / **Show my code** | ⇢ `POST /deliveries/:id/deliver` |
| Verified | **Take delivery photo** → `/trips/:id/handovers` "Delivered ✓" |
| **Recipient not here** ▣ — enabled from the scheduled stop time | ⇢ `POST /deliveries/:id/recipient-missed`; inside the sync window → PENDING_SYNC; then EXCEPTION (missed) and the choices go to the sender and recipient (HAND-008) |
| **Recipient refused the parcel** / **Recipient won't pay (COD)** ▣ | ⇢* `POST /deliveries/:id/recipient-refused {reason}` → return flow (HAND-010, PAY-004) |
| **Report loss or damage** | → `/deliveries/:id/report` |
| **I missed the handover** ▣ (wrong seat, missed train, not at the point) | ⇢* `POST /deliveries/:id/traveler-missed` → no fee for the sender; reliability mark; you redeliver at your own cost (HAND-008 step 6, PD-52) |
| Return plan proposed by GoParcel | **Accept** / **Decline** as defined in §5.6 (Accept → `/deliveries/:id/return`; Decline ⟳) (PD-53) |

`/deliveries/:id/report` (HAND-012): type (lost / damaged), description, photos (in-page camera) **Submit** ▣ ⇢* `POST /deliveries/:id/exception-report` → delivery EXCEPTION; ops investigates (DISP-002) → `/trips/:id/handovers`.

### 6.9 Money (`/money`) — for every user

| Section | Shows | Buttons |
|---|---|---|
| Earnings (Travel Partner) | Pending (window open, release date), **waiting for sender payment** (contingent credits, BR-38), **lapsed** (sender dues written off, PD-35; revives if the sender pays), on hold (reason: dispute, risk, early-delivery review, reconciliation), eligible, paid | Payout list → `/money/payouts/:id` |
| Refunds and compensation (sender) | Online refunds (status), cash-booking refunds and compensation (awaiting account / paid) | **Add UPI or bank** → `/money/payout-account` |
| Dues | Total, by item and age | **Pay dues** → `/money/dues` |
| Payouts (everyone who receives money: Travel Partner earnings, sender compensation and cash-booking refunds) | List ⇢ `GET /me/payouts` | Tap → `/money/payouts/:id` |
| `/money/payouts/:id` | One line per delivery or credit, dues netted, tax withheld, up to two transfers (PD-32/34) | ⇢* `GET /me/payouts/:id` |
| `/money/dues` | Breakdown | **Pay ₹X** ⇢ `POST /me/dues/payment-link` → provider → back to `/money/dues` |
| `/money/payout-account` | UPI or bank, WhatsApp OTP, selfie re-match; 72 h hold notice only when replacing an existing account (a first account starts no hold, PD-56); **PAN** field only when `CFG-TDS-ENABLED` is on (§8.15 of the architecture) | ⇢ `POST /me/beneficiaries` → `returnTo` or `/money` |

---

## 7. Recipient flow (`/r/:token`, PD-12, PD-29)

One page; sections appear by state. No login, no third-party scripts. A short privacy notice and a link to `/legal/recipient-privacy` sit above the OTP step (PRIV-001).

```mermaid
flowchart TD
  A[Link from WhatsApp] --> B{Verified on this device?}
  B -->|no| C[Privacy notice + OTP to recipient phone]
  C --> D[Delivery status]
  B -->|yes| D
  D -->|seat or point revealed| E[Where to meet + ETA + Call]
  E -->|Tap to show codes| F[My code · Enter their code]
  F -->|verified| G[Delivered ✓ + photo]
  D -->|missed| H[Choose later stop or final destination]
  D -->|invalid or expired link| X[Generic page]
```

| State | Shown | Buttons |
|---|---|---|
| OTP gate | Privacy notice; "Enter the code sent to your phone" | **Send code** ⇢ `POST /recipient/{token}/otp` · **Verify** ⇢ `POST /recipient/{token}/otp {code}` ⟳ · **Resend** repeats **Send code** |
| Before reveal | Sender first name, expected arrival | **Call** ⇢* · **Report a problem** ⇢ `POST /recipient/{token}/report` (claim type → ▣ first) |
| After reveal | Coach + seat or meeting point (car: **Open in Google Maps**), ETA, COD amount; Travel Partner's distance during the final approach (bus and car only, and only while the Travel Partner's page is open, PD-57; train: running status) | **Call** ⇢* `POST /recipient/{token}/call` · **Quick message** ⇢* `POST /recipient/{token}/messages` · **Share my location** (only while this page is open, PD-57) ⇢* `PUT /recipient/{token}/location` · **Tap to show codes** ⇢ `GET /recipient/{token}/codes` · **Report a problem** |
| Codes | My code; **Enter their code instead** | ⇢ `POST /recipient/{token}/deliver` · **Get new codes** (only after code entry is locked; otherwise `REGENERATE_NOT_ALLOWED`) ⇢ `POST /recipient/{token}/codes/regenerate` |
| COD paid | "{name} confirmed ₹X received" | **That's not right** ▣ (within 30 min) ⇢ `POST /recipient/{token}/report {type: CASH}` |
| Delivered | ✓, photo, time | **Report a problem** (within the claim window; claim type → ▣ first) |
| Claim raised | Claim status and decision | — (the sender can appeal on the recipient's behalf, PD-55) |
| Missed (HAND-008) | Choice deadline; if the sender already chose, their choice is shown | **Later stop** · **Final destination** ⇢* `POST /recipient/{token}/missed-choice` (first valid choice wins, PD-51) |
| Dual messaging outage (PD-29) | — (ops verifies the recipient by masked call and reads a one-time code to give the Travel Partner) | — |

"Never share your code by phone" appears beside every code.

**Report a problem** (`POST /recipient/{token}/report`): a claim type inside the DISP-001 windows (including a cash dispute within 30 min) creates a claim with an automatic payout hold; anything else creates a support case. The recipient sees the outcome on this page.

**Lost parcel (not delivered).** This claim type opens only after the booking's delivery deadline + `CFG-LOST-CLAIM-GRACE` (24 h). Until then the recipient page shows "You can report a lost parcel from {date time}" in its place. If the report is sent too early anyway (`LOST_CLAIM_TOO_EARLY`), the page stays open ⟳ and shows the same text.

---

## 8. Account, settings, help and claims

| Screen | Element | Action / destination |
|---|---|---|
| `/more` | Money · Claims · Help · Profile & settings · Language · Log out | Routes (Claims → `/disputes`); **Log out** ⇢ `POST /auth/logout` → `/` |
| `/settings` | Name, email, emergency contact | **Save** ⇢ `PATCH /me` ⟳ |
| `/settings/notifications` | WhatsApp opt-in (off → on-screen notifications only; requested codes still come on WhatsApp), marketing | ⇢ `PATCH /me/preferences` ⟳ |
| `/settings/travel` | Accept cash bookings | ⇢* `PATCH /me/travel-settings` ⟳ (first opt-in while `SWITCH-TRAVELER-ONBOARDING` is paused → `SERVICE_PAUSED`, §6.1) |
| `/settings/phone` | §3.2 | — |
| `/settings/sessions` | **Log out of all devices** ▣ | ⇢ `POST /auth/logout-all` → `/login` |
| `/settings/privacy` | **Download my data** | ⇢ `GET /me/export` |
| | **Request a correction** | → `/help/cases/new?category=PRIVACY_CORRECTION` (PRIV-002) |
| | **Delete account** ▣ (OTP) | ⇢ `POST /me/deletion` → blockers listed (`DELETION_BLOCKED`) or PENDING_DELETION for `CFG-DELETION-GRACE-DAYS` → `/` |
| | While PENDING_DELETION: "Your account will be deleted on {date}" · **Cancel deletion** ▣ (until `deletion_due_at`) · **Log out** | ⇢* `DELETE /me/deletion` → account ACTIVE again (RESTRICTED if a restriction is still open) → `/home`; not pending → `DELETION_NOT_PENDING` → `/home` · **Log out** ⇢ `POST /auth/logout` → `/` |
| `/account/status` | Open reasons from `GET /me` `restrictionReasons[]`, in the §2.2 order (`DUES` first, then `RELIABILITY`, then others; texts as in §2.2), what still works | **Pay dues** (reason `DUES`; lifts automatically once paid, PD-58) → `/money/dues` · **Appeal** ⇢* `POST /me/appeals` ⟳ · **Help** → `/help/cases/new` |
| `/help` | Articles; my cases ⇢* `GET /support/cases` | **New case** → `/help/cases/new` ⇢ `POST /support/cases` |
| `/help/cases/:id` | Thread ⇢* `GET /support/cases/:id` | **Reply** ⇢* `POST /support/cases/:id/messages` |
| `/disputes/new` | Type* (damaged, missing contents, not delivered, wrong parcel, cash, misdeclared, safety, other), description*, photos, amount (≤ declared value). Shown only inside the DISP-001 windows. **Not delivered** opens only after the delivery deadline + `CFG-LOST-CLAIM-GRACE`; before that, "You can report a lost parcel from {date time}" replaces it. | **Submit** ▣ ⇢ `POST /disputes` → `/disputes/:id` (payout hold placed) |
| `/disputes/:id` | Status, decision, reasons; if money is owed and no account: **Add UPI or bank** → `/money/payout-account` | **Appeal** (once, `CFG-APPEAL-WINDOW-DAYS`) → `/disputes/:id/appeal` ⇢ `POST /disputes/:id/appeal` |
| `/bookings/:id/rate` | 1–5 stars + tags | **Submit** ⇢ `POST /bookings/:id/rating` → `/bookings/:id` |

---

## 9. Error handling

| Code | Message (short) | Next step |
|---|---|---|
| `RATE_LIMITED` | "Too many attempts, try again in N minutes" | Stay |
| `OTP_INVALID` / `OTP_EXPIRED` | "Wrong code (N left)" / "Code expired" | **Resend** |
| `SELFIE_MISMATCH` | "We couldn't confirm it's you" | Result page (§3.1) |
| `ACCOUNT_SUSPENDED` | "Your account is suspended" | `/account/status` |
| `ACCOUNT_RESTRICTED` | Text by the first open reason, as the §2.2 restriction banners (`DUES` first, then `RELIABILITY`, then others; reasons from `GET /me` `restrictionReasons[]`) | `DUES` → `/money/dues`; otherwise `/account/status` |
| `DUES_BLOCKED` | "Pay ₹X dues to continue" (any unpaid sender dues block publish, request and accept offer, PAY-010, PD-58) | `/money/dues` |
| `KYC_REQUIRED` | Own KYC not VERIFIED: the §3.3 KYC gate · Other party's KYC lapsed at accept (architecture §7.3): Travel Partner accepting a request: "{name} needs to verify their identity again before this booking can be accepted" · Sender accepting an offer: "This Travel Partner can't take bookings right now" | Own KYC → `/kyc?returnTo=…` (§3.3); Travel Partner → `/trips/:id`; sender → `/parcels/:id/offers` |
| `KYC_UNAVAILABLE` | "Verification is temporarily unavailable; we'll notify you" | Stay; draft kept |
| `BENEFICIARY_INVALID` | "We couldn't verify this account" | Stay |
| `DECLARED_VALUE_ABOVE_CAP` | "Maximum declared value is ₹5,000" | Field error |
| `MAX_REQUESTS_REACHED` | "You can have 3 requests at a time" | `/parcels/:id` |
| `OFFER_LIMIT_REACHED` | "This parcel already has the maximum offers" | `/trips/:id/open-parcels` |
| `SHORT_HALT_NOT_ACKNOWLEDGED` | "Please confirm you understand the short halt" | Checkbox highlighted |
| `NO_LONGER_MATCHES` | "This trip no longer fits this parcel" | Sender → `/parcels/:id/matches`; Travel Partner → `/trips/:id/open-parcels` |
| `ALREADY_BOOKED` | Sender: "This parcel is already booked" · Travel Partner: "Another Travel Partner was just accepted" | Sender → `/parcels/:id`; Travel Partner → `/trips/:id/open-parcels` |
| `CAPACITY_UNAVAILABLE` | "No space left on this trip" | Sender → `/parcels/:id/matches`; Travel Partner → `/trips/:id` |
| `JOURNEY_TOO_SOON` | "Too close to departure" | Same as above |
| `CUSTODY_CAP_REACHED` | Travel Partner: "You've reached your carrying limit; it grows with completed deliveries" · Sender (accepting an offer): "This Travel Partner can't take this parcel right now" | Back |
| `REQUEST_EXPIRED` | "This request or offer has expired" | Back |
| `PAYMENT_WINDOW_CLOSED` | "Payment time ran out" | `/parcels/:id/matches` |
| `PAYMENT_UNAVAILABLE` | "Payments aren't available right now. Nothing was charged — try again in a moment" (the payment time does not extend) | Stay (retry) |
| `NO_DUES_OWED` (v1.13) | "You have no dues to pay" (refresh the dues page) | `/money/dues` |
| `CANCEL_NOT_ALLOWED` | "This can no longer be cancelled" (booking or parcel) | `/help/cases/new` |
| `CHOICE_ALREADY_MADE` | "A choice was already made: {choice}" | Stay (shows the choice) |
| `APPEAL_NOT_ALLOWED` | "An appeal isn't possible for this decision" | `/help/cases/new` |
| `CALLING_UNAVAILABLE` | "Calling isn't available right now — use quick messages" | Stay |
| `LOCATION_NOT_ACTIVE` | "Location sharing is only available during the final approach" (Travel Partner: "…on bus and car trips") | Stay |
| `TRIP_OVERLAP` | "You already have a trip at this time" | `/trips/new` step 2 |
| `RETURN_PLAN_EXPIRED` | "This return proposal has expired; GoParcel will contact you" | `/deliveries/:id` |
| `ADDRESS_MEETING_CLOSED` | "It's too late to change the meeting place" | `/bookings/:id` |
| `RATING_WINDOW_CLOSED` | "The rating window has closed" | `/bookings/:id` |
| `PENDING_SYNC` (202) | "We'll confirm after the handover check at {time}" | Stay |
| `CODE_INVALID` / `CODE_LOCKED` | "Wrong code (N left)" / "Code entry locked" | Locked → **Get new codes** (counterparty, OTP) |
| `REGENERATE_NOT_ALLOWED` | "New codes are only available after code entry is locked" | Stay |
| `REGEN_LIMIT_REACHED` | "Contact support for new codes" | `/help/cases/new` |
| `PICKUP_BLOCKED_ACCOUNT` | "Support will contact you about this pickup" | Stay |
| `CASH_NOT_CONFIRMED` | "Waiting for {name} to confirm the cash" | Stay (v1.15, custody specification OP-2, OP-3) |
| `TICKET_REQUIRED` / `TRIP_TOO_SOON` / `ROUTE_NOT_SUPPORTED` / `TRIP_LOCKED` / `VEHICLE_INSURANCE_EXPIRED` | As named | §6.2–6.3 |
| `CHECKSUM_MISMATCH` | "Photo upload failed, retrying" | Auto-retry |
| `DISPUTE_WINDOW_CLOSED` | "The claim window has closed" | `/help/cases/new` |
| `LOST_CLAIM_TOO_EARLY` | "You can report a lost parcel from {date time}" | Sender → `/bookings/:id`; recipient → stays on the recipient page ⟳ (§7) |
| `DELETION_BLOCKED` | Lists blockers | Stay |
| `DELETION_NOT_PENDING` | "Your account is not scheduled for deletion" | `/home` |
| `SERVICE_PAUSED` | "This is paused right now" + what is paused | Stay |
| `SERVICE_PAUSED` at publish | Trip: "Trips by {mode} are paused" or "New Travel Partner sign-ups are paused" (first trip) · Parcel: "New bookings are paused" or "This route is paused" | Stay; draft kept (§5.1, §6.2) |
| Any 5xx / network | "Something went wrong (code XXX). Try again." | **Try again** (same idempotency key) |

---

## 10. Notifications — where each one opens

Messages never contain handover codes (BR-42). Login and gates apply.

| Event (NOTIF-001) | To | Opens |
|---|---|---|
| Request received | Travel Partner | `/bookings/:id` |
| Offer received | Sender | `/bookings/:id` |
| Request / offer accepted, rejected, expired | Other party | `/bookings/:id` |
| Payment due | Sender | `/bookings/:id/pay` |
| Payment expired (v1.12, money specification §18, OP-13) | Sender, Travel Partner | `/bookings/:id` |
| Booking confirmed | Sender, Travel Partner / recipient | `/bookings/:id` / `/r/:token` |
| New trip matches your parcel | Sender | `/parcels/:id/matches` |
| New parcel on your route | Travel Partner | `/trips/:id/open-parcels` |
| Seat / meeting point revealed | Sender (pickup) / recipient (delivery) | `/deliveries/:id/pickup` / `/r/:token` |
| Delay, 30 min away, arrived | Sender / recipient | `/deliveries/:id/pickup` or `/deliveries/:id` / `/r/:token` |
| Cash received confirmed | Sender (pickup) / recipient (COD) | `/deliveries/:id/pickup` / `/r/:token` |
| Picked up, delivered | All | `/deliveries/:id` / `/r/:token` |
| Report held for the handover check | Both parties | `/bookings/:id` |
| Report applied or superseded | Both parties | `/bookings/:id` |
| Delivery overdue (HAND-013) | Sender, Travel Partner | `/deliveries/:id` |
| Missed handover | Sender / recipient / Travel Partner | `/deliveries/:id/missed` / `/r/:token` / `/trips/:id/handovers` |
| Return plan proposed (accept within 6 h) | Travel Partner | `/deliveries/:id/return` |
| Return arranged (collection point and window, or return trip) | Sender | `/deliveries/:id/return` |
| Return started | Sender, Travel Partner | `/deliveries/:id/return` |
| Booking cancelled | All | `/bookings/:id` / `/r/:token` |
| Parcel expired (its window passed while OPEN; SHIP-005) | Sender | `/parcels/:id` |
| Booking needs ops attention (a party was restricted with a confirmed booking; AUTH-005) | The other party | `/bookings/:id` |
| Refund status | Sender | `/bookings/:id` |
| Money waiting for your account | Sender | `/money/payout-account` |
| Payout paid / delayed / failed (bank) | Anyone receiving money (Travel Partner earnings; sender compensation or cash-booking refund) | `/money/payouts/:id` / failed (bank) → `/money/payout-account` |
| Dues threshold | Sender / Travel Partner | `/money/dues` |
| Dues paid (v1.13, money specification §18, OP-13) | The payer | `/money/dues` |
| Credit lapsed (v1.13, money specification §18, OP-13: the sender's dues were written off; revives if the sender pays) | Travel Partner | `/money` |
| Payout account changed (v1.14, money specification §12.1, §18, OP-13: a verified account was replaced; security notice, payouts wait the cooling period, PD-56; not sent for a first account) | The account holder | `/money/payout-account` |
| Dispute opened / decided | Sender, Travel Partner / recipient | `/disputes/:id` / `/r/:token` |
| Missed-delivery choice made | Sender, recipient, Travel Partner | `/deliveries/:id` / `/r/:token` / `/trips/:id/handovers` |
| Ticket verified, trip live | Travel Partner | `/trips/:id` |
| Ticket not accepted (rejected or new upload asked) | Travel Partner | `/trips/:id/ticket` |
| KYC result | User | `/kyc/status` (verified → resumes `returnTo`) |
| Account restricted / suspended | User | `/account/status` |
| Identity re-verification required | User | `/kyc` |
| Account reinstated | User | `/account/status` |

---

## 11. Staff console (`admin.<domain>`)

### 11.1 Navigation

`/admin/login` (OTP + TOTP) → `/admin`. All items **MVP** (essential console, PD-04) unless marked.

| Menu | Route |
|---|---|
| Dashboard (queues, counts, ageing) | `/admin` |
| KYC review (tabs: People · Vehicles) · Ticket review · Route distance review | `/admin/kyc` · `/admin/tickets` · `/admin/routes` |
| Deliveries monitor (today, overdue, pending sync, claims, exceptions, early deliveries) | `/admin/deliveries` |
| Trips · Parcels · Bookings (search and monitor, ADMIN-005) | `/admin/trips` · `/admin/parcels` · `/admin/bookings/:id` |
| Cancellation reviews · Disputes and appeals · Custody resolution | `/admin/cancellation-reviews` · `/admin/disputes` · `/admin/custody` |
| Risk flags | `/admin/risk` |
| Users | `/admin/users`, `/admin/users/:id` |
| Finance (holds, payout legs, UNKNOWN money, reconciliation, refunds, write-offs, adjustments, reserve) | `/admin/finance` |
| Support cases | `/admin/support` |
| Emergency switches | `/admin/switches` |
| Pending approvals | `/admin/approvals` |
| Staff and roles | `/admin/staff` |
| Config editor, master-data editor, audit viewer, rich reports | **[2]** (seed, reviewed PR and SQL views in the pilot) |

### 11.2 Commands and roles

Pattern: open item → evidence and history → command (reason required) → ✋ creates a pending approval for a **different** staff member → users notified → audit entry → next item. Roles follow PRD §3.5; ⚠ = one person, with a reason (no second approver). S = support, O = ops, F = finance, SA = senior admin.

| Area | Command | Roles |
|---|---|---|
| KYC, tickets | Approve · Reject · Ask to resubmit | O, SA |
| Vehicle documents (KYC-005; Vehicles tab of `/admin/kyc`) | Approve (confirm the name when it does not match KYC) · Reject | O, SA |
| Route distance | Accept fallback · Override segment distance | O, SA |
| Deliveries | Regenerate codes | O, SA |
| | View evidence (reason; each view logged) | S, O, SA |
| | Export evidence (signed ZIP; reason) | O, SA |
| | Change delivery stop · Extend final-destination window (PD-05) · **Start return** with a return plan: collection at destination or the Travel Partner's return trip (PD-53) · **Set missed-handover fault = Travel Partner** (reverses the fee, adds a mark, PD-52) · Correct return fault | O, SA |
| | Review early delivery: no issue / follow up (releases the hold) | O, SA |
| | Open messaging incident · Close messaging incident (PD-29; the system also opens one when both OTP channels fail) | O, SA |
| | Issue ops delivery code (only during a messaging incident, PD-29) | O, SA |
| | Rotate recipient link | O, SA |
| | Resend recipient link | S, O, SA |
| Trips | Cancel trip (PD-48) | O, SA |
| Bookings (support) | Extend payment window once · Cancel before pickup | S, O, SA |
| | Open dispute on behalf (PRD §3.5) | S, O |
| Cancellation reviews | Sender fault · No fault | O, SA |
| Disputes | Decide fault and amount | O, SA |
| | Reopen custody ✋ (PD-28) | O, SA |
| | Decide appeal ✋ (not the original decider) | SA |
| Risk (FRAUD-002) | Dismiss · Restrict · Suspend · Require re-KYC · Hold payouts | O, SA |
| Users | Restrict · Suspend · Reveal masked field (reason) | O, SA |
| | Reliability review decision (`RELIABILITY_REVIEW` queue item, opened when a Travel Partner's marks reach `CFG-RELIABILITY-SUSPEND-THRESHOLD`): lift the `RELIABILITY` restriction · keep it · suspend | O, SA |
| | Lift restriction (`STAFF`, `RISK`, `RELIABILITY`; never `DUES`, which lifts only when the dues are cleared, PD-58) ⚠ | O, SA |
| | Reinstate suspended account ✋ | SA |
| Finance | Place / release hold | O, F, SA |
| | Refund outside the rules (✋ above `CFG-REFUND-2P-LIMIT`) | F (+ SA approval) |
| | Ledger adjustment ✋ · Write off ✋ | F, SA |
| | Compensation reserve balance view (ADMIN-006) · Reserve top-up · Resolve reconciliation item | F, SA |
| Switches | Pause | SA |
| | Resume ✋ | SA + SA |
| Staff | Create staff account (no roles) ⚠ | SA |
| | Grant or remove role ✋ | SA |

---

## 12. Phase mapping

### 12.1 What each area does by stage

| Area | Stage A (staff alpha, ~2 weeks, simulated) | Pilot (MVP live) | Phase 2 | Phase 3 |
|---|---|---|---|---|
| Login, profile, settings | Real OTP to allow-listed staff numbers | Full | — | — |
| KYC | Stub provider | Real provider | — | — |
| Parcels, matching, alerts, offers | Full, staff accounts | Full | — | Smarter ranking |
| Trips | Manual ticket checks; schedule data sandbox | OCR + ops review | More cities | Bike and air modes |
| Payments | Sandbox checkout; simulated cash | Live provider; real cash | Recipient pays online | Subscription pass |
| Handovers and recipient page | Simulated; SIMULATION banner; messages only to allow-listed staff numbers | Real | Mobile app: live final-stretch location, push | — |
| Masked calling, quick messages | Sandbox | Live | Free-text chat with moderation | — |
| Money (earnings, refunds, payouts, dues) | Sandbox ledger and payouts | Live | — | — |
| Claims, ratings | Simulated | Full | — | Transit insurance |
| Staff console | Essential queues, switches, approvals | Same + live finance | Config editor, audit viewer, rich reports | — |
| Accounts | Individuals | Individuals | — | Business accounts, bulk shipments |
| Mobile app | — | — | React Native (Expo) app (TD-19) | — |

### 12.2 Screens by build step (architecture §16)

| Build step | Screens delivered |
|---|---|
| 1 Foundation | App shell, banners, error pages, staff login shell |
| 2 access | `/`, `/login*`, `/recover`, `/onboarding/profile`, `/home` (Send / Travel tabs), `/more`, `/settings*` (except `/settings/travel`), `/account/status`, `/kyc*` (stub), `/legal/*`, `/admin/login` |
| 3 network + shipments | `/travel/*`, `/settings/travel` (Plan P3-05), `/trips`, `/trips/new`, `/trips/:id*`, `/parcels`, `/parcels/new`, `/parcels/:id`, `/parcels/:id/edit`, `/parcels/:id/declaration`, `/admin/kyc`, `/admin/tickets`, `/admin/routes` |
| 4 marketplace part 1 | `/parcels/:id/matches*`, `/parcels/:id/offers`, `/trips/:id/open-parcels*`, `/bookings`, `/bookings/:id` (request, offer, accept states) |
| 5 money | `/bookings/:id/pay*`, `/money/dues`, `/money/payout-account` |
| 6 custody | `/deliveries/:id/pack`, `/pickup`, `/deliver`, `/return`, `/report`, `/evidence`, `/trips/:id/handovers`, `/r/:token`, `/admin/deliveries` |
| 7 marketplace part 2 + comms | Cancellation and outcome states on `/bookings/:id`, `/deliveries/:id/missed`, `/deliveries/:id` timeline, `/bookings/:id/rate`, `/bookings/:id/receipt`, `/notifications`, masked calling, quick messages, live location |
| 8 payouts + trust | `/money`, `/money/payouts/:id`, `/disputes*`, `/help*`, `/admin/disputes`, `/admin/cancellation-reviews`, `/admin/custody`, `/admin/risk` |
| 9 backoffice | Remaining `/admin/*` (users, trips, parcels, finance, support, switches, approvals, `/admin/staff`) |
| 10 Stage A | SIMULATION banner and allow-list behaviour verified on every screen |

Every screen in this table is **MVP** (Stage A and pilot, §0.1), including `/`, `/home`, `/parcels`, `/trips`, `/more`, `/legal/*` and `/settings/travel` (placed as in Implementation Plan v1.1, P2 and P3). Phase 2 and 3 additions are in §12.1.

---

## 13. Open UX items (do not block the flow)

Visual identity, coach/seat illustrations, Hindi copy, camera UX on low-end Android, the accessible 6-digit code pattern, empty-state illustrations (PRD §5.8).

## 14. Review record

v0.2 fixes every finding of the independent review of 26 Nov 2026 against PRD v2.2, Architecture v1.0 and TRD v1.0:

| Group | Fixed |
|---|---|
| Contradictions (11) | Suspended gate exempts delivery and return (BR-41) · claims only inside DISP-001 windows; Travel Partner loss/damage is an exception report (HAND-012) · "Return to me" removed; missed fee shown as owed · trip cancel hidden after pickup (TRIP-004) · "Recipient not here" from scheduled time with pending sync · recycled-number mismatch = no access · consent notice identical for all numbers (AUTH-001) · cash wording on cancellations · sender-dues gate covers accepting offers · sort options aligned with MATCH-002 (price sort later added by PD-50, §15) · "Smarter alerts" removed from Phase 2 |
| Missing flows | Cash confirmation dispute (sender, recipient) · "sender didn't pay" · sender payout account and "awaiting account" · code regeneration buttons · return handover screen · delay reason · car address meeting · location sharing · no-KYC recovery · parcel cancel · insurance-expired error · recipient privacy notice and pre-delivery problem report · privacy correction · contingent and lapsed credits, holds · notifications for pending sync, overdue, cash, return · staff commands (trip cancel, fraud actions, refunds, adjustments, role grants, early-delivery review, window extension, fault correction, trips and parcels monitor) with roles |
| Internal | Offers keyed by stop pair (`:resultKey`) · one phase rule (MVP = Stage A + pilot) · booking rows keyed on delivery state · `ALREADY_BOOKED` both sides · cash/COD earning text · logged-in vs logged-out phone change separated |
| API | Every button annotated; missing endpoints marked ⇢* and listed in §15 |

### 14.1 Recheck of v0.3 (26 Nov 2026) — fixed in v0.4

High: no-show buttons only from the handover's scheduled time. Medium: "open dispute on behalf" roles (S, O); missed-delivery choice by recipient or sender, first wins (PD-51); recipient call, messages and live location; recipient report → claim rule; decline-pickup reasons (immediate); Travel Partner can raise a claim; payouts and notifications for senders; car address-meeting flow (§5.7); live-location relay mechanism (architecture AD-30). Low: trip-cancel reason, receipt route, KYC badge on open parcels, emergency-contact gate, PAN field, suspended-gate exemptions, new error codes, recipient dispute notification, claims menu entry, build-step alignment, read-endpoint table (§2.5), stale references in the PRD and architecture drafts.

### 14.2 Final verification (27 Nov 2026) — fixed in v0.6

Medium: traveler-caused miss (PD-52), return arrangement (PD-53), in-person declines immediate (PD-54, BR-45), recipient claims appealed by the sender (PD-55), trip wizard creates the draft trip at step 1. Low: TRIP-006 cancel from PENDING_VERIFICATION, stale references, `LOCATION_NOT_ACTIVE` wording, `TRIP_OVERLAP`, re-consent and onboarding endpoints, lock and endpoint rows, first payout account without hold (PD-56), suspended-account exceptions in PRD §3.2.

### 14.3 Final verification round 2 (27 Nov 2026) — fixed in v0.7

Medium: return-plan specification (trigger = ops item, response deadline, fields, capacity, sender-in-person collection only, traveler-fault rule), return-leg posted once with reversal E25R, fee reversal after payment E23R. Low: BR-45 reference, inspection-refusal is information only for the sender, suspended exceptions aligned with PRD §3.2, trip-overlap states, PAY-004 return wording, traveler-fault return rule.

### 14.4 Cross-document audit (30 Nov 2026) — fixed in v1.1

Reports and fix specification in `docs/archive/reviews/cross-document/` (audit-3 F1–F13; audit-5 items 5 and 10). Medium: return price split by return option (§5.6, PD-53); booking row for RETURN_IN_TRANSIT (§4); **Cancel deletion** row and `DELETE /me/deletion`, `CFG-DELETION-GRACE-DAYS`, limited session while PENDING_DELETION (§2.2, §3.1, §3.3, §8). Low: return-plan buttons defined once, Decline stays on the screen (§5.6, §6.8); recipient Verify and Resend endpoints (§7); confirmation before recipient claims (§7); `/home` Travel-tab row and one wording ("Create trip", "dues", "Pay dues") (§2.2, §6); "CANCELLED_* (except AT_PICKUP)" (§4); §14 order; §15 intro; §12.2 completed. Spec additions: PD-57 location wording; PD-58 restriction banners by reason and sender-dues banner; lost-parcel report gate (`LOST_CLAIM_TOO_EARLY`); regeneration only after lockout (`REGENERATE_NOT_ALLOWED`); `SERVICE_PAUSED` at trip and parcel publish and for first-time Travel Partner steps; §9 error rows; §11.2 reliability review decision, messaging incident, reserve balance view.

**Round 2 (re-audit, `2026-11-30_r2-audit-3-appflow-brief.md`).** Medium: restriction banner order `DUES`, then `RELIABILITY`, then others, from `GET /me` `restrictionReasons[]`, also on `/account/status` (M1; §2.2, §8); §11.2 split into **Lift restriction** (`STAFF`, `RISK`, `RELIABILITY`; never `DUES`) ⚠ for O, SA and **Reinstate suspended account** ✋ for SA (M2, PRD §3.5). Low: `KYC_REQUIRED` when the other party's KYC lapsed at accept, and the recipient lost-parcel gate with `LOST_CLAIM_TOO_EARLY` that keeps the recipient on their page (L1; §7, §8, §9); Travel Partner profile created by ⇢* `PATCH /me/travel-settings` (L2; §6.1); `/settings/travel` in build step 3 (L5; §12.2). Header status row points to `docs/README.md` (r2-audit-5 L4).

## 15. Changes made to other documents (approved together on 27 Nov 2026)

The App Flow review exposed gaps in two approved documents, the PRD and the Architecture (three rows below). Following `docs/README.md`, they were fixed in **drafts** and approved by the product owner together with App Flow v1.0 on 27 Nov 2026.

For v1.1, the cross-document audit fixes are made in parallel drafts of all seven documents and approved together (PRD v2.4, Architecture v1.2, Database Schema v1.1, TRD v1.1, Design Brief v1.1, Implementation Plan v1.1). The ones this document relies on: PD-57 and PD-58 (PRD Appendix C.8); `DELETE /me/deletion`, `DELETION_NOT_PENDING`, `REGENERATE_NOT_ALLOWED`, `LOST_CLAIM_TOO_EARLY`, `SERVICE_PAUSED` at publish, the restriction reasons and the `RELIABILITY_REVIEW` item (Architecture v1.2).

| Draft | Change | Why |
|---|---|---|
| Architecture **v1.1** (now `docs/approved/architecture/`) | §9.5 endpoint inventory completed: parcel cancel, lists and details (shipments, trips, vehicles, notifications, disputes, support cases, payout statement, evidence), traveler no-show, recipient refused, exception report, masked call, quick messages, live location, car address meeting, recipient missed choice, travel settings, account appeals. §13.4 admin additions. AD-29. | Every `⇢*` button in this document now has an endpoint |
| PRD **v2.3** (now `docs/approved/product/`) | PD-50: sort matches by price (MATCH-002). PD-51: missed-delivery choice by recipient or sender (HAND-008). PD-52..PD-56 (traveler-caused miss, return arrangement, in-person declines, recipient appeals, first payout account). BR-45. Stage A note (§12.1). Suspended-account exceptions (§3.2). | Raised by the App Flow review and recheck; decided by the engineer under the product owner's delegation (26 Nov 2026) |
| Architecture **v1.1** | §8.3 price sort; decline-pickup reasons; recipient report → claim rule; recipient live location; live-location relay AD-30; `CHOICE_ALREADY_MADE`; `PARCEL_CANCELLED`; lock rows for the new flows | Same |

## 16. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 26 Nov 2026 | First draft |
| 0.2 | 26 Nov 2026 | All findings of the independent review fixed (§14); architecture endpoint additions and the price-sort decision listed (§15) |
| 0.3 | 26 Nov 2026 | Aligned with PRD v2.3 draft (PD-50 price sort) and Architecture v1.1 draft (endpoints); §15 rewritten as status |
| 0.4 | 26 Nov 2026 | All recheck findings fixed (§14.1) |
| 0.5 | 27 Nov 2026 | Verification follow-ups: Travel Partner location bus/car only (HAND-002), Claims in `/more`, address-meeting decline and closing rule, new error code |
| 0.6 | 27 Nov 2026 | Final verification findings fixed (§14.2) |
| 0.7 | 27 Nov 2026 | Final verification round 2 fixed (§14.3) |
| **1.0** | 27 Nov 2026 | **Approved by the product owner** (from v0.7, together with PRD v2.3 and Architecture v1.1) |
| 1.1 | 30 Nov 2026 | **Draft.** Cross-document audit fixes (§14.4), aligned with PRD v2.4, Architecture v1.2, TRD v1.1 and Design Brief v1.1; §14 subsections reordered. Round 2 (r2-audit-3 M1, M2, L1, L2, L5; r2-audit-5 L4): restriction banner order, lift-restriction and reinstate rows split, `KYC_REQUIRED` at accept and recipient lost-parcel gate, profile creation endpoint, `/settings/travel` in step 3, header points to `docs/README.md` (§14.4) |
| 1.1 (round 3) | 1 Dec 2026 | Round-3 final verification: `DELETION_NOT_PENDING` → `/home` in §8; address-meeting **Withdraw** endpoint (§5.7); `DUES` lifts once paid, netted or reversed; §12.2 step 4 narrowed to `/bookings`, `/bookings/:id` |
| **1.1** | 1 Dec 2026 | **Approved by the product owner** (together with the other six cross-document audit-fix documents; final verification rounds 1–3 in `docs/archive/reviews/cross-document/`) |
| 1.2 Draft | 11 Dec 2026 | PD-59 WhatsApp-only messaging (`docs/approved/technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0): `/login` without SMS option; `/recover`, `/settings/phone`, `/money/payout-account` use a WhatsApp OTP; recipient link from WhatsApp; WhatsApp opt-out → on-screen notifications only |
| **1.2** | 11 Dec 2026 | **Approved by the product owner** (together with PRD v2.5, Architecture v1.6, Schema v1.3, App Flow v1.2, Implementation Plan v1.4 and platform specification v1.4: WhatsApp-only messaging, PD-59) |
| **1.3** | 12 Dec 2026 | **Approved with the P2-05 pull request** (access specification OP-13): §11.2 "Create staff account (no roles)" ⚠, SA, matching PRD v2.6 §3.5 |
| **1.4** | 12 Dec 2026 | **Approved with the P2-06 pull request** (access specification §7.3): §3.1 re-consent screen sends `PATCH /me { consents: [{ kind, version }] }` for each text in `reconsent[]`, instead of a single `consentVersion` |
| **1.5** | 12 Dec 2026 | **Approved with the P2-08 pull request** (access specification OP-10): §3.2 `/recover` asks for the old and the new number; an old number without an account ends on the support page with no case; a new number that already has an account is refused after its code (`PHONE_IN_USE`); `/settings/phone` shows the same outcomes and calls the selfie step |
| **1.6** | 12 Dec 2026 | **Approved with the P2-09 pull request** (comms specification OP-9, OP-12): §2.1 unread badge on the header bell from `GET /notifications` `unreadCount`; §10 rows "Identity re-verification required" → `/kyc` and "Account reinstated" → `/account/status` |
| **1.7** | 28 Dec 2026 | **Approved with the P3-05 pull request** (network specification OP-4, OP-24): §2.5 `/travel/vehicles` lists the document upload completion call and `/travel/onboarding` · `/settings/travel` read `GET /me/travel-settings`; §6.1 **I understand** sends `PATCH /me/travel-settings { rulesAccepted: true }`, which trips and vehicles need first |
| **1.8** | 28 Dec 2026 | **Approved with the P3-06 pull request** (shipments specification OP-8): §2.5 the parcel form and the declaration page read `GET /shipment-categories` |
| **1.9** | 28 Dec 2026 | **Approved with the P3-10a pull request** (backoffice specification OP-6, network specification OP-14; TRIP-002 "traveler notified"): §11.1 `/admin/kyc` has a Vehicles tab; §11.2 row "Vehicle documents: Approve · Reject" (O, SA); §10 rows "Ticket verified, trip live" → `/trips/:id` and "Ticket not accepted" → `/trips/:id/ticket` |
| **1.10** | 28 Dec 2026 | **APPROVED by the product owner with the P3-09 pull request** (network specification OP-4): §2.5 the trip and parcel screens read the master data (`GET /cities`, `GET /places`) and the train wizard reads `GET /trains/{number}/schedule` |
| **1.11** | 29 Dec 2026 | **APPROVED by the product owner with the P4-06 pull request** (marketplace specification OP-32): §10 rows "Parcel expired" (sender → `/parcels/:id`) and "Booking needs ops attention" (the other party → `/bookings/:id`) |
| **1.12** | 30 Dec 2026 | **APPROVED by the product owner with the P5-04 pull request** (money specification OP-2, OP-13, part): §9 — copy row `PAYMENT_UNAVAILABLE` (stay and retry; nothing charged; the window does not extend); §10 — row "Payment expired" (sender and Travel Partner → `/bookings/:id`). The "Credit lapsed" and "Payout account changed" rows come with P5-07 and P5-08 |
| **1.13** | 31 Dec 2026 | **APPROVED by the product owner with the P5-07 pull request** (money specification OP-2, OP-13, part): §9 — copy row `NO_DUES_OWED` (back to `/money/dues`); §10 — rows "Dues paid" (payer → `/money/dues`) and "Credit lapsed" (Travel Partner → `/money`). The "Payout account changed" row comes with P5-08 |
| **1.14** | 31 Dec 2026 | **APPROVED by the product owner with the P5-08 pull request** (money specification OP-13): §10 — row "Payout account changed" (the account holder → `/money/payout-account`; only when a verified account was replaced). The `BENEFICIARY_INVALID` copy row of §9 already exists |
| **1.15** | 1 Jan 2027 | **APPROVED by the product owner with the P6-03 pull request** (custody specification OP-2, OP-3): §9 — copy row `CASH_NOT_CONFIRMED` "Waiting for {name} to confirm the cash" (stay); §5.4 — for a cash-at-pickup booking the sender's code entry waits for the Travel Partner's "Cash ₹X received" tap (`CASH_NOT_CONFIRMED` until then; the offline queue sends the tap before the code) |
| **1.16** | 1 Jan 2027 | **APPROVED by the product owner with the P6-06 pull request** (custody specification OP-13, §9.4, §9.6): §11.2 Deliveries — "View evidence" (S, O, SA) and "Export evidence (signed ZIP)" (O, SA), each with a reason (PRD §3.5 rows "View evidence photos" and "Export evidence (signed)") |

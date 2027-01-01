# GoParcel — Master Product Requirements Document

**"Send it with someone already going there."**

| Item | Value |
|---|---|
| Document | GoParcel Master PRD |
| Version | **2.20 — APPROVED** by the product owner with the P6-07 pull request (custody specification OP-9, OP-29): §3.5 role matrix — new row "View support cases" (support, ops, senior admin; read-only in P6, the detail read audited); DISP-001 — the delivery deadline of a lost-parcel claim defined. v2.19 archived unchanged at `docs/archive/product/GOPARCEL_MASTER_PRD_v2.19.md`; v2.19 was approved with the P6-06 pull request |
| Status | Approved. In force from `docs/approved/product/` (see `docs/README.md`). |
| Date | 1 December 2026 |
| Product owner | Shubham |
| Supersedes | GoParcel PRD v2.6 (archived unchanged at `docs/archive/product/GOPARCEL_MASTER_PRD_v2.6.md`), v2.5 (archived unchanged at `docs/archive/product/GOPARCEL_MASTER_PRD_v2.5.md`), v2.4 (`docs/archive/product/GOPARCEL_MASTER_PRD_v2.4.md`), v2.3 (archived unchanged at `docs/archive/product/GOPARCEL_MASTER_PRD_v2.3.md`), v2.2 (archived unchanged at `docs/archive/product/GOPARCEL_MASTER_PRD_v2.2.md`), v2.1 (`docs/archive/product/GOPARCEL_MASTER_PRD_v2.1.md`) and PRD v1.0 (Draft). PRD v1.0 is not in the repository; its content is superseded and carried forward only as cited in this document (Appendix E.2). |
| Structure | Single self-contained document. The decision register, open questions, requirements traceability and audit are Appendices C, D, E and F. There are no companion files. |
| Development status | **No development is authorised by this document.** Development starts only when the product owner says "START DEVELOPMENT". |

### Change log

| Version | Date | Change |
|---|---|---|
| 2.0 draft | 21 Nov 2026 | First full PRD from PRD v1.0, review decisions D-01..D-22 and Marketplace Policies v0.1 |
| 2.0 draft (consolidated) | 22 Nov 2026 | Decision register, open questions, traceability and audit merged into this document as Appendices C–F; separate companion files retired |
| 2.0 draft (reviewed) | 22 Nov 2026 | Review fixes: recipient may be the sender (SHIP-001); traveler compensation on cash bookings credited only when the sender pays (BOOK-005); payouts include all ledger credits (PAY-006); pickup decline for mismatch defined (HAND-004); analytics events added (NFR-OBS-03); four config keys made explicit (Appendix A) |
| 2.1 draft | 22 Nov 2026 | Product-owner decisions PD-01..PD-20 recorded after the architecture audit (Appendix C.7). D-15 and RV-01..RV-04 confirmed. OQ-02, 05, 06, 07, 08, 09, 11, 21 resolved (Appendix D). Config values updated (Appendix A). |
| 2.2 final draft | 26 Nov 2026 | Product-owner and delegated decisions PD-21..PD-49 recorded (Appendix C.8). All of Appendix C (C.7 and C.8) folded into the body: city-level matching with route-distance pricing, traveler offers and two-sided match alerts, every scheduled stop usable, two-way handover codes with persisted offline queue and pending-sync rule, recipient OTP, outcome-by-fault table, payout legs and netting, emergency switches, sender-first principle. New config keys added; `CFG-MIN-HALT-MINUTES` removed. OQ-01, OQ-03, OQ-04, OQ-10 resolved. **Appendix C decisions are folded into the body; Appendix C is the decision record. If the body and Appendix C ever disagree, that is a defect: Appendix C wins and the body must be fixed.** |
| 2.3 draft | 27 Nov 2026 | PD-50 (price sort), PD-51 (missed-delivery choice), PD-52 (traveler-caused miss), PD-53 (return arrangement), PD-54 (in-person declines immediate, BR-45), PD-55 (recipient claims appealed by sender), PD-56 (no hold on first payout account); Stage A note; suspended-account exceptions (§3.2); TRIP-006 cancel from PENDING_VERIFICATION. Raised by the App Flow review rounds. |
| **2.3** | 27 Nov 2026 | **Approved by the product owner.** |
| 2.4 draft | 30 Nov 2026 | Cross-document audit fixes. PD-57 (live location on the website, clarifies D-14) and PD-58 (dues across both roles; automatic `DUES` restriction and automatic lift) added to Appendix C.8. PAY-009, PAY-010, AUTH-005 and §3.2 aligned with PD-58. Reliability threshold wording aligned with RATE-002 (BOOK-006). Per-traveler claim total named (`CFG-TRAVELER-CLAIM-TOTAL`, new Appendix A key); early lost-parcel claim returns `LOST_CLAIM_TOO_EARLY` (DISP-001). §6.3 payable items may start ELIGIBLE and an ELIGIBLE item may be voided (PAY-006). Booking diagram adds ops trip cancel (PD-48); delivery diagram adds ops cause correction (PD-52). Publish-time switches and the effect of `SWITCH-TRAVELER-ONBOARDING` defined (TRIP-001, ADMIN-007). Cancel deletion described (AUTH-006). Appendix E PD-38 / PD-39 row clarified; Architecture reference updated to v1.2. Round-2 re-audit: §6.3 payable-item start states and VOID causes (failed funding leg, appeal reversal) aligned with PAY-006; PAY-010 COD outbound source covers any return or abandonment with sender or recipient fault; written-off dues of either role recovered by payment link or netting (PAY-009); booking diagram adds trip cancelled by traveler and ops trip cancel on CONFIRMED; delivery diagram adds traveler self-report; §3.2 adds RESTRICTED → PENDING_DELETION and SUSPENDED → RESTRICTED, reinstatement by senior admin; WF-A failure codes add `ACCOUNT_RESTRICTED`, `DUES_BLOCKED`, `KYC_REQUIRED`. |
| 2.4 draft (round 3) | 1 Dec 2026 | Round-3 final verification: ADMIN-003 names "lift restriction (never `DUES`)" and "reinstate suspended account" separately, as §3.5 does |
| **2.4** | 1 Dec 2026 | **Approved by the product owner** (together with the other six cross-document audit-fix documents; final verification rounds 1–3 in `docs/archive/reviews/cross-document/`) |
| 2.5 draft | 11 Dec 2026 | PD-59 (Appendix C.9): WhatsApp-only messaging, decided by the product owner (`docs/approved/technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0). Every OTP and every notification goes by WhatsApp (Meta WhatsApp Cloud API, direct) plus on-screen notifications; no SMS channel and no DLT. D-03 superseded; PD-29, PD-40 and PD-45 amended; `SWITCH-OTP-FORCE-SMS` removed. Changed: §1 external providers, AUTH-001, AUTH-004, USER-002, KYC-004, HAND-006, notifications, ADMIN-007, journey table, failure table, INT-01/02, risks, launch checklist, vendors, OQ-19 |
| **2.5** | 11 Dec 2026 | **Approved by the product owner** (together with PRD v2.5, Architecture v1.6, Schema v1.3, App Flow v1.2, Implementation Plan v1.4 and platform specification v1.4: WhatsApp-only messaging, PD-59) |
| **2.6** | 12 Dec 2026 | **Approved with the P2-05 pull request** (access specification OP-13): §3.5 row "Create staff accounts (no roles)", senior admin ⚠. A staff account must exist before a role can be granted, and an approval may hold no personal data, so the account is created by one senior administrator with a reason code; it has no roles, and so no power, until a two-person grant |
| **2.7** | 12 Dec 2026 | **Approved with the P2-06 pull request** (access specification OP-19): USER-001 pilot note — no profile photo in the pilot; email stored unverified until an email channel is decided by a new PD (no email sender exists; PD-59 channels are WhatsApp and on-screen) |
| **2.8** | 12 Dec 2026 | **Approved with the P2-09 pull request** (comms specification OP-3, OP-12): NOTIF-001 table adds "Identity re-verification required" and "Account restricted / suspended / reinstated"; NOTIF-002 says permanent delivery errors are dead-lettered without retries |
| **2.9** | 14 Dec 2026 | **Approved with the P3-02 pull request** (shipments specification OP-2, OP-9; network specification OP-22): Appendix A notes the product owner's alpha-draft values for Stage A (sizes with a weight limit per class, weight cap per mode, distance bands, price table, minimum commission, minimum traveler earning); they stay TBD for Stage P, whose startup check refuses alpha-draft values. OQ-12 and OQ-13 note the alpha values and the alpha seed corridor Indore – Bhopal – Satna; the pilot cities stay open |
| **2.10** | 14 Dec 2026 | **Approved with the P3-04 pull request** (network specification OP-8, OP-9): TRIP-006 states — PUBLISHED → PENDING_VERIFICATION after a ticket-related edit with no live booking (a new ticket upload is required; the trip leaves matching meanwhile); PENDING_VERIFICATION → EXPIRED when the first departure passes before ops reviewed the ticket |
| **2.11** | 28 Dec 2026 | **Approved with the P3-05 pull request** (network specification OP-13): KYC-005 note — insurance valid on every date of a car trip (expiry ≥ date of the last arrival); `EXPIRED` not set by a job in the pilot; a new insurance upload replaces the old one |
| **2.12** | 28 Dec 2026 | **Approved with the P3-10a pull request** (backoffice specification OP-6, OP-10, OP-12; network specification OP-14): §3.5 adds the rows "Ticket approve / reject / ask for a new upload", "Route distance: accept fallback / override segment distance" and "Vehicle documents approve / reject (manual)" (ops and senior admin ⚠), the staff commands App Flow §11.2 already gives to O, SA; KYC-002 note — a reject counts one retry (duplicate identity or suspected fraud use every retry), a request for resubmission counts none |
| **2.13** | 28 Dec 2026 | **APPROVED by the product owner with the P4-01 pull request** (marketplace specification OP-1): Appendix A — alpha-draft tiers of `CFG-TRAVELER-CUSTODY-VALUE-CAP` by completed deliveries as traveler (0–4: ₹5,000; 5–19: ₹10,000; 20 or more: ₹20,000); the key stays TBD for Stage P |
| **2.14** | 29 Dec 2026 | **APPROVED by the product owner with the P4-02 pull request** (marketplace specification OP-12, OP-16, OP-19): MATCH-001 rule 4 — ONLINE parcels match only trips departing at least `CFG-BOOKING-CUTOFF` + `CFG-PAY-WINDOW` ahead; MATCH-006 — declared-value bands ≤ ₹1,000 / ₹1,001–2,500 / ₹2,501–5,000 [PROPOSED] in lists; RATE-002 — reliability score = non-voided marks in `CFG-RELIABILITY-WINDOW-DAYS`, shown separately from the rating. No other change |
| **2.15** | 29 Dec 2026 | **APPROVED by the product owner with the P4-03 pull request** (marketplace specification OP-16): BOOK-001 and BOOK-008 rules — a request or offer for an ONLINE parcel whose departure from the pickup stop is less than `CFG-BOOKING-CUTOFF` + `CFG-PAY-WINDOW` away fails with `JOURNEY_TOO_SOON`, because it could never be paid before the cutoff (BR-26). No other change |
| **2.16** | 31 Dec 2026 | **APPROVED by the product owner with the P5-07 pull request** (money specification OP-7): Appendix A — new key `CFG-DUES-LINK-TTL` = 24 hours [PROPOSED] (dues payment link expiry, PAY-009) |
| **2.17** | 31 Dec 2026 | **APPROVED by the product owner with the P5-09 pull request** (money specification §13.1, OP-8): §3.5 role matrix — new row "Resolve reconciliation item": FINANCE ⚠ (reason code, audited; command `RECONCILIATION_RESOLVE`, endpoint P9-05) |
| **2.18** | 1 Jan 2027 | **APPROVED by the product owner with the P6-03 pull request** (custody specification OP-4): HAND-004 step 2, AUTH-005 effects and PD-26 — for a traveler whose only open restriction reason is `DUES`, pickups of bookings CONFIRMED before the restriction opened are allowed, and the restriction does not route CONFIRMED / IN_FULFILMENT bookings to ops for custody resolution (it still withdraws PUBLISHED trips, cancels bookings awaiting payment and blocks new requests, offers and publishing) |
| **2.19** | 1 Jan 2027 | **APPROVED by the product owner with the P6-06 pull request** (custody specification OP-13): §3.5 role matrix — new row "Export evidence (signed)": ops and senior admin, ⚠ with a reason (the signed evidence ZIP of one delivery, HAND-007, architecture §8.10 step 7) |
| **2.20** | 1 Jan 2027 | **APPROVED by the product owner with the P6-07 pull request** (custody specification OP-9, OP-29): §3.5 role matrix — new row "View support cases": support, ops and senior admin ✅ (the P6 read-only list and detail for the delivery monitor; the detail read is audited; finance not allowed); DISP-001 "When" — the delivery deadline of a lost-parcel claim is the delivery's expected arrival at the delivery stop at the time of the report (the latest estimate, never earlier than the schedule) |

---

## 0. How to read this document

### 0.1 Status labels

Every important statement carries one label.

| Label | Meaning |
|---|---|
| **[CONFIRMED]** | Explicitly approved by the product owner (decision IDs D-xx, DEC-xxx, ARCH-xx, PC-xx) or carried forward from PRD v1.0 without conflict. |
| **[PROVISIONAL]** | Recorded as a decision but explicitly marked provisional. None remain in v2.4 (DEC-052 and DEC-057 confirmed by PD-43). |
| **[RECOMMENDED]** | The author's professional recommendation. Not approved. |
| **[PROPOSED]** | A suggested requirement or value awaiting approval. |
| **[TBD]** | Missing information. Must be decided before the affected feature ships. |
| **[DEFERRED]** | Intentionally excluded from the MVP. |

Where a number is not approved, it is written as a configuration key (for example `CFG-PAY-WINDOW`) and listed in **Appendix A** with a proposed value. Code and tests must read these from configuration, never hard-code them.

### 0.2 Sources actually reviewed

| Source | Used |
|---|---|
| GoParcel PRD v1.0 (Draft) | Yes, in full |
| PRD review conversation with the product owner (decisions D-01 to D-22) | Yes |
| GoParcel Marketplace Policies, Draft v0.1 (Claude Doc), including product-owner edits | Yes |
| Master prompt (architecture context, DEC-051, DEC-052, DEC-057) | Yes |
| Repository `Go_Parcel` (local) | Yes: contains only `README.md`; no code, ADRs or specifications |
| F1–F9 engineering specifications, ADRs, full DEC register, module specs | **Not available.** Anything that depends on them is marked unverified. See Appendix F. |

### 0.3 Release terminology

| Stage | Name | Meaning | Status |
|---|---|---|---|
| A | Staff alpha | Staff-only, simulated parcels, sandbox payments, about 2 weeks | [CONFIRMED] PRD v1.0; kept, about 2 weeks (PD-04) |
| P | Controlled pilot | First real parcels **and** real money together, limited cities and users | [CONFIRMED] PC-03: PRD v1.0 gates G and M merge because real money is used from the first real parcel |
| L | General launch | Open sign-up on approved routes | [RECOMMENDED] |

Passing one stage never automatically authorises the next. The product owner approves each stage in writing.

### 0.4 Document precedence

1. **PRD Appendix C** (decision register, including C.7 and C.8) — the record of decisions.
2. **PRD body** (Sections 0–14 and Appendix A) — must agree with Appendix C.
3. **`docs/approved/architecture/GOPARCEL_ARCHITECTURE.md` (v1.2)** — how the product is built; must agree with the PRD.
4. **Code** — must agree with both documents.

Only documents in `docs/approved/` are used for implementation; drafts and archives are never built from (see `docs/README.md`). A disagreement between levels is a defect: the higher level wins and the lower one is fixed. Any change goes through a new PD in Appendix C and a change-log row in both this document and the architecture document.

---

# SECTION 1 — PRODUCT OVERVIEW

## 1.1 Product introduction

GoParcel is an India-first, peer-to-peer intercity parcel marketplace. It connects **senders** who need a parcel moved between cities with **verified travelers** who are already making that journey by train, bus or car. The traveler carries the parcel as part of their existing trip and earns money. The sender gets a flexible, often faster alternative to a courier.

## 1.2 Product vision

Become India's most trusted way to send a parcel with someone already going there.

## 1.3 Product mission

- Turn unused travel capacity into a reliable delivery network.
- Make every handover verifiable: who held the parcel, when, and in what condition.
- Give travelers a simple, safe, guaranteed way to earn on trips they already make.
- Keep the experience as simple as booking a cab.

## 1.4 Problem statement

| Who | Problem |
|---|---|
| Senders | Courier pickup times, cut-offs and transit times do not suit urgent or small intercity parcels. Informal options ("send it with someone on the bus") have no accountability. |
| Travelers | No structured, safe way to find parcels on their route, no proof of what they carried, and no guarantee of payment. |
| Recipients | Uncertain arrival, no way to coordinate, no proof of handover. |

## 1.5 Existing market problem

People in India already send parcels informally with bus conductors, drivers and acquaintances. This works because the capacity exists, but it fails on trust: no identity verification, no evidence, no liability and no recourse when something goes wrong. Formal couriers solve trust but not flexibility.

## 1.6 Proposed solution

A marketplace in which:

1. Senders post parcels between two cities with size, weight, contents, declared value and a delivery window.
2. Travelers post trips with mode, stops, times, capacity and proof of travel.
3. A rule-based engine matches parcels to compatible trips and computes a platform-set price for each trip from the size class and the distance along that trip's route (PD-37).
4. The sender requests a booking, or a traveler offers to carry the parcel and the sender accepts the offer (PD-23); the first acceptance wins.
5. Payment is taken online, in cash at pickup, or in cash on delivery.
6. Handover happens at the traveler's seat (train, bus) or a public meeting point (car), verified by a one-time code and photos.
7. The recipient confirms delivery with a code, without needing an account.
8. The traveler is paid after the dispute window. The platform keeps a commission.

## 1.7 Product positioning

GoParcel is **not a courier company**. It owns no vehicles, warehouses or delivery staff [CONFIRMED, PRD v1.0 §3.3]. It is a trust and coordination layer on top of journeys that are already happening.

**The sender is GoParcel's primary customer; the traveler is a partner** [CONFIRMED, PD-41]. In the product, travelers are called **"Travel Partners"**; documents and code keep the term `traveler`. Where a rule is unclear, the tie-break is: protect the sender's money and parcel first; pay the partner fairly for work done; never pay out money that has not been collected (BR-38, BR-39).

## 1.8 Core value proposition

| Stakeholder | Value |
|---|---|
| Sender | Same-day or next-day intercity delivery on real journeys, a verified carrier, photo proof and a fixed price |
| Traveler | Guaranteed earnings on an existing trip, clear rules, protection against bad parcels (right to ask, right to refuse) |
| Recipient | Simple link (opened with a one-time code sent to their phone), a delivery code, and the chance to collect at a known seat or meeting point |
| GoParcel | Commission on every booking |

## 1.9 Target market

India, intercity routes. The pilot runs on a small set of city pairs chosen by the product owner [TBD, OQ-13].

## 1.10 Target users

- **Primary:** individuals sending documents, small goods, gifts and personal items between cities.
- **Primary:** individuals who travel intercity regularly or occasionally by train, bus or car.
- **Secondary:** small businesses [DEFERRED; out of scope until after the pilot, PC-01].

## 1.11 Stakeholders

Senders, travelers, recipients, GoParcel operations and support staff, GoParcel finance, GoParcel administrators, the payment provider, KYC provider, messaging providers, masked-calling provider, counsel and CA.

## 1.12 Business model overview

- Price is set by the platform from **size class × distance band**, where the distance is measured along the traveler's route between the pickup and delivery stops [CONFIRMED, D-04, PD-37]. The same parcel can therefore have different prices on different trips.
- GoParcel takes **the higher of 15% of the price or a minimum fee, plus GST on that commission**, deducted from the traveler's share [CONFIRMED, D-22]. The minimum amount is [TBD] (`CFG-MIN-COMMISSION`).
- Worked example at 18% GST on a ₹200 parcel: commission ₹30, GST ₹5.40, traveler earns ₹164.60. The GST rate and treatment must be confirmed by a CA.
- A subscription pass for frequent travelers is a later option [DEFERRED, D-21].

## 1.13 How the platform works

```mermaid
flowchart LR
  S[Sender posts parcel] --> M[Platform matches trips]
  T[Traveler posts trip] --> M
  M --> R[Sender requests up to N travelers]
  M --> F[Travelers offer to carry; sender reviews offers]
  R --> A[First acceptance wins]
  F --> A
  A --> P{Payment method}
  P -->|Online| PO[Sender pays online]
  P -->|Cash at pickup| PC[Booking confirmed]
  P -->|Cash on delivery| PD[Booking confirmed]
  PO --> C[Booking confirmed]
  PC --> H[Seat or meeting-point pickup, code + photos]
  PD --> H
  C --> H
  H --> D[Recipient gives delivery code]
  D --> W[Dispute window]
  W --> O[Traveler paid / commission settled]
```

## 1.14 How GoParcel differs from a courier

| Aspect | Courier | GoParcel |
|---|---|---|
| Capacity | Owned fleet and hubs | Journeys already happening |
| Handover | Doorstep, hubs | Traveler's seat or a public meeting point |
| Carrier | Employee | KYC-verified individual |
| Speed | Fixed networks and cut-offs | As fast as the next suitable journey |
| Evidence | Scans at hubs | Code verification and photos at every custody change |
| Value limit | Higher, insured | Capped at ₹5,000 for the pilot [CONFIRMED, D-20] |

## 1.15 Product ecosystem

- **Web application** (`apps/web`): mobile-first website for senders and travelers; recipient delivery page; admin console [CONFIRMED, D-10; ARCH-02].
- **API** (`apps/api`): NestJS modular monolith under `/api/v1` [CONFIRMED, ARCH-03, ARCH-05]; the 18 ARCH-10 domains plus Privacy are grouped into nine enforced modules (PD-39; Architecture §6).
- **Mobile app:** after the website [DEFERRED, D-10].
- **External providers:** WhatsApp, KYC, payments, masked calling, train running status, maps, object storage, behind provider ports [CONFIRMED pattern, ARCH-07].

---

# SECTION 2 — GOALS AND OBJECTIVES

## 2.1 Business goals

| ID | Goal | Type |
|---|---|---|
| BG-1 | Prove that travelers and senders will transact on a small set of routes | Business |
| BG-2 | Prove that verified, evidence-backed handovers keep loss and dispute rates acceptably low | Business |
| BG-3 | Reach positive contribution margin per parcel (commission covers per-parcel variable cost) | Financial |
| BG-4 | Build a repeat base of travelers on core routes | Business |

## 2.2 Product goals

- PG-1: A sender can go from sign-up to a confirmed booking without contacting support.
- PG-2: A traveler can go from sign-up to publishing a trip in one session, apart from KYC waiting time.
- PG-3: Every custody change is code-verified and photo-evidenced.
- PG-4: Every rupee is traceable through the ledger.

## 2.3 Customer (sender) goals

Send a parcel reliably, know where it is, know who has it, get compensated fairly when something goes wrong.

## 2.4 Traveler goals

Earn on trips already planned, get paid reliably, never be pressured into carrying something suspicious, and spend minimal time on coordination.

## 2.5 Operational goals

A small operations team handles verification, disputes and support through a controlled admin console. No direct database edits.

## 2.6 Financial goals

Commission plus GST on every booking, accurate GST records, a funded compensation reserve, and reconciliation between provider records and the ledger.

## 2.7 Technology goals

- Modular monolith, extraction-ready, without microservices, Kafka or Kubernetes [CONFIRMED, ARCH-08, ARCH-09].
- Server-authoritative state machines; idempotent commands; verified provider events.
- Low running cost suitable for a minimal budget.

## 2.8 MVP goals

1. Run Stage A with staff on simulated parcels and sandbox payments.
2. Run the controlled pilot on a small set of routes with real parcels and real money.
3. Measure match rate, completion rate, dispute rate and per-parcel cost.

## 2.9 Launch objectives

Pilot exit criteria are set by the product owner after baseline data [TBD, OQ-15]. This document does not invent targets.

## 2.10 Short-term objectives (0–6 months after pilot)

Mobile app, mutual ratings shown in matching, recipient-pays-online, more routes.

## 2.11 Long-term vision

India-wide coverage, bike and air modes after legal review, business accounts, insurance-backed protection, subscription pass for frequent travelers.

---

# SECTION 3 — USER PERSONAS, ROLES AND PERMISSIONS

## 3.1 Identity model

One person has **one account and one verified identity**, used for both the sender and traveler roles [CONFIRMED, D-01]. Roles are capabilities unlocked on that account, not separate accounts.

| Capability | Unlocked when | Source |
|---|---|---|
| Browse, see prices, draft parcels and trips | Phone verified by OTP | [CONFIRMED] D-02 |
| Publish a parcel (sender) | KYC = VERIFIED, account ACTIVE, no blocking dues | [CONFIRMED] D-02, D-11a |
| Publish a train or bus trip (traveler) | KYC = VERIFIED, account ACTIVE, valid ticket uploaded for that trip | [CONFIRMED] D-02, D-08 |
| Publish a car trip | Above, plus driving licence, vehicle registration and insurance verified | [CONFIRMED] D-19 |
| Accept cash bookings on a trip | Traveler opted in, the trip's cash switch is on (defaults to the opt-in), ledger dues below `CFG-DUES-THROTTLE` | [CONFIRMED] D-21, PD-19 |
| Send offers on open parcels (MATCH-006, BOOK-008) | Has a PUBLISHED trip that matches the parcel; same eligibility as accepting | [CONFIRMED] PD-23 |
| Receive a payout | Payout beneficiary (bank or UPI) verified | [CONFIRMED] PRD v1.0 FR-PAY-06 |

## 3.2 Account lifecycle

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: OTP verified (first login)
  ACTIVE --> RESTRICTED: risk flag / dues hard block (PD-58) / reliability threshold / ops action
  RESTRICTED --> ACTIVE: every open restriction lifted (DUES lifts automatically)
  ACTIVE --> SUSPENDED: ops action (fraud, repeated faults)
  RESTRICTED --> SUSPENDED: ops action
  SUSPENDED --> ACTIVE: appeal upheld / senior admin reinstates
  SUSPENDED --> RESTRICTED: appeal upheld / senior admin reinstates, a restriction still open
  ACTIVE --> PENDING_DELETION: user requests deletion
  RESTRICTED --> PENDING_DELETION: user requests deletion
  PENDING_DELETION --> ACTIVE: user cancels deletion within grace period (RESTRICTED if a restriction is still open)
  PENDING_DELETION --> DELETED: no open obligations, grace period over
  DELETED --> [*]
```

- **RESTRICTED:** can log in, view history, pay dues and contact support. Cannot publish, request or accept bookings. [RECOMMENDED] A restriction has a reason [CONFIRMED, PD-58]: dues (`DUES`, automatic, PD-58), reliability (`RELIABILITY`, automatic, RATE-002), risk (`RISK`, FRAUD-001) or staff action (`STAFF`). The account stays RESTRICTED while any reason is open. A `DUES` restriction is lifted only by the system when the PD-58 triggers are no longer met; staff cannot lift it [CONFIRMED, PD-58].
- **SUSPENDED:** can log in only to view status, appeal and pay dues. Any active custody obligation is handled by the custody-resolution process (DISP-005). [CONFIRMED, PRD v1.0 WF-1] Exceptions, so that parcels and money already in motion can finish: delivery and return handovers and their photos (BR-41); for a parcel already in the user's custody, reporting loss or damage, reporting a traveler-caused miss and responding to a return plan (PD-52, PD-53); a missed-delivery choice for the user's own parcel (PD-51); adding a UPI or bank account to receive money owed (PD-07); and contacting support.
- **Account status and KYC status are separate fields** [CONFIRMED, BR-01].

## 3.3 Personas

### Sender — "Priya, 29, Indore"
Sends documents and gifts to family in Bhopal twice a month. Wants a confirmed booking quickly and proof the parcel arrived. Comfortable with UPI. Some senders (for example older users) have no UPI and pay cash [CONFIRMED, D-11a].

### Traveler — "Rahul, 34, travels Indore–Bhopal weekly by train"
Wants extra income without extra effort. Will not carry anything suspicious. Wants to know who the sender is and to be paid reliably.

### Traveler (car) — "Amit, 41, drives Indore–Ujjain on weekends"
Can stop at a fuel station on the way. Must never be asked to use the app while driving [CONFIRMED, D-19].

### Recipient — "Sunita, 55, Bhopal"
Not a GoParcel user. Receives a WhatsApp link, comes to the station, gives a code. May pay cash on delivery [CONFIRMED, D-11a].

### Operations agent — "Neha"
Reviews KYC exceptions, tickets, disputes and flagged deliveries.

### Finance operator — "Vikram"
Monitors payouts, refunds, ledger dues and reconciliation.

## 3.4 Roles

| Role | Description | Key responsibilities | Verification |
|---|---|---|---|
| Sender | Account holder sending a parcel | Accurate declaration, honest packing, payment, reaching the seat on time | Phone OTP; KYC before first publish |
| Traveler ("Travel Partner" in the product, PD-41) | Account holder carrying a parcel | Real trip, safe custody, being at the stated seat or point, honest handover | Phone OTP; KYC; ticket per trip; car documents for car trips; beneficiary before payout |
| Recipient | Scoped actor, no account | Collect at the seat or point, give the code, pay cash if COD | Single-delivery link plus a recipient OTP to their phone before the code is shown [CONFIRMED, PD-03, PD-12] |
| Support agent | GoParcel staff | Answer cases, view limited data, escalate | Staff login with OTP plus TOTP 2FA [CONFIRMED, PD-02] |
| Operations agent | GoParcel staff | KYC review, ticket review, dispute investigation, holds | As above |
| Finance operator | GoParcel staff | Refunds, payouts, reconciliation, ledger adjustments | As above |
| Senior administrator | GoParcel staff | Approve high-risk actions, appeals, configuration, role grants | As above; definition [TBD] (PRD v1.0 UD-06) |
| System | Background jobs | Timers, expiry, notifications, reconciliation | Service identity |

## 3.5 Role–permission matrix

Legend: ✅ allowed · 🔒 own records only · 👁 view only (masked) · ⚠ allowed with reason code and audit · ✋ needs second approver [RECOMMENDED] · — not allowed

| Action | Sender | Traveler | Recipient | Support | Ops | Finance | Senior admin |
|---|---|---|---|---|---|---|---|
| Create / edit draft parcel | 🔒 | 🔒 | — | — | — | — | — |
| Publish / withdraw parcel | 🔒 | 🔒 | — | — | — | — | — |
| Create / edit / cancel trip | — | 🔒 | — | — | ⚠ cancel only | — | ⚠ |
| Search trips for a parcel | 🔒 | 🔒 | — | 👁 | 👁 | — | 👁 |
| Request booking | 🔒 | 🔒 (as sender) | — | — | — | — | — |
| Accept / reject booking request | — | 🔒 | — | — | — | — | — |
| View matching open parcels; send / withdraw offer (PD-23) | — | 🔒 | — | — | 👁 | — | 👁 |
| Accept / decline an offer (PD-23) | 🔒 | 🔒 (as sender) | — | — | — | — | — |
| Cancel booking (pre-pickup) | 🔒 | 🔒 | — | ⚠ | ⚠ | — | ⚠ |
| View delivery details | 🔒 | 🔒 | 🔒 (via link) | 👁 | 👁 | 👁 | 👁 |
| Enter pickup / delivery / return code (either side, PD-11) | 🔒 (pickup, return) | 🔒 | 🔒 delivery (via link) | — | — | — | — |
| Regenerate handover codes | 🔒 counterparty after lockout and OTP | — | 🔒 (via link, after lockout and OTP) | — | ⚠ | — | ⚠ |
| Issue ops one-time delivery code (dual messaging outage, PD-29) | — | — | — | — | ⚠ | — | ⚠ |
| Reopen custody of a DELIVERED delivery (PD-28) | — | — | — | — | ✋ | — | ✋ |
| View evidence photos | 🔒 | 🔒 own handovers | 🔒 delivery photo | ⚠ investigation only | ⚠ | — | ⚠ |
| Export evidence (signed) | — | — | — | — | ⚠ | — | ⚠ |
| View support cases | — | — | — | ✅ | ✅ | — | ✅ |
| Raise dispute / claim | 🔒 | 🔒 | 🔒 (via link) | ⚠ on behalf | ⚠ | — | — |
| Missed-delivery choice (PD-51) | 🔒 | — | 🔒 (via link) | — | — | — | — |
| Report a traveler-caused miss (PD-52) | — | 🔒 | — | — | — | — | — |
| Set missed-handover fault to the traveler (PD-52) | — | — | — | — | ⚠ | — | ⚠ |
| Start a return plan (PD-53) | — | — | — | — | ⚠ | — | ⚠ |
| Accept / decline a return plan (PD-53) | — | 🔒 | — | — | — | — | — |
| Decide dispute | — | — | — | — | ⚠ | — | ⚠ |
| Decide appeal | — | — | — | — | — | — | ✋ (not the original decider) |
| KYC approve / reject (manual) | — | — | — | — | ⚠ | — | ⚠ |
| Ticket approve / reject / ask for a new upload | — | — | — | — | ⚠ | — | ⚠ |
| Route distance: accept fallback / override segment distance | — | — | — | — | ⚠ | — | ⚠ |
| Vehicle documents approve / reject (manual) | — | — | — | — | ⚠ | — | ⚠ |
| Restrict / suspend account | — | — | — | — | ⚠ | — | ⚠ |
| Reinstate suspended account | — | — | — | — | — | — | ✋ |
| Lift a restriction (`RELIABILITY`, `RISK`, `STAFF`; never `DUES`, PD-58) | — | — | — | — | ⚠ | — | ⚠ |
| Issue refund (outside automatic rules) | — | — | — | — | — | ⚠ | ✋ above `CFG-REFUND-2P-LIMIT` |
| Ledger adjustment | — | — | — | — | — | ✋ | ✋ |
| Resolve reconciliation item | — | — | — | — | — | ⚠ | — |
| Place / release payout hold | — | — | — | — | ⚠ | ⚠ | ⚠ |
| Change configuration values | — | — | — | — | — | — | ✋ |
| Pause via emergency switch (PD-40) | — | — | — | — | — | — | ⚠ |
| Resume via emergency switch (PD-40) | — | — | — | — | — | — | ✋ |
| Create staff accounts (no roles) | — | — | — | — | — | — | ⚠ |
| Grant staff roles | — | — | — | — | — | — | ✋ |
| View audit log | — | — | — | — | 👁 own area | 👁 finance | ✅ |

Rules for every staff action [CONFIRMED, PRD v1.0 BR-18, FR-ADM-08]:

1. Staff act only through defined commands. No direct state overwrite.
2. Every command passes through the same state-machine guards as user actions.
3. Every command records actor, reason code, free-text note, timestamp, before and after state.

---

# SECTION 4 — FUNCTIONAL REQUIREMENTS

## 4.0 Specification format

Each feature uses the same structure. Where a field does not apply it is omitted.

- **Header line:** ID · module · phase · status and decision references
- **Purpose and users**
- **Preconditions**
- **Inputs** (mandatory fields marked *)
- **Workflow** (user steps and system behaviour)
- **Business rules**
- **Validation**
- **Failures and edge cases**
- **Notifications**
- **Data and state changes**
- **Permissions**
- **Dependencies**
- **Acceptance criteria** (Given / When / Then)

Phase values: **A** = staff alpha, **P** = controlled pilot (MVP), **2** / **3** = later phases. Every MVP feature also runs in Stage A in simulation, even when its header lists only **P** (§12.1).

Module names follow the confirmed domain list (ARCH-10): Identity, Users, Travelers, KYC, Routes, Shipments, Booking, Matching, Pricing, Payments, Ledger, Tracking, Notifications, Courier, Disputes, Fraud, Operations, Admin. "Courier" is used here for **custody and handover** [RECOMMENDED; meaning to be confirmed, OQ-04].

## 4.1 Identity and authentication

### AUTH-001 — Request a login OTP
Identity · A, P · [CONFIRMED] PD-59, PRD v1.0 FR-AUTH-01/02

**Purpose:** let any person start sign-up or login with only a phone number. There are no passwords and no email login [CONFIRMED, PD-02]. Codes are sent only on WhatsApp [CONFIRMED, PD-59].

**Inputs:** mobile number* (Indian +91, 10 digits, starting 6–9); consent to terms and privacy notice* (first sign-up only).

**Workflow**
1. User enters a mobile number and taps "Send code".
2. System normalises the number to E.164 and validates the format.
3. System applies rate limits (per number, per device, per IP).
4. System creates an OTP challenge: 6 digits, hashed at rest, expiry `CFG-OTP-TTL`, max attempts `CFG-OTP-MAX-ATTEMPTS`.
5. System sends the code by WhatsApp authentication template. There is no SMS fallback [CONFIRMED, PD-59].
6. The screen shows "Code sent" and a resend timer (`CFG-OTP-RESEND-COOLDOWN`).

**Business rules**
- Known and unknown numbers receive the same response, so the endpoint cannot be used to check whether a number is registered [CONFIRMED, PRD v1.0 WF-1].
- A new challenge invalidates any older unused challenge for that number.
- Account recovery, phone change and payout-detail changes also use a WhatsApp code, always together with a selfie re-match (AUTH-004, KYC-004) [CONFIRMED, PD-59].

**Failures and edge cases**
- Rate limit hit: generic message "Too many attempts, try again in N minutes". No code sent.
- WhatsApp send fails: show "We could not send a code right now", log an incident metric; the user may resend after the cooldown.
- User has no WhatsApp on this number: the code cannot be delivered. The login screen says codes come on WhatsApp and links to support; there is no other channel [CONFIRMED, PD-59].
- Number reassigned to a new person (Indian carriers recycle numbers): handled at AUTH-004.

**Data:** `otp_challenge` (id, phone hash, channel, code hash, expires_at, attempts, consumed_at, ip, device fingerprint).

**Dependencies:** WhatsApp Business Platform through Meta's WhatsApp Cloud API (INT-01).

**Acceptance criteria**
- Given a valid number, when the user requests a code, then exactly one active challenge exists and a code is sent on WhatsApp.
- Given WhatsApp delivery fails, when the provider reports failure, then the failure is recorded on the challenge, no SMS is sent, and the user can resend after `CFG-OTP-RESEND-COOLDOWN`.
- Given `CFG-OTP-RATE-LIMIT` requests in the window, when another is made, then no code is sent and the same generic message is shown.
- Given a registered and an unregistered number, when each requests a code, then the HTTP response body and timing class are identical.

### AUTH-002 — Verify OTP, create account or log in
Identity · A, P · [CONFIRMED] PRD v1.0 FR-AUTH-03/04/05

**Inputs:** challenge ID*, 6-digit code*.

**Workflow**
1. User enters the code.
2. System checks expiry, attempt count and hash, using a single atomic update so two concurrent submissions cannot both succeed [CONFIRMED, PRD v1.0 WF-1 rule].
3. On success, the challenge is consumed. If no account exists for the number, the system creates one (status ACTIVE, KYC NOT_STARTED) and records consent version and time.
4. System creates a session (AUTH-003) and routes the user: new user → short profile step (USER-001); existing user → home.

**Failures and edge cases**
- Wrong code: attempts +1, message shows remaining attempts. At the limit, the challenge is locked; user must request a new code.
- Expired code: "Code expired, request a new one".
- Suspended account: login succeeds only into the restricted view (status, appeal, dues, support).
- Account in PENDING_DELETION: login offers "Cancel deletion".

**Acceptance criteria**
- Given two simultaneous correct submissions, when both are processed, then exactly one session is created and the other receives "code already used".
- Given an expired challenge, when the correct code is entered, then authentication fails.
- Given a first-time number, when verification succeeds, then one account is created with consent version recorded.

### AUTH-003 — Sessions and logout
Identity · A, P · [CONFIRMED] PRD v1.0 FR-AUTH-05/06

- Short-lived access token plus rotating refresh token in an HttpOnly, Secure, SameSite cookie [RECOMMENDED].
- Idle timeout `CFG-SESSION-IDLE`; absolute lifetime `CFG-SESSION-MAX`.
- "Log out" revokes the current session. "Log out of all devices" revokes all sessions.
- Suspension, phone change and recovery revoke all sessions.
- Refresh-token reuse is treated as theft: revoke the session family and raise a risk flag (FRAUD-001).

**Acceptance criteria**
- Given a revoked session, when any API call is made with it, then the call returns 401.
- Given a refresh token used twice, when the second use occurs, then all sessions in that family are revoked.

### AUTH-004 — Account recovery and phone-number change
Identity · P · [CONFIRMED] PD-13, PD-42; policies §2

**Purpose:** protect accounts when a user loses a number, or when a recycled number reaches a new person.

**Workflow (lost number, new number)**
1. User chooses "I changed my number" and enters the new number.
2. WhatsApp OTP to the new number [CONFIRMED, PD-59].
3. Fresh selfie liveness, matched to the KYC photo on file.
4. On match, the phone number is changed, all sessions revoked, payouts held for `CFG-PAYOUT-HOLD-AFTER-PHONE-CHANGE`.
5. No KYC on file: route to support for manual review (SUP-001).

**Recycled number** [CONFIRMED, PD-13, PD-42]:
- If a login comes from a number whose account was inactive for longer than `CFG-RECYCLED-NUMBER-DAYS` (90) and the account has a KYC face reference, the OTP alone is not enough: a selfie liveness check is matched against the KYC reference. If it does not match, there is no access to the old account; a support case is opened and ops may offer a fresh account.
- If the inactive account **never completed KYC**, login by OTP is allowed, but its personal profile fields, saved recipients and drafts are cleared first. Such an account has never had payouts.

**Payout-account change:** requires a WhatsApp OTP **and** a selfie re-match (PD-59), then starts the payout hold `CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE` [CONFIRMED, PD-13].

**Acceptance criteria**
- Given a failed selfie match, when recovery is attempted, then the phone number is not changed and a support case is created.
- Given a successful phone change, then all sessions are revoked and the payout hold is applied.
- Given an account without KYC inactive for more than 90 days, when someone logs in by OTP, then the profile fields, saved recipients and drafts are cleared before the home screen is shown.

### AUTH-005 — Restriction and suspension
Identity / Operations · A, P · [CONFIRMED] PRD v1.0 FR-AUTH-08, FR-ADM-05

- Triggers: ops command with reason code; automatic dues hard block across both roles (PAY-009, PD-58), lifted automatically when the dues triggers are no longer met; reliability threshold (RATE-002); risk rules (FRAUD-001).
- Effects per §3.2. When a user becomes RESTRICTED or SUSPENDED, or KYC becomes REVERIFY_REQUIRED [CONFIRMED, PD-26]:
  - their PUBLISHED trips move to **WITHDRAWN** (no new requests or offers; live bookings continue under ops);
  - their OPEN parcels return to DRAFT;
  - their REQUESTED, OFFERED and ACCEPTED_AWAITING_PAYMENT bookings move to CANCELLED_BY_SYSTEM with reason `ACCOUNT_RESTRICTED`;
  - **CONFIRMED and IN_FULFILMENT bookings are never cancelled automatically.** Each is routed to ops for custody resolution (DISP-005) — except when the restriction is for unpaid dues (`DUES`): live bookings then continue without ops routing (v2.18, custody specification OP-4).
- **Pickup is blocked** for a traveler who is not ACTIVE with KYC VERIFIED, and for a SUSPENDED sender (`PICKUP_BLOCKED_ACCOUNT`); ops resolves the booking. **Delivery and return handovers are never blocked by account status**, so a parcel in transit can always reach its recipient or sender (BR-41).
- On reinstatement before departure, a WITHDRAWN trip may return to PUBLISHED.
- User is notified with the reason category and how to appeal (DISP-004).

**Acceptance criteria**
- Given a suspended traveler with a confirmed, not-yet-picked-up booking, when suspension is applied, then the booking is flagged to ops and the sender is notified, and the booking is not auto-cancelled without an ops decision.
- Given a suspended user, when they try to publish or accept, then the action fails with `ACCOUNT_SUSPENDED`.
- Given a restricted user, when they try to publish, request, offer or accept, then the action fails with `ACCOUNT_RESTRICTED` and the response lists the open restriction reasons (PD-58).
- Given a suspended traveler with a CONFIRMED booking, when they submit the pickup code, then it fails with `PICKUP_BLOCKED_ACCOUNT`.
- Given a suspended traveler holding a parcel IN_TRANSIT, when the delivery code is verified, then the delivery becomes DELIVERED.
- Given a traveler with an ACCEPTED_AWAITING_PAYMENT booking, when they are restricted, then the booking becomes CANCELLED_BY_SYSTEM (`ACCOUNT_RESTRICTED`) and any later payment capture is refunded automatically.

### AUTH-006 — Account deletion
Identity / Privacy · P · [CONFIRMED] PRD v1.0 FR-AUTH-09

1. User requests deletion and confirms by OTP.
2. System checks blockers: active bookings, open disputes, unpaid dues, ledger balance owed to the user, legal hold. Any blocker → explain and block until resolved.
3. Account moves to PENDING_DELETION for `CFG-DELETION-GRACE-DAYS`. During the grace period the user can still log in, with limited access: privacy settings, **Cancel deletion** and log-out only.
4. **Cancel deletion:** before the grace period ends, the user may cancel. The account returns to ACTIVE, or to RESTRICTED if a restriction is still open (§3.2). Cancelling when the account is not pending deletion fails with `DELETION_NOT_PENDING`.
5. After the grace period: personal data is deleted or anonymised; records required by law (financial, tax, KYC references, evidence under legal hold) are retained for their retention periods (PRIV-003).

**Acceptance criteria**
- Given unpaid dues, when deletion is requested, then deletion is blocked with the amount shown.
- Given the grace period passes with no blockers, then the profile is anonymised and the phone number is released.
- Given an account in PENDING_DELETION within the grace period, when the user logs in and taps "Cancel deletion", then the account returns to ACTIVE (or RESTRICTED if a restriction is open) and is not deleted.

## 4.2 User profiles

### USER-001 — Profile
Users · A, P · [CONFIRMED] D-01; fields [RECOMMENDED]

| Field | Mandatory | Rule |
|---|---|---|
| Display first name | * | 2–40 chars; replaced by KYC first name after KYC |
| Legal name | Set by KYC | Read-only to user; used for ticket and licence matching |
| Profile photo | Optional before KYC | After KYC, the KYC selfie is used for internal matching only, never shown publicly |
| Preferred language | * | English or Hindi [PROPOSED] |
| Email | Optional | For receipts; verified by link |
| Emergency contact | Optional; required before first real handover [PROPOSED, policies §11] | Name and phone |
| WhatsApp notifications opt-in | * | Required for WhatsApp messages (USER-002) |

What others see: first name, last-name initial, "KYC verified" badge, rating and completed-delivery count [CONFIRMED, policies §11].

Pilot note (access specification OP-19): there is no profile photo in the pilot. Email is stored unverified (no "verified by link" step) until an email channel is decided by a new PD; the pilot's channels are WhatsApp and on-screen notifications (PD-59).

### USER-002 — Notification preferences and consent
Users / Notifications · A, P · [CONFIRMED] D-03, D-13

- WhatsApp opt-in captured explicitly and stored with time and text version.
- Transactional notifications cannot be switched off (booking, payment, handover, dispute). Marketing messages are off by default.
- Opt-out of WhatsApp switches transactional messages to on-screen notifications only. OTP codes the user requests are still sent on WhatsApp [CONFIRMED, PD-59].

### USER-003 — Role dashboard switching
Users · A, P · [RECOMMENDED]

A single account shows "Send" and "Travel" tabs. The traveler tab shows onboarding steps until the traveler capabilities in §3.1 are unlocked.

## 4.3 KYC and traveler onboarding

### KYC-001 — Identity verification (one-time, both roles)
KYC · A (stub), P (real) · [CONFIRMED] D-01, D-02; method [PROPOSED, subject to counsel]

**Trigger:** the first time a user tries to publish a parcel or a trip [CONFIRMED, D-02].

**Methods**
1. Aadhaar through an approved route: DigiLocker, or Aadhaar offline e-KYC (XML or QR).
2. Alternatives that must also be accepted: driving licence, voter ID, passport [PROPOSED; counsel to confirm the exact rule].
3. Selfie liveness check matched to the ID photo [PROPOSED].

**Workflow**
1. User sees why KYC is needed and what is stored.
2. User picks a method and completes it through the KYC provider (INT-03).
3. User takes a selfie in the in-page camera with a liveness check.
4. Provider returns result. System stores: legal name, date of birth, document type, last four digits of the document number, provider reference, face-match score, outcome.
5. Outcome:
   - Auto-pass (all checks pass, name readable, age ≥ `CFG-MIN-AGE`) → KYC VERIFIED.
   - Inconclusive → IN_REVIEW, goes to the ops queue (KYC-002).
   - Fail → REJECTED with reason category; user may retry up to `CFG-KYC-MAX-RETRIES`.
6. The original action (publish) resumes automatically on VERIFIED.

**Business rules**
- The full Aadhaar number is never stored [PROPOSED, policies §2].
- One verified identity per person: the same document reference on two accounts raises a duplicate-identity flag (FRAUD-001) and blocks the second account's KYC.
- Minimum age `CFG-MIN-AGE` [PROPOSED 18; counsel].
- Stage A uses a manual stub; the real provider is required for Stage P [CONFIRMED, PRD v1.0 WF-2].

**Failures:** provider down → "Verification is temporarily unavailable, we will notify you"; the attempt is queued and retried; user can keep drafting.

**KYC states:** NOT_STARTED → PENDING → (VERIFIED | IN_REVIEW | REJECTED); VERIFIED → REVERIFY_REQUIRED (KYC-003).

**Acceptance criteria**
- Given a user with KYC NOT_STARTED, when they tap Publish, then they are routed into KYC and their draft is preserved.
- Given a document reference already linked to another verified account, when KYC completes, then the result is IN_REVIEW with a duplicate flag.
- Given KYC completes, then no full Aadhaar number exists anywhere in storage or logs.

### KYC-002 — Manual KYC review
KYC / Operations · A, P · [CONFIRMED] PRD v1.0 FR-VER-05

Ops queue showing provider result, face-match score, document images (where the provider returns them), and duplicate flags. Ops action: approve, reject (reason code), request resubmission. Decisions audited. SLA `CFG-KYC-REVIEW-SLA` [PROPOSED].

*Note (v2.12, backoffice specification OP-10):* a reject counts one retry; a reject for duplicate identity or suspected fraud uses every retry (no self-service retry; support handles it). A request for resubmission returns the record to REJECTED (`RESUBMISSION_REQUESTED`) without counting a retry, so the user can start a new verification at once.

### KYC-003 — Re-verification
KYC · P · [RECOMMENDED]

Triggers: risk flag, document expiry where known, ops request. A phone change confirmed by selfie re-match (AUTH-004) counts as re-verification and does not trigger this [CONFIRMED, PD-45]. Sets REVERIFY_REQUIRED; publishing and accepting are blocked until VERIFIED again. Existing confirmed bookings are not cancelled automatically; ops decides.

### KYC-004 — Payout beneficiary verification
KYC / Payments · P · [CONFIRMED] PRD v1.0 FR-PAY-06

Bank account (IFSC + number) or UPI ID. Verified through the payment provider's account-validation service (penny-drop or equivalent) [RECOMMENDED]. The account holder name must reasonably match the KYC legal name; mismatch → ops review. Changing the beneficiary requires a WhatsApp OTP **and** a selfie re-match (PD-59), and starts a payout hold `CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE` [CONFIRMED, PD-13]. Adding a first account (none verified before) starts no hold [CONFIRMED, PD-56].

- **Senders** add a validated UPI ID or bank account only when they need to receive a cash-booking refund or compensation; until they do, the claim waits as "awaiting account" [CONFIRMED, PD-07].
- **PAN collection** and tax withholding on traveler payouts are decided by the CA under TDS rules; the product supports both through `CFG-TDS-ENABLED` (off until the CA advises) [TBD, CA].

### KYC-005 — Car traveler documents
KYC / Travelers · P · [CONFIRMED] D-19

Driving licence, vehicle registration certificate and valid motor insurance, checked once during car onboarding. Licence name must match KYC legal name. Insurance expiry date stored; a car trip cannot be published after expiry. Verification by provider where available, otherwise manual review.

*Note (v2.11, network specification OP-13):* the insurance must be valid on every date of the trip (expiry date ≥ the India-time date of the last arrival). The vehicle state `EXPIRED` is not set by a job in the pilot: the publish check reads the expiry date directly, and uploading a new insurance document (reviewed again) replaces it.

**Acceptance criteria**
- Given expired insurance, when a car trip is published with a departure after the expiry date, then publishing fails with `VEHICLE_INSURANCE_EXPIRED`.

## 4.4 Trips and routes

### TRIP-001 — Create a trip
Routes / Travelers · A, P · [CONFIRMED] D-06, D-06a, D-08, D-09, D-19

**Preconditions:** account ACTIVE; KYC VERIFIED to publish (draft allowed earlier); for car, KYC-005 complete.

**Inputs**

| Field | Mandatory | Validation |
|---|---|---|
| Transport mode* | * | Train, bus or car at launch. Bike and air not selectable [CONFIRMED, D-06a] |
| Origin stop* | * | From the station / city master list (ROUTE-001) |
| Intermediate stops | Optional, ordered | From the master list; no duplicates; order must follow travel direction |
| Destination stop* | * | From the master list; differs from origin |
| Departure date and time* | * | Future; at least `CFG-TRIP-MIN-LEAD` ahead |
| Expected arrival time at each stop* | * | Increasing order; train: pre-filled from schedule data (INT-06), including each stop's halt time and distance |
| Planned halt or wait at each stop (bus, car)* | * | Minutes the vehicle waits at the stop; bus may be 0; a car meeting point needs at least `CFG-SHORT-HALT-WARN-MINUTES`. Departure from the stop = arrival + halt. This defines every handover's sync deadline (HAND-004) |
| Train number* (train) | * | Valid format; used for running status |
| Coach and seat* (train, bus) | * | Coach code (e.g. S4, B2, GEN) and seat/berth. GEN coach: position description instead of seat [CONFIRMED, D-07] |
| Ticket proof* (train, bus) | * | Upload of the ticket (image or PDF). Camera or file upload allowed for tickets; the camera-only rule (D-16) applies to evidence photos only |
| PNR* (train) | * | 10 digits; stored encrypted, **never shown to anyone except ops** [CONFIRMED, D-07] |
| Vehicle (car) | * | Selected from verified vehicles |
| Meeting point per stop (car)* | * | Chosen from public meeting points near the stop (ROUTE-002), or a home address if both parties later agree [CONFIRMED, D-19] |
| Capacity* | * | Number of S, M, L slots and total weight cap for the **whole trip** (a slot freed at an intermediate stop is not reused in the pilot) [CONFIRMED, PD-18]; limited by `CFG-MODE-SIZE-CLASSES` and `CFG-MODE-WEIGHT-CAP` [values TBD] |
| Accept cash bookings on this trip | * | Yes/No switch, defaulting to the traveler's cash opt-in; only available when the traveler has opted in [CONFIRMED, PD-19] |

**Workflow**
1. Traveler fills the form; drafts are autosaved.
2. On Publish, the system validates fields, KYC, vehicle documents (car), ticket presence (train, bus) and the switches: `SWITCH-MODE-<mode>` for the trip's mode, and `SWITCH-TRAVELER-ONBOARDING` for a traveler who has never had a PUBLISHED trip. Either switch off → `SERVICE_PAUSED` (PD-40).
3. The system calculates the **route distance** of every stop from the trip's origin [CONFIRMED, PD-37]: train → railway schedule distance (INT-06); bus and car → road distance between consecutive stops from the routing provider (INT-07). If a distance cannot be calculated, the ops-maintained city-pair distance is used and the trip is flagged for ops review.
4. Ticket verification runs (TRIP-002). Trip status → PENDING_VERIFICATION, then PUBLISHED when verified.
5. Published trips become matchable (MATCH-001), and senders with matching OPEN parcels are alerted (MATCH-005).

**Business rules**
- **Every stop where the vehicle is scheduled to stop** between origin and destination is a valid pickup or delivery stop, whatever the halt time [CONFIRMED, PD-24]. A station the train passes without stopping is never a stop. The halt time is stored and shown; a halt below `CFG-SHORT-HALT-WARN-MINUTES` is marked "short halt" (MATCH-001, BOOK-001).
- The ticket name must match the KYC legal name where the ticket shows a name [CONFIRMED, policies §3].
- One traveler cannot have two trips in PENDING_VERIFICATION, PUBLISHED, WITHDRAWN or IN_PROGRESS whose scheduled times overlap (`TRIP_OVERLAP`).

**Failures:** ticket unreadable → manual review; departure too soon → `TRIP_TOO_SOON`; capacity above mode cap → field error.

**Acceptance criteria**
- Given a bus trip with no ticket uploaded, when Publish is tapped, then publishing fails with `TICKET_REQUIRED`.
- Given a train trip, when it is published, then the PNR is not returned by any sender- or recipient-facing API.
- Given a car trip, when a meeting point is not selected for a stop, then that stop cannot be used for pickup or delivery.

### TRIP-002 — Ticket verification
Routes / Operations · A (manual), P · [PROPOSED] policies §3

- Pilot: OCR extracts name, date, train/bus number, origin, destination; the system compares with the trip and KYC name. Clear match → verified. Any mismatch or low confidence → ops queue.
- Third-party PNR lookup only after its reliability and terms are vetted [TBD, INT-06].
- Ops can approve, reject (reason) or ask for a new upload.
- Rejected trip → traveler notified; trip returns to DRAFT.

### TRIP-003 — Edit a trip
Routes · A, P · [RECOMMENDED]

Trip-edit rules [CONFIRMED, PD-16]:
- **No live booking** (none ACCEPTED_AWAITING_PAYMENT, CONFIRMED or IN_FULFILMENT): all fields editable; edits re-run validation, route distance and ticket verification if ticket-related fields change. A **material** edit (stops, times, seat, or capacity reduced below what is reserved) system-cancels the affected REQUESTED and OFFERED bookings (CANCELLED_BY_SYSTEM, reason `TRIP_CHANGED`) and notifies the senders. Harmless edits (for example adding capacity) leave them in place.
- **After any booking is accepted or confirmed:** only delay updates (TRIP-005) and capacity increases are allowed. Changing stops, seat or times, or reducing capacity below what is reserved, requires cancelling the trip (TRIP-004) or contacting support.

### TRIP-004 — Cancel a trip
Routes / Booking · A, P · [CONFIRMED] policies §9 (traveler cancellation)

1. Traveler taps Cancel trip and selects a reason.
2. System lists affected bookings. ACCEPTED_AWAITING_PAYMENT and CONFIRMED bookings → each becomes a traveler cancellation (BOOK-006): full refund to sender, reliability mark, rating impact [CONFIRMED, product-owner edit "degrade profile rating"]. REQUESTED and OFFERED bookings → CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`).
3. Affected shipments return to OPEN and are re-matched (MATCH-004).
4. **Cancelled by ops** (§3.5): every affected booking → CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`), full refund (online) or nothing owed (cash); a reliability mark only if ops records traveler fault [CONFIRMED, PD-48].
5. After pickup, a trip cannot be cancelled in-app. The traveler must contact support; ops runs custody resolution (DISP-005).

### TRIP-005 — Delay update
Routes / Tracking · A, P · [CONFIRMED] policies §9 (delay row)

- Traveler reports a delay (new departure or arrival estimate). Train running status may also update estimates automatically (HAND-002).
- If the new estimate breaks a booking's delivery window, the sender may cancel with a full refund **before pickup**; no reliability mark if the delay is outside the traveler's control (traveler selects a reason; ops may review).
- After pickup, the delivery continues; the recipient is notified of the new estimate.

### TRIP-006 — Trip lifecycle and completion
Routes · A, P · [CONFIRMED] PRD v1.0 FR-JRN-05/08, BR-11

States: DRAFT → PENDING_VERIFICATION → PUBLISHED → IN_PROGRESS (first departure time passed) → COMPLETED; DRAFT/PENDING_VERIFICATION/PUBLISHED → CANCELLED; PUBLISHED with no bookings past departure → EXPIRED; PUBLISHED → PENDING_VERIFICATION after a ticket-related edit with no live booking (TRIP-003; a new ticket upload is required and the trip is not matchable meanwhile); PENDING_VERIFICATION past first departure (ticket not reviewed in time) → EXPIRED [v2.10, network specification OP-8, OP-9]; PUBLISHED → **WITHDRAWN** when the traveler is restricted, suspended or must re-verify KYC (AUTH-005) — no new requests or offers, live bookings continue under ops; WITHDRAWN → PUBLISHED on reinstatement before departure; WITHDRAWN → IN_PROGRESS / COMPLETED / EXPIRED by the same time rules [CONFIRMED, PD-26].

- A trip is COMPLETED only when every linked delivery is terminal (DELIVERED, RETURNED, LOST, ABANDONED, CANCELLED).
- A timer never marks a delivery complete. If a trip passes its final arrival time + `CFG-TRIP-OVERDUE-GRACE` with an undelivered parcel, the system escalates to ops; it does not complete anything [CONFIRMED, PRD v1.0 WF-4].

### ROUTE-001 — Station and city master list
Routes / Admin · A, P · [RECOMMENDED]

Admin-maintained list of railway stations (with station codes), bus stands and cities, each with coordinates (PostGIS point) and city. Used for trip stops and parcel origin/destination cities (PD-14). Also holds the ops-maintained **city-pair distance** used for the parcel draft's estimated price and as the fallback route distance (PD-37). Initial data for pilot cities loaded by ops as seed data (PD-04); source of station data [TBD].

### ROUTE-002 — Public meeting points (car)
Routes / Admin · P · [CONFIRMED] D-19; list management [RECOMMENDED]

Admin-curated list of public, well-lit points per city (fuel stations, bus stands, landmarks) with coordinates. Travelers choose from this list. Home addresses only if both parties agree in the booking (HAND-001).

## 4.5 Shipments

### SHIP-001 — Create a parcel (draft)
Shipments · A, P · [CONFIRMED] D-06, D-20, policies §4

**Inputs**

| Field | Mandatory | Validation |
|---|---|---|
| Origin city* | * | City from the master list (ROUTE-001). The exact pickup station or meeting point comes from the trip the sender books [CONFIRMED, PD-14] |
| Destination city* | * | City from the master list; differs from origin. The exact delivery stop comes from the trip [CONFIRMED, PD-14] |
| Size class* | * | S, M or L; dimensions shown per class (`CFG-SIZE-DIMENSIONS`, TBD) |
| Weight (kg)* | * | > 0 and ≤ the class limit |
| Contents category* | * | From the category list; prohibited categories are not selectable (SHIP-002) |
| Contents description* | * | 5–200 chars |
| Declared value (₹)* | * | 1 to `CFG-DECLARED-VALUE-CAP` (₹5,000 pilot) [CONFIRMED, D-20] |
| Fragile | * | Yes/No. Fragile items are carried at sender's risk unless declared and accepted [CONFIRMED, policies §10] |
| Delivery window* | * | Earliest and latest acceptable delivery date-time |
| Recipient name* | * | 2–60 chars |
| Recipient mobile* | * | Valid Indian mobile. May be the sender's own number: sending a parcel to yourself in another city is allowed [RECOMMENDED] |
| Recipient consent confirmation* | * | Checkbox: "The recipient agreed to share their name and number" (pre-ticked and hidden when the recipient is the sender) [CONFIRMED, policies §4] |
| Preferred payment method | * | Online, cash at pickup, cash on delivery (PAY-001/003/004) |
| Parcel photo | At packing time | Taken during the packing sequence (HAND-003), not at draft time |

**Workflow:** autosave as DRAFT; user can leave and return. An **estimated price** is shown as soon as origin city, destination city and size are filled, calculated from the city-pair distance; the final price is shown per trip in the match results, because it depends on that trip's route distance (PRICE-001, PD-37).

**Edge cases:** abandoned drafts kept `CFG-DRAFT-RETENTION-DAYS` then deleted; a draft cannot be edited while its publish request is being processed.

### SHIP-002 — Eligibility check and content declaration
Shipments · A, P · [CONFIRMED] PRD v1.0 FR-SHP-04, policies §4

- The platform checks category, size, weight and declared-value cap. **It cannot verify what is inside** [CONFIRMED, policies §4].
- Prohibited categories [PROPOSED baseline; final list needs product owner and counsel]: narcotics and illegal substances; weapons, ammunition, explosives; flammable, corrosive or hazardous materials; cash, currency, cheques, negotiable instruments; jewellery, precious metals and stones; alcohol and tobacco; prescription medicines; live animals and plants; perishable food (pilot); anything above the value cap.
- The KYC-verified sender signs a content declaration (checkbox plus typed name, stored with timestamp and text version).

**Acceptance criteria**
- Given declared value ₹5,001, when publishing, then it fails with `DECLARED_VALUE_ABOVE_CAP`.
- Given a declaration not signed, then publishing fails.

### SHIP-003 — Publish a parcel
Shipments · A, P · [CONFIRMED] PRD v1.0 FR-SHP-05

Preconditions: KYC VERIFIED, account ACTIVE, no sender dues blocking (PAY-010), SHIP-002 passed, `SWITCH-NEW-BOOKINGS` and `SWITCH-CITY-PAIR` for the parcel's cities on (PD-40; otherwise `SERVICE_PAUSED`). State DRAFT → OPEN. The sender is taken to matching results (MATCH-001), and travelers with matching PUBLISHED trips are alerted (MATCH-005).

### SHIP-004 — Withdraw or edit a published parcel
Shipments · A, P · [CONFIRMED] PRD v1.0 FR-SHP-06/07

- An OPEN parcel is never edited directly.
- Withdraw is allowed while no booking is ACCEPTED_AWAITING_PAYMENT or CONFIRMED (a "live booking"). Withdrawal system-cancels pending REQUESTED and OFFERED bookings and returns the parcel to DRAFT. After editing, it must pass SHIP-002 again to republish.
- With a live booking, the sender must cancel the booking first (BOOK-005).

### SHIP-005 — Parcel expiry
Shipments · A, P · [RECOMMENDED]

An OPEN parcel whose delivery window's latest time passes without a confirmed booking moves to EXPIRED; pending REQUESTED and OFFERED bookings are system-cancelled; the sender is notified and can duplicate it as a new draft.

### SHIP-006 — Parcel lifecycle

States: DRAFT → OPEN → LOCKED (a request or offer was accepted; awaiting payment or confirmed) → IN_DELIVERY (picked up) → CLOSED (delivery terminal: DELIVERED, RETURNED, LOST or ABANDONED). OPEN → DRAFT (withdraw, or owner restricted). OPEN → EXPIRED. DRAFT/OPEN → CANCELLED. LOCKED → OPEN (payment window missed, or booking cancelled before pickup, including a mismatch decline). CLOSED → IN_DELIVERY only when ops reopens custody of a DELIVERED delivery (PD-28). [CONFIRMED, PD-17, PD-28, PD-43]

Shipment state is separate from booking, payment, trip and delivery state [CONFIRMED, BR-04].

## 4.6 Matching

### MATCH-001 — Find matching trips for a parcel
Matching · A, P · [CONFIRMED] D-09, PD-10, PD-14, PD-18, PD-19, PD-24, PD-25, PD-37, PRD v1.0 FR-MCH-01..07

Matching is **city-level** [CONFIRMED, PD-14]. Every station, bus stand and meeting point belongs to a city. A trip matches a parcel through a **pickup stop A** in the parcel's origin city and a **delivery stop B** in its destination city when **all** of these hold:

1. A comes before B on the trip [CONFIRMED, D-09]. If a trip has several stops in one city, each stop pair is a separate result.
2. A and B are stops where the vehicle is scheduled to stop. **There is no minimum halt** [CONFIRMED, PD-24].
3. The trip's expected arrival at B (latest estimate where one exists, otherwise the schedule) falls inside the parcel's delivery window.
4. The trip's departure from A is at least `CFG-BOOKING-CUTOFF` in the future [PROPOSED 2 h]; for ONLINE parcels at least `CFG-BOOKING-CUTOFF` + `CFG-PAY-WINDOW`, because a booking accepted later could not be paid before the cutoff (BR-26) [CONFIRMED, marketplace specification OP-16].
5. The trip has a free **whole-trip** slot of the parcel's size class and remaining trip weight ≥ parcel weight [CONFIRMED, PD-18].
6. The mode allows the parcel's size class.
7. The traveler is KYC VERIFIED, ACTIVE and not the sender.
8. For cash parcels: the traveler has opted in, the trip's cash switch is on, and the traveler's dues are below `CFG-DUES-THROTTLE` [CONFIRMED, PD-19, D-21].
9. **Custody-cap headroom:** the declared value of the traveler's bookings in ACCEPTED_AWAITING_PAYMENT, CONFIRMED and IN_FULFILMENT plus this parcel's declared value is within the traveler's `CFG-TRAVELER-CUSTODY-VALUE-CAP` tier [CONFIRMED, PD-10, PD-25].
10. The traveler earning at this trip's price is ≥ `CFG-MIN-TRAVELER-EARNING`.
11. The trip is PUBLISHED, and no emergency switch blocks it (`SWITCH-NEW-BOOKINGS`, `SWITCH-MODE-*` for its mode, `SWITCH-PAY-*` for the parcel's payment method, `SWITCH-CITY-PAIR` for the parcel's cities) [CONFIRMED, PD-40].

**Price per result:** each result carries its own price, calculated from the distance along that trip's route between A and B (PRICE-001, PD-37).

Results show: traveler first name + initial, KYC badge, rating, completed deliveries, mode, the concrete pickup and delivery stops, departure and arrival times at those stops, the halt time at each (with a **"short halt"** warning when below `CFG-SHORT-HALT-WARN-MINUTES`, PD-24), price, and estimated delivery time. **Never shown:** PNR, seat, phone, full name [CONFIRMED, policies §11].

**Acceptance criteria**
- Given a trip whose only stop in the origin city has a 2-minute halt, when the sender searches, then the trip is shown with a "short halt" warning.
- Given two trips with different route distances between the same two cities, when the sender searches, then each result shows the price for its own route distance.
- Given a traveler whose custody headroom is below the parcel's declared value, then the trip is not shown.

**Performance:** see NFR-PERF-02.

### MATCH-002 — Ranking
Matching · A, P · ranking formula [RECOMMENDED]; sort options [CONFIRMED] PD-50

Default order: earliest arrival within the window; ties broken by reliability score, then rating, then earliest published. The sender can re-sort by earliest arrival, Travel Partner rating or **price (lowest first)** [CONFIRMED, PD-50]; prices differ per trip because they follow the route distance (PD-37). No paid placement.

### MATCH-003 — No match
Matching · A, P · [RECOMMENDED]

Show "No Travel Partners on this route yet", explain that the parcel stays open and they will be alerted when a matching trip is published (MATCH-005), and offer editing the delivery window.

### MATCH-004 — Re-matching after cancellation
Matching · A, P · [RECOMMENDED]

When a booking is cancelled before pickup, the parcel returns to OPEN, the sender is notified and shown fresh results immediately.

### MATCH-005 — Match alerts in both directions
Matching / Notifications · A, P · [CONFIRMED] PD-23

- **Sender alert:** when a trip is published, or a published trip gains capacity, every sender with a matching OPEN parcel (MATCH-001 rules) is alerted: "A new trip matches your parcel".
- **Traveler alert:** when a parcel is published, every traveler with a matching PUBLISHED trip is alerted: "A new parcel matches your trip".
- Each user receives at most `CFG-MATCH-ALERT-MAX-PER-DAY` match alerts per day; further matches still appear in the app.
- Alerts follow NOTIF-001 channel rules and never contain recipient details or handover codes.

**Acceptance criteria**
- Given an OPEN parcel from Indore to Bhopal, when a matching trip is published, then its sender receives one alert.
- Given a user who already received `CFG-MATCH-ALERT-MAX-PER-DAY` alerts today, when another match occurs, then no message is sent and the match is visible in the app.

### MATCH-006 — Traveler view of matching open parcels
Matching · A, P · [CONFIRMED] PD-23

- A traveler sees the OPEN parcels that match each of their PUBLISHED trips (same MATCH-001 rules, applied from the trip's side).
- Each parcel shows: size class, weight, contents category and description, origin and destination cities, the concrete stops on this trip, delivery window, declared-value band (≤ ₹1,000, ₹1,001–2,500 or ₹2,501–5,000 [PROPOSED]; the exact value is shown on the booking, BOOK-002) [CONFIRMED, marketplace specification OP-12], fragile flag, payment method, short-halt warning if any, the sender's first name + initial, KYC badge and rating, and **"You earn ₹X"** for this trip.
- **Never shown:** the sender's full name or phone, the recipient's name or phone.
- From this view the traveler may send an offer (BOOK-008).

## 4.7 Pricing

### PRICE-001 — Calculate price quote
Pricing · A, P · [CONFIRMED] D-04, PRD v1.0 FR-PAY-01

- Server-side only. Inputs: size class; **route distance** = the distance along the trip's route between the pickup stop and the delivery stop, mapped to `CFG-DISTANCE-BANDS` [CONFIRMED, PD-37]; payment method (cash rounding).
- Route distance source: stop distances calculated when the trip is published (TRIP-001): railway schedule distance for trains, routing-provider road distance for bus and car, ops-maintained city-pair distance as fallback (trip flagged for review).
- A quote belongs to one **(parcel, trip, pickup stop, delivery stop, payment method)**. The same parcel can have different prices on different trips.
- The parcel draft shows an **estimated price** from the city-pair distance (SHIP-001); it is never used for a booking.
- Formula: `price = PRICE_TABLE[size_class][distance_band]` [CONFIRMED structure; table values TBD].
- Cash methods: price rounded up to the nearest ₹10 [PROPOSED, policies §6].
- Quote record: id, inputs (including route distance and its source), price, commission, GST on commission, traveler earning, config versions, valid until `CFG-QUOTE-TTL`.

### PRICE-002 — Commission and traveler earning
Pricing / Ledger · A, P · [CONFIRMED] D-22

- `commission = max(price × CFG-COMMISSION-PCT, CFG-MIN-COMMISSION)` where `CFG-COMMISSION-PCT` = 15%
- `gst_on_commission = commission × CFG-GST-RATE` (proposed 18%, to be confirmed by a CA)
- `traveler_earning = price − commission − gst_on_commission`
- Money is held as integer paise. Rounding: half-up to the paise [RECOMMENDED].
- If `traveler_earning` would be below `CFG-MIN-TRAVELER-EARNING`, the parcel is not offered at that price [RECOMMENDED; protects travelers on very cheap parcels].

### PRICE-003 — Price display and lock
Pricing · A, P · [CONFIRMED] policies §6

- Sender sees one total price per trip before requesting or accepting an offer. Traveler sees "You earn ₹X" before accepting or offering [RECOMMENDED display].
- `CFG-QUOTE-TTL` only limits how long a quote can be used to **create** a request or offer. Once attached to a request or offer, the quote is honoured until that request or offer ends; acceptance never re-prices, even if the price table changed [CONFIRMED, PD-15].

## 4.8 Booking

### BOOK-001 — Request a booking
Booking · A, P · [CONFIRMED] D-05; concurrency limit [PROPOSED]

**Preconditions:** parcel OPEN; sender ACTIVE, KYC VERIFIED, no blocking dues; selected trip and stops still match (re-checked server-side; otherwise `NO_LONGER_MATCHES`); no emergency switch blocks it (`SERVICE_PAUSED`).

**Workflow**
1. Sender taps "Request" on up to `CFG-MAX-CONCURRENT-REQUESTS` trips (proposed 3). Each request names the concrete pickup stop and delivery stop from the result (PD-14).
2. If either stop is a short halt (below `CFG-SHORT-HALT-WARN-MINUTES`), the sender must tick an acknowledgement ("I understand the train stops here only N minutes"); otherwise the request fails with `SHORT_HALT_NOT_ACKNOWLEDGED` [CONFIRMED, PD-24].
3. Each request is created with an idempotency key; double taps create one request.
4. Booking state REQUESTED (initiator SENDER), with the locked quote for that trip and stops (PD-15). Traveler notified.
5. Request expires at the earlier of `CFG-REQUEST-TTL` (proposed 6 h) or departure from the pickup stop minus `CFG-BOOKING-CUTOFF`.

**Rules:** one live request or offer per parcel–trip–stop pair; a sender cannot request their own trip. Traveler offers (BOOK-008) do not count toward `CFG-MAX-CONCURRENT-REQUESTS`. For an ONLINE parcel, a request whose departure from the pickup stop is less than `CFG-BOOKING-CUTOFF` + `CFG-PAY-WINDOW` away fails with `JOURNEY_TOO_SOON` (it could never be paid in time, BR-26) [CONFIRMED, marketplace specification OP-16].

**Acceptance criteria**
- Given 3 live requests, when a 4th is attempted, then it fails with `MAX_REQUESTS_REACHED`.
- Given the same idempotency key twice, then one booking exists.
- Given a pickup stop with a 2-minute halt and no acknowledgement, when the sender requests, then it fails with `SHORT_HALT_NOT_ACKNOWLEDGED`.

### BOOK-002 — Acceptance (traveler accepts a request, or sender accepts an offer)
Booking · A, P · [CONFIRMED] D-05, DEC-051, PD-01, PD-10, PD-15, PD-23, PD-25, PRD v1.0 BR-03, BR-07

The same acceptance rules apply to a **request** (REQUESTED, accepted by the traveler) and an **offer** (OFFERED, accepted by the sender; BOOK-008).

**Workflow (accept)**
1. The accepting party opens the request or offer: parcel size, weight, category, description, declared value, fragile flag, pickup and delivery stops and times, halt times, payment method, price (sender) or "You earn ₹X" (traveler). The other party's identity is shown as first name + initial, KYC badge, rating.
2. The accepting party taps Accept. In one database transaction the system:
   - re-checks both parties' account status and KYC, the sender's dues, and (for cash) the traveler's opt-in, the trip's cash switch and the dues throttle [CONFIRMED, BR-03, PD-19];
   - re-checks that the trip and stops still match (MATCH-001), else `NO_LONGER_MATCHES`, and that the request or offer has not expired, else `REQUEST_EXPIRED`;
   - applies the time guard (below);
   - applies the **custody-value cap**: declared value of the traveler's ACCEPTED_AWAITING_PAYMENT, CONFIRMED and IN_FULFILMENT bookings plus this one ≤ the traveler's `CFG-TRAVELER-CUSTODY-VALUE-CAP` tier, else `CUSTODY_CAP_REACHED` [CONFIRMED, PD-10, PD-25];
   - locks rows in the fixed order defined in the architecture (lock order resolves PRD v1.0 DR-07);
   - confirms the parcel is still OPEN and whole-trip capacity is still free;
   - uses the quote attached to the request or offer, without re-pricing (PD-15);
   - reserves capacity;
   - sets this booking to ACCEPTED_AWAITING_PAYMENT (online) or CONFIRMED (cash methods);
   - sets every other REQUESTED or OFFERED booking for the parcel to CANCELLED_BY_SYSTEM ("another Travel Partner was booked") [CONFIRMED, D-05];
   - sets the parcel to LOCKED.
3. Online: sender notified to pay within `CFG-PAY-WINDOW` (proposed 15 min). Cash: booking confirmed immediately (BOOK-003).

**Time guard — DEC-051 `JOURNEY_TOO_SOON`** [CONFIRMED, PD-01]
The departure time used is the **earlier** of the scheduled departure from the pickup stop and its latest estimate (the more conservative). Acceptance fails with `JOURNEY_TOO_SOON` when:
- online payment: `departure − now < CFG-PAY-WINDOW + CFG-BOOKING-CUTOFF`;
- cash at pickup or cash on delivery: `departure − now < CFG-BOOKING-CUTOFF`.

**Reject (request) / decline (offer):** booking → REJECTED; no penalty for either party [CONFIRMED, policies §9]. The initiator is notified.

**Failures and edge cases**
- Two acceptances for the same parcel at the same instant: exactly one wins; the other gets "This parcel was just booked" [CONFIRMED, BR-07].
- Capacity filled by another booking between request and accept: accept fails with `CAPACITY_UNAVAILABLE`.
- Traveler became suspended after the request: accept fails with `ACCOUNT_SUSPENDED`.

**Acceptance criteria**
- Given two concurrent acceptances for the same parcel (any mix of requests and offers), then exactly one booking is ACCEPTED_AWAITING_PAYMENT or CONFIRMED and all others are CANCELLED_BY_SYSTEM.
- Given departure in less than `CFG-PAY-WINDOW + CFG-BOOKING-CUTOFF`, when an online booking is accepted, then it fails with `JOURNEY_TOO_SOON` and nothing changes.
- Given departure in more than `CFG-BOOKING-CUTOFF` but less than `CFG-PAY-WINDOW + CFG-BOOKING-CUTOFF`, when a cash booking is accepted, then it succeeds.
- Given capacity of one S slot, when two different parcels' S bookings are accepted concurrently, then only one succeeds.
- Given a new traveler whose ACCEPTED_AWAITING_PAYMENT bookings already use their whole custody cap, when they accept another online request, then it fails with `CUSTODY_CAP_REACHED`.

### BOOK-003 — Confirmation
Booking · A, P · [CONFIRMED] PRD v1.0 FR-BKG-04, BR-05, BR-08 with D-11a exception

- **Online:** CONFIRMED only after the payment provider's event is verified server-side (PAY-002). The client's "payment success" screen is never authoritative [CONFIRMED, BR-06].
- **Cash at pickup / cash on delivery:** CONFIRMED at acceptance without online payment. This is an approved exception to BR-08 [CONFIRMED, D-11a].
- On CONFIRMED the system creates the **delivery** record (state PENDING_PICKUP) with a pickup code and a delivery code, and opens masked calling between sender and traveler (NOTIF-003) [CONFIRMED, BR-05, D-13].

**Acceptance criteria**
- Given the client reports payment success but no verified provider event arrives, then the booking stays ACCEPTED_AWAITING_PAYMENT.
- Given a booking becomes CONFIRMED, then exactly one delivery record exists for it.

### BOOK-004 — Expiry
Booking · A, P · [CONFIRMED] policies §5

- REQUESTED or OFFERED not answered by expiry → EXPIRED.
- ACCEPTED_AWAITING_PAYMENT at its payment deadline [CONFIRMED, PD-08, PD-31]:
  1. Before expiring, the system asks the payment provider for the payment status.
  2. If a capture happened by the deadline, the booking is confirmed. A capture that GoParcel has already recorded as on time always confirms the booking.
  3. If the provider cannot be reached, the booking stays reserved for at most `CFG-PAY-EXPIRY-MAX-DEFER` (15 min) while the system keeps asking; after that it expires.
  4. If the provider shows no capture, the booking → PAYMENT_EXPIRED; capacity released; parcel → OPEN; sender may request again.
- Any capture applied after a booking has expired (or was cancelled) creates exactly one automatic full refund (PAY-005), and the sender is told why [CONFIRMED, PD-31].

### BOOK-005 — Sender cancels
Booking · A, P · [CONFIRMED] policies §9; amounts [TBD]

| When | Online booking | Cash booking |
|---|---|---|
| Before acceptance (request withdrawn or offer declined) | Free | Free |
| Accepted, awaiting payment | Free; any later capture refunded automatically | — |
| Confirmed, more than `CFG-SENDER-LATE-CANCEL-HOURS` (proposed 6 h) before pickup | Full refund minus `CFG-SENDER-CANCEL-FEE` | Cancellation fee recorded as sender dues |
| Within that window, or sender no-show at pickup, or sender refuses the traveler's inspection request | Partial refund (`CFG-SENDER-LATE-REFUND-PCT`); the traveler's compensation share (`CFG-TRAVELER-COMP-SHARE`) comes from the retained amount and is credited to the traveler ledger | Late fee F = P − P × `CFG-SENDER-LATE-REFUND-PCT` (the same amount an online sender would lose) recorded as sender dues [CONFIRMED, PD-47]; the traveler's compensation share is credited to the traveler ledger **only when the sender pays those dues**, so GoParcel never pays out money it has not collected |
| Traveler declines at pickup for a mismatch (HAND-004) | Full refund immediately; if ops later decides sender fault, the late-cancellation amount becomes sender dues (PD-30) | Nothing owed; if ops later decides sender fault, the late fee becomes sender dues (PD-30) |
| After pickup | Not allowed; exception, return or dispute only [CONFIRMED, BR-12] | Same |

- `CFG-SENDER-CANCEL-FEE` is a **fixed amount** set in configuration; its value is still open (OQ-16) [CONFIRMED structure, PD-44]. The policies' "full refund minus platform fee" is replaced by this named fee, because commission is deducted from the traveler's share and the sender never pays a separate platform fee.
- **Pending sync** [CONFIRMED, PD-27]: from a handover's scheduled time until its sync deadline (`CFG-HANDOVER-SYNC-MINUTES` after the scheduled or estimated departure from that stop), a sender cancellation, a sender no-show report or a traveler no-show report about that handover is recorded as "pending sync". It is applied only if no handover verification has arrived by the deadline; if a verification arrives first, the report is discarded and both parties are told (BR-40).

### BOOK-006 — Traveler cancels or no-shows
Booking · A, P · [CONFIRMED] policies §9 incl. product-owner edit

- Applies to a CONFIRMED booking before pickup, and to a traveler withdrawing while the booking is ACCEPTED_AWAITING_PAYMENT [CONFIRMED, PD-17]. Withdrawing a not-yet-accepted **offer** (OFFERED → CANCELLED_BY_TRAVELER, reason `OFFER_WITHDRAWN`) carries no mark.
- Sender gets a full refund (online; for an unpaid booking, any later capture is refunded automatically) or owes nothing (cash).
- Traveler gets a reliability mark and a rating impact ("degrade profile rating") [CONFIRMED]; repeated cases (`CFG-RELIABILITY-SUSPEND-THRESHOLD` within `CFG-RELIABILITY-WINDOW-DAYS`) lead to automatic restriction and ops review; ops may suspend (RATE-002).
- Parcel returns to OPEN and is re-matched.
- No mark when the cause is a delay outside the traveler's control (TRIP-005).
- A sender's "traveler did not come" report is subject to the pending-sync rule (BOOK-005, PD-27).

### BOOK-007 — Concurrency and idempotency
Booking · A, P · [CONFIRMED] PRD v1.0 FR-BKG-07/08, BR-07, BR-16

- Every state-changing endpoint accepts an idempotency key; repeats return the original result.
- Capacity is reserved and released only inside the same transaction as the booking state change.
- Database constraints enforce: at most one booking per parcel in ACCEPTED_AWAITING_PAYMENT, CONFIRMED or IN_FULFILMENT; at most one live request or offer per parcel–trip–stop pair; capacity never negative.

### BOOK-008 — Traveler offer
Booking · A, P · [CONFIRMED] PD-23

**Purpose:** let a Travel Partner who sees a matching open parcel (MATCH-006) offer to carry it, while the sender — the customer — keeps the final choice.

**Workflow**
1. Traveler taps "Offer to carry" on a matching OPEN parcel for one of their PUBLISHED trips. Eligibility is the same as for accepting (BOOK-002 re-checks, including the custody cap and cash rules).
2. The system creates a booking in state **OFFERED** (initiator TRAVELER) with a locked quote for that trip and stops (PD-15). The sender is notified.
3. The offer expires at the earlier of `CFG-OFFER-TTL` or departure from the pickup stop minus `CFG-BOOKING-CUTOFF`.
4. The sender accepts or declines. Accepting runs the BOOK-002 acceptance transaction with every re-check; if either stop is a short halt, the sender must acknowledge it (`SHORT_HALT_NOT_ACKNOWLEDGED`, PD-24). The first acceptance for the parcel wins and cancels all other REQUESTED and OFFERED bookings (D-05).
5. The traveler may withdraw an offer before the sender accepts (CANCELLED_BY_TRAVELER, reason `OFFER_WITHDRAWN`, no reliability mark).

**Rules**
- At most `CFG-MAX-OPEN-OFFERS-PER-PARCEL` open offers per parcel; a further offer fails with `OFFER_LIMIT_REACHED`.
- One live request or offer per parcel–trip–stop pair.
- For an ONLINE parcel, an offer whose departure from the pickup stop is less than `CFG-BOOKING-CUTOFF` + `CFG-PAY-WINDOW` away fails with `JOURNEY_TOO_SOON` (BR-26) [CONFIRMED, marketplace specification OP-16].
- Offers are not payment commitments: the online payment window starts only when the sender accepts.

**Acceptance criteria**
- Given a parcel with `CFG-MAX-OPEN-OFFERS-PER-PARCEL` open offers, when another traveler offers, then it fails with `OFFER_LIMIT_REACHED`.
- Given an OFFERED booking, when the sender accepts it after the traveler was suspended, then it fails with `ACCOUNT_SUSPENDED` and nothing changes.
- Given a live request and an offer for the same parcel, when the sender accepts the offer, then the request becomes CANCELLED_BY_SYSTEM.

### Booking state machine

```mermaid
stateDiagram-v2
  [*] --> REQUESTED: sender requests
  [*] --> OFFERED: traveler offers
  REQUESTED --> REJECTED: traveler rejects
  OFFERED --> REJECTED: sender declines
  REQUESTED --> EXPIRED: no answer by expiry
  OFFERED --> EXPIRED: no answer by expiry
  REQUESTED --> CANCELLED_BY_SENDER: sender withdraws
  OFFERED --> CANCELLED_BY_TRAVELER: traveler withdraws offer (no mark)
  REQUESTED --> CANCELLED_BY_SYSTEM: other acceptance / parcel withdrawn or expired / trip changed / trip cancelled by traveler / trip cancelled by ops (TRIP_CANCELLED, PD-48) / restriction
  OFFERED --> CANCELLED_BY_SYSTEM: same causes
  REQUESTED --> ACCEPTED_AWAITING_PAYMENT: traveler accepts (online)
  REQUESTED --> CONFIRMED: traveler accepts (cash)
  OFFERED --> ACCEPTED_AWAITING_PAYMENT: sender accepts (online)
  OFFERED --> CONFIRMED: sender accepts (cash)
  ACCEPTED_AWAITING_PAYMENT --> CONFIRMED: verified payment captured on time
  ACCEPTED_AWAITING_PAYMENT --> PAYMENT_EXPIRED: deadline passed, no capture
  ACCEPTED_AWAITING_PAYMENT --> CANCELLED_BY_SENDER: sender cancels
  ACCEPTED_AWAITING_PAYMENT --> CANCELLED_BY_TRAVELER: traveler withdraws (mark)
  ACCEPTED_AWAITING_PAYMENT --> CANCELLED_BY_SYSTEM: restriction / support / trip cancelled by ops (TRIP_CANCELLED, PD-48)
  CONFIRMED --> CANCELLED_BY_SENDER: before pickup
  CONFIRMED --> CANCELLED_BY_TRAVELER: before pickup
  CONFIRMED --> CANCELLED_BY_SYSTEM: support with reason / trip cancelled by ops (TRIP_CANCELLED, PD-48)
  CONFIRMED --> CANCELLED_AT_PICKUP: mismatch decline
  CONFIRMED --> IN_FULFILMENT: pickup verified
  IN_FULFILMENT --> COMPLETED: delivered, dispute window passed, no open dispute
  IN_FULFILMENT --> CLOSED_RETURNED: delivery RETURNED
  IN_FULFILMENT --> CLOSED_LOST: delivery LOST
  IN_FULFILMENT --> CLOSED_ABANDONED: delivery ABANDONED
```

[CONFIRMED, PD-17, PD-23, PD-26, PD-43]. Rules:
- The reason for a cancellation is a separate `cancel_reason` (for example `SENDER_NO_SHOW`, `INSPECTION_REFUSED`, `LATE`, `TRIP_CANCELLED`, `TRIP_CHANGED`, `DELAY_OUTSIDE_WINDOW`, `ACCOUNT_RESTRICTED`, `SUPPORT`, `OFFER_WITHDRAWN`).
- Restriction never cancels a CONFIRMED booking automatically (AUTH-005).
- CANCELLED_AT_PICKUP is terminal; the ops decision on fault is recorded on the cancellation review, and the booking state does not change afterwards (PD-30).
- COMPLETED applies to online, cash-at-pickup and cash-on-delivery bookings alike.

## 4.9 Payments

### PAY-001 — Online checkout
Payments · A (sandbox), P · [CONFIRMED] D-11

1. After acceptance the sender sees amount, countdown and "Pay now".
2. System creates a payment attempt (idempotent per booking) and a provider order for the locked price.
3. Sender pays through the provider's checkout: UPI, cards, net banking, wallets [CONFIRMED, D-11a note].
4. Funds are held by the provider through an escrow or split-settlement product, never in GoParcel's own bank account [CONFIRMED, D-11; counsel].
5. Confirmation only on verified provider event (PAY-002).

**Failures:** sender closes the page → attempt stays PENDING; sender can resume until the window ends. Payment failure → retry allowed within the window. Provider down → message and retry; window does not extend automatically [RECOMMENDED; support may extend once, SUP-002].

**Payment attempt states:** CREATED → PENDING → SUCCEEDED | FAILED | EXPIRED.

### PAY-002 — Provider event verification and late events
Payments · A, P · [CONFIRMED] PRD v1.0 FR-PAY-03/08

- Webhook signature verified; event IDs deduplicated; events stored before processing.
- **The provider is the source of truth:** on every webhook or poll, the system fetches the payment's current status from the provider and applies it; the webhook body only says which order to look at.
- Amount and order ID must match the attempt; mismatch → reconciliation queue (PAY-008), no confirmation.
- If the webhook is missed, a polling job queries provider status for PENDING attempts every `CFG-PAY-POLL-INTERVAL`.
- Payment attempt states: CREATED → PENDING → SUCCEEDED | FAILED | EXPIRED; FAILED → SUCCEEDED and EXPIRED → SUCCEEDED are allowed (the provider reports a late success).
- A capture confirms the booking only if the booking is ACCEPTED_AWAITING_PAYMENT and the capture time is at or before the payment deadline (PD-08). Any other capture (after expiry, after cancellation, or a second capture) creates exactly one automatic full refund (PAY-005) [CONFIRMED, PD-31].

### PAY-003 — Cash at pickup
Payments · A (simulated), P · [CONFIRMED] D-11a; safeguards [PROPOSED]

1. Price shown rounded up to ₹10.
2. At the seat, before entering the pickup code, the traveler taps "Cash ₹X received".
3. The sender sees "Traveler confirmed ₹X received" and can dispute within `CFG-CASH-DISPUTE-MINUTES`.
4. Ledger debit to the traveler: commission + GST (LEDGER-001).
5. If the sender does not pay, the traveler declines pickup; booking ends as sender no-show (BOOK-005).

### PAY-004 — Cash on delivery (delivery price only)
Payments · A (simulated), P · [CONFIRMED] D-11a

- Collects only the delivery price, never the goods' value [CONFIRMED].
- Available only to senders with no unpaid dues [PROPOSED].
- Recipient page shows the amount due. At delivery, the traveler taps "Cash ₹X received" before entering the delivery code; ledger debit as above.
- Recipient refuses to pay → parcel not handed over; delivery → EXCEPTION (recipient refusal); return flow (HAND-010); sender owes the price, plus the return-leg price when the parcel comes back on the traveler's own return trip (PD-53), as dues (PAY-010) and cannot book until paid [CONFIRMED, policies §6]. The traveler's earning for the outbound leg is credited when the sender pays those dues.

### PAY-005 — Refunds
Payments · A, P · [CONFIRMED] PRD v1.0 FR-PAY-05; amounts per BOOK-005/006

- Online refunds go to the original payment method via the provider and are **never netted** against dues [CONFIRMED, PD-34]. Status tracked: REQUESTED → SUBMITTED → SUCCEEDED | FAILED, plus UNKNOWN when the provider call times out; an UNKNOWN refund is resolved only by asking the provider, never by resubmitting blindly.
- Failed refunds retried `CFG-REFUND-RETRIES` times, then routed to finance. A refund still UNKNOWN after `CFG-UNKNOWN-MONEY-ALERT-MINUTES` alerts finance.
- **Refund for a cash booking** (for example traveler fault after cash at pickup) and **compensation**: funded from GoParcel's own reserve and paid through the provider's payout product to the sender's validated UPI or bank account, collected at claim time (KYC-004). A sender without one must add one; until then the claim waits as "awaiting account" [CONFIRMED, PD-07]. The amount is recovered from the at-fault traveler's ledger. These payouts are netted against the same person's dues (PD-34, PAY-006).
- Who gets the price back in lost, returned, abandoned and damaged outcomes follows the outcome-by-fault table in Appendix C.8.1 [CONFIRMED, PD-33].
- Manual refunds outside the rules: finance only, reason code, second approver above `CFG-REFUND-2P-LIMIT`.

### PAY-006 — Payouts with netting
Payments / Ledger · P · [CONFIRMED] D-18, D-21

**Payable items.** Every amount GoParcel owes a person is a **payable item**: an online earning (created at delivery), a compensation share (BOOK-005, HAND-008), an earning funded when sender dues are paid (PAY-004, BR-38), sender compensation or a cash-booking refund (PAY-005). Item states: PENDING_WINDOW → ELIGIBLE → IN_PAYOUT → PAID, plus ON_HOLD (any active hold, BR-17) and VOID (reversed by a dispute or review outcome, a failed funding leg or an appeal reversal, before the item enters a payout). An earning at delivery waits in PENDING_WINDOW, and so does a credit funded by payout or compensation netting, until the funding payout leg is PAID or SETTLED_INTERNALLY or the compensation decision is final. A credit with no waiting window (one funded by a dues payment link, the traveler's share of an online cancellation fee, or a sender amount such as compensation or a cash price back once the decision is final) starts ELIGIBLE (§6.3).

**Eligibility of an earning (all required):** delivery DELIVERED (or the outcome final per Appendix C.8.1); dispute window `CFG-DISPUTE-WINDOW` passed (proposed 48 h, within the confirmed 48–72 h range); no active hold or open dispute; beneficiary verified; no phone-change or beneficiary-change cooling period running [CONFIRMED, PRD v1.0 payout rule, PD-13]. Other credits are payable once credited (and, for a credit funded by payout netting, once the payout leg that funded it is PAID or SETTLED_INTERNALLY; for a credit funded by compensation netting, once the compensation decision is final), subject to the same hold, beneficiary and cooling checks (RV-04).

**Daily run** [CONFIRMED, PD-09, PD-32, PD-34]
1. One run per day (`CFG-PAYOUT-RUN-SCHEDULE`), one **payout statement per person**, covering what they are owed and what they owe in **both roles** (sender and traveler).
2. Net amount = eligible items − that person's outstanding dues − tax withholding if `CFG-TDS-ENABLED` (never below zero). Each delivery or credit appears as its own line; each dues amount netted appears as its own line.
3. The statement is paid by **up to two transfers ("legs")**, one per funding source: **ESCROW** (customers' booking money held by the provider) and **MERCHANT** (GoParcel's own balance, used for dues-funded credits, compensation and cash-booking refunds). Each leg has its own reference and state: PLANNED → SUBMITTED → PAID | FAILED | UNKNOWN. A leg whose net amount is zero is **SETTLED_INTERNALLY**: no transfer is made and its items still become PAID (LEDGER-001 example).
4. A FAILED leg returns only its own items to ELIGIBLE for the next run. An UNKNOWN leg is resolved only by asking the provider; after `CFG-UNKNOWN-MONEY-ALERT-MINUTES` finance is alerted.
5. Failure messages name the cause: beneficiary problem → traveler asked to re-verify; funding or provider problem → finance handles it, the person is told the payout is delayed.
6. `SWITCH-PAYOUTS` (PD-40) pauses the run; items stay ELIGIBLE.

Paying dues-funded credits and compensation from GoParcel's own balance through the provider's payout product is the model in PD-07; counsel approval of this funds-flow model is a pilot gate item (PD-36).

### PAY-007 — Commission, GST and invoices
Payments / Ledger · P · [CONFIRMED] D-22; invoicing [TBD, CA]

Each booking records price, commission, GST on commission and traveler earning. Tax-invoice requirements (to whom, format, numbering) and any TDS/TCS obligations are [TBD] pending CA advice.

### PAY-008 — Reconciliation
Payments / Finance · P · [CONFIRMED] PRD v1.0 FR-PAY-07

Daily job compares provider settlement and payout reports with ledger entries. Each mismatch becomes a reconciliation item (amount, type, reference) for finance. Mismatched bookings are held from payout until resolved.

### PAY-009 — Dues throttle, hard block and payment
Ledger / Matching · P · [CONFIRMED] D-21, PD-58

| Dues owed | Effect |
|---|---|
| Traveler dues < `CFG-DUES-THROTTLE` (₹500) | Normal |
| Traveler dues ≥ ₹500 | Cash bookings hidden from the traveler; online bookings allowed; dues netted from payouts |
| Total dues ≥ `CFG-DUES-BLOCK` (₹1,000), or any unpaid dues item older than `CFG-DUES-MAX-AGE-DAYS` (30) | Account RESTRICTED automatically, restriction reason `DUES` (PD-58) |

**Hard block** [CONFIRMED, PD-58]:
- "Total dues" is everything the person owes, as sender **and** as traveler, including written-off dues of either role that are still unpaid (PD-35, PD-49, PD-10): a write-off is an accounting entry, not a payment, so it never lifts the `DUES` restriction.
- The `DUES` restriction is applied automatically when either trigger is met, and lifted automatically as soon as both triggers are false again, whether by payment, netting or reversal. Staff cannot lift a `DUES` restriction by hand.
- The cash throttle (`CFG-DUES-THROTTLE`) applies to traveler dues only and is unchanged.
- Separately, any unpaid sender dues of any amount block publishing parcels, requesting and accepting offers (PAY-010).

A person pays dues by UPI through the provider, **only up to the amount owed**. No positive spendable balance [CONFIRMED, D-21].

- A person has **at most one open dues payment link**, for at most the amount owed. Creating a new link, or netting dues in a payout run, cancels the open link first.
- If a payment still exceeds what is owed (for example the link was paid after netting), the excess is refunded automatically to the payer and never becomes a balance.
- Traveler dues from compensation recovery that remain unpaid `CFG-WRITEOFF-AFTER-DAYS` after the hard block are written off by finance (two approvers); recovery continues offline and the amount still counts as dues (PD-58). Written-off dues of either role are recovered the same way as other dues: by payment link or by netting against money GoParcel owes the same person (PD-34, PD-49). Suspending the traveler is a separate staff decision taken in the dispute (PD-10); it stays until reinstated by a senior admin [CONFIRMED, PD-10].

### PAY-010 — Sender dues
Ledger · P · [CONFIRMED] policies §6, §8, PD-58

Sources: cash-booking cancellation fees, no-show fees, late-cancellation amounts after a sender-fault mismatch decision (PD-30), missed-handover fees, COD outbound price on a return or abandonment with sender or recipient fault (C.8.1), return-leg price (Appendix C.8.1). Paid by payment link (one open link at a time, as PAY-009) or netted against amounts GoParcel owes the same person (PD-34). While any sender dues are unpaid, whatever the amount, the sender cannot publish parcels, request or accept offers (`DUES_BLOCKED`). Sender dues also count towards the account hard block in PAY-009 (PD-58). The parcel itself is never held back to force payment [CONFIRMED, policies §8].

**Write-off** [CONFIRMED, PD-35]: sender dues unpaid for `CFG-SENDER-DUES-WRITEOFF-DAYS` are written off by finance (two approvers). Traveler credits that depended on them lapse and the traveler is told. The sender stays blocked until the amount is paid; a later payment, or netting against money GoParcel owes the same person (PD-49), revives and pays the lapsed traveler credits, oldest first.

## 4.10 Ledger

### LEDGER-001 — Party ledger
Ledger · P (A sandbox) · [CONFIRMED] D-21

- Append-only entries; never edited or deleted. Corrections are new adjustment entries.
- Balance always computed from entries (cached balances must be reproducible from entries).
- Accounts per party: traveler earnings/dues; sender dues; platform commission; GST payable; compensation reserve; refunds payable [account chart RECOMMENDED].

| Entry type | Traveler balance |
|---|---|
| Online earning released after dispute window | Credit |
| Commission + GST on a cash booking (at cash confirmation) | Debit |
| Compensation recovery after fault finding | Debit |
| Traveler compensation for sender no-show / late cancel (online: from retained amount; cash: when sender pays dues) | Credit |
| Dues paid by UPI | Credit (≤ owed) |
| Payout sent | Debit |
| Admin adjustment (reason, two approvers) | Either |

- Every entry references its cause (booking, dispute, payout, adjustment) and actor.
- "No wallet": users cannot hold or spend a positive stored balance [CONFIRMED, D-21; replaces PRD v1.0 non-goal wording]. Credits exist only until the next payout.
- **Contingent credits** [CONFIRMED, BR-38, PD-06, PD-35]: a traveler credit funded by sender dues (compensation share on a cash booking, missed-handover fee share, COD outbound earning, return-leg earning) is recorded as contingent and becomes payable only when, and in proportion to, the sender paying the linked dues. If those dues are written off, the contingent credit lapses; a later payment revives it.
- The double-entry design, chart of accounts and posting rules are defined in the architecture document (§8.5); they need CA review before the pilot.

**Acceptance criteria**
- Given any ledger entry, when someone attempts an update or delete, then the operation is rejected at the database level.
- Given all entries for a traveler, when the balance is recomputed, then it equals the displayed balance.
- Given dues of ₹600 and an earning of ₹400 released, then the payout is ₹0, dues become ₹200, and both entries exist.
- Given a cash-booking sender no-show with unpaid dues, then no compensation credit exists for the traveler until the sender pays.

## 4.11 Handover and custody (Courier module)

### HAND-001 — Reveal handover location
Courier · A, P · [CONFIRMED] D-07, D-19

- Train and bus: coach and seat (or GEN coach + position description) revealed to the counterparty `CFG-SEAT-REVEAL-LEAD` before the relevant stop (proposed 2 h). The PNR is never revealed [CONFIRMED].
- Car: the chosen public meeting point is shown after confirmation. A home address only if both parties tick "agree to meet at address" in the booking [CONFIRMED, D-19].
- The sender or recipient is responsible for reaching the seat, including buying any platform ticket the station requires [CONFIRMED, policies §7].

### HAND-002 — Approach information
Courier / Tracking · A, P · [CONFIRMED] D-14, PD-57

- Train: running status (delay, expected arrival) fetched by train number from a vetted third-party service [TBD provider, INT-06]. No location is taken from the traveler's phone.
- Bus and car: traveler taps "30 minutes away" and "Arrived". For car, the first alert is sent before driving or by a passenger; the car flow never asks for taps while moving [CONFIRMED, D-19].
- Location (bus and car only) shared only in the final window, only with the counterparty, and it stops at handover. Website phase: shared only while the handover page is open, and only in the final window [CONFIRMED, PD-57]; mobile app phase (Phase 2): continuous live location for the final stretch [CONFIRMED, D-14]. Location is never stored (PRIV-003).

### HAND-003 — Packing evidence (sender)
Courier · A (simulated), P · [CONFIRMED] D-12, D-16

1. Before pickup, the sender opens "Pack parcel".
2. In-page camera (no gallery) photographs the open contents.
3. Sender packs and seals, writes the booking code (shown on screen) across the tape seam with a marker.
4. In-page camera photographs the sealed parcel with the code visible.
5. Steps 2–4 are one session; each photo is timestamped on the server on receipt and on the device at capture. A gap above `CFG-PACKING-MAX-GAP-MINUTES` flags the delivery for review [CONFIRMED, D-12].

Photos are compressed in the browser (target `CFG-PHOTO-MAX-KB`), checksummed (SHA-256), uploaded with retry for up to `CFG-UPLOAD-RETRY-MINUTES` (10) [CONFIRMED, D-16].

### HAND-004 — Pickup verification
Courier · A (simulated), P · [CONFIRMED] D-07, D-12, D-16, PD-11, PD-26, PD-27, PD-30, PRD v1.0 FR-PKP

**Handover codes (all stages: pickup, delivery, return)** [CONFIRMED, PD-11]: each stage has two 6-digit codes — a **counterparty code** shown to the sender (pickup, return) or the recipient (delivery) and entered by the traveler, and a **traveler code** shown to the traveler and entered by the counterparty. Either phone can complete the handover. Attempts are counted per stage across both codes; at `CFG-HANDOVER-CODE-MAX-ATTEMPTS` entry locks (`CODE_LOCKED`). Codes are never sent in WhatsApp or SMS messages (BR-42).

1. Sender reaches the seat or meeting point. Both open the booking.
2. **Account check** [CONFIRMED, PD-26]: pickup is refused with `PICKUP_BLOCKED_ACCOUNT` if the traveler is not ACTIVE with KYC VERIFIED, or the sender is SUSPENDED; ops resolves the booking (DISP-005). A sender who is only RESTRICTED (for example for unpaid dues) can still hand over a parcel on an existing booking. A traveler whose **only** restriction reason is unpaid dues (`DUES`) may still pick up bookings that were CONFIRMED before that restriction started (v2.18, custody specification OP-4).
3. Traveler checks: seal intact with booking code; size and weight roughly match [CONFIRMED, D-12].
4. Traveler may ask to see inside. Sender refuses → traveler taps "Decline pickup — sender refused inspection"; booking ends as sender cancellation (`INSPECTION_REFUSED`) with no penalty to the traveler [CONFIRMED].
5. Traveler may also decline for a visible mismatch (wrong size, broken seal, suspicious contents) with a reason and a photo [CONFIRMED, RV-03, PD-30]. The booking → CANCELLED_AT_PICKUP and the parcel returns to OPEN. **An online sender is refunded in full immediately; a cash sender owes nothing.** A cancellation review goes to ops: if ops decides sender fault, the late-cancellation amount becomes sender dues and the traveler's compensation share is credited when those dues are paid (BR-38); if ops decides no fault, nothing more happens; if ops has not decided within `CFG-DISPUTE-SLA-DAYS`, the review closes as no fault.
6. Cash at pickup: traveler confirms cash received (PAY-003).
7. Either the traveler enters the sender's code, or the sender enters the traveler's code.
8. Server verifies the code, checks the submitting account is the booked party, and records custody transfer: delivery → IN_TRANSIT; booking → IN_FULFILMENT; parcel → IN_DELIVERY. A second correct submission of the same handover returns the original success.
9. Traveler takes a handover photo (upload may retry).

**Offline handover** [CONFIRMED, PD-11, PD-27]
- If a phone has no network, the code entry is **saved on the device (persisted, surviving a reload or closed tab)** with its device time, and the screen says "Saved — will verify when you're back online". The device never checks the code itself.
- On reconnect the entry is submitted; the server verifies it with the same attempt limits and records custody at the server verification time, keeping the device time as evidence. If the gap exceeds `CFG-HANDOVER-SYNC-MINUTES`, the delivery is flagged for review.
- Either party may tap **"Handed over — waiting for network"**; the server records this as a claim (not custody) and shows it to ops.
- The handover's **sync deadline** is `CFG-HANDOVER-SYNC-MINUTES` after the scheduled or estimated departure from that stop (pickup, delivery and return alike). Until then, cancellation and no-show reports about that handover are "pending sync" and applied only if no verification has arrived (BOOK-005, BR-40). If the deadline passes with neither a verification nor a report, ops is alerted.

**Code regeneration:** only after that stage is locked out, the counterparty may regenerate the stage's codes after re-confirming with an OTP, at most `CFG-CODE-REGEN-MAX` times per stage; before a lockout the request fails with `REGENERATE_NOT_ALLOWED`. Ops may regenerate with a reason code. All regenerations are audited; repeated lockouts raise a risk flag.

**Rules**
- Custody transfers on code verification, not on photo upload. A missing photo after the retry window flags the delivery for review but does not reverse custody [CONFIRMED, D-16; resolves UD-03].
- A timer never records a handover [CONFIRMED, BR-11].

**Acceptance criteria**
- Given a wrong code entered `CFG-HANDOVER-CODE-MAX-ATTEMPTS` times across both codes, then code entry locks and ops is alerted.
- Given an account other than the booked parties, when it submits a code, then it is rejected.
- Given the sender enters the traveler's code correctly, then custody is recorded exactly as if the traveler had entered the sender's code.
- Given a correct code with no network for the photo, then custody is recorded and the photo upload retries for 10 minutes before flagging.
- Given a code entered offline and the browser tab reloaded, when the phone reconnects, then the saved entry is still submitted.
- Given a sender reports "traveler did not come" during the pending-sync period and the traveler's offline pickup verification arrives before the sync deadline, then custody is recorded and the report is discarded.
- Given an online mismatch decline, then the booking is CANCELLED_AT_PICKUP, a full refund is created immediately, and an ops review item exists.

### HAND-005 — In transit
Courier / Tracking · A, P · [CONFIRMED] PRD v1.0 WF-8

Sender and recipient see status, expected arrival (from running status or traveler updates), and traveler first name. Traveler sees the next handover stop and recipient first name.

### HAND-006 — Delivery verification
Courier · A (simulated), P · [CONFIRMED] D-07, D-16, PD-03, PD-11, PD-12, PD-28, PD-29, PRD v1.0 FR-DLV

1. At confirmation the recipient receives a single-delivery link by WhatsApp (PD-59). No account needed. The link is a random, unguessable token scoped to one delivery, valid until `CFG-RECIPIENT-LINK-TTL` after the delivery is terminal [CONFIRMED, BR-14]. Support can re-send the same link.
2. **Recipient OTP** [CONFIRMED, PD-12]: the first time the link is opened on a device, a one-time code is sent to the recipient's phone (the number on the parcel); it must be entered before any code or location is shown.
3. The link then shows: sender first name, expected arrival, coach and seat or meeting point (when revealed), amount due if COD, masked-call button, "Report a problem", and — only after a tap — the delivery code and the traveler code (two-way codes, HAND-004). Messages never contain the codes; the page says "never share your code by phone" (BR-42).
4. At handover: COD → traveler confirms cash (PAY-004). The traveler enters the recipient's code, or the recipient enters the traveler's code on the link. Attempts rate-limited; offline rules as HAND-004 [CONFIRMED, PRD v1.0 WF-8, PD-11, PD-27].
5. Server verifies → delivery DELIVERED; dispute window starts; delivery photo taken (retry rules as HAND-004). Account status never blocks a delivery (BR-41).
6. Sender and recipient notified "Delivered".

**Early-delivery check:** a delivery verified earlier than the expected arrival minus `CFG-DELIVERY-EARLY-TOLERANCE` is accepted but flagged for ops review. For an online booking, payout of that booking's earning is held until review; for cash or COD, a risk hold is placed on the traveler's payouts until review. Either hold is released only by the ops review decision (review SLA `CFG-DISPUTE-SLA-DAYS`).

**Messaging outage** [CONFIRMED, PD-29, PD-59]: if WhatsApp is unavailable, ops may verify the recipient by masked call and issue a one-time delivery code for that delivery, valid `CFG-OPS-CODE-TTL-MINUTES`, with reason and audit.

**Reopening a false delivery** [CONFIRMED, PD-28]: if a recipient disputes "not delivered" and evidence suggests the parcel is still with someone else, ops may move the delivery DELIVERED → EXCEPTION (custody disputed), only under an open dispute, with a reason code and two-person approval. The shipment returns to IN_DELIVERY and recovery follows DISP-005.

**Acceptance criteria**
- Given the recipient link, when used to fetch any other delivery, then access is denied.
- Given a recipient opens the link on a new device, then no code is shown until the recipient OTP is verified.
- Given DELIVERED, then the dispute window timer starts from the server verification time.
- Given any notification about a delivery, then it contains no handover code.
- Given a DELIVERED delivery without an open dispute, when ops tries to reopen it, then it fails.

### HAND-007 — Evidence storage and integrity
Courier / Disputes · A, P · [CONFIRMED] PRD v1.0 §6.8 evidence handling

- Private object storage; access only through short-lived signed URLs after authorisation.
- Routine access: sender and recipient to their own delivery's photos; traveler to their own handover photos. Ops, support and finance access only with an investigation reason, logged [CONFIRMED, BR-15].
- Checksums verified on read; mismatch recorded as an integrity failure.
- Retention per PRIV-003; legal hold overrides deletion.
- Export with originals, metadata and integrity manifest [CONFIRMED design; export key TBD, UD-36].

### HAND-008 — Recipient misses the delivery
Courier / Disputes · P · [CONFIRMED] D-15, PD-05, PD-43 (DEC-052 adopted as modelled)

1. Departure happens with the parcel still with the traveler. Traveler taps "Recipient not here" (subject to the pending-sync rule, PD-27); delivery → EXCEPTION (missed delivery). Sender and recipient notified.
2. Within `CFG-MISSED-CHOICE-WINDOW` (1 h) the recipient or the sender chooses; the first valid choice wins and both are told [CONFIRMED, PD-51]:
   a. collect at a later stop on the route, if reachable; or
   b. collect at the traveler's final destination at a public point within `CFG-FINAL-DEST-COLLECTION-HOURS` (12 h; ops may extend case by case) [CONFIRMED, PD-05].
3. Sender owes `CFG-MISSED-HANDOVER-FEE` as dues; the traveler receives `CFG-MISSED-FEE-TRAVELER-SHARE` of it when it is paid (BR-38).
4. A successful later collection resumes the delivery EXCEPTION → IN_TRANSIT → DELIVERED [CONFIRMED, DEC-052 as adopted by PD-43].
5. Not collected in time → return to sender (HAND-010); money per Appendix C.8.1 (sender or recipient fault).
6. Traveler-caused miss (wrong seat, missed train, not at the point): no fee to sender, reliability mark, traveler arranges redelivery at own cost; repeated → automatic restriction and ops review; ops may suspend (RATE-002) [CONFIRMED, policies §8]. It is recorded either by the traveler's own report ("I missed the handover") or by ops after reviewing a sender or recipient complaint; any missed-handover fee already recorded is reversed [CONFIRMED, PD-52].

### HAND-009 — Sender misses the pickup
Courier / Booking · P · [CONFIRMED] policies §8

If the sender has not completed pickup when the vehicle departs the pickup stop, the traveler taps "Sender did not come"; after the pending-sync period (PD-27) the booking ends as sender no-show (BOOK-005); traveler compensated per BOOK-005.

### HAND-010 — Return to sender
Courier · P · [CONFIRMED] policies §8, PD-33

- How the parcel comes back [CONFIRMED, PD-53]. Custody stays with the original traveler until RETURNED. When a return is needed (collection deadline passed, recipient refused, COD refused), the system raises an ops item; nothing moves automatically. Ops starts the return with one of: (a) **collection at destination** — the sender, in person, collects from the traveler at a public point at the traveler's final destination within `CFG-FINAL-DEST-COLLECTION-HOURS`, with no return-leg price (not offered when the traveler is at fault); or (b) **traveler's return trip** — ops attaches the traveler's own published trip back towards the sender's city; the traveler accepts or declines within `CFG-RETURN-PLAN-RESPONSE-HOURS`; on acceptance the return-leg price is a normal quote (PRICE-001) on that trip's route distance, recorded on the same booking (no price when the traveler is at fault). A decline or no answer goes back to ops. If neither option works, ops handles it as custody resolution (DISP-005). A hand-over to a different traveler, or collection by a person the sender names, is not offered in the pilot.
- Who pays follows Appendix C.8.1: sender or recipient fault → the sender pays the return-leg price (as dues if not prepaid) and the traveler earns the return leg when paid; traveler fault → the traveler brings the parcel back at their own cost and the sender pays nothing.
- Return delivery uses its own two-way handover codes (HAND-004); delivery → RETURNED on verification; booking → CLOSED_RETURNED.

### HAND-011 — Abandoned parcels
Courier / Operations · P · [TBD] counsel; money [CONFIRMED, PD-33]

Unclaimed after `CFG-ABANDON-DAYS` → ABANDONED (booking → CLOSED_ABANDONED) and handled per terms of service (for example donation or disposal). Money follows Appendix C.8.1 as RETURNED with sender fault. The disposal process must be approved by counsel before the pilot.

### HAND-012 — Lost or damaged parcel
Courier / Disputes · P · [CONFIRMED] PRD v1.0 FR-DLV-07, D-17, PD-17, PD-33

- Traveler reports loss or damage, or sender/recipient raises a claim (DISP-001).
- Delivery → EXCEPTION, then LOST (booking → CLOSED_LOST) or DELIVERED with a claim attached (EXCEPTION → DELIVERED, PD-17) after investigation.
- Liability, compensation and who gets the price back follow DISP-002 and Appendix C.8.1.

### HAND-013 — Overdue delivery escalation
Courier / Operations · A, P · [CONFIRMED] PRD v1.0 BR-11

A delivery still IN_TRANSIT at expected arrival + `CFG-DELIVERY-OVERDUE-GRACE` alerts ops, sender and traveler. It is never auto-completed. **Overdue is an alert, never a state change**: the delivery enters EXCEPTION only when someone records a cause (traveler report, ops command).

### Delivery state machine

```mermaid
stateDiagram-v2
  [*] --> PENDING_PICKUP: booking confirmed
  PENDING_PICKUP --> CANCELLED: booking cancelled before pickup
  PENDING_PICKUP --> IN_TRANSIT: pickup code verified
  IN_TRANSIT --> DELIVERED: delivery code verified
  IN_TRANSIT --> EXCEPTION: missed delivery / refusal / damage / loss reported
  EXCEPTION --> EXCEPTION: cause corrected by ops or by traveler self-report (PD-52)
  EXCEPTION --> IN_TRANSIT: resumed (DEC-052)
  EXCEPTION --> DELIVERED: delivered with a claim attached
  EXCEPTION --> RETURN_IN_TRANSIT: return started
  EXCEPTION --> LOST: investigation concludes lost
  EXCEPTION --> ABANDONED: unclaimed after limit
  RETURN_IN_TRANSIT --> RETURNED: return code verified
  RETURN_IN_TRANSIT --> LOST: lost on return
  RETURN_IN_TRANSIT --> ABANDONED: unclaimed after limit
  DELIVERED --> EXCEPTION: custody disputed (ops, open dispute, two approvers)
```

All states and transitions are [CONFIRMED] (PRD v1.0, PD-17, PD-28, PD-43, PD-52).

## 4.12 Tracking

### TRACK-001 — Status timeline
Tracking · A, P · [CONFIRMED] PRD v1.0 §7

Sender, traveler and recipient see a timeline of events with server timestamps: booked, paid/confirmed, packed, seat revealed, picked up, delays, approaching, delivered, exceptions, return. Tracking is **status-based**; there is no full-journey GPS [CONFIRMED, D-14].

### TRACK-002 — Event history (internal)
Tracking / Admin · A, P · [CONFIRMED] BR-19

Every state change of shipment, trip, booking, payment, delivery and payout is stored as an event with actor, before/after state and cause. Ops sees the full history.

## 4.13 Notifications and communication

### NOTIF-001 — Event notifications
Notifications · A, P · [CONFIRMED] D-03, D-13, PRD v1.0 WF-11

Channels: WhatsApp (opt-in, approved templates) and on-screen notifications; no SMS [CONFIRMED, PD-59]. Email for receipts only if the user added an email [RECOMMENDED]. Web push [DEFERRED].

| Event | Sender | Traveler | Recipient | Channel |
|---|---|---|---|---|
| New trip matches your parcel (MATCH-005) | ✅ | — | — | WhatsApp (capped per day) |
| New parcel matches your trip (MATCH-005) | — | ✅ | — | WhatsApp (capped per day) |
| Booking requested | — | ✅ | — | WhatsApp |
| Request accepted / rejected / expired | ✅ | — | — | WhatsApp |
| Offer received (BOOK-008) | ✅ | — | — | WhatsApp |
| Offer accepted / declined / expired | — | ✅ | — | WhatsApp |
| Report held as "pending sync" / discarded because a handover was verified (PD-27) | ✅ | ✅ | — | WhatsApp |
| Payment due (with countdown) | ✅ | — | — | WhatsApp |
| Booking confirmed | ✅ | ✅ | ✅ link | WhatsApp |
| Seat / meeting point revealed | ✅ | — | ✅ | WhatsApp |
| Delay update | ✅ | — | ✅ | WhatsApp |
| 30 min away / arrived | ✅ (pickup) | — | ✅ (delivery) | WhatsApp |
| Picked up / delivered | ✅ | ✅ | ✅ | WhatsApp |
| Missed handover | ✅ | ✅ | ✅ | WhatsApp |
| Booking cancelled | ✅ | ✅ | ✅ | WhatsApp |
| Refund / payout status | ✅ refund | ✅ payout | — | WhatsApp |
| Dues threshold reached | ✅ | ✅ | — | WhatsApp |
| Dispute opened / decided | ✅ | ✅ | ✅ if raised | WhatsApp |
| KYC result | ✅ | ✅ | — | WhatsApp |
| Identity re-verification required (KYC-003) | ✅ | ✅ | — | WhatsApp |
| Account restricted / suspended / reinstated | ✅ | ✅ | — | WhatsApp |

**Rules:** notifications are sent after the business transaction commits (outbox pattern) [CONFIRMED, architecture]; a failed notification never rolls back or corrupts the transaction [CONFIRMED, PRD v1.0 WF-11]. **Messages never contain handover codes**; codes are shown only in the app or on the recipient page after the recipient OTP, so a forwarded message cannot be used to collect a parcel [CONFIRMED, PD-12, BR-42]. Templates in English and Hindi [PROPOSED].

### NOTIF-002 — Delivery, retry and dead letters
Notifications / Jobs · A, P · [CONFIRMED] PRD v1.0 FR-NTF-03/04, FR-JOB-01..04

Bounded retries with backoff (`CFG-NOTIF-RETRIES`). After the last retry: dead-letter with an ops alert, critical events included (no SMS channel, PD-59). Permanent delivery errors (the provider refuses the number) are dead-lettered without retries. All jobs idempotent.

### NOTIF-003 — Masked calling
Notifications · P · [CONFIRMED] D-13

- Calls between sender–traveler and recipient–traveler go through a masked number from a third-party provider (INT-05). Real numbers are never shown.
- Active from booking confirmation until `CFG-MASKED-CALL-WINDOW-HOURS` after the delivery is terminal (proposed 24 h).
- Call metadata (time, duration, parties) stored; recordings [TBD, counsel].

### NOTIF-004 — Template coordination messages
Notifications · A, P · [CONFIRMED] PRD v1.0 WF-11

In-booking quick messages from a fixed list ("Running 10 minutes late", "I am at the coach door", "Please call me"). No free-text chat in MVP [DEFERRED].

## 4.14 Disputes, claims and holds

### DISP-001 — Raise a claim or dispute
Disputes · A (minimal), P · [CONFIRMED] PRD v1.0 FR-ADM-01/02, D-17

- Who: sender, recipient (via link), traveler.
- When: within `CFG-DISPUTE-WINDOW` after DELIVERED; for a lost parcel ("not delivered"), only after the delivery deadline (the delivery's expected arrival at the delivery stop at the time of the report — the latest estimate, never earlier than the schedule; custody OP-9) + `CFG-LOST-CLAIM-GRACE` (earlier → `LOST_CLAIM_TOO_EARLY`; the page shows when it can be reported); cash disputes within `CFG-CASH-DISPUTE-MINUTES`.
- Types: damaged, missing contents, not delivered, wrong parcel, cash dispute, misdeclared contents, behaviour/safety, other.
- Inputs: type*, description*, photos (in-page camera), amount claimed (≤ declared value).
- Effect: payout hold placed automatically on the related booking (DISP-003).

### DISP-002 — Investigation and decision
Disputes / Operations · P · [CONFIRMED] D-17

Ops reviews packing photos, seal photo, handover photos, codes, custody events, call metadata and statements. Fault table [CONFIRMED]:

| Situation | Responsible |
|---|---|
| Seal intact, contents damaged | Sender (packaging) |
| Seal broken or tampered | Traveler |
| Lost in traveler custody | Traveler |
| Fragile or perishable not declared | Sender |
| Contents differ from declaration | Sender; account action; possible report to authorities |

Outcomes: no fault found; sender at fault; traveler at fault. If the traveler is at fault, GoParcel pays the sender up to the declared value (max ₹5,000) from the compensation reserve, then debits the traveler's ledger (compensation recovery) [CONFIRMED, D-17, PD-07]. **Who gets the price back and whether the traveler is paid, for every outcome (lost, damaged, returned, abandoned) and payment method, follows Appendix C.8.1** [CONFIRMED, PD-33]. Decision SLA `CFG-DISPUTE-SLA-DAYS` [PROPOSED]. Every decision has reason codes and is audited.

**Exposure controls** [CONFIRMED, PD-10]: the custody-value cap at acceptance (BOOK-002, PD-25); a second claim between the same sender–traveler pair within `CFG-PAIR-CLAIM-WINDOW-DAYS` triggers a fraud review, as does a per-traveler claim total (rule `TRAVELER_CLAIM_TOTAL`: the claimed amounts of disputes raised against one traveler within `CFG-RELIABILITY-WINDOW-DAYS` reach `CFG-TRAVELER-CLAIM-TOTAL`, which raises a risk flag on the traveler); failed recovery is written off against the reserve after `CFG-WRITEOFF-AFTER-DAYS`; the traveler stays suspended (the staff suspension from the dispute decision, not the automatic `DUES` restriction, which also stays because written-off dues still count, PD-58) and recovery continues offline.

### DISP-003 — Holds
Disputes / Payments · P · [CONFIRMED] BR-17

Types: dispute hold (automatic), risk hold (FRAUD), reconciliation hold (PAY-008), ops manual hold. Any active hold blocks payout. Release only by resolution or authorised command.

### DISP-004 — Appeal
Disputes · P · [CONFIRMED] DEC-057 as adopted by PD-43

The sender or the traveler may appeal once within `CFG-APPEAL-WINDOW-DAYS`; a claim raised by the recipient is appealed by the sender, and the recipient sees the outcome on the delivery page [CONFIRMED, PD-55]; decided by a senior administrator who did not make the original decision; outcome final in-platform. A reversal never edits earlier records: it posts compensating ledger entries and creates new refunds, payable items or dues as needed (resolves PRD v1.0 UD-10). Account-suspension appeals follow the same path.

### DISP-005 — Custody resolution
Disputes / Operations · P · [CONFIRMED] PRD v1.0 WF-1, WF-10

When a traveler holding a parcel is suspended, unreachable or cancels after pickup, or a restriction affects a CONFIRMED or IN_FULFILMENT booking (AUTH-005), or ops reopens a false delivery (PD-28), ops opens a custody-resolution case with scoped authority to arrange handback, redelivery or return, using the normal handover codes. No state is forced without a verified handover.

## 4.15 Ratings and reliability

### RATE-001 — Mutual ratings
Users · P · [PROPOSED] policies §11

After DELIVERED (or terminal), sender and traveler rate each other 1–5 with optional tags. Ratings visible after both submit or after `CFG-RATING-WINDOW-DAYS`. Shown as an average with count on matching results.

### RATE-002 — Reliability record
Users / Fraud · P · [CONFIRMED] policies §8, §9 incl. "degrade profile rating"

Marks for traveler cancellation, traveler no-show and traveler-caused missed handover. Marks lower the displayed reliability score and ranking. The reliability score is the number of non-voided marks within `CFG-RELIABILITY-WINDOW-DAYS` (fewer ranks higher, MATCH-002); it is shown separately from the star rating and never blended into it [CONFIRMED, marketplace specification OP-19]; `CFG-RELIABILITY-SUSPEND-THRESHOLD` marks in `CFG-RELIABILITY-WINDOW-DAYS` → automatic restriction (reason `RELIABILITY`) and ops review; the review lifts the restriction, keeps it, or suspends the account. Delay outside the traveler's control does not create a mark.

## 4.16 Fraud and risk

### FRAUD-001 — Risk rules and flags
Fraud · P · [RECOMMENDED] rule set; framework [CONFIRMED, PRD v1.0 WF-10]

Initial rules: duplicate identity document; many accounts per device; OTP abuse; refresh-token reuse; ticket name mismatch; repeated packing-time gaps; repeated cash disputes; repeated claims by the same sender; claims against one traveler reaching `CFG-TRAVELER-CLAIM-TOTAL` within `CFG-RELIABILITY-WINDOW-DAYS` (`TRAVELER_CLAIM_TOTAL`, PD-10); traveler with many exceptions; repeated mismatch declines; sender and traveler repeatedly paired with off-platform signs; recipient number equal to traveler number. Each flag has severity; high severity → automatic restriction pending review.

### FRAUD-002 — Manual review and restrictions
Fraud / Operations · P · [CONFIRMED] PRD v1.0 FR-ADM-03/05

Ops queue of flags; actions: dismiss, restrict, suspend, require re-KYC, hold payouts. All audited.

## 4.17 Support

### SUP-001 — Support cases
Support · A (minimal), P · [CONFIRMED] PRD v1.0 FR-SUP-01..06

Users open a case from any booking or from Help, with category and description. Case states: OPEN → IN_PROGRESS → WAITING_ON_USER → RESOLVED → CLOSED. Cases about custody, disputes, fraud or payments escalate to the matching workflow. Support hours [TBD, OQ-14].

### SUP-002 — Controlled intervention
Support / Admin · P · [CONFIRMED] PRD v1.0 FR-SUP-05/06

Support uses defined commands only (resend recipient link, extend payment window once by up to `CFG-PAY-WINDOW-MAX-EXTENSION` only if departure minus the new deadline is still ≥ `CFG-BOOKING-CUTOFF`, cancel pre-pickup with reason (CANCELLED_BY_SYSTEM, `SUPPORT`), open dispute on behalf). Ops additionally has: regenerate handover codes with reason, issue a one-time delivery code during a dual messaging outage (PD-29). No workflow invariant can be bypassed.

## 4.18 Admin and operations

| ID | Feature | Phase | Status |
|---|---|---|---|
| ADMIN-001 | Staff authentication with OTP plus TOTP 2FA, role-based access per §3.5, session timeout `CFG-STAFF-SESSION-IDLE`, on a separate admin hostname | A, P | [CONFIRMED] PD-02 |
| ADMIN-002 | Operations dashboard: today's pickups and deliveries, overdue, sync-overdue and pending-sync handovers, "handed over — waiting for network" claims, exceptions, queues (KYC, tickets, disputes, flags, mismatch declines, custody resolution, route-distance fallbacks, reconciliation) with counts and ageing | A, P | [CONFIRMED] PD-04, PD-27, PD-37 |
| ADMIN-003 | User search and detail (masked personal data, reveal with reason and audit), restrict / suspend / lift restriction (never `DUES`, PD-58) / reinstate suspended account commands | A, P | [CONFIRMED] |
| ADMIN-004 | KYC and ticket review queues (KYC-002, TRIP-002) | A, P | [CONFIRMED] |
| ADMIN-005 | Shipment, trip, booking and delivery monitoring with full event history (TRACK-002) | A, P | [CONFIRMED] |
| ADMIN-006 | Finance console: ledger by party, dues, payouts (statements and legs) and holds, refunds, UNKNOWN money states, reconciliation items, write-offs, compensation reserve balance and top-up command | P | [CONFIRMED] |
| ADMIN-007 | Configuration and emergency switches. **Pilot:** every `CFG-*` value in Appendix A is stored with change history, but changed through a reviewed change to versioned configuration with the product owner as the second approver (no config UI). **Emergency switches** (PD-40: `SWITCH-NEW-BOOKINGS`, `SWITCH-MODE-TRAIN`, `SWITCH-MODE-BUS`, `SWITCH-MODE-CAR`, `SWITCH-PAY-ONLINE`, `SWITCH-PAY-CASH-PICKUP`, `SWITCH-PAY-COD`, `SWITCH-CITY-PAIR`, `SWITCH-PAYOUTS`, `SWITCH-TRAVELER-ONBOARDING`) **are in the console**: pause needs one senior administrator, resume needs two; every change audited; switches affect new actions only (BR-44). Publish-time checks: trip publish checks `SWITCH-MODE-<mode>` (TRIP-001); parcel publish checks `SWITCH-NEW-BOOKINGS` and `SWITCH-CITY-PAIR` (SHIP-003); either off → `SERVICE_PAUSED`. **`SWITCH-TRAVELER-ONBOARDING` off** rejects, with `SERVICE_PAUSED`: creating a traveler profile, adding a vehicle, opting into cash for the first time, and publishing a trip by a traveler who has never had a PUBLISHED trip. Existing travelers are unaffected. | A, P | [CONFIRMED] PD-04, PD-40 |
| ADMIN-008 | Audit log viewer: filter by actor, entity, action, date. **Pilot:** read-only views for the senior administrator | A, P | [CONFIRMED] PD-04 |
| ADMIN-009 | Reports: daily operations, KPIs (Section 11), finance summaries. **Pilot:** CSV exports of read-only views | P | [CONFIRMED] PD-04 |
| ADMIN-010 | Master data: stations, cities, city-pair distances, meeting points, distance bands, price table, prohibited categories. **Pilot:** maintained as reviewed seed data, no editing UI | A, P | [CONFIRMED] PD-04 |

Acceptance criteria common to all admin features:
- Given a staff user without the role, when they call the command, then it returns 403 and the attempt is logged.
- Given any successful staff command, then an audit record exists with actor, reason code, before and after state.

## 4.19 Privacy and incidents

### PRIV-001 — Consent and notices
Privacy · A, P · [CONFIRMED] PRD v1.0 FR-PRV-01

Versioned terms and privacy notice accepted at sign-up; WhatsApp opt-in; recipient privacy notice on the delivery link; KYC purpose notice before KYC. Re-consent on material changes.

### PRIV-002 — Data access, correction and deletion requests
Privacy · P · [CONFIRMED] PRD v1.0 FR-PRV-02/03/04

User can download their data and request correction or deletion from Settings. Requests tracked with deadlines `CFG-PRIVACY-REQUEST-SLA-DAYS` [TBD, counsel under DPDP]. Deletion follows AUTH-006.

### PRIV-003 — Retention and legal hold
Privacy · P · [CONFIRMED] PRD v1.0 FR-PRV-04/05; periods [TBD, counsel/CA]

| Data | Proposed retention |
|---|---|
| OTP challenges | 30 days |
| Session records | 90 days after expiry |
| KYC outcome and references (not raw images unless required) | Life of account + period required by law [TBD] |
| Evidence photos | `CFG-EVIDENCE-RETENTION-DAYS` after delivery terminal, longer if disputed or under legal hold |
| Financial and ledger records | As required by tax law [TBD, CA] |
| Call metadata | 180 days [PROPOSED] |
| Recipient personal data (name, phone on the parcel) | [TBD, counsel] |
| Live location (D-14, PD-57) | Never stored |
| Audit logs | Minimum as required by law [TBD]; never shorter than financial records |

Legal hold prevents deletion of any linked record.

### INC-001 — Security incident record
Privacy / Admin · P · [CONFIRMED] PRD v1.0 FR-INC-01..03

Incident log with severity, timeline, affected data, actions, notifications made. Reporting obligations to authorities and affected users [TBD, counsel: DPDP and CERT-In timelines].

---

# SECTION 5 — USER EXPERIENCE AND JOURNEYS

This section defines functional UX requirements. Visual design is not finalised and needs a separate design pass [TBD].

## 5.1 Platform principles

- Mobile-first responsive website; every handover screen must work one-handed on a phone [CONFIRMED, D-10].
- Supported browsers: current and previous major versions of Chrome on Android and Safari on iOS; desktop Chrome, Edge, Safari [PROPOSED].
- English and Hindi [PROPOSED].
- Accessibility target WCAG 2.1 AA [PROPOSED].
- Handover screens: large code display, large buttons, works in bright light, minimal typing.

## 5.2 Sender journey

| Step | User action | Screen | Shown | System response | Failure → recovery |
|---|---|---|---|---|---|
| 1 | Opens site, enters phone | Login | Phone field (code comes on WhatsApp) | Sends OTP | Not received → resend / support |
| 2 | Enters code | OTP | Code boxes, timer | Creates account / session | Wrong code → attempts left |
| 3 | Taps Send | New parcel | Form (SHIP-001), live price | Autosaves draft | Validation errors inline |
| 4 | Taps Publish | KYC (first time) | Why KYC, methods | Runs KYC | In review → "We'll notify you"; draft kept |
| 5 | Reviews matches | Matches | Trip cards with concrete stops, halt times and a price per trip (MATCH-001) | Ranked list | No match → parcel stays open, alert when a trip appears (MATCH-005) |
| 6 | Requests up to 3, and/or reviews offers from Travel Partners | Requests & offers | Status per request; offers with price and stops | Notifies travelers; acceptance per BOOK-002 / BOOK-008 | Short halt → acknowledge warning; expired → request others |
| 7 | Traveler accepts; pays (online) | Pay | Amount, countdown | Provider checkout | Failure → retry; window missed → back to matches |
| 8 | Packs parcel | Pack | Camera steps, booking code | Uploads photos | Upload fails → retries 10 min |
| 9 | Goes to seat / point | Handover | Coach & seat, running status, call button, pickup code | Verifies code | Late / missed → no-show rules |
| 10 | Tracks | Tracking | Timeline, ETA | Updates | Delay → cancel option only before pickup |
| 11 | Delivered | Done | Photo, rate traveler, claim button | Starts dispute window | Problem → DISP-001 |

## 5.3 Traveler journey

| Step | User action | Screen | Shown | System response | Failure → recovery |
|---|---|---|---|---|---|
| 1 | Login | Login/OTP | — | Session | As above |
| 2 | Taps Travel | Onboarding | Checklist: KYC, (car docs), payout account | Runs checks | Rejected → reason, retry |
| 3 | Creates trip | New trip | Form (TRIP-001) | Validates; ticket check | Ticket mismatch → ops review |
| 4 | Receives request, or browses matching open parcels (MATCH-006) | Request detail / Open parcels | Parcel facts, earnings, payment method | Offer sent (BOOK-008) | Offer limit reached → message |
| 5 | Accepts a request (or the sender accepts their offer) | Confirm | Summary | Atomic accept (BOOK-002) | Already booked / too soon / custody cap → message |
| 6 | Day of travel | Handover list | Next pickup, sender first name, call | Approach alerts | Sender no-show → HAND-009 |
| 7 | Pickup | Pickup | Checklist: seal, size, inspect option, cash, "show my code / enter their code" | Custody transfer | Refuse → decline with reason; no network → saved, verified on reconnect |
| 8 | Delivery | Delivery | Recipient first name, COD amount, code entry | Delivered | Recipient absent → HAND-008 |
| 9 | Earnings | Earnings | Pending, on hold, paid, dues | Payout after window | Hold → reason shown |

## 5.4 Recipient journey

Receives WhatsApp link → opens delivery page (no account) → enters the one-time code sent to their phone (first time on that device, PD-12) → sees ETA, seat or point, COD amount, call button → taps to reveal codes → meets traveler → gives their code or enters the traveler's code → sees "Delivered" and photo → may report a problem within the window.

## 5.5 Admin journey

Login with 2FA → dashboard queues → open item (KYC, ticket, dispute, flag, mismatch decline, overdue delivery, reconciliation) → review evidence and history → execute command with reason → affected users notified → item closed → audit trail visible.

## 5.6 Navigation structure

- **User:** Home (Send / Travel tabs) · My parcels · My trips · Bookings · Earnings & dues · Notifications · Help · Profile & settings.
- **Recipient:** single delivery page.
- **Admin:** Dashboard · Users · KYC · Tickets · Trips · Parcels · Bookings · Deliveries · Disputes · Risk · Finance · Reports · Config · Master data · Audit.

## 5.7 States every screen must handle

| State | Requirement |
|---|---|
| Loading | Skeleton or spinner within 300 ms; no blank screens |
| Empty | Explain what goes here and the next action ("Post your first parcel") |
| Error | Plain-language message, error code for support, retry where safe |
| Offline | Banner; handover screens keep captured photos and code entries saved on the device (surviving a reload) and retry; code entries show "Saved — will verify when you're back online" (PD-27) |
| Confirmation dialogs | Required for: publish, accept, cancel, decline pickup, cash received, raise dispute, delete account |
| Session expiry | Return to the same screen after re-login; drafts preserved |

## 5.8 Design decisions still needed [TBD]

Visual identity, illustration of seat/coach finding, Hindi copy, the in-page camera UX on low-end Android, and the accessible pattern for 6-digit code entry.

---

# SECTION 6 — BUSINESS RULES AND SYSTEM WORKFLOWS

## 6.1 Authoritative business rules

| ID | Rule | Status |
|---|---|---|
| BR-01 | Account status and KYC status are separate. | [CONFIRMED] PRD v1.0 |
| BR-02 | Only KYC-verified, active users with eligible trips appear in matching. | [CONFIRMED] |
| BR-03 | Traveler eligibility is re-checked at acceptance. | [CONFIRMED] |
| BR-04 | Shipment, trip, booking, payment, delivery and payout have separate state machines. | [CONFIRMED] |
| BR-05 | A confirmed booking creates exactly one delivery. | [CONFIRMED] |
| BR-06 | No client-side action can confirm a booking or payment. | [CONFIRMED] |
| BR-07 | Capacity reservation is concurrency-safe. | [CONFIRMED] |
| BR-08 | Online payment must be verified before confirmation. **Exception:** cash-at-pickup and COD bookings confirm at acceptance. | [CONFIRMED] PRD v1.0 + D-11a |
| BR-09 | Pickup and delivery require code verification by the booked traveler. | [CONFIRMED] |
| BR-10 | Packing (contents + sealed with booking code), handover and delivery photos are mandatory. | [CONFIRMED] PQ-1, D-12 |
| BR-11 | A timer never marks physical fulfilment complete. | [CONFIRMED] |
| BR-12 | Cancellation exists only before pickup; afterwards only exception, return or dispute. | [CONFIRMED] |
| BR-13 | A post-custody failure enters EXCEPTION. | [CONFIRMED] |
| BR-14 | Recipient access is scoped to one delivery. | [CONFIRMED] |
| BR-15 | Evidence access requires authorisation and is logged. | [CONFIRMED] |
| BR-16 | All state-changing commands and provider events are idempotent. | [CONFIRMED] |
| BR-17 | Any active hold blocks payout. | [CONFIRMED] |
| BR-18 | Staff actions cannot bypass state-machine rules. | [CONFIRMED] |
| BR-19 | Important actions are auditable. | [CONFIRMED] |
| BR-20 | One person, one account, one verified identity. | [CONFIRMED] D-01 |
| BR-21 | KYC is required before the first publish of a parcel or trip. | [CONFIRMED] D-02 |
| BR-22 | Declared value ≤ ₹5,000 (pilot). | [CONFIRMED] D-20 |
| BR-23 | Price is platform-set from size class × distance band. | [CONFIRMED] D-04 |
| BR-24 | Commission = max(15%, minimum) + GST, deducted from the traveler's share, online and cash. | [CONFIRMED] D-22 |
| BR-25 | First acceptance locks the parcel and cancels other requests. | [CONFIRMED] D-05 |
| BR-26 | Acceptance is rejected with `JOURNEY_TOO_SOON` when departure from the pickup stop (the earlier of schedule and latest estimate) is less than `CFG-PAY-WINDOW` + `CFG-BOOKING-CUTOFF` away for online payment, or less than `CFG-BOOKING-CUTOFF` away for cash at pickup and cash on delivery. | [CONFIRMED] DEC-051, PD-01 |
| BR-27 | PNR and phone numbers are never shown to other users. | [CONFIRMED] D-07, D-13 |
| BR-28 | Traveler may ask to see inside; sender refusal ends the booking as sender cancellation. | [CONFIRMED] D-12 |
| BR-29 | Custody transfers on code verification; photo upload may follow within the retry window. | [CONFIRMED] D-16 |
| BR-30 | Car handovers only while parked; no in-app actions while driving. | [CONFIRMED] D-19 |
| BR-31 | Online funds are held by the payment provider, never in GoParcel's bank account. | [CONFIRMED] D-11 |
| BR-32 | Ledger is append-only; no positive spendable balance. | [CONFIRMED] D-21 |
| BR-33 | Traveler dues ≥ ₹500 hide cash bookings. A person's total dues across both roles (including unpaid written-off dues of either role) ≥ ₹1,000, or any unpaid dues item older than 30 days, restricts the account automatically (reason `DUES`); the restriction lifts automatically when neither trigger is met, and staff cannot lift it. | [CONFIRMED] D-21, PD-58 |
| BR-34 | Liability follows the seal-based fault table; GoParcel compensates the sender first, then recovers. | [CONFIRMED] D-17 |
| BR-35 | Payout per delivery after the dispute window (48–72 h). | [CONFIRMED] D-18 |
| BR-36 | COD collects only the delivery price. | [CONFIRMED] D-11a |
| BR-37 | Transport modes at launch: train, bus, car. | [CONFIRMED] D-06a |
| BR-38 | GoParcel never credits a traveler with money it has not collected (compensation and earnings funded by sender dues are credited when the dues are paid). | [CONFIRMED] RV-02, PD-06 |
| BR-39 | The sender is the primary customer. Where a rule is unclear: protect the sender's money and parcel first; pay the partner fairly for work done; never break BR-38. | [CONFIRMED] PD-41 |
| BR-40 | From a handover's scheduled time until its sync deadline, cancellation and no-show reports about that handover are held as "pending sync" and applied only if no verification arrived by the deadline. | [CONFIRMED] PD-27 |
| BR-41 | Delivery and return handovers are never blocked by account status; pickup is blocked for a traveler not ACTIVE with KYC VERIFIED, or a SUSPENDED sender. | [CONFIRMED] PD-26 |
| BR-42 | Handover codes are never sent in WhatsApp, SMS or any other message; they are shown only in the app or on the recipient page after the recipient OTP. | [CONFIRMED] PD-12 |
| BR-43 | Outcomes (lost, damaged, returned, abandoned) follow fault, as in Appendix C.8.1. | [CONFIRMED] PD-33 |
| BR-44 | Emergency switches affect new actions only; existing bookings continue. | [CONFIRMED] PD-40 |
| BR-45 | In-person declines at a handover (inspection refused, mismatch, cash not paid) are not reports: both people are present, so they apply immediately and are not held as pending sync. | [CONFIRMED] PD-54 |

## 6.2 Key workflows

### WF-A — Accept booking (request or offer)
1. **Trigger:** traveler taps Accept on a request, or sender taps Accept on an offer. 2. **Preconditions:** booking REQUESTED or OFFERED, parcel OPEN, both parties eligible. 3. **Logic:** BOOK-002 transaction. 4. **Transitions:** booking → ACCEPTED_AWAITING_PAYMENT / CONFIRMED; other REQUESTED and OFFERED bookings for the parcel → CANCELLED_BY_SYSTEM; parcel → LOCKED; capacity reserved. 5. **Success:** the other party notified. 6. **Failure:** `JOURNEY_TOO_SOON`, `CAPACITY_UNAVAILABLE`, `ALREADY_BOOKED`, `ACCOUNT_SUSPENDED`, `ACCOUNT_RESTRICTED`, `DUES_BLOCKED`, `KYC_REQUIRED`, `NO_LONGER_MATCHES`, `CUSTODY_CAP_REACHED`, `REQUEST_EXPIRED`, `SHORT_HALT_NOT_ACKNOWLEDGED`, `SERVICE_PAUSED`; no change. 7. **Recovery:** accepting party sees reason; the other party is unaffected. 8. **Audit:** booking events, capacity change.

### WF-B — Online payment confirmation
1. **Trigger:** verified provider event or poll result. 2. **Preconditions:** attempt PENDING, booking ACCEPTED_AWAITING_PAYMENT. 3. **Logic:** verify signature, amount, order; within window → confirm; after window → refund. 4. **Transitions:** attempt → SUCCEEDED; booking → CONFIRMED; delivery created. 5. **Failure:** mismatch → reconciliation item. 6. **Recovery:** finance resolves. 7. **Audit:** raw event stored.

### WF-C — Pickup (custody transfer)
Per HAND-004. Transitions: delivery PENDING_PICKUP → IN_TRANSIT; booking → IN_FULFILMENT; parcel → IN_DELIVERY; cash ledger entry if applicable. Failure: code lockout, decline, no-show. Audit: custody event, code attempts, photos.

### WF-D — Delivery
Per HAND-006. Transition IN_TRANSIT → DELIVERED; dispute window starts; payout state PENDING_WINDOW.

### WF-E — Payout
Per PAY-006. Trigger: the daily run. Items PENDING_WINDOW → ELIGIBLE → IN_PAYOUT → PAID; one statement per person with up to two legs (ESCROW, MERCHANT). Failure: hold, beneficiary failure, funding failure; a failed leg returns only its own items to ELIGIBLE. Audit: ledger entries, provider references per leg.

### WF-F — Dispute
Per DISP-001/002. Hold placed → investigation → decision → ledger/refund effects → optional appeal → booking COMPLETED.

## 6.3 Payout state machines [CONFIRMED, PD-09, PD-32, PD-34]

**Payable item** (one per amount owed to a person):

```mermaid
stateDiagram-v2
  [*] --> PENDING_WINDOW: credit created (earning at delivery, credit funded by payout or compensation netting)
  [*] --> ELIGIBLE: credit with no waiting window (credit funded by a dues payment link, traveler share of an online cancellation fee, sender compensation or cash price back once the decision is final)
  PENDING_WINDOW --> ON_HOLD: dispute / risk / reconciliation / manual hold
  ON_HOLD --> PENDING_WINDOW: hold released, window not over
  ON_HOLD --> ELIGIBLE: hold released, window over
  PENDING_WINDOW --> ELIGIBLE: window passed, no hold
  ELIGIBLE --> ON_HOLD: hold placed
  ELIGIBLE --> IN_PAYOUT: included in a daily statement
  IN_PAYOUT --> PAID: its leg PAID or SETTLED_INTERNALLY
  IN_PAYOUT --> ELIGIBLE: its leg FAILED
  PENDING_WINDOW --> VOID: reversed by dispute or review outcome / failed funding leg / appeal reversal
  ON_HOLD --> VOID: reversed by dispute or review outcome / failed funding leg / appeal reversal
  ELIGIBLE --> VOID: reversed by dispute or review outcome, before it enters a payout
```

**Payout leg** (up to two per person per daily run: ESCROW and MERCHANT):

```mermaid
stateDiagram-v2
  [*] --> PLANNED
  PLANNED --> SETTLED_INTERNALLY: net amount zero (dues absorbed everything)
  PLANNED --> SUBMITTED: transfer instructed
  SUBMITTED --> PAID
  SUBMITTED --> FAILED
  SUBMITTED --> UNKNOWN: provider timeout
  UNKNOWN --> PAID: provider confirms
  UNKNOWN --> FAILED: provider confirms failure
```

## 6.4 Exception handling summary

| Exception | Handling | Ref |
|---|---|---|
| Payment window missed | Booking PAYMENT_EXPIRED, parcel OPEN | BOOK-004 |
| Late payment success | Automatic refund | PAY-002 |
| Traveler cancels before pickup | Full refund, mark, re-match | BOOK-006 |
| Sender no-show | Late-cancel rules, traveler compensated | HAND-009 |
| Sender refuses inspection | Sender cancellation | HAND-004 |
| Traveler declines for mismatch | CANCELLED_AT_PICKUP; online sender refunded immediately; ops decides fault (sender fault → late amount as dues) | HAND-004, PD-30 |
| Cancellation or no-show reported while a handover may be queued offline | Held as "pending sync" until the sync deadline | BOOK-005, HAND-004, PD-27 |
| WhatsApp down at delivery | Ops verifies recipient by masked call and issues a one-time code | HAND-006, PD-29 |
| Recipient proves a "delivered" parcel never arrived | Ops reopens custody under the dispute (two approvers), then custody resolution | HAND-006, DISP-005, PD-28 |
| Provider unreachable at payment deadline | Reserved up to 15 min, then expired; later capture refunded | BOOK-004, PD-31 |
| Lost / returned / abandoned money | Follows fault | Appendix C.8.1, PD-33 |
| Recipient misses delivery | Missed-handover flow | HAND-008 |
| COD refusal | Return, sender dues | PAY-004 |
| Lost / damaged | Claim and fault table | DISP-002 |
| Traveler suspended with parcel | Custody resolution | DISP-005 |
| Delivery overdue | Escalation, never auto-complete | HAND-013 |
| Provider outage | Retry, fallback channel, user message | Section 8 |

---

# SECTION 7 — NON-FUNCTIONAL REQUIREMENTS

All numbers below are **[PROPOSED]** targets for the controlled pilot, to be confirmed by the product owner and revised after load testing.

| ID | Category | Requirement |
|---|---|---|
| NFR-PERF-01 | Performance | API p95 latency ≤ 500 ms for reads, ≤ 1 s for writes, measured server-side |
| NFR-PERF-02 | Performance | Matching search p95 ≤ 1.5 s for a city pair with up to 500 published trips |
| NFR-PERF-03 | Performance | First contentful paint ≤ 2.5 s on a mid-range Android over 4G |
| NFR-PERF-04 | Performance | OTP delivered within 30 s for 95% of requests |
| NFR-SCALE-01 | Scalability | Pilot sizing: 5,000 users, 500 bookings/day, 50 concurrent handovers; scale vertically first, then extract modules only with evidence [CONFIRMED approach, ARCH-08] |
| NFR-AVAIL-01 | Availability | 99.5% monthly for user-facing APIs during pilot; planned maintenance outside 06:00–23:00 IST |
| NFR-REL-01 | Reliability | No lost state transitions: every command either commits fully or not at all |
| NFR-REL-02 | Reliability | Background jobs at-least-once with idempotent handlers; dead-letter after bounded retries |
| NFR-SEC-01 | Security | TLS 1.2+ everywhere; HSTS |
| NFR-SEC-02 | Security | Encryption at rest for database and object storage; field-level encryption for PNR, document numbers, phone numbers |
| NFR-SEC-03 | Security | OWASP ASVS Level 2 as the verification baseline |
| NFR-SEC-04 | Security | Secrets in a managed secret store; never in the repository |
| NFR-SEC-05 | Security | Rate limiting on OTP, code entry, recipient link and all write endpoints |
| NFR-PRIV-01 | Privacy | Personal data visible only per §3.5; staff reveals logged |
| NFR-PRIV-02 | Privacy | No personal data in logs, URLs or analytics events |
| NFR-DATA-01 | Data integrity | Money as integer paise; database constraints for state uniqueness and non-negative capacity |
| NFR-DATA-02 | Data integrity | Ledger immutability enforced at database level |
| NFR-BACKUP-01 | Backup | Daily backups with point-in-time recovery; RPO ≤ 1 h, RTO ≤ 8 h; restore tested before pilot |
| NFR-OBS-01 | Observability | Structured logs with request ID; metrics for latency, errors, queue depth, provider failures; alerts on payment-webhook failures, notification failure rate, overdue deliveries |
| NFR-OBS-02 | Observability | Error tracking with release tagging |
| NFR-OBS-03 | Observability | Product analytics events for every funnel step and state change needed by Section 11 KPIs, using pseudonymous IDs and no personal data |
| NFR-MAINT-01 | Maintainability | Business rules inside domain modules, separate from controllers and UI; modules expose contracts only [CONFIRMED, ARCH-06] |
| NFR-MAINT-02 | Maintainability | Unit tests for every state transition and pricing/ledger calculation; integration tests for concurrency (BOOK-007) |
| NFR-COMPAT-01 | Compatibility | Browsers per §5.1; minimum screen width 320 px |
| NFR-ACC-01 | Accessibility | WCAG 2.1 AA for user-facing screens |
| NFR-EXT-01 | Extensibility | New transport modes, payment providers and notification channels added through configuration and adapters without changing domain rules |
| NFR-COST-01 | Cost | Infrastructure sized for minimal budget; no additional infrastructure (for example Redis, queues) without a measured need [RECOMMENDED] |

---

# SECTION 8 — INTEGRATIONS AND EXTERNAL DEPENDENCIES

All integrations sit behind provider ports with adapters [CONFIRMED, ARCH-07]. **No specific vendor is confirmed.**

| ID | Integration | Purpose | Data exchanged | Failure handling | Status |
|---|---|---|---|---|---|
| INT-01 | WhatsApp Business Platform (Meta WhatsApp Cloud API, direct; PD-59) | OTP and notifications | Phone, template ID, parameters | Retry; dead-letter with ops alert; messaging incident when WhatsApp is down (PD-29) | [CONFIRMED channel] vendor [TBD] |
| INT-02 | SMS gateway with DLT registration | **Not used** (PD-59) | — | — | Reserved: SMS may be added back by a new PD |
| INT-03 | KYC provider (DigiLocker / offline e-KYC, document checks, liveness, face match) | KYC-001, KYC-005 | Consent, document data, selfie, results | Queue and retry; manual review fallback | [PROPOSED]; method subject to counsel |
| INT-04 | Payment provider with escrow / split settlement, payouts, account validation | PAY-001..008, KYC-004 | Orders, payments, webhooks, refunds, transfers, beneficiary checks | Webhook + polling; reconciliation; no confirmation on mismatch | [CONFIRMED model] vendor [TBD] |
| INT-05 | Masked calling provider | NOTIF-003 | Party numbers, virtual number, call metadata | Show "Calling unavailable"; template messages remain | [CONFIRMED] vendor [TBD] |
| INT-06 | Train running status / schedule data | HAND-002, TRIP-001, PRICE-001 | Train number, date; schedule with each stop's arrival, halt time and **distance from origin** (PD-37); ETA | Schedule: ops-entered stops with city-pair distance fallback, trip flagged; ETA: hide, rely on traveler updates | [CONFIRMED need] vendor and terms [TBD] |
| INT-07 | Maps, geocoding and **road routing distance** | Meeting points, station coordinates, bus and car route distance for pricing (PD-37) | Coordinates, place names, distance between consecutive stops | Cached segment distances; city-pair distance fallback with ops flag | [CONFIRMED need, PD-37] vendor [TBD] |
| INT-08 | Object storage | Evidence photos, tickets | Encrypted files | Upload retry; integrity check on read | [RECOMMENDED] Supabase Storage (fits ARCH-04) |
| INT-09 | OCR for tickets | TRIP-002 | Ticket image → text | Manual review | [PROPOSED] |
| INT-10 | Error tracking and monitoring | NFR-OBS | Errors, metrics (no personal data) | Non-blocking | [RECOMMENDED] |

Security for all integrations: credentials in the secret store, webhook signature verification, IP allow-listing where offered, least-privilege API keys, timeouts on every call, circuit breaking on repeated failure [RECOMMENDED].

---

# SECTION 9 — DATA AND INFORMATION REQUIREMENTS

Conceptual model only. Physical schema, Prisma models and migrations are out of scope for this document.

## 9.1 Core entities

| Entity | Key attributes | Owner module |
|---|---|---|
| User | id, phone (encrypted), status, consent versions, language, created_at | Identity / Users |
| OtpChallenge | phone hash, channel, code hash, expiry, attempts, consumed_at | Identity |
| Session | user, device, refresh family, expiry, revoked_at | Identity |
| KycRecord | user, status, method, legal name, DOB, doc type, doc last4, provider ref, face score, decided_by | KYC |
| Vehicle | user, registration no. (encrypted), licence ref, insurance expiry, status | Travelers / KYC |
| Beneficiary | user, type (bank/UPI), masked details, provider ref, verified_at | Payments |
| Station / City / MeetingPoint | name, code, type, PostGIS point, city | Routes |
| CityPairDistance / SegmentDistance | city pair → distance (ops-maintained); stop pair + mode → routed distance (cache) | Routes |
| Trip | traveler, mode, train no., coach/seat (encrypted), PNR (encrypted), vehicle, status (incl. WITHDRAWN), cash switch | Routes |
| TripStop | trip, station/meeting point, order, scheduled arrival/departure, halt minutes, distance from origin, distance source | Routes |
| TripCapacity | trip, size class, slots total/used, weight cap/used | Routes |
| TicketProof | trip, file ref, OCR result, verification status | Routes |
| Shipment | sender, origin city, destination city, size, weight, category, description, declared value, fragile, window, recipient name/phone (encrypted), consent flag, status | Shipments |
| Declaration | shipment, text version, signed_at, typed name | Shipments |
| Quote | parcel, trip, pickup stop, delivery stop, route distance and source, price, commission, GST, traveler earning, config versions, valid_until | Pricing |
| Booking (request or offer) | shipment, trip, **initiator (SENDER / TRAVELER)**, pickup stop, delivery stop, quote, payment method, status, cancel_reason, short-halt acknowledgement, expiry and payment deadlines, idempotency key | Booking |
| CancellationReview | booking, raised_by, reason, evidence, status, decision (SENDER_FAULT / NO_FAULT), decided_by | Booking |
| PaymentAttempt | booking, provider order, amount, status, captured_at, raw events | Payments |
| Delivery | booking, status, pickup and delivery stops, recipient link token (protected), handover and sync deadlines, dispute window end | Courier |
| HandoverCode | delivery, stage, side (counterparty / traveler), code (encrypted + keyed hash), attempts, locked, regenerations | Courier |
| HandoverClaim | delivery, stage, party, "handed over — waiting for network" time | Courier |
| CustodyEvent | delivery, type, actor, server verification time, device claim time, flags | Courier |
| Evidence | delivery, stage, storage key, checksum, captured_at, uploaded_at | Courier |
| CashConfirmation | delivery, stage, amount, confirmed_by, disputed | Payments |
| LedgerEntry | party, account, amount (paise), direction, cause type/id, actor, created_at | Ledger |
| DuesItem | person, role, source, amount, paid amount, created_at, written_off | Ledger |
| ContingentCredit | traveler, amount, linked dues item, funded amount, status | Ledger |
| PayableItem | person, source, funding (ESCROW / MERCHANT), booking, amount, window end, status | Payments |
| Payout (statement) | person, run date, gross, dues netted, withholding, net | Payments |
| PayoutLeg | payout, funding source, amount, reference, status, provider ref | Payments |
| DuesPaymentLink | person, amount, status, provider ref (one open per person) | Payments |
| Refund | payment, amount, reason, status | Payments |
| Dispute / Appeal | delivery, raised_by, type, claim amount, status, decision, decided_by | Disputes |
| Hold | target, type, reason, placed_by, released_at | Disputes |
| Rating / ReliabilityMark | rater, ratee, booking, score, tags / type | Users |
| RiskFlag | subject, rule, severity, status | Fraud |
| SupportCase | user, booking, category, status | Support |
| Notification | recipient, channel, template, status, attempts | Notifications |
| AuditLog | actor, action, entity, before, after, reason, time | Admin |
| ConfigValue | key, value, changed_by, approved_by, history | Admin |
| EmergencySwitch | switch name, scope (e.g. city pair), state, changed_by, approved_by, history | Admin |
| Incident / PrivacyRequest | type, status, timeline | Privacy |

## 9.2 Key relationships

```mermaid
erDiagram
  USER ||--o| KYC_RECORD : has
  USER ||--o{ TRIP : travels
  USER ||--o{ SHIPMENT : sends
  TRIP ||--|{ TRIP_STOP : has
  TRIP ||--|{ TRIP_CAPACITY : offers
  SHIPMENT ||--o{ BOOKING : requested_as
  TRIP ||--o{ BOOKING : receives
  BOOKING ||--o| PAYMENT_ATTEMPT : paid_by
  BOOKING ||--o| DELIVERY : creates
  DELIVERY ||--|{ CUSTODY_EVENT : records
  DELIVERY ||--o{ EVIDENCE : holds
  DELIVERY ||--o{ DISPUTE : may_have
  USER ||--o{ LEDGER_ENTRY : owns
  BOOKING ||--o{ LEDGER_ENTRY : causes
  USER ||--o{ PAYOUT : receives
```

## 9.3 Data rules

- **Ownership:** each entity is written only by its owner module; other modules read through contracts [CONFIRMED, ARCH-06].
- **Sensitive data:** phone numbers, PNR, seat, document numbers, recipient details, KYC data, beneficiary details. Encrypted at field level and masked in admin by default.
- **Never stored:** full Aadhaar number; OTP or handover codes in plain text; live location.
- **Lifecycle and retention:** per PRIV-003.
- **Audit:** every state change and staff action (TRACK-002, ADMIN-008).
- **Deletion:** anonymise personal fields, keep financial, ledger, tax and legally held records (AUTH-006).

---

# SECTION 10 — SECURITY, COMPLIANCE AND LEGAL

**This section is not legal or tax advice.** It lists areas for review by counsel and a CA, which the product owner has agreed to arrange (PC-02). Nothing here is a confirmed legal requirement unless counsel confirms it.

## 10.1 Laws that apply to most Indian digital businesses (counsel to confirm specifics)

| Area | Why it matters to GoParcel |
|---|---|
| Digital Personal Data Protection Act, 2023 and its Rules | Consent, notices, purpose limitation, data-principal rights, breach notification; recipients are data principals whose data the sender provides |
| Information Technology Act, 2000 and intermediary rules | Grievance officer, user terms, takedown and cooperation obligations, reasonable security practices |
| CERT-In directions | Incident reporting timelines and log retention |
| GST law | GST on commission; invoicing; possible e-commerce operator obligations |
| Income-tax law | Possible TDS on payments to travelers through an e-commerce operator |

## 10.2 Requirements that depend on GoParcel's exact model

| Topic | Question for counsel / CA | Affects |
|---|---|---|
| Aadhaar use | Permitted verification routes for a private platform; alternatives that must be offered; storage limits | KYC-001 |
| Payments | Whether provider-held split settlement keeps GoParcel outside payment-aggregator authorisation; whether dues payments raise prepaid-instrument issues | PAY-001..010, LEDGER-001 |
| Cash collection | Tax treatment of cash collected by travelers and commission recovered later | PAY-003/004 |
| Car carriage | Whether carrying parcels for payment in a private car needs permits under motor vehicle law (car stays in the pilot, PD-22; clearance is a pilot gate item) | TRIP-001 car, R-01 |
| Funds-flow model | Whether the money model in PD-07 / Architecture §8.5 is acceptable (pilot gate item, PD-36) | PAY-001..010 |
| Tax on travelers' earnings | TDS on payments to travelers (including cash bookings GoParcel never holds), PAN collection, GST on fees | PAY-006, KYC-004, `CFG-TDS-ENABLED` |
| Train and bus carriage | Railway and bus operator rules on carrying goods for others as personal luggage | TRIP-001 |
| Consumer protection / e-commerce rules | Whether GoParcel is a marketplace e-commerce entity with obligations (grievance redressal, disclosures) | Terms, SUP-001 |
| Prohibited goods | Final prohibited list, reporting duties if contraband is found | SHIP-002, DISP-002 |
| Abandoned parcels | Lawful disposal or donation process | HAND-011 |
| Liability allocation | Enforceability of fault-based liability and value cap in terms of service | DISP-002 |
| Call recording | Whether masked calls may be recorded and with what notice | NOTIF-003 |
| Subscription pass (future) | Tax treatment versus commission | Phase 3 |

## 10.3 Security practices [RECOMMENDED]

Threat model per release; least-privilege staff roles with 2FA; field encryption for sensitive data; signed short-lived URLs for evidence; webhook signature checks; rate limits; dependency scanning; secrets management; audit logs protected from modification; pre-pilot penetration test focused on authentication, booking concurrency, payment webhooks, recipient links and admin access.

## 10.4 Threats and mitigations

| Threat | Mitigation |
|---|---|
| OTP abuse / account takeover | Rate limits, equal responses, selfie re-match for recovery and payout changes, session revocation |
| Fake traveler / fake trip | KYC, ticket verification with name match, car document checks |
| Contraband | Sender KYC, declaration, contents and seal photos, traveler right to ask and refuse, reporting process |
| Content swap after photo | One camera session, booking code on seal, weight check (accepted risk R-02) |
| Payment manipulation | Server-side price, verified webhooks, amount match, reconciliation |
| Cash fraud | Cash confirmation with immediate dispute, ledger dues limits |
| Recipient link leakage | Unguessable token, single delivery, rate-limited code entry, expiry |
| Staff misuse | RBAC, reasons, two-person approval for high-risk actions, immutable audit |
| Off-platform deals | Masked numbers, ratings and protection only on-platform, risk rules |

---

# SECTION 11 — SUCCESS METRICS AND KPIs

Targets are **not set**; the product owner sets them after baseline data [TBD, OQ-15]. Source for all metrics: application database events and analytics events (NFR-OBS-03) unless stated.

| KPI | Formula | Frequency | Why it matters |
|---|---|---|---|
| Active senders | Senders with ≥1 published parcel in period | Weekly | Demand |
| Active travelers | Travelers with ≥1 published trip in period | Weekly | Supply |
| Parcels published | Count DRAFT → OPEN | Daily | Demand volume |
| Trips published | Count → PUBLISHED | Daily | Supply volume |
| Match rate | Parcels with ≥1 match ÷ parcels published | Weekly | Liquidity |
| Booking conversion | Parcels reaching CONFIRMED ÷ parcels published | Weekly | Funnel health |
| Acceptance rate | Accepted ÷ requests answered | Weekly | Traveler appetite |
| Time to match | Median publish → first acceptance | Weekly | Speed |
| Successful delivery rate | DELIVERED ÷ picked up | Weekly | Reliability |
| Cancellation rate (by party) | Cancelled ÷ confirmed, split sender/traveler | Weekly | Trust |
| Missed handover rate | Missed deliveries ÷ deliveries attempted | Weekly | Seat-handover viability |
| Dispute rate | Disputes ÷ delivered | Weekly | Quality |
| Loss / damage rate | Fault-confirmed loss or damage ÷ delivered | Monthly | Trust, reserve sizing |
| Support resolution time | Median case open → resolved | Weekly | Ops quality |
| GTV | Sum of booking prices for delivered parcels | Weekly | Scale |
| Commission revenue | Sum of commission (ex GST) | Weekly | Revenue |
| Average order value | GTV ÷ delivered parcels | Monthly | Pricing |
| Payment success rate | Succeeded ÷ attempts | Daily | Checkout health |
| Refund rate | Refunded amount ÷ collected online | Monthly | Policy cost |
| Contribution margin per parcel | Commission − per-parcel variable cost (messaging, calls, KYC share, payment fees, compensation paid) | Monthly | Sustainability; sets the minimum fee |
| Cash share | Cash bookings ÷ all bookings | Monthly | Collection risk |
| Dues outstanding | Sum of traveler and sender dues | Weekly | Collection risk |
| KYC completion rate | VERIFIED ÷ started | Weekly | Onboarding friction |
| Fraud flags | Flags by rule per 1,000 bookings | Weekly | Risk |
| Verified delivery rate | Deliveries with code + photo ÷ delivered | Weekly | Evidence quality |

---

# SECTION 12 — MVP SCOPE AND ROADMAP

Team: 1–2 engineers; the admin console is cut to essential queues and commands for the pilot; Stage A runs for about 2 weeks [CONFIRMED, PD-04]. Timeline not stated. Nothing previously approved as MVP has been moved later; two-sided discovery was moved earlier (PD-23).

## 12.1 Stage A — staff alpha (simulated)

All MVP features (including those whose header says only "P") with: KYC stub, manual ticket checks, sandbox payments, simulated cash, simulated handovers (guards prevent real use), WhatsApp in test mode. **Purpose:** prove state machines, concurrency, ledger and admin flows.

## 12.2 MVP — controlled pilot

| Area | Included | Why | Risk if deferred |
|---|---|---|---|
| AUTH-001..006, USER-001..003 | Yes | Access and consent | Cannot operate |
| KYC-001..005 | Yes | Trust model depends on it | Contraband and fraud exposure |
| TRIP-001..006, ROUTE-001/002 | Yes | Supply | No marketplace |
| SHIP-001..006 | Yes | Demand | No marketplace |
| MATCH-001..006 | Yes (MATCH-005/006 moved from Phase 2, PD-23) | Core loop; liquidity | No marketplace; senders leave on no match |
| PRICE-001..003 | Yes | Revenue | — |
| BOOK-001..008 | Yes (BOOK-008 offers, PD-23) | Core loop | — |
| PAY-001..010, LEDGER-001 | Yes | Real money from first parcel | Financial loss |
| HAND-001..013 | Yes (HAND-011 disposal process pending counsel) | Custody evidence | Liability disputes |
| TRACK-001/002 | Yes | Visibility, audit | — |
| NOTIF-001..004 | Yes | Coordination | Missed handovers |
| DISP-001..005 | Yes | Claims | Unresolvable losses |
| RATE-001/002 | Yes (RATE-001 proposed) | Trust | Bad actors persist |
| FRAUD-001/002 | Yes (basic rules) | Risk | Abuse |
| SUP-001/002 | Yes | Support | — |
| ADMIN-001..010 | Yes (essential console per PD-04; config by reviewed change; emergency switches in console, PD-40) | Operations | Unmanageable ops |
| PRIV-001..003, INC-001 | Yes | Legal baseline | Regulatory exposure |

## 12.3 Phase 2

Mobile app (live final-stretch location, push), recipient pays online, free-text chat with moderation, richer reports, config editing UI with in-app approvals, more cities. (Match alerts and traveler offers moved into the MVP, PD-23.)

## 12.4 Phase 3

Bike and air modes after legal review, business accounts and bulk shipments, transit insurance, subscription pass for frequent travelers, smarter ranking.

## 12.5 Pilot readiness gate (all required)

1. Counsel and CA review items in §10.2 answered or risks explicitly accepted, and specifically:
   - counsel approval of the funds-flow model (PD-07, PD-36);
   - counsel clearance of car carriage before the first real car parcel (PD-22, R-01).
2. Payment provider integration tested end to end, including refunds, payout legs, netting, UNKNOWN resolution and reconciliation.
3. Meta business verification and WhatsApp templates approved.
4. Concurrency and idempotency tests pass.
5. High-severity penetration-test findings fixed; full threat model done.
6. Ops runbooks for missed handover, pending-sync conflicts, custody resolution, dual messaging outage (PD-29), disputes, emergency switches and incidents.
7. Database restore drill and worker-outage drill passed.
8. Compensation reserve funded (amount TBD, OQ-17).
9. All configuration values required for Stage P set (Appendix A).
10. Product owner's written approval.

---

# SECTION 13 — ASSUMPTIONS, RISKS AND DEPENDENCIES

## 13.1 Assumptions

| ID | Assumption | Status |
|---|---|---|
| A-01 | Most users have a smartphone with a camera and mobile data | Unverified |
| A-02 | Most users have WhatsApp | Unverified |
| A-03 | Small team (1–2 engineers), minimal budget | Confirmed (PD-04) |
| A-04 | F1–F9, ADRs and the full DEC register do not exist; this PRD is the baseline | Confirmed (PD-43) |
| A-05 | A payment provider offering split settlement and payouts is available to GoParcel | Unverified |
| A-06 | Train running-status data can be obtained on acceptable terms | Unverified |

## 13.2 Risk register

| ID | Risk | Type | Impact | Mitigation |
|---|---|---|---|---|
| R-01 | Car carriage before legal review | Legal | High | Counsel before first real car parcel; car can be switched off |
| R-02 | Content swap after photo (no routine inspection) | Safety/Legal | High | Camera session, seal code, weight check, right to ask, KYC, declaration |
| R-03 | GoParcel funds compensation before recovery | Financial | Medium | ₹5,000 cap, reserve, ledger recovery, insurance later |
| R-04 | Sender or recipient misses a short train halt (every scheduled stop is allowed, PD-24) | Operational | High | Accepted risk: halt time shown, short-halt warning and acknowledgement, running status and approach alerts, two-way codes, missed-handover fallback (HAND-008) |
| R-05 | Cash: unpaid fees, cash disputes, COD refusals | Financial | Medium | Opt-in, dues limits, cash confirmation, sender pays refusals, BR-38 |
| R-06 | Low liquidity on pilot routes | Product | High | Few dense routes, seed travelers, alerts in Phase 2 |
| R-07 | Off-platform deals between repeat pairs | Business | Medium | Masked numbers, on-platform protection, risk rules |
| R-08 | WhatsApp outage blocks login (no second channel, PD-59) | Technical | High | Monitoring, messaging incident (PD-29), status message; SMS can be added back through the messaging port |
| R-09 | Ticket fraud (edited images) | Fraud | Medium | Name match, OCR, ops review, PNR check once vetted |
| R-10 | Ledger or reconciliation errors | Financial | High | Append-only design, daily reconciliation, tests |
| R-11 | Personal safety at handover | Safety | High | Public places, share trip, emergency contact, ratings |
| R-12 | Unverified upstream decisions conflict with this PRD | Delivery | Low | Closed by PD-43: this PRD is the baseline |
| R-13 | Minimum fee set too low | Financial | Medium | Measure contribution margin; config value |
| R-14 | Per-trip prices (route distance, PD-37) confuse senders | Product | Low | Price on every result; estimated price on the draft; price locked at request or offer |
| R-15 | TDS and GST obligations on cash bookings GoParcel never holds | Tax | Medium | CA review (OQ-20); `CFG-TDS-ENABLED`; withholding at payout |
| R-16 | Routing or schedule distance unavailable at publish | Technical | Low | City-pair distance fallback with ops review flag |

## 13.3 External dependencies

Payment provider, KYC provider, WhatsApp (Meta Cloud API), masked calling provider, train data source (schedule with distances, running status), maps/routing provider, Supabase (database, storage), counsel, CA.

## 13.4 Unresolved decisions

See Appendix D (OQ-01 to OQ-21) and Appendix A.

---

# SECTION 14 — ACCEPTANCE CRITERIA AND TRACEABILITY

- Every feature in Section 4 carries its acceptance criteria in Given/When/Then form.
- Full mapping of requirement → source → decision → journey → phase is in Appendix E.
- PRD v1.0 requirement IDs (FR-AUTH-01 etc.) map to the new IDs in Appendix E; no v1.0 requirement was removed.

## 14.1 Product-level acceptance (pilot)

- Given a new sender, when they sign up, pass KYC, publish, request and pay, then a confirmed booking with a delivery record exists and both parties are notified.
- Given a confirmed booking, when pickup and delivery codes are verified with photos, then the delivery is DELIVERED, the dispute window runs, and the traveler's payout (net of dues) is paid after it closes.
- Given any money movement, then matching ledger entries exist and reconciliation shows no unexplained difference.
- Given any staff action, then an audit record exists.
- Given Stage A, then no real handover or real payment can be executed.

---

# APPENDIX A — CONFIGURABLE PARAMETERS

All values are configuration (ADMIN-007). "PROPOSED" values need product-owner approval; every value marked **TBD** must be set before Stage P. Emergency switches (PD-40) are not configuration values; they are listed in ADMIN-007.

**Alpha-draft values** (product owner, 14 Dec 2026; shipments specification OP-9, network specification OP-22; custody-value cap 28 Dec 2026, marketplace specification OP-1): some TBD keys carry a value for Stage A only, noted "alpha-draft" below. They are changeable by a reviewed configuration change and are **not** final: the key stays TBD and the Stage P startup check refuses to start while a stored value still equals its alpha-draft value.

| Key | Proposed value | Status |
|---|---|---|
| CFG-OTP-TTL | 5 min | PROPOSED |
| CFG-OTP-MAX-ATTEMPTS | 5 | PROPOSED |
| CFG-OTP-RESEND-COOLDOWN | 30 s | PROPOSED |
| CFG-OTP-RATE-LIMIT | 5 per number per hour | PROPOSED |
| CFG-SESSION-IDLE | 30 days | PROPOSED |
| CFG-SESSION-MAX | 90 days | PROPOSED |
| CFG-STAFF-SESSION-IDLE | 30 min | PROPOSED |
| CFG-MIN-AGE | 18 | PROPOSED (counsel) |
| CFG-KYC-MAX-RETRIES | 3 | PROPOSED |
| CFG-KYC-REVIEW-SLA | 24 h | PROPOSED |
| CFG-PAYOUT-HOLD-AFTER-PHONE-CHANGE | 72 h | PROPOSED |
| CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE | 72 h | PROPOSED |
| CFG-RECYCLED-NUMBER-DAYS | 90 | CONFIRMED (PD-13; carrier period to verify) |
| CFG-DELETION-GRACE-DAYS | 15 | PROPOSED |
| CFG-DRAFT-RETENTION-DAYS | 30 | PROPOSED |
| CFG-SIZE-DIMENSIONS | S / M / L largest dimensions and weight per class (shipments OP-2). Alpha-draft: S 30 × 20 × 10 cm, 2 kg; M 45 × 35 × 20 cm, 7 kg; L 60 × 45 × 30 cm, 15 kg | **TBD** (alpha-draft set) |
| CFG-MODE-SIZE-CLASSES | Train/bus: S, M; car: S, M, L | PROPOSED |
| CFG-MODE-WEIGHT-CAP | Per mode. Alpha-draft: train 15 kg, bus 15 kg, car 30 kg | **TBD** (alpha-draft set) |
| CFG-DECLARED-VALUE-CAP | ₹5,000 | CONFIRMED (D-20) |
| CFG-TRIP-MIN-LEAD | 3 h | PROPOSED |
| CFG-SHORT-HALT-WARN-MINUTES | 5 (warning and acknowledgement only; no stop is excluded — `CFG-MIN-HALT-MINUTES` removed by PD-24) | PROPOSED |
| CFG-TRIP-OVERDUE-GRACE | 2 h | PROPOSED |
| CFG-DELIVERY-OVERDUE-GRACE | 2 h | PROPOSED |
| CFG-DISTANCE-BANDS | e.g. 0–100, 100–250, 250–500, 500+ km, applied to route distance (PD-37). Alpha-draft: 0–100, 100–250, 250–500, 500+ km | **TBD** (alpha-draft set) |
| PRICE_TABLE | Size × band. Alpha-draft (₹ the sender pays, bands in the order above): S 99 / 149 / 199 / 249; M 149 / 199 / 279 / 349; L 199 / 279 / 379 / 479 (L by car only) | **TBD** (alpha-draft set) |
| CFG-QUOTE-TTL | 30 min | PROPOSED |
| CFG-COMMISSION-PCT | 15% | CONFIRMED (D-22) |
| CFG-MIN-COMMISSION | Alpha-draft: ₹15 | **TBD** (from per-parcel costs; alpha-draft set) |
| CFG-GST-RATE | 18% | PROPOSED (CA to confirm) |
| CFG-MIN-TRAVELER-EARNING | Alpha-draft: ₹50 | TBD (alpha-draft set) |
| CFG-MAX-CONCURRENT-REQUESTS | 3 | PROPOSED |
| CFG-REQUEST-TTL | 6 h | PROPOSED |
| CFG-OFFER-TTL | 6 h (capped at booking cutoff) | PROPOSED |
| CFG-MAX-OPEN-OFFERS-PER-PARCEL | 5 | PROPOSED |
| CFG-MATCH-ALERT-MAX-PER-DAY | 5 per user | PROPOSED |
| CFG-BOOKING-CUTOFF | 2 h before departure | PROPOSED |
| CFG-PAY-WINDOW | 15 min | PROPOSED |
| CFG-PAY-WINDOW-MAX-EXTENSION | 10 min, once | PROPOSED |
| CFG-MIN-PAYMENT-HOLD (DEC-051) | Derived, not stored: = CFG-PAY-WINDOW + CFG-BOOKING-CUTOFF (online); cash uses CFG-BOOKING-CUTOFF only | CONFIRMED (PD-01) |
| CFG-PAY-POLL-INTERVAL | 2 min | PROPOSED |
| CFG-PAY-EXPIRY-MAX-DEFER | 15 min | CONFIRMED (PD-31) |
| CFG-UNKNOWN-MONEY-ALERT-MINUTES | 60 | PROPOSED |
| CFG-SETTLEMENT-TOLERANCE-DAYS | 3 | PROPOSED |
| CFG-SENDER-LATE-CANCEL-HOURS | 6 h | PROPOSED |
| CFG-SENDER-CANCEL-FEE | Fixed amount (structure CONFIRMED PD-44); value — | **TBD** |
| CFG-SENDER-LATE-REFUND-PCT | — | **TBD** |
| CFG-TRAVELER-COMP-SHARE | — | **TBD** |
| CFG-CASH-DISPUTE-MINUTES | 30 | PROPOSED |
| CFG-REFUND-RETRIES | 3 | PROPOSED |
| CFG-REFUND-2P-LIMIT | ₹1,000 | PROPOSED |
| CFG-DISPUTE-WINDOW | 48 h (within confirmed 48–72 h) | PROPOSED |
| CFG-LOST-CLAIM-GRACE | 24 h after delivery deadline | PROPOSED |
| CFG-DUES-THROTTLE | ₹500 | CONFIRMED (D-21) |
| CFG-DUES-BLOCK | ₹1,000 | CONFIRMED (D-21) |
| CFG-DUES-MAX-AGE-DAYS | 30 | CONFIRMED (D-21) |
| CFG-DUES-LINK-TTL | 24 h (dues payment link expiry; v2.16, money specification OP-7) | PROPOSED |
| CFG-SENDER-DUES-WRITEOFF-DAYS | 180 | PROPOSED (PD-35) |
| CFG-WRITEOFF-AFTER-DAYS | 90 (traveler recovery dues, after the hard block) | PROPOSED (PD-10) |
| CFG-PAIR-CLAIM-WINDOW-DAYS | 90 | PROPOSED (PD-10) |
| CFG-TRAVELER-CLAIM-TOTAL | ₹5,000 (claims against one traveler within CFG-RELIABILITY-WINDOW-DAYS) | PROPOSED |
| CFG-TDS-ENABLED | false until the CA advises | PROPOSED |
| CFG-SEAT-REVEAL-LEAD | 2 h | PROPOSED |
| CFG-PACKING-MAX-GAP-MINUTES | 15 | PROPOSED |
| CFG-PHOTO-MAX-KB | 800 KB after compression | PROPOSED |
| CFG-UPLOAD-RETRY-MINUTES | 10 | CONFIRMED (D-16) |
| CFG-HANDOVER-CODE-MAX-ATTEMPTS | 5 per stage, across both codes | PROPOSED |
| CFG-CODE-REGEN-MAX | 3 per stage | PROPOSED |
| CFG-OPS-CODE-TTL-MINUTES | 30 | PROPOSED (PD-29) |
| CFG-DELIVERY-EARLY-TOLERANCE | 60 min | PROPOSED |
| CFG-RECIPIENT-LINK-TTL | 7 days after terminal | PROPOSED |
| CFG-MISSED-CHOICE-WINDOW | 1 h | PROPOSED (D-15) |
| CFG-FINAL-DEST-COLLECTION-HOURS | 12 h | CONFIRMED (PD-05) |
| CFG-RETURN-PLAN-RESPONSE-HOURS | 6 h (time the traveler has to accept a proposed return trip) | PROPOSED (PD-53) |
| CFG-MISSED-HANDOVER-FEE | — | **TBD** |
| CFG-MISSED-FEE-TRAVELER-SHARE | — | **TBD** |
| CFG-ABANDON-DAYS | — | **TBD** (counsel) |
| CFG-MASKED-CALL-WINDOW-HOURS | 24 | PROPOSED |
| CFG-NOTIF-RETRIES | 3 | PROPOSED |
| CFG-DISPUTE-SLA-DAYS | 5 | PROPOSED |
| CFG-APPEAL-WINDOW-DAYS | 7 | PROPOSED (DEC-057 provisional) |
| CFG-RATING-WINDOW-DAYS | 7 | PROPOSED |
| CFG-RELIABILITY-SUSPEND-THRESHOLD | 3 marks | PROPOSED |
| CFG-RELIABILITY-WINDOW-DAYS | 90 days | PROPOSED |
| CFG-EVIDENCE-RETENTION-DAYS | 180 | PROPOSED (counsel) |
| CFG-PRIVACY-REQUEST-SLA-DAYS | — | TBD (counsel) |
| CFG-TRAVELER-CUSTODY-VALUE-CAP | e.g. ₹5,000 total in custody for new travelers, rising with completed deliveries. Alpha-draft, by completed deliveries as traveler: 0–4 → ₹5,000; 5–19 → ₹10,000; 20 or more → ₹20,000 | Structure CONFIRMED (PD-10); values TBD (alpha-draft set) |
| CFG-HANDOVER-SYNC-MINUTES | 30 (pickup, delivery and return) | PROPOSED (PD-11, PD-27) |
| CFG-PAYOUT-RUN-SCHEDULE | Daily | CONFIRMED (PD-09); time of day TBD |

# APPENDIX B — GLOSSARY

| Term | Meaning |
|---|---|
| Booking | Commercial commitment between a parcel and a trip |
| Delivery | Physical fulfilment record created when a booking is confirmed |
| Custody | Who physically holds the parcel |
| Handover code | One-time code proving the right parties met (pickup, delivery, return) |
| Dispute window | Period after delivery in which claims can be raised and payout is held |
| Dues | Money a user owes GoParcel, recorded in the ledger |
| Netting | Deducting dues from a payout before release |
| Seat handover | Pickup or delivery at the traveler's coach and seat |
| GEN coach | Unreserved general coach with no seat numbers |
| PNR | Railway passenger booking reference; never shown to other users |
| DLT | Telecom registration required for commercial SMS in India (not needed while there is no SMS, PD-59) |

---

# APPENDIX C — DECISION REGISTER

Status values: **Confirmed** · **Provisional** · **Proposed** · **Superseded**. Only the product owner changes a status.

## C.1 Product decisions (PRD review, Nov 2026)

| ID | Decision | Status | Notes |
|---|---|---|---|
| D-01 | One person, one account, one verified identity for both sender and traveler roles | Confirmed | |
| D-02 | KYC once, before the first publish of a parcel or trip (not at signup) | Confirmed | Method subject to counsel |
| D-03 | WhatsApp OTP primary; SMS fallback; SMS required for recovery and payout changes | **Superseded by PD-59** (11 Dec 2026) | WhatsApp only |
| D-04 | Platform-set price from size class × distance band | Confirmed | Table values TBD |
| D-05 | Sender may request several travelers; first acceptance locks the parcel and cancels the rest | Confirmed | Limit of 3 proposed |
| D-06 | S/M/L size classes plus weight cap per mode | Confirmed | Dimensions and caps TBD |
| D-06a | Train, bus and car at launch; bike and air later | Confirmed | Car is accepted risk R-01 |
| D-07 | Handover at the traveler's seat (train/bus); coach and seat shared, never PNR | Confirmed | Sender/recipient responsible for reaching seat |
| D-08 | Ticket proof (PNR, seat) required for train and bus trips | Confirmed | |
| D-09 | Intermediate-stop route matching | Confirmed | |
| D-10 | Mobile-first website first; mobile app after | Confirmed | Funding constraint |
| D-11 | Online prepaid at acceptance; funds held by payment provider; payout after delivery | Confirmed | |
| D-11a | Cash at pickup and cash on delivery (delivery price only) added | Confirmed (revised) | Supersedes earlier "no cash" recommendation; safeguards Proposed |
| D-12 | Contents photo + sealed photo with booking code; weight check; traveler right to ask; refusal = sender cancellation | Confirmed | No routine inspection (R-02) |
| D-13 | Masked calling; real numbers never shown | Confirmed | Supersedes PRD v1.0 "template-only, no phone sharing" |
| D-14 | Train running status; "30 min away / arrived" alerts; live location only in app, final stretch only | Confirmed | Website phase: see PD-57 |
| D-15 | Missed-handover fallback (later stop or final destination collection, fee, return, abandonment) | Confirmed | Approved 22 Nov 2026 with a 12 h final-destination window (PD-05) |
| D-16 | In-page camera only; custody on code verification; photo upload retry 10 min | Confirmed | Resolves PRD v1.0 UD-03 |
| D-17 | Fault-based liability by seal; GoParcel compensates sender first, then recovers | Confirmed for initial launch | |
| D-18 | Payout per delivery, 48–72 h after delivery | Confirmed | Clarified by PD-09: timing per delivery, one netted transfer per traveler per daily run |
| D-19 | Car trips: public meeting points; licence, registration, insurance checks; no app use while driving | Confirmed | |
| D-20 | Declared-value cap ₹5,000 for pilot | Confirmed | |
| D-21 | Traveler ledger: commission debits on cash, throttle ₹500, block ₹1,000 or 30 days, provider netting, no spendable balance; subscription pass later | Confirmed | Supersedes PRD v1.0 "no wallet / no ledger" |
| D-22 | Commission: higher of 15% or minimum fee, plus GST, deducted from traveler share; online and cash | Confirmed | Minimum amount TBD; GST to CA |
| PC-01 | Small businesses out of scope until after pilot | Confirmed | |
| PC-02 | Legal counsel consultation to be arranged | Confirmed | Topics in §10.2 |
| PC-03 | Real money from first real parcel: PRD v1.0 gates G and M merge into one controlled pilot | Confirmed | Stage A retention: OQ-08 |

## C.2 Review recommendations (22 Nov 2026)

| ID | Recommendation | Status | PRD location |
|---|---|---|---|
| RV-01 | Recipient may be the sender (sending to yourself is allowed) | Confirmed (PD-06) | SHIP-001 |
| RV-02 | GoParcel never credits a traveler with money it has not collected (BR-38) | Confirmed (PD-06) | BOOK-005, PAY-004, PAY-006, LEDGER-001 |
| RV-03 | Traveler mismatch decline: no-fee cancellation, ops decides fault | Confirmed (PD-06) | HAND-004 |
| RV-04 | Payouts include compensation credits as well as online earnings | Confirmed (PD-06) | PAY-006 |

## C.3 Recorded decisions from the master prompt

| ID | Decision | Status | Notes |
|---|---|---|---|
| DEC-051 | Reject acceptance with `JOURNEY_TOO_SOON` when the minimum payment hold cannot be met | Confirmed | Meaning and cash applicability resolved by PD-01 |
| DEC-052 | Resumable exceptions | Confirmed (PD-43) | Adopted as modelled: EXCEPTION → IN_TRANSIT resume |
| DEC-057 | Dispute appeal | Confirmed (PD-43) | Adopted as modelled: one appeal, decided by a different senior admin |

The full DEC register was not available. Other DEC entries may exist and are **unverified**.

## C.4 Architecture decisions (from master prompt)

| ID | Decision | Status |
|---|---|---|
| ARCH-01 | Monorepo with pnpm and Turborepo | Confirmed |
| ARCH-02 | `apps/api` and `apps/web` with shared packages | Confirmed |
| ARCH-03 | NestJS modular monolith | Confirmed |
| ARCH-04 | Supabase-hosted PostgreSQL with Prisma and PostGIS | Confirmed (supersedes PRD v1.0 "hosting unresolved") |
| ARCH-05 | Versioned API under `/api/v1` | Confirmed |
| ARCH-06 | Domain modules with contracts-only public boundaries | Confirmed |
| ARCH-07 | Provider ports and adapters for external integrations | Confirmed |
| ARCH-08 | Extraction-ready; no premature microservices | Confirmed |
| ARCH-09 | No Kafka or Kubernetes without demonstrated need | Confirmed |
| ARCH-10 | Domains: Identity, Users, Travelers, KYC, Routes, Shipments, Booking, Matching, Pricing, Payments, Ledger, Tracking, Notifications, Courier, Disputes, Fraud, Operations, Admin | Confirmed (Courier meaning OQ-04) |
| ARCH-11 | Swagger API documentation | Confirmed |
| ARCH-12 | Rule-based matching and pricing engines | Confirmed |

## C.5 Carried from PRD v1.0

| ID | Decision | Status |
|---|---|---|
| PQ-1 | Photos mandatory at sealing, handover and delivery | Confirmed |
| v1.0 BR-01..BR-20 | Core business rules | Confirmed; BR-08 amended by D-11a |

## C.6 Superseded

| Earlier position | Superseded by |
|---|---|
| PRD v1.0 non-goal "no wallet"; "98-table design has no ledger" | D-21 (ledger, no spendable balance) |
| PRD v1.0 separate gates G and M | PC-03 |
| PRD v1.0 "template messages only, no phone sharing" | D-13 masked calling (templates retained) |
| PRD v1.0 OTP and hosting providers unresolved | D-03, ARCH-04 |
| Review recommendation "prepaid only, no cash" | D-11a |
| Review recommendation "launch train and bus only" | D-06a (car included) |
| Initial proposal of monthly traveler settlement | D-18 per-delivery payout |
| PRD v1.0 "verification for travelers only" | D-01/D-02 KYC for all users |
| OQ-09 recommendation "24 h final-destination window" | PD-05 (12 h) |
| `CFG-RECYCLED-NUMBER-DAYS` = 180 | PD-13 (90) |

## C.7 Product-owner decisions after the architecture audit (22 Nov 2026)

Approved by the product owner on 22 November 2026 ("accept all"), from the decision sheet based on `docs/archive/reviews/architecture-audits/GOPARCEL_AUDIT_DECISION_LOG.md`. All are **Confirmed**. Where Section 4 text conflicts with this table, this table wins until the body text is revised.

| ID | Decision | Resolves | Sections affected |
|---|---|---|---|
| PD-01 | "Minimum payment hold" (DEC-051) means minimum time before departure. Online: reject acceptance unless departure from the pickup stop ≥ `CFG-PAY-WINDOW` + `CFG-BOOKING-CUTOFF` away. Cash: only `CFG-BOOKING-CUTOFF` applies. | OQ-02 | BOOK-002, BR-26, Appendix A |
| PD-02 | Users log in by phone OTP only (no passwords, no email login). Staff log in with OTP plus TOTP 2FA. | OQ-05 | AUTH-001..003, ADMIN-001 |
| PD-03 | The recipient has no account: single-delivery link plus a recipient OTP (PD-12). | OQ-06 | §3.4, HAND-006 |
| PD-04 | Team: 1–2 engineers. Admin console cut to essential queues and commands for the pilot; Stage A runs for about 2 weeks. Timeline not stated. | OQ-07, OQ-08 | §12, ADMIN-001..010 |
| PD-05 | D-15 missed-handover fallback approved; `CFG-FINAL-DEST-COLLECTION-HOURS` = 12 (configurable; ops may extend case by case). | OQ-09 | HAND-008 |
| PD-06 | RV-01..RV-04 approved; BR-38 confirmed. | OQ-21 | SHIP-001, BOOK-005, HAND-004, PAY-004, PAY-006, LEDGER-001 |
| PD-07 | Compensation and cash-booking refunds are funded from **GoParcel's own reserve account** and paid through the payment provider's payout product to the sender's validated UPI or bank account, collected at claim time. BR-31 applies only to senders' prepaid booking money, not GoParcel's own funds. A sender without UPI or bank must add one to receive a refund. Subject to counsel before the pilot. | Audit AUD-001, OQ-11 | PAY-005, PAY-006, DISP-002, BR-31, LEDGER-001 |
| PD-08 | Late payment: before expiring an unpaid booking, the system asks the provider for status. Captured before the deadline → booking confirmed. Any payment after a booking has really expired → automatic refund. | Audit Q-07 | BOOK-004, PAY-002 |
| PD-09 | Payouts: one daily run, one transfer per traveler, netting all payable credits against dues; each delivery appears as its own payout line. D-18's 48–72 h timing still applies per delivery. | Audit Q-09 | PAY-006, D-18 |
| PD-10 | Compensation exposure caps: new travelers have a limit on total declared value in custody at once (`CFG-TRAVELER-CUSTODY-VALUE-CAP`, rising with completed deliveries); repeat claims between the same sender–traveler pair trigger review; failed recovery is written off against the reserve, the traveler is suspended and recovery is pursued offline. | Audit Q-12 | MATCH-001, BOOK-002, DISP-002, FRAUD-001 |
| PD-11 | Handover without network: either phone can complete it. The sender shows a code the traveler enters, **or** the traveler shows a code the sender enters. If neither phone has signal, the entry is queued on the device and verified by the server on reconnect with the same attempt limits; the delivery shows "verification pending" and is flagged if not confirmed within `CFG-HANDOVER-SYNC-MINUTES`. Offline verification on the device is not allowed. | Audit Q-01 | HAND-004, HAND-006, §5.7 |
| PD-12 | Recipient OTP: always. One OTP to the recipient's phone the first time the link is opened on a device, before the delivery code is shown. | Audit Q-04 | HAND-006, BR-14 |
| PD-13 | `CFG-RECYCLED-NUMBER-DAYS` = 90 (carrier reissue period to be verified); a selfie re-match is required for every payout-account change. | Audit Q-08 | AUTH-004, KYC-004 |
| PD-14 | Matching is city-level: the sender picks origin and destination cities; results show each trip's exact station or meeting point, which the sender accepts when requesting. | Audit Q-03 | SHIP-001, MATCH-001, PRICE-001 |
| PD-15 | The quote attached to a booking request is honoured until the request ends; `CFG-QUOTE-TTL` only limits creating requests. | Audit Q-05 | PRICE-001, PRICE-003, BOOK-001/002 |
| PD-16 | Trip edits that change stops, times or seat, or reduce capacity below what is reserved, system-cancel the affected pending requests and notify the senders. Harmless edits (for example adding capacity) are allowed. | Audit Q-06 | TRIP-003 |
| PD-17 | State-machine endings: RETURNED, LOST and ABANDONED become explicit booking end states with fees/compensation per the fault rules; EXCEPTION → DELIVERED allowed with a claim attached; a traveler may withdraw while a booking is awaiting payment, counted as a traveler cancellation with a reliability mark. | Audit Q-10 | Booking and delivery state machines, HAND-012, BOOK-006 |
| PD-18 | Capacity counts for the whole trip in the pilot (no reuse of a slot freed at an intermediate stop). | Audit Q-11 | TRIP-001, MATCH-001 |
| PD-19 | Cash acceptance: per-traveler opt-in plus a per-trip switch that defaults to the opt-in. | Audit Q-13 | TRIP-001, PAY-003 |
| PD-20 | The separate PRD companion files are superseded by Appendices C–F of this document. Approving the architecture does not by itself answer any open question; only recorded product-owner decisions do. | Audit Q-14, PA-02 | Documentation |

## C.8 Decisions of 26 November 2026 (final architecture round)

Recorded after the architecture review of 26 November 2026. **Source "PO"** = answered by the product owner. **Source "Delegated"** = decided by the architect / senior engineer under the product owner's explicit delegation of 26 November 2026 ("take all the decisions like an experienced architect"). The product owner may overturn any delegated decision only by recording a new PD. All decisions below are **Confirmed**. PD-57 and PD-58 were added on 30 November 2026 from the cross-document audit; they take effect when this version (2.4) is approved.

| ID | Source | Decision | Resolves | Sections affected |
|---|---|---|---|---|
| PD-21 | PO | Cash at pickup and cash on delivery stay in the pilot (D-11a reaffirmed). | Review Q1 | PAY-003, PAY-004 |
| PD-22 | PO | Car trips stay in the pilot (D-06a reaffirmed). Counsel clearance of car carriage (R-01) stays a pilot readiness gate item; the switch `SWITCH-MODE-CAR` (PD-40) can turn car off without a release. | Q2 | TRIP-001, §12.5 |
| PD-23 | PO | Two-sided discovery is in the MVP (MATCH-005 moves from Phase 2): (a) when a trip is published or gains capacity, senders with matching OPEN parcels are alerted; (b) when a parcel is published, travelers with matching PUBLISHED trips are alerted; (c) travelers see OPEN parcels that match their published trips and may send an **offer** to carry one. The sender accepts or declines an offer. Accepting an offer runs the same acceptance rules as BOOK-002, and the first acceptance still wins (D-05). Alerts are capped per user per day (`CFG-MATCH-ALERT-MAX-PER-DAY`). | Q3 | MATCH-005, BOOK-001, BOOK-002, BOOK-008, NOTIF-001 |
| PD-24 | PO | Every stop where the vehicle is scheduled to stop between the trip's origin and destination is a valid pickup or delivery stop, whatever the halt time. `CFG-MIN-HALT-MINUTES` is removed. The halt time is shown; when it is below `CFG-SHORT-HALT-WARN-MINUTES` the sender sees a warning and must acknowledge it when requesting or accepting an offer. A station the train passes without stopping is never a stop. | Q4 | TRIP-001, MATCH-001, BOOK-001 |
| PD-25 | Delegated | The custody-value cap (PD-10) counts the declared value of the traveler's bookings in ACCEPTED_AWAITING_PAYMENT, CONFIRMED and IN_FULFILMENT, plus the booking being accepted. | Q5 (Q2-02) | BOOK-002, MATCH-001 |
| PD-26 | PO (+ delegated detail) | A traveler who is not ACTIVE with KYC VERIFIED cannot perform a pickup; ops resolves the booking (DISP-005). A SUSPENDED sender's pickup is also blocked. Delivery and return handovers are never blocked by account status, so a parcel already in transit can always reach its recipient or its sender. v2.18 (custody specification OP-4): a traveler restricted only for unpaid dues (`DUES`) may still pick up bookings confirmed before the restriction opened, and such a restriction does not route live bookings to ops. | Q6 (Q2-08) | HAND-004, AUTH-005 |
| PD-27 | PO (+ delegated detail) | Offline handovers: from a handover's scheduled time until its sync deadline (`CFG-HANDOVER-SYNC-MINUTES` after the scheduled or estimated departure from that stop; applies to pickup, delivery and return), cancellation and no-show reports about that handover are held as "pending sync" and applied only if no verification has arrived by the deadline. A code entered offline is kept on the device (persisted, not only in memory) until the server acknowledges it. Either party may tap "Handed over — waiting for network"; the server records this as a claim (not custody) and shows it to ops. | Q7 (Q2-01) | HAND-004, HAND-006, HAND-010, BOOK-005, BOOK-006 |
| PD-28 | PO | Ops may reopen a DELIVERED delivery to EXCEPTION (custody disputed) only under an open dispute, with a reason code and two-person approval. | Q8 (Q2-05) | HAND-006, DISP-002, delivery state machine |
| PD-29 | PO | If WhatsApp and SMS are both unavailable *(amended by PD-59: "if WhatsApp is unavailable")*, ops may verify the recipient by masked call and issue a one-time delivery code for that delivery (valid `CFG-OPS-CODE-TTL-MINUTES`), with reason and audit. | Q9 (Q2-10) | HAND-006, SUP-002 |
| PD-30 | PO (+ delegated detail) | Mismatch decline at pickup (RV-03): an online sender is refunded in full immediately; a cash sender owes nothing. If ops later decides sender fault, the late-cancellation amount becomes sender dues and the traveler's compensation share is credited when those dues are paid (BR-38). If ops has not decided within `CFG-DISPUTE-SLA-DAYS`, the review closes as no fault. | Q10 (Q2-09) | HAND-004, BOOK-005 |
| PD-31 | PO | Amends PD-08. If the payment provider cannot be reached at the payment deadline, the booking stays reserved for at most `CFG-PAY-EXPIRY-MAX-DEFER` (15 min) and then expires. Any capture applied after expiry is refunded automatically and the sender is told why. A capture that GoParcel has already recorded as on time always confirms the booking. | Q11 (Q2-03) | BOOK-004, PAY-002 |
| PD-32 | PO | Amends PD-09. A daily payout run may send a person up to two transfers, one per funding source (customer funds held at the provider; GoParcel's own balance), each shown on the payout statement. | Q12 (Q2-04) | PAY-006 |
| PD-33 | PO (+ delegated cash, COD and damage detail) | Outcomes follow fault, as in table C.8.1 below. | Q13, Q16, T-15, Q2-07 | HAND-010, HAND-011, HAND-012, DISP-002, PAY-005 |
| PD-34 | Delegated | Netting: in the daily run, everything GoParcel owes a person (earnings, compensation shares, compensation, cash-booking refunds) is netted against that same person's dues, whether owed as sender or as traveler, line by line on the statement. Refunds of online payments always go back to the original payment method and are never netted. | Q14 (Q2-06) | PAY-005, PAY-006, PAY-010 |
| PD-35 | Delegated | Sender dues unpaid for `CFG-SENDER-DUES-WRITEOFF-DAYS` are written off by finance (two approvers). Traveler credits that depended on them lapse, and the traveler is told. The sender stays blocked from publishing and booking until the amount is paid; a later payment revives and pays the lapsed traveler credits, oldest first. | Q15 (Q2-11) | PAY-010, LEDGER-001 |
| PD-36 | Delegated | Payments and Ledger are built and run in Stage A on the current funds-flow model while counsel reviews it. Counsel's approval of the funds-flow model is a pilot readiness gate item; any change counsel requires is made before Stage P. | Q17 (RA-06) | §12.5 |
| PD-37 | PO (+ delegated detail) | Replaces AD-14 and changes PRICE-001's input: the distance band comes from the distance **along the traveler's route** between the pickup and delivery stops. Train: railway schedule distance. Bus and car: road distance between consecutive stops from a routing provider, calculated when the trip is published. If it cannot be calculated, the ops-maintained city-pair distance is used and the trip is flagged for ops review. Consequence: the same parcel can have different prices on different trips; each match result shows its own price, and the parcel draft shows an estimated price from the city-pair distance. | Q18, AD-14, T-5 | PRICE-001, MATCH-001, SHIP-001, TRIP-001 |
| PD-38 | Delegated | Data access: Prisma (ARCH-04) for schema, migrations and simple reads and writes. Row locks and conditional updates are typed raw SQL inside Prisma interactive transactions, behind the kernel's database interface. If the foundation spike shows Prisma cannot meet the criteria in Architecture §14.1, runtime queries move to Kysely behind the same interface and Prisma stays for migrations; the result is recorded in the architecture change log. | Q19 | Architecture |
| PD-39 | Delegated | Code organisation: the 18 ARCH-10 domains plus Privacy are kept as named domains, grouped into nine enforced modules (Architecture §6). One Postgres schema, with a table-name prefix per domain. | Q20, AD-10, AD-17 | Architecture |
| PD-40 | Delegated | Emergency switches, changeable from the admin console with audit: pause new bookings (`SWITCH-NEW-BOOKINGS`); pause a transport mode (`SWITCH-MODE-TRAIN`, `SWITCH-MODE-BUS`, `SWITCH-MODE-CAR`); pause a payment method (`SWITCH-PAY-ONLINE`, `SWITCH-PAY-CASH-PICKUP`, `SWITCH-PAY-COD`); pause a city pair (`SWITCH-CITY-PAIR`); pause payouts (`SWITCH-PAYOUTS`); pause new traveler onboarding (`SWITCH-TRAVELER-ONBOARDING`); ~~send OTP by SMS only (`SWITCH-OTP-FORCE-SMS`)~~ *(removed by PD-59)*. Pausing needs one senior administrator; resuming needs two. Switches affect new actions only; existing bookings continue. | Q21 | ADMIN-007, §12 |
| PD-41 | PO principle (+ delegated rules) | The sender is GoParcel's primary customer. The traveler is a partner, shown in the product as **"Travel Partner"** (`traveler` stays the term in code and documents). Where a rule is unclear: protect the sender's money and parcel first; pay the partner fairly for work done; never pay out money that has not been collected (BR-38). | PO statement, 26 Nov 2026 | All |
| PD-42 | Delegated | Recycled number without KYC: an account inactive longer than `CFG-RECYCLED-NUMBER-DAYS` that never completed KYC may log in by OTP, but its personal profile fields, saved recipients and drafts are cleared first. Such an account has never had payouts. | AUD2-021 | AUTH-004 |
| PD-43 | Delegated | Upstream records: F1–F9, ADRs and the full DEC register are treated as not existing; this PRD is the baseline (OQ-01). DEC-052 (resumable exceptions) and DEC-057 (one appeal, decided by a different senior administrator) are adopted as modelled in this PRD (OQ-03). "Courier" means custody and handover (OQ-04). | OQ-01, OQ-03, OQ-04 | HAND-008, DISP-004 |
| PD-44 | Delegated | The sender cancellation fee (OQ-10) is a fixed amount set in configuration (`CFG-SENDER-CANCEL-FEE`); its value stays with the product owner (OQ-16). | OQ-10 | BOOK-005 |
| PD-45 | Delegated | A phone change confirmed by SMS OTP *(WhatsApp OTP since PD-59)* and selfie re-match (AUTH-004) counts as re-verification: KYC stays VERIFIED and no restriction cascade runs. | Conflict review, 26 Nov 2026 | KYC-003, AUTH-004 |
| PD-46 | Delegated | A COD parcel delivered with damage where the traveler is at fault: the COD cash the recipient paid is paid back to the sender (from the reserve, recovered from the traveler), plus compensation. Extends table C.8.1. | Conflict review | DISP-002, PAY-004 |
| PD-47 | Delegated | Cash booking late cancellation, sender no-show or inspection refusal: the fee is F = P − P × `CFG-SENDER-LATE-REFUND-PCT` (the amount an online sender would lose), recorded as sender dues; the traveler's share F × `CFG-TRAVELER-COMP-SHARE` is contingent (BR-38). | Conflict review | BOOK-005 |
| PD-48 | Delegated | A trip cancelled by ops: affected bookings become CANCELLED_BY_SYSTEM (`TRIP_CANCELLED`) with a full refund (online) or nothing owed (cash); a reliability mark only if ops records traveler fault. | Conflict review | TRIP-004 |
| PD-49 | Delegated | Written-off sender dues stay recoverable: the daily run nets money GoParcel owes that person against them (PD-34), which also revives the lapsed traveler credits. | Conflict review | PAY-006, PAY-010 |
| PD-50 | Delegated (product owner asked the engineer to decide, 26 Nov 2026) | Senders may sort match results by earliest arrival (default), Travel Partner rating or price, lowest first. Ranking ties and the default order are unchanged. | App Flow review | MATCH-002 |
| PD-51 | Delegated | After a missed delivery (HAND-008), the recipient **or** the sender may choose the later stop or final-destination collection; the first valid choice wins and both are told. | App Flow recheck | HAND-008 |
| PD-52 | Delegated | A traveler-caused missed handover is recorded by the traveler's own report or by ops after review; any missed-handover fee and its traveler credit are reversed, and the traveler gets a reliability mark. | Final verification | HAND-008 |
| PD-53 | Delegated | Returns in the pilot: custody stays with the original traveler. A needed return raises an ops item. Ops starts it as either collection by the sender in person at the traveler's final destination (no return-leg price; not offered when the traveler is at fault) or the traveler's own return trip, accepted by the traveler within `CFG-RETURN-PLAN-RESPONSE-HOURS` and priced normally on the same booking (free when the traveler is at fault); otherwise custody resolution. No hand-over to a different traveler and no named collector in the pilot. Amends HAND-010 ("otherwise as a new booking"). | Final verification | HAND-010, PAY-004, C.8.1 |
| PD-54 | Delegated | In-person declines at a handover (inspection refused, mismatch, cash not paid) apply immediately; the pending-sync rule (PD-27) covers only reports made when the parties may not have met. | Final verification | BOOK-005, HAND-004, BR-45 |
| PD-55 | Delegated | A claim raised by the recipient is appealed by the sender; the recipient sees the decision on the delivery page. | Final verification | DISP-004 |
| PD-56 | Delegated | The payout hold after a beneficiary change applies only when an existing verified account is replaced, not when the first account is added. | Final verification | KYC-004 |
| PD-57 | Delegated | Live location on the website (clarifies D-14). In the website phase, the Travel Partner's location (bus and car only, HAND-002) is shared only while the handover page is open and only in the final window. The continuous final-stretch sharing described by D-14 starts with the mobile app (Phase 2). Nothing about location is stored (PRIV-003). | Cross-document audit (30 Nov 2026) | HAND-002, TRACK-001, PRIV-003, D-14 |
| PD-58 | Delegated | Dues and account restriction. A person's total outstanding dues count across both roles (sender and traveler), and include written-off dues of either role that are still unpaid. The account is RESTRICTED automatically (restriction reason `DUES`) when that total is ≥ `CFG-DUES-BLOCK`, or when any unpaid dues item is older than `CFG-DUES-MAX-AGE-DAYS`. The `DUES` restriction lifts automatically as soon as both conditions are false again, whether by payment, netting or reversal. Staff cannot lift it by hand. Separately, any unpaid sender dues of any amount block publishing parcels, requesting and accepting offers (PAY-010, `DUES_BLOCKED`), as before. The cash throttle (`CFG-DUES-THROTTLE`) is unchanged. | Cross-document audit (30 Nov 2026) | AUTH-005, §3.2, PAY-009, PAY-010, BR-33 |

### C.8.1 Outcome by fault (PD-33)

"Price back" means: online booking → refunded to the original payment method; cash at pickup → paid by GoParcel from its reserve to the sender's validated UPI or bank account (PD-07) and recovered from the traveler; cash on delivery → nothing was collected, so nothing is owed. Compensation is capped at the declared value (≤ ₹5,000, D-20).

| Outcome | Fault | Sender | Traveler (partner) |
|---|---|---|---|
| LOST | Traveler | Price back + compensation up to declared value | No earning; returns any cash collected; compensation is recovered from the traveler (D-17); reliability mark |
| LOST | No fault established (documented theft, accident, or seizure not caused by the contents) | Price back; no compensation | No earning; returns any cash collected; no recovery |
| LOST (seized or destroyed) | Sender (misdeclared or prohibited contents) | Nothing back; account action (DISP-002) | Paid the outbound earning (cash on delivery: when the sender pays dues) |
| DELIVERED with damage claim | Traveler (seal broken or tampered) | Price back + compensation for the damage up to declared value. For COD, the cash the recipient paid is paid back to the sender (PD-46) | Earning reversed; compensation recovered; reliability mark |
| DELIVERED with damage claim | Sender (seal intact) or no fault | No compensation | Paid normally |
| RETURNED | Sender or recipient (missed collection, refusal, COD refusal) | Pays the outbound price (online: already paid; COD: becomes dues), the return-leg price and any missed-handover fee | Paid the outbound earning (COD: when the sender pays dues) and the return-leg earning (when paid) |
| RETURNED | Traveler (traveler caused the miss) | Price back; no fees | No earning; brings the parcel back at own cost; reliability mark |
| ABANDONED | Sender (not collected after return) | As RETURNED with sender fault; the parcel is handled under counsel-approved terms (HAND-011) | As RETURNED with sender fault |

The return-leg price applies only when the parcel comes back on the traveler's own return trip: it is a normal quote (PRICE-001) on that trip's route distance. When the sender collects at the traveler's final destination there is no return-leg price (PD-53).

---

## C.9 Decisions during the build

Recorded after "START DEVELOPMENT". Each one changes the body of this PRD and is listed in E.3.

| ID | Source | Decision | Resolves | Sections affected |
|---|---|---|---|---|
| PD-59 | PO | **WhatsApp-only messaging** (11 Dec 2026; supersedes D-03; amends PD-29, PD-40, PD-45). Every OTP (login and sign-up, staff login, recovery, phone change, payout-account change, deletion, code regeneration, recipient OTP) and every notification is sent by WhatsApp through Meta's WhatsApp Cloud API directly (no reseller), plus on-screen notifications. No SMS channel and no DLT registration for now. People without WhatsApp on their number cannot receive codes; support handles exceptions, and the PD-29 masked-call path covers recipients during a WhatsApp outage. Recovery, phone change and payout-account change keep the selfie re-match, the payout holds and the name match, which are now the main control against a hijacked WhatsApp account. `SWITCH-OTP-FORCE-SMS` is removed. SMS may be added back later through the messaging port by a new PD. | Budget; decision note `docs/approved/technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md` v1.0 | AUTH-001, AUTH-004, USER-002, KYC-004, HAND-006, notifications, ADMIN-007, INT-01, INT-02, R-08 |

# APPENDIX D — OPEN QUESTIONS

Priority: **P1** blocks the pilot or core build · **P2** needed before the affected feature ships · **P3** can wait.

| ID | Pri | Question | Why it matters | Options | Recommendation | Status |
|---|---|---|---|---|---|---|
| OQ-01 | P2 | Do F1–F9, ADRs or a full DEC register exist anywhere? The repository contains only `README.md`. | Without them, other earlier decisions cannot be checked | Copy into repo / confirm they do not exist | If they exist, copy them into `docs/`; otherwise this PRD is the baseline | Resolved: PD-43 (this PRD is the baseline) |
| OQ-02 | P1 | What does "minimum payment hold" in DEC-051 mean, and does it apply to cash bookings? | Shapes the acceptance rule and `CFG-MIN-PAYMENT-HOLD` | (a) minimum time for payment before departure; (b) provider fund hold; (c) card auth hold | (a): pay window + booking cutoff; for cash, apply booking cutoff only | Resolved: PD-01 |
| OQ-03 | P2 | Current text of DEC-052 (resumable exceptions) and DEC-057 (dispute appeal) | Both are provisional; PRD modelled them as assumptions | Provide text / approve PRD's model | Approve PRD model or send text | Resolved: PD-43 (PRD model adopted) |
| OQ-04 | P2 | What does the "Courier" domain module mean? | Module boundaries | Custody and handover / something else | Custody and handover, separate from Travelers | Resolved: PD-43 (custody and handover) |
| OQ-05 | P1 | Confirm OTP-only login (no passwords, no email login) | Master prompt mentions password recovery and email; D-03 is OTP | OTP only / add passwords | OTP only | Resolved: PD-02 |
| OQ-06 | P1 | Confirm the recipient is a scoped role without an account | Master prompt omits recipient | Scoped link / require account | Scoped link (PRD v1.0) | Resolved: PD-03 |
| OQ-07 | P1 | Team size and timeline | MVP sizing and sequencing | — | Even a rough answer | Resolved: PD-04 (1–2 engineers; timeline not stated) |
| OQ-08 | P2 | Keep Stage A (staff simulated alpha) before the pilot? | Cheap insurance against state and money bugs | Keep / skip | Keep | Resolved: PD-04 (keep Stage A, about 2 weeks) |
| OQ-09 | P1 | Approve D-15 missed-handover fallback; choose 12 h or 24 h final-destination window | HAND-008 is MVP but still Proposed | Approve / change | Approve with 24 h | Resolved: PD-05 (12 h) |
| OQ-10 | P2 | Sender cancellation fee: policies say "minus platform fee", but commission is borne by the traveler | Refund calculation would be ambiguous | Fixed fee / % of price / none | Fixed fee, set in config | Resolved: PD-44 (fixed amount; value still OQ-16) |
| OQ-11 | P2 | How are refunds paid to cash-paying senders with no UPI or bank account? | Traveler-fault refunds on cash bookings | Require UPI/bank for claims / cash via ops | Require a UPI or bank account to receive refunds | Resolved: PD-07 |
| OQ-12 | P1 | Values: S/M/L dimensions, weight caps per mode, distance bands, price table, minimum commission | Pricing and matching cannot run without them | — | Set after per-parcel cost estimate | Open for Stage P; alpha-draft values for Stage A set on 14 Dec 2026 (Appendix A) |
| OQ-13 | P2 | Pilot cities and routes | Master data, ops staffing, liquidity | — | 1–3 dense city pairs with frequent trains and buses | Open for the pilot. Alpha (Stage A) seed corridor: Indore – Bhopal – Satna, Madhya Pradesh (product owner, 14 Dec 2026; seed data P3-02, to be reviewed by ops) |
| OQ-14 | P2 | Support hours and channels | Handover issues happen early morning and late night | Business hours / extended / 24×7 | Extended hours covering train arrival peaks | Open |
| OQ-15 | P3 | Pilot success targets | Exit criteria | — | Set after 4 weeks of baseline | Open |
| OQ-16 | P2 | Late-cancel refund %, traveler compensation share, missed-handover fee and traveler share | Cancellation and fallback flows | — | — | Open |
| OQ-17 | P1 | Compensation reserve amount for the pilot | GoParcel pays senders before recovery | — | Size from expected parcels × loss rate × ₹5,000 cap | Open |
| OQ-18 | P1 | Final prohibited-items list | Legal exposure | — | Use PRD baseline, confirm with counsel | Open |
| OQ-19 | P1 | Vendor choices: payment, KYC, masked calling, train data (WhatsApp decided: Meta Cloud API direct; no SMS, PD-59) | Integrations and cost | — | Shortlist and compare on capability, cost and terms | Open |
| OQ-20 | P1 | Counsel and CA review of §10.2 topics | Legal and tax viability | — | Single consultation covering all topics | Open |
| OQ-21 | P2 | Approve review recommendations RV-01 to RV-04 (Appendix C.2) | Affect shipments, cancellations, payouts and pickup declines | Approve / change | Approve all four | Resolved: PD-06 |

---

# APPENDIX E — REQUIREMENTS TRACEABILITY

Acceptance criteria live with each feature in Section 4. Journeys: S = sender (§5.2), T = traveler (§5.3), R = recipient (§5.4), O = admin/ops (§5.5). Phase: A = staff alpha, P = pilot/MVP (every MVP feature also runs in Stage A in simulation, §12.1), 2/3 = later.

## E.1 Requirement → source → decision

| Req ID | Feature | PRD v1.0 source | Decisions | Journey | Phase | Status |
|---|---|---|---|---|---|---|
| AUTH-001 | Request OTP | FR-AUTH-01/02 | D-03 | S, T | A, P | Confirmed |
| AUTH-002 | Verify OTP / create account | FR-AUTH-03/04/05 | D-03 | S, T | A, P | Confirmed |
| AUTH-003 | Sessions, logout | FR-AUTH-05/06 | — | S, T | A, P | Confirmed |
| AUTH-004 | Recovery, phone change | FR-AUTH-07 | D-03, PD-13, PD-42 | S, T | P | Confirmed |
| AUTH-005 | Restriction, suspension | FR-AUTH-08, FR-ADM-05 | PD-26 | O | A, P | Confirmed |
| AUTH-006 | Account deletion | FR-AUTH-09 | — | S, T | P | Confirmed |
| USER-001 | Profile | — | D-01 | S, T | A, P | Confirmed / Recommended fields |
| USER-002 | Notification consent | FR-PRV-01 | D-03, D-13 | S, T | A, P | Confirmed |
| USER-003 | Role tabs | — | D-01 | S, T | A, P | Recommended |
| KYC-001 | Identity verification | FR-VER-01..04 | D-01, D-02 | S, T | A, P | Confirmed; method Proposed |
| KYC-002 | Manual KYC review | FR-VER-05/06 | — | O | A, P | Confirmed |
| KYC-003 | Re-verification | — | — | T | P | Recommended |
| KYC-004 | Payout beneficiary | FR-PAY-06 | D-18 | T | P | Confirmed |
| KYC-005 | Car documents | — | D-19 | T | P | Confirmed |
| TRIP-001 | Create trip | FR-JRN-01..04 | D-06, D-06a, D-08, D-09, D-19 | T | A, P | Confirmed |
| TRIP-002 | Ticket verification | — | D-08 | T, O | A, P | Proposed |
| TRIP-003 | Edit trip | FR-JRN-05 | — | T | A, P | Recommended |
| TRIP-004 | Cancel trip | — | Policies §9 | T | A, P | Confirmed |
| TRIP-005 | Delay update | — | Policies §9 | T | A, P | Confirmed |
| TRIP-006 | Trip lifecycle | FR-JRN-05/07/08 | BR-11 | T | A, P | Confirmed |
| ROUTE-001 | Station/city master | — | D-09 | O | A, P | Recommended |
| ROUTE-002 | Meeting points | — | D-19 | O, T | P | Confirmed |
| SHIP-001 | Create parcel | FR-SHP-01..03 | D-06, D-20, RV-01, PD-14, PD-37 | S | A, P | Confirmed |
| SHIP-002 | Eligibility, declaration | FR-SHP-04 | D-20 | S | A, P | Confirmed; list Proposed |
| SHIP-003 | Publish | FR-SHP-05 | D-02 | S | A, P | Confirmed |
| SHIP-004 | Withdraw/edit | FR-SHP-06/07 | — | S | A, P | Confirmed |
| SHIP-005 | Expiry | — | — | S | A, P | Recommended |
| SHIP-006 | Lifecycle | FR-SHP-08 | BR-04 | — | A, P | Recommended |
| MATCH-001 | Find matches | FR-MCH-01..07 | D-09, PD-14, PD-18, PD-19, PD-24, PD-25, PD-37 | S | A, P | Confirmed |
| MATCH-002 | Ranking | — | ARCH-12, PD-50 | S | A, P | Confirmed (sort options PD-50) |
| MATCH-003 | No match | — | — | S | A, P | Recommended |
| MATCH-004 | Re-match | — | — | S | A, P | Recommended |
| MATCH-005 | Match alerts (both directions) | — | PD-23 | S, T | A, P | Confirmed |
| MATCH-006 | Traveler view of matching open parcels | — | PD-23 | T | A, P | Confirmed |
| PRICE-001 | Quote | FR-PAY-01 | D-04, PD-37 | S | A, P | Confirmed |
| PRICE-002 | Commission, GST | — | D-22 | T | A, P | Confirmed |
| PRICE-003 | Display, lock | — | D-04, PD-15 | S, T | A, P | Confirmed |
| BOOK-001 | Request | FR-BKG-01 | D-05 | S | A, P | Confirmed |
| BOOK-002 | Accept/reject | FR-BKG-02/08 | D-05, DEC-051, PD-01, PD-25 | S, T | A, P | Confirmed |
| BOOK-003 | Confirmation | FR-BKG-04/05 | D-11, D-11a | S, T | A, P | Confirmed |
| BOOK-004 | Expiry | — | PD-08, PD-31 | S | A, P | Confirmed |
| BOOK-005 | Sender cancel | FR-BKG-06 | Policies §9, RV-02 | S | A, P | Confirmed; amounts TBD |
| BOOK-006 | Traveler cancel | FR-BKG-06 | Policies §9 | T | A, P | Confirmed |
| BOOK-007 | Concurrency | FR-BKG-07/08 | BR-07, BR-16 | — | A, P | Confirmed |
| BOOK-008 | Traveler offer | — | PD-23 | S, T | A, P | Confirmed |
| PAY-001 | Online checkout | FR-PAY-02/04 | D-11 | S | A, P | Confirmed |
| PAY-002 | Event verification | FR-PAY-03/08 | — | — | A, P | Confirmed |
| PAY-003 | Cash at pickup | — | D-11a | S, T | A, P | Confirmed; safeguards Proposed |
| PAY-004 | Cash on delivery | — | D-11a, RV-02 | R, T | A, P | Confirmed |
| PAY-005 | Refunds | FR-PAY-05 | — | S | A, P | Confirmed |
| PAY-006 | Payouts, netting | FR-PAY-06 | D-18, D-21, RV-04, PD-09, PD-32, PD-34 | S, T | P | Confirmed |
| PAY-007 | Commission, invoices | — | D-22 | O | P | Confirmed; invoicing TBD |
| PAY-008 | Reconciliation | FR-PAY-07 | — | O | P | Confirmed |
| PAY-009 | Dues throttle/block | — | D-21, PD-58 | S, T | P | Confirmed |
| PAY-010 | Sender dues | — | Policies §6, §8, PD-58 | S | P | Confirmed |
| LEDGER-001 | Party ledger | (new) | D-21, RV-02 | T, O | A, P | Confirmed |
| HAND-001 | Reveal location | FR-PKP-01 | D-07, D-19 | S, T, R | A, P | Confirmed |
| HAND-002 | Approach info | — | D-14, PD-57 | S, R | A, P | Confirmed |
| HAND-003 | Packing evidence | FR-PKP-04 | D-12, D-16, PQ-1 | S | A, P | Confirmed |
| HAND-004 | Pickup verification | FR-PKP-02/03/05/06 | D-12, D-16, RV-03, PD-11, PD-26, PD-27, PD-30 | S, T | A, P | Confirmed |
| HAND-005 | In transit | FR-DLV-02 | — | S, R | A, P | Confirmed |
| HAND-006 | Delivery verification | FR-DLV-03/04/05 | D-16, PD-12, PD-28, PD-29 | R, T | A, P | Confirmed |
| HAND-007 | Evidence integrity | FR-DLV-08 | — | O | A, P | Confirmed |
| HAND-008 | Missed delivery | FR-DLV-06 | D-15, DEC-052, PD-05, PD-43 | R, T | P | Confirmed |
| HAND-009 | Sender missed pickup | FR-PKP-07 | Policies §8 | S, T | P | Confirmed |
| HAND-010 | Return to sender | FR-DLV-07 | Policies §8 | S, T | P | Confirmed |
| HAND-011 | Abandonment | — | Policies §8 | O | P | TBD (counsel) |
| HAND-012 | Lost/damaged | FR-DLV-07 | D-17 | S, T | P | Confirmed |
| HAND-013 | Overdue escalation | FR-JRN-08 | BR-11 | O | A, P | Confirmed |
| TRACK-001 | Status timeline | — | D-14 | S, T, R | A, P | Confirmed |
| TRACK-002 | Event history | FR-SHP-08, BR-19 | — | O | A, P | Confirmed |
| NOTIF-001 | Event notifications | FR-NTF-01/02 | D-03, D-13 | All | A, P | Confirmed |
| NOTIF-002 | Retry, dead letters | FR-NTF-03/04, FR-JOB-01..04 | — | — | A, P | Confirmed |
| NOTIF-003 | Masked calling | — | D-13 | S, T, R | P | Confirmed |
| NOTIF-004 | Template messages | WF-11 | — | S, T, R | A, P | Confirmed |
| DISP-001 | Raise claim | FR-ADM-01/02 | D-17 | S, T, R | A, P | Confirmed |
| DISP-002 | Decide | — | D-17 | O | P | Confirmed |
| DISP-003 | Holds | FR-ADM-03 | BR-17 | O | P | Confirmed |
| DISP-004 | Appeal | FR-ADM-06 | DEC-057, PD-43 | S, T, O | P | Confirmed |
| DISP-005 | Custody resolution | WF-1, WF-10 | — | O | P | Confirmed |
| RATE-001 | Mutual ratings | — | Policies §11 | S, T | P | Proposed (in MVP) |
| RATE-002 | Reliability record | — | Policies §8, §9 | T | P | Confirmed |
| FRAUD-001 | Risk rules | WF-10 | — | O | P | Recommended |
| FRAUD-002 | Manual review | FR-ADM-03/05 | — | O | P | Confirmed |
| SUP-001 | Support cases | FR-SUP-01..04 | — | All | A, P | Confirmed |
| SUP-002 | Controlled intervention | FR-SUP-05/06 | BR-18 | O | P | Confirmed |
| ADMIN-001..010 | Admin console | FR-ADM-04/07/08, v1.0 §12.4 | BR-18, BR-19 | O | A, P | Confirmed / Recommended |
| PRIV-001 | Consent, notices | FR-PRV-01 | — | All | A, P | Confirmed |
| PRIV-002 | Data rights requests | FR-PRV-02/03 | — | S, T | P | Confirmed |
| PRIV-003 | Retention, legal hold | FR-PRV-04/05 | — | O | P | Confirmed; periods TBD |
| INC-001 | Incidents | FR-INC-01..03 | — | O | P | Confirmed |
| NFR-OBS-03 | Analytics events | v1.0 §14 metrics | — | — | A, P | Recommended (review 22 Nov) |

## E.2 PRD v1.0 requirement coverage

Every PRD v1.0 functional requirement is carried forward; none was removed.

| PRD v1.0 | Now covered by |
|---|---|
| FR-AUTH-01..10 | AUTH-001..006, TRACK-002 (audit) |
| FR-VER-01..06 | KYC-001..002 |
| FR-SHP-01..08 | SHIP-001..006 |
| FR-JRN-01..08 | TRIP-001..006 |
| FR-MCH-01..07 | MATCH-001..002 |
| FR-BKG-01..08 | BOOK-001..007 |
| FR-PKP-01..07 | HAND-001, HAND-003, HAND-004, HAND-009 |
| FR-DLV-01..08 | HAND-005..008, HAND-010, HAND-012, HAND-007 |
| FR-PAY-01..08 | PRICE-001, PAY-001..008 |
| FR-ADM-01..08 | DISP-001..004, AUTH-005, ADMIN-001..010 |
| FR-NTF-01..04, FR-JOB-01..04 | NOTIF-001..002 |
| FR-PRV-01..05, FR-INC-01..03 | PRIV-001..003, INC-001 |
| FR-SUP-01..06 | SUP-001..002 |
| BR-01..BR-20 | §6.1 BR-01..BR-20 (BR-08 amended by D-11a) |

## E.3 Decision → requirements

| Decision | Requirements |
|---|---|
| D-01 | USER-001, USER-003, KYC-001, BR-20 |
| D-02 | KYC-001, SHIP-003, TRIP-001, BR-21 |
| D-03 | AUTH-001, AUTH-002, AUTH-004, USER-002, NOTIF-001 |
| D-04 | PRICE-001, PRICE-003, BR-23 |
| D-05 | BOOK-001, BOOK-002, BR-25 |
| D-06 / D-06a | TRIP-001, SHIP-001, MATCH-001, BR-37 |
| D-07 | TRIP-001, HAND-001, BR-27 |
| D-08 | TRIP-001, TRIP-002 |
| D-09 | MATCH-001, ROUTE-001 |
| D-10 | §5.1, NFR-COMPAT-01 |
| D-11 / D-11a | BOOK-003, PAY-001..004, BR-08, BR-31, BR-36 |
| D-12 | HAND-003, HAND-004, BR-10, BR-28 |
| D-13 | NOTIF-003, BR-27 |
| D-14 | HAND-002, TRACK-001 |
| D-15 | HAND-008 |
| D-16 | HAND-003, HAND-004, HAND-006, BR-29 |
| D-17 | DISP-002, HAND-012, BR-34 |
| D-18 | PAY-006, BR-35 |
| D-19 | KYC-005, TRIP-001, ROUTE-002, HAND-002, BR-30 |
| D-20 | SHIP-001, SHIP-002, BR-22 |
| D-21 | LEDGER-001, PAY-006, PAY-009, BR-32, BR-33 |
| D-22 | PRICE-002, PAY-007, BR-24 |
| DEC-051 | BOOK-002, BR-26 |
| DEC-052 | HAND-008, delivery state machine |
| DEC-057 | DISP-004 |
| RV-01 | SHIP-001 |
| RV-02 | BOOK-005, PAY-004, PAY-006, LEDGER-001, BR-38 |
| RV-03 | HAND-004 |
| RV-04 | PAY-006 |
| PD-01..PD-20 | See Appendix C.7 "Sections affected" column |
| PD-21 / PD-22 | PAY-003, PAY-004, TRIP-001, §12.5 |
| PD-23 | MATCH-005, MATCH-006, BOOK-001, BOOK-002, BOOK-008, NOTIF-001 |
| PD-24 | TRIP-001, MATCH-001, BOOK-001, BOOK-008, R-04 |
| PD-25 | BOOK-002, MATCH-001 |
| PD-26 | AUTH-005, HAND-004, BR-41 |
| PD-27 | BOOK-005, BOOK-006, HAND-004, HAND-006, BR-40 |
| PD-28 | HAND-006, DISP-005, SHIP-006, delivery state machine |
| PD-29 | HAND-006, SUP-002 |
| PD-30 | HAND-004, BOOK-005 |
| PD-31 | BOOK-004, PAY-002 |
| PD-32 | PAY-006, §6.3 |
| PD-33 | HAND-010, HAND-011, HAND-012, DISP-002, PAY-005, BR-43, Appendix C.8.1 |
| PD-34 | PAY-005, PAY-006, PAY-010 |
| PD-35 | PAY-010, LEDGER-001 |
| PD-36 | PAY-006, §12.5 |
| PD-37 | PRICE-001, MATCH-001, SHIP-001, TRIP-001, INT-06, INT-07 |
| PD-38 / PD-39 | PRD §1.15; Architecture §6, §14.1 |
| PD-40 | ADMIN-007, TRIP-001, SHIP-003, MATCH-001, PAY-006, BR-44 |
| PD-41 | §1.7, §3.4, BR-39 |
| PD-42 | AUTH-004 |
| PD-43 | HAND-008, DISP-004, A-04, Appendix D |
| PD-44 | BOOK-005, Appendix A |
| PD-45 | KYC-003, AUTH-004 |
| PD-46 | DISP-002, PAY-004, table C.8.1 |
| PD-47 | BOOK-005 |
| PD-48 | TRIP-004 |
| PD-49 | PAY-006, PAY-010, LEDGER-001 |
| PD-50 | MATCH-002 |
| PD-51 | HAND-008 |
| PD-52 | HAND-008 |
| PD-53 | HAND-010, table C.8.1 |
| PD-54 | BOOK-005, HAND-004, BR-45 |
| PD-55 | DISP-004 |
| PD-56 | KYC-004 |
| PD-57 | HAND-002, TRACK-001, PRIV-003 |
| PD-58 | AUTH-005, §3.2, PAY-009, PAY-010, BR-33 |
| PD-59 | AUTH-001, AUTH-004, USER-002, KYC-004, HAND-006, notifications, ADMIN-007, INT-01, INT-02 |

---

# APPENDIX F — AUDIT REPORT

Written as if by a reviewer who did not author the PRD. It does **not** claim the PRD is error-free, legally cleared or complete against documents the author could not see.

## F.1 Sources reviewed

PRD v1.0; the PRD review conversation (D-01 to D-22); Marketplace Policies Draft v0.1; master prompt (ARCH context, DEC-051/052/057); the local `Go_Parcel` repository (contains only `README.md`).

**Not available:** F1–F9, ADRs, full DEC register, module specs, the 98-table design. Cross-document verification is therefore partial (OQ-01).

## F.2 Decisions correctly preserved

All 24 product decisions (D-01..D-22, D-06a, D-11a), PC-01..03, ARCH-01..12, DEC-051 (as confirmed rule), PQ-1 and PRD v1.0 BR-01..20 appear with matching status. DEC-052 and DEC-057 were Provisional and D-15 and RV-01..04 Proposed at the time of this review; all are now Confirmed (PD-05, PD-06, PD-43).

## F.3 Conflicts found and how they are handled

| # | Conflict | Handling |
|---|---|---|
| 1 | Master prompt lists password recovery and email; D-03 is OTP-only | OTP-only kept; confirmation requested (OQ-05) |
| 2 | Master prompt omits recipient role; PRD v1.0 has scoped recipient | Scoped recipient kept (OQ-06) |
| 3 | Master prompt's "pickup locations" implies addresses; D-07/D-19 seat and meeting points | D-07/D-19 kept |
| 4 | Master prompt's "authorisation/holds/capture"; D-11 provider-held prepaid | D-11 kept; DEC-051 "hold" meaning asked (OQ-02) |
| 5 | Master prompt's "route overlap" matching; D-09 stop-list matching | D-09 kept; PostGIS used for distance bands and coordinates |
| 6 | PRD v1.0 "no ledger / no wallet"; D-21 ledger | D-21 supersedes (Appendix C.6) |
| 7 | PRD v1.0 separate G and M gates; PC-03 merges them | Merged; Stage A retained pending OQ-08 |
| 8 | PRD v1.0 "no phone sharing / templates only"; D-13 masked calling | D-13 supersedes; templates retained |
| 9 | Policies "full refund minus platform fee"; commission is borne by traveler | Replaced with named sender cancellation fee (OQ-10) |

## F.4 Review of 22 November 2026: findings fixed

| # | Finding | Fix | Approval |
|---|---|---|---|
| F-1 | Four config keys were only implied by combined Appendix A rows | Split into explicit rows | Editorial |
| F-2 | SHIP-001 blocked "send to myself" | Allowed | RV-01 (OQ-21) |
| F-3 | Cash bookings: traveler compensation credited before GoParcel collected the sender's dues | Credited only when the sender pays; BR-38 | RV-02 (OQ-21) |
| F-4 | PAY-006 paid out only online earnings | Payouts include all payable credits | RV-04 (OQ-21) |
| F-5 | HAND-004 had no outcome for a mismatch decline | No-fee cancellation; ops decides fault | RV-03 (OQ-21) |
| F-6 | KPIs had no instrumentation requirement | NFR-OBS-03 added | Recommended |
| F-7 | Five separate PRD files risked confusion | Consolidated into this single document | Product owner request |

An automated check confirmed every requirement ID, integration ID and open-question reference is defined.

## F.5 Consistency checks performed

| Check | Result |
|---|---|
| Booking rules vs payment rules (BR-08 and D-11a cash exception) | Consistent |
| Matching vs eligibility (KYC, size per mode, dues throttle) | Consistent |
| Traveler eligibility vs KYC (one KYC for both roles) | Consistent |
| Cancellation vs refund (BOOK-005/006 vs PAY-005) | Consistent; amounts TBD |
| Delivery lifecycle vs tracking events | Consistent |
| Admin permissions vs authorisation (§3.5 vs ADMIN-001 and BR-18) | Consistent |
| Ledger entries vs cash, payouts, disputes, compensation | Consistent after F-3/F-4 |
| Payout timing vs dispute window | Consistent: proposed 48 h within confirmed 48–72 h |
| Phone/PNR exposure across features | Consistent: never exposed to users |

## F.6 Issues still open (refreshed 26 November 2026)

None of these changes the design; all are values, vendors, legal answers or operations inputs needed before Stage P.

| # | Severity | Issue | Owner / reference |
|---|---|---|---|
| 1 | High | Core numbers: sizes, weight caps, distance bands, price table, minimum commission and traveler earning | OQ-12 |
| 2 | High | Cancellation and missed-handover amounts and shares | OQ-16 |
| 3 | High | Compensation reserve size | OQ-17 |
| 4 | High | Vendors: payment (must meet Architecture §8.5.2 criteria), KYC, masked calling, train data, routing (WhatsApp decided, PD-59) | OQ-19 |
| 5 | High | Counsel and CA: funds-flow model (PD-36), car carriage (PD-22), train/bus carriage, Aadhaar route, TDS/GST, abandoned parcels | OQ-20 |
| 6 | High | Final prohibited-items list | OQ-18 |
| 7 | Medium | Pilot cities and routes | OQ-13 |
| 8 | Medium | Support hours and channels | OQ-14 |
| 9 | Low | Pilot success targets | OQ-15 |
| 10 | Low | Hindi support proposed, not confirmed; NFR numbers to validate in load testing | Product owner; load test |
| 11 | Low | PRD v1.0 items UD-02, UD-06 (senior-admin definition), UD-36 (export key), UD-41, PA-15, DR-01..03 | Track; UD-01 closed with PD-43 |

## F.7 Requirements that could not be verified

Anything depending on F1–F9, ADRs and the full DEC register. If those documents do not exist, this PRD is the baseline and these items become design work for the next phase.

## F.8 Overall assessment

As of v2.4 (draft) the PRD is complete enough to **build** against once approved: every design decision is recorded (PD-01..PD-58) and folded into the body. It is **not** ready for the controlled pilot until the items in F.6 are done. No development should begin until the product owner says "START DEVELOPMENT".

## F.9 Review of 26 November 2026 (v2.2)

| # | Change | Decisions |
|---|---|---|
| 1 | Appendix C.7 folded into the body; the "C.7 wins" caveat replaced by the precedence rule in §0.4 | PD-01..PD-20 |
| 2 | Cash and car stay in the pilot; counsel gates added | PD-21, PD-22, PD-36 |
| 3 | Two-sided discovery: match alerts both ways, traveler view of open parcels, traveler offers (MATCH-005, MATCH-006, BOOK-008, OFFERED state) | PD-23 |
| 4 | Every scheduled stop usable; short-halt warning and acknowledgement; `CFG-MIN-HALT-MINUTES` removed | PD-24 |
| 5 | Route-distance pricing; per-trip quotes; draft estimate from city-pair distance | PD-37 |
| 6 | Custody cap counts bookings awaiting payment | PD-25 |
| 7 | Restriction cascade with trip WITHDRAWN; pickup blocked, delivery/return never blocked | PD-26 |
| 8 | Persisted offline queue, "waiting for network" claim, pending-sync rule for reports | PD-27 |
| 9 | Recipient OTP, codes never in messages, ops code during dual outage, reopen false delivery | PD-12, PD-28, PD-29 |
| 10 | Immediate refund on mismatch decline; fixed sender cancel fee | PD-30, PD-44 |
| 11 | 15-minute max defer at payment deadline | PD-31 |
| 12 | Payable items, payout statements with up to two legs, netting across both roles, one open dues link | PD-09, PD-32, PD-34 |
| 13 | Outcome-by-fault table for lost, damaged, returned, abandoned | PD-33 |
| 14 | Sender dues write-off; contingent credits lapse and revive | PD-35 |
| 15 | Emergency switches in the console | PD-40 |
| 16 | Sender-first principle; "Travel Partner" label | PD-41 |
| 17 | Recycled numbers without KYC | PD-42 |
| 18 | Upstream records closed; DEC-052 and DEC-057 adopted; Courier meaning fixed | PD-43 |
| 19 | New business rules BR-39..BR-44; new config keys in Appendix A; traceability refreshed | — |

---

**End of GoParcel Master PRD v2.4 (Approved, 1 December 2026).** This is the single source of truth for product requirements. It defines what to build. It does not authorise development, legal clearance or launch.


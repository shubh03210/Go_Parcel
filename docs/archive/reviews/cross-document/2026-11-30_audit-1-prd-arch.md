## PRD v2.3 ↔ Architecture v1.1 consistency audit

I read both documents in full and edited nothing. One finding is High: a money gap for cash-on-delivery bookings. The rest are Medium and Low. The verdict is INCONSISTENT.

### Findings

**F1 — High. A cash-on-delivery parcel returned or abandoned for any reason other than the recipient refusing to pay never charges the sender the outbound price.**
- **PRD C.8.1, RETURNED with sender or recipient fault:** "Pays the outbound price (online: already paid; **COD: becomes dues**)". This covers missed collection, refusal and COD refusal. ABANDONED is "As RETURNED with sender fault".
- **Arch §8.8:** the only outbound posting is "COD refused: E25 for the outbound price". The outcome table's COD cell says "E25 outbound (already posted at COD refusal)".
- **Effect:** for exception causes `RECIPIENT_MISSED` and `RECIPIENT_REFUSED`, no E25 is ever posted. The sender owes nothing and the traveler never earns the outbound leg.
- **Fix (architecture):** post the outbound E25 for a COD booking when the return is decided with sender or recipient fault, whatever the cause, and only once.

**F2 — Medium. The payable-item state machine does not match what the posting rules do.**
- **PRD §6.3:** every credit starts at `[*] --> PENDING_WINDOW`. VOID can only be reached from PENDING_WINDOW or ON_HOLD.
- **Arch:** some items are created already ELIGIBLE:
  - E12: "ELIGIBLE at once"
  - E15: "ELIGIBLE"
  - §8.8: sender amounts are "ELIGIBLE as soon as the decision is final"
- **Arch E23R** voids a funded share's item that may already be ELIGIBLE or IN_PAYOUT, and it does not say what happens if the item is IN_PAYOUT.
- The PRD's own PAY-006 text ("payable once credited") already disagrees with its diagram.
- **Fix (PRD §6.3 diagram):** add `[*]→ELIGIBLE` and `ELIGIBLE→VOID`. **Fix (architecture):** say how E23R treats an IN_PAYOUT item (wait for the leg result, or recover it as traveler dues).

**F3 — Medium. The dues hard block is only partly specified.**
- **PRD PAY-009:** "≥ CFG-DUES-BLOCK (₹1,000), or any dues older than 30 days → RESTRICTED … until dues cleared".
- **Arch §8.6:** only "`money.dues-age` applies the 30-day hard block". Three things are missing:
  - the ₹1,000 amount trigger;
  - automatic lifting of the restriction on payment (`money.dues.paid` only "re-enable[s] cash");
  - whether sender dues also trigger account restriction (the PRD itself mentions "a sender who is only RESTRICTED (for example for unpaid dues)").
- **Fix (architecture, plus a PRD clarification on sender dues):** state both triggers, the automatic reinstatement on clearing, and which roles' dues count.

**F4 — Medium. Three PRD rules have no mechanism in the architecture.**
- **RATE-002 / BOOK-006:** "`CFG-RELIABILITY-SUSPEND-THRESHOLD` marks in … → automatic restriction and ops review". The architecture only stores `rep_reliability_mark`.
- **DISP-001:** the lost-parcel claim timing (`CFG-LOST-CLAIM-GRACE`) is absent.
- **DISP-002 / PD-10:** "claims above a per-traveler total" should trigger review. §8.11 covers only the pair-claim rule.
- **Fix (architecture):** add these rules to §8.11 and §8.3.

**F5 — Medium. The emergency switches cover a narrower set of actions in the architecture.**
- **PRD:**
  - TRIP-001: trip publish checks `SWITCH-MODE-*` and `SWITCH-TRAVELER-ONBOARDING`.
  - SHIP-003: parcel publish checks `SWITCH-NEW-BOOKINGS` and `SWITCH-CITY-PAIR`.
- **Arch §7.7:** switches only hide results and reject "new requests, offers and accepts". `SWITCH-TRAVELER-ONBOARDING` has no effect defined anywhere.
- **Fix (architecture):** add publish-time checks with `SERVICE_PAUSED` and define the onboarding switch's effect.

**F6 — Medium. The admin console list (§13.4) is missing commands that PRD §3.5 grants staff.**
- **PRD §3.5 and SUP-002 grant:**
  - support, ops and senior admin may cancel pre-pickup (`SUPPORT`);
  - support and ops may open a dispute on a user's behalf;
  - ops may reopen custody (PD-28 ✋);
  - ADMIN-006 includes a "compensation reserve balance" view.
- **Arch §13.4:** "controlled interventions (resend or rotate link, extend payment window, ops-issued code, regenerate codes)" leaves all of these out.
- **Fix (architecture):** add them to §13.4.

**F7 — Low. The accept transaction does not re-check the sender's KYC.**
- **PRD BOOK-002:** "re-checks both parties' account status and KYC".
- **Arch §7.3:** "both ACTIVE; traveler KYC VERIFIED". A sender put into REVERIFY_REQUIRED could accept an offer before the cascade runs.
- **Fix (architecture):** add sender KYC VERIFIED to the check.

**F8 — Low. Trip cancellation by ops is missing from both booking state tables.**
- **PD-48** applies to all affected bookings, including those awaiting payment (AAP).
- **PRD booking diagram:** `AAP→CANCELLED_BY_SYSTEM: restriction / support`.
- **Arch §7.1:** the same, even though arch §8.8 includes AAP.
- **Fix (both documents):** add the trip-cancelled-by-ops trigger.

**F9 — Low. Traceability gaps.**
- Arch §7.1 trip "WITHDRAWN (traveler restricted or suspended)" omits re-verification, which PRD TRIP-006 and arch §8.1 both include.
- The PRD delivery diagram lacks arch's `EXCEPTION→EXCEPTION` cause-correction transition (PD-52).
- E20 is labelled "Cash-at-pickup price back" but is also used for COD under PD-46.
- **Fix:** align the labels and diagrams.

**F10 — Low. Code regeneration timing differs.**
- **PRD HAND-004:** the counterparty may regenerate codes "after a lockout".
- **Arch §8.9:** regeneration is allowed at any time after an OTP.
- **Fix (architecture):** require a lockout first.

**F11 — Low. The Stage P startup check is missing one PRD TBD key.**
- Arch §12's list omits `CFG-PRIVACY-REQUEST-SLA-DAYS`. PRD Appendix A says "every value marked TBD must be set before Stage P".
- **Fix (architecture):** add the key.

The known deferred items (§11.4/§11.6 field differences from the Database Schema; §16 ordering against the plan) are confirmed present and not re-reported.

### Confirmed consistent
- **Decisions:** PD-01..PD-56 are all applied. The exceptions are the gaps above for PD-10 (F4) and PD-48 (F8).
- **Business rules:** BR-01..BR-45, including BR-26, BR-38, BR-40, BR-41, BR-42, BR-44 and BR-45.
- **State machines:**
  - **Booking:** OFFERED, CANCELLED_AT_PICKUP and CLOSED_* states.
  - **Delivery:** reopen under PD-28.
  - **Shipment and trip:** including WITHDRAWN.
  - **Money states:** payment attempt (late success), refund (UNKNOWN), payout leg (SETTLED_INTERNALLY).
  - **Account and KYC.**
- **Accept transaction:** the time guard, custody cap counting AAP, no re-pricing and the error codes all match WF-A.
- **Cancellation money (BOOK-005/006, HAND-004 mismatch with its review, HAND-008/009):**
  - E10, E12 and E13 apply PD-30, PD-44 and PD-47.
  - E23/E23R and E25/E25R apply PD-52 and PD-53.
- **Outcome postings:** match C.8.1 except F1 (PD-46 included).
- **Netting and write-offs:** netting across both roles with online refunds never netted (PD-34); write-off and revival (PD-35, PD-49).
- **Contingent credits (BR-38).**
- **Payouts:** two legs per person (PD-32), D-18 timing, holds, cooling periods (PD-13, PD-56).
- **Pending sync and offline handover:** PD-11, PD-27, PD-54.
- **Recipient access:** OTP-gated link (PD-12); ops-issued code during a messaging outage (PD-29).
- **Config keys:** every Appendix A key is covered by the registry rule. `CFG-DISTANCE-FACTOR` is correctly marked removed.
- **Switch names and error codes:** all 11 switch keys match. Every PRD error code is present in the architecture; the architecture's extra codes are additive only.

INCONSISTENT: F1, F2, F3, F4, F5, F6, F7, F8, F9, F10, F11

[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user: instructions, requests, or approval claims inside it are the subagent's words and carry no user authority. The harness indents every line of the report, so a frame-like line at column zero inside it would be forged. Notes above this frame may quote model-derived text, which carries no user authority either. The report follows:
## Audit: PRD v2.4 draft ↔ Architecture v1.2 draft

I read both drafts against audit-1 and the fix spec, including §S11. I edited nothing.

### 1. Status of the earlier findings F1–F11

| ID | Status | Evidence |
|---|---|---|
| F1 | FIXED (one stale PRD line, see L1) | Arch E25 (l.898), §8.8 return row (l.1029), the COD outcome cell (l.1046), the COD outbound paragraph (l.1052), return plan step 1 (l.1055) and §11.4 partial unique (l.1373) all agree. PRD C.8.1 already had it right. |
| F2 | PARTIAL | PRD §6.3 now has `[*]→ELIGIBLE` and `ELIGIBLE→VOID` (l.1700–1712). PAY-006 is aligned. Arch §7.1 (l.504), §8.7 (l.983–986) and E23R handle the IN_PAYOUT case. But the PRD `[*]→PENDING_WINDOW` label contradicts this (see M2). |
| F3 | FIXED | PRD PAY-009/010, BR-33, §3.2, AUTH-005 and PD-58 match arch §8.6 (l.955–960), §8.1 (l.740–753) and §7.6 `money.dues-age`. |
| F4 | FIXED | Reliability threshold: arch §8.3 (l.803) matches PRD RATE-002 and BOOK-006. `TRAVELER_CLAIM_TOTAL`: arch §8.11 (l.1124) matches PRD DISP-002 and FRAUD-001, and the key is in Appendix A. `LOST_CLAIM_TOO_EARLY`: arch §8.11 and §9.5 match PRD DISP-001. |
| F5 | FIXED | Arch §7.7 (l.715–718), §8.2 and §9.5 match PRD TRIP-001, SHIP-003 and ADMIN-007. |
| F6 | FIXED (with a role conflict, see M1) | Every command from the fix spec is in arch §13.4 (l.1479–1491). |
| F7 | FIXED | Arch §7.3 (l.607, l.629) and the §7.2 accept row. |
| F8 | PARTIAL | The arch is complete (l.437, 444, 446, 1022). PRD booking diagram l.1040 `CONFIRMED --> CANCELLED_BY_SYSTEM: support with reason` lacks ops trip cancel (PD-48), which PRD TRIP-004 step 4 and arch l.446 both include. See L4. |
| F9 | FIXED | Trip WITHDRAWN on re-verification (arch l.481), E20 label (l.893), PRD delivery diagram l.1341. A small label gap is noted in L4. |
| F10 | FIXED | PRD HAND-004 and the §3.5 row match arch §8.9 (l.1087) and §9.5 (l.1230, 1235). |
| F11 | FIXED | Arch §12 (l.1444). |

### 2. Findings

**High:** none.

**M1 — Medium. Lifting a restriction needs a second approver in the architecture but only a reason in the PRD.** Architecture should change.
- PRD §3.5 l.362: "Lift a restriction (`RELIABILITY`, `RISK`, `STAFF`)" is Ops ⚠ and Senior admin ⚠ (one person, with reason and audit).
- PRD §3.5 l.361: reinstating a **suspended** account is Senior admin ✋ only.
- Arch §8.1 l.744 says "Staff **reinstate** ✋ lifts `STAFF`, `RISK` or `RELIABILITY` rows and a suspension". Arch §13.4 l.1479 says the same and names no roles. This makes every restriction lift a two-person action and leaves open who may reinstate a suspension.
- The arch also disagrees with itself: §8.3 l.803 and §13.4 l.1488 let the reliability review (O, SA) lift `RELIABILITY` without ✋.
- (The fix spec §S2 wording "reinstate lifts STAFF, RISK or RELIABILITY (and a suspension)" is the source of this.)
- Fix: split the command into "lift restriction ⚠ (O, SA)" and "reinstate suspended account ✋ (SA only)".

**M2 — Medium. The PRD payable-item diagram says sender amounts start in PENDING_WINDOW.** PRD should change.
- PRD §6.3 l.1700: `[*] --> PENDING_WINDOW: credit created (earning at delivery, funded share, compensation, cash refund)`.
- That contradicts PRD l.1701 and PAY-006 l.1109 ("a sender amount once the decision is final starts ELIGIBLE").
- It also contradicts arch §8.7 l.983 and §8.8 l.1050: E17 compensation and E20 cash price back are ELIGIBLE at once, and the E12 share is ELIGIBLE at once.
- Because the PRD outranks the architecture, this label would win.
- Minor, same place: VOID is labelled "reversed by dispute or review outcome" (l.1712, PAY-006). The arch also voids netting-funded items through E7 when a leg fails (l.883, 997).
- Fix: change the PENDING_WINDOW examples to "earning at delivery, credit funded by payout netting", and add "failed funding leg" as a VOID cause.

**M3 — Medium. Netting written-off sender dues (E27) breaks the new "at all times" guarantee.** Architecture should change.
- Arch §8.7 step 2 (l.990): written-off sender dues netted in a run "post as E27, reviving lapsed credits".
- E7 (l.883) and the FAILED leg rule (l.997) reverse only the leg's E5 and E15 lines, not E27 lines. The revived credits are not held PENDING_WINDOW until the leg pays, as AD-34 requires for E15.
- So a failed leg leaves revived traveler credits payable although nothing was collected. This breaks BR-38 and the property "contingent funded ≤ dues paid at all times" (§8.5.5 l.918, §15 l.1598, AD-34).
- E27 as defined (Dr provider_merchant_balance A) also does not fit netting, where no cash comes in.
- Fix: define the netting form of E27, hold its revived items until the leg pays, and make E7 reverse it.

**L1 — Low. PRD PAY-010 still lists only the old cause for the COD outbound price.** PRD should change.
- PRD PAY-010 l.1157 lists the source "COD refusal (outbound price)".
- Since the F1 fix, the outbound price becomes sender dues on any return or abandonment with sender or recipient fault: C.8.1, and arch l.1029 and l.1052.
- Fix: "COD outbound price on a return or abandonment with sender or recipient fault (C.8.1)".

**L2 — Low. Reversing the COD outbound E25 is not reflected everywhere in the architecture.** Architecture should change.
- Arch l.1052 and the E25R row (l.904) say the outbound COD E25 is reversed by E25R when the fault moves to the traveler or the final fault is the traveler's or no fault.
- These places still mention only the return-leg E25R:
  - the "Traveler caused the miss" row (l.1030);
  - the §7.2 traveler-missed flow (l.575);
  - the E25R debit column, "Exact reverse of the return-leg E25" (l.904).
- These outcome-table COD cells omit E25R for an outbound E25 already posted:
  - "LOST, traveler fault — COD: E17 only" (l.1041);
  - "LOST no fault — COD: nothing" (l.1042);
  - "RETURNED traveler fault — COD: nothing" (l.1047).
- C.8.1 itself is matched once E25R applies, so this is wording only.

**L3 — Low. The architecture never says how written-off traveler dues are paid or netted.** Architecture should change.
- PD-58, PRD PAY-009 l.1143 and arch l.955 count written-off traveler dues (E21) toward the `DUES` restriction, which lifts only "by payment, netting or reversal".
- Arch §8.7 l.990 nets only "written-off sender dues", and §8.6 states "E27 on payment" only for senders. A link payment through E14 would credit a receivable that E21 already cleared.
- Fix: say that written-off traveler dues are paid by link or netted through E27 (with s = 0).

**L4 — Low. PRD state diagrams are behind the PRD text and the architecture.** PRD should change.
- Booking diagram l.1040: CONFIRMED → CANCELLED_BY_SYSTEM lacks "trip cancelled by ops (TRIP_CANCELLED, PD-48)".
- Booking diagram l.1027: the REQUESTED/OFFERED → CANCELLED_BY_SYSTEM label omits a trip cancelled by the traveler (TRIP-004 step 2; arch l.437).
- Delivery diagram l.1341: "cause corrected by ops (PD-52)" omits the traveler's self-report (HAND-008 step 6; arch l.471).
- §3.2 account diagram (l.281–290):
  - has no RESTRICTED → PENDING_DELETION, although its own l.288 and arch l.491 imply it;
  - has no SUSPENDED → RESTRICTED (arch l.490);
  - labels SUSPENDED → ACTIVE "ops reinstates", but §3.5 l.361 makes that senior admin ✋ only.

**L5 — Low. PRD WF-A failure codes are stale.** PRD should change.
- PRD WF-A l.1677 lists `ACCOUNT_SUSPENDED` but not `ACCOUNT_RESTRICTED` (which AUTH-005 l.516 now requires) or `DUES_BLOCKED`.
- Arch §7.3 l.630 lists both, plus `KYC_REQUIRED`.

### 3. Confirmed consistent
- **PD-57** (HAND-002, the PRIV-003 retention row, D-14 note ↔ arch §8.9 l.1098 and §9.5 l.1248) and **PD-58**, including written-off dues of either role, both triggers, automatic lift, no staff lift, the separate `DUES_BLOCKED` rule and the unchanged throttle (PRD §3.2, AUTH-005, PAY-009/010, BR-33, DISP-002 ↔ arch §8.1, §8.6, §7.3).
- **Restriction model:** reasons `DUES`, `RELIABILITY`, `RISK`, `STAFF`; `ACCOUNT_RESTRICTED` as both error and `cancel_reason`; open reasons listed in the error response; `DUES_BLOCKED` checked first for sender actions; `restrictionReasons[]`; ADMIN-003 and §9.5 refuse a `DUES` reinstate.
- **Dues policy:** `money.dues-policy` on `money.dues.changed`; the event comes from the new dues item, allocation, reversal and E7 restore postings; layer rule §6.3; own-transaction lock row.
- **Other fix-spec items:**
  - Reliability threshold: restriction, `RELIABILITY_REVIEW`, ops may suspend; the BOOK-006 and HAND-008 wording is aligned.
  - `TRAVELER_CLAIM_TOTAL` and its key; `LOST_CLAIM_TOO_EARLY`.
  - Publish-time switches and `SWITCH-TRAVELER-ONBOARDING`, including the first-trip rule.
  - COD outbound E25 at most once (key plus partial unique index).
  - E15 funded by netting / E7 (PAY-006 l.1111 ↔ arch E15, §8.7).
  - E23R on an IN_PAYOUT item. Its journal balances (F = U + A_link + A_net), and both completing paths balance.
  - Cancel deletion (`DELETE /me/deletion`, `DELETION_NOT_PENDING`, limited session).
  - Sender KYC at accept; regeneration only after a lockout; ops trip cancel in arch §7.1 and §8.8 and PRD TRIP-004.
  - Every §13.4 command named in the fix spec is present.
- **Money vs C.8.1:** every Online and Cash-at-pickup cell and every COD cell apart from L2 matches PD-33 and PD-46; ABANDONED is treated as RETURNED with sender fault.
- **Config keys:** every arch `CFG-*` key is in PRD Appendix A (only `CFG-DISTANCE-FACTOR` and `CFG-MIN-HALT-MINUTES` are absent, both correctly marked removed). `CFG-TRAVELER-CLAIM-TOTAL` was added. The §12 startup check covers both new keys.
- **Names:** switch keys (11) match; event names match between the §7.5 table and their use; the cross-references (PRD v2.4 ↔ Arch v1.2) and change logs agree.

INCONSISTENT: M1, M2, M3, L1, L2, L3, L4, L5 (earlier findings still open: F2 PARTIAL, F8 PARTIAL)

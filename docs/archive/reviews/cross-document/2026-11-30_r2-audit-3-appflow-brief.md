## Audit: App Flow v1.1 and Design Brief v1.1 drafts (read-only, no files edited)

All 13 earlier audit-3 findings are fixed except F11, which is only partly fixed. The edits introduced 2 Medium and 5 Low findings. There are no High findings.

### 1. Earlier findings

| ID | Status | Evidence |
|---|---|---|
| F1 | FIXED | App Flow §5.6 line 393: the price row is split into "Collect it yourself: No return charge" and "On {name}'s trip back: ₹X added to dues". The Travel Partner side follows the same split. Matches PRD C.8.1 line 2387. |
| F2 | FIXED | App Flow §4 line 272: new row for IN_FULFILMENT with delivery RETURN_IN_TRANSIT. Both sides get **Go to return**. |
| F3 | FIXED | App Flow §8 lines 576–577: **Cancel deletion** row, `⇢* DELETE /me/deletion`, `DELETION_NOT_PENDING`, `CFG-DELETION-GRACE-DAYS` (no more "15 days"). Also §2.2 line 89, §3.1 line 213, §3.3 line 251. Matches Architecture §7.1, §8.1 and §9.5, and PRD lines 526–527. |
| F4 | FIXED | Brief W10 (lines 495–498) is now a bus trip showing distance. The train variant (lines 515–516) shows running status and no distance line. |
| F5 | FIXED | Brief §5 line 149 and §14 line 691: 2 variable font files, 2 families. |
| F6 | FIXED | Brief §11.18: `/legal/*` mapped (line 652), `/kyc/status` mapped once (W13), W8/W11/W12 headings match the map. |
| F7 | FIXED | Brief §10.1: separate columns for payable items, payout legs and refunds, and contingent credits. CLOSED_RETURNED and delivery RETURNED are both Neutral. Every state exists in Architecture §7.1. |
| F8 | FIXED | App Flow §5.6 line 392: Decline ⟳, "defined here only". §6.8 line 511 refers back to it. |
| F9 | FIXED | App Flow §7 line 548: **Verify** is `POST …/otp {code}`; **Resend** repeats **Send code**. |
| F10 | FIXED | App Flow §7 lines 549, 552, 553: ▣ before a claim type and on "That's not right". |
| F11 | PARTIAL | Fixed: Brief §3.3 keeps "Dues"/"Pay dues"; "Create trip" is aligned; App Flow has a Travel-tab row (line 416). Still open: see L3. |
| F12 | FIXED | App Flow §4 line 275 reads "CANCELLED_* (except AT_PICKUP)"; §14 is in order 14.1–14.4. |
| F13 | FIXED | Brief §11 line 292: emoji legend. |
| audit-5 item 5 | FIXED | Brief §15 uses DD-1…DD-7, as does the Plan. No D-n deliverable IDs remain in the UX docs. |
| audit-5 item 8 | FIXED | Variable fonts (Brief §5, §14, §17). |
| audit-5 item 10 | FIXED | App Flow §15 intro (line 801) and §14 order; Brief `/legal/*`. |
| Known gap (§12.2) | FIXED | App Flow §12.2 line 754 has `/`, `/home`, `/more`, `/legal/*`; line 755 has `/parcels`, `/trips`. Line 764 confirms. One detail is off: see L5. |

### 2. New findings

**M1 (Medium). The rule for which restriction banner shows first is unclear and conflicts with fix-spec §S11.**
- App Flow §2.2 line 91 says the banner "follows the reason shown on `/account/status`; a `DUES` restriction always also shows 'Pay dues'".
- That allows a non-DUES banner to lead while a DUES reason is open. It also ties the banner to `status_reason`, which Architecture §8.1 line 743 defines as the oldest open reason.
- Fix-spec §S11 and App Flow's own §9 line 595 say: DUES first, then RELIABILITY, then the others, taken from `restrictionReasons[]`.
- **Change the App Flow:** reword line 91 to the §9 rule, and make `/account/status` (§8 line 578) use the same order.

**M2 (Medium). Who can lift a restriction doesn't match the PRD role matrix.**
- PRD §3.5 line 362 has a new row: "Lift a restriction (`RELIABILITY`, `RISK`, `STAFF`; never `DUES`)". Ops ⚠ and Senior admin ⚠, with no second approver. Reinstating a suspended account (line 359) is senior admin ✋.
- App Flow §11.2 line 719 folds lifting `STAFF`/`RISK`/`RELIABILITY` into "Reinstate ✋ | SA". Architecture §13.4 line 1477 does the same.
- So ops have no command to lift a `STAFF` or `RISK` restriction, and lifting one wrongly needs two people.
- **Change App Flow §11.2 and Architecture §13.4:** add "Lift restriction (STAFF, RISK, RELIABILITY) | O, SA" and keep "Reinstate suspended ✋ | SA". If the stricter rule was intended, change the PRD instead.

**L1 (Low). Two error cases have no handling in App Flow §9.**
- `KYC_REQUIRED` is an accept failure code (Architecture §7.3 lines 626–627). It is newly reachable because accept now re-checks the sender's KYC. When a Travel Partner accepts and the sender's KYC has lapsed, the error is about the other party, so the §3.3 KYC gate doesn't cover it.
- `LOST_CLAIM_TOO_EARLY` is listed for the recipient `/report` endpoint (Architecture §9.5 line 1235). But App Flow §7 has no "from {date}" gate, and §9 line 627 sends the user to `/bookings/:id`, which the recipient can't open.
- **Change the App Flow:** add these cases to §9 and §7.

**L2 (Low). Creating the Travel Partner profile has no button or endpoint.**
- App Flow §6.1 line 429 says "starting the checklist (creating the Travel Partner profile)" fails with `SERVICE_PAUSED`.
- No element in §6.1 or §3.3 calls an endpoint for this. Architecture §9.5 line 1240 puts profile creation under `PATCH /me/travel-settings`.
- **Change the App Flow:** annotate the step that creates the profile.

**L3 (Low). Leftover wording differences in the Brief (the open part of F11).** The Brief should change.
- W13, lines 570–573: shows "Your account is restricted / Unpaid amount / [Pay now] / (Contact support)". The note just above it (line 565) and App Flow §2.2 and §8 call for "Clear your dues of ₹X to continue", "Pay dues", and **Appeal** / **Help**.
- W12, lines 557–558: says "You owe GoParcel ₹45 / [Pay ₹45]", where App Flow §6.9 line 521 says **Pay dues**.
- W2, line 333: the hero button says "Get started →", where App Flow §5.1 line 308 says **Send a parcel**.

**L4 (Low). Two pages are mapped to two templates in Brief §11.18.**
- `/login/recycled` is in W1 (line 645), and its result is in W13 ("recycled-number … results", line 658). App Flow §2.4 line 133 treats it as one route.
- `/money` is in W3 ("payout list in `/money`", line 647) and in W12 (line 657).
- **Change the Brief:** describe these as variants of one template.

**L5 (Low). `/settings/travel` is in the wrong build step.**
- App Flow §12.2 line 754 puts all of `/settings*` in step 2 and says it is "placed as in Implementation Plan v1.1" (line 764).
- Plan P2-10 excludes `/settings/travel`, and the Plan's P3 row (line 403) places it in P3.
- **Change the App Flow:** move `/settings/travel` to step 3.

### 3. Confirmed consistent
- **Endpoints and actors:** every App Flow button endpoint and actor exists in Architecture §9.5. This covers:
  - `DELETE /me/deletion` and `DELETION_NOT_PENDING`
  - regenerate: counterparty only, after lockout, `REGENERATE_NOT_ALLOWED`; recipient regenerate
  - `LOST_CLAIM_TOO_EARLY` on `/disputes`
  - `SERVICE_PAUSED` at trip and parcel publish, on add vehicle and on first cash opt-in (Architecture §7.7)
  - `ACCOUNT_RESTRICTED` and `DUES_BLOCKED` on the publish, request, offer and accept rows
  - return-plan accept and decline; missed-choice; location; call; messages; address-meeting; `/me/appeals`
- **Error table:** every code in App Flow §9 is defined in the Architecture.
- **States:** booking, delivery, account, payable-item, payout-leg, refund and contingent-credit states in the App Flow and Brief §10.1 all exist in Architecture §7.1.
- **PD-57:** wording matches the PRD (line 1205) and Architecture §8.9 in App Flow §5.4, §6.6, §6.8, §7 and §12.1, and in Brief W10 (bus and car only).
- **PD-58 banners:** App Flow §2.2 lines 81–85 and Brief §10.2 use the fix-spec §S9 texts. The dues restriction lifts only by itself, never by staff. Sender dues of any amount block publish, request and accept offer. The throttle stays at ₹500.
- **Staff console:** App Flow §11.2 matches PRD §3.5 and Architecture §13.4 for every command except M2. That includes support cancel (S, O, SA), dispute on behalf (S, O), reopen custody ✋, the reliability review decision, messaging incident, reserve view, ops trip cancel, refunds, ledger and switches.
- **Brief consistency:** DD-1…DD-7 used throughout; fonts match §14; TRD rules (lucide, light theme, 170 KB, next-intl) are respected.
- **Template map:** every App Flow route has a template, with the double mappings noted in L4.
- **Other config values:** `CFG-LOST-CLAIM-GRACE` 24 h, `CFG-RETURN-PLAN-RESPONSE-HOURS` 6 h and the PENDING_DELETION limited session all match the PRD and Architecture.

INCONSISTENT: M1, M2, L1, L2, L3, L4, L5

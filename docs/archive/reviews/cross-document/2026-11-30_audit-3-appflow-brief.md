## Consistency audit: App Flow v1.0 and Design Brief v1.0 (no files edited)

The two documents mostly agree with the PRD, Architecture and TRD. I found 4 Medium and 9 Low issues and no High ones. Each Medium item leaves a builder to guess, and they cluster around returns, account deletion and the train-trip handover screen.

### Findings

**F1. Medium. Return price shown for both return options.**
- App Flow §5.6, Price row (sender): "Sender or recipient fault: return-leg price ₹X added to your dues" is shown whatever return option ops picks.
- This conflicts with PRD C.8.1 / PD-53 and Architecture §8.8. Both say the return-leg price applies only to `TRAVELER_RETURN_TRIP`. When the sender collects at the destination there is no return-leg price. The Travel Partner's return-leg earning follows the same rule.
- **Fix (App Flow):** split the row by option: "Collect it yourself: no return charge" and "On {name}'s trip back: ₹X added to dues".

**F2. Medium. No booking-detail row while the parcel is coming back.**
- App Flow §4 has rows for delivery IN_TRANSIT/EXCEPTION and for DELIVERED, but none for RETURN_IN_TRANSIT (a valid delivery state in Architecture §7.1).
- The sender gets no "Go to return" or return information on `/bookings/:id`. The Travel Partner's "return started → Go to return" sits in the wrong row.
- **Fix (App Flow):** add a row for IN_FULFILMENT with delivery RETURN_IN_TRANSIT. Sender: return summary and **Go to return** → `/deliveries/:id/return`. Travel Partner: **Go to return**.

**F3. Medium. "Cancel deletion" has no button and no endpoint.**
- App Flow §2.2 banner and §3.1 login send the user to "Cancel deletion" on `/settings/privacy`.
- §8 `/settings/privacy` has no such element, and Architecture §9.5 has only `POST /me/deletion`.
- The PRD requires the action: its account state diagram includes "PENDING_DELETION → ACTIVE: user cancels within grace period".
- Separately, §8 hard-codes "15 days" where the PRD uses `CFG-DELETION-GRACE-DAYS`.
- **Fix:** the Architecture adds an endpoint (for example `DELETE /me/deletion`). The App Flow adds a **Cancel deletion** row and uses the config name.

**F4. Medium. Design Brief shows a Travel Partner's distance on a train trip.**
- Brief §11.10 (W10) shows "🚆 On time · halt 5 min", "Coach S4 · Seat 32" and "(R) Rahul is ~400 m away ↗Map" together.
- PRD HAND-002, Architecture §8.9 and App Flow §5.4 all say the Travel Partner shares location on bus and car trips only; train trips show running status instead.
- **Fix (Brief):** make the W10 mock-up a bus or car trip, or replace the distance line with running status on train.

**F5. Low. Font files over the Brief's own limit.**
- Brief §5 lists Manrope in 5 weights and Devanagari in 3, which is 8 files. Brief §14 allows "at most 2 families and 6 weight files".
- **Fix (Brief):** use variable fonts or cut weights.

**F6. Low. Gaps in the Brief's page-to-template map (§11.18).**
- `/legal/*` has no template.
- `/kyc/status` is mapped twice: W5 through `/kyc*` and W13.
- The W11 heading names "return", but `/return` is mapped to W10.
- The W12 heading names "dues", but `/money/dues` is mapped to W8.
- **Fix (Brief):** map `/legal/*` and align the headings with the map.

**F7. Low. Status badge table (Brief §10.1) is uneven.**
- CLOSED_RETURNED is neutral, while delivery RETURNED is success.
- The Money column mixes payout-leg and refund states (FAILED, UNKNOWN) with payable-item states.
- It leaves out the states App Flow §6.9 shows users: contingent credit OPEN/LAPSED ("waiting for sender", "lapsed") and refund states.
- **Fix (Brief):** add those states and give returned outcomes consistent tones.

**F8. Low. Declining a return plan navigates to the return screen.**
- App Flow §6.8 says "Accept / Decline ⇢* … → `/deliveries/:id/return`". After a decline no return is active (the plan goes back to ops).
- The same buttons are also defined in §5.6.
- **Fix (App Flow):** Decline should refresh the current screen (⟳). Define the buttons in one place.

**F9. Low. Recipient OTP buttons have no endpoint.**
- App Flow §7 annotates **Send code** but not **Verify** or **Resend**. Architecture §9.5 has only `GET/POST /recipient/{token}/otp`.
- **Fix (App Flow):** state that Verify is `POST …/otp {code}` and Resend repeats the send.

**F10. Low. Recipient claims have no confirmation dialog.**
- App Flow §7: "Report a problem" (claim type) and "That's not right" have no ▣. PRD §5.7 requires a confirmation dialog when raising a dispute.
- **Fix (App Flow):** add ▣ to both.

**F11. Low. Wording differs between the two documents.**
- The Brief (§3.3) replaces "dues" with "Amount you owe GoParcel", but the App Flow banners and buttons say "Dues ₹X" and "Pay dues".
- The Brief calls the home Travel button "Add a trip"; the App Flow says "Create trip".
- The App Flow has no element row for the `/home` Travel tab; §5.1 covers only the Send tab.
- **Fix (App Flow):** add a Travel-tab row. Final wording is set in the shared English/Hindi text file (Brief deliverable D-6).

**F12. Low. Cosmetic issues in the App Flow.**
- In §4, the "CANCELLED_*" row overlaps the separate CANCELLED_AT_PICKUP row.
- §14 subsections are in the order 14.1, 14.3, 14.2.
- **Fix (App Flow):** write "CANCELLED_* (except AT_PICKUP)" and reorder §14.

**F13. Low. Emoji in the Brief's own mock-ups.**
- The Brief's mock-ups use 🔔 🚆 📞 💬 🛡 ☁, while Brief §8 bans emoji in the interface.
- **Fix (Brief):** add a legend note that these stand for lucide icons.

### Confirmed consistent
- **Endpoints:** every button endpoint and actor checked against Architecture §9.5. This includes withdraw/cancel/reject, accept by the receiving party, codes and regeneration (counterparty only; the Travel Partner has no regenerate, matching PRD §3.5), decline-pickup reasons, no-shows, traveler-missed, return-plan, missed-choice, location, calls, messages and address-meeting.
- **States:**
  - Booking state names in App Flow §4 and Brief §10.1 match Architecture §7.1.
  - Trip cancellation is allowed only in DRAFT, PENDING_VERIFICATION or PUBLISHED.
  - The parcel cancel and withdraw flows match the PRD.
- **Gates:** KYC, dues, RESTRICTED, and the SUSPENDED exceptions (these match PRD §3.2: PD-51/52/53, BR-41, PD-07).
- **PD-50 to PD-56:** price sort; missed choice where the first choice wins, with a 1 h window and 12 h collection; traveler-caused miss with no fee and a reliability mark; return plan with sender-only collection and a 6 h response deadline; in-person declines apply immediately; recipient claims are appealed by the sender; a first payout account has no hold. The only exception is the return price in F1.
- **HAND-002 in the App Flow:** "bus and car only" appears in §5.4, §6.6, §6.8, §7 and the `LOCATION_NOT_ACTIVE` message.
- **Recipient page:** matches Architecture §9.3 (OTP, tap-to-reveal codes, no third-party scripts, privacy notice).
- **Notifications:** App Flow §10 matches NOTIF-001, and messages never contain codes.
- **Errors:** every code in App Flow §9 is defined in the Architecture (§7.3, §9.5 and AD-29).
- **Staff console:** commands and roles in App Flow §11.2 match PRD §3.5 and Architecture §13.4.
- **Design rules vs TRD:**
  - Matches the TRD: light theme, lucide icons, Radix/Tailwind, no map SDK (Google Maps deep link), 170 KB budget, English and Hindi through next-intl, self-hosted fonts.
  - The Brief never mentions Sentry, so nothing in it conflicts with Sentry being off on the recipient page.
- **Brief vs App Flow:**
  - Codes are tap-to-reveal, and the Brief never shows a PNR.
  - The bottom navigation, banner order, header and More menu match App Flow §2.
- **Known gap:** confirmed that App Flow §12.2 leaves out `/`, `/home`, `/parcels`, `/trips`, `/more` and `/legal/*`. Not re-reported, as instructed.

INCONSISTENT: F1, F2, F3, F4, F5, F6, F7, F8, F9, F10, F11, F12, F13

## Architecture v1.2 draft ↔ Database Schema v1.1 draft: consistency audit (no files edited)

I read both drafts in full. I also read audit-2, the fix spec (including §S11) and the relevant PRD v2.4 parts (PD-58, PAY-006 payable-item states, BR-33, AUTH-005). Line numbers below refer to the draft files.

All ten earlier findings (M1–M4, L1–L6) and all six deferred refinements are **FIXED**. I found 1 new Medium and 9 Low findings. Nothing is High.

### 1. Earlier findings and deferred refinements

| ID | Verdict | Evidence |
|---|---|---|
| M1 | FIXED | Arch E7 (l.883), E15 (l.891), §8.5.5 "at all times" (l.918), §8.7 (l.985, 993, 996–997), §15 (l.1598). Schema §1.3a was rewritten (l.99) and matches. |
| M2 | FIXED | Arch §8.5.4 "Reversal journals" (l.910), §8.6 cash dispute (l.950), §8.11 appeal (l.1119). Schema `ldg_journal_entry` note (l.455): the CHECK is unchanged and `reverses_entry_id` is set "on every compensating journal". |
| M3 | FIXED (see L1 below) | §7.1 (l.506), rank 14 (l.539), §7.6 sweeper (l.689), §8.7 (l.999–1004), AD-35. |
| M4 | FIXED | §6.3 row 14, §6.4 `sweep`, §7.2 (l.545), §7.6 (l.693–699), AD-33. Schema §1.2 (l.52), §1.3a (l.95), §8.6 (l.645). **No `sweep_claimed_*` column remains in either document.** Arch §11.6 `bkg_booking` says "No lease columns". |
| L1 (old) | FIXED | `FEE_REVERSAL` is in §8.7 (l.982) and in §11.6 for `pay_refund` and `pay_payable_item`. |
| L2 (old) | FIXED | Every schema table is in §6.1; I checked this by script in both directions. §11.2 (l.1334) lists the tables new to the architecture. Every §9.2 item the old audit named is now in §11.3. The `dsp_dispute`, `ops_review_item` and `pay_release_instruction` sweepers exist. |
| L3 (old) | FIXED | Schema §1.2 (l.53): "…or defined in this document". |
| L4 (old) | FIXED | Ranks are given for `pay_cash_confirmation` (10), `pay_payout_item` and `pay_release_instruction` (14), `ldg_dues_allocation` (16), `idn_restriction` (1), and the messaging-incident read (—). The E23R flow row (l.575) has the refund insert and the VOID. The dues-capture row (l.586) inserts the payable item (rank 12) before the link (rank 15). |
| L5 (old) | FIXED | §6.4 `approvals` (l.409): the kernel provides the mechanism, and backoffice owns `adm_pending_approval` at rank 0. |
| L6 (old) | FIXED | `first_departure_at` (l.1376), `rte_place.type` (l.761), `actor_pseudo` (l.1142), `changed_by_staff_id` (l.709). |
| Deferred refinements | FIXED (all) | `attempts`, `locked_at` and `regenerated_count` on the stage: §8.9 (l.1066, 1070, 1087), §11.6 (l.1424–1425). Codes keyed by stage round: §11.4 (l.1369–1370). Stage at rank 9: l.534. `seat_reveal_at` per stage: §7.6 (l.682), §8.9 (l.1098), §11.6; it is no longer on `cur_delivery`. Payout split on `pay_payout_item`: §8.7 (l.982), §11.6 (l.1412); `pay_payable_item` no longer carries a leg link. One OTP per `(phone_hmac, purpose)`: §11.4 (l.1371). Schema §0 (l.19) now reads "aligned in Architecture v1.2". |

### 2. Findings

**Medium**

- **N-M1: E23R and E7 conflict when the dues were netted by a payout leg that is not yet final.**
  - Arch E23R (l.903) and §8.7 (l.983) VOID a funded share's item that is PENDING_WINDOW, and post Dr `traveler_earnings_payable` s_f. A netting-funded DUES_FUNDED item is exactly such an item: it stays PENDING_WINDOW until its leg resolves (l.891, 985).
  - E23R also pays the sender A_net, the part settled by payout netting, as an ELIGIBLE `FEE_REVERSAL` item.
  - If that netting leg then FAILS, E7 (l.883, 997) still reverses "the E15 lines funded by that leg's netting", VOIDs the item (already VOID), returns the credit to its earlier funding state (the credit was already reversed by E23R), and reverses the allocation that A_net was based on.
  - The result: `traveler_earnings_payable` is debited twice, and the sender is refunded money that was never collected.
  - Neither document says how this case is handled. Schema §1.3a (l.99) and the `pay_payable_item` note (l.440) copy the same gap.
  - **Change: Architecture** §8.5.4 / §8.7, then the schema. One option: E23R treats a dues item paid by a `PAYOUT_LEG` allocation whose leg is not final like the IN_PAYOUT case (it waits for the leg). The other: E7 skips E15 lines and items that E23R has already reversed, and A_net is held until the leg is final.

**Low**

- **L1: The release instruction's retry has no transition in its state machine.**
  - Arch §7.1 (l.506) and §8.7 (l.1000) give `PLANNED→SUBMITTED→DONE|FAILED|UNKNOWN; UNKNOWN→DONE|FAILED`, with "FAILED is retried as a new attempt".
  - Schema `pay_release_instruction` (l.445) has one row with `attempt_no`, and its UNIQUE `ref` changes to `…:<attempt_no>` on retry. `pay_provider_call` (l.447) assumes the parent row's ref changes. Both imply a `FAILED → SUBMITTED` transition, or a terminal FAILED after the last retry, that the architecture never states.
  - **Change: Architecture** (add the transition and the terminal "then finance" state).
- **L2: Due index vs sweeper for release instructions.**
  - Arch §7.6 (l.689) sweeps `pay_release_instruction` "in UNKNOWN, or FAILED awaiting retry".
  - Schema §1.3a Indexes (l.96) gives only `status='UNKNOWN'`.
  - **Change: Schema** (`status IN ('UNKNOWN','FAILED')`).
- **L3: Flow rows that create release instructions don't list the rank-14 insert.**
  - Completion sweep (l.578): E3 instructs M4 `PLATFORM_SHARE`.
  - Online sender cancel (l.563): E12 releases `RETAINED`.
  - Both rows omit the `release_instruction insert`, which should sit at rank 14, after hold and before the ledger.
  - **Change: Architecture §7.2.**
- **L4: The SLA sweepers have no "already alerted" marker.**
  - `trust.sweep-dispute-sla` and `backoffice.sweep-review-item-sla` (l.686–687) are alert-only with no state change.
  - The schema gives `dsp_dispute` (l.602) and `ops_review_item` (l.617) no `sla_alerted_at`, and the due index cannot exclude rows already alerted. The other alert-only sweepers have such a marker: `overdue_alerted_at`, `sync_alerted_at`, `flagged_at`.
  - As written, these two sweepers re-alert every run once the lease expires.
  - **Change: Schema** (add the marker and filter the index on it), or Architecture should state that repeated alerts are intended.
- **L5 (pre-existing, sweeper/index check): the trip due index misses WITHDRAWN trips.**
  - Schema `rte_trip` index `(first_departure_at) WHERE status = 'PUBLISHED'` (l.495).
  - Arch §7.1 (l.481) and §7.6 also move WITHDRAWN trips at first departure.
  - **Change: Schema** (`status IN ('PUBLISHED','WITHDRAWN')`).
- **L6: The schema's no-FK list is missing the messaging-incident actor columns.**
  - Arch §11.3 (l.1352) lists `plt_messaging_incident.opened_by`/`closed_by`.
  - Schema §9.2 (l.684) does not.
  - **Change: Schema §9.2.**
- **L7: Starting state of an E15 item funded by compensation netting is not given.**
  - `ldg_dues_allocation` has the source `COMPENSATION_NETTING` (arch l.906, 1420; schema l.459).
  - E15 (l.891) and §8.7 (l.983) give the starting state only for funding by LINK (ELIGIBLE) and by payout-leg netting (PENDING_WINDOW). Schema l.99 and l.440 are the same.
  - **Change: Architecture.**
- **L8: The lease claim SQL breaks the injectable-clock rule.**
  - Schema §1.3a (l.95) and §8.6 (l.645) use `now()`.
  - Arch §7.6 (l.696) uses `:now`, and §6.4 `clock` requires every SQL statement to receive now as a parameter.
  - **Change: Schema.**
- **L9: Arch §7.2 contradicts itself on cancel deletion.**
  - The rank-1 note (l.526) says deletion and its cancellation also lock or insert `idn_restriction` rows.
  - The flow row "Request or cancel deletion" (l.592) says "user(update) only", although cancel deletion must read the restriction rows to choose ACTIVE or RESTRICTED.
  - **Change: Architecture.**

### 3. Confirmed consistent

- **`idn_restriction`:**
  - Columns match field by field: arch §8.1 (l.740), §11.6 (l.1422) and schema §5.1a.
  - The partial unique index (§11.4 l.1372 and schema) matches.
  - Status rule and oldest-reason `status_reason` match.
  - Behaviour of `restrict` and `liftRestriction` (idempotent, events, `DUES` lifted only by the system, what staff reinstate can lift) matches.
  - Lock rank 1 matches.
  - History via `idn_state_event` matches.
  - Appeal subject matches in arch §8.1, §8.11 and §11.3 and in schema `dsp_appeal` and §9.2.
  - Account transitions, including cancel deletion and PENDING_DELETION, match.
- **`plt_sweep_lease`:** columns, primary key, claim SQL (apart from L8), the no-FK entry, the §11.4 invariant, kernel ownership, purge by `platform.cleanup`, and the schema's 1-day [PROPOSED] retention all match.
- **Reliability review:** `ops_review_item.user_id` (schema §8.4, §9.1; arch §8.3, §11.3) and `RELIABILITY_REVIEW` (CHECK, decision path, event flow in §6.3 row 13 and §7.5) match.
- **`COD_OUTBOUND` unique index:** the `ldg_dues_item` partial unique and the shared key `e25:outbound:<bookingId>` match in arch E25, §8.8, the C.8.1 cell, §11.4, the outcome flow row, and the schema.
- **Netting-funded items and E23R:** the E15 and E7 netting-funded behaviour matches (apart from N-M1 and L7). E23R on an IN_PAYOUT item matches in arch E23R, §8.7, AD-34 and the schema `pay_payable_item` note, including the briefly-negative `traveler_earnings_payable` note. Nothing claims non-negative party balances.
- **Reversal rule codes** and `FEE_REVERSAL` (refund kind and payable source) match.
- **State lists vs CHECKs:** everything in §7.1 matches the schema CHECKs, including payable item (and PRD §6.3), release instruction, ops review item, account, and booking (`cancel_reason` list, 18 values).
- **Lock ranks vs tables:** all ranked tables exist. The schema's rank-9 stage lock and the `idn_restriction` lock match.
- **Events:** `money.dues.changed`, `access.user.restricted` (with `reason`) and `marketplace.reliability.threshold_reached` match, and the self-subscription rule in §6.3 covers `money.dues-policy`.
- **Sweepers vs "sweep" tables:** they match, apart from L2, L4 and L5.
- **Inventories:** §6.1 and §11.2 match the schema tables in both directions. §11.3 matches schema §9.2, apart from L6.
- **ER diagrams:** `IDN_RESTRICTION`, `PAY_PAYOUT_ITEM` and `LDG_DUES_ALLOCATION` are present.
- **Retention:** schema §10 matches arch §11.7.
- **Document headers:** version references match (Arch v1.2, PRD v2.4, TRD v1.1).

**INCONSISTENT: N-M1, L1, L2, L3, L4, L5, L6, L7, L8, L9**

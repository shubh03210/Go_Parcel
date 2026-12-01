## Architecture v1.1 ↔ Database Schema v1.0: consistency audit (no files edited)

I read both documents in full, and the PRD sections DISP-004, PRIV-003 and Appendix A. Nothing High: nothing found would make the build produce wrong or unsafe data. There are four Medium findings where an implementer would have to guess.

### Findings

**M1 (Medium): contingent credits can stay funded after a failed payout leg.**
- Architecture §8.5.5 lists "contingent credits funded ≤ dues paid" as a property test, i.e. an invariant.
- Schema §1.3a says "E7 does **not** unfund contingent credits funded by E5 netting … 'funded ≤ dues paid' holds again after the next run". So the invariant is broken in between runs.
- Architecture E7 ("exact reversal of that leg's lines of E5") is itself silent on the E15 lines.
- **Change: Architecture.** Either make E7 also reverse the E15 funding (and VOID any unpaid DUES_FUNDED items), or reword the property test as "holds after each funding run".

**M2 (Medium): no rule code for reversal journals.**
- Architecture §8.6 says "An upheld cash dispute posts a reversal", and §8.11 says an appeal reversal "posts compensating journals".
- Schema §6.2 gives `ldg_journal_entry.reverses_entry_id` ("E7 and appeal reversals"), but the `rule` CHECK list has no code for these entries.
- **Change: Architecture §8.5.4**, then the schema CHECK. Either define a REV rule, or state that a reversal reuses the original rule code with `reverses_entry_id` set.

**M3 (Medium): the release-instruction lifecycle exists only in the schema.**
- Architecture names release instructions in M4/M5 and §8.7 step 3 (`release:<id>:DEDUCTIONS`). It gives them no state machine (§7.1), no UNKNOWN or retry rules (§8.6 covers only refunds and legs), no sweeper (§7.6) and no lock rank (§7.2).
- Schema §6.1 invents all of these for `pay_release_instruction`: states `PLANNED…DONE, FAILED, UNKNOWN`, a new ref `…:<attempt_no>` on retry, and UNKNOWN sweeping.
- **Change: Architecture.** Add the release-instruction state machine, how UNKNOWN is resolved (`fetchTransferByRef`), the sweeper and a lock rank.

**M4 (Medium): sweep lease columns sit on tables the sweeper's module doesn't own.**
- Architecture §7.6 has the marketplace sweepers claim rows on `cur_delivery.collection_deadline_at`, `shp_shipment.expires_at` and `rte_trip.first_departure_at`. Schema marks those tables "sweep", so the lease `UPDATE` would be a write into another module's table, which §6.2 rule 2 forbids.
- Each table also has a single lease pair shared by several sweepers (four on `bkg_booking`; two each on `cur_delivery` and `cur_handover_stage`). One sweeper's claim hides the row from the others until the lease expires.
- **Change: Architecture §7.6.** Either the owning module exposes a `claimDue` contract, or each sweeper gets its own lease columns.

**L1 (Low): `FEE_REVERSAL` is missing from the architecture's value lists.**
- Schema adds `FEE_REVERSAL` to `pay_refund.kind` and `pay_payable_item.source`. It is needed by E23R (the A_link and A_net parts).
- Architecture §11.6 and §8.7 don't list it.
- **Change: Architecture §11.6 / §8.7:** add the value.

**L2 (Low): the architecture's table inventories are incomplete.**
- §6.1, §6.4 and §11.2 never name these schema tables: `plt_messaging_incident` (only implied by §8.9 and §14.5), `pay_payout_item`, `pay_release_instruction`, `pay_provider_call`, `ldg_dues_allocation`, `ops_review_item`, the `*_sensitive_access` tables, and `cur_recipient_otp`/`cur_recipient_session`. Each is justified by behaviour the architecture describes.
- §11.3 (references without FK) is a subset of schema §9.2. Missing: `pay_cash_confirmation.delivery_id`, the `ldg_*.booking_id` columns, the `*.approval_id` columns, `rte_sensitive_access.booking_id`, `dsp_appeal.subject_id`, `pay_release_instruction`/`pay_reconciliation_item.booking_id`.
- §7.6 has no sweeper for `dsp_dispute`, `ops_review_item` or `pay_release_instruction`, although the schema marks them "sweep".
- **Change: Architecture:** list them all.

**L3 (Low): the schema's status rule is stated too strongly.**
- Schema §1.2 says status values are "exactly the state names in architecture §7.1".
- About 15 status sets aren't in §7.1, for example beneficiary, reconciliation item, vehicle, ticket proof, address meeting, appeal, support case, review item, approval, risk flag, evidence and notification.
- **Change: Schema §1.2** ("…in §7.1 or defined here"), or add them to Architecture §7.1.

**L4 (Low): rows are touched without a lock rank.**
- Architecture §7.2 gives no rank for `pay_payout_item` (`active` flag), `ldg_dues_allocation` (`reversed_at`), `pay_release_instruction`, `pay_cash_confirmation` (mutable) or the `plt_messaging_incident` check.
- The traveler-missed (E23R) flow row omits the refund insert and the payable-item VOID.
- The dues-capture flow inserts the E15 payable item (rank 12) after the link (rank 15).
- **Change: Architecture §7.2.**

**L5 (Low): kernel `approvals` vs the `adm_` table.**
- Architecture §6.4 puts the `approvals` component (PendingApproval) in the L0 kernel. §6.1 and §7.2 rank 0 make `adm_pending_approval` a backoffice (L8) table, and the schema follows §6.1/§7.2.
- **Change: Architecture §6.4:** say the kernel provides only the mechanism and backoffice owns the table.

**L6 (Low, cosmetic): naming mismatches.**
- §11.4 `sched_first_departure/sched_last_arrival` vs schema `first_departure_at/last_arrival_at`.
- §8.2 `rte_trip_stop.place_type` doesn't exist in the schema (it comes from `rte_place.type`).
- §8.13 `pseudonymous_actor` vs `actor_pseudo`.
- §7.7 `changed_by` vs `changed_by_staff_id`.
- **Change: Architecture** wording.

### Known deferred items confirmed (not re-reported)
These all match the schema §0 note:
- `attempts`, `locked_at` and `regenerated_count` live on `cur_handover_stage`.
- Codes are keyed by stage round. This covers the §11.4 "UNIQUE (delivery_id, stage, side)" line and the §11.6 `cur_handover_code` fields.
- The stage row is locked at rank 9.
- Seat reveal is per stage. This covers §7.6/§11.6 `cur_delivery.seat_reveal_at`.
- The payout split and leg link are on `pay_payout_item` (§11.6 `pay_payable_item`).
- One open OTP per `(phone_hmac, purpose)`.

### Areas confirmed consistent
- **Status and reason lists:** all §7.1 lists match the schema CHECKs exactly (booking, delivery and its 8 exception causes, shipment, trip, account, KYC, payment attempt, refund, payable item, leg, payout, cancellation review, pending report, dispute, dues link, contingent credit). The `cancel_reason` list (18 values) is identical.
- **Tables and read views:** every table named in §7.2 ranks, §7.6, §8 and §11.6 exists with the right prefix and owning module. All 7 read views exist with the right owners.
- **Booking and other fields:** every §11.6 `bkg_booking`, pending-report, review, payment, leg, hold, beneficiary, ledger and custody field exists. The return-plan fields and status values (§8.8) match.
- **Constraints:** the §11.4 invariants are implemented as constraints or indexes. The `active` flag correctly stands in for "leg not FAILED".
- **Foreign-key direction:** no FK points from a lower module to a higher one, and platform→access staff ids correctly have no FK.
- **Ledger:** the chart of accounts, account types (including contra-expense and equity), sub-ledger placement, the E-rule list (no E16/E18/E19), the oldest-first allocation rule with pro-rata funding, balanced-journal and append-only triggers, and the balance proof all match.
- **Payments, cash confirmation and reconciliation types match.**
- **Custody and access:** handover claims, offline handling, ops-issued code (PD-29) with the messaging incident opened by the §14.5 alert, reopen via a new round, idempotency (§7.4), switches (§7.7) with the city-pair scope, session and refresh rotation (§8.1), and recipient access (§9.3) all match.
- **Encryption:** the §10.2 field-encryption list is fully covered.
- **Retention and appeals:** the schema §10 retention table matches §11.7 and PRIV-003. The schema's one-appeal-per-party rule matches DISP-004.

**INCONSISTENT: M1, M2, M3, M4, L1, L2, L3, L4, L5, L6**

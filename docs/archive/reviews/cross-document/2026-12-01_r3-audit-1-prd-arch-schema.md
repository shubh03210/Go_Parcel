# Round-3 final verification: PRD v2.4, Architecture v1.2, Schema v1.1 (1 Dec 2026)

Result: all round-2 findings (r2-audit-1, r2-audit-2, r2-audit-5 L3/L4) are fixed. No High findings; two Medium and five Low, all fixed in the drafts on 1 Dec 2026.

## Findings and resolution

| # | Sev | Finding | Resolution |
|---|---|---|---|
| M-1 | Medium | E23R/E25R deferral covered only payout netting (`PAYOUT_LEG`). A dues item paid by `COMPENSATION_NETTING` before the dispute is FINAL could be reversed twice: once by E23R and again by an appeal reversal | Arch §8.5.4 E23R: A_net covers payout **or** compensation netting. Deferral case (c) added: an active `COMPENSATION_NETTING` allocation whose dispute is not FINAL. The posting is re-checked on `trust.dispute.final` / `.reversed`. Matching text in §7.2, §7.5, §8.7, §8.11 and AD-34, and in Schema §1.3a |
| M-2 | Medium | E5 formula ignored written-off dues netted as E27, so the payable could be debited twice | `N = Xt + Xs − Dt − Ds − Awo − W`. E5 debits Xt + Xs − Awo, and E27 netting form debits Awo, so the two together debit the payables once |
| L-1 | Low | Leftover "reinstate lifts a restriction" wording (Schema §5.1a, Arch §9.5, PRD ADMIN-003) | All three now use "lift restriction" ⚠ (O, SA). "Reinstate suspended account" ✋ (SA) lifts no row |
| L-2 | Low | The deferred-flow lock row omitted the `reversal_decided_at` write | §7.2 row: dues_items via `money.markReversalDecided`, which emits `money.dues.changed` |
| L-3 | Low | The deferred posting was triggered by the first leg event, although one item can be netted across both legs | The deferral conditions are re-checked on every leg result and compensation outcome; the posting runs only when none holds |
| L-4 | Low | Schema §1.3a restatement incomplete | Restated with conditions (a)–(c), `reversal_decided_at`, E25R and E27 through compensation netting |
| L-5 | Low | §8.11 appeal did not reverse E27 revivals made through compensation netting | §8.11: those E27 lines are reversed and the credits go back to LAPSED. E27 row names the appeal reversal |

## Confirmed consistent

- **Lift vs reinstate:** the split matches across PRD §3.5, Arch §7.1, §8.1 and §13.4.
- **`reversal_decided_at`:** excluded from allocation, netting, dues age, `DUES_BLOCKED` and the PD-58 total.
- **E27 (both forms):** consistent across the documents.
- **E15 funded by compensation netting:** waits for FINAL.
- **Other round-2 mechanisms:** release-instruction retry, `sla_alerted_at` and the custody event → review-item mapping are consistent.
- **Decisions:** PD-57 and PD-58 wording matches.
- **Journals:** E5, E7, E14, E15, E21, E23R, E25/E25R and E27 each balance.
- **Outcome tables:** C.8.1 matches Arch §8.8 in every cell.

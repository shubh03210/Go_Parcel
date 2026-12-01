# Round-3 final verification: Implementation Plan coverage and cross-references (1 Dec 2026)

Result: all round-2 findings (N-M1..7, N-L1..8, r2-5 L1–L4) are fixed. No High findings; two Medium and seven Low, all fixed in the drafts on 1 Dec 2026.

## Findings and resolution

| # | Sev | Finding | Resolution |
|---|---|---|---|
| M1 | Medium | No task or test for the automatic high-severity fraud action (FRAUD-001, Arch §8.11) | P8-04: a high-severity flag calls `access.restrict(…, 'RISK', SYSTEM)` and `money.placeHold(RISK, PERSON)`, idempotent on redelivery. P8-07 test added |
| M2 | Medium | "Resume publish on reinstatement" (AUTH-005, Arch §7.1/§7.5) never built | P4-07: on `access.user.reinstated` / `access.kyc.verified`, cascade-withdrawn trips go back to PUBLISHED before first departure. Tests added; §8 P4 row updated |
| L1 | Low | Arch §16 steps 6 and 7 did not record the review-item type placements | Steps 6 and 7 updated (Plan P6-05, P7-03) |
| L2 | Low | SLA alert reset and open-states rule missing from the Plan | P3-08, P3-11, P8-03 and P8-07 updated |
| L3 | Low | Missing from the Plan: E27 netting form through compensation netting; `money.dues.changed` when `reversal_decided_at` is set; E25R deferral test | P8-02b, P8-03a and P8-07 updated. The round-3 additions (deferral case (c), `money.markReversalDecided`, `trust.dispute.final` / `.reversed`) are covered there too |
| L4 | Low | P5-11 tested auto-lift by reversal before reversals exist | Seeded through the posting API in P5; end to end in P7-09 |
| L5 | Low | `access.requireReverify` first named in P8-04a | Named in P2-07 with its events |
| L6 | Low | `VERIFY_DELAY` and `ROUTE_DISTANCE_FALLBACK` had no source event | `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK` (Arch §7.5, §8.2; Plan P3-08). `VERIFY_DELAY` dropped from the Schema CHECK and Plan P9-02 (no requirement uses it) |
| L7 | Low | "Reinstate" wording in Arch §9.5 and PRD ADMIN-003 | Fixed (same as r3-audit-1 L-1) |

## Confirmed consistent

- **Effort:** the totals sum to 161 / 193 engineer-days.
- **Sequencing:** Plan §10 matches Arch §16, and module ownership has no upward calls.
- **References:** all section references, IDs (PD, D, AD, TD, BR, DD), `CFG-*` keys (87), `SWITCH-*` keys and error codes resolve.
- **Names:** all events, jobs, sweepers, tables and columns resolve.
- **Headers:** version headers are consistent.

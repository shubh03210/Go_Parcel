# Final check of the round-3 edits (1 Dec 2026)

An independent reviewer checked only the passages changed in round 3, then re-checked the fixes.

## Pass 1: 5 findings, all fixed

| # | Sev | Finding | Resolution |
|---|---|---|---|
| F1 | High | Marketplace subscribed to `trust.dispute.final` / `.reversed`, an upward subscription that breaks §6.3 | Trust's own handler calls `marketplace.recheckDeferredReversals(bookingId)` downward (§6.3 row 6). Updated in §7.5, §7.2, E23R, §8.11, AD-34 and Plan P8-02b / P8-03a |
| F2 | Medium | Nothing moved a dispute from DECIDED to FINAL | §8.11 "Dispute finality": `appeal_window_ends_at`, `trust.sweep-dispute-final` and `money.finaliseCompensationNetting`. Added to §7.6, a §7.2 lock row, the Schema `dsp_dispute` column and due index, and Plan P8-03a / P8-07 |
| F3 | Medium | Plan P8-04 and P8-07 said a dismiss releases the automatic fraud restriction and hold, contradicting P8-04a | The restriction is released only by lift restriction and the hold only by release hold; a dismiss changes neither |
| F4 | Low | Leftover two-condition deferral wording | Schema `pay_payable_item` and `ldg_dues_item`, the Arch "Outstanding dues" paragraph and E25R now cite conditions (a)–(c) |
| F5 | Low | §15 tests missing the new deferral cases | Added to the §15 Concurrency row |

## Pass 2: F1–F5 confirmed fixed with no new contradictions; 2 Low findings, fixed

| # | Finding | Resolution |
|---|---|---|
| 1 | §8.11 said "one appeal" where the other documents say one per party | Now "one appeal per party (sender and traveler) … each decided by a senior admin who did not make the original decision" |
| 2 | With two appeals pending, the first decision returned the dispute to DECIDED | It returns to DECIDED only when no other appeal is OPEN. Plan P8-07 test added |

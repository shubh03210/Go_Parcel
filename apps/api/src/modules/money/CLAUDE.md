# Module `money` (dues; payments, ledger and holds from P5)

- Spec: `docs/approved/modules/money.md` (1.0). Owns the `pay_*` and `ldg_*` tables (P5-01, migration `20261230120000_money_tables`; value lists in `packages/contracts/src/money.ts`); the use cases arrive from P5-02.
- Registers the orphan checks of its FK-less references (`infrastructure/orphan-checks.ts`, spec §2.3).
- Ledger core (P5-02, spec §4) in `ledger/`: `domain/money.ts` (the `Money` helper, TRD TD-06: integer paise, half-up percentages, proportions rounded down), `domain/lines.ts` (signed lines, debit +; validation and scopes), `domain/rules.ts` (one builder per rule P5 posts, lines exactly as arch §8.5.4; later tasks add theirs), `application/ledger.ts` (`Ledger.post`, internal: sub-ledger rows on first use, party balances locked last, rank 18), `application/dues-charges.ts` (behind `MoneyLedger.postDuesCharge`), `application/balance-proof.ts` (job `ledger.balance-proof`, 03:00 IST). Post only inside the transaction whose conditional transition wins (exactly once, OP-27).
- Offers (`contracts/index.ts`): `MoneyDues` (sender dues stub, always "no dues" until P5-07). Marketplace spec OP-10 adds a `cashThrottled` stub (nobody throttled until P5-07). `MoneyLedger.postDuesCharge` (spec §4.4): the one way to create dues; `test/support/money.ts` seeds dues through it.
- Tests: `test/db/money-tables.test.ts` (T-DB-MON-01, T-DB-MON-02); `test/money/ledger-rules.test.ts` (unit: T-LDG-05, scopes); `test/money/ledger.test.ts` (T-LDG-01 … T-LDG-04, T-LDG-06).
- Each stub states in a comment which plan task replaces it; tests assert the stub behaviour so the replacement is visible.

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.

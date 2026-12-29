# Module `money` (dues; payments, ledger and holds from P5)

- Spec: none yet (P5). Until then only stubs live here.
- Offers (`contracts/index.ts`): `MoneyDues` (sender dues stub, always "no dues" until P5-07). Marketplace spec OP-10 adds a `cashThrottled` stub (nobody throttled until P5-07).
- Each stub states in a comment which plan task replaces it; tests assert the stub behaviour so the replacement is visible.

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.

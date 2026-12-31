# Module `comms` (notification core)

- Spec: `docs/approved/modules/comms.md`. Tables: `ntf_*`. Templates are seeded by migrations (`*_seed_ntf_templates_*`).
- Folders: `notifications/` (templates, in-app rows, WhatsApp send with retries, dead letters), `application/`, `infrastructure/`, `contracts/` (`NOTIF`, `CommsRetention`).
- Subscribes to other modules' events and sends through the platform messaging kernel (WhatsApp only, PD-59; console adapter locally and in CI).
- Catalogue: P2 access, P3-10a ticket review, P4-06 marketplace (match alerts: two handlers on one event, one per direction; booking messages per marketplace spec §16), P4-07 `BOOKING_OPS_ATTENTION` to the other party of a flagged booking, P5-04/P5-05 money (`BOOKING_PAYMENT_EXPIRED`, `REFUND_AUTOMATIC`, `REFUND_SUCCEEDED`, `REFUND_DELAYED` to the refund's payer), P5-07 dues (`DUES_ADDED`, `DUES_PAID`, `CREDIT_LAPSED`), P5-08 `PAYOUT_ACCOUNT_CHANGED` (only when `money.beneficiary.verified.replaced`), P5-10 `PAYMENT_DUE` (second handler on `marketplace.booking.accepted`, sender, ONLINE only; opens `/bookings/:id/pay`). An entry may return no recipients (nothing is created).
- Tests: `apps/api/test/comms/` (`notifications`, `notifications-e2e`, `rules`).
- Gotchas: every new WhatsApp template must also be submitted to Meta by the product owner (list it in the PR); English copy from the team, Hindi only from a native speaker, never machine-translated.

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.

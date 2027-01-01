# Module `comms` (notification core)

- Spec: `docs/approved/modules/comms.md`. Tables: `ntf_*`. Templates are seeded by migrations (`*_seed_ntf_templates_*`).
- Folders: `notifications/` (templates, in-app rows, WhatsApp send with retries, dead letters), `application/`, `infrastructure/`, `contracts/` (`NOTIF`, `CommsRetention`).
- Subscribes to other modules' events and sends through the platform messaging kernel (WhatsApp only, PD-59; console adapter locally and in CI).
- Catalogue: P2 access, P3-10a ticket review, P4-06 marketplace (match alerts: two handlers on one event, one per direction; booking messages per marketplace spec §16), P4-07 `BOOKING_OPS_ATTENTION` to the other party of a flagged booking, P5-04/P5-05 money (`BOOKING_PAYMENT_EXPIRED`, `REFUND_AUTOMATIC`, `REFUND_SUCCEEDED`, `REFUND_DELAYED` to the refund's payer), P5-07 dues (`DUES_ADDED`, `DUES_PAID`, `CREDIT_LAPSED`), P5-08 `PAYOUT_ACCOUNT_CHANGED` (only when `money.beneficiary.verified.replaced`), P5-10 `PAYMENT_DUE` (second handler on `marketplace.booking.accepted`, sender, ONLINE only; opens `/bookings/:id/pay`). An entry may return no recipients (nothing is created).
- Recipient links (P6-02, spec §6.2 v1.2): `application/recipient-links.ts` — handler `comms.notify-recipient-link` on `marketplace.booking.confirmed` (one RECIPIENT WhatsApp row `RECIPIENT_LINK`, key `recipient:<deliveryId>`) and command `CommsRecipientLinks.sendRecipientLink(deliveryId)` (backfill, later support resend). `whatsapp-sender.ts` resolves a RECIPIENT row's phone through `custody.get` → `shipments.getRecipientContact` and the `recipient:<id>` deep link to `r/<token>` through `CustodyRecipient.getRecipientLink` at send time only. `CommsModule.forRoot` needs `custody` and `shipments`. Tests: `test/custody/deliveries.test.ts` (T-DLV-05).
- Delivery messages (P6-05, custody spec §17): `application/delivery-notifications.ts` — handlers `comms.notify-seat-revealed`, `-traveler-approaching` (`TRAVELER_APPROACHING` / `TRAVELER_ARRIVED` by kind), `-cash-confirmed`, `-picked-up`, `-delivered`, `-delivery-overdue`; users through `NotificationConsumer.notify`, the recipient one WhatsApp row `recipient:<deliveryId>`; params `deliveryId` (+ `stage`) only. Templates seeded by `20270101160100_seed_ntf_templates_p6_05`. Tests: `test/custody/reveal-alerts.test.ts` (T-CSW-01/02/04/07).
- Tests: `apps/api/test/comms/` (`notifications`, `notifications-e2e`, `rules`).
- Gotchas: every new WhatsApp template must also be submitted to Meta by the product owner (list it in the PR); English copy from the team, Hindi only from a native speaker, never machine-translated.

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.

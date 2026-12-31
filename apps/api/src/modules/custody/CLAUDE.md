# Module `custody` (deliveries, handovers, codes; from P6)

- Spec: `docs/approved/modules/custody.md` (P6). Tables (P6-01, `20261231170000_custody_tables`): `cur_delivery`, `cur_handover_stage`, `cur_handover_code`, `cur_handover_claim`, `cur_custody_event`, `cur_evidence`, `cur_evidence_access`, `cur_recipient_otp`, `cur_recipient_session`, `cur_sensitive_access`, `cur_recipient_report` (OP-7), `cur_state_event`; value lists in `packages/contracts/src/custody.ts`. The support-case tables `ops_support_case`, `ops_support_message` are backoffice's (custody spec §11).
- Orphan check `custody.delivery-booking` (`infrastructure/orphan-checks.ts`; `cur_delivery.booking_id` has no FK). Lock ranks 8 (`cur_delivery`), 9 / 9.1 (stage, codes) in `platform/db/lock-order.ts`.
- Tests: `apps/api/test/db/custody-tables.test.ts` (T-DB-CUS-01/02).
- Offers (`contracts/index.ts`): `CustodyDeliveries.createDelivery` (no-op until P6-02; a cash accept calls it, so the booking's `delivery_id` stays NULL) and `tripDeliveriesTerminal(tripId, liveBookingIds)` (true only when `liveBookingIds` is empty, until P6-02; read by `marketplace.sweep-trip-progress`, P4-05).
- Each stub states in a comment which plan task replaces it; tests assert the stub behaviour so the replacement is visible (`apps/api/test/marketplace/accept.test.ts`).

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.

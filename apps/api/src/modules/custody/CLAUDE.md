# Module `custody` (deliveries, handovers, codes; from P6)

- Spec: none yet (P6). Until then only stubs live here (marketplace spec §18.3, OP-11).
- Offers (`contracts/index.ts`): `CustodyDeliveries.createDelivery` (no-op until P6-02; a cash accept calls it, so the booking's `delivery_id` stays NULL) and `tripDeliveriesTerminal(tripId, liveBookingIds)` (true only when `liveBookingIds` is empty, until P6-02; read by `marketplace.sweep-trip-progress`, P4-05).
- Each stub states in a comment which plan task replaces it; tests assert the stub behaviour so the replacement is visible (`apps/api/test/marketplace/accept.test.ts`).

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.

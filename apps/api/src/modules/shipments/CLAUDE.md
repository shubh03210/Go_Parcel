# Module `shipments` (parcels, declarations, categories, pricing)

- Spec: `docs/approved/modules/shipments.md`. Tables: `shp_*`, `prc_*`.
- Folders: `shipments/` (drafts with autosave, declaration, publish gates, withdraw, cancel, draft retention), `pricing/` (pure price function, quotes, draft estimate, price-config sync), `contracts/`.
- Offers: `ShipmentCommands`, `ShipmentPricing`.
- Prices and bands are config (`config.yaml`, alpha-draft); `prc_*` tables are a projection kept in sync by `shipments.sync-price-config` (OP-10). Money is in paise.
- Publish gate order: dues → account status → KYC → validation → switches (tested in `shipments.test.ts`).
- Withdraw and cancel routes are served by marketplace (P4-11, OP-27); shipments keeps the `withdraw` / `cancel` commands.
- Tests: `apps/api/test/shipments/` (`shipments`, `pricing`, `price`, `shipment-rules`, `seeds`).

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.

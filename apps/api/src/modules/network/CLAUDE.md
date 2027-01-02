# Module `network` (routes, places, trips, Travel Partners, vehicles)

- Spec: `docs/approved/modules/network.md`. Tables: `rte_*`, `trv_*`. Views `rte_v_matchable_stop`, `trv_v_cash_eligibility`. Seeds: `apps/api/prisma/seeds/network/*.csv` (`seed:network`).
- Folders: `routes/` (cities, places, distances, train-data/routing/OCR ports with fake adapters, job `network.train-status`), `trips/`, `travelers/` (profile, vehicles, documents), `contracts/`.
- Offers: `NetworkTrips` (P6-09a adds the batch read `modesOf(tripIds)`), `NetworkCapacity`, `NetworkMatching`, `NetworkTickets`, `NetworkRoutes`, `NetworkVehicles`.
- Adapters: `TRAIN_DATA_ADAPTER` / `ROUTING_ADAPTER` / `TICKET_OCR_ADAPTER` default to fake/fake/stub; the real vendor is not chosen yet (OQ-19, network OP-23).
- Trip edit and cancel routes are served by marketplace (P4-11, OP-27); network keeps `trips.edit` / `trips.cancel` and `trips.ownerView` for the response. Stop replacement keeps the rows of kept places (quotes and bookings reference stop ids); a referenced removed stop → `VALIDATION_FAILED` `stop_in_use`.
- Tests: `apps/api/test/network/` (`trips`, `travelers`, `routing`, `distance`, `adapters`, `seeds`, `*-rules`).
- Gotchas: PNR, seat and coach are encrypted and every staff view is logged (`rte_sensitive_access`); dates shown to users are India dates (IST).

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.

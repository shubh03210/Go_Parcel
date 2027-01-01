# Module `backoffice` (review items, staff queues and decisions)

- Spec: `docs/approved/modules/backoffice.md`. Tables: `ops_review_item` (`delivery_id` FK and one open item per `(type, delivery_id)` since P6-01), `ops_state_event`, `ops_support_case`, `ops_support_message` (support-case core, P6-01; model in custody spec §11, backoffice spec §2.4; value lists `SUPPORT_CASE_*` in `packages/contracts/src/backoffice.ts`; subscribers P6-07).
- Folders: `review-items/` (domain, application, infrastructure), `application/` (queue reads and staff decisions), `http/` (admin host only), `infrastructure/`.
- Highest business layer: it subscribes to other modules' events (route-distance fallback → `ROUTE_DISTANCE_FALLBACK` per trip; P4-08a `marketplace.reliability.threshold_reached` → `RELIABILITY_REVIEW` per traveler, `user_id`; P5-08 `money.beneficiary.name_review_needed` → `BENEFICIARY_NAME_REVIEW` per person, `user_id`, decision P9-02; P6-05 the five custody events → `EARLY_DELIVERY` (SLA `CFG-DISPUTE-SLA-DAYS`), `DELIVERY_OVERDUE` (trip via `CustodyDeliveries.get`), `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP`, one open per `(type, delivery_id)`, `delivery_id` + `booking_id`; mappings in `review-items/domain/review-item-sources.ts`). `BackofficeModule.forRoot` with `worker` needs `custody` and calls their contracts for decisions (`AccessKycReview`, `NetworkTickets`, `NetworkRoutes`, `NetworkVehicles`). Nobody imports backoffice.
- P6-06 staff evidence commands (`application/evidence-access.ts`, `http/delivery-evidence.controller.ts`, admin host): `POST /admin/deliveries/{id}/evidence/{eid}/view` (`EVIDENCE_VIEW` ⚠ S, O, SA; custody access row + audit in one transaction) and `POST /admin/deliveries/{id}/evidence-export` (`EVIDENCE_EXPORT` ⚠ O, SA; audit `after` holds exportId, fileCount, keyId, manifest and ZIP SHA-256). Both need a reason from `EVIDENCE_ACCESS_REASONS`. `custody` is required whenever backoffice serves HTTP or runs the worker. Tests: `test/custody/evidence.test.ts` (T-EVD-03, T-EVD-07).
- Jobs: `backoffice.sweep-review-item-sla` (alerts once per overdue item via `sla_alerted_at`, again only after `sla_due_at` changes, never for closed items).
- Tests: `apps/api/test/backoffice/` (`review-items`, `queues`).
- Gotchas: admin routes only; every sensitive view (PNR, documents) is audited; approve reason codes are UI constants, reject/resubmit use contract enums.

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.

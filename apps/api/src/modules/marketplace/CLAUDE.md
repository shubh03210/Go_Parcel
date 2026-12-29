# Module `marketplace` (matching, requests, offers, acceptance, alerts, cascade, reliability, ratings)

- Spec: `docs/approved/modules/marketplace.md` (1.0; P4). Tables: `bkg_*`, `mtc_*`, `rep_*`. Views `bkg_v_traveler_exposure`, `rep_v_reputation`.
- Folders (spec §1): `booking/`, `matching/`, `reputation/`, `contracts/`. Layer L6: reads network, shipments, access and money only through their contracts and read views.
- Stubs until later phases (spec §18.3): money dues and `cashThrottled` (P5-07), online payment (P5-04), custody `createDelivery` and delivery reads (P6-02), cancelling confirmed bookings refused with `CANCEL_NOT_ALLOWED` (P7-02).
- Built: P4-01 tables, P4-02 `matching/` (lists, `checkRequestLeg`/`checkOfferLeg` = `assertStillMatches`, `switch-guard.ts`), P4-03 `booking/` (`requests.ts` request/offer, `responses.ts` reject/withdraw, `booking-records.ts` transitions + state event + outbox, `booking-views.ts` the §13.2 body). P4-04 `booking/application/accept.ts` (the §6.1 accept transaction; `BookingRecords.accept` stamps `accepted_at`/`payment_due_at`/`confirmed_at`; `MatchFinder.checkAcceptEligibility` step 5, `checkAcceptLeg` step 9; `requireSwitchesOnTx` direct switch read). Custody skeleton in `modules/custody` (OP-11). P4-05 `booking/application/sweepers.ts` (spec §10: `sweep-requests`, `sweep-shipment-expiry`, `sweep-trip-progress`; registered only with `worker: true`, i.e. in `WorkerModule`; events `marketplace.booking.expired`, `marketplace.shipment.expired` — their messages are P4-06). Every status change goes through `BookingRecords.transition` (checks `BOOKING_TRANSITIONS` in contracts).
- Custody cap: `CFG-TRAVELER-CUSTODY-VALUE-CAP` tiers by completed deliveries (alpha-draft ₹5,000 / ₹10,000 / ₹20,000, OP-1).
- Tests: `apps/api/test/marketplace/` (`accept.test.ts` T-ACC-_, custody spy; `sweepers.test.ts` T-SWM-_ on the test worker, rows inserted directly), DB rules in `apps/api/test/db/marketplace-tables.test.ts`. Spec test ids: T-MTC, T-BKG, T-ACC, T-CON, T-REL, T-SWM, T-ALR, T-CAS, T-CHG.
- Tests: `test/marketplace/bookings.test.ts` (T-BKG-*) has the request/offer fixtures (signed-in users, trips, parcels, prices from the match list); don't jump the clock by hours there (sessions expire) — move `request_expires_at` instead.
- Gotchas: the accept transaction locks in Architecture §7.2 order and re-reads switch rows directly; error precedence is spec §6.2 (dues first); the P4 exit test races two accepts on one parcel — exactly one wins.

## Rules for every module

- Other modules only through `modules/<other>/contracts/index.ts` or events (lint `goparcel-boundaries`, Architecture §6.3). Never import another module's `application/`, `domain/` or `infrastructure/`, never query its tables.
- Time from the platform `Clock`; errors from `@goparcel/contracts` `errors.ts`; lock order Architecture §7.2; no personal data in logs or events.
- Recipes: skills `new-endpoint`, `new-migration`, `approved-doc-bump`. Find spec sections for a task: `pnpm docs:task <task id>`.

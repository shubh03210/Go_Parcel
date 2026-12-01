# Round-3 final verification: App Flow v1.1 and Design Brief v1.1 (1 Dec 2026)

Result: no High or Medium findings. All round-2 findings are fixed. Seven Low findings, all fixed in the drafts on 1 Dec 2026 (see "Resolution").

## Round-2 findings checked

| ID | Status |
|---|---|
| r2-3 M1 (restriction banner order) | FIXED: App Flow §2.2, §8 and §9 and Brief W13 all show one banner from `GET /me` `restrictionReasons[]`, with `DUES` first, then `RELIABILITY`, then the others |
| r2-3 M2 (lift restriction vs reinstate) | FIXED: App Flow §11.2 matches PRD §3.5 and Architecture §13.4, §8.1 and §7.1 |
| r2-3 L1 (`KYC_REQUIRED`, `LOST_CLAIM_TOO_EARLY`) | FIXED |
| r2-3 L2 (Travel Partner profile creation) | FIXED |
| r2-3 L3 (Brief wording) | FIXED |
| r2-3 L4 (routes mapped to two templates) | FIXED, except the `/recover` case (L4 below) |
| r2-3 L5 (`/settings/travel` build step) | FIXED |
| r2-5 L4 (header status rows) | FIXED |

## Findings (all Low) and resolution

| # | Finding | Resolution |
|---|---|---|
| L1 | App Flow: `DELETION_NOT_PENDING` sends the user to two places. §8 keeps them on the page; §9 sends them to `/home` | §8 now sends them to `/home` |
| L2 | App Flow §5.7: the address-meeting **Withdraw** button has no endpoint | Added `POST /bookings/:id/address-meeting {action: withdraw}`; after the reveal time it returns `ADDRESS_MEETING_CLOSED` |
| L3 | Brief W10: the mock-up's button labels differ from the App Flow | Now **Show my code** / **Enter their code instead** and **Quick message** |
| L4 | Brief §11.18: the `/recover` result pages fit both W1 and W13 | W13 now excludes the `/recover` results, which are W1 |
| L5 | App Flow §12.2 step 4: `/bookings*` also covers pages the Plan builds in steps 5 and 7 | Narrowed to `/bookings`, `/bookings/:id` |
| L6 | PRD ADMIN-003 still uses "reinstate" for lifting a restriction | Now "restrict / suspend / lift restriction (never `DUES`, PD-58) / reinstate suspended account" |
| L7 | Architecture §9.5 `/admin/*`: "reinstating a `DUES` restriction is refused" | Now "lifting a `DUES` restriction is refused" |
| note | App Flow: the dues restriction "lifts once paid or netted", but PD-58 also lists reversal | Now "paid, netted or reversed" in §2.2 and §3.4 |

## Confirmed consistent

- **Endpoints:** every App Flow button and read endpoint exists in Architecture §9.5, with matching actors and errors.
- **States:** every booking, delivery, trip, shipment, account and KYC state exists in Architecture §7.1, as do the money states in Brief §10.1.
- **Staff console:** command and role matrix matches PRD §3.5 and Architecture §13.4.
- **Decisions:** PD-57 and PD-58 wording matches across the documents.
- **`SERVICE_PAUSED`:** checked at publish.
- **Build steps:** §12.2 matches the Plan.
- **Template map and deliverables:** every route maps to exactly one template; deliverable IDs DD-1…DD-7 are used throughout.
- **Brief and TRD:** fonts, icons and budgets are consistent.

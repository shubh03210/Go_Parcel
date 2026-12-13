# Drafts

Documents being written or revised live here, in the area sub-folders listed in [../README.md](../README.md).

Nothing here is used for implementation. When a draft is approved, it moves to `../approved/` following the lifecycle in [../README.md](../README.md).

Currently (13 Dec 2026): the P3 module specifications, drafted for product-owner review. They gate Implementation Plan v1.6 phase P3 (spec gate, Plan §2.1; architecture §19). Each lists its open points in §18.

| Draft | Version | Covers |
|---|---|---|
| [`modules/network.md`](modules/network.md) | 0.1 | P3-01 … P3-05 network part: cities, places, distances, trips and stops, capacity, ticket proof, Travel Partner profile, vehicles and documents (KYC-005), train-data / routing / OCR ports with fake adapters and sandbox slots, route distance and fallback, `network.train-status` |
| [`modules/shipments.md`](modules/shipments.md) | 0.1 | P3-01, P3-02, P3-06, P3-07 shipments part: parcels, declarations, categories, publish gates (dues stub, account, KYC, switches), withdraw, cancel, draft deletion, pricing, quotes, draft estimate |
| [`modules/backoffice.md`](modules/backoffice.md) | 0.1 | P3-08 review-item core and SLA sweeper; P3-10a backend of the KYC, ticket and route-distance queues |

Earlier: the P2 module specifications (`access` 1.0, `comms` 1.0, platform 1.5) and TRD 1.6 were approved on 11 Dec 2026 and moved to `../approved/`.

Before that: the PD-59 WhatsApp-only messaging changes (PRD v2.5, Architecture v1.6, Schema v1.3, App Flow v1.2, Plan v1.4, platform v1.4) were approved on 11 Dec 2026 and moved to `../approved/`.

The platform module specification v1.0 was approved on 10 Dec 2026 and moved to `../approved/modules/`.

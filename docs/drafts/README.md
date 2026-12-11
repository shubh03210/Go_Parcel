# Drafts

Documents being written or revised live here, in the area sub-folders listed in [../README.md](../README.md).

Nothing here is used for implementation. When a draft is approved, it moves to `../approved/` following the lifecycle in [../README.md](../README.md).

Currently in review (spec gate for P2, Plan §2):

| Draft | Version | Covers |
|---|---|---|
| `modules/access.md` | 0.1 | P2-01, P2-03 … P2-08a, P2-10 … P2-12: OTP login, sessions, staff and TOTP, profile and consents, stub KYC, recovery and phone change, restrictions |
| `modules/platform.md` | 1.5 | Adds §14 `messaging` (P2-02): WhatsApp Cloud API and console adapters, dispatch record, alpha allow-list, OTP budgets, circuit breaker, delivery webhook, channel health |
| `modules/comms.md` | 0.1 | P2-09: notification templates, in-app rows, WhatsApp sending with retries, dead letters and ops alert, deep links |
| `technical-decisions/GOPARCEL_TECHNICAL_REQUIREMENTS.md` | 1.6 | "SMS" removed from the vendor-adapter list (PD-59 follow-up) |

Earlier: the PD-59 WhatsApp-only messaging changes (PRD v2.5, Architecture v1.6, Schema v1.3, App Flow v1.2, Plan v1.4, platform v1.4) were approved on 11 Dec 2026 and moved to `../approved/`.

The platform module specification v1.0 was approved on 10 Dec 2026 and moved to `../approved/modules/`.

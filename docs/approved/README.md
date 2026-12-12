# Approved documents register

These are the only documents used for implementation. The lifecycle is in [../README.md](../README.md).

| Document | File | Version | Approved by | Approved on | Previous version |
|---|---|---|---|---|---|
| Master PRD | [product/GOPARCEL_MASTER_PRD.md](product/GOPARCEL_MASTER_PRD.md) | 2.5 | Product owner | 11 Dec 2026 | v2.4 in `archive/product/` |
| Architecture and Technical Design | [architecture/GOPARCEL_ARCHITECTURE.md](architecture/GOPARCEL_ARCHITECTURE.md) | 1.8 | Product owner | 12 Dec 2026 (with the P2-04 pull request) | v1.7, v1.6, v1.5 in `archive/architecture/` |
| Technical Requirements and Tech Stack | [technical-decisions/GOPARCEL_TECHNICAL_REQUIREMENTS.md](technical-decisions/GOPARCEL_TECHNICAL_REQUIREMENTS.md) | 1.6 | Product owner | 11 Dec 2026 | v1.5 in `archive/technical-decisions/` |
| App Flow | [ux/GOPARCEL_APP_FLOW.md](ux/GOPARCEL_APP_FLOW.md) | 1.2 | Product owner | 11 Dec 2026 | v1.1, v1.0 in `archive/ux/` |
| UI/UX Design Brief | [ux/GOPARCEL_DESIGN_BRIEF.md](ux/GOPARCEL_DESIGN_BRIEF.md) | 1.2 | Product owner | 11 Dec 2026 | v1.1, v1.0 in `archive/ux/` |
| Database Schema | [architecture/GOPARCEL_DATABASE_SCHEMA.md](architecture/GOPARCEL_DATABASE_SCHEMA.md) | 1.4 | Product owner | 11 Dec 2026 | v1.3, v1.2, v1.1 in `archive/architecture/` |
| Implementation Plan | [planning/GOPARCEL_IMPLEMENTATION_PLAN.md](planning/GOPARCEL_IMPLEMENTATION_PLAN.md) | 1.4 | Product owner | 11 Dec 2026 | v1.3 in `archive/planning/` |
| Foundation Spike Report | [technical-decisions/GOPARCEL_SPIKE_REPORT.md](technical-decisions/GOPARCEL_SPIKE_REPORT.md) | 1.0 | Product owner | 9 Dec 2026 | — (new) |
| Module spec: platform (kernel) | [modules/platform.md](modules/platform.md) | 1.6 | Product owner | 12 Dec 2026 (with the P2-03 pull request) | v1.0 … v1.5 in `archive/modules/` |
| Module spec: access (identity, profile, KYC) | [modules/access.md](modules/access.md) | 1.1 | Product owner | 12 Dec 2026 (with the P2-04 pull request) | v1.0 in `archive/modules/` |
| Module spec: comms (notification core) | [modules/comms.md](modules/comms.md) | 1.0 | Product owner | 11 Dec 2026 | — (new) |
| Decision: WhatsApp-only OTP and notifications | [technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md](technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md) | 1.0 | Product owner | 11 Dec 2026 | — (new); recorded as PRD PD-59 / architecture AD-38 |

All seven were approved together on 1 Dec 2026 after a three-round cross-document audit (`../archive/reviews/cross-document/`); they form one consistent set. On 8 Dec 2026 Architecture v1.3, TRD v1.2 and Implementation Plan v1.2 added interim Render hosting until the AWS migration before Stage A (AD-37). On 9 Dec 2026 the foundation spike closed P0: Spike Report v1.0 (new), Architecture v1.4 (PD-38 → keep Prisma), TRD v1.3 (every [VERIFY] resolved, WSL2) and Implementation Plan v1.3 (P0 exit met; routing and train data gate before P3). On 10 Dec 2026, with the platform module specification v1.0, Database Schema v1.2 (OP-2 … OP-4), Architecture v1.5 (kernel error codes, OP-1; layout note, OP-7) and TRD v1.4 (tooling notes, OP-7); later the same day platform specification v1.1 (implementation details from P1-08, P1-14, P1-15) v1.2 (observability details from P1-16) and v1.3 (maintenance jobs, P1-17). On 11 Dec 2026 the WhatsApp-only messaging decision (PD-59, AD-38; decision note v1.0) was published as PRD v2.5, Architecture v1.6, Database Schema v1.3, App Flow v1.2, Implementation Plan v1.4 and platform specification v1.4: every OTP and notification goes by WhatsApp (Meta Cloud API, direct), with no SMS for now. Changes during implementation are made only when needed, through the lifecycle in [../README.md](../README.md) (new draft → approval → new version here).

Development status: **started** ("START DEVELOPMENT", 8 Dec 2026). P0 (foundation spike) closed on 9 Dec 2026. P1 (foundation) closed on 11 Dec 2026: P1-01 … P1-23 done, staging on Render live since 10 Dec 2026 and deployed on every merge to `main`; the platform module specification was approved on 10 Dec 2026 (spec gate for P1-05 … P1-17). P2 (identity and notification core) in progress: the module specifications `access` 1.0, `comms` 1.0 and platform 1.5 (§14 messaging) were approved on 11 Dec 2026 (spec gate for P2).

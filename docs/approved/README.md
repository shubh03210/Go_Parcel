# Approved documents register

These are the only documents used for implementation. The lifecycle is in [../README.md](../README.md).

| Document | File | Version | Approved by | Approved on | Previous version |
|---|---|---|---|---|---|
| Master PRD | [product/GOPARCEL_MASTER_PRD.md](product/GOPARCEL_MASTER_PRD.md) | 2.15 | Product owner | 29 Dec 2026 (with the P4-03 pull request) | v2.14, v2.13, v2.12, v2.11, v2.10, v2.9, v2.8, v2.7, v2.6, v2.5, v2.4 in `archive/product/` |
| Architecture and Technical Design | [architecture/GOPARCEL_ARCHITECTURE.md](architecture/GOPARCEL_ARCHITECTURE.md) | 1.27 | Product owner | 29 Dec 2026 (with the P4-04 pull request) | v1.26, v1.25, v1.24, v1.23, v1.22, v1.21, v1.20, v1.19, v1.18, v1.17, v1.16, v1.15, v1.14, v1.13, v1.12, v1.11, v1.10, v1.9, v1.8, v1.7, v1.6, v1.5 in `archive/architecture/` |
| Technical Requirements and Tech Stack | [technical-decisions/GOPARCEL_TECHNICAL_REQUIREMENTS.md](technical-decisions/GOPARCEL_TECHNICAL_REQUIREMENTS.md) | 1.6 | Product owner | 11 Dec 2026 | v1.5 in `archive/technical-decisions/` |
| App Flow | [ux/GOPARCEL_APP_FLOW.md](ux/GOPARCEL_APP_FLOW.md) | 1.10 | Product owner | 28 Dec 2026 (with the P3-09 pull request) | v1.9, v1.8, v1.7, v1.6, v1.5, v1.4, v1.3, v1.2, v1.1, v1.0 in `archive/ux/` |
| UI/UX Design Brief | [ux/GOPARCEL_DESIGN_BRIEF.md](ux/GOPARCEL_DESIGN_BRIEF.md) | 1.2 | Product owner | 11 Dec 2026 | v1.1, v1.0 in `archive/ux/` |
| Database Schema | [architecture/GOPARCEL_DATABASE_SCHEMA.md](architecture/GOPARCEL_DATABASE_SCHEMA.md) | 1.10 | Product owner | 29 Dec 2026 (with the P4-02 pull request) | v1.9, v1.8, v1.7, v1.6, v1.5, v1.4, v1.3, v1.2, v1.1 in `archive/architecture/` |
| Implementation Plan | [planning/GOPARCEL_IMPLEMENTATION_PLAN.md](planning/GOPARCEL_IMPLEMENTATION_PLAN.md) | 1.13 | Product owner | 29 Dec 2026 (with the P4-02 pull request) | v1.12, v1.11, v1.10, v1.9, v1.8, v1.7, v1.6, v1.5, v1.4, v1.3 in `archive/planning/` |
| Foundation Spike Report | [technical-decisions/GOPARCEL_SPIKE_REPORT.md](technical-decisions/GOPARCEL_SPIKE_REPORT.md) | 1.0 | Product owner | 9 Dec 2026 | — (new) |
| Module spec: platform (kernel) | [modules/platform.md](modules/platform.md) | 1.12 | Product owner | 28 Dec 2026 (with the P3-10a pull request) | v1.0 … v1.11 in `archive/modules/` |
| Module spec: access (identity, profile, KYC) | [modules/access.md](modules/access.md) | 1.11 | Product owner | 29 Dec 2026 (with the P4-03 pull request) | v1.10, v1.9, v1.8, v1.7, v1.6, v1.5, v1.4, v1.3, v1.2, v1.1, v1.0 in `archive/modules/` |
| Module spec: comms (notification core) | [modules/comms.md](modules/comms.md) | 1.1 | Product owner | 12 Dec 2026 (with the P2-09 pull request) | v1.0 in `archive/modules/` |
| Module spec: network (routes, trips, Travel Partners) | [modules/network.md](modules/network.md) | 1.2 | Product owner | 29 Dec 2026 (with the P4-03 pull request) | v1.1, v1.0 in `archive/modules/` |
| Module spec: shipments (parcels, declarations, pricing) | [modules/shipments.md](modules/shipments.md) | 1.4 | Product owner | 29 Dec 2026 (with the P4-03 pull request) | [v1.3](../archive/modules/shipments_v1.3.md), [v1.2](../archive/modules/shipments_v1.2.md), [v1.1](../archive/modules/shipments_v1.1.md), [v1.0](../archive/modules/shipments_v1.0.md) |
| Module spec: backoffice (review items, P3 queues) | [modules/backoffice.md](modules/backoffice.md) | 1.2 | Product owner | 28 Dec 2026 (with the P3-10a pull request) | [v1.1](../archive/modules/backoffice_v1.1.md), [v1.0](../archive/modules/backoffice_v1.0.md) |
| Module spec: marketplace (matching, requests, offers, acceptance, alerts, cascade, reliability) | [modules/marketplace.md](modules/marketplace.md) | 1.0 | Product owner | 28 Dec 2026 | — (new) |
| Decision: WhatsApp-only OTP and notifications | [technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md](technical-decisions/GOPARCEL_DECISION_WHATSAPP_ONLY_OTP.md) | 1.0 | Product owner | 11 Dec 2026 | — (new); recorded as PRD PD-59 / architecture AD-38 |

All seven core documents were approved together on 1 Dec 2026 after a three-round cross-document audit (`../archive/reviews/cross-document/`). Later versions are listed in the table; how the set evolved is in [../archive/REGISTER_HISTORY.md](../archive/REGISTER_HISTORY.md). Changes during implementation are made only when needed, through the lifecycle in [../README.md](../README.md).

Development status: **started** 8 Dec 2026. P0–P3 built and merged (P3 completed 28 Dec 2026, on the fake train-data and routing adapters). P4 (marketplace part 1) in progress: marketplace specification 1.0 approved 28 Dec 2026; P4-01 and P4-02 merged; P4-03 (requests and offers) built; P4 runs on stubs for payments (until P5) and custody (until P6). Open waits: staging deploys paused (`STAGING_DEPLOY=false`) until the Meta WhatsApp credentials are on Render, so staging runs the pre-P2 build; the P2 real-WhatsApp check and the P3 exit demo on real schedule data wait for Meta and for the train-data vendor (OQ-19, network OP-23). Full narrative: [../archive/REGISTER_HISTORY.md](../archive/REGISTER_HISTORY.md). Add new status here in one line; move older detail to that file.

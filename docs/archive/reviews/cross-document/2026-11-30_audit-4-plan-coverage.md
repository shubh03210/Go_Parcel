## Coverage audit: Implementation Plan v1.0 against the approved docs

I read every approved document named in the brief. I changed no files.

**Confirmed deferred, not re-reported:** plan §10 lists the App Flow §12.2 omissions (`/`, `/home`, `/parcels`, `/trips`, `/more`, `/legal/*`). It also lists five early placements against architecture §16: notification core, approvals table, review-item core, support-case core and payable items/holds.

### Verdict by category
| Category | Verdict |
|---|---|
| PRD §4 features, §12.2 MVP table | COVERED (traceability notes only, see L1) |
| NFRs | COVERED except the Low gaps in L3 |
| §11 KPIs | COVERED: analytics consumer in P7-07, KPI views in P9-07a |
| §12.5 pilot gate items 1–10 | COVERED |
| App Flow §2.4 routes, §11.1 admin routes | COVERED (one sequencing issue, M3) |
| App Flow §11.2 staff commands | **GAPS** (H2, H3) |
| Schema tables and views | COVERED. Every table and all 7 views are placed and forward FKs are handled. Two timing errors: H1, H4 |
| Architecture §9.5 endpoints | **GAPS** (M5, M6) |
| §7.6 sweepers and jobs | COVERED (completion logic, M1) |
| §6.4 kernel components (17) | COVERED; `messaging` is built in P2-02 |
| §15 test suites | Mostly covered (M2, M7, M8) |
| §14.1 spike, §14.3 CI 1–10, §14.4 guards, §14.7 drills | COVERED |
| Posting rules E1–E29, E4f, E6d, E23R, E25R | COVERED, all 30 placed (timing issue, M8) |
| §18 external items X-1..X-9 | COVERED except X-7 (L2) |
| TRD §6, §7, §8, TD-01..TD-20 | COVERED except the spike checks (H6) and TD-12 (L2) |
| Design deliverables D-1..D-7 | COVERED (D-3 is built by P1-21 but not named in the plan's design schedule) |

### High: missing work or wrong order
- **H1 – P8-01.** Architecture §8.15 says `pay_person_fy_gross` is updated at every earning event. Those events start in P6 (pickup, delivery), but the plan creates the table in P8. *Fix:* create it in P5-01 and call the update from P6-03 and the P7 outcome tasks.
- **H2 – P7-03 / P9-07.** Three staff commands from App Flow §11.2 and architecture §13.4 have no task: Change delivery stop, Extend final-destination window (PD-05), and Correct return fault. *Fix:* add the backend to P7-03 and the screens to P9-07.
- **H3 – P8-03.** Reopen custody (✋ two-person approval, PD-28) has only its marketplace half, in P7-04. The trust command `trust.reopenCustody(disputeId)` is missing. *Fix:* add it to P8-03.
- **H4 – P9-02 vs P7-03.** The `RETURN_NEEDED` review-item type is added only in P9. But P7's `sweep-missed-collection` and the refusal flows raise it, and the P7 exit criteria and tests depend on it. *Fix:* move this type to P7-03.
- **H5 – P2-08 / P6-07.** When the recovery selfie re-match fails, access emits `access.recovery.rematch_failed` and backoffice should open a support case (schema §3.5). No phase adds that subscriber. *Fix:* add it to P6-07, the backoffice subscriber.
- **H6 – P0.** TRD §0 requires the spike to confirm its own [VERIFY] items, but P0 only checks architecture §14.1. Unchecked: Node 26 compatibility (TD-01), nestjs-zod (TD-04), Serwist (TD-11) and the CommonJS/ESM build with Prisma (§3.1). *Fix:* add them to P0-06/P0-10.

### Medium: an engineer would have to guess
- **M1 – P4-05.** `sweep-trip-progress` moves a trip IN_PROGRESS → COMPLETED by re-checking deliveries through custody's read contract, which doesn't exist until P6. *Fix:* name a stub that P6-02 completes.
- **M2 – P5-11.** It tests "dues payment vs netting", but netting arrives in P8-02. *Fix:* drop it from P5; P8-07 already covers it.
- **M3 – P2-10.** `/settings/travel` falls under `/settings*` in P2, but its endpoint `PATCH /me/travel-settings` and the `trv_traveler_profile` table come in P3-05. *Fix:* hide the screen until P3-05.
- **M4 – P1.** Architecture §10.6 hardening has no task: `api_rw`/`worker_rw` roles and grants (insert-only on append-only tables), Data API disabled, owner role used only for migrations. *Fix:* add to P1-05/P1-19.
- **M5 – P6-02.** `POST /deliveries/{id}/codes/{stage}/regenerate` (counterparty, with a CODE_REGEN OTP) is not named. P6-07 covers only the recipient's regenerate. *Fix:* name it in P6-02.
- **M6 – P2-02 / P10-00.** `POST /webhooks/{provider}` also covers NOTIF-002 (messaging delivery reports, which trigger the SMS fallback) and KYC callbacks. Only payment webhooks have a task (P5-03). *Fix:* add them to P2-02 and P10-00.
- **M7 – P7-09.** It promises end-to-end tests for every C.8.1 row, but LOST and damage outcomes need dispute decisions (P8-03), and E28 is only triggered that way. *Fix:* move those rows to P8-07.
- **M8 – P5-11 / P8-07 / P9-03.** Three §15 failure-path tests are only drills in P11, not automated tests: release-instruction UNKNOWN, worker outage with payments due, and dual messaging outage with an ops-issued code. *Fix:* add them as tests to those tasks.
- **M9 – P5-04 (ownership).** The task puts the capture-confirmation handler and `marketplace.sweep-payment-due` inside a money task. Money (L2) calling `custody.createDelivery` would be an upward call. *Fix:* label those parts as marketplace.
- **M10.** Two items have no task: evidence export with a KMS-signed manifest (architecture §8.10 item 7) and the KMS re-encryption/rotation job (§10.2). *Fix:* add to P6-06 and P9-05/P11.

### Low
- **L1 – traceability (§8).** SHIP-005 is traced to P3 but its expiry sweep is in P4. TRIP-006 completion spans P4 and P6.
- **L2 – missing details.**
  - The `platform.partitions` job must cover `trk_analytics_event`, which arrives in P7-01.
  - Support/on-call hours (X-7, OQ-14) are not in the §3 prerequisites.
  - Sentry off on `/r/*` (TD-12) is not stated.
  - Ops trip cancel (PD-48), support cancel-before-pickup and staff opening/closing a messaging incident have no named console task.
- **L3 – NFR checks.** NFR-PERF-03 (first paint), NFR-PERF-04 (OTP within 30 s) and NFR-SEC-03 (ASVS L2) have no explicit check.
- **L4 – ownership wording.**
  - P9-07b says staff reveals are logged "in the `*_sensitive_access` tables". It should go through each owning module's contract.
  - P2-05 creates the backoffice table `adm_pending_approval` inside an access task. Architecture §6.4 puts approvals in the kernel, while the schema treats `adm_` as backoffice. Note this for the next architecture revision.

### Contradictions with approved documents
- H1: the plan vs architecture §8.15.
- H4: P9-02 timing vs the architecture §7.6 sweep and §8.8 step 1.
- M7: P7-09 vs the fact that C.8.1 LOST/damage outcomes need dispute decisions.
- H6: P0 exit criteria vs TRD §0.

GAPS: H1, H2, H3, H4, H5, H6, M1–M10

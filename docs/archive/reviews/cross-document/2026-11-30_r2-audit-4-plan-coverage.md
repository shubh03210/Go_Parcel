## Coverage audit: Implementation Plan v1.1 draft against the 30 Nov drafts

I edited nothing. I read the plan, audit-4, audit-5 and the fix-spec. I checked the plan against PRD v2.4 (§4 IDs, §12.2, §12.5), Architecture v1.2 (§7.6, §8.1, §8.5.4, §8.6–8.7, §9.5, §13.4, §14, §15, §16), Schema v1.1 (all tables and views, §9.1/§9.2 FKs), TRD v1.1 (the [VERIFY] items and TD-01..20), App Flow v1.1 (§2.4, §11, §12.2) and Design Brief v1.1 (§15).

### 1. Earlier findings

| ID | Verdict | Evidence |
|---|---|---|
| H1 | FIXED | `pay_person_fy_gross` is created in P5-01, updated in P6-03 and P7-03, and read in P8-02 |
| H2 | FIXED | P7-03 has the backend for change delivery stop, extend final-destination window and correct return fault; P9-07 has the screens |
| H3 | FIXED | P8-03 has `trust.reopenCustody(disputeId)` ✋ |
| H4 | FIXED | P7-03 adds `RETURN_NEEDED`; P9-02 notes it was added there |
| H5 | FIXED | P6-07: the backoffice subscriber handles `access.recovery.rematch_failed`; P6-10 tests it |
| H6 | FIXED for the four original items (P0-09a plus the widened P0 exit). New v1.1 [VERIFY] items are missing, see N-M7 |
| M1 | FIXED | P4-05 stub, completed by P6-02 |
| M2 | FIXED | P5-11 defers the netting test to P8-07 |
| M3 | FIXED | P2 stubs and P3-05 |
| M4 | FIXED | P1-05 (roles and grants, CI test) and P1-19 (Data API off, owner credential only in CD) |
| M5 | FIXED | P6-02 (counterparty regenerate, `REGENERATE_NOT_ALLOWED`) |
| M6 | FIXED | Messaging webhooks in P2-02; KYC callbacks in P10-00 |
| M7 | FIXED | P7-09 excludes the LOST/damage rows; P8-07 covers them, incl. E28 |
| M8 | FIXED | P5-11 (release-instruction UNKNOWN), P8-07 (worker outage), P9-03 (dual messaging outage) |
| M9 | FIXED | P5-04 has [money] / [marketplace] labels |
| M10 | FIXED | P6-06 (signed evidence export), P9-05a (`platform.kms-reencrypt`, KEK and JWT rotation) |
| L1 | FIXED | §8 notes on SHIP-005 and TRIP-006 |
| L2 | FIXED | P7-01 partitions; §3 and P10-05 on-call hours (X-7); P6-09/P6-10 TD-12; staff command wiring in P7-02 and P9-03 |
| L3 | FIXED | P10-03 (NFR-PERF-03/04), P2-12 and P11-02 (OTP timing), P11-03 (ASVS L2) |
| L4 | FIXED | P9-07b reveals go through the owning module's contract; P2-05 and §10 state approvals ownership |
| Audit-5 item 1 | FIXED | P0-09a |
| Audit-5 item 5 | FIXED | DD-1..DD-7 throughout (§3, §6, P1-21, P10-04) |
| Audit-5 item 6 | FIXED | P6-09 and P6-10 (`/r/*` has no Sentry, CSP check) |
| Audit-5 item 7 | FIXED | §2.2 config-PR exception |

### 2. New findings

**High:** none.

**Medium**
- **N-M1: the plan's placements contradict Architecture v1.2 §16, and the plan's own rule would undo them.**
  - Arch §16 puts the "reliability threshold" in step 7. The plan has it in P4-08a.
  - Arch §16 puts "release instructions" in step 8. The plan has them in P5-06a.
  - Arch §16 puts "deletion and its cancellation" in step 2 (access). The plan has them in P9-06.
  - Plan §10 claims "Architecture v1.2 §16 records these … if its wording differs, the Architecture wins." Taken literally, that forces the work back to the architecture's steps.
  - *Fix:* list these three placements, plus `pay_person_fy_gross`, in plan §10. Align Arch §16 steps 2, 5, 7 and 8 in the same draft round, or reword the "Architecture wins" sentence.
- **N-M2: `ACCOUNT_RESTRICTED` / `ACCOUNT_SUSPENDED` are not checked on trip or parcel publish.**
  - Arch §9.5 lists both errors on `POST /trips/{id}/publish` and `POST /shipments/{id}/publish`. Fix-spec S11 covers "publish, request, offer, accept".
  - P3-04, P3-06 and P3-11 never mention them. Only P4-10 tests request, offer and accept. The restriction model already exists from P2-08a.
  - *Fix:* add the guard to P3-04 and P3-06 and tests to P3-11.
- **N-M3: emergency switches are covered only at publish time.**
  - Arch §7.7 (BR-44) also requires these. None of them is named in any task or test:
    - matching hides paused results; requests, offers and accepts are rejected with `SERVICE_PAUSED`;
    - `SWITCH-PAY-ONLINE` / `-CASH-PICKUP` / `-COD`;
    - `SWITCH-PAYOUTS` gates the payout run;
    - `SWITCH-OTP-FORCE-SMS` in OTP sending (§8.1).
  - *Fix:* add them to P4-02, P4-03 and P4-04, P4-10, P5-04, P8-02 and P2-02.
- **N-M4: the restriction cascade covers only one of three triggers.**
  - Arch §8.1 runs the cascade on `access.restrict | suspend | requireReverify`. The events are `access.user.restricted`, `.suspended` and `access.kyc.reverify_required` (§7.5 table).
  - P4-07 subscribes only to `access.user.restricted`.
  - *Fix:* add the other two events to P4-07 and its tests.
- **N-M5: the FRAUD-002 risk actions have no backend task.**
  - App Flow §11.2 and Arch §13.4 list: dismiss, restrict (`RISK`, through `access.restrict`), suspend, require re-KYC, hold payouts.
  - P8-04 builds only rules and flags. P8-06 builds only the `/admin/risk` screen [FE]. Other queues got explicit backend tasks (P3-10a, P6-09a, P9-07b).
  - *Fix:* add a P8 backend task with tests.
- **N-M6: review-item types raised in P6 are added only in P9-02.** This is the same defect class as H4.
  - P6-05 has backoffice open an EARLY_DELIVERY review item. The P6 sweepers `sweep-overdue`, `sweep-photos` and `sweep-sync` raise ops items: Arch §7.1 says overdue "raises an alert and an ops item (HAND-013)", and HAND-013 is tested in P6-10.
  - But `EARLY_DELIVERY`, `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE` and `PACKING_GAP` only appear in P9-02's "remaining types".
  - *Fix:* add these types and their backoffice subscribers in P6-05. Keep the decision commands in P9-02.
- **N-M7: TRD v1.1 added [VERIFY] items that P0-09a does not list.**
  - The missing items are TD-16 / TRD §2 and §6: the `supabase/postgres` image tag matching the project's Postgres 17 minor, and the PostGIS 3.x minor. They are used by Compose and Testcontainers.
  - P0-03 and P1-03 just say "Postgres 17 + PostGIS". The generic P0 exit clause covers these items in principle, but P0-09a's explicit list does not include them.
  - *Fix:* add them to P0-09a and name the image in P1-03.

**Low**
- **N-L1:** `GET /me` `restrictionReasons[]` and the banner order (DUES, then RELIABILITY, then others; fix-spec S11) are not named in P2-08a or P2-10.
- **N-L2:** two recipient-page error paths have no task or test:
  - Recipient-page code regeneration has the same lockout rule (`REGENERATE_NOT_ALLOWED`, Arch §9.5). P6-07 and P6-10 test only the counterparty path.
  - `POST /recipient/{token}/report` can return `LOST_CLAIM_TOO_EARLY`. No task assigns it, and P8-07 tests only `/disputes`.
- **N-L3: P5's exit criterion can't be shown with real flows yet.** "Dues above `CFG-DUES-BLOCK` restrict…" needs dues items, but the first rules that create them (E8/E9) come in P6. *Fix:* name a test or alpha seeding path, or move that criterion to P6.
- **N-L4:** plan §10's first bullet is stale. App Flow v1.1 §12.2 now lists `/`, `/home`, `/parcels`, `/trips`, `/more` and `/legal/*`.
- **N-L5:** P0-04 says "session pooler/IPv4". TRD v1.1 and Arch §14.1 say "session pooler or direct connection, per spike outcome".
- **N-L6:** P8-03 doesn't state that the appeal decision is ✋ and must not be made by the original decider (App Flow §11.2; schema `dsp_appeal`).
- **N-L7:** the §15 concurrency case "two sweepers on the same table (`plt_sweep_lease`)" isn't named. The P1 exit names only two workers on one sweeper.
- **N-L8:** §8 traces KYC-002 only to P2 ("stub"), but its manual review backend is P3-10a. FRAUD-002 is traced to P8 without a backend (see N-M5).

### 3. Ordering and module ownership
- **Used before built:** only N-M6 (types raised in P6, added in P9).
- Every other stub names its completing task: P3/P4 dues → P5-07; `custody.createDelivery` → P6-02; trip-progress → P6-02; pending reports → P7-02; Appeal → P8-03; privacy → P9-06; `/settings/travel` → P3-05.
- **Calls go down only:**
  - money → access (P5-07a);
  - marketplace → money and custody (P5-04, P6-03, P6-05);
  - backoffice → access and marketplace (P9-02, P7-03);
  - trust → marketplace (P8-03).
- **Higher modules learn by events:** reliability → backoffice; recipient report → backoffice and trust.
- No upward calls found.

### 4. Traceability and effort
- §8 covers every PRD feature ID (AUTH..INC, 100 IDs). Only the N-L8 notes apply.
- The posting-rules line places all 30 codes (E1–E15, E17, E20–E29, E4f, E6d, E23R, E25R), and each matches its task.
- **Effort table:**
  - Low ends: 4+15+11+12+12+18+15+16+14+11+7+15+9 = **159** ✓
  - High ends: 5+18+13+14+14+21+18+19+16+13+9+20+11 = **191** ✓
  - Calendar: 159–191 ÷ 21 ≈ 7.6–9.1 months with one engineer, so "7.5–9.5" ✓. With two engineers the arithmetic gives about 3.8–4.6 months; the plan says 5–6, which its caveat about imperfect splitting covers.

### Coverage verdict

| Category | Verdict |
|---|---|
| PRD §4 features, §12.2 MVP | COVERED (FRAUD-002 backend: N-M5) |
| PRD §12.5 gate items 1–10 | COVERED |
| App Flow §2.4 routes, §11.1 admin routes | COVERED |
| App Flow §11.2 staff commands | GAPS: N-M5 (risk actions), N-L6 |
| Schema tables (all) and 7 views; forward FKs | COVERED (`delivery_id`, `booking_id`, `payout_id` FKs and `ops_review_item.user_id` handled). Type timing: N-M6 |
| Arch §9.5 endpoints | COVERED by task or feature, except N-M2, N-L1, N-L2 |
| §7.6 sweepers and jobs (incl. dispute-SLA, review-item-SLA, kms-reencrypt, release instructions, dues-policy) | COVERED (§5 plus tasks) |
| Posting rules (30 codes) | COVERED |
| §15 suites and failure paths | COVERED except N-L7 (PITR replay is a P11 drill only, as before) |
| v1.2 mechanisms | COVERED: `idn_restriction`, `plt_sweep_lease`, PD-57, PD-58, `RELIABILITY_REVIEW`, `TRAVELER_CLAIM_TOTAL`, `LOST_CLAIM_TOO_EARLY`, `DELETE /me/deletion`, COD outbound once, E15/E7, E23R IN_PAYOUT, sender KYC at accept, `REGENERATE_NOT_ALLOWED`. GAPS: `ACCOUNT_RESTRICTED` on publish (N-M2), switches beyond publish (N-M3) |
| TRD [VERIFY] items, TD-01..20 | GAPS: N-M7 (TD-16); N-L5 |
| Design DD-1..DD-7 | COVERED |
| Arch §16 consistency | GAPS: N-M1 |
| §8 traceability, effort arithmetic | COVERED (N-L8 notes) |

GAPS: N-M1, N-M2, N-M3, N-M4, N-M5, N-M6, N-M7

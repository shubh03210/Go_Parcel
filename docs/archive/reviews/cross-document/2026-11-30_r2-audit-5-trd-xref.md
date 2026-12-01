## Audit-5 recheck of the seven GoParcel drafts (read-only, no files edited)

All ten audit-5 items are fixed. I found no High or Medium findings, only four Low ones, and none of them conflicts with a higher document.

### 1. Earlier items 1–10

| # | Verdict | Evidence |
|---|---|---|
| 1 | FIXED | Plan P0-09a (line 140) lists the four TRD [VERIFY] items: Node 26/24 (TD-01), CommonJS with Prisma (§3.1), `nestjs-zod` (TD-04), Serwist (TD-11). The P0 exit (line 143) now reads "architecture §14.1 **and every TRD [VERIFY] item**". There is a small gap, see L1. |
| 2 | FIXED | PRD C.8 PD-57 (line 2369). D-14 row (line 2229) has the note "Website phase: see PD-57". HAND-002 (line 1205), Architecture §8.9, TRD §4.4, App Flow (lines 365, 366, 478, 503, 550) and Plan P7-06 all cite PD-57. |
| 3 | FIXED | TRD §3.2 (line 104) now says "session pooler (IPv4) or direct connection, per the spike outcome", matching Architecture §14.1 item 1. |
| 4 | FIXED | TRD §7 (line 249) gates "E1–E29 plus E4f, E6d, E23R, E25R". The §3.2 budget formula `api × (pool + 1) + …` matches Architecture §14.1 item 1 exactly. |
| 5 | FIXED | Brief §15 now uses DD-1…DD-7, with a rename note at line 709. No bare D-1..D-7 is left in any draft; the Plan uses DD-n throughout. |
| 6 | FIXED | Plan P6-09 disables `@sentry/nextjs` on `/r/*`, and P6-10 adds a check of the CSP and the served HTML. |
| 7 | FIXED | Plan §2.2 (line 80) adds the config-PR exception: product owner as second approver (ADMIN-007, architecture §12). |
| 8 | FIXED | Brief §5 (lines 149–151) and §14 (line 691) say variable fonts, 2 families, 2 files. Mukta is dropped (line 727). §2 item 6 still says "system-friendly fonts". That wording is vague but doesn't contradict anything. |
| 9 | FIXED | PostGIS 3.x as shipped with Supabase Postgres 17, and the `supabase/postgres` image tag matching the project's Postgres 17 minor [VERIFY], in TRD §2, §6, §7 and TD-16. |
| 10 | FIXED (all 8 sub-items) | • App Flow §15 intro now reads "two approved documents … (three rows below)" and "approved … 27 Nov".<br>• App Flow §14 runs 14.1–14.4 in order.<br>• Schema §1.3 (line 67) now comes before §1.3a (line 88).<br>• Architecture §0.1 and the §5 tree list all seven documents.<br>• PRD E.3 row (line 2593) reads "PRD §1.15; Architecture §6, §14.1".<br>• PRD header says v1.0 "is not in the repository".<br>• Brief §11.18 maps `/legal/*` to W7 (line 652).<br>• Architecture §14.2 has the `dev` (Seoul) row. |

**TRD §0.1 and §0.2:** clear and non-conflicting. §0.1 is dated and labelled "before approval (26 Nov 2026)" and names v0.2. §0.2 says outright that "the v1.0 review above … is kept as history", and it names PRD v2.4 and Architecture v1.2. One nit: the §0.2 table has 4 rows, but the 1.1 change-log row also lists "§4.4 live location cites PD-57", which §0.2 doesn't mention.

The deferred items listed in audit-5 are also resolved:
- The TRD header now builds on PRD v2.4 and Architecture v1.2.
- App Flow §12.2 now covers `/`, `/home`, `/parcels`, `/trips`, `/more` and `/legal/*` (line 764).
- Schema §0 now reads "aligned in Architecture v1.2".

### 2 and 3. Findings

**High:** none. **Medium:** none.

**Low**
- **L1 – Plan.** Two Plan spike tasks don't fully match the updated TRD:
  - P0-09a lists the TRD [VERIFY] items as if complete, but leaves out the two that TRD v1.1 added: the `supabase/postgres` image tag and the PostGIS minor (TRD §2, §6, §7, TD-16).
  - P0-03 (line 133) and P1-03 (line 151) still say only "Postgres 17 + PostGIS in Docker".
  - The P0 exit criterion still catches these, so this isn't a conflict. **Change the Plan:** add the image-tag and PostGIS check to P0-09a, and name the `supabase/postgres` image in P0-03 and P1-03.
- **L2 – Plan.** P0-04 (line 134) says "session pooler/IPv4" only. TRD §3.2 and Architecture §14.1 item 1 both say "session pooler (IPv4) or direct connection". **Change the Plan:** add "or direct connection".
- **L3 – Architecture.** Two events used in other drafts are missing from the §7.5 event catalogue:
  - `access.recovery.rematch_failed`, used in Schema §3.5 (line 230) and Plan P2-08 and P6-07.
  - `custody.recipient.report_submitted`, used in Plan P6-07.

  Both were already in the approved Schema/Plan. The catalogue is titled "Core", so this is not a conflict. **Change the Architecture:** add both rows to §7.5.
- **L4 – cosmetic.** Three small wording issues:
  - Schema line 644 says "the §14.5 alert". Schema has no §14.5; it means architecture §14.5. **Change the Schema.**
  - Plan P11-04 (line 352) cites "§12.5 item 7" for the dual-messaging-outage drill. PRD §12.5 item 7 is the restore and worker-outage drills; dual messaging outage is item 6 (runbooks). **Change the Plan.**
  - Header wording differs between drafts. **Change the App Flow and Brief headers to match the others:**
    - App Flow and Brief status rows point to `docs/drafts/README.md`; the other five point to `docs/README.md`.
    - Architecture, Schema and TRD cite `docs/approved/…` paths for versions that are still drafts. App Flow and Brief explain this ("drafts, approved together…").

### Confirmed consistent
- **Section references:** a script checked every "<doc> §x" reference across all seven drafts. Each one points to an existing section, and the content matches.
  - The script raised only two exceptions, both fine: the historical "PRD v1.0 §6.8", and a false positive in Architecture §12 that is a local §8.11 reference.
  - I spot-checked item-level references, which also hold: architecture §8.10 item 7, §14.3 stages 1–8, §18 X-2 and X-7, PRD §12.5 items 2, 5 and 6, and TRD §0, §3.1, §6, §7 and §9.
- **IDs:** every ID used is defined, with the meaning claimed:
  - PD-01..58, D-01..22, AD-01..36, TD-01..20, BR-01..45 and DD-1..7.
  - AD-31..36 match §8.1, §8.6, §7.6, §8.7 and §8.5.4; lock rank 14 is correct for `pay_release_instruction`.
  - PD-57 and PD-58 are used correctly in the Architecture, Schema, App Flow and Plan.
  - The only unmatched IDs were the sample ticket numbers in the Brief mock-up (D-1042, D-1039).
- **Config and switch keys:**
  - All 87 `CFG-*` keys used are in PRD Appendix A, including `CFG-TRAVELER-CLAIM-TOTAL` (₹5,000, PROPOSED). The only one missing is `CFG-DISTANCE-FACTOR`, which the architecture correctly lists as removed.
  - Every `SWITCH-*` key is in ADMIN-007, including the new publish-time and `SWITCH-TRAVELER-ONBOARDING` rules.
- **Error codes:** every code used in the Schema, TRD, App Flow, Brief and Plan is defined in the PRD or the architecture. The new ones (`LOST_CLAIM_TOO_EARLY`, `DELETION_NOT_PENDING`, `REGENERATE_NOT_ALLOWED`, `ACCOUNT_RESTRICTED`, `SERVICE_PAUSED`, `DUES_BLOCKED`) are all in App Flow §9.
- **Jobs and sweepers:** every job and sweeper named in the Plan, Schema or App Flow is in architecture §7.6, including `money.dues-policy`, `money.dues-age`, `money.sweep-release-instructions`, `trust.sweep-dispute-sla`, `backoffice.sweep-review-item-sla` and `platform.cleanup`.
- **Version citations:** every forward reference names PRD v2.4, Architecture v1.2, Schema v1.1, TRD v1.1, App Flow v1.1, Brief v1.1 and Plan v1.1. Every older citation sits in a clearly historical record:
  - TRD §0.1 and its 0.2 change-log row
  - App Flow §14 and §15
  - Architecture §0.4 and §20
  - Schema change-log row 0.1
  - PRD v1.0 traceability
- **Headers and change logs:** every header reads "Draft for product-owner review (cross-document audit fixes, 30 Nov 2026)", and every change log has a row dated 30 Nov 2026. `docs/drafts/README.md` matches the seven version pairs.
- **Tech stack (task 3):**
  - Pooling wording and connection budget (including LISTEN) match between TRD §3.2 and Architecture §14.1. Plan P0-04 includes the LISTEN connection; only its pooling wording differs (L2).
  - The posting-rule set matches across Architecture §8.5.4, Architecture §15, the Schema journal CHECK, TRD §7 and Plan §2.3 and line 412.
  - The PostGIS and Testcontainers pins are consistent within the TRD and don't conflict with the Architecture ("Testcontainers PostGIS") or the Schema.
  - Sentry is off on `/r/*` in TRD §4.6 and TD-12, Architecture §9.3 item 5 (strict CSP, no third-party scripts), App Flow, and Plan P6-09 and P6-10.
  - Fonts are defined only in the Brief (variable fonts, 2 files, self-hosted through `next/font`), and nothing in the TRD conflicts.
  - pg-boss schema installed in CD matches across TRD §3.3, Architecture §7.6 and §14.1 item 2, and Plan P0-05.

INCONSISTENT: L1, L2, L3, L4 (all Low; no High or Medium)

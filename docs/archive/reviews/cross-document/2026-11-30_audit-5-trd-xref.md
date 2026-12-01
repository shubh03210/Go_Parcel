## Cross-document consistency audit: 7 approved documents (no files edited)

There are no High findings. Two Medium findings need a fix before the spike or P6. Everything else is Low.

### Findings

**1. Medium: the spike plan leaves out the TRD's own [VERIFY] items.**
- TRD §0 says every [VERIFY] must be confirmed by the spike. Those items are:
  - Node 26 dependency compatibility, with Node 24 as the fallback (TD-01)
  - CommonJS output with the Prisma major (§3.1)
  - `nestjs-zod` with the Zod major (TD-04)
  - Serwist with the Next major (TD-11)
- Plan P0-03..P0-09 cover only architecture §14.1. The P0 exit criterion also names only "every [VERIFY] in architecture §14.1".
- **Change the Plan:** add a P0 task for the four TRD [VERIFY] items, and widen the P0 exit criterion to "architecture §14.1 and TRD [VERIFY] items".

**2. Medium: PRD decision D-14 contradicts its own body on live location.**
- The D-14 register row (PRD Appendix C.1, line 2213) says "live location only in app, final stretch only".
- HAND-002, TRD §4.4/TD-20, architecture AD-30 (§8.9) and App Flow §6.8 and §7 all build browser location sharing in the pilot, while the page is open.
- PRD §0.4 says Appendix C wins over the body, so read literally, web location is out of scope.
- **Change the PRD:** add a new PD (or a clarifying note on D-14) saying "website phase: shared while the page is open; app phase: continuous final stretch".

**3. Low: TRD connection-pooling rule is narrower than the architecture.**
- TRD §3.2 fixes the "session-mode pooler (5432) for both API and worker".
- Architecture §14.1 item 1 leaves it to the spike: "session pooler (IPv4) **or direct connection**".
- **Change the TRD (next version):** "per spike outcome".

**4. Low, version-era (TRD was approved against PRD v2.2 / architecture v1.0):**
- TRD §7 gates posting rules "E1–E29" only. Architecture v1.1 and Plan §2.3 add E4f, E6d, E23R and E25R.
- The TRD §3.2 connection budget leaves out the AD-30 LISTEN connection. Plan P0-04 already covers it.
- **Change the TRD** at its next version, together with the header fix that is already deferred.

**5. Low: Design Brief deliverable IDs D-1..D-7 (§15) clash with PRD decision IDs D-01..D-22.**
- The Plan uses bare "D-6" (lines 86 and 114) and "D-7" (P10-04). These read like PRD decisions D-06 and D-07.
- **Change the Brief and Plan:** rename the deliverables (for example DD-1..DD-7) or always write "Design D-n".

**6. Low: no Plan task or test enforces TD-12 or the recipient page's "no third-party scripts" rule.**
- P1-16 adds Sentry globally. P6-09 and P6-10 don't mention disabling `@sentry/nextjs` on `/r/*` or checking the CSP.
- **Change the Plan:** add this to P6-09/P6-10.

**7. Low: config pull requests need the product owner, which the review rule doesn't say.**
- TD-14 and Plan §2.2 say "automated Claude review while solo".
- PRD ADMIN-007 and architecture §12 require the product owner as second approver on config-seed pull requests.
- **Change the Plan:** state the exception in §2.2.

**8. Low: Design Brief font rules may not fit together.**
- §5 asks for Manrope ×5 weights plus Devanagari ×3 weights.
- §14 says "at most 6 weight files" and §2.6 says "system-friendly fonts".
- These only fit if variable fonts are used. **Change the Brief:** state that variable fonts are used.

**9. Low: no PostGIS major is pinned anywhere.**
- TRD §6/§7, Schema and Plan P1-03 pin only Postgres 17.
- The Testcontainers image isn't tied to the Supabase major either.
- **Change the TRD:** pin the PostGIS major and the image tag.

**10. Low, traceability and cosmetic:**
- App Flow §15's intro is stale: it says "two gaps" but lists three rows, and says the documents "stay in force until approved" when they have been approved. **Change the App Flow.**
- App Flow §14 subsections are ordered 14.1, 14.3, 14.2. **Change the App Flow.**
- Schema §1.3a comes before §1.3. **Change the Schema.**
- Architecture §0.1 precedence and the §5 `docs/` tree leave out the TRD, UX, Schema and Plan documents. `docs/README.md` includes them. **Change the Architecture.**
- PRD Appendix E row "PD-38 / PD-39 → Architecture (§1.15)" is ambiguous. **Change the PRD** to "§1.15; Architecture §6, §14.1".
- The PRD header says PRD v1.0 is "preserved unchanged", but no v1.0 file exists in the repo. **Change the PRD** to say where it is kept, or drop the claim.
- The Brief §11.18 template map has no row for `/legal/*`. **Change the Brief.**
- Plan §3 uses a Seoul dev Supabase project, which isn't an environment in architecture §14.2. **Change the Architecture** to add it to §14.2.

### Known deferred items, confirmed still present (not counted as findings)
- The TRD header and §0.1 cite PRD v2.2 / Architecture v1.0.
- Architecture §11.6 and §7.6 field tables differ from the Schema's refinements: attempts on `cur_handover_stage`, `seat_reveal_at` per stage, the payout split on `pay_payout_item`, and one active OTP per purpose (Schema §0 note).
- Architecture §16 differs from the Plan's early placements (Plan §10).
- App Flow §12.2 leaves out `/`, `/home`, `/parcels`, `/trips`, `/more` and `/legal/*` (Plan §10).

### Areas confirmed consistent
- **Runtime and builds:** Node 26 LTS (TRD, Plan P0-02); `node:26-slim` images.
- **Frameworks:** NestJS on Express; Next.js App Router; Tailwind, Radix/shadcn and `lucide-react`; light theme only (TD-08, reflected in the Brief); `next-intl`.
- **Hosting:** AWS ap-south-1 with ECS Fargate, ALB, CloudFront + WAF, and CDK in `infra/` (architecture §4, §14.2; Plan P1-19).
- **Database access:** Prisma + typed raw SQL, with the Kysely fallback under PD-38 (PRD, architecture §14.1 item 3, AD-28, Plan P0-06).
- **Jobs:** pg-boss in the worker only, with migration disabled and schema `pgboss`.
- **Auth:** `jose` EdDSA with `kid`, and `otpauth` (architecture §8.1, Schema §3.1, Plan P2-04).
- **Data conventions:** UUIDv7, integer paise and `timestamptz` (Schema §1.2).
- **Tests and CI:** Vitest, Testcontainers, fast-check, Supertest, Playwright + axe and k6. lefthook, dependency-cruiser, gitleaks, `pnpm audit` and Renovate (Plan P1-02, P1-18). Zod env validation (P1-04). Docker Compose with Postgres 17.
- **TRD decisions in other documents:** TD-14 review rule (Plan §2.2), TD-19 Expo app for Phase 2 (App Flow §12.1, matches PRD §12.3), TD-10/TD-20 maps (App Flow lines 355, 357, 491), TD-13 170 KB budget (Brief and Plan).
- **Section references:** every "architecture/PRD/App Flow/TRD/Brief §x" reference checked by script points to an existing section with matching content.
- **IDs and keys:** every AD (01–30) and TD (01–20) ID used exists with the claimed meaning. Every `CFG-*` key is in PRD Appendix A; the only exception is `CFG-DISTANCE-FACTOR`, which the architecture correctly lists as removed, and `PRICE_TABLE` is present. Every `SWITCH-*` key is in PRD ADMIN-007. Every error code and enum token used is defined in the PRD, the architecture or the Schema.
- **Routes:** every route in the Brief and Plan exists in the App Flow.
- **Terminology:** "Travel Partner" in the UI and `traveler` in code are used consistently (PD-41).
- **Register:** `docs/approved/README.md` matches the 7 files, their header versions and dates, and the archived copies of PRD v2.2 and Architecture v1.0.

**INCONSISTENT: 1, 2** (Medium); 3–10 are Low.

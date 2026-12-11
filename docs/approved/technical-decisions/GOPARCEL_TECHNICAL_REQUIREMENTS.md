# GoParcel — Technical Requirements and Tech Stack

| Item | Value |
|---|---|
| Document | GoParcel Technical Requirements Document (TRD) |
| Version | **1.6 — APPROVED** by the product owner on 11 December 2026 with the P2 module specifications. v1.5 archived unchanged at `docs/archive/technical-decisions/GOPARCEL_TECHNICAL_REQUIREMENTS_v1.5.md` |
| Date | 11 December 2026 |
| Product owner | Shubham |
| Builds on | `docs/approved/product/GOPARCEL_MASTER_PRD.md` v2.5 and `docs/approved/architecture/GOPARCEL_ARCHITECTURE.md` v1.6 |
| Status | Approved. In force from `docs/approved/technical-decisions/` (see `docs/README.md`). |

## 0. Scope and precedence

This document turns architecture §4 (technology stack) into concrete, buildable requirements: the exact libraries, version targets, conventions and quality gates for the backend, frontend and tooling.

- It **adds detail only**. Where it seems to differ from the PRD or the architecture, those documents win and this one is wrong (`docs/README.md`).
- Version targets are **major versions**. Exact versions are pinned in `pnpm-lock.yaml` during the foundation spike (architecture §14.1). Any target marked **[VERIFY]** must be confirmed by the spike; its fallback is stated.

Tags: **[ARCH]** = already decided in the approved architecture (repeated here for completeness). **[TRD]** = new detail decided by this document.

### 0.3 Foundation-spike outcomes (8–9 Dec 2026)

Every TRD [VERIFY] item was proven by the spike (`docs/approved/technical-decisions/GOPARCEL_SPIKE_REPORT.md` v1.0); no fallback was needed. Versions in use (the lockfile in P1 pins exact patch versions):

| Package | Major (spike version) | Note |
|---|---|---|
| Node.js | 26 (26.13.1) | No fallback to Node 24 (TD-01) |
| pnpm | 12 (12.26.0) | Installed globally |
| NestJS | 12 (12.6.3) | |
| Prisma + `@prisma/adapter-pg` | **7** (7.10.1) | npm `latest` pointed at an 8.0 release candidate during the spike: pin the major; Renovate must not follow pre-releases |
| pg-boss | 12 (12.41.0) | ESM-only; loads through `require()` on Node 26 |
| Zod / `nestjs-zod` | 4 (4.6.7) / 5 (5.6.0) | `nestjs-zod` peer range lists Nest 10–11: a warning only; works on Nest 12 |
| TypeScript | 7 (7.0.2) | Decorator metadata emitted for the CommonJS build. The lint toolchain (`packages/config-eslint`) uses its own TypeScript **6.0.3**, because typescript-eslint does not support TypeScript 7 yet; builds and type checks use 7. `packages/api-client` also uses **6.0.3**: openapi-typescript prints the generated types with the TypeScript compiler API, which TypeScript 7 does not ship, and pnpm gives a package's peer the package's own TypeScript (P1-23). The client is generated types plus a thin wrapper |
| Vitest | 5 (5.1.2) | Decorators through its built-in oxc transform; no SWC plugin |
| Next.js | 16 (16.5.1) | Turbopack builds natively on Linux and WSL2 (§9) |
| Serwist (`serwist`, `@serwist/turbopack`) | 9 (9.6.0) | |
| `supabase/postgres` image | `17.12.0.006` | Matches the dev project: Postgres 17.12, PostGIS 3.3.7 |

### 0.1 Consistency review before approval (26 Nov 2026)

This document was checked line by line against PRD v2.2, Architecture v1.0 (§4, §5, §6.4, §8–§15, §19) and the decisions taken in conversation. No conflict with a higher document was found. Four items were corrected in v0.2:

| # | Finding | Resolution |
|---|---|---|
| 1 | Architecture §4 requires the **current** Node.js LTS; on 26 Nov 2026 that is Node 26 (Active LTS), while Node 24 is in maintenance | TD-01 changed to Node 26 LTS, Node 24 as spike fallback |
| 2 | TD-10 (no map SDK) did not say how live location (D-14, HAND-002) is shown | TD-20: distance text + Google Maps deep link with coordinates |
| 3 | "One review required" cannot be met with a single engineer (GitHub forbids self-approval) | TD-14: solo = CI green + automated Claude code review; human review once a second engineer joins |
| 4 | Mobile-app technology chosen in conversation was not recorded | TD-19: React Native (Expo), after the website (D-10), reusing shared packages |

### 0.2 Cross-document audit (30 Nov 2026)

Version 1.1 re-checks this document against **PRD v2.4** and **Architecture v1.2** (cross-document audit, `docs/archive/reviews/cross-document/`). The v1.0 review above was made against PRD v2.2 and Architecture v1.0 and is kept as history. Four items were corrected:

| # | Finding (audit-5) | Resolution |
|---|---|---|
| 1 | §3.2 fixed the session-mode pooler, while architecture §14.1 item 1 leaves pooler or direct connection to the spike (item 3) | §3.2: session pooler (IPv4) or direct connection, per the spike outcome |
| 2 | §3.2 connection budget left out the AD-30 `LISTEN` connection (item 4) | §3.2: one `LISTEN` connection per API instance counted in the budget |
| 3 | §7 gated posting rules E1–E29 only; Architecture §8.5.4 also has E4f, E6d, E23R and E25R (item 4) | §7: E1–E29 plus E4f, E6d, E23R, E25R |
| 4 | No PostGIS version or test image was pinned (item 9) | §2, §6, §7, TD-16: PostGIS 3.x as shipped with Supabase Postgres 17, `supabase/postgres` image matching the project's Postgres 17 minor [VERIFY] |

---

## 1. Selection principles

Every choice below was tested against these, in this order:

1. **Correct state and money first** (architecture G-1): mature transaction support, typed SQL, no "magic" persistence.
2. **One language end to end**: TypeScript in the API, worker, web app, shared contracts and infrastructure code, so 1–2 engineers never switch languages.
3. **Boring and well-supported**: large community, long support windows, good docs, easy hiring in India.
4. **Low running cost and low ops load** (PD-04, NFR-COST-01).
5. **Works on low-end Android phones over 4G** (PRD §5.1, NFR-PERF-03).
6. **Replaceable vendors** behind ports (ARCH-07).

---

## 2. Stack summary

| Layer | Choice | Tag |
|---|---|---|
| Language | TypeScript, `strict` | [ARCH] |
| Runtime | Node.js **26 LTS** | [TRD] |
| Monorepo | pnpm workspaces + Turborepo | [ARCH] |
| Backend framework | NestJS (modular monolith) on the **Express** adapter | [ARCH] + [TRD] adapter |
| Database | Supabase Postgres 17 + PostGIS 3.x as shipped with Supabase Postgres 17 (spike: 17.12 with PostGIS 3.3.7) | [ARCH] + [TRD] versions |
| Database access | Prisma (schema, migrations, simple CRUD) with the `pg` driver adapter; typed raw SQL for locks; Kysely fallback | [ARCH] PD-38 |
| Jobs and scheduling | pg-boss (worker only) | [ARCH] |
| Validation and contracts | Zod, shared through `packages/contracts`; `nestjs-zod` for Nest | [ARCH] |
| API docs and client | OpenAPI generated from Zod; `openapi-typescript` + `openapi-fetch` | [ARCH] |
| Web framework | Next.js (App Router) + React | [ARCH] |
| Styling and UI | Tailwind CSS + Radix primitives (shadcn/ui pattern) | [ARCH] |
| Data fetching | TanStack Query | [ARCH] |
| Forms | react-hook-form + Zod | [ARCH] |
| i18n | next-intl (English, Hindi) | [ARCH] |
| Hosting | AWS ap-south-1: ECS Fargate, ALB, CloudFront, WAF, CDK; **interim until the AWS migration (Plan P10-00a): Render, same Docker images** (architecture §14.2a, AD-37; TD-21) | [ARCH] |
| Errors and logs | Sentry; pino → CloudWatch | [ARCH] |
| Testing | Vitest, Testcontainers, fast-check, Supertest, Playwright + axe | [ARCH] + [TRD] Supertest |

---

## 3. Backend (`apps/api`) requirements

### 3.1 Runtime and framework

| Requirement | Choice | Why | Rejected alternatives |
|---|---|---|---|
| Node.js | 26 LTS (the current Active LTS, architecture §4) in every environment (local, CI, containers); pinned via `engines` and `.nvmrc` | Current LTS with the longest support window; one version everywhere avoids "works on my machine" | Node 24 LTS (maintenance; **fallback** if any dependency fails on Node 26 in the spike); Bun and Deno (less mature for NestJS and Prisma) |
| Framework | NestJS, current major | Modules, dependency injection and guards map directly onto the nine modules and the layer rules | Fastify-only or Express-only (no module structure); tRPC (couples web and API and weakens the OpenAPI contract) |
| HTTP adapter | Express (Nest default) | Best compatibility with Sentry, raw-body webhook verification, and middleware; pilot load (500 bookings/day) doesn't need Fastify's extra speed | Fastify adapter (reconsider only if NFR-PERF-01 fails in load tests) |
| Module format | CommonJS build output for the API (spike-confirmed with Prisma 7: generator `prisma-client` with `moduleFormat = "cjs"`) | Most predictable with Nest decorators and tooling; ESM-only packages (e.g. pg-boss 12) load through plain `require()` on Node 26, so no dynamic import is needed | Pure ESM (revisit when the whole toolchain supports it cleanly) |

### 3.2 Database and persistence

| Requirement | Library / rule |
|---|---|
| ORM and migrations | `prisma` + `@prisma/client`, current major, with the **`@prisma/adapter-pg`** driver adapter on `pg` (node-postgres). One schema, `app`, with domain table prefixes (PD-39). |
| Locks and conditional updates | Typed raw SQL through Prisma (`$queryRaw` tagged templates, or Prisma TypedSQL `.sql` files) inside interactive transactions, wrapped by `platform/db`. **Spike rule (PD-38):** if any criterion in architecture §14.1 item 3 fails, runtime queries move to **Kysely** (+ `kysely-codegen`) behind the same interface. |
| Transaction context | AsyncLocalStorage in `platform/db`, so modules never pass transaction objects by hand |
| IDs | UUIDv7 from the `uuid` package |
| Money | Integer paise in `integer` / `bigint` columns; a tiny in-house `Money` helper (add, subtract, percentage with half-up rounding). **No floating point and no money library.** |
| Time | `timestamptz` (UTC). `date-fns` + `@date-fns/tz` for IST display and calculations. The injectable clock (`platform/clock`) is the only source of "now". |
| Geography | PostGIS `geography(Point, 4326)` through raw SQL; no ORM support needed |
| Connection pooling | Supabase **session pooler (IPv4) or direct connection**, per the spike outcome (architecture §14.1 item 1), for both API and worker, with small `pg` pools sized from the spike's connection budget (the current project limit is 60). The budget counts, per API instance, its pool **plus one dedicated `LISTEN` connection for the live-location relay (AD-30)**, plus each worker's Prisma and pg-boss pools and migrations: `api × (pool + 1) + workers × (Prisma + pg-boss pools) + migrations ≤ limit` |

### 3.3 Jobs, events and scheduling

| Requirement | Library / rule |
|---|---|
| Queue and cron | `pg-boss`, current major, **started only in `worker.ts`** with migration disabled; schema installed by CD (spike-confirmed). The `jobs` wrapper creates every queue that relies on a singleton key with policy **`stately`**: on the default `standard` policy pg-boss ignores a singleton key unless `singletonSeconds` is also set |
| Outbox relay, sweepers | In-house in `platform/outbox` and `platform/sweep` (lease pattern, architecture §7.6) |
| Rule | The API process never imports pg-boss; lint enforces it |

### 3.4 Validation, contracts and API

| Requirement | Library / rule |
|---|---|
| Schemas | `zod`, current major, defined once in `packages/contracts` |
| Nest integration | `nestjs-zod` (validation pipe, DTOs, OpenAPI from Zod), spike-confirmed with Zod 4 on Nest 12. Its default 400 body includes raw Zod issues: the exception filter maps validation errors into problem+json and never passes them through |
| OpenAPI | Generated from the controllers and the `packages/contracts` Zod schemas (`@nestjs/swagger` + `nestjs-zod`), `/api/v1` only. Committed as `packages/api-client/openapi.json` by `pnpm api:generate`; served only outside production at `GET /api/v1/openapi.json` (404 in production) |
| Errors | problem+json with codes from `packages/contracts` |
| Phone numbers | `libphonenumber-js` (E.164 normalisation, Indian mobile rules) |
| Webhooks | Raw-body capture on `/api/v1/webhooks/*` for signature checks |

### 3.5 Security and identity

| Requirement | Library / rule |
|---|---|
| JWT | `jose`, EdDSA (Ed25519) keys with `kid` rotation |
| Staff TOTP | `otpauth` |
| Field encryption | Node `crypto` AES-256-GCM, envelope keys from `@aws-sdk/client-kms` |
| Blind indexes and OTP hashing | Node `crypto` HMAC-SHA256 with separate keys |
| Secrets | `@aws-sdk/client-secrets-manager` in AWS; Render secret environment variables in the interim (TD-21); `.env` only on developer machines (never committed) |
| HTTP security headers | `helmet` |
| CSRF | No cookie-authenticated mutations (architecture §9.4), so no CSRF library |
| Dependency safety | `pnpm audit` in CI; Renovate for updates (one dependency per PR, §19) |

### 3.6 Integrations (SDKs and ports)

| Port | Approach |
|---|---|
| Payments, KYC, WhatsApp, masked calling, train data, routing, OCR | One adapter per vendor behind the architecture's ports; **thin HTTP clients using native `fetch`** with timeouts, retries and recorded-response contract tests. Use an official vendor SDK only where it is required, for example for webhook signature verification helpers. |
| AWS | Modular AWS SDK v3 clients only (`client-kms`, `client-s3`, `client-ses`, `client-secrets-manager`) |
| Supabase Storage | `@supabase/storage-js` server-side only, with the service-role key; signed upload and download URLs. The browser never gets a Supabase key. |

### 3.7 Observability

| Requirement | Library / rule |
|---|---|
| Logging | `pino` + `nestjs-pino`, with a redaction list (architecture §10.3) tested in CI |
| Errors and tracing | `@sentry/nestjs` (PII scrubbing on, no request bodies) |
| Metrics | CloudWatch Embedded Metric Format written through pino; alarms defined in CDK from the AWS migration; Sentry alerts in the interim (TD-21) |
| Request ID | Generated at the edge or API, propagated to logs, Sentry and outbox events |

---

## 4. Frontend (`apps/web`) requirements

### 4.1 Framework and rendering

| Requirement | Choice | Why |
|---|---|---|
| Framework | Next.js (App Router), current major, + React | One codebase for app, admin and recipient pages; server rendering for fast first paint on 4G (NFR-PERF-03) |
| Rendering rule | Server components for non-sensitive pages; **client components for handover, codes, camera and recipient code screens**; sensitive data never server-rendered (architecture §9.3) |
| API access | Same-origin proxy `/api/v1/*` → API (architecture §9.4); `openapi-fetch` typed client; access token in memory only |
| Hosting | Container on ECS behind CloudFront (not Vercel), so app, admin and API share one region and one network; until the AWS migration the same container runs as a Render web service (TD-21) |

### 4.2 UI, styling and accessibility

| Requirement | Library / rule |
|---|---|
| Styling | Tailwind CSS (current major) with design tokens in `packages/ui` |
| Components | Radix UI primitives, copied in as shadcn/ui-style components (we own the code, with no runtime UI framework) |
| Icons | `lucide-react` |
| Accessibility | WCAG 2.1 AA; `@axe-core/playwright` in E2E; 6-digit code entry built as an accessible one-time-code input (`autocomplete="one-time-code"`) |
| Theme | Light theme for the pilot (handover screens must read in bright sunlight); dark mode deferred |
| Copy | Every string through `next-intl`; English and Hindi from day one |

### 4.3 State, data and forms

| Requirement | Library / rule |
|---|---|
| Server state | TanStack Query; one `Idempotency-Key` per user intent, reused on retry |
| Forms | `react-hook-form` + `@hookform/resolvers/zod` using the shared contract schemas |
| Client state | React state and context only; **no Redux or global store** |
| Admin tables | TanStack Table |

### 4.4 Device features

| Feature | Approach |
|---|---|
| Camera (D-16) | Native `getUserMedia`; canvas re-encode to JPEG under `CFG-PHOTO-MAX-KB`; SHA-256 with `crypto.subtle`. No gallery picker on evidence screens. |
| Offline handover queue (PD-27) | IndexedDB through `idb`; retry on reconnect, on app open, and through Background Sync where supported |
| PWA | Next.js metadata manifest + **Serwist** service worker, caching static assets only, never API responses (architecture §13.1); spike-confirmed with Next 16 through `@serwist/turbopack` (route handler + `withSerwist`), with `useNativeEsbuild: true` set explicitly |
| Maps (meeting points) | **No map SDK in the pilot.** Show the address and an "Open in Google Maps" deep link. Avoids per-load map costs and heavy JavaScript on low-end phones. |
| Showing the counterparty's live location (D-14) | Distance text ("about 400 m away") computed from the relayed coordinates, plus an "Open in Google Maps" link with those coordinates. No embedded map. |
| Live location (D-14; website phase per PD-57) | `navigator.geolocation` only while the handover page is open and only in the final window (Travel Partner: bus and car only, HAND-002), relayed and never stored |

### 4.5 Performance budgets

| Budget | Target |
|---|---|
| First contentful paint, mid-range Android on 4G | ≤ 2.5 s (NFR-PERF-03) |
| JavaScript on the handover and recipient pages | ≤ 170 KB compressed; checked in CI with `@next/bundle-analyzer` budgets |
| Recipient page third-party scripts | None (architecture §9.3) |
| Minimum screen width | 320 px (NFR-COMPAT-01) |
| Browsers | Current and previous major of Chrome on Android and Safari on iOS; desktop Chrome, Edge, Safari (PRD §5.1) |

### 4.6 Frontend errors and analytics

- `@sentry/nextjs` with PII scrubbing, **disabled on `/r/*` recipient pages** (no third-party scripts there).
- Product analytics events go to our own API (`trk_analytics_event`), not a third-party tracker.

---

## 5. Shared packages

| Package | Contents | Rule |
|---|---|---|
| `packages/contracts` | Zod schemas, enums, state names, error codes, event names, permission map, `CFG-*` and `SWITCH-*` keys | The **only** place these names are defined (architecture §19) |
| `packages/api-client` | Generated OpenAPI types + `openapi-fetch` client | Regenerated in CI (`pnpm api:check`); a diff fails the build |
| `packages/ui` | Design tokens, components, handover widgets, camera pipeline | No business rules |
| `packages/config-eslint`, `config-ts` | Shared lint and TypeScript configs, dependency rules | — |

---

## 6. Tooling and engineering standards

| Area | Requirement |
|---|---|
| Package manager | pnpm (current major), installed globally (Node 26 no longer bundles Corepack); `packageManager` field pinned in the root `package.json` |
| Build orchestration | Turborepo with remote caching off for the pilot |
| Linting | ESLint flat config + `typescript-eslint` (type-aware rules) + **dependency-cruiser** for module boundaries (architecture §6.3) |
| Formatting | Prettier; enforced in CI |
| Git hooks | `lefthook`: lint and typecheck staged files before commit |
| Commits | Conventional Commits (`feat:`, `fix:`, `docs:` …); PR titles follow them |
| Branches | `main` protected; short-lived branches; squash merge. **While there is one engineer:** CI green + an automated Claude code review on the PR. **From the second engineer:** CI green + one human review. |
| TypeScript | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`; no `any` without a lint-disable comment and a reason |
| Infrastructure | AWS CDK (TypeScript) in `infra/`, written in the AWS migration (Plan P10-00a); interim Render services defined in `render.yaml` (TD-21); no console-clicked production resources |
| Local development | Inside **WSL2** (§9). Docker Compose: the `supabase/postgres:17.12.0.006` image (Postgres 17.12, PostGIS 3.3.7; matches the Supabase project; re-pin when Supabase upgrades the project) and a fake-provider stub server (`apps/fake-providers`); `pnpm dev` starts api, worker and web. The fake-provider container is recreated on every `pnpm stack:up` (Docker Desktop loses its WSL bind mount after a stop) |
| Environment variables | Validated at startup with a Zod schema per app; the app refuses to start on a missing or invalid value; `.env.example` kept in sync (CI check) |

---

## 7. Testing requirements

| Layer | Tooling | Gate |
|---|---|---|
| Unit (domain rules, pricing, posting rules, state machines) | Vitest | ≥ 90 % line coverage on `domain/` folders; 100 % of posting rules E1–E29 plus E4f, E6d, E23R, E25R (architecture §8.5.4) and every state transition |
| Integration (repositories, raw SQL, outbox, idempotency) | Vitest + `@testcontainers/postgresql` with the `supabase/postgres:17.12.0.006` image (the same tag as local development) | Every typed raw-SQL function has a test |
| Concurrency and failure paths | Vitest + Testcontainers | Every scenario in architecture §15 |
| Ledger properties | `fast-check` | Every property in architecture §8.5.5 |
| HTTP | Supertest against the Nest app | Every endpoint in architecture §9.5: happy path + authorisation + idempotency |
| End-to-end | Playwright (mobile Chrome and WebKit profiles) + axe | Every PRD §5 journey in alpha mode |
| Contract (vendors) | Recorded sandbox responses | Every adapter |
| Load | k6 | NFR-PERF-01/02 before the pilot |

**Traceability:** every PRD Section 4 acceptance criterion maps to at least one test ID; the map lives in each module specification.

---

## 8. CI/CD requirements

| Stage | Tool | Blocks merge or deploy |
|---|---|---|
| Lint, format, dependency rules, typecheck | GitHub Actions | Yes |
| Unit, integration, concurrency, property tests | GitHub Actions (Docker available on runners) | Yes |
| Migration + raw-SQL registry check | GitHub Actions + Testcontainers | Yes |
| Contracts and generated client in sync | GitHub Actions | Yes |
| Secret scanning | `gitleaks` | Yes |
| Dependency audit | `pnpm audit` (high/critical) | Yes |
| Build images | Docker multi-stage, `node:26-slim` base, non-root user | Yes |
| Deploy staging → E2E smoke → manual approval → production | GitHub Actions with AWS OIDC + CDK; in the interim, staging only, through the Render deploy hook (TD-21) | Yes |

---

## 9. Developer machine requirements

Development runs **inside WSL2** (Ubuntu LTS, repository on the Linux file system, VS Code with the WSL extension, Docker Desktop with WSL integration). Windows Smart App Control blocks unsigned native Node add-ons (Next.js SWC/Turbopack, `@swc/core`); WSL2 runs the same native binaries as CI and Render, and Smart App Control stays on (TD-22).

| Tool | Status on the product owner's machine (9 Dec 2026) |
|---|---|
| WSL2 + Ubuntu 26.04 LTS, repository at `~/Go_Parcel` | ✅ set up (8 Dec 2026) |
| Git with identity | ✅ set |
| Node.js 26 LTS | ✅ v26.13.1 inside WSL2 (and on Windows) |
| pnpm | ✅ 12.26.0, installed globally inside WSL2 (Corepack is no longer bundled with Node from v25) |
| Docker Desktop | ✅ running, WSL integration on |
| VS Code + extensions: ESLint, Prettier, Prisma, Tailwind CSS IntelliSense, Markdown Preview Mermaid | ⏳ recommended |
| Sentry CLI | ✅ installed and signed in (organization `goparcel-dv`) |
| AWS CLI v2 | ✅ installed; signed in before the AWS migration (Plan P10-00a) |
| Render account (free tier) | ✅ used in the spike (P0-04) |

---

## 10. Decisions this document records

| ID | Decision |
|---|---|
| TD-01 | Node.js 26 LTS everywhere; Node 24 LTS is the fallback if the spike finds an incompatible dependency |
| TD-02 | NestJS on the Express adapter; Fastify only if load tests require it |
| TD-03 | Prisma with the `pg` driver adapter; Kysely fallback by the spike rule (PD-38) |
| TD-04 | `nestjs-zod` for validation and OpenAPI (spike-confirmed; the fallback `zod-openapi` + custom pipe was not needed) |
| TD-05 | Vendor adapters as thin `fetch` clients; SDKs only where required |
| TD-06 | Integer-paise `Money` helper in-house; no money library, no floats |
| TD-07 | `jose` (EdDSA) for JWT; `otpauth` for staff TOTP |
| TD-08 | Radix + shadcn-style owned components, `lucide-react` icons, light theme only for the pilot |
| TD-09 | No global client state library; TanStack Query + React state |
| TD-10 | No map SDK in the pilot; address + Google Maps deep link |
| TD-11 | Serwist (`@serwist/turbopack`) for a static-asset-only service worker (spike-confirmed with Next 16) |
| TD-12 | Sentry off on recipient pages; analytics only to our own API |
| TD-13 | JavaScript budget ≤ 170 KB compressed on handover and recipient pages |
| TD-14 | ESLint + typescript-eslint + dependency-cruiser + Prettier + lefthook; Conventional Commits; squash merges; review rule per §6 (automated review while solo, human review from the second engineer) |
| TD-15 | Test gates in §7; k6 for load tests |
| TD-16 | Docker Compose local stack and Testcontainers on `supabase/postgres:17.12.0.006`, matching the Supabase project (Postgres 17.12, PostGIS 3.3.7) |
| TD-17 | Environment variables validated by Zod at startup |
| TD-18 | `gitleaks` secret scanning and `pnpm audit` in CI; Renovate for dependency updates |
| TD-19 | Future mobile app (after the website, D-10; not in the pilot): **React Native with Expo**, TypeScript, reusing `packages/contracts` and `packages/api-client` against the same `/api/v1`. No backend change needed. |
| TD-20 | Live location (D-14) shown as distance text + Google Maps deep link; no embedded map in the pilot |
| TD-21 | Interim hosting on Render (architecture AD-37, §14.2a) until the AWS migration before Stage A: `web` and `api` as free web services from the same Docker images, region Singapore, `render.yaml`; `worker` on the developer's machine against the dev database, or an optional paid Render background worker; secrets as Render environment variables; deploy hook from GitHub Actions after all checks pass |
| TD-22 | Development inside WSL2 (Ubuntu LTS, repository on the Linux file system); Windows Smart App Control stays on (§9) |

## 11. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 26 Nov 2026 | First draft |
| 0.2 | 26 Nov 2026 | Consistency review against PRD v2.2 and Architecture v1.0: Node 26 LTS (TD-01), live-location display (TD-20), solo review rule (TD-14), mobile app stack (TD-19) |
| **1.0** | **26 Nov 2026** | **Approved by the product owner** |
| 1.1 Draft | 30 Nov 2026 | Cross-document audit fixes (audit-5 items 3, 4, 9): builds on PRD v2.4 and Architecture v1.2; §0.2 added; connection pooling per spike outcome (session pooler or direct); AD-30 `LISTEN` connection in the connection budget; posting-rule gate covers E4f, E6d, E23R, E25R; §4.4 live location cites PD-57; PostGIS and the local/test database image pinned to Supabase Postgres 17 [VERIFY] (§2, §6, §7, TD-16) |
| **1.1** | 1 Dec 2026 | **Approved by the product owner** (together with the other six cross-document audit-fix documents; final verification rounds 1–3 in `docs/archive/reviews/cross-document/`) |
| 1.2 Draft | 8 Dec 2026 | Interim Render hosting (TD-21; architecture v1.3 AD-37): hosting, secrets, infrastructure and deploy rows; pnpm installed globally (no Corepack in Node 26); tool list |
| **1.2** | 8 Dec 2026 | **Approved by the product owner** (together with Architecture v1.3, TRD v1.2 and Implementation Plan v1.2: interim Render hosting) |
| 1.3 Draft | 9 Dec 2026 | Foundation-spike outcomes (`docs/approved/technical-decisions/GOPARCEL_SPIKE_REPORT.md` v1.0): new §0.3 with the versions in use; every [VERIFY] resolved (§2 database, §3.1 module format, §3.3 pg-boss with `stately` queues for singleton keys, §3.4 `nestjs-zod` with the error-mapping rule, §4.4 Serwist, §6 and §7 image tag, TD-04, TD-11, TD-16); §9 and new TD-22: development inside WSL2 |
| **1.3** | 9 Dec 2026 | **Approved by the product owner** (together with Spike Report v1.0, Architecture v1.4, TRD v1.3 and Implementation Plan v1.3: foundation-spike outcomes) |
| **1.4** | 10 Dec 2026 | **Approved by the product owner** with the platform module specification v1.0 (its open points OP-1 and OP-7): TypeScript 6.0.3 for the lint toolchain (§0.3) and the fake-provider server and container note (§6) (OP-7) |
| **1.5** | 11 Dec 2026 | **Approved by the product owner** with the P1-23 pull request: TypeScript 6.0.3 for `packages/api-client` (§0.3), how the OpenAPI document is generated, committed and served (§3.4), and the `pnpm api:check` drift check (§5) |
| 1.6 Draft | 11 Dec 2026 | PD-59 / AD-38 follow-up: "SMS" removed from the vendor-adapter list (§3.6); "Builds on" updated to PRD v2.5 and Architecture v1.6. No other change |
| **1.6** | 11 Dec 2026 | **Approved by the product owner** with the P2 module specifications (access 1.0, comms 1.0, platform 1.5) |

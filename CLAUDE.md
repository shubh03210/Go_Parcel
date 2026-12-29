# GoParcel — working notes for Claude Code and contributors

GoParcel is a parcel marketplace where travelers carry parcels for senders. The repo is a pnpm + Turborepo monorepo.
This file is the short version; the approved documents are the source of truth.

## Golden rules

- **Build only from `docs/approved/`.** Its `README.md` is the register of current versions. Drafts live in `docs/drafts/`; old versions in `docs/archive/`.
- **Spec gate:** no code for a module until its module spec (`docs/approved/modules/<module>.md`) is approved (Plan §2, Architecture §19).
- **One Implementation Plan task = one branch = one PR.** Branch `feat/P<phase>-<nn>-<slug>` (docs: `docs/<slug>`). The product owner merges with **Squash and merge**; agents never merge.
- Change approved docs only when implementation needs it, inside the PR of the task that needs it (lifecycle below).

## Environment

- Work in **WSL2 Ubuntu-26.04, `~/Go_Parcel`**. The Windows copy at `C:\Users\kkshu\Go_Parcel` is stale; do not use it.
- From Windows tools, run commands as `wsl -d Ubuntu-26.04 -- bash <script>`. Do not run git on the `\\wsl.localhost\...` path from Windows (it fails with "dubious ownership").
- Node 26, pnpm 12 (`minimumReleaseAge` policy: never bypass it), TypeScript 7 (lint tooling and `packages/api-client` use TypeScript 6.0.3, TRD §3).
- Docker Desktop with WSL integration. If Docker is unreachable: start Docker Desktop, then `docker start goparcel-db-1 goparcel-fake-providers-1`.
- WSL has ~3 GB RAM: run Turborepo with `--concurrency=2` and Playwright with `--workers=2`.

## Commands

```bash
pnpm install                      # also installs git hooks (lefthook)
pnpm dev                          # Docker stack + db:setup + api (:3000), worker, web (:3001)
pnpm db:setup                     # roles, extensions, migrations, pg-boss, config on the local DB
pnpm exec prettier --check .      # formatting (docs/ and spike/ are excluded)
pnpm turbo run lint typecheck test build --concurrency=2   # the full check
pnpm api:check                    # OpenAPI + generated client up to date (run after committing)
pnpm --filter @goparcel/web e2e:smoke --workers=2                      # Playwright (needs the stack running)
pnpm --filter @goparcel/api keys:generate                    # local/staging keys (JWT, blind index)
```

Hooks: pre-commit runs prettier, eslint and typecheck on staged files; commit-msg enforces Conventional Commits. Never use `--no-verify`.

## Working efficiently (agents)

- `pnpm docs:task <task id>` prints only the plan row and the spec, Architecture, Schema and App Flow lines that name the task, with line numbers; `pnpm docs:task OP-6 marketplace` finds one open point in one spec. Read those sections with `sed -n`, not whole documents.
- Skills in `.claude/skills/`: `new-migration`, `new-endpoint`, `approved-doc-bump`, `e2e-screen-test` (recipes; they load when the job comes up).
- Each module folder `apps/api/src/modules/<module>/CLAUDE.md` says what it owns, offers and where its tests are.
- Locally, Vitest and Playwright print dots for passing tests and full detail only for failures; for Turborepo add `--output-logs=errors-only`. Run the API tests on their own first (`pnpm --filter @goparcel/api test`): WSL has ~3 GB RAM.

## Layout

- `apps/api` — NestJS API (`src/main.ts`) and worker (`src/worker.ts`, the only process that loads pg-boss).
  - `src/platform/*` — kernel (db, outbox, jobs, idempotency, config, switches, crypto, audit, approvals, messaging, files, logging). Spec: `docs/approved/modules/platform.md`.
  - `src/modules/<module>` — business modules (`access`, `comms`, `backoffice`, …). Modules talk only through `contracts/` and events; boundary rules are enforced by lint (`goparcel-boundaries`, Architecture §6.3).
  - `prisma/` — schema, migrations, `raw-objects.yaml` (hand-written DB objects registry), `config/config.yaml`.
  - `test/` — Vitest + Testcontainers; every test name carries its spec test id (`T-XXX-nn`); `test/traceability.test.ts` fails if a spec test id has no test.
- `apps/web` — Next.js 16 (read `apps/web/AGENTS.md`: APIs differ from older Next.js). User app and staff console (separate admin host). JS budget 170 KB per route.
- `apps/fake-providers` — local stand-ins for WhatsApp, KYC, etc.
- `packages/contracts` (shared types, env schema, error codes), `packages/ui` (design system), `packages/api-client` (generated; never edit by hand).

## Conventions that matter

- Time only from the platform `Clock` (lint bans `new Date()` / `Date.now()` in the API).
- Personal data is encrypted with the crypto kernel; lookups use blind indexes; never log personal data.
- Errors use the shared codes in `packages/contracts/src/errors.ts` (new codes need an Architecture update).
- Lock rows in the Architecture §7.2 order; mutating routes need an `Idempotency-Key`; every route declares an access rule.
- Messaging is **WhatsApp-only** (PD-59). Local and CI use the console adapter; staging needs real Meta credentials.
- English copy only from the team; **Hindi only from a native speaker — never machine-translate**.

## Never

- Commit `.env` or any `.env.*` except `.env.example` (real values live in `~/Go_Parcel/.env`, `.env.supabase-dev`, Render and GitHub secrets).
- Disable TLS verification, bypass the pnpm release-age policy, or skip hooks.
- Merge PRs, or resolve stacked-PR conflicts in GitHub's web editor. After a squash merge, rebase the next branch: `git rebase --onto main <branch>~1 <branch>` and force-push with lease.

## Approved-doc lifecycle

1. Copy the current approved file unchanged to `docs/archive/<folder>/<NAME>_v<old>.md`.
2. Bump the version; stamp "APPROVED by the product owner with the P<x>-<nn> pull request"; add a change-log row.
3. Update the row in `docs/approved/README.md`.

## Deployment

- CI (`.github/workflows/ci.yml`): lint/types/tests/build/bundle budget, secrets scan and audit, container images, smoke suite; then staging deploy to Render.
- Staging deploy runs only when the GitHub variable `STAGING_DEPLOY` is `true`. It is **`false`** until the Meta WhatsApp credentials are set on Render.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` when written by Claude; PR bodies end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

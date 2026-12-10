# Go_Parcel

This repo is for Go Parcel.

Build only from the approved documents in [`docs/approved/`](docs/approved/README.md).

## Local development

Work inside WSL2 (Ubuntu), in `~/Go_Parcel`, with Docker Desktop's WSL integration turned on (TRD §9).
Requirements: Node 26.13.1 and pnpm 12.

```bash
pnpm install       # also installs the git hooks (lefthook)
pnpm dev           # starts the Docker stack, prepares the database, then api + worker + web with reload on save
```

| Service        | Address                                                       | Notes                                                                 |
| -------------- | ------------------------------------------------------------- | --------------------------------------------------------------------- |
| API            | http://127.0.0.1:3000                                         | `apps/api/src/main.ts`                                                |
| Worker         | (no port)                                                     | `apps/api/src/worker.ts`                                              |
| Web            | http://127.0.0.1:3001                                         | `apps/web`                                                            |
| Database       | `postgresql://api_rw:api-local-only@127.0.0.1:54322/postgres` | `supabase/postgres:17.12.0.006`, the same image as Supabase and tests |
| Fake providers | http://127.0.0.1:4010                                         | records calls; inspect with `GET /__requests`, clear with `DELETE`    |

Other commands:

```bash
pnpm stack:up | stack:down | stack:logs   # the Docker stack on its own
pnpm stack:reset                          # stop it and delete the local database
pnpm db:setup                             # roles, extensions and migrations on the local database (pnpm dev runs it)
pnpm --filter @goparcel/api prisma …      # the Prisma CLI with the root .env (migrations use DIRECT_URL = owner)
pnpm check                                # format check, lint, typecheck and tests (what CI runs)
```

Local roles (architecture §10.6): `owner` (migrations), `api_rw` and `worker_rw` (runtime), passwords
`<role>-local-only`; the administrator is `postgres` / `local-dev-only`. Database changes follow
[apps/api/prisma/README.md](apps/api/prisma/README.md).

Integration tests start their own throwaway database with Testcontainers, so they need Docker running
but not `pnpm dev`.

## CI/CD

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every pull request and on `main`
(architecture §14.3):

| Job              | What it checks                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| `checks`         | format, lint (with the module boundary rules), types, unit and integration tests, build, JS budget |
| `security`       | gitleaks over the full history; `pnpm audit` fails on high or critical                             |
| `images`         | the API/worker and web Docker images build                                                         |
| `smoke`          | the built apps on a local stack: Playwright (mobile Chrome) and axe                                |
| `deploy-staging` | `main` only, once `STAGING_DEPLOY=true`: migrations, config and storage, Render deploys, smoke     |

Run the same pieces locally:

```bash
pnpm --filter @goparcel/web bundle:budget   # after a build; budgets in apps/web/bundle-budget.json
pnpm --filter @goparcel/web e2e:smoke       # against WEB_URL / API_URL (default: the pnpm dev ports)
```

GitHub settings the pipeline reads (Settings → Secrets and variables → Actions, and the `staging` environment):

| Name                                                          | Kind     | Used by                                       |
| ------------------------------------------------------------- | -------- | --------------------------------------------- |
| `DEV_SUPABASE_URL`, `DEV_SUPABASE_SECRET_KEY`                 | secret   | `checks`: T-FILE-01 (skipped when missing)    |
| `STAGING_DEPLOY`                                              | variable | turns the deploy job on (set in P1-19)        |
| `STAGING_DIRECT_URL`                                          | secret   | migrations, pg-boss, config (owner role only) |
| `STAGING_SUPABASE_URL`, `STAGING_SUPABASE_SECRET_KEY`         | secret   | `storage:setup`                               |
| `STORAGE_BUCKET_EVIDENCE`, `STORAGE_BUCKET_REPLICA`           | variable | `storage:setup` (defaults when empty)         |
| `RENDER_API_KEY`, `RENDER_DEPLOY_HOOK_API`, `_WORKER`, `_WEB` | secret   | deploy and wait until live                    |
| `STAGING_API_URL`, `STAGING_WEB_URL`                          | variable | smoke suite against staging                   |

Dependency updates come from Renovate ([`renovate.json`](renovate.json)): one dependency per PR, no
pre-releases, Prisma kept on major 7.

## Staging on Render (interim, until the AWS migration)

[`render.yaml`](render.yaml) defines `goparcel-api` and `goparcel-web` (free web services, Singapore, the same
Docker images). They use the Supabase dev project (Mumbai) with `APP_ENV=dev` and `APP_STAGE=alpha`, and deploy
only from CI after every check passes (architecture §14.2a). The worker runs on a developer machine against
the same database:

```bash
pnpm --filter @goparcel/api build
pnpm --filter @goparcel/api start:worker:dev   # reads ~/Go_Parcel/.env.supabase-dev (worker_rw)
```

`.env.supabase-dev` (git-ignored, mode 600) holds the dev project's role URLs and keys. Roles: `owner` only in
the CI deploy step, `api_rw` on Render, `worker_rw` for the worker (architecture §10.6). New crypto keys for
an environment come from `pnpm --filter @goparcel/api keys:generate`; every process sharing a database needs
the same keys. Database connections use `sslmode=verify-full` against Supabase's root CA in
[`apps/api/certs/`](apps/api/certs/), which the API image trusts through `NODE_EXTRA_CA_CERTS`.

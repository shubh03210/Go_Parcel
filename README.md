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

---
name: e2e-screen-test
description: Use when adding or changing Playwright tests in apps/web/e2e, or when a web change makes an existing page data-driven. Mocked sessions, API mocks, axe, CSP and the gotchas that broke CI in P3.
---

# Playwright screen tests (apps/web/e2e)

## Helpers (`apps/web/e2e/support/`)

- `session.ts`: `mockUserSession(page)` / `mockStaffSession(page)`, `FAKE_ME`, `problem(status, code)`.
- `market.ts`: `mockApi(page)` → `api.on(method, path, answer)` (`:id` matches a segment, latest registration wins; unknown calls answer 404) and `api.calls(method, path)`; fixtures `trip()`, `shipment()`, `CITIES`, `PLACES`, `CATEGORIES`, `inDays()`, `istDay()`, `JPEG`, `UPLOAD`. Register it **after** the session mock.
- `review.ts`: staff queue fixtures. `axe.ts`: `seriousAxe(page)` must equal `[]`. `csp.ts`: collect CSP violations on the admin host (must be none).
- `auth.ts` / `db.ts`: real sign-in and DB helpers for the local-stack tests in `auth.spec.ts`.

## Rules

- A page that loads data needs every API call answered. An unanswered call under a mocked session can return 401 and sign the user out, so the page silently lands elsewhere (P3-09 shell test). When you make a page data-driven, search other specs that visit it and answer its calls there too.
- Dates the screens show are India dates (IST). Compute expected days with `istDay(iso)`, never `iso.slice(0, 10)` (failed in CI between 18:30 and 24:00 UTC, P3-11).
- Admin pages run under a strict CSP with nonces: no inline styles or scripts; check with `csp.ts`.
- Each new screen test runs `seriousAxe` on its main page. Name tests with spec ids (`T-E2E-…`) when the spec gives one.
- Run the **whole** smoke suite before committing, not just the new spec: start the stack as CI's smoke job does (`.github/workflows/ci.yml`), then `pnpm --filter @goparcel/web e2e:smoke --workers=2`. Stop the processes afterwards.

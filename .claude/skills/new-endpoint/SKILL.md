---
name: new-endpoint
description: Use when adding or changing a GoParcel HTTP route in apps/api (NestJS controller, zod contract schema, access rule, idempotency, OpenAPI and the generated api-client) or a cross-module contract method.
---

# New API endpoint or contract method (apps/api)

## Where things go

- Request/response schemas: `packages/contracts/src/http.ts` (user host) or `http-admin.ts` (admin host). Error codes only from `packages/contracts/src/errors.ts`; a new code needs an Architecture §9.1 row with a status (approved-doc-bump skill).
- Controller: `apps/api/src/modules/<module>/<area>/http/<name>.controller.ts`. Model: `network/trips/http/trips.controller.ts`.
- Use cases: `<area>/application/`; SQL: `<area>/infrastructure/*.sql.ts`; pure rules: `<area>/domain/`.
- Other modules are reached only through `modules/<other>/contracts/index.ts` or events (lint rule `goparcel-boundaries`). A new contract method lives in the owning module's `contracts/` with its own tests there.

## Controller checklist

- Header comment: spec section, PRD ids, task id, the route list.
- `class XDto extends createZodDto(schema) {}` for body, query and response.
- Access rule on every route: `@User()` / staff decorators from `platform/authz`; user routes sit behind `AccountStatusGuard`; owner reads that suspended users may see add `@ServesAccountStatus('SUSPENDED')`.
- Mutations: kernel write rate limit and an `Idempotency-Key` (platform idempotency); a 4xx is stored and replayed.
- `@ApiOperation({ operationId, summary })` and `@ApiOkResponse` / `@ApiCreatedResponse` (operationId is the client function name). Reads that carry personal data: `@Header('Cache-Control', 'no-store')`.
- Actor from `RequestContext.actor()`; another user's row → `NOT_FOUND`.
- Time only from the platform `Clock` (lint bans `new Date()` / `Date.now()`); SQL gets `now` as a parameter. Lock rows in the Architecture §7.2 order (kernel `lockSet`).
- Never log personal data; encrypted fields go through the crypto kernel, lookups through blind indexes.

## After the code

1. `pnpm api:generate` regenerates `packages/api-client` (never edit it by hand). After committing, `pnpm api:check` must leave the tree clean.
2. Add the route to Architecture §9.x if it is new (approved-doc-bump skill).
3. Tests in `apps/api/test/<module>/`: HTTP app via `startMessagingApp` (`test/support/messaging-app.ts`), worker via `startTestWorker`; `TestClock`; name tests with spec ids. A new `@OnEvent` handler needs `stubHandlers(...)` in `test/platform/outbox.test.ts`. UUIDv7 ids tie within a millisecond: `clock.advance()` when order matters.

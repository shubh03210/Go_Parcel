// The API's OpenAPI document (architecture §9, TRD §3.4, P1-23). Built from the controllers and the Zod
// schemas in @goparcel/contracts (nestjs-zod), covering /api/v1 only: health checks are not part of the
// client API. packages/api-client generates its types from this document, and CI fails when the committed
// copy differs from a fresh one (`pnpm api:check`). Served outside production at /api/v1/openapi.json.
import { type INestApplication } from '@nestjs/common';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { ProblemDto } from './problem.dto.js';

export const OPENAPI_PATH = '/api/v1/openapi.json';
const PROBLEM_REF = '#/components/schemas/Problem';

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('GoParcel API')
    .setDescription(
      'REST API under /api/v1 (architecture §9). Errors are application/problem+json; every mutation needs an Idempotency-Key header (BR-16).',
    )
    .setVersion('1')
    .build();
  const document = cleanupOpenApiDoc(
    SwaggerModule.createDocument(app, config, { extraModels: [ProblemDto] }),
  );
  for (const [path, item] of Object.entries(document.paths)) {
    if (!path.startsWith('/api/v1/')) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- dropping non-client paths from a fresh document
      delete document.paths[path];
      continue;
    }
    for (const operation of Object.values(item) as { responses?: Record<string, unknown> }[]) {
      operation.responses ??= {};
      operation.responses['default'] = {
        description: 'Error (problem+json)',
        content: { 'application/problem+json': { schema: { $ref: PROBLEM_REF } } },
      };
    }
  }
  return sortKeys(document);
}

/** Same document, same bytes: keys sorted so the committed copy diffs cleanly. */
function sortKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v: unknown) => sortKeys(v)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    ) as T;
  }
  return value;
}

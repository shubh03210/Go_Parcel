// The generated client against the committed document: typed paths, problem+json errors, bearer token.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/index.js';

const document = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8')) as {
  openapi: string;
  paths: Record<string, unknown>;
  components: { schemas: Record<string, unknown> };
};

function fakeFetch(status: number, body: unknown, seen: Request[] = []): typeof fetch {
  return (input) => {
    seen.push(input as Request);
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': status < 400 ? 'application/json' : 'application/problem+json' },
      }),
    );
  };
}

describe('OpenAPI document', () => {
  it('covers /api/v1 only, with the shared Problem schema on every operation', () => {
    expect(document.openapi).toMatch(/^3\./);
    const paths = Object.keys(document.paths);
    expect(paths).toContain('/api/v1/meta');
    expect(paths.every((p) => p.startsWith('/api/v1/'))).toBe(true);
    expect(paths).not.toContain('/api/v1/openapi.json');
    expect(document.components.schemas).toHaveProperty('Problem');
    for (const item of Object.values(document.paths) as Record<string, { responses: object }>[]) {
      for (const op of Object.values(item)) expect(op.responses).toHaveProperty('default');
    }
  });
});

describe('createApiClient', () => {
  it('returns typed data from GET /api/v1/meta', async () => {
    const seen: Request[] = [];
    const api = createApiClient({
      baseUrl: 'https://app.example',
      fetch: fakeFetch(200, { stage: 'alpha' }, seen),
    });
    const { data, error } = await api.GET('/api/v1/meta');
    expect(error).toBeUndefined();
    expect(data?.stage).toBe('alpha');
    expect(seen[0]?.url).toBe('https://app.example/api/v1/meta');
    expect(seen[0]?.headers.get('authorization')).toBeNull();
  });

  it('returns problem+json errors as typed problems', async () => {
    const api = createApiClient({
      fetch: fakeFetch(503, {
        type: 'urn:goparcel:problem:SERVICE_UNAVAILABLE',
        title: 'The service is temporarily unavailable',
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        requestId: '0193b6c4-1c2d-7e8f-9a0b-1c2d3e4f5a6b',
      }),
      baseUrl: 'https://app.example',
    });
    const { data, error } = await api.GET('/api/v1/meta');
    expect(data).toBeUndefined();
    expect(error?.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('sends the in-memory access token as a bearer header when present', async () => {
    const seen: Request[] = [];
    let token: string | undefined = 'token-1';
    const api = createApiClient({
      baseUrl: 'https://app.example',
      accessToken: () => token,
      fetch: fakeFetch(200, { stage: 'pilot' }, seen),
    });
    await api.GET('/api/v1/meta');
    token = undefined;
    await api.GET('/api/v1/meta');
    expect(seen[0]?.headers.get('authorization')).toBe('Bearer token-1');
    expect(seen[1]?.headers.get('authorization')).toBeNull();
  });
});

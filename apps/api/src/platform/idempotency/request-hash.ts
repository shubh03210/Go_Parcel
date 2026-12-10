// request_hash (platform spec §4.2): SHA-256 over `METHOD \n route template \n canonical JSON` of the path
// params, query and body. Canonical JSON: object keys sorted at every level, no whitespace. Headers are not
// hashed.
import { createHash } from 'node:crypto';

export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export interface HashedRequest {
  readonly method: string;
  readonly routeTemplate: string;
  readonly params: unknown;
  readonly query: unknown;
  readonly body: unknown;
}

export function requestHash(req: HashedRequest): Buffer {
  const payload = canonicalJson({ params: req.params, query: req.query, body: req.body });
  return createHash('sha256')
    .update(`${req.method.toUpperCase()}\n${req.routeTemplate}\n${payload}`, 'utf8')
    .digest();
}

// Error-code catalogue (architecture §9.1, §19 step 4; platform spec §3.4).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, isErrorCode, problemType } from '../src/errors.js';

const ARCHITECTURE = readFileSync(
  resolve(__dirname, '../../../docs/approved/architecture/GOPARCEL_ARCHITECTURE.md'),
  'utf8',
);

describe('error codes', () => {
  it('are UPPER_SNAKE_CASE with an HTTP status and a fixed title', () => {
    for (const [code, def] of Object.entries(ERROR_CODES)) {
      expect(code).toMatch(/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/);
      expect([202, 400, 401, 403, 404, 409, 422, 423, 429, 500, 503]).toContain(def.status);
      expect(def.title.length).toBeGreaterThan(5);
    }
  });

  it('are all named in the approved architecture (§19 step 4: contracts and documents together)', () => {
    const missing = Object.keys(ERROR_CODES).filter(
      (code) => !ARCHITECTURE.includes(`\`${code}\``),
    );
    expect(missing).toEqual([]);
  });

  it('isErrorCode and problemType', () => {
    expect(isErrorCode('NOT_FOUND')).toBe(true);
    expect(isErrorCode('toString')).toBe(false);
    expect(problemType('SERVICE_PAUSED')).toBe('urn:goparcel:problem:SERVICE_PAUSED');
  });
});

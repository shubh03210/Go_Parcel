// Phase 2 traceability (Plan P2-12): every test id that the approved module specifications map to a P2-12 item,
// to AUTH-001 … AUTH-005 or to the P2-08a restriction model must appear in at least one test file (in the test
// name or a comment), so `grep T-xxx-nn` finds its test. Reads the requirement-to-test tables of access spec §17,
// comms spec §14 and platform spec §14 (messaging). Later phases can add their own patterns here.
// The root turbo.json lists docs/approved/modules and apps/web/e2e as inputs of this package's test task.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../../..');
const SPECS = ['access.md', 'comms.md', 'platform.md'].map((f) =>
  join(ROOT, 'docs/approved/modules', f),
);
const TEST_DIRS = ['apps/api/test', 'apps/api/src', 'apps/web/e2e'].map((d) => join(ROOT, d));
/** Table rows whose requirement column names one of these is in scope. */
const IN_SCOPE = /P2-12|AUTH-00[1-5]|P2-08a/;
const TEST_ID = /\bT-[A-Z]+(?:-[A-Z]+)*-\d+\b/g;

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules' || name.startsWith('.')) return [];
    if (statSync(path).isDirectory()) return filesUnder(path);
    return /\.(test|spec)\.tsx?$/.test(name) || dir.includes('/test') || dir.includes('/e2e')
      ? [path]
      : [];
  });
}

/** Test ids in the requirement-to-test rows in scope: `| requirement | test | level |`. */
function idsInScope(markdown: string): string[] {
  const ids = new Set<string>();
  for (const line of markdown.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    // ['', requirement, test, level, ''] — a three-column table row whose test cell names ids.
    if (cells.length !== 5 || !IN_SCOPE.test(cells[1] ?? '')) continue;
    for (const id of (cells[2] ?? '').match(TEST_ID) ?? []) ids.add(id);
  }
  return [...ids].sort();
}

describe('phase 2 traceability (P2-12)', () => {
  const required = new Map<string, string>();
  for (const spec of SPECS) {
    for (const id of idsInScope(readFileSync(spec, 'utf8'))) required.set(id, spec);
  }
  const corpus = TEST_DIRS.flatMap(filesUnder)
    .filter((f) => !f.endsWith('traceability.test.ts'))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');

  it('reads the P2-12 rows of the three specifications', () => {
    // A sample from each specification, so a table format change fails here instead of passing empty.
    for (const id of ['T-OTP-07', 'T-SES-02', 'T-SEC-01', 'T-SEC-02', 'T-RST-01', 'T-RST-09']) {
      expect(required.get(id)).toMatch(/access\.md$/);
    }
    expect(required.get('T-NTF-15')).toMatch(/comms\.md$/);
    expect(required.get('T-MSG-08')).toMatch(/platform\.md$/);
    expect(required.get('T-MSG-12')).toBeDefined();
  });

  it('every test id in scope appears in a test file', () => {
    const missing = [...required.keys()].filter(
      (id) => !new RegExp(`\\b${id}(?!\\d)`).test(corpus),
    );
    expect(missing).toEqual([]);
  });
});

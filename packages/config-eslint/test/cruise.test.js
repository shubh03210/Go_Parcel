// The generated dependency-cruiser rules, run against two small fake apps/api trees.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runBoundaries } from '../cruise.js';

const start = process.cwd();
afterEach(() => process.chdir(start));

async function violations(fixture) {
  process.chdir(fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url)));
  const { output, exitCode } = await runBoundaries(['src'], { outputType: 'json' });
  const json = JSON.parse(output);
  const found = json.summary.violations.map((v) => `${v.rule.name}: ${v.from} → ${v.to}`);
  return { found: found.sort(), exitCode, modules: json.modules.length };
}

describe('module boundaries (dependency-cruiser)', () => {
  it('a tree that follows §6.2/§6.3 passes', async () => {
    const { found, exitCode, modules } = await violations('good');
    expect(found).toEqual([]);
    expect(exitCode).toBe(0);
    expect(modules).toBeGreaterThan(10); // the imports were actually resolved and followed
  });

  it('every kind of violation is reported', async () => {
    const { found, exitCode } = await violations('bad');
    // A cycle is reported once, on one of its edges.
    const cycles = found.filter((v) => v.startsWith('no-circular: src/modules/network/'));
    expect(cycles).toHaveLength(1);
    expect(found.filter((v) => !v.startsWith('no-circular:'))).toEqual(
      [
        'http-process-never-loads-pg-boss: src/main.ts → pg-boss',
        'layer-access: src/modules/access/application/upward.ts → src/modules/marketplace/contracts/index.ts',
        'layer-custody: src/modules/custody/application/skip.ts → src/modules/money/contracts/index.ts',
        'no-import-outside-workspace: src/escape.ts → ../shared.ts',
        'only-contracts-across-modules: src/modules/shipments/application/deep.ts → src/modules/money/domain/rules.ts',
        'platform-calls-no-module: src/platform/kernel.ts → src/modules/access/contracts/index.ts',
      ].sort(),
    );
    expect(exitCode).toBe(0); // the JSON reporter never sets an exit code; the CLI test covers that
  });
});

describe('goparcel-boundaries CLI', () => {
  const cli = fileURLToPath(new URL('../bin/boundaries.js', import.meta.url));
  const run = (fixture) =>
    spawnSync(process.execPath, [cli, 'src'], {
      cwd: fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url)),
      encoding: 'utf8',
    });

  it('exits 0 on a clean tree', () => {
    const r = run('good');
    expect(r.stdout).toMatch(/no dependency violations found/);
    expect(r.status).toBe(0);
  });

  it('exits non-zero and names the rule on a violation', () => {
    const r = run('bad');
    expect(r.stdout).toMatch(/layer-custody/);
    expect(r.stdout).toMatch(/http-process-never-loads-pg-boss/);
    expect(r.status).toBeGreaterThan(0);
  });
});

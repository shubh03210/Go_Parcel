// Runs dependency-cruiser with the generated §6.3 rule set. Kept separate from boundaries.js so the
// layer table can be imported without loading dependency-cruiser (and its TypeScript 6 parser).
import { existsSync } from 'node:fs';
import { cruise } from 'dependency-cruiser';
import extractTSConfig from 'dependency-cruiser/config-utl/extract-ts-config';
import { boundaryRuleSet } from './boundaries.js';

/**
 * @param {string[]} dirs folders to check, relative to the current directory (the workspace root)
 * @param {{ outputType?: 'err' | 'json' }} [options] `json` is used by the tests
 * @returns {Promise<{ output: string, exitCode: number }>}
 */
export async function runBoundaries(dirs, { outputType = 'err' } = {}) {
  const tsConfigFile = existsSync('tsconfig.json') ? 'tsconfig.json' : undefined;
  const result = await cruise(
    dirs,
    {
      validate: true,
      ruleSet: boundaryRuleSet(),
      // Type-only imports count: a type from another module's internals is still a boundary leak.
      tsPreCompilationDeps: true,
      doNotFollow: { path: 'node_modules' },
      // generated: the Prisma client (apps/api/src/platform/db/generated), not our code.
      exclude: { path: '(^|/)(dist|\\.next|coverage|\\.turbo|generated)/' },
      ...(tsConfigFile ? { tsConfig: { fileName: tsConfigFile } } : {}),
      outputType,
    },
    {},
    tsConfigFile ? { tsConfig: extractTSConfig(tsConfigFile) } : {},
  );
  return { output: String(result.output ?? ''), exitCode: result.exitCode };
}

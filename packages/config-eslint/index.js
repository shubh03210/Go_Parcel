// Shared ESLint flat config (TRD §6, TD-14): ESLint recommended + typescript-eslint strict type-aware
// rules + Prettier (formatting is Prettier's job, so conflicting style rules are off).
//
// TypeScript versions: apps and packages build and typecheck with TypeScript 7. TypeScript 7 no longer
// ships the JavaScript compiler API that typescript-eslint uses for type information, so this package
// depends on TypeScript 6.0 for linting only. pnpm resolves typescript-eslint's `typescript` peer from
// here, so TypeScript 6 never reaches a build.
import js from '@eslint/js';
import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export const ignores = globalIgnores([
  '**/dist/',
  '**/.next/',
  '**/.turbo/',
  '**/coverage/',
  '**/next-env.d.ts',
  // Prisma client generated from apps/api/prisma/schema.prisma
  '**/generated/',
]);

/**
 * @param {{ rootDir: string, allowDefaultProject?: string[] }} options
 *   rootDir: the workspace folder (pass `import.meta.dirname`).
 *   allowDefaultProject: TypeScript files outside the tsconfig `include` (e.g. vitest.config.mts).
 */
export function base({ rootDir, allowDefaultProject = [] }) {
  return defineConfig(
    ignores,
    js.configs.recommended,
    tseslint.configs.strictTypeChecked,
    comments.recommended,
    {
      languageOptions: {
        globals: globals.node,
        parserOptions: {
          projectService: allowDefaultProject.length ? { allowDefaultProject } : true,
          tsconfigRootDir: rootDir,
        },
      },
      linterOptions: { reportUnusedDisableDirectives: 'error' },
      rules: {
        // TRD §6: no `any` without a lint-disable comment that gives the reason.
        '@typescript-eslint/no-explicit-any': 'error',
        '@eslint-community/eslint-comments/require-description': [
          'error',
          { ignore: ['eslint-enable'] },
        ],
        '@eslint-community/eslint-comments/disable-enable-pair': [
          'error',
          { allowWholeFile: true },
        ],
        // Nest modules, controllers and providers are decorated classes, sometimes with no members.
        '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
        '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
        // Nest declares its options types as classes (e.g. NestApplicationContextOptions) and expects
        // plain object literals; this rule would flag every Nest options object.
        '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
        // Logs go through the structured logger (architecture §13), never the console.
        'no-console': 'error',
        eqeqeq: ['error', 'always'],
      },
    },
    {
      // Plain JavaScript (config files, scripts): no type information.
      files: ['**/*.{js,mjs,cjs}'],
      extends: [tseslint.configs.disableTypeChecked],
    },
    prettier,
  );
}

export default base;

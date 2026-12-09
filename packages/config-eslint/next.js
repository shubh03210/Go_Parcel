// ESLint config for apps/web: the shared base plus Next.js core-web-vitals (React, hooks, a11y, Next).
import nextVitals from 'eslint-config-next/core-web-vitals';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import { base } from './index.js';

/** @param {{ rootDir: string, allowDefaultProject?: string[] }} options */
export function next(options) {
  return defineConfig(
    base(options),
    nextVitals,
    {
      languageOptions: { globals: { ...globals.browser } },
      // Lets the Next plugin find the app when ESLint runs from the repo root (the git hook does).
      settings: { next: { rootDir: options.rootDir } },
    },
    // Prettier last, so it switches off any formatting rule the Next config turned back on.
    prettier,
  );
}

export default next;

import { defineConfig, globalIgnores } from 'eslint/config';
import { base } from './index.js';

export default defineConfig(
  globalIgnores(['test/fixtures/']),
  base({ rootDir: import.meta.dirname }),
);

import { base } from '@goparcel/config-eslint';
import { globalIgnores } from 'eslint/config';

export default [
  // Generated from openapi.json by openapi-typescript (pnpm api:generate); never edited by hand.
  globalIgnores(['src/schema.ts']),
  ...base({ rootDir: import.meta.dirname }),
];

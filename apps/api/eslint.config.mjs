import { base } from '@goparcel/config-eslint';

export default base({ rootDir: import.meta.dirname, allowDefaultProject: ['vitest.config.mts'] });

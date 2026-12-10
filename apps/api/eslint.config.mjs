import { base } from '@goparcel/config-eslint';

// Time comes only from the kernel Clock (architecture §7.1; platform spec §3.2): no ambient "now" in src/.
const noAmbientNow = {
  files: ['src/**/*.ts'],
  ignores: ['src/platform/clock/**'],
  rules: {
    'no-restricted-syntax': [
      'error',
      {
        selector: "NewExpression[callee.name='Date'][arguments.length=0]",
        message: 'Use the injected Clock (platform/clock), not new Date().',
      },
      {
        selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
        message: 'Use the injected Clock (platform/clock), not Date.now().',
      },
    ],
  },
};

export default [
  ...base({ rootDir: import.meta.dirname, allowDefaultProject: ['vitest.config.mts'] }),
  noAmbientNow,
];

// P1-04: environment validation (TRD §6) and the .env.example sync check.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LOCAL_TEST_BLIND_INDEX_KEYS,
  LOCAL_TEST_CRYPTO_LOCAL_KEKS,
  LOCAL_TEST_OTP_PEPPER,
} from '../src/crypto.js';
import {
  ENV_KEYS,
  EnvError,
  apiEnvSchema,
  parseEnv,
  webEnvSchema,
  workerEnvSchema,
} from '../src/env.js';

const LOCAL_DB = 'postgresql://postgres:local-dev-only@127.0.0.1:54322/postgres';
const SECRET = 's3cret-Value';
const REMOTE_DB = `postgresql://api_rw.abc:${SECRET}@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`;
const KEYS = {
  CRYPTO_LOCAL_KEKS: LOCAL_TEST_CRYPTO_LOCAL_KEKS,
  BLIND_INDEX_KEYS: LOCAL_TEST_BLIND_INDEX_KEYS,
  OTP_PEPPER: LOCAL_TEST_OTP_PEPPER,
};
const local = { APP_ENV: 'local', APP_STAGE: 'alpha', DATABASE_URL: LOCAL_DB, ...KEYS };
/** Non-test keys, for environments other than local and ci. */
const key = (n: number): string => Buffer.alloc(32, n).toString('base64');
const REAL_KEYS = {
  CRYPTO_LOCAL_KEKS: `1:${key(1)},2:${key(2)}`,
  BLIND_INDEX_KEYS: ['PHONE', 'EMAIL', 'REGISTRATION', 'DOCUMENT', 'PSEUDONYM', 'RATE_LIMIT']
    .map((k, i) => `${k}:${key(10 + i)}`)
    .join(','),
  OTP_PEPPER: key(20),
};

function problems(fn: () => unknown): readonly string[] {
  try {
    fn();
  } catch (e) {
    if (e instanceof EnvError) return e.problems;
    throw e;
  }
  throw new Error('expected an EnvError');
}

describe('api environment', () => {
  it('accepts a local setup and fills the defaults', () => {
    expect(parseEnv(apiEnvSchema, local, 'api')).toEqual({
      ...local,
      PORT: 3000,
      DB_POOL_MAX: 8,
      DB_ROLE_CONNECTION_BUDGET: 15,
    });
  });

  it('treats empty values as unset and coerces numbers', () => {
    const env = parseEnv(
      apiEnvSchema,
      { ...local, PORT: '4000', DB_POOL_MAX: '', DIRECT_URL: '' },
      'api',
    );
    expect(env.PORT).toBe(4000);
    expect(env.DB_POOL_MAX).toBe(8);
    expect(env.DIRECT_URL).toBeUndefined();
  });

  it('lists every problem at once', () => {
    expect(problems(() => parseEnv(apiEnvSchema, { APP_ENV: 'prod', PORT: 'x' }, 'api'))).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^APP_ENV: /),
        'APP_STAGE: required',
        expect.stringMatching(/^PORT: /),
        'DATABASE_URL: required',
      ]),
    );
  });

  it('rejects a URL that is not postgresql://', () => {
    expect(
      problems(() => parseEnv(apiEnvSchema, { ...local, DATABASE_URL: 'mysql://x@y/z' }, 'api')),
    ).toEqual(['DATABASE_URL: must be a postgresql:// URL']);
  });

  it('local and ci must use a database on this machine', () => {
    expect(
      problems(() =>
        parseEnv(
          apiEnvSchema,
          { ...local, DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full` },
          'api',
        ),
      ),
    ).toEqual([
      'DATABASE_URL: APP_ENV=local must use a database on this machine (localhost or 127.0.0.1)',
    ]);
  });

  it('other environments need verified TLS', () => {
    const dev = { APP_ENV: 'dev', APP_STAGE: 'alpha', ...REAL_KEYS };
    expect(
      problems(() =>
        parseEnv(apiEnvSchema, { ...dev, DATABASE_URL: `${REMOTE_DB}?sslmode=require` }, 'api'),
      ),
    ).toEqual([
      'DATABASE_URL: APP_ENV=dev needs sslmode=verify-full (TLS with the certificate checked)',
    ]);
    expect(
      parseEnv(apiEnvSchema, { ...dev, DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full` }, 'api')
        .APP_ENV,
    ).toBe('dev');
  });

  it('pilot only in production', () => {
    expect(problems(() => parseEnv(apiEnvSchema, { ...local, APP_STAGE: 'pilot' }, 'api'))).toEqual(
      ['APP_STAGE: pilot is allowed only when APP_ENV=production'],
    );
  });

  it('keeps the pool plus the LISTEN connection within the role budget', () => {
    expect(problems(() => parseEnv(apiEnvSchema, { ...local, DB_POOL_MAX: '15' }, 'api'))).toEqual([
      'DB_POOL_MAX: DB_POOL_MAX + 1 LISTEN connection exceeds DB_ROLE_CONNECTION_BUDGET (15)',
    ]);
    expect(parseEnv(apiEnvSchema, { ...local, DB_POOL_MAX: '14' }, 'api').DB_POOL_MAX).toBe(14);
  });

  it('never puts a value in the error message', () => {
    const err = (() => {
      try {
        parseEnv(
          apiEnvSchema,
          { APP_ENV: 'local', APP_STAGE: 'alpha', DATABASE_URL: REMOTE_DB, PORT: SECRET },
          'api',
        );
      } catch (e) {
        return e as Error;
      }
      throw new Error('expected an error');
    })();
    expect(err.message).not.toContain(SECRET);
    expect(err.message).not.toContain('pooler.supabase.com');
  });
});

describe('crypto keys (platform spec §7.1)', () => {
  const dev = {
    APP_ENV: 'dev',
    APP_STAGE: 'alpha',
    DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full`,
  };

  it('are required in every environment', () => {
    const noKeys = Object.fromEntries(Object.entries(local).filter(([k]) => !(k in KEYS)));
    expect(problems(() => parseEnv(apiEnvSchema, noKeys, 'api'))).toEqual(
      expect.arrayContaining([
        'CRYPTO_LOCAL_KEKS: required',
        'BLIND_INDEX_KEYS: required',
        'OTP_PEPPER: required',
      ]),
    );
  });

  it('refuses the published local test keys outside local and ci', () => {
    for (const k of ['CRYPTO_LOCAL_KEKS', 'BLIND_INDEX_KEYS', 'OTP_PEPPER'] as const) {
      expect(
        problems(() => parseEnv(workerEnvSchema, { ...dev, ...REAL_KEYS, [k]: KEYS[k] }, 'worker')),
      ).toEqual([`${k}: APP_ENV=dev must not use the published local test keys`]);
    }
    // One test KEK hidden among real ones is still refused.
    expect(
      problems(() =>
        parseEnv(
          apiEnvSchema,
          {
            ...dev,
            ...REAL_KEYS,
            CRYPTO_LOCAL_KEKS: `${REAL_KEYS.CRYPTO_LOCAL_KEKS},${KEYS.CRYPTO_LOCAL_KEKS.replace('1:', '3:')}`,
          },
          'api',
        ),
      ),
    ).toEqual(['CRYPTO_LOCAL_KEKS: APP_ENV=dev must not use the published local test keys']);
    expect(parseEnv(apiEnvSchema, { ...dev, ...REAL_KEYS }, 'api').APP_ENV).toBe('dev');
  });

  it('validates the formats without quoting key material', () => {
    const short = Buffer.alloc(16, 9).toString('base64');
    const found = problems(() =>
      parseEnv(
        apiEnvSchema,
        {
          ...local,
          CRYPTO_LOCAL_KEKS: `1:${short},1:${key(1)},x`,
          BLIND_INDEX_KEYS: `PHONE:${key(1)},PHONE:${key(2)},SECRET:${key(3)}`,
          OTP_PEPPER: short,
        },
        'api',
      ),
    );
    expect(found).toEqual(
      expect.arrayContaining([
        'CRYPTO_LOCAL_KEKS: KEK v1 must be 32 bytes, base64',
        'CRYPTO_LOCAL_KEKS: entry 3 must be <version 1..65535>:<base64 key>',
        'BLIND_INDEX_KEYS: PHONE is listed twice',
        'BLIND_INDEX_KEYS: EMAIL key is missing',
        'OTP_PEPPER: must be base64 of at least 32 bytes',
      ]),
    );
    expect(found.join('\n')).not.toContain(short);
  });
});

describe('worker environment', () => {
  it('defaults to Prisma 5 + pg-boss 5 within the budget of 15', () => {
    const env = parseEnv(workerEnvSchema, local, 'worker');
    expect([env.DB_POOL_MAX, env.PGBOSS_POOL_MAX, env.DB_ROLE_CONNECTION_BUDGET]).toEqual([
      5, 5, 15,
    ]);
  });

  it('refuses to start over the per-role budget (spike report §4b rule 3)', () => {
    expect(
      problems(() =>
        parseEnv(workerEnvSchema, { ...local, DB_POOL_MAX: '8', PGBOSS_POOL_MAX: '8' }, 'worker'),
      ),
    ).toEqual([
      'PGBOSS_POOL_MAX: DB_POOL_MAX + PGBOSS_POOL_MAX exceeds DB_ROLE_CONNECTION_BUDGET (15)',
    ]);
  });
});

describe('web environment', () => {
  it('needs the environment and stage only', () => {
    expect(
      parseEnv(webEnvSchema, { APP_ENV: 'local', APP_STAGE: 'alpha', OTHER: 'x' }, 'web'),
    ).toEqual({
      APP_ENV: 'local',
      APP_STAGE: 'alpha',
    });
  });
});

describe('.env.example', () => {
  const text = readFileSync(resolve(__dirname, '../../../.env.example'), 'utf8');
  const listed = text
    .split('\n')
    .map((line) => /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);

  it('lists exactly the variables the apps read, once each', () => {
    const read = new Set([...ENV_KEYS.web, ...ENV_KEYS.api, ...ENV_KEYS.worker]);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...read].sort());
  });

  it('is a valid local setup for every process as written', () => {
    const env: Record<string, string> = {};
    for (const line of text.split('\n')) {
      const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
      if (m?.[1] !== undefined) env[m[1]] = m[2] ?? '';
    }
    expect(() => parseEnv(webEnvSchema, env, 'web')).not.toThrow();
    expect(() => parseEnv(apiEnvSchema, env, 'api')).not.toThrow();
    expect(() => parseEnv(workerEnvSchema, env, 'worker')).not.toThrow();
  });
});

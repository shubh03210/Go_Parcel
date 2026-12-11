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
/** Object storage, required outside local and ci (platform spec §8). */
const STORAGE_KEY = `sb_secret_${'k'.repeat(32)}`;
const STORAGE = { SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_SECRET_KEY: STORAGE_KEY };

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
      STORAGE_BUCKET_EVIDENCE: 'evidence',
      STORAGE_BUCKET_REPLICA: 'evidence-replica',
      LOG_LEVEL: 'info',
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
    const dev = { APP_ENV: 'dev', APP_STAGE: 'alpha', ...REAL_KEYS, ...STORAGE };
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
    ...STORAGE,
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

describe('object storage (platform spec §8)', () => {
  const dev = {
    APP_ENV: 'dev',
    APP_STAGE: 'alpha',
    DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full`,
    ...REAL_KEYS,
  };

  it('is optional in local and ci, but never half-configured', () => {
    expect(parseEnv(apiEnvSchema, local, 'api').SUPABASE_URL).toBeUndefined();
    expect(
      problems(() =>
        parseEnv(apiEnvSchema, { ...local, SUPABASE_URL: STORAGE.SUPABASE_URL }, 'api'),
      ),
    ).toEqual(['SUPABASE_SECRET_KEY: required']);
  });

  it('is required everywhere else, for both processes', () => {
    for (const schema of [apiEnvSchema, workerEnvSchema]) {
      expect(problems(() => parseEnv(schema, dev, 'x'))).toEqual([
        'SUPABASE_URL: required',
        'SUPABASE_SECRET_KEY: required',
      ]);
      expect(parseEnv(schema, { ...dev, ...STORAGE }, 'x').STORAGE_BUCKET_REPLICA).toBe(
        'evidence-replica',
      );
    }
  });

  it('checks the URL and bucket names without quoting the key', () => {
    const found = problems(() =>
      parseEnv(
        apiEnvSchema,
        {
          ...dev,
          ...STORAGE,
          SUPABASE_URL: 'http://abc.supabase.co',
          STORAGE_BUCKET_EVIDENCE: 'Evidence',
          STORAGE_BUCKET_REPLICA: 'evidence',
        },
        'api',
      ),
    );
    expect(found).toEqual(
      expect.arrayContaining([
        'SUPABASE_URL: must be an https:// URL',
        'STORAGE_BUCKET_EVIDENCE: must be a lowercase bucket name (a-z, 0-9, -)',
      ]),
    );
    expect(
      problems(() =>
        parseEnv(apiEnvSchema, { ...dev, ...STORAGE, STORAGE_BUCKET_REPLICA: 'evidence' }, 'api'),
      ),
    ).toEqual([
      'STORAGE_BUCKET_REPLICA: must differ from STORAGE_BUCKET_EVIDENCE (the replica is the only copy of record)',
    ]);
    expect(found.join('\n')).not.toContain(STORAGE_KEY);
  });
});

describe('observability (platform spec §9)', () => {
  it('defaults to info logs with Sentry off', () => {
    const env = parseEnv(apiEnvSchema, local, 'api');
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.SENTRY_DSN).toBeUndefined();
    expect(parseEnv(workerEnvSchema, local, 'worker').LOG_LEVEL).toBe('info');
  });

  it('checks the level, DSN and release without quoting them', () => {
    const bad = {
      ...local,
      LOG_LEVEL: 'loud',
      SENTRY_DSN: 'http://secretkey@o1.ingest.sentry.io/2',
      SENTRY_RELEASE: 'not-a-sha',
    };
    for (const schema of [apiEnvSchema, workerEnvSchema]) {
      const found = problems(() => parseEnv(schema, bad, 'x')).join('\n');
      expect(found).toMatch(/LOG_LEVEL/);
      expect(found).toMatch(/SENTRY_DSN: must be an https:\/\/ DSN/);
      expect(found).toMatch(/SENTRY_RELEASE: must be a git commit SHA/);
      expect(found).not.toMatch(/secretkey|not-a-sha/);
    }
    const ok = parseEnv(
      apiEnvSchema,
      { ...local, SENTRY_DSN: 'https://k@o1.ingest.sentry.io/2', SENTRY_RELEASE: 'abc1234' },
      'api',
    );
    expect(ok.SENTRY_RELEASE).toBe('abc1234');
  });

  it("accepts Render's commit SHA and rejects anything else (P1-19)", () => {
    const sha = '5a6bfa6ae09c0f1d2e3b4a5968778695a4b3c2d1';
    expect(
      parseEnv(apiEnvSchema, { ...local, RENDER_GIT_COMMIT: sha }, 'api').RENDER_GIT_COMMIT,
    ).toBe(sha);
    const found = problems(() =>
      parseEnv(workerEnvSchema, { ...local, RENDER_GIT_COMMIT: 'main' }, 'worker'),
    ).join('\n');
    expect(found).toMatch(/RENDER_GIT_COMMIT: must be a git commit SHA/);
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
  it('needs the environment and stage only in local and ci', () => {
    expect(
      parseEnv(webEnvSchema, { APP_ENV: 'local', APP_STAGE: 'alpha', OTHER: 'x' }, 'web'),
    ).toEqual({
      APP_ENV: 'local',
      APP_STAGE: 'alpha',
    });
  });

  it('requires an https API origin outside local and ci (architecture §9.4)', () => {
    expect(
      problems(() => parseEnv(webEnvSchema, { APP_ENV: 'dev', APP_STAGE: 'alpha' }, 'web')),
    ).toEqual(['API_ORIGIN: required']);
    expect(
      problems(() =>
        parseEnv(
          webEnvSchema,
          { APP_ENV: 'dev', APP_STAGE: 'alpha', API_ORIGIN: 'http://api.example.com' },
          'web',
        ),
      ),
    ).toEqual(['API_ORIGIN: APP_ENV=dev needs an https:// API origin']);
    expect(
      parseEnv(
        webEnvSchema,
        { APP_ENV: 'dev', APP_STAGE: 'alpha', API_ORIGIN: 'https://goparcel-api.onrender.com' },
        'web',
      ).API_ORIGIN,
    ).toBe('https://goparcel-api.onrender.com');
  });

  it('accepts only a bare origin and a bare admin host name', () => {
    const bad = parseEnvProblems({
      API_ORIGIN: 'https://api.example.com/api/v1',
      ADMIN_HOST: 'https://admin.x',
    });
    expect(bad).toEqual([
      'API_ORIGIN: must be an http(s) origin without a path, e.g. https://api.example.com',
      'ADMIN_HOST: must be a lowercase host name',
    ]);
    expect(
      parseEnv(
        webEnvSchema,
        {
          APP_ENV: 'local',
          APP_STAGE: 'alpha',
          API_ORIGIN: 'http://localhost:3000',
          ADMIN_HOST: 'admin.localhost',
        },
        'web',
      ),
    ).toMatchObject({ API_ORIGIN: 'http://localhost:3000', ADMIN_HOST: 'admin.localhost' });
  });
});

function parseEnvProblems(extra: Record<string, string>): readonly string[] {
  return problems(() =>
    parseEnv(webEnvSchema, { APP_ENV: 'local', APP_STAGE: 'alpha', ...extra }, 'web'),
  );
}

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

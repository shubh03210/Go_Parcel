// P1-04: environment validation (TRD §6) and the .env.example sync check.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LOCAL_TEST_BLIND_INDEX_KEYS,
  LOCAL_TEST_CRYPTO_LOCAL_KEKS,
  LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY,
  LOCAL_TEST_JWT_ACTIVE_KID,
  LOCAL_TEST_JWT_SIGNING_KEYS,
  LOCAL_TEST_OTP_PEPPER,
} from '../src/crypto.js';
import {
  ENV_KEYS,
  EnvError,
  apiEnvSchema,
  evidenceExportSigningKeyOf,
  jwtSigningKeysOf,
  kycAdapterOf,
  messagingAdapterOf,
  networkAdaptersOf,
  parseEnv,
  paymentSettingsOf,
  webEnvSchema,
  workerEnvSchema,
} from '../src/env.js';
import {
  LOCAL_TEST_WHATSAPP_API_KEY,
  LOCAL_TEST_WHATSAPP_APP_SECRET,
  LOCAL_TEST_WHATSAPP_GRAPH_URL,
  LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID,
  LOCAL_TEST_WHATSAPP_WABA_ID,
  LOCAL_TEST_WHATSAPP_WEBHOOK_VERIFY_TOKEN,
} from '../src/messaging.js';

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
/** A well-formed (not necessarily valid-curve) Ed25519 JWK, for the format checks only. */
const jwk = (kid: string, d = 'd'.repeat(43)) => ({
  kty: 'OKP',
  crv: 'Ed25519',
  x: 'x'.repeat(43),
  d,
  kid,
});
const REAL_KEYS = {
  CRYPTO_LOCAL_KEKS: `1:${key(1)},2:${key(2)}`,
  BLIND_INDEX_KEYS: [
    'PHONE',
    'EMAIL',
    'REGISTRATION',
    'DOCUMENT',
    'PSEUDONYM',
    'RATE_LIMIT',
    'SESSION',
    'HANDOVER_CODE',
    'RECIPIENT_SESSION',
  ]
    .map((k, i) => `${k}:${key(10 + i)}`)
    .join(','),
  OTP_PEPPER: key(20),
  JWT_SIGNING_KEYS: JSON.stringify([jwk('2026-12-12-a')]),
  JWT_ACTIVE_KID: '2026-12-12-a',
  EVIDENCE_EXPORT_SIGNING_KEY: JSON.stringify(jwk('evidence-2027-01-a', 'e'.repeat(43))),
};
/** Object storage, required outside local and ci (platform spec §8). */
const STORAGE_KEY = `sb_secret_${'k'.repeat(32)}`;
const STORAGE = { SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_SECRET_KEY: STORAGE_KEY };
/** Messaging, whatsapp-cloud with non-fake values: required outside local and ci (platform spec §14.12). */
const WA_TOKEN = `EAAG${'t'.repeat(40)}`;
const WHATSAPP = {
  MESSAGING_ADAPTER: 'whatsapp-cloud',
  WHATSAPP_API_KEY: WA_TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: '123456789012345',
  WHATSAPP_WABA_ID: '223456789012345',
  WHATSAPP_APP_SECRET: 'a'.repeat(32),
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'v'.repeat(40),
  MESSAGING_ALPHA_ALLOWLIST: '+919876543210',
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
      TRUST_PROXY_HOPS: 0,
      DB_POOL_MAX: 8,
      DB_ROLE_CONNECTION_BUDGET: 15,
      STORAGE_BUCKET_EVIDENCE: 'evidence',
      STORAGE_BUCKET_REPLICA: 'evidence-replica',
      LOG_LEVEL: 'info',
      WHATSAPP_GRAPH_URL: 'https://graph.facebook.com',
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
    const dev = { APP_ENV: 'dev', APP_STAGE: 'alpha', ...REAL_KEYS, ...STORAGE, ...WHATSAPP };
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
    ...WHATSAPP,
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

describe('JWT signing keys (access spec §5.1)', () => {
  const dev = {
    APP_ENV: 'dev',
    APP_STAGE: 'alpha',
    DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full`,
    ...REAL_KEYS,
    ...STORAGE,
    ...WHATSAPP,
  };
  const withoutJwt = Object.fromEntries(Object.entries(dev).filter(([k]) => !k.startsWith('JWT_')));

  it('local and ci fall back to the published test key; elsewhere both are required (api only)', () => {
    expect(jwtSigningKeysOf(parseEnv(apiEnvSchema, local, 'api'))).toEqual({
      keys: LOCAL_TEST_JWT_SIGNING_KEYS,
      activeKid: LOCAL_TEST_JWT_ACTIVE_KID,
    });
    expect(problems(() => parseEnv(apiEnvSchema, withoutJwt, 'api'))).toEqual([
      'JWT_SIGNING_KEYS: required',
      'JWT_ACTIVE_KID: required',
    ]);
    expect(parseEnv(workerEnvSchema, withoutJwt, 'worker').APP_ENV).toBe('dev');
    expect(jwtSigningKeysOf(parseEnv(apiEnvSchema, dev, 'api'))).toEqual({
      keys: REAL_KEYS.JWT_SIGNING_KEYS,
      activeKid: '2026-12-12-a',
    });
  });

  it('refuses the published test key outside local and ci', () => {
    expect(
      problems(() =>
        parseEnv(
          apiEnvSchema,
          {
            ...dev,
            JWT_SIGNING_KEYS: LOCAL_TEST_JWT_SIGNING_KEYS,
            JWT_ACTIVE_KID: LOCAL_TEST_JWT_ACTIVE_KID,
          },
          'api',
        ),
      ),
    ).toEqual(['JWT_SIGNING_KEYS: APP_ENV=dev must not use the published local test keys']);
  });

  it('checks the JWK list and the active kid without quoting key material', () => {
    const secret = 's'.repeat(43);
    const found = problems(() =>
      parseEnv(
        apiEnvSchema,
        {
          ...local,
          JWT_SIGNING_KEYS: JSON.stringify([
            jwk('a', secret),
            jwk('a'),
            { ...jwk('b'), crv: 'P-256' },
            { ...jwk('c'), d: 'short' },
          ]),
          JWT_ACTIVE_KID: 'a',
        },
        'api',
      ),
    );
    expect(found).toEqual([
      'JWT_SIGNING_KEYS: kid a is listed twice',
      'JWT_SIGNING_KEYS: key 3 must have kty OKP and crv Ed25519',
      'JWT_SIGNING_KEYS: key c needs x and d of 32 bytes, base64url',
    ]);
    expect(found.join('\n')).not.toContain(secret);
    expect(
      problems(() =>
        parseEnv(
          apiEnvSchema,
          { ...local, JWT_SIGNING_KEYS: JSON.stringify([jwk('a')]), JWT_ACTIVE_KID: 'b' },
          'api',
        ),
      ),
    ).toEqual(['JWT_ACTIVE_KID: must be the kid of one of JWT_SIGNING_KEYS']);
    expect(
      problems(() => parseEnv(apiEnvSchema, { ...local, JWT_SIGNING_KEYS: 'not json' }, 'api')),
    ).toEqual(['JWT_SIGNING_KEYS: must be a JSON array of Ed25519 private JWKs']);
    expect(
      problems(() => parseEnv(apiEnvSchema, { ...local, JWT_ACTIVE_KID: 'a' }, 'api')),
    ).toEqual(['JWT_ACTIVE_KID: set only together with JWT_SIGNING_KEYS']);
  });
});

describe('evidence export signing key (custody spec §9.6, OP-13; P6-06)', () => {
  const dev = {
    APP_ENV: 'dev',
    APP_STAGE: 'alpha',
    DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full`,
    ...REAL_KEYS,
    ...STORAGE,
    ...WHATSAPP,
  };
  const withoutKey = Object.fromEntries(
    Object.entries(dev).filter(([k]) => k !== 'EVIDENCE_EXPORT_SIGNING_KEY'),
  );

  it('T-EVD-07 (env): local and ci fall back to the published test key; elsewhere the api requires its own key and refuses the test key, without quoting key material', () => {
    expect(evidenceExportSigningKeyOf(parseEnv(apiEnvSchema, local, 'api'))).toBe(
      LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY,
    );
    expect(problems(() => parseEnv(apiEnvSchema, withoutKey, 'api'))).toEqual([
      'EVIDENCE_EXPORT_SIGNING_KEY: required',
    ]);
    expect(() => evidenceExportSigningKeyOf({ APP_ENV: 'dev' })).toThrow(/required/);
    expect(parseEnv(workerEnvSchema, withoutKey, 'worker').APP_ENV).toBe('dev'); // api only
    expect(evidenceExportSigningKeyOf(parseEnv(apiEnvSchema, dev, 'api'))).toBe(
      REAL_KEYS.EVIDENCE_EXPORT_SIGNING_KEY,
    );
    expect(
      problems(() =>
        parseEnv(
          apiEnvSchema,
          { ...dev, EVIDENCE_EXPORT_SIGNING_KEY: LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY },
          'api',
        ),
      ),
    ).toEqual([
      'EVIDENCE_EXPORT_SIGNING_KEY: APP_ENV=dev must not use the published local test keys',
    ]);
    const secret = 'q'.repeat(43);
    const found = problems(() =>
      parseEnv(
        apiEnvSchema,
        {
          ...local,
          EVIDENCE_EXPORT_SIGNING_KEY: JSON.stringify({ ...jwk('a', secret), crv: 'X25519' }),
        },
        'api',
      ),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^EVIDENCE_EXPORT_SIGNING_KEY: /);
    expect(found.join('\n')).not.toContain(secret);
  });
});

describe('TRUST_PROXY_HOPS (architecture §9.4)', () => {
  it('defaults to 0 and accepts a small hop count', () => {
    expect(parseEnv(apiEnvSchema, local, 'api').TRUST_PROXY_HOPS).toBe(0);
    expect(
      parseEnv(apiEnvSchema, { ...local, TRUST_PROXY_HOPS: '2' }, 'api').TRUST_PROXY_HOPS,
    ).toBe(2);
    for (const bad of ['-1', '1.5', 'true', '11']) {
      expect(
        problems(() => parseEnv(apiEnvSchema, { ...local, TRUST_PROXY_HOPS: bad }, 'api')),
      ).toEqual([expect.stringMatching(/^TRUST_PROXY_HOPS: /)]);
    }
  });
});

describe('object storage (platform spec §8)', () => {
  const dev = {
    APP_ENV: 'dev',
    APP_STAGE: 'alpha',
    DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full`,
    ...REAL_KEYS,
    ...WHATSAPP,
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

describe('messaging (platform spec §14.12)', () => {
  const dev = {
    APP_ENV: 'dev',
    APP_STAGE: 'alpha',
    DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full`,
    ...REAL_KEYS,
    ...STORAGE,
  };
  const FAKES = {
    WHATSAPP_API_KEY: LOCAL_TEST_WHATSAPP_API_KEY,
    WHATSAPP_PHONE_NUMBER_ID: LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID,
    WHATSAPP_WABA_ID: LOCAL_TEST_WHATSAPP_WABA_ID,
    WHATSAPP_APP_SECRET: LOCAL_TEST_WHATSAPP_APP_SECRET,
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: LOCAL_TEST_WHATSAPP_WEBHOOK_VERIFY_TOKEN,
    WHATSAPP_GRAPH_URL: LOCAL_TEST_WHATSAPP_GRAPH_URL,
  };

  it('defaults to the console adapter in local and ci only', () => {
    expect(messagingAdapterOf(parseEnv(apiEnvSchema, local, 'api'))).toBe('console');
    expect(
      messagingAdapterOf(parseEnv(workerEnvSchema, { ...local, APP_ENV: 'ci' }, 'worker')),
    ).toBe('console');
    expect(problems(() => parseEnv(apiEnvSchema, dev, 'api'))).toEqual([
      'MESSAGING_ADAPTER: required',
    ]);
  });

  it('T-MSG-01: refuses the console adapter outside local and ci', () => {
    for (const schema of [apiEnvSchema, workerEnvSchema]) {
      expect(
        problems(() =>
          parseEnv(schema, { ...dev, ...WHATSAPP, MESSAGING_ADAPTER: 'console' }, 'x'),
        ),
      ).toEqual([
        'MESSAGING_ADAPTER: APP_ENV=dev must use whatsapp-cloud (console is for local and ci only)',
      ]);
    }
    expect(parseEnv(apiEnvSchema, { ...dev, ...WHATSAPP }, 'api').MESSAGING_ADAPTER).toBe(
      'whatsapp-cloud',
    );
  });

  it('whatsapp-cloud needs its settings; the webhook secrets only in the API', () => {
    const bare = { ...dev, MESSAGING_ADAPTER: 'whatsapp-cloud' };
    expect(problems(() => parseEnv(apiEnvSchema, bare, 'api'))).toEqual([
      'WHATSAPP_API_KEY: required',
      'WHATSAPP_PHONE_NUMBER_ID: required',
      'WHATSAPP_WABA_ID: required',
      'WHATSAPP_APP_SECRET: required',
      'WHATSAPP_WEBHOOK_VERIFY_TOKEN: required',
    ]);
    expect(problems(() => parseEnv(workerEnvSchema, bare, 'worker'))).toEqual([
      'WHATSAPP_API_KEY: required',
      'WHATSAPP_PHONE_NUMBER_ID: required',
      'WHATSAPP_WABA_ID: required',
    ]);
    // In local and ci the fake values point it at the fake-provider server.
    expect(
      parseEnv(apiEnvSchema, { ...local, MESSAGING_ADAPTER: 'whatsapp-cloud', ...FAKES }, 'api')
        .WHATSAPP_GRAPH_URL,
    ).toBe(LOCAL_TEST_WHATSAPP_GRAPH_URL);
  });

  it('refuses the fake values and another Graph URL outside local and ci, without quoting values', () => {
    const found = problems(() => parseEnv(apiEnvSchema, { ...dev, ...WHATSAPP, ...FAKES }, 'api'));
    expect(found).toEqual([
      'WHATSAPP_API_KEY: APP_ENV=dev must not use the local fake WhatsApp settings',
      'WHATSAPP_PHONE_NUMBER_ID: APP_ENV=dev must not use the local fake WhatsApp settings',
      'WHATSAPP_WABA_ID: APP_ENV=dev must not use the local fake WhatsApp settings',
      'WHATSAPP_APP_SECRET: APP_ENV=dev must not use the local fake WhatsApp settings',
      'WHATSAPP_WEBHOOK_VERIFY_TOKEN: APP_ENV=dev must not use the local fake WhatsApp settings',
      'WHATSAPP_GRAPH_URL: APP_ENV=dev must use https://graph.facebook.com (leave it empty)',
    ]);
    const short = problems(() =>
      parseEnv(
        apiEnvSchema,
        {
          ...dev,
          ...WHATSAPP,
          WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'short-SECRET',
          WHATSAPP_WABA_ID: 'x',
        },
        'api',
      ),
    );
    expect(short).toEqual([
      'WHATSAPP_WABA_ID: must be a numeric WhatsApp id',
      'WHATSAPP_WEBHOOK_VERIFY_TOKEN: must be at least 32 characters',
    ]);
    expect([...found, ...short].join('\n')).not.toMatch(/short-SECRET|EAAG|local-fake/);
  });

  it('T-MSG-03: the alpha allow-list is E.164 numbers, and must be empty in pilot', () => {
    const list = problems(() =>
      parseEnv(
        apiEnvSchema,
        { ...local, MESSAGING_ALPHA_ALLOWLIST: '+919876543210, 98765 43210' },
        'api',
      ),
    );
    expect(list).toEqual([
      'MESSAGING_ALPHA_ALLOWLIST: entry 2 must be an E.164 number (+<country code><number>)',
    ]);
    expect(list.join('\n')).not.toContain('98765');
    const prod = { ...dev, ...WHATSAPP, APP_ENV: 'production', APP_STAGE: 'pilot' };
    for (const schema of [apiEnvSchema, workerEnvSchema]) {
      expect(problems(() => parseEnv(schema, prod, 'x'))).toEqual([
        'MESSAGING_ALPHA_ALLOWLIST: must be empty when APP_STAGE=pilot',
      ]);
      expect(parseEnv(schema, { ...prod, MESSAGING_ALPHA_ALLOWLIST: '' }, 'x').APP_STAGE).toBe(
        'pilot',
      );
    }
  });
});

describe('KYC adapter (access spec §8.1)', () => {
  const prod = {
    APP_ENV: 'production',
    APP_STAGE: 'pilot',
    DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full`,
    ...REAL_KEYS,
    ...STORAGE,
    ...WHATSAPP,
    MESSAGING_ALPHA_ALLOWLIST: '',
  };

  it('defaults to the stub in alpha; the worker does not read it', () => {
    expect(kycAdapterOf(parseEnv(apiEnvSchema, local, 'api'))).toBe('stub');
    expect(parseEnv(apiEnvSchema, { ...local, KYC_ADAPTER: 'stub' }, 'api').KYC_ADAPTER).toBe(
      'stub',
    );
    expect(ENV_KEYS.worker).not.toContain('KYC_ADAPTER');
    expect(problems(() => parseEnv(apiEnvSchema, { ...local, KYC_ADAPTER: 'x' }, 'api'))).toEqual([
      expect.stringMatching(/^KYC_ADAPTER: /),
    ]);
  });

  it('the stub refuses to load when APP_STAGE=pilot', () => {
    expect(problems(() => parseEnv(apiEnvSchema, { ...prod, KYC_ADAPTER: 'stub' }, 'api'))).toEqual(
      ['KYC_ADAPTER: must not be stub when APP_STAGE=pilot'],
    );
    // Empty in pilot: no adapter exists before Stage P, so the API refuses to start.
    const env = parseEnv(apiEnvSchema, prod, 'api');
    expect(() => kycAdapterOf(env)).toThrow(/APP_STAGE=pilot/);
  });
});

describe('network adapters (network spec §6.2)', () => {
  const prod = {
    APP_ENV: 'production',
    APP_STAGE: 'pilot',
    DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full`,
    ...REAL_KEYS,
    ...STORAGE,
    ...WHATSAPP,
    MESSAGING_ALPHA_ALLOWLIST: '',
  };

  it('default to fake and stub in alpha, in both processes', () => {
    expect(networkAdaptersOf(parseEnv(apiEnvSchema, local, 'api'))).toEqual({
      trainData: 'fake',
      routing: 'fake',
      ticketOcr: 'stub',
    });
    for (const name of ['TRAIN_DATA_ADAPTER', 'ROUTING_ADAPTER', 'TICKET_OCR_ADAPTER']) {
      expect(ENV_KEYS.api).toContain(name);
      expect(ENV_KEYS.worker).toContain(name);
    }
    expect(
      parseEnv(workerEnvSchema, { ...local, TRAIN_DATA_ADAPTER: 'sandbox' }, 'worker')
        .TRAIN_DATA_ADAPTER,
    ).toBe('sandbox');
    expect(
      problems(() => parseEnv(apiEnvSchema, { ...local, ROUTING_ADAPTER: 'x' }, 'api')),
    ).toEqual([expect.stringMatching(/^ROUTING_ADAPTER: /)]);
  });

  it('T-NET-12: fake and stub refuse to start when APP_STAGE=pilot', () => {
    expect(
      problems(() =>
        parseEnv(
          apiEnvSchema,
          {
            ...prod,
            TRAIN_DATA_ADAPTER: 'fake',
            ROUTING_ADAPTER: 'fake',
            TICKET_OCR_ADAPTER: 'stub',
          },
          'api',
        ),
      ),
    ).toEqual([
      'TRAIN_DATA_ADAPTER: must not be fake when APP_STAGE=pilot',
      'ROUTING_ADAPTER: must not be fake when APP_STAGE=pilot',
      'TICKET_OCR_ADAPTER: must not be stub when APP_STAGE=pilot',
    ]);
    // Empty in pilot means the fakes, which refuse: no live adapter exists before the vendor is chosen.
    const env = parseEnv(apiEnvSchema, prod, 'api');
    expect(() => networkAdaptersOf(env)).toThrow(/APP_STAGE=pilot/);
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

describe('payments (money spec §5.2; P5-03)', () => {
  const dev = {
    APP_ENV: 'dev',
    APP_STAGE: 'alpha',
    DATABASE_URL: `${REMOTE_DB}?sslmode=verify-full`,
    ...REAL_KEYS,
    ...STORAGE,
    ...WHATSAPP,
  };

  it('defaults to the fake adapter and the fixed fake settings in local and ci, in both processes', () => {
    expect(paymentSettingsOf(parseEnv(apiEnvSchema, local, 'api'))).toEqual({
      adapter: 'fake',
      baseUrl: 'http://127.0.0.1:4010/payments',
      apiKeyId: 'local-fake-payment-key-id',
      apiKeySecret: 'local-fake-payment-key-secret',
      returnBaseUrl: 'http://127.0.0.1:3001',
      webhookSecret: 'local-fake-payment-webhook-secret',
    });
    const worker = parseEnv(
      workerEnvSchema,
      { ...local, APP_ENV: 'ci', PAYMENT_ADAPTER: 'fake' },
      'worker',
    );
    expect(paymentSettingsOf(worker)).toMatchObject({ adapter: 'fake' });
    for (const name of [
      'PAYMENT_ADAPTER',
      'PAYMENT_BASE_URL',
      'PAYMENT_API_KEY_ID',
      'PAYMENT_API_KEY_SECRET',
      'PAYMENT_RETURN_BASE_URL',
    ]) {
      expect(ENV_KEYS.api).toContain(name);
      expect(ENV_KEYS.worker).toContain(name);
    }
    // The webhook secret is the HTTP process's only.
    expect(ENV_KEYS.api).toContain('PAYMENT_WEBHOOK_SECRET');
    expect(ENV_KEYS.worker).not.toContain('PAYMENT_WEBHOOK_SECRET');
  });

  it('refuses the fake adapter and the fake settings outside local and ci', () => {
    for (const schema of [apiEnvSchema, workerEnvSchema]) {
      expect(problems(() => parseEnv(schema, { ...dev, PAYMENT_ADAPTER: 'fake' }, 'x'))).toContain(
        'PAYMENT_ADAPTER: APP_ENV=dev must not use fake (the payment fake runs in local and ci only)',
      );
      expect(
        problems(() =>
          parseEnv(
            schema,
            { ...dev, PAYMENT_API_KEY_SECRET: 'local-fake-payment-key-secret' },
            'x',
          ),
        ),
      ).toEqual([
        'PAYMENT_API_KEY_SECRET: APP_ENV=dev must not use the local fake payment settings',
      ]);
    }
    expect(
      problems(() => parseEnv(apiEnvSchema, { ...local, PAYMENT_ADAPTER: 'razorpay' }, 'api')),
    ).toEqual([expect.stringMatching(/^PAYMENT_ADAPTER: /)]);
    expect(
      problems(() => parseEnv(apiEnvSchema, { ...local, PAYMENT_BASE_URL: 'ftp://x' }, 'api')),
    ).toEqual(['PAYMENT_BASE_URL: must be an http(s) URL without a query']);
  });

  it('empty outside local and ci = no payment provider configured (P5-03 decision for review)', () => {
    expect(paymentSettingsOf(parseEnv(apiEnvSchema, dev, 'api'))).toEqual({ adapter: 'none' });
  });
});

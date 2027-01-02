// Environment variables (TRD §6): one Zod schema per process, validated at startup; the process refuses
// to start on a missing or invalid value. `.env.example` lists every name read here (test: env.test.ts).
//
// Error messages name the variable and the rule, never the value: values include database passwords.
import { z } from 'zod';
import {
  LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY,
  LOCAL_TEST_JWT_ACTIVE_KID,
  LOCAL_TEST_JWT_SIGNING_KEYS,
  LOCAL_TEST_KEY_MATERIAL,
  isValidPepper,
  parseBlindIndexKeys,
  parseEd25519SigningKey,
  parseJwtSigningKeys,
  parseLocalKeks,
} from './crypto.js';
import {
  LOCAL_TEST_WHATSAPP_API_KEY,
  LOCAL_TEST_WHATSAPP_APP_SECRET,
  LOCAL_TEST_WHATSAPP_GRAPH_URL,
  LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID,
  LOCAL_TEST_WHATSAPP_WABA_ID,
  LOCAL_TEST_WHATSAPP_WEBHOOK_VERIFY_TOKEN,
  MESSAGING_ADAPTERS,
  type MessagingAdapterName,
  WHATSAPP_GRAPH_URL_DEFAULT,
  parseAlphaAllowList,
} from './messaging.js';
import {
  LOCAL_TEST_PAYMENT_API_KEY_ID,
  LOCAL_TEST_PAYMENT_API_KEY_SECRET,
  LOCAL_TEST_PAYMENT_BASE_URL,
  LOCAL_TEST_PAYMENT_RETURN_BASE_URL,
  LOCAL_TEST_PAYMENT_WEBHOOK_SECRET,
  PAYMENT_ADAPTERS,
  type PaymentAdapter,
} from './money.js';

/** Where the process runs (architecture §14.2). */
export const APP_ENVS = ['local', 'dev', 'ci', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

/**
 * `alpha`: fakes and sandboxes only, messages to allow-listed staff numbers, SIMULATION banner (§14.4).
 * `pilot`: production only, after the pilot readiness gate (Plan P11).
 */
export const APP_STAGES = ['alpha', 'pilot'] as const;
export type AppStage = (typeof APP_STAGES)[number];

/** Environments whose database runs on this machine (Docker or Testcontainers). */
const LOCAL_DB_ENVS: readonly AppEnv[] = ['local', 'ci'];
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const port = z.coerce.number().int().min(1).max(65_535);
const poolSize = z.coerce.number().int().min(1).max(50);

function isPostgresUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'postgresql:' || protocol === 'postgres:';
  } catch {
    return false;
  }
}

const postgresUrl = z.string().refine(isPostgresUrl, 'must be a postgresql:// URL');

const stage = {
  APP_ENV: z.enum(APP_ENVS),
  APP_STAGE: z.enum(APP_STAGES),
};

function database(poolDefault: number) {
  return {
    DATABASE_URL: postgresUrl,
    /** Migrations only (Prisma, P1-05). Falls back to DATABASE_URL when unset. */
    DIRECT_URL: postgresUrl.optional(),
    /** Prisma pool size per process (spike report §4b rule 1). */
    DB_POOL_MAX: poolSize.default(poolDefault),
    /** Connections one database role may hold through the session pooler (15 on Supabase Nano). */
    DB_ROLE_CONNECTION_BUDGET: z.coerce.number().int().min(1).max(500).default(15),
  };
}

/**
 * Kernel crypto keys (platform spec §7.1). Required in every environment: in local and ci `.env.example`
 * provides fixed test keys, which are refused anywhere else.
 */
const crypto = {
  /** `"<version>:<base64 32 bytes>,…"`; the highest version wraps new data keys, older ones still unwrap. */
  CRYPTO_LOCAL_KEKS: z.string().superRefine((value, ctx) => {
    const parsed = parseLocalKeks(value);
    if ('problems' in parsed)
      for (const message of parsed.problems) ctx.addIssue({ code: 'custom', message });
  }),
  /** `"PHONE:<base64>,EMAIL:<base64>,…"`, one key per blind-index kind. */
  BLIND_INDEX_KEYS: z.string().superRefine((value, ctx) => {
    const parsed = parseBlindIndexKeys(value);
    if ('problems' in parsed)
      for (const message of parsed.problems) ctx.addIssue({ code: 'custom', message });
  }),
  /** HMAC key for OTP hashes; base64, at least 32 bytes. */
  OTP_PEPPER: z.string().refine(isValidPepper, 'must be base64 of at least 32 bytes'),
};

function checkCryptoKeys(
  env: StageFields & { CRYPTO_LOCAL_KEKS: string; BLIND_INDEX_KEYS: string; OTP_PEPPER: string },
  ctx: z.core.$RefinementCtx,
): void {
  if (LOCAL_DB_ENVS.includes(env.APP_ENV)) return;
  for (const key of ['CRYPTO_LOCAL_KEKS', 'BLIND_INDEX_KEYS', 'OTP_PEPPER'] as const) {
    const value = env[key];
    if (typeof value === 'string' && LOCAL_TEST_KEY_MATERIAL.some((m) => value.includes(m))) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `APP_ENV=${env.APP_ENV} must not use the published local test keys`,
      });
    }
  }
}

/**
 * Session tokens (access spec §5.1; architecture §8.1, §10.2): the Ed25519 keys that sign access JWTs. HTTP
 * process only. Required outside local and ci; there, empty means the published local test key
 * (`LOCAL_TEST_JWT_SIGNING_KEYS`), which is refused anywhere else.
 */
const jwt = {
  /** JSON array of Ed25519 private JWKs, each with a `kid`. */
  JWT_SIGNING_KEYS: z
    .string()
    .superRefine((value, ctx) => {
      const parsed = parseJwtSigningKeys(value);
      if ('problems' in parsed)
        for (const message of parsed.problems) ctx.addIssue({ code: 'custom', message });
    })
    .optional(),
  /** The `kid` that signs new tokens; must be one of JWT_SIGNING_KEYS. */
  JWT_ACTIVE_KID: z.string().optional(),
};

function checkJwt(
  env: StageFields & {
    JWT_SIGNING_KEYS?: string | undefined;
    JWT_ACTIVE_KID?: string | undefined;
  },
  ctx: z.core.$RefinementCtx,
): void {
  const local = LOCAL_DB_ENVS.includes(env.APP_ENV);
  if (env.JWT_SIGNING_KEYS === undefined) {
    if (!local) {
      ctx.addIssue({ code: 'custom', path: ['JWT_SIGNING_KEYS'], message: 'required' });
      if (env.JWT_ACTIVE_KID === undefined) {
        ctx.addIssue({ code: 'custom', path: ['JWT_ACTIVE_KID'], message: 'required' });
      }
    } else if (env.JWT_ACTIVE_KID !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_ACTIVE_KID'],
        message: 'set only together with JWT_SIGNING_KEYS',
      });
    }
    return;
  }
  const parsed = parseJwtSigningKeys(env.JWT_SIGNING_KEYS);
  if ('problems' in parsed) return; // already reported on the field
  if (env.JWT_ACTIVE_KID === undefined) {
    ctx.addIssue({ code: 'custom', path: ['JWT_ACTIVE_KID'], message: 'required' });
  } else if (!parsed.keys.some((k) => k.kid === env.JWT_ACTIVE_KID)) {
    ctx.addIssue({
      code: 'custom',
      path: ['JWT_ACTIVE_KID'],
      message: 'must be the kid of one of JWT_SIGNING_KEYS',
    });
  }
  if (!local && parsed.keys.some((k) => LOCAL_TEST_KEY_MATERIAL.includes(k.d))) {
    ctx.addIssue({
      code: 'custom',
      path: ['JWT_SIGNING_KEYS'],
      message: `APP_ENV=${env.APP_ENV} must not use the published local test keys`,
    });
  }
}

/**
 * The signing keys a process uses: JWT_SIGNING_KEYS and JWT_ACTIVE_KID, or the published local test key in
 * local and ci when they are empty. Call after the env check passed.
 */
export function jwtSigningKeysOf(env: {
  readonly APP_ENV: AppEnv;
  readonly JWT_SIGNING_KEYS?: string | undefined;
  readonly JWT_ACTIVE_KID?: string | undefined;
}): { readonly keys: string; readonly activeKid: string } {
  if (env.JWT_SIGNING_KEYS !== undefined && env.JWT_ACTIVE_KID !== undefined) {
    return { keys: env.JWT_SIGNING_KEYS, activeKid: env.JWT_ACTIVE_KID };
  }
  if (LOCAL_DB_ENVS.includes(env.APP_ENV)) {
    return { keys: LOCAL_TEST_JWT_SIGNING_KEYS, activeKid: LOCAL_TEST_JWT_ACTIVE_KID };
  }
  throw new Error('JWT_SIGNING_KEYS and JWT_ACTIVE_KID are required outside local and ci');
}

/**
 * Client address behind proxies (architecture §9.4, §14.2a): the number of reverse-proxy hops in front of the
 * API whose `X-Forwarded-For` entries are trusted (Express `trust proxy`). 0 = the socket address (no proxy).
 */
const network = {
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
};

/**
 * Object storage (platform spec §8): Supabase Storage in the interim. Optional in local and ci, where files
 * are then unavailable and the integration test T-FILE-01 is skipped; required everywhere else.
 */
const BUCKET = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, 'must be a lowercase bucket name (a-z, 0-9, -)');

const storage = {
  /** Supabase project URL, e.g. https://<project>.supabase.co. */
  SUPABASE_URL: z
    .string()
    .refine((value) => {
      try {
        return new URL(value).protocol === 'https:';
      } catch {
        return false;
      }
    }, 'must be an https:// URL')
    .optional(),
  /** Supabase secret API key (`sb_secret_…`). Server only: never sent to a browser or logged. */
  SUPABASE_SECRET_KEY: z.string().min(20, 'must be a Supabase secret key').optional(),
  STORAGE_BUCKET_EVIDENCE: BUCKET.default('evidence'),
  STORAGE_BUCKET_REPLICA: BUCKET.default('evidence-replica'),
};

/**
 * Observability (platform spec §9). Sentry is off when SENTRY_DSN is empty; the release is the git SHA the
 * deploy sets. Log level: JSON lines on stdout (pino).
 */
export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const observability = {
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** Sentry project DSN; empty = error reporting off (local, ci). */
  SENTRY_DSN: z
    .string()
    .refine((value) => {
      try {
        return new URL(value).protocol === 'https:';
      } catch {
        return false;
      }
    }, 'must be an https:// DSN')
    .optional(),
  /** Git SHA of the running build, set by the deploy (Sentry `release`). */
  SENTRY_RELEASE: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/, 'must be a git commit SHA')
    .optional(),
  /**
   * Set by Render on every deploy (interim hosting, architecture §14.2a): the commit being run. The Sentry
   * release when SENTRY_RELEASE is empty, so every error on Render names its deploy.
   */
  RENDER_GIT_COMMIT: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/, 'must be a git commit SHA')
    .optional(),
};

function checkStorage(
  env: StageFields & {
    SUPABASE_URL?: string | undefined;
    SUPABASE_SECRET_KEY?: string | undefined;
    STORAGE_BUCKET_EVIDENCE: string;
    STORAGE_BUCKET_REPLICA: string;
  },
  ctx: z.core.$RefinementCtx,
): void {
  const local = LOCAL_DB_ENVS.includes(env.APP_ENV);
  for (const key of ['SUPABASE_URL', 'SUPABASE_SECRET_KEY'] as const) {
    if (env[key] !== undefined) continue;
    const other = key === 'SUPABASE_URL' ? 'SUPABASE_SECRET_KEY' : 'SUPABASE_URL';
    // In local and ci both may be absent (no storage); one without the other is always a mistake.
    if (!local || env[other] !== undefined)
      ctx.addIssue({ code: 'custom', path: [key], message: 'required' });
  }
  if (env.STORAGE_BUCKET_EVIDENCE === env.STORAGE_BUCKET_REPLICA) {
    ctx.addIssue({
      code: 'custom',
      path: ['STORAGE_BUCKET_REPLICA'],
      message: 'must differ from STORAGE_BUCKET_EVIDENCE (the replica is the only copy of record)',
    });
  }
}

/**
 * Messaging (platform spec §14.12): the adapter and its WhatsApp Cloud API settings, in both processes. In
 * local and ci `.env.example` gives fixed fake values (pointing at the fake-provider server), which are
 * refused anywhere else.
 */
const WHATSAPP_ID = z.string().regex(/^\d{5,30}$/, 'must be a numeric WhatsApp id');

const messaging = {
  /** `console` (local and ci only; their default) or `whatsapp-cloud` (required everywhere else). */
  MESSAGING_ADAPTER: z.enum(MESSAGING_ADAPTERS).optional(),
  /** System-user permanent access token (decision record §5). Required with whatsapp-cloud. */
  WHATSAPP_API_KEY: z.string().min(16, 'must be a WhatsApp access token').optional(),
  WHATSAPP_PHONE_NUMBER_ID: WHATSAPP_ID.optional(),
  /** Not used for sending; kept for template management (decision record §5). */
  WHATSAPP_WABA_ID: WHATSAPP_ID.optional(),
  /** Graph API base URL; local and ci point it at the fake-provider server. */
  WHATSAPP_GRAPH_URL: z
    .string()
    .refine((value) => {
      try {
        const url = new URL(value);
        return (url.protocol === 'https:' || url.protocol === 'http:') && !url.search;
      } catch {
        return false;
      }
    }, 'must be an http(s) URL without a query')
    .default(WHATSAPP_GRAPH_URL_DEFAULT),
  /** Comma-separated E.164 staff numbers: in alpha, messages go only to these (§14.5). Empty in pilot. */
  MESSAGING_ALPHA_ALLOWLIST: z
    .string()
    .superRefine((value, ctx) => {
      const parsed = parseAlphaAllowList(value);
      if ('problems' in parsed)
        for (const message of parsed.problems) ctx.addIssue({ code: 'custom', message });
    })
    .optional(),
};

/** The delivery-report webhook's secrets (platform spec §14.8): HTTP process only. */
const messagingWebhook = {
  /** Meta app secret: HMAC key of `X-Hub-Signature-256`. Required with whatsapp-cloud. */
  WHATSAPP_APP_SECRET: z.string().min(16, 'must be the Meta app secret').optional(),
  /** Subscription handshake token. Required with whatsapp-cloud. */
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: z.string().min(32, 'must be at least 32 characters').optional(),
};

const LOCAL_TEST_WHATSAPP: Readonly<Record<string, string>> = {
  WHATSAPP_API_KEY: LOCAL_TEST_WHATSAPP_API_KEY,
  WHATSAPP_PHONE_NUMBER_ID: LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_WABA_ID: LOCAL_TEST_WHATSAPP_WABA_ID,
  WHATSAPP_APP_SECRET: LOCAL_TEST_WHATSAPP_APP_SECRET,
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: LOCAL_TEST_WHATSAPP_WEBHOOK_VERIFY_TOKEN,
  WHATSAPP_GRAPH_URL: LOCAL_TEST_WHATSAPP_GRAPH_URL,
};

type MessagingFields = StageFields & {
  MESSAGING_ADAPTER?: MessagingAdapterName | undefined;
  WHATSAPP_API_KEY?: string | undefined;
  WHATSAPP_PHONE_NUMBER_ID?: string | undefined;
  WHATSAPP_WABA_ID?: string | undefined;
  WHATSAPP_GRAPH_URL: string;
  MESSAGING_ALPHA_ALLOWLIST?: string | undefined;
  WHATSAPP_APP_SECRET?: string | undefined;
  WHATSAPP_WEBHOOK_VERIFY_TOKEN?: string | undefined;
};

/** The adapter a process runs: MESSAGING_ADAPTER, or `console` in local and ci when it is empty. */
export function messagingAdapterOf(env: {
  readonly APP_ENV: AppEnv;
  readonly MESSAGING_ADAPTER?: MessagingAdapterName | undefined;
}): MessagingAdapterName {
  if (env.MESSAGING_ADAPTER !== undefined) return env.MESSAGING_ADAPTER;
  if (LOCAL_DB_ENVS.includes(env.APP_ENV)) return 'console';
  throw new Error('MESSAGING_ADAPTER is required outside local and ci');
}

function checkMessaging(
  env: MessagingFields,
  ctx: z.core.$RefinementCtx,
  webhookKeys: readonly ('WHATSAPP_APP_SECRET' | 'WHATSAPP_WEBHOOK_VERIFY_TOKEN')[],
): void {
  const local = LOCAL_DB_ENVS.includes(env.APP_ENV);
  if (!local && env.MESSAGING_ADAPTER === undefined) {
    ctx.addIssue({ code: 'custom', path: ['MESSAGING_ADAPTER'], message: 'required' });
  }
  if (!local && env.MESSAGING_ADAPTER === 'console') {
    ctx.addIssue({
      code: 'custom',
      path: ['MESSAGING_ADAPTER'],
      message: `APP_ENV=${env.APP_ENV} must use whatsapp-cloud (console is for local and ci only)`,
    });
  }
  if (env.MESSAGING_ADAPTER === 'whatsapp-cloud') {
    for (const key of [
      'WHATSAPP_API_KEY',
      'WHATSAPP_PHONE_NUMBER_ID',
      'WHATSAPP_WABA_ID',
      ...webhookKeys,
    ] as const) {
      if (env[key] === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'required with MESSAGING_ADAPTER=whatsapp-cloud',
        });
      }
    }
  }
  if (!local) {
    for (const [key, fake] of Object.entries(LOCAL_TEST_WHATSAPP)) {
      if (key === 'WHATSAPP_GRAPH_URL') continue;
      if ((env as unknown as Record<string, unknown>)[key] === fake) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `APP_ENV=${env.APP_ENV} must not use the local fake WhatsApp settings`,
        });
      }
    }
    if (env.WHATSAPP_GRAPH_URL !== WHATSAPP_GRAPH_URL_DEFAULT) {
      ctx.addIssue({
        code: 'custom',
        path: ['WHATSAPP_GRAPH_URL'],
        message: `APP_ENV=${env.APP_ENV} must use ${WHATSAPP_GRAPH_URL_DEFAULT} (leave it empty)`,
      });
    }
  }
  // A leftover list must never silence production (platform spec §14.5).
  if (env.APP_STAGE === 'pilot' && env.MESSAGING_ALPHA_ALLOWLIST !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['MESSAGING_ALPHA_ALLOWLIST'],
      message: 'must be empty when APP_STAGE=pilot',
    });
  }
}

/**
 * Evidence export signing key (custody spec §9.6, OP-13; platform spec §7.1; P6-06): one Ed25519 private JWK with a
 * `kid`, used by the kernel signing port's local adapter to sign evidence-export manifests. HTTP process only (the export
 * route). Required outside local and ci; there, empty means the published local test key
 * (`LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY`), which is refused anywhere else. A managed key service replaces the local
 * adapter later behind the same port.
 */
const evidenceExport = {
  EVIDENCE_EXPORT_SIGNING_KEY: z
    .string()
    .superRefine((value, ctx) => {
      const parsed = parseEd25519SigningKey(value);
      if ('problems' in parsed)
        for (const message of parsed.problems) ctx.addIssue({ code: 'custom', message });
    })
    .optional(),
};

function checkEvidenceExport(
  env: StageFields & { EVIDENCE_EXPORT_SIGNING_KEY?: string | undefined },
  ctx: z.core.$RefinementCtx,
): void {
  if (LOCAL_DB_ENVS.includes(env.APP_ENV)) return;
  if (env.EVIDENCE_EXPORT_SIGNING_KEY === undefined) {
    ctx.addIssue({ code: 'custom', path: ['EVIDENCE_EXPORT_SIGNING_KEY'], message: 'required' });
    return;
  }
  const parsed = parseEd25519SigningKey(env.EVIDENCE_EXPORT_SIGNING_KEY);
  if ('key' in parsed && LOCAL_TEST_KEY_MATERIAL.includes(parsed.key.d)) {
    ctx.addIssue({
      code: 'custom',
      path: ['EVIDENCE_EXPORT_SIGNING_KEY'],
      message: `APP_ENV=${env.APP_ENV} must not use the published local test keys`,
    });
  }
}

/**
 * The evidence-export signing key a process uses: EVIDENCE_EXPORT_SIGNING_KEY, or the published local test key in local
 * and ci when it is empty. Call after the env check passed.
 */
export function evidenceExportSigningKeyOf(env: {
  readonly APP_ENV: AppEnv;
  readonly EVIDENCE_EXPORT_SIGNING_KEY?: string | undefined;
}): string {
  if (env.EVIDENCE_EXPORT_SIGNING_KEY !== undefined) return env.EVIDENCE_EXPORT_SIGNING_KEY;
  if (LOCAL_DB_ENVS.includes(env.APP_ENV)) return LOCAL_TEST_EVIDENCE_EXPORT_SIGNING_KEY;
  throw new Error('EVIDENCE_EXPORT_SIGNING_KEY is required outside local and ci');
}

/**
 * Payments (money spec §5.2; OP-1): the payment adapter and its settings, in both processes (the API starts
 * checkouts and receives webhooks; the worker applies provider status). `fake` is the only adapter until the payment
 * vendor is chosen; it talks to apps/fake-providers and is refused outside local and ci. In local and ci empty values
 * mean the fake and the fixed fake settings. Outside local and ci an empty PAYMENT_ADAPTER means "no payment provider
 * configured": every provider call answers TIMEOUT (unknown) and the webhook route answers 404, so no money can move
 * (P5-03 decision for review: the spec asks for "required", which no environment but local and ci could meet before
 * the vendor adapter exists). The vendor adapter task adds its name to PAYMENT_ADAPTERS and makes it required.
 */
const HTTP_URL = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.search && !url.hash;
  } catch {
    return false;
  }
}, 'must be an http(s) URL without a query');

/** An http(s) origin without a path. */
const WEB_ORIGIN = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') && url.pathname === '/' && !url.search
    );
  } catch {
    return false;
  }
}, 'must be an http(s) origin without a path');

const payments = {
  /** `fake` (local and ci only; their default) or, once chosen, the vendor's adapter. */
  PAYMENT_ADAPTER: z.enum(PAYMENT_ADAPTERS).optional(),
  /** The provider API base URL; local and ci point it at the fake-provider server. */
  PAYMENT_BASE_URL: HTTP_URL.optional(),
  PAYMENT_API_KEY_ID: z.string().min(8, 'must be a payment API key id').optional(),
  PAYMENT_API_KEY_SECRET: z.string().min(16, 'must be a payment API key secret').optional(),
  /** Web origin the hosted checkout returns the browser to (money spec §6.1 step 7). */
  PAYMENT_RETURN_BASE_URL: WEB_ORIGIN.optional(),
};

/** The payment webhook's HMAC secret (money spec §5.3, §5.5): HTTP process only. */
const paymentsWebhook = {
  PAYMENT_WEBHOOK_SECRET: z.string().min(16, 'must be the payment webhook secret').optional(),
};

const LOCAL_TEST_PAYMENT: Readonly<Record<string, string>> = {
  PAYMENT_BASE_URL: LOCAL_TEST_PAYMENT_BASE_URL,
  PAYMENT_API_KEY_ID: LOCAL_TEST_PAYMENT_API_KEY_ID,
  PAYMENT_API_KEY_SECRET: LOCAL_TEST_PAYMENT_API_KEY_SECRET,
  PAYMENT_WEBHOOK_SECRET: LOCAL_TEST_PAYMENT_WEBHOOK_SECRET,
};

type PaymentFields = StageFields & {
  PAYMENT_ADAPTER?: PaymentAdapter | undefined;
  PAYMENT_BASE_URL?: string | undefined;
  PAYMENT_API_KEY_ID?: string | undefined;
  PAYMENT_API_KEY_SECRET?: string | undefined;
  PAYMENT_RETURN_BASE_URL?: string | undefined;
  PAYMENT_WEBHOOK_SECRET?: string | undefined;
};

/** The settings a process's payment port is built from (`paymentSettingsOf`). */
export type PaymentSettings =
  | { readonly adapter: 'none' }
  | {
      readonly adapter: PaymentAdapter;
      readonly baseUrl: string;
      readonly apiKeyId: string;
      readonly apiKeySecret: string;
      readonly returnBaseUrl: string;
      /** HTTP process only. */
      readonly webhookSecret?: string;
    };

/**
 * The payment adapter a process runs and its settings: PAYMENT_ADAPTER, or `fake` with the fixed fake settings in
 * local and ci when it is empty; `none` (no provider configured) elsewhere when it is empty. Call after the env check.
 */
export function paymentSettingsOf(env: Readonly<PaymentFields>): PaymentSettings {
  const local = LOCAL_DB_ENVS.includes(env.APP_ENV);
  const adapter = env.PAYMENT_ADAPTER ?? (local ? 'fake' : undefined);
  if (adapter === undefined) return { adapter: 'none' };
  const pick = (value: string | undefined, fake: string, key: string): string => {
    if (value !== undefined) return value;
    if (local) return fake;
    throw new Error(`${key} is required with PAYMENT_ADAPTER=${adapter}`);
  };
  const webhookSecret =
    env.PAYMENT_WEBHOOK_SECRET ?? (local ? LOCAL_TEST_PAYMENT_WEBHOOK_SECRET : undefined);
  return {
    adapter,
    baseUrl: pick(env.PAYMENT_BASE_URL, LOCAL_TEST_PAYMENT_BASE_URL, 'PAYMENT_BASE_URL'),
    apiKeyId: pick(env.PAYMENT_API_KEY_ID, LOCAL_TEST_PAYMENT_API_KEY_ID, 'PAYMENT_API_KEY_ID'),
    apiKeySecret: pick(
      env.PAYMENT_API_KEY_SECRET,
      LOCAL_TEST_PAYMENT_API_KEY_SECRET,
      'PAYMENT_API_KEY_SECRET',
    ),
    returnBaseUrl: pick(
      env.PAYMENT_RETURN_BASE_URL,
      LOCAL_TEST_PAYMENT_RETURN_BASE_URL,
      'PAYMENT_RETURN_BASE_URL',
    ),
    ...(webhookSecret === undefined ? {} : { webhookSecret }),
  };
}

function checkPayments(
  env: PaymentFields,
  ctx: z.core.$RefinementCtx,
  webhookKeys: readonly 'PAYMENT_WEBHOOK_SECRET'[],
): void {
  if (LOCAL_DB_ENVS.includes(env.APP_ENV)) return;
  if (env.PAYMENT_ADAPTER === 'fake') {
    ctx.addIssue({
      code: 'custom',
      path: ['PAYMENT_ADAPTER'],
      message: `APP_ENV=${env.APP_ENV} must not use fake (the payment fake runs in local and ci only)`,
    });
  }
  if (env.PAYMENT_ADAPTER !== undefined) {
    for (const key of [
      'PAYMENT_BASE_URL',
      'PAYMENT_API_KEY_ID',
      'PAYMENT_API_KEY_SECRET',
      'PAYMENT_RETURN_BASE_URL',
      ...webhookKeys,
    ] as const) {
      if (env[key] === undefined) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'required with PAYMENT_ADAPTER' });
      }
    }
  }
  for (const [key, fake] of Object.entries(LOCAL_TEST_PAYMENT)) {
    if ((env as unknown as Record<string, unknown>)[key] === fake) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `APP_ENV=${env.APP_ENV} must not use the local fake payment settings`,
      });
    }
  }
}

/**
 * KYC provider adapters (access spec §8.1; arch §8.12). Only the Stage A stub exists; the real adapter is built
 * before Stage P (access spec OP-17) and joins this list then.
 */
export const KYC_ADAPTERS = ['stub'] as const;
export type KycAdapterName = (typeof KYC_ADAPTERS)[number];

/** HTTP process only: the KYC routes and the result live there (access spec §8). */
const kyc = {
  /** `stub` (Stage A; the default in alpha). Refused when APP_STAGE=pilot (access spec §8.1). */
  KYC_ADAPTER: z.enum(KYC_ADAPTERS).optional(),
};

/**
 * The KYC adapter the API runs: KYC_ADAPTER, or `stub` in alpha when it is empty. In pilot no adapter exists yet
 * (the stub refuses to load there), so the API refuses to start.
 */
export function kycAdapterOf(env: {
  readonly APP_STAGE: AppStage;
  readonly KYC_ADAPTER?: KycAdapterName | undefined;
}): KycAdapterName {
  // Only the stub exists, and it is alpha-only: pilot has no adapter to run until OP-17 adds the real one.
  if (env.APP_STAGE === 'pilot') {
    throw new Error(
      'KYC_ADAPTER: the stub KYC adapter refuses to load when APP_STAGE=pilot, and the real adapter is built ' +
        'before Stage P (access spec §8.1, OP-17)',
    );
  }
  return env.KYC_ADAPTER ?? 'stub';
}

function checkKyc(
  env: StageFields & { KYC_ADAPTER?: KycAdapterName | undefined },
  ctx: z.core.$RefinementCtx,
): void {
  if (env.APP_STAGE === 'pilot' && env.KYC_ADAPTER === 'stub') {
    ctx.addIssue({
      code: 'custom',
      path: ['KYC_ADAPTER'],
      message: 'must not be stub when APP_STAGE=pilot',
    });
  }
}

/**
 * Train-data and routing adapters (network spec §6.2; INT-06, INT-07): `fake` (in-process fixtures) or the
 * `sandbox` slot, which stays empty until the vendor is chosen (OQ-19, network OP-23): selecting it refuses
 * startup. The real adapters join these lists then.
 */
export const TRAIN_DATA_ADAPTERS = ['fake', 'sandbox'] as const;
export type TrainDataAdapterName = (typeof TRAIN_DATA_ADAPTERS)[number];
export const ROUTING_ADAPTERS = ['fake', 'sandbox'] as const;
export type RoutingAdapterName = (typeof ROUTING_ADAPTERS)[number];
/** Ticket OCR adapter (network spec §6.2; INT-09): `stub` (every ticket to manual review) or the `sandbox` slot. */
export const TICKET_OCR_ADAPTERS = ['stub', 'sandbox'] as const;
export type TicketOcrAdapterName = (typeof TICKET_OCR_ADAPTERS)[number];

const providerKey = z.string().min(8, 'must be a provider API key');

/** Both processes: the API (schedule prefill, route distance) and the worker (`network.train-status`, OCR). */
const networkProviders = {
  /** `fake` (the default when empty) or `sandbox` (not built until the vendor is chosen). Refused in pilot. */
  TRAIN_DATA_ADAPTER: z.enum(TRAIN_DATA_ADAPTERS).optional(),
  /** `fake` (the default when empty) or `sandbox` (not built until the vendor is chosen). Refused in pilot. */
  ROUTING_ADAPTER: z.enum(ROUTING_ADAPTERS).optional(),
  /** `stub` (the default when empty: manual ticket review) or `sandbox` (after the vendor). Refused in pilot. */
  TICKET_OCR_ADAPTER: z.enum(TICKET_OCR_ADAPTERS).optional(),
  /**
   * Vendor credentials, for the sandbox and live adapters only. Registered with the stage guard: until the vendor
   * fixes how a sandbox key is told from a live one, any key set counts as live, so all stay empty in alpha.
   */
  TRAIN_DATA_API_KEY: providerKey.optional(),
  ROUTING_API_KEY: providerKey.optional(),
  TICKET_OCR_API_KEY: providerKey.optional(),
};

type NetworkProviderFields = StageFields & {
  TRAIN_DATA_ADAPTER?: TrainDataAdapterName | undefined;
  ROUTING_ADAPTER?: RoutingAdapterName | undefined;
  TICKET_OCR_ADAPTER?: TicketOcrAdapterName | undefined;
};

/**
 * The network adapters a process runs: each variable, or `fake` / `stub` when it is empty. Throws when APP_STAGE =
 * pilot, where the fakes and the stub refuse to start (network spec §6.2) and no live adapter exists yet.
 */
export function networkAdaptersOf(env: Readonly<NetworkProviderFields>): {
  readonly trainData: TrainDataAdapterName;
  readonly routing: RoutingAdapterName;
  readonly ticketOcr: TicketOcrAdapterName;
} {
  const chosen = {
    trainData: env.TRAIN_DATA_ADAPTER ?? 'fake',
    routing: env.ROUTING_ADAPTER ?? 'fake',
    ticketOcr: env.TICKET_OCR_ADAPTER ?? 'stub',
  } as const;
  if (env.APP_STAGE === 'pilot') {
    const refused = Object.entries(chosen)
      .filter(([, name]) => name === 'fake' || name === 'stub')
      .map(([port, name]) => `${port}=${name}`);
    if (refused.length > 0) {
      throw new Error(
        `network adapters ${refused.join(', ')} refuse to start when APP_STAGE=pilot (network spec §6.2)`,
      );
    }
  }
  return chosen;
}

function checkNetworkProviders(env: NetworkProviderFields, ctx: z.core.$RefinementCtx): void {
  if (env.APP_STAGE !== 'pilot') return;
  for (const [key, fake] of [
    ['TRAIN_DATA_ADAPTER', 'fake'],
    ['ROUTING_ADAPTER', 'fake'],
    ['TICKET_OCR_ADAPTER', 'stub'],
  ] as const) {
    if (env[key] === fake) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `must not be ${fake} when APP_STAGE=pilot`,
      });
    }
  }
}

interface StageFields {
  APP_ENV: AppEnv;
  APP_STAGE: AppStage;
}

function checkStage(env: StageFields, ctx: z.core.$RefinementCtx): void {
  if (env.APP_STAGE === 'pilot' && env.APP_ENV !== 'production') {
    ctx.addIssue({
      code: 'custom',
      path: ['APP_STAGE'],
      message: 'pilot is allowed only when APP_ENV=production',
    });
  }
}

function checkDatabaseUrls(
  env: StageFields & {
    DATABASE_URL: string;
    DIRECT_URL?: string | undefined;
    WORKER_DATABASE_URL?: string | undefined;
  },
  ctx: z.core.$RefinementCtx,
): void {
  const local = LOCAL_DB_ENVS.includes(env.APP_ENV);
  for (const key of ['DATABASE_URL', 'DIRECT_URL', 'WORKER_DATABASE_URL'] as const) {
    const value = env[key];
    // Zod still runs object rules after a field failed; a malformed URL is already reported.
    if (value === undefined || !isPostgresUrl(value)) continue;
    const url = new URL(value);
    if (local && !LOCAL_HOSTS.has(url.hostname)) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `APP_ENV=${env.APP_ENV} must use a database on this machine (localhost or 127.0.0.1)`,
      });
    }
    if (!local && url.searchParams.get('sslmode') !== 'verify-full') {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `APP_ENV=${env.APP_ENV} needs sslmode=verify-full (TLS with the certificate checked)`,
      });
    }
  }
}

/** Where the web app's same-origin `/api/v1/*` proxy forwards (architecture §9.4). Origin only. */
const API_ORIGIN = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') && url.pathname === '/' && !url.search
    );
  } catch {
    return false;
  }
}, 'must be an http(s) origin without a path, e.g. https://api.example.com');

/** A bare host name: no scheme, port or path. */
const HOST_NAME = z
  .string()
  .regex(
    /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/,
    'must be a lowercase host name',
  );

/** The API in local and ci when API_ORIGIN is empty: `pnpm dev` and the CI smoke run it on port 3000. */
export const LOCAL_API_ORIGIN = 'http://127.0.0.1:3000';

/**
 * Web app (server side). The SIMULATION banner reads APP_STAGE (§14.4); the proxy reads API_ORIGIN and
 * ADMIN_HOST (architecture §9.4: admin routes are served only on the admin host).
 */
export const webEnvSchema = z
  .object({
    ...stage,
    /** Where `/api/v1/*` is forwarded. Empty in local and ci = http://127.0.0.1:3000; required elsewhere. */
    API_ORIGIN: API_ORIGIN.optional(),
    /** Host name of the staff console (`admin.<domain>`). Empty = no admin host: admin routes are 404. */
    ADMIN_HOST: HOST_NAME.optional(),
    /**
     * Origin of the object store's signed URLs (the origin of SUPABASE_URL while Supabase Storage is the store): the
     * handover pages' CSP lets the browser PUT photos to it and load evidence images from it (custody spec §10.7,
     * §12.2; P6-09). Empty = same origin only (local and ci have no store); https:// outside local and ci.
     */
    STORAGE_ORIGIN: API_ORIGIN.optional(),
  })
  .superRefine((env, ctx) => {
    checkStage(env, ctx);
    const local = LOCAL_DB_ENVS.includes(env.APP_ENV);
    if (env.API_ORIGIN === undefined) {
      if (!local) ctx.addIssue({ code: 'custom', path: ['API_ORIGIN'], message: 'required' });
    } else if (!local && new URL(env.API_ORIGIN).protocol !== 'https:') {
      ctx.addIssue({
        code: 'custom',
        path: ['API_ORIGIN'],
        message: `APP_ENV=${env.APP_ENV} needs an https:// API origin`,
      });
    }
    if (env.STORAGE_ORIGIN !== undefined && !local) {
      if (new URL(env.STORAGE_ORIGIN).protocol !== 'https:') {
        ctx.addIssue({
          code: 'custom',
          path: ['STORAGE_ORIGIN'],
          message: `APP_ENV=${env.APP_ENV} needs an https:// storage origin`,
        });
      }
    }
  });

/** HTTP process (apps/api/src/main.ts). */
export const apiEnvSchema = z
  .object({
    ...stage,
    PORT: port.default(3000),
    ...network,
    ...database(8),
    ...crypto,
    ...jwt,
    ...evidenceExport,
    ...storage,
    ...observability,
    ...messaging,
    ...messagingWebhook,
    ...payments,
    ...paymentsWebhook,
    ...kyc,
    ...networkProviders,
  })
  .superRefine((env, ctx) => {
    checkStage(env, ctx);
    checkDatabaseUrls(env, ctx);
    checkCryptoKeys(env, ctx);
    checkJwt(env, ctx);
    checkEvidenceExport(env, ctx);
    checkStorage(env, ctx);
    checkMessaging(env, ctx, ['WHATSAPP_APP_SECRET', 'WHATSAPP_WEBHOOK_VERIFY_TOKEN']);
    checkPayments(env, ctx, ['PAYMENT_WEBHOOK_SECRET']);
    checkKyc(env, ctx);
    checkNetworkProviders(env, ctx);
    // The pool plus the one LISTEN connection of the live-location relay (AD-30, TRD §3.2).
    if (env.DB_POOL_MAX + 1 > env.DB_ROLE_CONNECTION_BUDGET) {
      ctx.addIssue({
        code: 'custom',
        path: ['DB_POOL_MAX'],
        message: `DB_POOL_MAX + 1 LISTEN connection exceeds DB_ROLE_CONNECTION_BUDGET (${String(env.DB_ROLE_CONNECTION_BUDGET)})`,
      });
    }
  });

/** Worker process (apps/api/src/worker.ts). */
export const workerEnvSchema = z
  .object({
    ...stage,
    ...database(5),
    /**
     * The worker's own role (worker_rw) when one .env serves both processes (local development). Deployed
     * services each get their own DATABASE_URL and leave this unset.
     */
    WORKER_DATABASE_URL: postgresUrl.optional(),
    PGBOSS_POOL_MAX: poolSize.default(5),
    ...crypto,
    ...storage,
    ...observability,
    ...messaging,
    ...payments,
    ...networkProviders,
  })
  .superRefine((env, ctx) => {
    checkStage(env, ctx);
    checkDatabaseUrls(env, ctx);
    checkCryptoKeys(env, ctx);
    checkStorage(env, ctx);
    checkMessaging(env, ctx, []);
    checkPayments(env, ctx, []);
    checkNetworkProviders(env, ctx);
    // Spike report §4b rule 3: the worker refuses to start over its per-role budget.
    if (env.DB_POOL_MAX + env.PGBOSS_POOL_MAX > env.DB_ROLE_CONNECTION_BUDGET) {
      ctx.addIssue({
        code: 'custom',
        path: ['PGBOSS_POOL_MAX'],
        message: `DB_POOL_MAX + PGBOSS_POOL_MAX exceeds DB_ROLE_CONNECTION_BUDGET (${String(env.DB_ROLE_CONNECTION_BUDGET)})`,
      });
    }
  });

export type WebEnv = z.infer<typeof webEnvSchema>;
export type ApiEnv = z.infer<typeof apiEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;

/** Every variable name each process reads; `.env.example` must list exactly their union. */
export const ENV_KEYS = {
  web: Object.keys(webEnvSchema.shape),
  api: Object.keys(apiEnvSchema.shape),
  worker: Object.keys(workerEnvSchema.shape),
} as const;

export class EnvError extends Error {
  readonly problems: readonly string[];

  constructor(processName: string, problems: readonly string[]) {
    super(
      `${processName}: invalid environment (${String(problems.length)} problem${problems.length === 1 ? '' : 's'})\n` +
        problems.map((p) => `  - ${p}`).join('\n'),
    );
    this.name = 'EnvError';
    this.problems = problems;
  }
}

/**
 * Validates `source` (normally `process.env`). Empty strings count as unset, so `.env.example`-style
 * `NAME=` lines take the default. Throws EnvError listing every problem; values are never included.
 */
export function parseEnv<S extends z.ZodType>(
  schema: S,
  source: Readonly<Record<string, string | undefined>>,
  processName: string,
): z.infer<S> {
  const present = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value !== ''),
  );
  const result = schema.safeParse(present);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join('.') || '(environment)';
    // Zod does not keep the input on its issues, so "missing" is decided from the source itself.
    const key = issue.path[0];
    const missing = typeof key === 'string' && !(key in present);
    return missing ? `${name}: required` : `${name}: ${issue.message}`;
  });
  throw new EnvError(processName, problems);
}

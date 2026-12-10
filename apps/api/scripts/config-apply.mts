// Applies prisma/config/config.yaml to plt_config_value (architecture §12, platform spec §6.3, OP-5). Runs
// as `owner` right after migrations: by CD, by `pnpm db:setup` locally and by tests. For each key whose value
// differs from the stored one it raises the version, appends a plt_config_change row and emits
// `platform.config.changed`, all in one transaction. Unchanged keys are left alone, so re-running is a no-op.
// Errors name keys and fields, never values.
// Usage (CD): DIRECT_URL=<owner url> node scripts/config-apply.mts
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CONFIG,
  EVENTS,
  isConfigKey,
  isStoredConfigKey,
  type StoredConfigKey,
} from '@goparcel/contracts';
import pg from 'pg';
import { v5 as uuidv5, v7 as uuidv7 } from 'uuid';
import { parse } from 'yaml';
import { z } from 'zod';

export const CONFIG_FILE = fileURLToPath(new URL('../prisma/config/config.yaml', import.meta.url));

/** Namespace for the outbox aggregate id of a config key (uuidv5(key)); config keys are not uuids. */
export const CONFIG_AGGREGATE_NAMESPACE = '6f1d8e0a-3c52-5d1e-9b7a-2f4c8e61a0b3';

const entrySchema = z
  .object({
    value: z.unknown(),
    changedBy: z.string().min(1),
    approvedBy: z.string().min(1),
    reason: z.string().min(1),
  })
  .strict()
  .refine((e) => e.changedBy !== e.approvedBy, {
    error: 'changedBy and approvedBy must be different people (ADMIN-007)',
  });

type Entry = z.infer<typeof entrySchema>;

/** JSON with object keys sorted, so equal values compare equal whatever the key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Reads and validates the file; throws listing every bad key and field. */
export function loadConfigFile(file: string = CONFIG_FILE): Map<StoredConfigKey, Entry> {
  const raw: unknown = parse(readFileSync(file, 'utf8')) ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw) || raw === null) {
    throw new Error('config file must be a mapping of key → entry');
  }
  const problems: string[] = [];
  const entries = new Map<StoredConfigKey, Entry>();
  for (const [key, rawEntry] of Object.entries(raw)) {
    if (!isConfigKey(key)) {
      problems.push(`${key}: not a registry key`);
      continue;
    }
    if (!isStoredConfigKey(key)) {
      problems.push(`${key}: derived, never stored`);
      continue;
    }
    const entry = entrySchema.safeParse(rawEntry);
    if (!entry.success) {
      problems.push(
        ...entry.error.issues.map((i) => `${key}.${i.path.join('.') || '(entry)'}: ${i.message}`),
      );
      continue;
    }
    const value = CONFIG[key].schema.safeParse(entry.data.value);
    if (!value.success) {
      problems.push(
        ...value.error.issues.map(
          (i) => `${key}.value${i.path.length ? `.${i.path.join('.')}` : ''}: ${i.message}`,
        ),
      );
      continue;
    }
    entries.set(key, { ...entry.data, value: value.data });
  }
  if (problems.length > 0) throw new Error(`invalid config file:\n  ${problems.join('\n  ')}`);
  return entries;
}

export interface ApplyResult {
  /** Keys whose value changed, with their new version. */
  readonly changed: { key: string; version: number }[];
}

export async function applyConfig(
  ownerUrl: string,
  options: { file?: string; now?: Date } = {},
): Promise<ApplyResult> {
  const entries = loadConfigFile(options.file);
  const now = options.now ?? new Date();
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const stored = await client.query<{ key: string; value: unknown; version: number }>(
      'SELECT key, value, version FROM app.plt_config_value ORDER BY key FOR UPDATE',
    );
    const current = new Map(stored.rows.map((r) => [r.key, r]));
    const changed: { key: string; version: number }[] = [];
    for (const [key, entry] of [...entries].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const before = current.get(key);
      if (before !== undefined && canonical(before.value) === canonical(entry.value)) continue;
      const version = (before?.version ?? 0) + 1;
      const json = JSON.stringify(entry.value);
      await client.query(
        `INSERT INTO app.plt_config_value (key, value, version, updated_at, updated_by)
         VALUES ($1, $2::jsonb, $3, $4, $5)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, version = EXCLUDED.version,
           updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
        [key, json, version, now, entry.changedBy],
      );
      await client.query(
        `INSERT INTO app.plt_config_change
           (id, created_at, key, old_value, new_value, changed_by, approved_by, reason)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8)`,
        [
          uuidv7({ msecs: now.getTime() }),
          now,
          key,
          before === undefined ? null : JSON.stringify(before.value),
          json,
          entry.changedBy,
          entry.approvedBy,
          entry.reason,
        ],
      );
      const payload = EVENTS['platform.config.changed'].parse({ key, version });
      await client.query(
        `INSERT INTO app.plt_outbox (id, event_name, aggregate_type, aggregate_id, payload, created_at)
         VALUES ($1, 'platform.config.changed', 'config', $2, $3::jsonb, $4)`,
        [
          uuidv7({ msecs: now.getTime() }),
          uuidv5(key, CONFIG_AGGREGATE_NAMESPACE),
          JSON.stringify(payload),
          now,
        ],
      );
      changed.push({ key, version });
    }
    await client.query('COMMIT');
    return { changed };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DIRECT_URL;
  if (url === undefined || url === '') {
    process.stderr.write('[config-apply] DIRECT_URL (owner) is not set\n');
    process.exitCode = 1;
  } else {
    applyConfig(url)
      .then(({ changed }) => {
        process.stdout.write(
          `[config-apply] ${String(changed.length)} key(s) changed${changed.length ? `: ${changed.map((c) => `${c.key} v${String(c.version)}`).join(', ')}` : ''}\n`,
        );
      })
      .catch((error: unknown) => {
        process.stderr.write(
          `[config-apply] failed: ${error instanceof Error ? error.message : String(error)}\n`,
        );
        process.exitCode = 1;
      });
  }
}

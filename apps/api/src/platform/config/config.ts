// Kernel `config` (architecture §12; platform spec §6.1–§6.2). Reads plt_config_value into a per-process
// cache (at most 30 s old; the worker also reloads at once on `platform.config.changed`). Values are parsed
// with their registry schema. Values are set only by `config:apply` (§6.3); there is no write path here.
import {
  type AppStage,
  CONFIG,
  type ConfigValue,
  type StoredConfigKey,
  alphaDraftConfigKeys,
  isAlphaDraftValue,
  isStoredConfigKey,
  pilotRequiredConfigKeys,
} from '@goparcel/contracts';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';
import { OnEvent } from '../outbox/on-event.js';

export const CONFIG_CACHE_MS = 30_000;
export const CONFIG_OPTIONS = Symbol('CONFIG_OPTIONS');

export interface ConfigOptions {
  readonly stage: AppStage;
  /** Cache lifetime; default 30 s (architecture §12). */
  readonly cacheMs?: number;
}

export class ConfigNotSetError extends Error {
  constructor(readonly key: string) {
    super(`config ${key} has no valid stored value`);
    this.name = 'ConfigNotSetError';
  }
}

/**
 * Stage P startup check failure (platform spec §6.2). Names keys only: `missing` have no value, `alphaDraft`
 * still hold their Stage A alpha-draft value (shipments OP-9, network OP-22).
 */
export class ConfigStartupError extends Error {
  constructor(
    readonly missing: readonly string[],
    readonly alphaDraft: readonly string[] = [],
  ) {
    super(
      [
        missing.length > 0
          ? `Stage P requires config values that are not set: ${missing.join(', ')}`
          : '',
        alphaDraft.length > 0
          ? `Stage P does not accept alpha-draft config values: ${alphaDraft.join(', ')}`
          : '',
      ]
        .filter((part) => part !== '')
        .join('; '),
    );
    this.name = 'ConfigStartupError';
  }
}

export interface ConfigSnapshotEntry {
  readonly key: StoredConfigKey;
  readonly version: number;
  readonly value: unknown;
}

interface Cached {
  readonly version: number;
  readonly value: unknown;
}

const readAll = defineSql<[], { key: string; value: unknown; version: number }>(
  'SELECT key, value, version FROM app.plt_config_value',
);

@Injectable()
export class Config implements OnModuleInit {
  private readonly logger = new Logger('Config');
  private values = new Map<string, Cached>();
  /** Stored keys whose value fails its schema (logged by name; treated as unset). */
  private invalid = new Set<string>();
  private loadedAt: number | null = null;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    @Inject(CONFIG_OPTIONS) private readonly options: ConfigOptions,
  ) {}

  /**
   * Loads the cache and runs the Stage P startup check: in pilot it refuses to start on missing keys and on
   * keys still holding their alpha-draft value; in alpha it only warns.
   */
  async onModuleInit(): Promise<void> {
    await this.reload();
    const missing = pilotRequiredConfigKeys().filter((k) => !this.values.has(k));
    const alphaDraft = alphaDraftConfigKeys().filter((k) => {
      const cached = this.values.get(k);
      return cached !== undefined && isAlphaDraftValue(k, cached.value);
    });
    if (missing.length === 0 && alphaDraft.length === 0) return;
    if (this.options.stage === 'pilot') throw new ConfigStartupError(missing, alphaDraft);
    if (missing.length > 0) {
      this.logger.warn(`not set (required before Stage P): ${missing.join(', ')}`);
    }
    if (alphaDraft.length > 0) {
      this.logger.warn(`alpha-draft values (replace before Stage P): ${alphaDraft.join(', ')}`);
    }
  }

  /** True once the cache has been loaded (readiness, platform spec §9.4). */
  isLoaded(): boolean {
    return this.loadedAt !== null;
  }

  /** The typed value of a key from the cache; throws ConfigNotSetError if it has no valid value. */
  async get<K extends StoredConfigKey>(key: K): Promise<ConfigValue<K>> {
    await this.fresh();
    const cached = this.values.get(key);
    if (cached === undefined) throw new ConfigNotSetError(key);
    return cached.value as ConfigValue<K>;
  }

  /** `{ key, version, value }` for each key, for modules that copy values onto quotes and bookings. */
  async snapshot(keys: readonly StoredConfigKey[]): Promise<ConfigSnapshotEntry[]> {
    await this.fresh();
    return keys.map((key) => {
      const cached = this.values.get(key);
      if (cached === undefined) throw new ConfigNotSetError(key);
      return { key, version: cached.version, value: cached.value };
    });
  }

  /** Reloads every value now. Concurrent callers share one load. */
  reload(): Promise<void> {
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** Worker: refresh at once when a value changes (platform spec §5.6). */
  @OnEvent('platform.config.changed', { handler: 'platform.refresh-config-cache' })
  async onConfigChanged(): Promise<void> {
    await this.reload();
  }

  private async fresh(): Promise<void> {
    const cacheMs = this.options.cacheMs ?? CONFIG_CACHE_MS;
    if (this.loadedAt === null || this.clock.now().getTime() - this.loadedAt >= cacheMs) {
      await this.reload();
    }
  }

  private async load(): Promise<void> {
    const rows = await this.db.query(readAll);
    const values = new Map<string, Cached>();
    const invalid = new Set<string>();
    for (const row of rows) {
      if (!isStoredConfigKey(row.key)) {
        this.logger.warn(`stored key ${row.key} is not in the registry; ignored`);
        continue;
      }
      const parsed = CONFIG[row.key].schema.safeParse(row.value);
      if (!parsed.success) {
        invalid.add(row.key);
        continue;
      }
      values.set(row.key, { version: row.version, value: parsed.data });
    }
    for (const key of invalid) {
      if (!this.invalid.has(key))
        this.logger.error(`stored value of ${key} fails its schema; treated as unset`);
    }
    this.values = values;
    this.invalid = invalid;
    this.loadedAt = this.clock.now().getTime();
  }
}

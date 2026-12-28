// `shipments.sync-price-config` (shipments spec §8.2, §12; OP-10; arch §8.4; Plan P3-07). The config keys
// `CFG-DISTANCE-BANDS` and `PRICE_TABLE` are the single source of the bands and prices (ADMIN-007 history); on
// `platform.config.changed` for either, this projects their current values into a new effective-dated set of
// `prc_distance_band` / `prc_price_table` rows and closes the open set with `effective_to`. Every price row carries
// `config_version` = `PRICE_TABLE@<v>;CFG-DISTANCE-BANDS@<v>`.
//
// It reconciles to the values stored now, not to the event's version: events may run in any order or twice (the
// two keys usually change in one `config:apply`, so two events), and a set whose version is already open is left
// alone. Runs are serialised by an advisory lock. First deploy: the config events P3-02's deploy emitted were
// handled before this handler existed, so migration `20261228120000_price_config_projection` emits one
// `platform.config.changed` per stored key once; on a database without values yet it emits nothing and the next
// `config:apply` triggers the projection.
import { type EventPayload, PRICE_TABLE_CONFIG_KEYS, type ConfigValue } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config, ConfigNotSetError } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { OnEvent } from '../../../../platform/outbox/index.js';
import { projectPriceConfig } from '../domain/price-config.js';
import { configVersion } from '../domain/price.js';
import {
  closeBands,
  closePrices,
  insertBand,
  insertPrice,
  lockPriceSync,
  openPriceSet,
} from '../infrastructure/pricing.sql.js';

export type PriceSyncOutcome = 'PROJECTED' | 'UNCHANGED' | 'NOT_SET' | 'INVALID';

@Injectable()
export class PriceConfigSync {
  private readonly logger = new Logger('Pricing');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
  ) {}

  @OnEvent('platform.config.changed', { handler: 'shipments.sync-price-config' })
  async onConfigChanged(payload: EventPayload<'platform.config.changed'>): Promise<void> {
    if (!(PRICE_TABLE_CONFIG_KEYS as readonly string[]).includes(payload.key)) return;
    await this.sync();
  }

  /** Projects the stored values when their version is not the open set's; idempotent. */
  async sync(): Promise<PriceSyncOutcome> {
    return this.db.tx(async () => {
      await this.db.query(lockPriceSync);
      await this.config.reload();
      const entries = await this.config
        .snapshot(PRICE_TABLE_CONFIG_KEYS)
        .catch((error: unknown) => {
          if (error instanceof ConfigNotSetError) return null;
          throw error;
        });
      if (entries === null) {
        this.logger.warn('pricing config not set; the price tables stay as they are');
        return 'NOT_SET';
      }
      const version = configVersion(entries);
      const [open] = await this.db.query(openPriceSet);
      if (open?.config_version === version) return 'UNCHANGED';

      const value = <K extends (typeof PRICE_TABLE_CONFIG_KEYS)[number]>(key: K) =>
        entries.find((e) => e.key === key)?.value as ConfigValue<K>;
      const projection = projectPriceConfig(value('CFG-DISTANCE-BANDS'), value('PRICE_TABLE'));
      if ('problems' in projection) {
        this.logger.error(
          `pricing config ${version} not projected; the open set stays: ${projection.problems.join('; ')}`,
        );
        return 'INVALID';
      }

      // A new set starts after the open one, so the old period is never empty and (code, effective_from) is unique.
      const now = this.clock.now();
      const from =
        open !== undefined && open.effective_from.getTime() >= now.getTime()
          ? new Date(open.effective_from.getTime() + 1)
          : now;
      await this.db.execute(closePrices, from);
      await this.db.execute(closeBands, from);
      const bandIds = new Map<string, string>();
      for (const band of projection.bands) {
        const id = uuidv7();
        bandIds.set(band.code, id);
        await this.db.execute(insertBand, id, now, band.code, band.minM, band.maxM, from);
      }
      for (const entry of projection.prices) {
        await this.db.execute(
          insertPrice,
          uuidv7(),
          now,
          entry.sizeClass,
          bandIds.get(entry.band) ?? '',
          entry.pricePaise,
          from,
          version,
        );
      }
      this.logger.log(
        `price tables projected from ${version}: ${String(projection.bands.length)} bands, ${String(projection.prices.length)} prices`,
      );
      return 'PROJECTED';
    });
  }
}
